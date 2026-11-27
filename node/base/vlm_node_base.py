"""
VLM 節點基類
為 VLM 類節點（影像反推、影片反推等）提供專用基礎能力

V3 遷移說明：
    所有原例項方法（self）均已轉換為類方法（cls），以適配 V3 execute 必須為 @classmethod 的要求。
"""

import asyncio
import threading
from typing import Any, Callable, Dict, Optional

import torch
from comfy.model_management import InterruptProcessingException

from .base_node import BaseNode
from ...utils.image import tensor_to_base64, compute_image_hash
from ...utils.common import format_api_error


class VLMNodeBase(BaseNode):
    """
    VLM 節點基類（V3 Mixin 版本）

    提供 VLM 節點專用功能：
    - VLM Provider 設定取得
    - 影像處理工具方法
    - 影像雜湊計算
    - 統一的非同步任務執行與中斷處理
    - 動態服務/模型列表生成
    """

    @staticmethod
    def get_vlm_service_options():
        """
        取得所有可用的 VLM 服務/模型選項列表

        返回格式: ["智譜/glm-4v-flash", "Ollama/llava:Q6_K", ...]
        所有服務顯示為"服務名/模型名"格式

        返回：
            List[str]: 服務/模型選項列表
        """
        from ...config_manager import config_manager

        options = []
        services = config_manager.get_all_services()

        for service in services:
            service_name = service.get('name', '')

            # 遍歷 vlm_models
            vlm_models = service.get('vlm_models', [])
            for model in vlm_models:
                model_name = model.get('name', '')
                if model_name:
                    # 格式: "服務名/模型名"
                    options.append(f"{service_name}/{model_name}")

        # 如果沒有任何選項，返回預設值避免 ComfyUI 報錯
        if not options:
            options = ["智譜"]

        return options

    @staticmethod
    def parse_service_model(service_model_str: str):
        """
        解析"服務名/模型名"格式的字串

        引數：
            service_model_str: 服務/模型字串，例如 "智譜/glm-4v-flash"

        返回：
            Tuple[str, Optional[str]]: (service_id, model_name)
            - service_id: 服務 ID（如 'zhipu', 'ollama'）
            - model_name: 模型名稱，如果沒有則為 None
        """
        from ...config_manager import config_manager

        # 分割字串
        if '/' in service_model_str:
            service_name, model_name = service_model_str.split('/', 1)
        else:
            service_name = service_model_str
            model_name = None

        # 查詢對應的 service_id
        services = config_manager.get_all_services()
        for service in services:
            if service.get('name') == service_name:
                return service.get('id'), model_name

        # 未找到，返回 None
        return None, None

    @classmethod
    def _get_provider_config(
        cls,
        config_manager: Any,
        provider: str
    ) -> Optional[Dict[str, Any]]:
        """
        取得指定 VLM Provider 的設定

        引數：
            config_manager: 設定管理器例項
            provider: Provider 識別符號（如 'zhipu', 'ollama' 等）

        返回：
            Provider 設定字典，如果未找到則返回 None
        """
        vision_config = config_manager.get_vision_config()

        if 'providers' in vision_config and provider in vision_config['providers']:
            return vision_config['providers'][provider]

        return None

    @classmethod
    def _image_to_base64(cls, image_tensor: torch.Tensor, quality: int = 95) -> str:
        """
        將影像 tensor 轉換為 base64 編碼

        引數：
            image_tensor: 影像 tensor
            quality: JPEG 壓縮品質（1-100）

        返回：
            base64 編碼的 data URL
        """
        return tensor_to_base64(image_tensor, quality)

    @classmethod
    def _compute_image_hash(cls, image_tensor: Optional[torch.Tensor]) -> str:
        """
        計算影像 tensor 的雜湊值（用於 fingerprint_inputs）

        引數：
            image_tensor: 影像 tensor 或 None

        返回：
            MD5 雜湊值的十六進位制字串
        """
        return compute_image_hash(image_tensor)

    @classmethod
    def _run_async_task(
        cls,
        async_func: Callable,
        provider: str,
        *args,
        **kwargs
    ) -> Dict[str, Any]:
        """
        在獨立執行緒中執行非同步任務，並處理中斷

        這個方法封裝了：
        1. 非同步事件迴圈的建立和清理
        2. 中斷異常的捕獲和處理
        3. 普通異常的格式化

        引數：
            async_func: 非同步函式（coroutine function）
            provider: Provider 名稱（用於錯誤格式化）
            *args, **kwargs: 傳遞給 async_func 的引數

        返回：
            {"success": bool, "data": dict, "error": str} 格式的結果
        """
        result_container = {}

        def thread_target():
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            try:
                # 執行非同步任務
                result = loop.run_until_complete(async_func(*args, **kwargs))
                result_container['result'] = result
            except (asyncio.CancelledError, KeyboardInterrupt):
                # 捕獲中斷異常，不格式化錯誤
                print(f"{cls.LOG_PREFIX} 檢測到非同步任務被取消")
                result_container['result'] = {"success": False, "error": "任務被中斷"}
            except Exception as e:
                # 捕獲其他異常，格式化錯誤資訊
                error_message = format_api_error(e, provider)
                result_container['result'] = {"success": False, "error": error_message}
            finally:
                loop.close()

        # 使用基類的執行緒中斷檢測方法
        cls._run_thread_with_interrupt(
            thread_target,
            (),
            task_name="非同步任務"
        )

    @classmethod
    def _run_vision_task(
        cls,
        vision_service_func: Callable,
        provider: str,
        *args,
        **kwargs
    ) -> Dict[str, Any]:
        """
        執行視覺任務（影像/影片分析）的統一方法

        封裝了：
        1. 非同步任務的執行緒執行
        2. 中斷異常的捕獲和處理
        3. API 異常的格式化

        引數：
            vision_service_func: VisionService 的非同步方法（如 analyze_image, analyze_images）
            provider: Provider 名稱（用於錯誤格式化，如 "zhipu"）
            *args, **kwargs: 傳遞給 vision_service_func 的引數

        返回：
            {"success": bool, "data": dict, "error": str} 格式的結果

        異常：
            InterruptProcessingException: 當檢測到使用者中斷時
        """
        def thread_task(result_container, cancel_event):
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            try:
                # 將 cancel_event 傳遞給服務函式
                kwargs['cancel_event'] = cancel_event
                result = loop.run_until_complete(vision_service_func(*args, **kwargs))
                result_container['result'] = result
            except (asyncio.CancelledError, KeyboardInterrupt):
                # 捕獲中斷異常，不格式化錯誤
                print(f"{cls.LOG_PREFIX} 檢測到非同步任務被取消")
                result_container['result'] = {"success": False, "error": "任務被中斷"}
            except Exception as e:
                # 捕獲其他異常，格式化錯誤資訊
                error_message = format_api_error(e, provider)
                result_container['result'] = {"success": False, "error": error_message}
            finally:
                # 清理所有未完成的任務，消除 "Task was destroyed but it is pending" 警告
                try:
                    pending = asyncio.all_tasks(loop)
                    if pending:
                        for task in pending:
                            task.cancel()
                        # 等待任務取消完成，忽略取消錯誤
                        loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
                except Exception:
                    pass
                finally:
                    loop.close()

        # 建立取消事件
        cancel_event = threading.Event()

        # 使用基類的中斷檢測執行
        return cls._execute_with_interrupt(thread_task, (), cancel_event)
