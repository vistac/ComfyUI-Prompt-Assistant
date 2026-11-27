"""
工具函式模組
整合錯誤處理、影像處理、常量定義等通用工具
"""

import json
import base64
import sys
import os
import shutil
import re
import io
from io import BytesIO
from PIL import Image
from typing import Optional, Dict, Any
import time
import random
import threading

# 修復 Windows 終端編碼問題
# 解決 GBK 編碼導致的 emoji 和特殊字元輸出錯誤
if sys.platform == 'win32' and sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
        sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')
    except Exception:
        pass  # 靜默失敗，保持原有編碼


# ==================== 統一顯示寬度計算 ====================

def get_display_width(text: str) -> int:
    """
    計算字串在終端中的顯示寬度（中文及部分 emoji 佔2格，ASCII 佔1格）
    """
    width = 0
    for char in text:
        # 常見的中文字元編碼範圍
        if ord(char) > 0x7F:
            width += 2
        else:
            width += 1
    return width


# ==================== 統一日誌字首常量 ====================
# 所有模組從此處匯入，確保日誌格式一致

PREFIX = "✨"
ERROR_PREFIX = "✨-❌"
PROCESS_PREFIX = "✨"
REQUEST_PREFIX = "✨"
WARN_PREFIX = "✨-⚠️"


# ==================== 任務型別常量 ====================
TASK_TRANSLATE = "翻譯"
TASK_EXPAND = "提示詞優化"
TASK_IMAGE_CAPTION = "影像反推"
TASK_VIDEO_CAPTION = "影片反推"


# ==================== 請求來源常量 ====================
SOURCE_NODE = "節點-"
SOURCE_FRONTEND = "前端-"


# ==================== 統一日誌訊息函式 ====================

def log_prepare(
    task_type: str,
    request_id: str,
    source: str,
    service_name: str,
    model_name: str = None,
    rule_name: str = None,
    extra: dict = None
) -> None:
    """
    輸出統一格式的準備日誌（換行輸出）

    格式: ✨ 🟡 {來源}{任務}準備 | 服務:{service} | 模型:{model} | 規則:{rule} | ID:{id}
    """
    # 強制回到行首並清除目前行，確保不與之前的 progress 衝突
    print(f"\r{_ANSI_CLEAR_EOL}", end="")

    parts = [f"{PREFIX} 🟡 {source}{task_type}準備"]
    parts.append(f"服務:{service_name}")

    if model_name:
        parts.append(f"模型:{model_name}")
    if rule_name:
        parts.append(f"規則:{rule_name}")

    parts.append(f"ID:{request_id}")

    # 處理額外欄位
    if extra:
        for key, value in extra.items():
            parts.append(f"{key}:{value}")

    print(f"{parts[0]} | {' | '.join(parts[1:])}", flush=True)


def log_complete(
    task_type: str,
    request_id: str,
    service_name: str,
    char_count: int,
    elapsed_ms: int,
    model_unloaded: bool = None,
    source: str = None
) -> None:
    """
    輸出統一格式的完成日誌（換行輸出）

    格式: ✨ ✅ {來源}{任務}完成 | 服務:{service} | ID:{id} | 字元:{count} | 耗時:{time}
    """
    # 強制回到行首且不換行清空目前行，然後輸出新訊息
    print(f"\r{_ANSI_CLEAR_EOL}", end="")

    elapsed_str = format_elapsed_time(elapsed_ms)
    source_str = source if source else ""
    parts = [f"{PREFIX} ✅ {source_str}{task_type}完成"]
    parts.append(f"服務:{service_name}")
    parts.append(f"ID:{request_id}")
    parts.append(f"字元:{char_count}")
    parts.append(f"耗時:{elapsed_str}")

    # Ollama 模型解除安裝狀態
    if model_unloaded is not None:
        unload_text = "模型已解除安裝" if model_unloaded else "模型保留"
        parts.append(unload_text)

    print(f"{parts[0]} | {' | '.join(parts[1:])}", flush=True)


def log_error(
    task_type: str,
    request_id: str,
    error_msg: str,
    source: str = None
) -> None:
    """
    輸出統一格式的錯誤日誌（換行輸出）
    """
    # 強制回到行首並清除目前行
    print(f"\r{_ANSI_CLEAR_EOL}", end="")
    source_str = source if source else ""
    print(f"{PREFIX} ❌ {source_str}{task_type}失敗 | ID:{request_id} | 錯誤:{error_msg}", flush=True)


