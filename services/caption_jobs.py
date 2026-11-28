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


VIDEO_UNIVERSAL_PROMPT = """You are an expert video analyst and prompt engineer.
You will receive frames sampled from one video in chronological order.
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
- Describe the visual sequence, subject, action, environment, camera, lighting, style, quality, and negative constraints.
- Preserve the order of the provided frames and use the given timestamps.
- Use None for overall_soundscape and non_diegetic_music because no audio is provided.
- Do not invent dialogue, music, sounds, people, or events that are not visible.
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

    def create(self, node_id, image_key, workflow_id="", kind="image", video=None, selection_mode="auto", segments=None, fps=None):
        existing = self.active_for(node_id, image_key)
        if existing:
            return existing
        now = time.time()
        job = {
            "job_id": uuid.uuid4().hex,
            "node_id": str(node_id),
            "image_key": str(image_key),
            "workflow_id": str(workflow_id or ""),
            "kind": str(kind or "image"),
            "video": dict(video) if isinstance(video, dict) else None,
            "selection_mode": str(selection_mode or "auto"),
            "segments": list(segments) if isinstance(segments, list) else None,
            "fps": float(fps) if fps else None,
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

    def active_for_node(self, node_id, kind=None):
        matches = [
            job for job in self._jobs.values()
            if job.get("node_id") == str(node_id)
            and job.get("status") in ACTIVE_STATUSES
            and (not kind or job.get("kind") == kind)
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


def _resolve_video_path(video):
    if not isinstance(video, dict):
        raise ValueError("缺少影片來源")
    filename = str(video.get("filename") or "").strip()
    subfolder = str(video.get("subfolder") or "").strip()
    type_ = str(video.get("type") or "input").strip() or "input"
    if not filename:
        raise ValueError("缺少影片檔名")
    if os.path.exists(filename):
        return filename

    import folder_paths
    candidates = []
    base_dirs = {
        "input": folder_paths.get_input_directory,
        "output": folder_paths.get_output_directory,
        "temp": folder_paths.get_temp_directory,
    }
    base_getter = base_dirs.get(type_, folder_paths.get_input_directory)
    try:
        base = base_getter()
        candidates.append(os.path.join(base, subfolder, filename) if subfolder else os.path.join(base, filename))
    except Exception:
        pass
    try:
        annotated = folder_paths.get_annotated_filepath(filename)
        if annotated:
            candidates.append(annotated)
    except Exception:
        pass
    for path in candidates:
        if path and os.path.exists(path):
            return path
    raise ValueError("找不到影片檔案")


class CaptionJobManager:
    def __init__(self, store):
        self.store = store
        self.tasks = {}
        self.lock = asyncio.Lock()

    async def create(self, node_id, image_key, image=None, workflow_id="", kind="image", video=None, selection_mode="auto", segments=None, fps=None):
        async with self.lock:
            existing = self.store.active_for(node_id, image_key)
            if existing:
                return existing
            job = self.store.create(
                node_id, image_key, workflow_id, kind=kind, video=video,
                selection_mode=selection_mode, segments=segments, fps=fps,
            )
        task = asyncio.create_task(
            self._run(job["job_id"], image, kind, video, selection_mode, segments, fps)
        )
        self.tasks[job["job_id"]] = task
        task.add_done_callback(lambda _task, job_id=job["job_id"]: self.tasks.pop(job_id, None))
        return job

    async def _run(self, job_id, image=None, kind="image", video=None, selection_mode="auto", segments=None, fps=None):
        if kind == "video":
            return await self._run_video(job_id, video, selection_mode, segments, fps)
        return await self._run_image(job_id, image)

    async def _run_image(self, job_id, image):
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

    async def _run_video(self, job_id, video, selection_mode="auto", segments=None, fps=None):
        self.store.update(job_id, status="running", error="")
        try:
            from ..utils.common import (
                TASK_VIDEO_CAPTION, TASK_TRANSLATE, SOURCE_FRONTEND, get_model_max_images
            )
            from ..utils.video import prepare_video_caption_frames
            from ..config_manager import config_manager
            from .llm import LLMService
            from .vlm import VisionService

            path = _resolve_video_path(video)
            vision_config = config_manager.get_vision_config()
            model = str(vision_config.get("model") or "")
            model_max = get_model_max_images(model)
            prepared = await asyncio.to_thread(
                prepare_video_caption_frames,
                path,
                model_max=model_max,
                hard_max=24,
                scene_threshold=0.3,
                segments=segments if selection_mode == "manual" else None,
                fps=fps,
            )
            if not prepared or not prepared.get("success"):
                raise RuntimeError((prepared or {}).get("error") or "影片抽幀失敗")
            frame_items = prepared.get("frames") or []
            if not frame_items:
                raise RuntimeError("影片沒有可用幀")

            frame_lines = [
                f"Frame {index + 1}: {item['time']:.3f}s"
                for index, item in enumerate(frame_items)
            ]
            prompt = (
                VIDEO_UNIVERSAL_PROMPT
                + "\nFrames are provided in chronological order:\n"
                + "\n".join(frame_lines)
            )
            result = await VisionService.analyze_images(
                images_data=[item["image"] for item in frame_items],
                request_id=f"cap_{job_id}",
                prompt_content=prompt,
                task_type=TASK_VIDEO_CAPTION,
                source=SOURCE_FRONTEND,
            )
            if not result or not result.get("success"):
                raise RuntimeError((result or {}).get("error") or "影片分析失敗")
            english = clean_caption((result.get("data") or {}).get("description") or "")
            if not english:
                raise RuntimeError("影片分析沒有產生內容")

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

            self.store.update(
                job_id,
                status="done",
                english=english,
                chinese=chinese,
                error="",
                frame_times=[item["time"] for item in frame_items],
                frame_count=len(frame_items),
            )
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
