import importlib.util
import os
import tempfile
import unittest

MODULE_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "services",
    "caption_jobs.py",
)
spec = importlib.util.spec_from_file_location("caption_jobs_under_test", MODULE_PATH)
caption_jobs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(caption_jobs)
CaptionJobStore = caption_jobs.CaptionJobStore


class CaptionCleanupTest(unittest.TestCase):
    def test_strips_code_fence(self):
        text = "```text\nsubject_definitions:\nA woman\n```"
        self.assertEqual(caption_jobs.clean_caption(text), "subject_definitions:\nA woman")


class CaptionJobStoreTest(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tempdir.name, "caption_jobs.json")

    def tearDown(self):
        self.tempdir.cleanup()

    def test_create_latest_and_persistence(self):
        store = CaptionJobStore(self.path)
        job = store.create(node_id="1", image_key="image-a", workflow_id="wf")

        self.assertEqual(job["status"], "queued")
        self.assertEqual(store.latest("1", "image-a")["job_id"], job["job_id"])

        store.update(job["job_id"], status="done", english="English", chinese="中文")
        reloaded = CaptionJobStore(self.path)
        loaded = reloaded.get(job["job_id"])

        self.assertEqual(loaded["status"], "done")
        self.assertEqual(loaded["english"], "English")
        self.assertEqual(loaded["chinese"], "中文")

    def test_active_jobs_become_error_after_restart(self):
        store = CaptionJobStore(self.path)
        job = store.create(node_id="1", image_key="image-a")
        store.update(job["job_id"], status="running")

        reloaded = CaptionJobStore(self.path)
        loaded = reloaded.get(job["job_id"])

        self.assertEqual(loaded["status"], "error")
        self.assertIn("restarted", loaded["error"])

    def test_duplicate_active_job_returns_existing(self):
        store = CaptionJobStore(self.path)
        first = store.create(node_id="1", image_key="image-a")
        second = store.create(node_id="1", image_key="image-a")

        self.assertEqual(first["job_id"], second["job_id"])

    def test_cancel_sets_cancelled(self):
        store = CaptionJobStore(self.path)
        job = store.create(node_id="1", image_key="image-a")
        store.update(job["job_id"], status="running")

        cancelled = store.cancel(job["job_id"])

        self.assertEqual(cancelled["status"], "cancelled")

    def test_prunes_oldest_jobs(self):
        store = CaptionJobStore(self.path, max_jobs=2)
        first = store.create(node_id="1", image_key="a")
        store.update(first["job_id"], status="done")
        second = store.create(node_id="1", image_key="b")
        store.update(second["job_id"], status="done")
        third = store.create(node_id="1", image_key="c")

        jobs = store.all_jobs()
        self.assertEqual(len(jobs), 2)
        self.assertIsNone(store.get(first["job_id"]))
        self.assertIsNotNone(store.get(second["job_id"]))
        self.assertIsNotNone(store.get(third["job_id"]))


if __name__ == "__main__":
    unittest.main()
