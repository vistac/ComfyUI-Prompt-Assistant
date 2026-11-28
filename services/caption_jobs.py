import asyncio
import json
import os
import tempfile
import time
import uuid

ACTIVE_STATUSES = ("queued", "running")
MAX_JOBS = 200

CAPTION_TRANSLATE_PROMPT = """Translate the provided English prompt into Taiwan Traditional Chinese.
Keep every section key exactly unchanged and in English, including:
subject_definitions:, summary:, retention_analysis:, detailed_description:,
overall_soundscape:, non_diegetic_music:, constraints:
Translate only the values after each key. Keep None as None.
Do not add explanations, Markdown, code fences, or extra sections.
Only output the translated prompt."""

CAPTION_UNIVERSAL_PROMPT = """You are an expert image analyst and prompt engineer.
Analyze the provided image and output one English prompt.
Use exactly these sections, in this order, and keep every section:
subject_definitions:
summary:
retention_analysis:
detailed_description:
overall_soundscape:
non_diegetic_music:
constraints:

Rules:
- Output English only.
- No Markdown, no code fence, no explanation, no preamble.
- For a still image, use None for motion, transitions, soundscape, and music fields.
- Do not invent people, actions, story, text, or sounds that are not visible.
- Describe identity, pose, clothing, environment, composition, camera, lighting, style, quality, and negative constraints.
- Keep the original image details; do not summarize or omit visible elements.
"""


def clean_caption(text):
    value = str(text or "").strip()
    if value.startswith("```"):
        lines = value.splitlines()
        if lines:
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        value = "\n".join(lines).strip()
    return value


