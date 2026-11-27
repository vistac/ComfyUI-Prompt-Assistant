"""
LLM 節點基類
為 LLM 類節點（擴寫、翻譯等）提供專用基礎能力

V3 遷移說明：
    所有原例項方法（self）均已轉換為類方法（cls），以適配 V3 execute 必須為 @classmethod 的要求。
"""

import asyncio
from typing import Any, Callable, Dict, Optional

from .base_node import BaseNode
from ...utils.common import format_api_error


class LLMNodeBase(BaseNode):
    """
    LLM 節點基類（V3 Mixin 版本）

    提供 LLM 節點專用功能：
    - LLM Provider 設定取得
    - LLM 相關的通用邏輯
    - 動態服務/模型列表生成
    """

    @staticmethod
    def get_llm_service_options():
        """
        取得所有可用的 LLM 服務/模型選項列表

        返回格式: ["智譜/glm-4-flash", "Ollama/qwen3:14b", ...]
        所有服務顯示為"服務名/模型名"格式

        返回：
            List[str]: 服務/模型選項列表
        """
        from ...config_manager import config_manager

        options = []
        services = config_manager.get_all_services()

        for service in services:
            service_name = service.get('name', '')

            # 遍歷 llm_models
            llm_models = service.get('llm_models', [])
            for model in llm_models:
                model_name = model.get('name', '')
                if model_name:
                    # 格式: "服務名/模型名"
                    options.append(f"{service_name}/{model_name}")

        # 如果沒有任何選項，返回預設值避免 ComfyUI 報錯
        if not options:
            options = ["智譜"]

        return options

    @staticmethod
    def get_translate_service_options():
        """翻譯節點使用與 LLM 節點相同的服務/模型清單。"""
        return LLMNodeBase.get_llm_service_options()

    @staticmethod
    def parse_service_model(service_model_str: str):
        """
        解析"服務名/模型名"格式的字串

        引數：
            service_model_str: 服務/模型字串，例如 "智譜/glm-4-flash"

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
        取得指定 LLM Provider 的設定

        引數：
            config_manager: 設定管理器例項
            provider: Provider 識別符號（如 'zhipu', 'ollama' 等）

        返回：
            Provider 設定字典，如果未找到則返回 None
        """
        llm_config = config_manager.get_llm_config()

        if 'providers' in llm_config and provider in llm_config['providers']:
            return llm_config['providers'][provider]

        return None

    @classmethod
    def _run_llm_task(
        cls,
        llm_service_func: Callable,
        provider: str,
        *args,
        **kwargs
    ) -> Dict[str, Any]:
        """
        執行 LLM 任務（擴寫/翻譯）的統一方法

        封裝了：
        1. 非同步任務的執行緒執行
        2. 中斷異常的捕獲和處理
        3. API 異常的格式化

        引數：
            llm_service_func: LLMService 的非同步方法
            provider: Provider 名稱（用於錯誤格式化）
            *args, **kwargs: 傳遞給 llm_service_func 的引數

        返回：
            {"success": bool, "data": dict, "error": str} 格式的結果
        """
        def thread_task(result_container, cancel_event):
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            try:
                # 將 cancel_event 傳遞給服務函式
                kwargs['cancel_event'] = cancel_event
                result = loop.run_until_complete(llm_service_func(*args, **kwargs))
                result_container['result'] = result
            except (asyncio.CancelledError, KeyboardInterrupt):
                print(f"{cls.LOG_PREFIX} 非同步任務被取消")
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
        import threading
        cancel_event = threading.Event()

        return cls._execute_with_interrupt(thread_task, (), cancel_event)