def generate_request_id(req_type: str, service_type: Optional[str] = None, node_id: str = "0") -> str:
    """
    生成統一格式的請求ID
    格式: 請求型別_服務型別(可選)_NodeID_四位時間戳
    示例: trans_llm_12_3456
    """
    timestamp = str(int(time.time()))[-4:]
    parts = [req_type]
    if service_type:
        parts.append(service_type)
    parts.append(str(node_id))
    parts.append(timestamp)
    return "_".join(parts)


# ---日誌格式化輔助函式---

def simplify_model_name(model: str) -> str:
    """
    簡化模型名稱顯示

    示例:
        huihui_ai/qwen3-vl-abliterated:8b -> qwen3-vl-8b
        huihui_ai/qwen3-abliterated:14b -> qwen3-14b

    引數:
        model: 完整模型名稱

    返回:
        簡化後的模型名稱
    """
    if '/' in model:
        model = model.split('/')[-1]
    if ':' in model:
        name, size = model.split(':')
        # 移除常見字尾
        name = name.replace('-abliterated', '').replace('-instruct', '').replace('-chat', '')
        return f"{name}-{size}"
    return model

def format_model_with_thinking(model: str, thinking_disabled: bool = False) -> str:
    """
    格式化模型名稱，如果關閉思維鏈則新增🗯標識

    引數:
        model: 模型名稱
        thinking_disabled: 是否關閉思維鏈

    返回:
        格式化後的模型名稱
    """
    simplified = simplify_model_name(model)
    if thinking_disabled:
        return f"{simplified}💭"
    return simplified

def format_elapsed_time(elapsed_ms: int) -> str:
    """
    格式化耗時顯示

    引數:
        elapsed_ms: 毫秒數

    返回:
        格式化後的時間字串（如 "6.5s"）
    """
    return f"{elapsed_ms/1000:.1f}s"


# ====================進度日誌系統====================
# 統一的進度條管理器，支援單行覆蓋重新整理

# ---ANSI 控制序列---
_ANSI_CLEAR_EOL = "\033[K"  # 清除從游標位置到行末的內容

# ---全域性狀態：追蹤上一次輸出長度（使用鎖保護以支援併發）---
_global_last_output_len = 0
_progress_lock = threading.Lock()


# ---Windows 虛擬終端初始化---
def _enable_windows_vt():
    """
    啟用 Windows 虛擬終端處理
    解決 Windows CMD/PowerShell 中 ANSI 轉義序列相容性問題
    """
    if os.name == 'nt':
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.GetStdHandle(-11)  # STD_OUTPUT_HANDLE
            mode = ctypes.c_ulong()
            kernel32.GetConsoleMode(handle, ctypes.byref(mode))
            kernel32.SetConsoleMode(handle, mode.value | 0x0004)  # ENABLE_VIRTUAL_TERMINAL_PROCESSING
        except Exception:
            pass

_enable_windows_vt()


