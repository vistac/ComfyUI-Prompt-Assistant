"""
影片幀提取工具模組
提供基於幀索引的精確幀提取功能
使用 imageio 替代 cv2 以減少依賴衝突並提高相容性
"""

import imageio
import base64
import os
from io import BytesIO
from PIL import Image
import numpy as np


# ---幀提取核心功能---

def extract_frame_by_index(video_path, frame_index, force_rate=0):
    """
    從影片中提取指定幀索引的影像
    
    Args:
        video_path: 影片檔案路徑
        frame_index: 目標幀索引（基於 force_rate 後的幀序列）
        force_rate: 強制幀率，0 表示使用原始幀率
    
    Returns:
        dict: {success, data (base64 JPEG), width, height} 或 {success, error}
    """
    reader = None
    try:
        # 使用 imageio 讀取影片
        reader = imageio.get_reader(video_path, 'ffmpeg')
        meta = reader.get_meta_data()
        
        # 取得原始影片屬性
        original_fps = meta.get('fps', 0)
        total_original_frames = 0
        try:
            total_original_frames = reader.count_frames()
        except Exception:
            # 如果無法取得幀數，嘗試從時長和幀率計算
            duration = meta.get('duration', 0)
            if duration > 0 and original_fps > 0:
                total_original_frames = int(duration * original_fps)
        
        if original_fps <= 0:
            if reader: reader.close()
            return {"success": False, "error": "無法取得影片幀率"}
        
        # 計算實際要讀取的原始幀位置
        if force_rate > 0 and abs(force_rate - original_fps) > 0.1:
            # force_rate 會改變幀取樣：從原始幀中按比例抽取
            # 幀索引 i 對應的原始幀位置 = i * (original_fps / force_rate)
            actual_frame_pos = int(frame_index * (original_fps / force_rate))
        else:
            actual_frame_pos = frame_index
        
        # 邊界檢查
        if total_original_frames > 0:
            if actual_frame_pos >= total_original_frames:
                actual_frame_pos = total_original_frames - 1
        if actual_frame_pos < 0:
            actual_frame_pos = 0
            
        # 讀取幀
        try:
            frame = reader.get_data(actual_frame_pos)
        except (IndexError, ValueError):
            # 如果超出範圍，嘗試讀取最後一幀
            try:
                frame = reader.get_data(0)  # 兜底
            except Exception:
                if reader: reader.close()
                return {"success": False, "error": f"無法讀取幀 {actual_frame_pos}"}
        
        if frame is None:
            if reader: reader.close()
            return {"success": False, "error": f"讀取到的幀為空 {actual_frame_pos}"}
        
        # imageio 返回的 frame 是 RGB 格式的 numpy 陣列
        # 轉換為 PIL Image 進行處理
        img = Image.fromarray(frame)
        
        # 編碼為 JPEG
        buffer = BytesIO()
        img.save(buffer, format="JPEG", quality=60)
        
        # Base64 編碼
        base64_data = base64.b64encode(buffer.getvalue()).decode('utf-8')
        
        width, height = img.size
        
        return {
            "success": True,
            "data": base64_data,
            "width": width,
            "height": height,
            "frame_index": frame_index,
            "actual_frame_pos": actual_frame_pos
        }
        
    except Exception as e:
        return {"success": False, "error": str(e)}
    finally:
        if reader:
            try:
                reader.close()
            except Exception:
                pass


def get_video_frame_info(video_path, force_rate=0):
    """
    取得影片幀相關資訊
    
    Args:
        video_path: 影片檔案路徑
        force_rate: 強制幀率
    
    Returns:
        dict: {success, original_fps, force_fps, total_frames, duration}
    """
    reader = None
    try:
        reader = imageio.get_reader(video_path, 'ffmpeg')
        meta = reader.get_meta_data()
        
        original_fps = meta.get('fps', 0)
        duration = meta.get('duration', 0)
        
        try:
            total_original_frames = reader.count_frames()
        except Exception:
            if duration > 0 and original_fps > 0:
                total_original_frames = int(duration * original_fps)
            else:
                total_original_frames = 0
        
        if original_fps <= 0:
            # 某些格式可能沒有 fps，嘗試從時長和總幀數反推
            if duration > 0 and total_original_frames > 0:
                original_fps = total_original_frames / duration
            else:
                if reader: reader.close()
                return {"success": False, "error": "無法取得影片幀率"}
        
        if duration <= 0:
            if original_fps > 0 and total_original_frames > 0:
                duration = total_original_frames / original_fps
        
        # 計算 force_rate 後的實際幀數
        if force_rate > 0:
            actual_fps = force_rate
            actual_total_frames = int(duration * force_rate)
        else:
            actual_fps = original_fps
            actual_total_frames = total_original_frames
        
        return {
            "success": True,
            "original_fps": original_fps,
            "actual_fps": actual_fps,
            "original_total_frames": total_original_frames,
            "actual_total_frames": actual_total_frames,
            "duration": duration
        }
        
    except Exception as e:
        return {"success": False, "error": str(e)}
    finally:
        if reader:
            try:
                reader.close()
            except Exception:
                pass


