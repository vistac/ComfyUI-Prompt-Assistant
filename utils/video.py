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