class CaptionJobStore:
    def __init__(self, path, max_jobs=MAX_JOBS):
        self.path = path
        self.max_jobs = max_jobs
        self._jobs = {}
        self._load()

    def _load(self):
        try:
            with open(self.path, "r", encoding="utf-8") as handle:
                data = json.load(handle)
        except (FileNotFoundError, json.JSONDecodeError, OSError):
            self._jobs = {}
            return

        jobs = data.get("jobs", {}) if isinstance(data, dict) else {}
        if not isinstance(jobs, dict):
            jobs = {}
        changed = False
        now = time.time()
        for job in jobs.values():
            if isinstance(job, dict) and job.get("status") in ACTIVE_STATUSES:
                job["status"] = "error"
                job["error"] = "ComfyUI restarted before the caption job finished"
                job["updated_at"] = now
                changed = True
        self._jobs = {str(key): job for key, job in jobs.items() if isinstance(job, dict)}
        if changed:
            self.save()
        self._prune()

    def save(self):
        directory = os.path.dirname(self.path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        fd, temp_path = tempfile.mkstemp(prefix=".caption_jobs.", dir=directory or None)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump({"jobs": self._jobs}, handle, ensure_ascii=False, indent=2)
            os.replace(temp_path, self.path)
        except Exception:
            try:
                os.unlink(temp_path)
            except OSError:
                pass
            raise

    def _prune(self):
        if len(self._jobs) <= self.max_jobs:
            return
        order = sorted(
            self._jobs,
            key=lambda job_id: (self._jobs[job_id].get("created_at", 0), job_id),
        )
        for job_id in order:
            if len(self._jobs) <= self.max_jobs:
                break
            if self._jobs[job_id].get("status") not in ACTIVE_STATUSES:
                del self._jobs[job_id]
        for job_id in order:
            if len(self._jobs) <= self.max_jobs:
                break
            self._jobs.pop(job_id, None)

    def create(self, node_id, image_key, workflow_id=""):
        existing = self.active_for(node_id, image_key)
        if existing:
            return existing
        now = time.time()
        job = {
            "job_id": uuid.uuid4().hex,
            "node_id": str(node_id),
            "image_key": str(image_key),
            "workflow_id": str(workflow_id or ""),
            "status": "queued",
            "english": "",
            "chinese": "",
            "error": "",
            "created_at": now,
            "updated_at": now,
        }
        self._jobs[job["job_id"]] = job
        self._prune()
        self.save()
        return dict(job)

    def get(self, job_id):
        job = self._jobs.get(str(job_id))
        return dict(job) if job else None

    def all_jobs(self):
        return [dict(job) for job in sorted(
            self._jobs.values(),
            key=lambda item: (item.get("created_at", 0), item.get("job_id", "")),
            reverse=True,
        )]

    def latest(self, node_id, image_key):
        matches = [
            job for job in self._jobs.values()
            if job.get("node_id") == str(node_id) and job.get("image_key") == str(image_key)
        ]
        if not matches:
            return None
        return dict(max(matches, key=lambda item: (item.get("created_at", 0), item.get("job_id", ""))))

    def active_for(self, node_id, image_key):
        matches = [
            job for job in self._jobs.values()
            if job.get("node_id") == str(node_id)
            and job.get("image_key") == str(image_key)
            and job.get("status") in ACTIVE_STATUSES
        ]
        if not matches:
            return None
        return dict(max(matches, key=lambda item: (item.get("created_at", 0), item.get("job_id", ""))))

    def update(self, job_id, **fields):
        job = self._jobs.get(str(job_id))
        if not job:
            return None
        job.update(fields)
        job["updated_at"] = time.time()
        self.save()
        return dict(job)

    def cancel(self, job_id):
        job = self._jobs.get(str(job_id))
        if not job:
            return None
        if job.get("status") in ACTIVE_STATUSES:
            job["status"] = "cancelled"
            job["error"] = "已取消"
            job["updated_at"] = time.time()
            self.save()
        return dict(job)


class CaptionJobManager:
    def __init__(self, store):
        self.store = store
        self.tasks = {}
        self.lock = asyncio.Lock()

    async def create(self, node_id, image_key, image, workflow_id=""):
        async with self.lock:
            existing = self.store.active_for(node_id, image_key)
            if existing:
                return existing
            job = self.store.create(node_id, image_key, workflow_id)
        task = asyncio.create_task(self._run(job["job_id"], image))
        self.tasks[job["job_id"]] = task
        task.add_done_callback(lambda _task, job_id=job["job_id"]: self.tasks.pop(job_id, None))
        return job

    async def _run(self, job_id, image):
        self.store.update(job_id, status="running", error="")
        try:
            from ..utils.common import TASK_IMAGE_CAPTION, TASK_TRANSLATE, SOURCE_FRONTEND
            from .llm import LLMService
            from .vlm import VisionService

            result = await VisionService.analyze_image(
                image_data=image,
                request_id=f"cap_{job_id}",
                prompt_content=CAPTION_UNIVERSAL_PROMPT,
                task_type=TASK_IMAGE_CAPTION,
                source=SOURCE_FRONTEND,
            )
            if not result or not result.get("success"):
                raise RuntimeError((result or {}).get("error") or "影像分析失敗")
            english = clean_caption((result.get("data") or {}).get("description") or "")
            if not english:
                raise RuntimeError("影像分析沒有產生內容")

            translated = await LLMService.translate(
                text=english,
                from_lang="en",
                to_lang="zh-tw",
                request_id=f"cap_{job_id}_tr",
                task_type=TASK_TRANSLATE,
                source=SOURCE_FRONTEND,
                system_prompt_override=CAPTION_TRANSLATE_PROMPT,
            )
            if not translated or not translated.get("success"):
                raise RuntimeError((translated or {}).get("error") or "中文翻譯失敗")
            chinese = clean_caption((translated.get("data") or {}).get("translated") or "")
            if not chinese:
                raise RuntimeError("中文翻譯沒有產生內容")
            current = self.store.get(job_id)
            if current and current.get("status") == "cancelled":
                return

            self.store.update(job_id, status="done", english=english, chinese=chinese, error="")
        except asyncio.CancelledError:
            current = self.store.get(job_id)
            if current and current.get("status") != "cancelled":
                self.store.update(job_id, status="cancelled", error="已取消")
        except Exception as exc:
            current = self.store.get(job_id)
            if current and current.get("status") == "cancelled":
                return
            self.store.update(job_id, status="error", error=str(exc)[:500])

    async def cancel(self, job_id):
        job = self.store.get(job_id)
        if not job:
            return None
        if job.get("status") in ACTIVE_STATUSES:
            task = self.tasks.get(job_id)
            if task and not task.done():
                task.cancel()
            job = self.store.cancel(job_id)
        return job


_manager = None


def get_caption_job_manager():
    global _manager
    if _manager is None:
        from ..config_manager import config_manager
        path = os.path.join(config_manager.config_dir, "caption_jobs.json")
        _manager = CaptionJobManager(CaptionJobStore(path))
    return _manager