# ---影片自動抽幀（scene / keyframe / uniform fallback）---

import re
import shutil
import subprocess

from .video_sampling import (
    compute_manual_target, compute_target_frame_count,
    select_caption_frame_times, select_manual_segment_frame_times,
)


def _ffmpeg_exe():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return shutil.which("ffmpeg")


def _ffprobe_exe():
    return shutil.which("ffprobe")


def get_keyframe_times(video_path, timeout=120):
    ffprobe = _ffprobe_exe()
    if not ffprobe:
        return []
    cmd = [
        ffprobe, "-v", "error", "-select_streams", "v:0",
        "-skip_frame", "nokey",
        "-show_entries", "frame=best_effort_timestamp_time",
        "-of", "csv=p=0", video_path,
    ]
    try:
        result = subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout, check=False
        )
    except Exception:
        return []
    times = []
    for line in result.stdout.splitlines():
        line = line.strip().strip(",")
        if not line:
            continue
        try:
            times.append(float(line))
        except ValueError:
            pass
    return sorted(set(times))


def detect_scene_times(video_path, threshold=0.3, timeout=180):
    ffmpeg = _ffmpeg_exe()
    if not ffmpeg:
        return []
    cmd = [
        ffmpeg, "-hide_banner", "-i", video_path, "-an", "-sn",
        "-vf", f"select='gt(scene,{threshold})',showinfo",
        "-f", "null", "-",
    ]
    try:
        result = subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout, check=False
        )
    except Exception:
        return []
    times = []
    for match in re.finditer(r"pts_time:([0-9]+(?:\.[0-9]+)?)", result.stderr):
        try:
            times.append(float(match.group(1)))
        except ValueError:
            pass
    return sorted(set(times))


def extract_frame_at_time(video_path, time_value, max_edge=896, quality=3):
    ffmpeg = _ffmpeg_exe()
    if not ffmpeg:
        return None
    cmd = [
        ffmpeg, "-v", "error", "-ss", f"{max(0.0, float(time_value)):.3f}",
        "-i", video_path, "-frames:v", "1",
        "-vf", f"scale='min({int(max_edge)},iw)':-2",
        "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", str(int(quality)), "-",
    ]
    try:
        result = subprocess.run(
            cmd, capture_output=True, timeout=60, check=False
        )
    except Exception:
        return None
    if result.returncode != 0 or not result.stdout:
        return None
    return "data:image/jpeg;base64," + base64.b64encode(result.stdout).decode("utf-8")


def extract_frames_at_times(video_path, times, max_edge=896, quality=3):
    frames = []
    for time_value in times:
        data_url = extract_frame_at_time(
            video_path, time_value, max_edge=max_edge, quality=quality
        )
        if data_url:
            frames.append({"time": float(time_value), "image": data_url})
    return frames


def prepare_video_caption_frames(
    video_path,
    model_max=100,
    hard_max=24,
    scene_threshold=0.3,
    segments=None,
    fps=None,
):
    fps_override = fps
    info = get_video_frame_info(video_path)
    if not info.get("success"):
        return {"success": False, "error": info.get("error", "無法讀取影片資訊")}

    duration = float(info.get("duration") or 0)
    fps = float(info.get("actual_fps") or info.get("original_fps") or 0)
    if duration <= 0 and fps > 0 and info.get("actual_total_frames"):
        duration = float(info["actual_total_frames"]) / fps
    if duration <= 0:
        return {"success": False, "error": "無法取得影片長度"}

    keyframes = get_keyframe_times(video_path)
    scenes = detect_scene_times(video_path, threshold=scene_threshold)
    effective_fps = float(fps_override or fps or info.get("actual_fps") or info.get("original_fps") or 0)
    if segments:
        if effective_fps <= 0:
            return {"success": False, "error": "無法取得影片 fps"}
        try:
            target = compute_manual_target(
                segments, effective_fps, model_max=model_max, hard_max=hard_max
            )
            if target < len(segments):
                return {"success": False, "error": "片段數超過模型可送幀數，請合併片段"}
            times = select_manual_segment_frame_times(
                segments,
                effective_fps,
                keyframe_times=keyframes,
                scene_times=scenes,
                target=target,
                model_max=model_max,
                hard_max=hard_max,
            )
        except ValueError as exc:
            return {"success": False, "error": str(exc)}
    else:
        target = compute_target_frame_count(duration, model_max=model_max, hard_max=hard_max)
        times = select_caption_frame_times(
            duration, keyframe_times=keyframes, scene_times=scenes, target=target
        )
    if not times:
        return {"success": False, "error": "無法選擇影片幀"}

    if len(times) <= 8:
        max_edge = 896
    else:
        max_edge = 768
    frames = extract_frames_at_times(video_path, times, max_edge=max_edge)
    if not frames:
        return {"success": False, "error": "ffmpeg 無法抽出影片幀"}
    return {
        "success": True,
        "duration": duration,
        "fps": fps,
        "target": target,
        "fps": effective_fps,
        "segments": segments or None,
        "keyframes": len(keyframes),
        "scenes": len(scenes),
        "frames": frames,
    }
