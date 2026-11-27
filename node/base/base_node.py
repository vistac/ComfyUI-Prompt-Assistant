"""
節點抽象基類
提供所有節點的通用基礎能力，包括執行緒管理、中斷檢測、Provider 設定等

V3 遷移說明：
    所有原例項方法（self）均已轉換為類方法（cls），以適配 V3 execute 必須為 @classmethod 的要求。
"""

import asyncio
import threading
import time
from typing import Any, Callable, Dict, Optional, Tuple

from comfy.model_management import InterruptProcessingException

from ...utils.common import PREFIX as LOG_PREFIX, REQUEST_PREFIX, PROCESS_PREFIX


class BaseNode:
    """
    所有節點的抽象基類（V3 Mixin 版本）

    提供通用功能：
    - 執行緒執行與中斷管理
    - Provider 設定覆蓋
    - 規則模板取得

    V3 注意：所有方法均為 @classmethod，可在 V3 的 execute(cls, ...) 中直接以 cls.method() 呼叫。
    """

    # 子類可根據需要覆蓋這些常量
    LOG_PREFIX = LOG_PREFIX
    REQUEST_PREFIX = REQUEST_PREFIX
    PROCESS_PREFIX = PROCESS_PREFIX

    @classmethod
    def _run_thread_with_interrupt(
        cls,
        target_func: Callable,
        args: Tuple,
        task_name: str = "任務"
    ) -> Dict[str, Any]:
        """
        在獨立執行緒中執行任務，並支援中斷檢測

        引數：
            target_func: 要線上程中執行的函式
            args: 傳遞給函式的引數元組
            task_name: 任務名稱（已廢棄，保留引數以相容舊程式碼）

        返回：
            result_container 中的 'result' 欄位內容

        異常：
            InterruptProcessingException: 當檢測到使用者中斷時
        """
        result_container = {}

        # 啟動執行緒
        thread = threading.Thread(target=target_func, args=args)
        thread.start()

        # 等待完成，同時檢查中斷
        while thread.is_alive():
            try:
                import nodes
                nodes.before_node_execution()
            except Exception:
                # 檢測到中斷，立即丟擲異常
                raise InterruptProcessingException()
            time.sleep(0.1)

        return result_container.get('result')

    @classmethod
    def _run_async_in_thread(
        cls,
        async_func: Callable,
        result_container: Dict[str, Any],
        *args,
        **kwargs
    ) -> None:
        """
        在獨立執行緒中執行非同步任務的輔助方法

        這個方法會：
        1. 建立新的事件迴圈
        2. 執行非同步函式
        3. 將結果存入 result_container
        4. 正確處理中斷異常

        引數：
            async_func: 非同步函式
            result_container: 結果容器字典
            *args, **kwargs: 傳遞給 async_func 的引數

        結果：
            result_container['result'] = 函式返回值或錯誤資訊
        """
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        try:
            result = loop.run_until_complete(async_func(*args, **kwargs))
            result_container['result'] = result
        except (asyncio.CancelledError, KeyboardInterrupt):
            # 捕獲中斷異常，不格式化錯誤
            print(f"{cls.LOG_PREFIX} 檢測到非同步任務被取消")
            result_container['result'] = {"success": False, "error": "任務被中斷"}
        except Exception as e:
            # 捕獲其他異常，讓子類處理格式化
            result_container['result'] = {"success": False, "error": str(e)}
        finally:
            loop.close()

    @classmethod
    def _execute_with_interrupt(
        cls,
        thread_func: Callable,
        thread_args: Tuple,
        cancel_event: Optional[Any] = None
    ) -> Any:
        """
        執行帶中斷檢測的執行緒任務（通用封裝）

        引數：
            thread_func: 執行緒中執行的函式（通常是包含非同步邏輯的函式）
            thread_args: 傳遞給 thread_func 的引數
            cancel_event: 可選的取消事件，用於通知非同步任務中斷

        返回：
            result_container['result'] 的內容

        異常：
            InterruptProcessingException: 當檢測到使用者中斷時
        """
        result_container = {}

        # 如果提供了 cancel_event，將其傳遞給 thread_func
        if cancel_event is not None:
            thread = threading.Thread(
                target=thread_func,
                args=(result_container, cancel_event) + thread_args
            )
        else:
            thread = threading.Thread(
                target=thread_func,
                args=(result_container,) + thread_args
            )
        thread.start()

        # 等待完成，同時檢查中斷
        while thread.is_alive():
            is_interrupted = False
            try:
                import nodes
                nodes.before_node_execution()

                # 雙重檢查：額外檢查 PromptServer 的全域性中斷狀態
                # 某些情況下 nodes.before_node_execution() 可能不會丟擲異常
                from server import PromptServer
                if (hasattr(PromptServer.instance, 'execution_interrupted')
                        and PromptServer.instance.execution_interrupted):
                    is_interrupted = True
            except Exception:
                is_interrupted = True

            if is_interrupted:
                # 檢測到中斷，設定取消事件（如果提供）
                if cancel_event is not None:
                    try:
                        cancel_event.set()
                    except Exception:
                        pass
                raise InterruptProcessingException()
            time.sleep(0.1)

        return result_container.get('result')

    @classmethod
    def _override_ollama_config(
        cls,
        provider_config: Dict[str, Any],
        auto_unload: bool
    ) -> Dict[str, Any]:
        """
        覆蓋 Ollama 設定中的 auto_unload 引數

        引數：
            provider_config: 原始 Provider 設定
            auto_unload: 節點等級的自動釋放設定

        返回：
            新的設定字典（不修改原始設定）
        """
        config_copy = provider_config.copy()
        config_copy['auto_unload'] = auto_unload
        return config_copy

    @classmethod
    def _service_requires_api_key(cls, service: Optional[Dict[str, Any]]) -> bool:
        """
        Decide whether a node should block execution before calling the service
        because the API key is missing.
        """
        if not service:
            return True

        service_type = str(service.get('type', '') or '').strip().lower()
        if service_type == 'ollama':
            return False

        for key in ('requires_api_key', 'api_key_required', 'auth_required'):
            if service.get(key) is False:
                return False

        base_url = str(service.get('base_url', '') or '').strip().lower()
        local_hosts = ('localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1')
        if any(host in base_url for host in local_hosts):
            return False

        return True

    @classmethod
    def _get_prompt_template(
        cls,
        template_name: str,
        prompt_type: str,
        use_temp_rule: bool,
        temp_rule_content: str,
        default_content: str
    ) -> Tuple[str, str]:
        """
        取得提示詞模板內容

        引數：
            template_name: 模板名稱
            prompt_type: 模板型別（'expand_prompts', 'vision_prompts' 等）
            use_temp_rule: 是否使用臨時規則
            temp_rule_content: 臨時規則內容
            default_content: 預設提示詞內容

        返回：
            (prompt_content, rule_name) 元組
        """
        # 使用臨時規則
        if use_temp_rule and temp_rule_content:
            return temp_rule_content, "臨時規則"

        # 從設定取得模板
        from ...config_manager import config_manager
        system_prompts = config_manager.get_system_prompts()

        if not system_prompts:
            return default_content, "預設規則"

        prompts = system_prompts.get(prompt_type, {})
        if not prompts:
            return default_content, "預設規則"

        # 按顯示名稱匹配
        for key, value in prompts.items():
            if value.get('name') == template_name:
                content = value.get('content', '')
                if content:
                    return content, template_name

        # 按鍵名匹配
        for key, value in prompts.items():
            if key == template_name:
                content = value.get('content', '')
                if content:
                    return content, template_name

        # 未找到，使用預設
        return default_content, "預設規則"
