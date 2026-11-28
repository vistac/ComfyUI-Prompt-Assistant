import importlib.util
import os
import unittest

MODULE_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "utils",
    "video_sampling.py",
)
spec = importlib.util.spec_from_file_location("video_sampling_under_test", MODULE_PATH)
video_sampling = importlib.util.module_from_spec(spec)
spec.loader.exec_module(video_sampling)
compute_target_frame_count = video_sampling.compute_target_frame_count
select_caption_frame_times = video_sampling.select_caption_frame_times


class VideoTargetCountTest(unittest.TestCase):
    def test_uses_two_seconds_per_frame_with_minimum(self):
        self.assertEqual(compute_target_frame_count(10), 5)
        self.assertEqual(compute_target_frame_count(30), 15)

    def test_caps_at_hard_limit(self):
        self.assertEqual(compute_target_frame_count(600), 24)

    def test_respects_model_limit(self):
        self.assertEqual(compute_target_frame_count(600, model_max=10), 10)
        self.assertEqual(compute_target_frame_count(600, model_max=2), 2)


class VideoFrameSelectionTest(unittest.TestCase):
    def test_scene_and_keyframes_are_deduplicated_and_ordered(self):
        times = select_caption_frame_times(
            duration=20,
            keyframe_times=[0, 2, 4, 6, 8, 10, 12, 14, 16, 18],
            scene_times=[2.05, 8.0, 15.0],
            target=5,
        )
        self.assertEqual(times, sorted(times))
        self.assertEqual(len(times), 5)
        self.assertEqual(len(times), len(set(times)))
        self.assertAlmostEqual(times[0], 0)

    def test_supplements_uniform_times_when_candidates_are_sparse(self):
        times = select_caption_frame_times(
            duration=20,
            keyframe_times=[0],
            scene_times=[],
            target=5,
        )
        self.assertEqual(len(times), 5)
        self.assertEqual(times, sorted(times))
        self.assertAlmostEqual(times[0], 0)
        self.assertLess(times[-1], 20)

    def test_keeps_last_scene_when_too_many_candidates(self):
        times = select_caption_frame_times(
            duration=100,
            keyframe_times=list(range(0, 100, 2)),
            scene_times=[10, 50, 99],
            target=6,
        )
        self.assertEqual(len(times), 6)
        self.assertAlmostEqual(times[-1], 99)

    def test_returns_empty_for_zero_target(self):
        self.assertEqual(select_caption_frame_times(10, [1, 2], [3], 0), [])


if __name__ == "__main__":
    unittest.main()


class ManualSegmentTest(unittest.TestCase):
    def test_rejects_overlapping_segments(self):
        with self.assertRaises(ValueError):
            video_sampling.validate_segments([{"start": 0, "end": 10}, {"start": 10, "end": 20}])

    def test_allows_adjacent_segments(self):
        result = video_sampling.validate_segments([{"start": 0, "end": 10}, {"start": 11, "end": 20}])
        self.assertEqual(result, [{"start": 0, "end": 10}, {"start": 11, "end": 20}])

    def test_manual_target_has_one_frame_per_segment(self):
        segments = [{"start": 0, "end": 4}, {"start": 10, "end": 14}, {"start": 20, "end": 24}]
        self.assertEqual(video_sampling.compute_manual_target(segments, fps=10), 3)

    def test_manual_target_respects_model_limit(self):
        segments = [{"start": i * 2, "end": i * 2 + 1} for i in range(20)]
        self.assertEqual(video_sampling.compute_manual_target(segments, fps=10, model_max=10), 10)

    def test_allocate_segment_counts_sums_and_minimum(self):
        counts = video_sampling.allocate_segment_counts([20, 30, 50], 5)
        self.assertEqual(sum(counts), 5)
        self.assertTrue(all(count >= 1 for count in counts))
        self.assertGreaterEqual(counts[2], counts[0])

    def test_select_manual_times_stays_within_segments(self):
        segments = [{"start": 0, "end": 9}, {"start": 20, "end": 29}]
        times = video_sampling.select_manual_segment_frame_times(
            segments, fps=10, keyframe_times=[], scene_times=[], target=4
        )
        self.assertEqual(len(times), 4)
        self.assertTrue(all(0 <= time <= 0.9 for time in times if time < 1))
        self.assertTrue(all(2.0 <= time <= 2.9 for time in times if time >= 2))
