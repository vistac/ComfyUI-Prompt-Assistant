import math

DEDUP_TOLERANCE = 0.15


def compute_target_frame_count(duration, model_max=100, hard_max=24, min_frames=5):
    if model_max <= 0:
        return 0
    if duration <= 0:
        target = min_frames
    else:
        target = max(min_frames, math.ceil(duration / 2.0))
    return max(0, int(min(target, hard_max, model_max)))


def _unique_sorted(times, duration):
    limit = max(0.0, float(duration) - 0.1)
    cleaned = []
    for value in times or []:
        try:
            time_value = float(value)
        except (TypeError, ValueError):
            continue
        if time_value < 0 or time_value > limit:
            continue
        if cleaned and abs(time_value - cleaned[-1]) <= DEDUP_TOLERANCE:
            continue
        cleaned.append(time_value)
    cleaned.sort()
    deduped = []
    for time_value in cleaned:
        if deduped and abs(time_value - deduped[-1]) <= DEDUP_TOLERANCE:
            continue
        deduped.append(time_value)
    return deduped


def _evenly_pick(values, count):
    if count <= 0:
        return []
    if len(values) <= count:
        return list(values)
    if count == 1:
        return [values[0]]
    indexes = []
    last_index = len(values) - 1
    for i in range(count):
        idx = round(i * last_index / (count - 1))
        if not indexes or idx != indexes[-1]:
            indexes.append(idx)
    return [values[idx] for idx in indexes]


def select_caption_frame_times(duration, keyframe_times=None, scene_times=None, target=5):
    if target <= 0 or duration <= 0:
        return []

    candidates = _unique_sorted(
        list(scene_times or []) + list(keyframe_times or []),
        duration,
    )
    if not candidates:
        candidates = [0.0]

    if len(candidates) >= target:
        selected = _evenly_pick(candidates, target)
    else:
        selected = list(candidates)
        limit = max(0.0, float(duration) - 0.1)
        if target == 1:
            uniform = [0.0]
        else:
            uniform = [i * limit / (target - 1) for i in range(target)]
        for time_value in uniform:
            if len(selected) >= target:
                break
            if all(abs(time_value - existing) > DEDUP_TOLERANCE for existing in selected):
                selected.append(time_value)
        selected = _unique_sorted(selected, duration)
        if len(selected) < target:
            filler = 0.0
            while len(selected) < target and filler <= limit:
                if all(abs(filler - existing) > DEDUP_TOLERANCE for existing in selected):
                    selected.append(filler)
                filler += DEDUP_TOLERANCE
            selected = _unique_sorted(selected, duration)

    return sorted(selected)[:target]


def validate_segments(segments):
    normalized = []
    for segment in segments or []:
        if isinstance(segment, dict):
            start = segment.get("start")
            end = segment.get("end")
        else:
            try:
                start, end = segment
            except (TypeError, ValueError):
                raise ValueError("invalid segment")
        try:
            start = int(start)
            end = int(end)
        except (TypeError, ValueError):
            raise ValueError("invalid segment")
        if start < 0 or end < start:
            raise ValueError("invalid segment")
        normalized.append({"start": start, "end": end})
    normalized.sort(key=lambda item: (item["start"], item["end"]))
    for previous, current in zip(normalized, normalized[1:]):
        if current["start"] <= previous["end"]:
            raise ValueError("overlapping segments")
    return normalized


def compute_manual_target(segments, fps, model_max=100, hard_max=24):
    if model_max <= 0:
        return 0
    normalized = validate_segments(segments)
    if not normalized:
        return 0
    total_frames = sum(item["end"] - item["start"] + 1 for item in normalized)
    if fps <= 0:
        fps = 1.0
    total_seconds = total_frames / float(fps)
    base = min(hard_max, math.ceil(total_seconds / 2.0))
    target = min(model_max, max(len(normalized), base), total_frames)
    return max(0, int(target))


def allocate_segment_counts(lengths, target):
    count = len(lengths)
    if count == 0:
        return []
    if target < count:
        raise ValueError("target is smaller than segment count")
    counts = [1] * count
    remaining = int(target) - count
    if remaining <= 0:
        return counts
    total_length = sum(max(1, int(length)) for length in lengths)
    quotas = [remaining * max(1, int(length)) / total_length for length in lengths]
    floors = [int(quota) for quota in quotas]
    for index, value in enumerate(floors):
        counts[index] += value
    leftover = remaining - sum(floors)
    order = sorted(
        range(count),
        key=lambda index: (quotas[index] - floors[index], lengths[index]),
        reverse=True,
    )
    for index in order[:leftover]:
        counts[index] += 1
    return counts


def _evenly_spaced_frames(start, end, count):
    length = end - start + 1
    if count <= 0:
        return []
    if count >= length:
        return list(range(start, end + 1))
    if count == 1:
        return [(start + end) // 2]
    frames = sorted(set(
        round(start + index * (end - start) / (count - 1))
        for index in range(count)
    ))
    if len(frames) < count:
        for frame in range(start, end + 1):
            if frame not in frames:
                frames.append(frame)
            if len(frames) >= count:
                break
        frames = sorted(set(frames))[:count]
    return frames


def _select_segment_frames(start, end, count, candidate_frames):
    length = end - start + 1
    count = min(int(count), length)
    if count <= 0:
        return []
    if count >= length:
        return list(range(start, end + 1))

    candidates = sorted(set(
        int(frame) for frame in candidate_frames
        if start <= int(frame) <= end
    ))
    if len(candidates) >= count:
        return _evenly_pick(candidates, count)

    selected = list(candidates)
    for frame in _evenly_spaced_frames(start, end, count):
        if frame not in selected:
            selected.append(frame)
    if len(selected) < count:
        for frame in range(start, end + 1):
            if frame not in selected:
                selected.append(frame)
            if len(selected) >= count:
                break
    return sorted(set(selected))[:count]


def select_manual_segment_frame_times(
    segments,
    fps,
    keyframe_times=None,
    scene_times=None,
    target=None,
    model_max=100,
    hard_max=24,
):
    normalized = validate_segments(segments)
    if not normalized or fps <= 0:
        return []
    total_frames = sum(item["end"] - item["start"] + 1 for item in normalized)
    if target is None:
        target = compute_manual_target(normalized, fps, model_max=model_max, hard_max=hard_max)
    target = min(int(target), total_frames, int(model_max))
    if target <= 0:
        return []
    counts = allocate_segment_counts(
        [item["end"] - item["start"] + 1 for item in normalized],
        target,
    )
    candidate_frames = set()
    for time_value in list(scene_times or []) + list(keyframe_times or []):
        try:
            candidate_frames.add(round(float(time_value) * float(fps)))
        except (TypeError, ValueError):
            pass
    times = []
    for segment, count in zip(normalized, counts):
        for frame in _select_segment_frames(
            segment["start"], segment["end"], count, candidate_frames
        ):
            times.append(round(frame / float(fps), 6))
    return sorted(set(times))
