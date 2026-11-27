"""
影像處理工具模組
提供影像tensor轉換、雜湊計算等通用影像處理方法
"""

import base64
import hashlib
from io import BytesIO
from typing import Optional

import numpy as np
import torch
from PIL import Image


def tensor_to_base64(image_tensor: torch.Tensor, quality: int = 95) -> str:
    """
    將影像tensor轉換為base64編碼的data URL
    
    引數:
        image_tensor: 影像tensor,形狀為 [H, W, C] 或 [B, H, W, C]
        quality: JPEG壓縮品質 (1-100),預設95
    
    返回:
        base64編碼的data URL,格式: "data:image/jpeg;base64,..."
    """
    # 如果是4D tensor,取第一張圖片
    if len(image_tensor.shape) == 4:
        image_tensor = image_tensor[0]
    
    # 轉換為numpy陣列並縮放到0-255範圍
    image_np = (image_tensor.cpu().numpy() * 255).astype(np.uint8)
    
    # 建立PIL影像
    image = Image.fromarray(image_np)
    
    # 轉換為JPEG格式的位元組流
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=quality)
    
    # 轉換為base64編碼
    encoded_image = base64.b64encode(buffer.getvalue()).decode('utf-8')
    
    # 返回帶有MIME型別的data URL
    return f"data:image/jpeg;base64,{encoded_image}"


def compute_image_hash(image_tensor: Optional[torch.Tensor]) -> str:
    """
    計算影像tensor的雜湊值,用於 IS_CHANGED 檢測
    
    演算法: 只使用第一幀的中心區域作為雜湊計算依據,避免計算量過大
    
    引數:
        image_tensor: 影像tensor,形狀為 [B, H, W, C] 或 None
    
    返回:
        MD5雜湊值的十六進位制字串,如果輸入為None或計算失敗則返回 "0"
    """
    if image_tensor is None:
        return "0"
    
    try:
        if len(image_tensor.shape) == 4:
            # 取第一幀的中心區域作為雜湊計算依據
            h, w = image_tensor.shape[1:3]
            center_h, center_w = h // 2, w // 2
            size = min(100, h // 4, w // 4)  # 限制計算區域大小
            
            img_data = image_tensor[0,
                                   max(0, center_h - size):min(h, center_h + size),
                                   max(0, center_w - size):min(w, center_w + size),
                                   0].cpu().numpy().tobytes()
            return hashlib.md5(img_data).hexdigest()
        else:
            # 如果不是4D tensor,使用整個tensor的雜湊
            img_data = image_tensor.cpu().numpy().tobytes()
            return hashlib.md5(img_data).hexdigest()
    except Exception:
        return "0"