class ProgressBar:
    """
    統一進度條管理器

    管理請求的完整生命週期：等待 → 生成 → 完成
    透過 streaming 引數控制重新整理頻率：
    - streaming=True: 高頻重新整理（每次更新都重新整理）
    - streaming=False: 僅在狀態變化時重新整理（等待→生成→完成）

    兩種模式都使用單行覆蓋（\r），區別僅在於重新整理頻率
    """

    # 狀態常量
    STATE_WAITING = "waiting"
    STATE_GENERATING = "generating"
    STATE_DONE = "done"
    def __init__(
        self,
        request_id: str,
        service_name: str,
        extra_info: str = None,
        streaming: bool = True,
        task_type: str = None,
        source: str = None
    ):
        """
        建立進度條

        引數:
            request_id: 請求ID
            service_name: 服務名稱（如 Ollama, OpenAI）
            extra_info: 額外資訊（如 Context:2048 | Timeout:60s）
            streaming: True=高頻重新整理，False=僅狀態變化時重新整理
            task_type: 任務型別（用於統一日誌）
            source: 來源（前端/節點）
        """
        self._request_id = request_id
        self._service_name = service_name
        self._extra_info = extra_info
        self._streaming = streaming
        self._task_type = task_type
        self._source = source

        self._state = self.STATE_WAITING
        self._char_count = 0
        self._start_time = time.perf_counter()
        self._last_refresh_time = 0.0  # 新增：記錄最後一次重新整理時間，用於限流
        self._closed = False
        self._stop_event = threading.Event()
        self._timer_thread = None

        # 1. 重置全域性長度，開始新一輪進度跟蹤
        with _progress_lock:
            global _global_last_output_len
            _global_last_output_len = 0

        # 立即顯示"等待響應"
        self._refresh(force=True)

        # 僅在流式模式下啟動定時重新整理執行緒（非流式模式採用靜態日誌，無需跳秒重新整理）
        if self._streaming:
            self._timer_thread = threading.Thread(target=self._timer_loop, daemon=True)
            self._timer_thread.start()

    def _format_elapsed(self) -> str:
        """格式化耗時"""
        elapsed_sec = time.perf_counter() - self._start_time
        if elapsed_sec < 60:
            return f"{elapsed_sec:.1f}s"
        else:
            minutes = int(elapsed_sec // 60)
            seconds = int(elapsed_sec % 60)
            return f"{minutes}m{seconds}s"

    def _render(self) -> str:
        """渲染目前進度條內容"""
        elapsed = self._format_elapsed()

        if self._state == self.STATE_WAITING:
            # 等待響應：✨ 🟠 等待Ollama響應...
            # 流式模式下新增計時，非流式模式保持靜態
            base = f"{PREFIX} 🟠 等待{self._service_name}響應..."
            if not self._streaming:
                return base

            if self._extra_info:
                return f"{base} | {self._extra_info} | {elapsed}"
            else:
                return f"{base} | {elapsed}"

        elif self._state == self.STATE_GENERATING:
            # 流式模式：顯示字元數和時間
            # 靜態模式：只顯示簡單的 "生成中..."
            if self._streaming:
                return f"{PREFIX} 🔵 生成中 | {self._char_count}字元 | {elapsed}"
            else:
                return f"{PREFIX} 🔵 生成中..."

        else:
            return ""

    def _refresh(self, force: bool = False) -> None:
        """內部重新整理方法：單行覆蓋輸出"""
        if self._closed:
            return

        # 降頻處理：如果非強制重新整理，則限制最高頻率為 0.3 秒一次，避免因環境不支援動態覆蓋而瘋狂刷屏
        now = time.perf_counter()
        if not force and (now - self._last_refresh_time < 0.3):
            return

        self._last_refresh_time = now

        output = self._render()
        if not output:
            return

        with _progress_lock:
            global _global_last_output_len
            # 計算目前內容的顯示寬度（解決中文/emoji 導致的 len() 不准問題）
            current_width = get_display_width(output)

            # 用空格填充以覆蓋上一次更長的輸出（兜底方案，應對 ANSI 失效）
            padding = ""
            if _global_last_output_len > current_width:
                padding = " " * (_global_last_output_len - current_width)

            # 使用 \r 回到行首，先發一次 ANSI 清行（如果環境支援，瞬間清空）
            # 再輸出內容 + 空格填充（應對 ANSI 失效）+ 再次清行（防止尾部殘留）
            # 增加 2 個空格緩衝避免與其他日誌粘連
            print(f"\r{_ANSI_CLEAR_EOL}{output}{padding}{_ANSI_CLEAR_EOL}  ", end='', flush=True)

            # 記錄本次顯示的寬度（包含緩衝空格）
            _global_last_output_len = current_width + len(padding)

    def _stop_timer(self):
        """停止計時器執行緒"""
        self._stop_event.set()
        # 強制將狀態標為已關閉，防止重入
        self._closed = True

    def _timer_loop(self):
        """後台執行緒：僅在流式模式下定期重新整理計時"""
        try:
            while not self._stop_event.is_set() and not self._closed:
                # 定時重新整理目前內容（主要用於更新 WAITING 階段的時間）
                self._refresh(force=True)

                # 降低重新整理頻率：每 0.3 秒重新整理一次，大幅減少不支援動態覆蓋時的刷屏
                if self._stop_event.wait(0.3):
                    break
        except Exception:
            pass # 守護執行緒異常不應影響主流程

    def set_generating(self, char_count: int = 0) -> None:
        """
        切換到"生成中"狀態

        引數:
            char_count: 目前字元數
        """
        if self._closed or self._state == self.STATE_GENERATING:
            return

        self._state = self.STATE_GENERATING
        self._char_count = char_count
        self._refresh(force=True)  # 狀態變化時總是強制重新整理

    def update(self, char_count: int) -> None:
        """
        更新字元數

        流式模式：每次呼叫都重新整理
        靜態模式：不重新整理（避免刷屏）

        引數:
            char_count: 目前字元數
        """
        if self._closed:
            return

        self._char_count = char_count

        # 流式模式：高頻重新整理 (實際頻率受 _refresh 內的降頻限制)
        if self._streaming:
            self._refresh(force=False)
        # 靜態模式：不在這裡重新整理，只有狀態變化時才重新整理

    def done(self, message: str = None, char_count: int = None, elapsed_ms: int = None) -> None:
        """
        完成請求

        引數:
            message: 自訂完成訊息（可選）
            char_count: 最終字元數（可選）
            elapsed_ms: 耗時毫秒（可選，不傳則自動計算）
        """
        if self._closed:
            return

        self._stop_timer()
        self._state = self.STATE_DONE


        # 重置全域性長度
        with _progress_lock:
            global _global_last_output_len
            _global_last_output_len = 0

        # 如果提供了 task_type，則使用統一日誌
        if hasattr(self, '_task_type') and self._task_type:
            log_complete(
                self._task_type or "任務",
                self._request_id,
                self._service_name,
                char_count if char_count is not None else self._char_count,
                elapsed_ms if elapsed_ms is not None else int((time.perf_counter() - self._start_time) * 1000),
                source=getattr(self, '_source', None)
            )
            return

        # 降級相容：原始 done 邏輯
        # 計算耗時
        if elapsed_ms is not None:
            elapsed = format_elapsed_time(elapsed_ms)
        else:
            elapsed = self._format_elapsed()

        # 使用傳入的字元數或目前記錄的字元數
        final_count = char_count if char_count is not None else self._char_count

        # 生成完成訊息
        if message:
            final_msg = message
        else:
            final_msg = f"{PREFIX} ✅ 完成 | 服務:{self._service_name} | ID:{self._request_id} | 字元:{final_count} | 耗時:{elapsed}"

        # 直接呼叫 log_complete 的思想：換行輸出，不覆蓋之前的內容
        print(f"\r{_ANSI_CLEAR_EOL}{final_msg}", flush=True)

    def error(self, message: str) -> None:
        """
        輸出錯誤訊息（換行輸出，不覆蓋）

        引數:
            message: 錯誤訊息
        """
        if self._closed:
            return

        self._stop_timer()


        # 重置全域性長度
        with _progress_lock:
            global _global_last_output_len
            _global_last_output_len = 0

        # 如果提供了 task_type，則使用統一日誌
        if hasattr(self, '_task_type') and self._task_type:
            log_error(self._task_type or "任務", self._request_id, message, source=getattr(self, '_source', None))
            return

        # 降級模式
        print(f"\r{_ANSI_CLEAR_EOL}{message}", flush=True)

    def cancel(self, message: str = None) -> None:
        """
        取消請求（換行輸出，不覆蓋）

        引數:
            message: 自訂取消訊息（可選）
        """
        if self._closed:
            return

        self._stop_timer()


        # 重置全域性長度
        with _progress_lock:
            global _global_last_output_len
            _global_last_output_len = 0

        cancel_msg = message or "任務被取消"

        # 如果提供了 task_type，則使用統一日誌
        if hasattr(self, '_task_type') and self._task_type:
            log_error(self._task_type or "任務", self._request_id, cancel_msg, source=getattr(self, '_source', None))
            return

        # 降級模式
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} {cancel_msg} | ID:{self._request_id}", flush=True)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        if not self._closed:
            # 退出上下文時，如果沒有顯式呼叫 done/error，則視為成功完成
            self.done()

    def __del__(self):
        """解構函式：確保物件被回收時停止計時器"""
        try:
            # 僅在計時器還在執行時嘗試停止
            if hasattr(self, '_stop_event') and not self._stop_event.is_set():
                self._stop_timer()
        except:
            pass








# HTTP狀態碼到中文錯誤資訊的對映
HTTP_STATUS_CODE_MESSAGES = {
    400: "請求無效",
    401: "身份驗證失敗-請檢查您的API Key是否正確。",
    403: "無許可權訪問-您沒有許可權訪問此資源。",
    404: "請求的資源不存在",
    429: "請求頻率過高-您已超出速率限制，請稍後再試。",
    500: "伺服器內部錯誤- 服務提供商端發生未知問題。",
    502: "閘道器錯誤",
    503: "服務不可用- 伺服器目前無法處理請求，請稍後重試。",
    504: "閘道器超時",
}

# ---錯誤處理函式---

def _is_auth_error(error_text: str) -> bool:
    """
    檢查錯誤資訊是否為認證相關錯誤

    引數:
        error_text: 錯誤文字（小寫）

    返回:
        bool: 是否為認證錯誤
    """
    auth_keywords = [
        'invalid token',
        'authorization',
        'authenticate',
        'api key',
        'api_key',
        'unauthorized',
        'auth failed',
        'invalid key',
        'missing key',
        'invalid credentials',
        '身份驗證',
        '認證失敗',
        'token'
    ]
    return any(keyword in error_text for keyword in auth_keywords)

def format_api_error(e: Exception, provider_display_name: str) -> str:
    """
    格式化來自API的錯誤資訊
    純httpx實現，不依賴openai庫

    引數:
        e: 異常物件
        provider_display_name: 服務商顯示名稱

    返回:
        str: 格式化後的錯誤資訊
    """
    # 處理編碼異常
    if isinstance(e, UnicodeEncodeError):
        return f"{provider_display_name} 網路請求編碼異常: 檢測到非法字元 (\u2026 或其他非 ASCII 字元)。請檢查服務商設定中的 API Key 或 URL 是否包含多餘的省略號、引號或空格。"

    # 處理httpx的HTTP錯誤
    try:
        import httpx
        if isinstance(e, httpx.HTTPStatusError):
            status_code = e.response.status_code
            message = HTTP_STATUS_CODE_MESSAGES.get(status_code, "未知HTTP錯誤")

            error_details_str = ""
            detail_msg = ""

            try:
                error_details = e.response.json()
                detail_msg = error_details.get("message", "")
                if isinstance(error_details.get("error"), dict):
                    detail_msg = error_details["error"].get("message", detail_msg)

                if detail_msg:
                    error_details_str = f" | 詳情: {detail_msg}"
            except (json.JSONDecodeError, AttributeError):
                try:
                    if hasattr(e.response, 'text') and e.response.text:
                        detail_msg = e.response.text[:200]
                        error_details_str = f" | 原始響應: {detail_msg}"
                except Exception:
                    pass

            # ---智慧識別認證錯誤並提供友好提示---
            combined_error_text = f"{message} {detail_msg}".lower()
            if status_code == 401 or _is_auth_error(combined_error_text):
                return f"{provider_display_name} 認證失敗: 未設定API Key或API Key無效，請在服務商設定中填寫正確的API Key"

            return f"{provider_display_name} API錯誤: {message} (狀態碼: {status_code}){error_details_str}"
    except Exception:
        pass

    # 對於其他型別的異常，返回其型別和基本資訊
    return f"{provider_display_name} 服務請求異常: ({type(e).__name__}) {str(e)}"


# ---影像處理函式---

def get_optimal_image_params(image_count: int = 1) -> tuple:
    """
    根據影像數量智慧計算最佳的解析度和品質引數
    目標：保證API能返回完整結果，同時儘可能保持影像品質

    引數:
        image_count: 影像數量 (1-32)

    返回:
        tuple: (max_size: tuple, quality: int, compression_level: str)
    """
    if image_count <= 1:
        # 單圖：使用中等品質
        return (1024, 1024), 75, "中等"
    elif image_count <= 3:
        # 1-3幀：保持較高品質
        return (1024, 1024), 70, "較高"
    elif image_count <= 6:
        # 4-6幀：降低解析度，保持中等品質
        return (768, 768), 70, "中等"
    elif image_count <= 10:
        # 7-10幀：進一步降低解析度和品質
        return (640, 640), 65, "較低"
    elif image_count <= 16:
        # 11-16幀：使用低解析度
        return (512, 512), 60, "低"
    else:
        # 17-32幀：最大壓縮，保證能處理
        return (480, 480), 55, "極低"


def preprocess_image(
    image_data: str,
    max_size: tuple = None,  # 改為可選，支援自動計算
    quality: int = None,  # 改為可選，支援自動計算
    request_id: Optional[str] = None,
    silent: bool = False,
    image_count: int = 1  # 新增：總影像數量，用於動態調整
) -> str:
    """
    預處理影像資料（壓縮和調整大小）

    引數:
        image_data: Base64編碼的影像資料
        max_size: 最大尺寸，預設為None（自動計算）
        quality: JPEG壓縮品質 (1-100)，預設為None（自動計算）
        request_id: 請求ID，用於日誌輸出
        silent: 是否靜默模式（不輸出日誌）
        image_count: 總影像數量，用於多圖場景的智慧優化

    返回:
        str: 處理後的影像資料
    """
    try:
        # 智慧計算最佳引數
        if max_size is None or quality is None:
            optimal_size, optimal_quality, compression_level = get_optimal_image_params(image_count)
            max_size = max_size or optimal_size
            quality = quality or optimal_quality
        else:
            compression_level = "自訂"

        # 檢查是否為base64編碼的影像資料
        if image_data.startswith('data:image'):
            # 提取base64資料
            header, encoded = image_data.split(",", 1)
            image_bytes = base64.b64decode(encoded)
            original_bytes = len(image_bytes)

            # 開啟影像
            img = Image.open(BytesIO(image_bytes))
            original_size = img.size

            # 計算縮放比例
            if img.size[0] > max_size[0] or img.size[1] > max_size[1]:
                img.thumbnail(max_size, Image.Resampling.LANCZOS)

            # 轉換為RGB（如果是RGBA）
            if img.mode in ('RGBA', 'LA', 'P'):
                background = Image.new('RGB', img.size, (255, 255, 255))
                if img.mode == 'P':
                    img = img.convert('RGBA')
                background.paste(img, mask=img.split()[-1] if img.mode in ('RGBA', 'LA') else None)
                img = background

            # 壓縮影像
            buffer = BytesIO()
            img.save(buffer, format="JPEG", quality=quality, optimize=True)
            compressed_bytes = buffer.getvalue()
            compressed_size = len(compressed_bytes)

            # 編碼為base64
            compressed_b64 = base64.b64encode(compressed_bytes).decode('utf-8')
            processed_image_data = f"data:image/jpeg;base64,{compressed_b64}"

            # 輸出日誌
            if not silent:
                compression_ratio = (1 - compressed_size / original_bytes) * 100 if original_bytes > 0 else 0

                # 多圖場景顯示壓縮等級
                if image_count > 1:
                    print(
                        f"{REQUEST_PREFIX} 🟡 影像預處理 | "
                        f"尺寸:{original_size}→{img.size} | "
                        f"大小:{original_bytes/1024:.1f}KB→{compressed_size/1024:.1f}KB | "
                        f"壓縮率:{compression_ratio:.1f}% | "
                        f"等級:{compression_level} ({image_count}幀)"
                    )
                else:
                    print(
                        f"{REQUEST_PREFIX} 🟡 影像預處理完成 | "
                        f"尺寸:{original_size}→{img.size} | "
                        f"大小:{original_bytes/1024:.1f}KB→{compressed_size/1024:.1f}KB | "
                        f"壓縮率:{compression_ratio:.1f}%"
                    )

            return processed_image_data

        # 如果不是base64編碼的影像資料，直接返回
        return image_data

    except Exception as e:
        if not silent:
            print(f"{WARN_PREFIX} ❌影像預處理失敗 | 請求ID:{request_id} | 錯誤:{str(e)}")
        # 預處理失敗時返回原始影像資料
        return image_data


def get_model_max_images(model: str) -> int:
    """
    根據模型名稱推斷最大支援影像數

    策略：樂觀預設，已知模型給精確上限，未知模型給安全預設值(10)
    """
    model_lower = (model or "").lower()

    # Gemini系列：超大上下文支援大量影像
    if "gemini" in model_lower or "google" in model_lower:
        return 3000

    # Qwen系列：直接給予 100 張上限
    if "qwen" in model_lower:
        return 100

    # 智譜GLM系列
    if "glm" in model_lower:
        if "4.6v" in model_lower:
            return 100
        return 5

    # GPT-4 / GPT-5 系列
    if "gpt-4" in model_lower or "gpt-5" in model_lower:
        return 100

    # Claude 系列
    if "claude" in model_lower:
        return 20

    # Grok 系列
    if "grok" in model_lower:
        return 20

    # 含視覺關鍵詞的模型（兜底）
    if any(keyword in model_lower for keyword in ["vision", "visual", "vl", "multimodal"]):
        return 100

    # 預設：樂觀允許，給安全上限 10
    return 10


def check_multi_image_support(provider: str, model: str) -> tuple:
    """
    相容保留的舊 API，內部路由到 get_model_max_images。
    """
    limit = get_model_max_images(model)
    return (True, limit)
