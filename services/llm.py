"""
LLM服務 - 重構版本
提供大語言模型的擴寫和翻譯功能
繼承OpenAICompatibleService以複用通用邏輯
"""

import time
import asyncio
from typing import Optional, Dict, Any, List, Callable
from .openai_base import OpenAICompatibleService
from .thinking_filter import postprocess_model_output
from ..utils.common import (
    format_api_error, ProgressBar, log_complete, log_error,
    PREFIX, PROCESS_PREFIX, WARN_PREFIX, ERROR_PREFIX, format_elapsed_time,
    TASK_EXPAND, TASK_TRANSLATE
)
from .thinking_control import build_thinking_suppression, should_append_no_thinking_instruction


try:
    from opencc import OpenCC
    _OPENCC_TW = OpenCC("s2twp")
except Exception:
    _OPENCC_TW = None


def to_taiwan_traditional(text: str) -> str:
    if not text or _OPENCC_TW is None:
        return text
    try:
        return _OPENCC_TW.convert(text)
    except Exception:
        return text


class LLMService(OpenAICompatibleService):
    """
    大語言模型服務
    支援提示詞擴寫和文字翻譯
    """
    
    @staticmethod
    def _get_config() -> Dict[str, Any]:
        """取得LLM設定"""
        from ..config_manager import config_manager
        config = config_manager.get_llm_config()
        current_provider = config.get('provider')

        if 'providers' in config and current_provider in config['providers']:
            provider_config = config['providers'][current_provider]
            return {
                'provider': current_provider,
                'model': provider_config.get('model', ''),
                'base_url': provider_config.get('base_url', ''),
                'api_key': provider_config.get('api_key', ''),
                'temperature': provider_config.get('temperature', 0.7),
                'top_p': provider_config.get('top_p', 0.9),
                'max_tokens': provider_config.get('max_tokens', 2000),
                'auto_unload': provider_config.get('auto_unload', True)
            }
        else:
            return config
    
    @staticmethod
    def _is_chinese(text: str) -> bool:
        """判斷文字是否包含中文"""
        return any('\u4e00' <= char <= '\u9fff' for char in text)
    
    @staticmethod
    async def _call_ollama_native(
        model: str,
        messages: List[Dict[str, str]],
        temperature: float,
        top_p: float,
        max_tokens: int,
        base_url: str,
        stream_callback: Optional[Callable[[str], None]] = None,
        request_id: Optional[str] = None,
        provider_display_name: str = "Ollama",
        auto_unload: bool = True,
        enable_advanced_params: bool = False,
        thinking_extra: Optional[Dict[str, Any]] = None,
        filter_thinking_output: bool = True,
        cancel_event: Optional[Any] = None,
        task_type: str = None,
        source: str = None
    ) -> Dict[str, Any]:
        """
        呼叫Ollama原生API（支援流式輸出）
        用於支援智慧上下文視窗和思維鏈控制
        
        引數:
            enable_advanced_params: 是否傳送高階引數(temperature/top_p/num_predict)
            thinking_extra: 思維鏈控制引數
        """
        # ---初始化請求引數---
        
        try:
            start_time = time.perf_counter()
            _thinking_extra = thinking_extra  # 使用傳入的引數
            _thinking_tag = "（已關閉思維鏈）" if _thinking_extra else ""
            
            # 計算基準 URL (確保移除 /v1 和末尾斜槓)
            native_base = base_url.rstrip('/') if base_url else 'http://localhost:11434'
            if native_base.endswith('/v1'):
                native_base = native_base[:-3].rstrip('/')
            
            # 智慧動態上下文視窗計算 (Token估算策略: 中文0.7/char, 英文0.3/char -> 保守取 0.6/char)
            # 安全地計算輸入長度 (包含 System Prompt 和 User Prompt，前提是都在 messages 中)
            input_char_len = 0
            for msg in messages:
                input_char_len += len(msg.get('content', '') or '')
            
            estimated_input_tokens = int(input_char_len * 0.6)
            
            # --- 智慧預留策略 ---
            # 關鍵點：思考過程 (Thinking Process) 也佔用 Output Token 額度
            # 1. 如果成功停用了思維鏈 (_thinking_extra 非空) -> 安全
            # 2. 如果模型名明確包含 instruct/chat (通常無思考過程) -> 安全
            # 3. 其他未知模型 -> 假定可能存在思考過程，預留更多空間
            
            is_safe_standard_model = False
            if model:
                m = model.lower()
                if "instruct" in m or "chat" in m:
                    is_safe_standard_model = True

            if _thinking_extra or is_safe_standard_model: 
                # 已關閉思維鏈 OR 標準指令模型 -> 極致節省模式
                min_output = 512
                min_ctx = 1024
            else:
                # 未知/潛在思考模型 -> 安全能夠模式 (為思考過程預留空間)
                min_output = 1024
                min_ctx = 2048
            
            # 任務型別預留
            output_reserve = max(min_output, int(estimated_input_tokens * 1.5))
            
            # 384為系統開銷Buffer (System Prompt通常已在estimated_input_tokens中，這裡是額外的安全餘量)
            required_ctx = estimated_input_tokens + output_reserve + 384
            
            # 對齊到 1024 倍數
            # 限制在 [min_ctx, 32768] 範圍內
            num_ctx = max(min_ctx, min(32768, required_ctx))
            num_ctx = ((num_ctx + 1023) // 1024) * 1024
            
            # 合併多條 System Message（Ollama 對多條 system 訊息處理不佳）
            merged_messages = LLMService._merge_system_prompts(messages)
            
            # 構建請求（安全地構建messages列表）
            ollama_messages = []
            for msg in merged_messages:
                ollama_messages.append({
                    "role": msg.get('role', 'user'),
                    "content": msg.get('content', '')
                })
            
            # 構建基礎請求體
            payload = {
                "model": model,
                "messages": ollama_messages,
                "stream": True
            }
            
            # ---構建 options---
            # 基礎引數：num_ctx（動態上下文視窗大小）
            options = {
                "num_ctx": num_ctx
            }
            
            # 高階引數：僅在使用者啟用時傳送
            # 引數說明（基於 Ollama 官方文件）：
            # - temperature: 控制隨機性，預設0.8，值越低輸出越穩定
            # - top_p: 核取樣，預設0.9，限制候選詞機率範圍
            # - num_predict: 最大生成Token數，預設-1（無限）
            if enable_advanced_params:
                options["temperature"] = temperature
                options["top_p"] = top_p
                options["num_predict"] = max_tokens
            
            payload["options"] = options
            
            # 新增思維鏈控制引數（如 think: true 或 think: false）
            if _thinking_extra:
                payload.update(_thinking_extra)
            
            from ..server import is_streaming_progress_enabled
            
            # 動態超時計算: 基礎30s + 每1000個Token預估增加5秒
            estimated_timeout = 30.0 + (num_ctx / 1000) * 5.0
            final_timeout = min(600.0, max(60.0, estimated_timeout)) # 限制在 60s - 600s 之間
            
            # 建立統一進度條（自動處理等待→生成→完成的完整生命週期）
            extra_info = f"Context:{num_ctx} | Timeout:{int(final_timeout)}s"
            pbar = ProgressBar(
                request_id=request_id,
                service_name=provider_display_name,
                extra_info=extra_info,
                streaming=is_streaming_progress_enabled(),
                task_type=task_type,
                source=source
            )
            
            start_time = time.perf_counter()
            
            try:
                from .ollama_native import OllamaNativeAdapter
                return await OllamaNativeAdapter.stream_chat(
                    model=model,
                    native_base=native_base,
                    payload=payload,
                    timeout=final_timeout,
                    pbar=pbar,
                    stream_callback=stream_callback,
                    cancel_event=cancel_event,
                    provider_label="Ollama",
                    include_reasoning=not filter_thinking_output,
                )
            finally:
                if auto_unload:
                    try:
                        await cls._unload_ollama_model(model, {"base_url": native_base, "auto_unload": True})
                    except:
                        pass
        
        # 關鍵修復：單獨捕獲外層 CancelledError，確保 pbar 被正確停止
        except asyncio.CancelledError:
            if 'pbar' in locals() and pbar:
                pbar.cancel(f"{WARN_PREFIX} 任務被外部取消 | 服務:Ollama")
            return {"success": False, "error": "任務被取消", "interrupted": True}
        
        except Exception as e:
            # 關鍵修復：確保 pbar 在異常時也被停止
            if 'pbar' in locals() and pbar:
                pbar.error(format_api_error(e, provider_display_name))
            return {"success": False, "error": format_api_error(e, provider_display_name)}
    
    @staticmethod
    async def expand_prompt(
        prompt: str,
        request_id: Optional[str] = None,
        stream_callback: Optional[Callable[[str], None]] = None,
        custom_provider: Optional[str] = None,
        custom_provider_config: Optional[Dict[str, Any]] = None,
        system_message_override: Optional[Dict[str, str]] = None,
        cancel_event: Optional[Any] = None,
        task_type: str = None,
        source: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        使用大語言模型擴寫提示詞
        
        引數:
            prompt: 要擴寫的提示詞
            request_id: 請求ID
            stream_callback: 流式輸出的回撥函式
            custom_provider: 自訂服務商
            custom_provider_config: 自訂設定
            system_message_override: 覆蓋系統提示詞
        
        返回:
            Dict: {"success": bool, "data": {"original": str, "expanded": str}, "error": str}
        """
        try:
            # 取得設定
            if custom_provider and custom_provider_config:
                provider = custom_provider
                api_key = custom_provider_config.get('api_key')
                model = custom_provider_config.get('model')
                temperature = custom_provider_config.get('temperature', 0.7)
                top_p = custom_provider_config.get('top_p', 0.9)
                max_tokens = custom_provider_config.get('max_tokens', 2000)
                base_url = custom_provider_config.get('base_url', '')
            else:
                config = LLMService._get_config()
                provider = config.get('provider', 'unknown')
                api_key = config.get('api_key')
                model = config.get('model')
                temperature = config.get('temperature', 0.7)
                top_p = config.get('top_p', 0.9)
                max_tokens = config.get('max_tokens', 2000)
                base_url = config.get('base_url', '')

            # 注：允許空API Key，支援無認證服務商（如deepinfra公開端點）
            if not model:
                return {"success": False, "error": "未設定模型名稱"}

            provider_display_name = LLMService.get_provider_display_name(provider)
            


            from ..utils.common import REQUEST_PREFIX, PREFIX, format_model_with_thinking
            
            # 取得系統提示詞
            if system_message_override and system_message_override.get('content'):
                system_message = system_message_override
                prompt_name = system_message.get('name', '節點自訂規則')
            else:
                from ..config_manager import config_manager
                system_prompts = config_manager.get_system_prompts()

                if not system_prompts or 'expand_prompts' not in system_prompts:
                    return {"success": False, "error": "提示詞優化系統提示詞載入失敗"}

                active_prompt_id = system_prompts.get('active_prompts', {}).get('expand', 'expand_default')
                if active_prompt_id not in system_prompts['expand_prompts']:
                    if len(system_prompts['expand_prompts']) > 0:
                        active_prompt_id = list(system_prompts['expand_prompts'].keys())[0]
                    else:
                        return {"success": False, "error": "未找到可用的提示詞優化系統提示詞"}

                system_message = system_prompts['expand_prompts'][active_prompt_id]
                prompt_name = system_message.get('name', active_prompt_id)
            
            # 檢查服務設定的disable_thinking引數,只有開啟時才關閉思維鏈
            from ..config_manager import config_manager
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True
            
            # 始終呼叫 build_thinking_suppression，傳遞 disable_thinking 引數
            _thinking_extra = build_thinking_suppression(service.get('type', provider) if service else provider, model, disable_thinking=disable_thinking_enabled)
            thinking_disabled = _thinking_extra is not None and disable_thinking_enabled
            model_display = format_model_with_thinking(model, thinking_disabled)

            # 構建訊息
            lang_content = "請用中文回答" if LLMService._is_chinese(prompt) else "Please answer in English."
            provider_type = service.get('type', provider) if service else provider
            if should_append_no_thinking_instruction(provider_type, model, disable_thinking_enabled):
                lang_content += " 請直接輸出結果，不要包含任何思考過程、推理過程或 <think> 標籤。"
            
            lang_message = {
                "role": "system",
                "content": lang_content
            }
            messages = [lang_message, system_message, {"role": "user", "content": prompt}]

            # 判斷是否走原生 Ollama API：必須是 ollama 型別，且 base_url 不以 /v1 結尾或包含 /v1/
            is_native_ollama = False
            if service and service.get('type') == 'ollama':
                # 相容 "http://xxx:11434/v1/" 或 "http://xxx:11434/v1"
                _url = base_url.rstrip('/')
                if not _url.endswith('/v1') and '/v1/' not in base_url:
                    is_native_ollama = True

            # Ollama走原生API
            if is_native_ollama:
                # 讀取 Ollama 服務的設定
                enable_advanced_params = service.get('enable_advanced_params', False)
                filter_thinking_output = service.get('filter_thinking_output', True)
                effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
                
                # 統一計算 native_base (確保移除 /v1 和末尾斜槓)
                native_base = base_url.rstrip('/')
                if native_base.endswith('/v1'):
                    native_base = native_base[:-3].rstrip('/')
                
                # 再次兜底
                if not native_base:
                    native_base = 'http://localhost:11434'

                # 提前計算auto_unload設定
                _cfg = {
                    'auto_unload': custom_provider_config.get('auto_unload', True) if custom_provider_config else config.get('auto_unload', True),
                    'base_url': native_base
                }
                auto_unload = _cfg['auto_unload']

                result = await LLMService._call_ollama_native(
                    model=model,
                    messages=messages,
                    temperature=temperature,
                    top_p=top_p,
                    max_tokens=max_tokens,
                    base_url=base_url,
                    stream_callback=stream_callback,
                    request_id=request_id,
                    provider_display_name=provider_display_name,
                    auto_unload=auto_unload,
                    enable_advanced_params=enable_advanced_params,
                    thinking_extra=_thinking_extra,
                    filter_thinking_output=effective_filter_thinking_output,
                    cancel_event=cancel_event,
                    task_type=task_type or TASK_EXPAND,
                    source=source
                )
                
                if result["success"]:
                    success, content = postprocess_model_output(
                        result["content"],
                        filter_thinking_output=effective_filter_thinking_output,
                    )
                    
                    # 最終檢查內容是否為空
                    if not success:
                        return {"success": False, "error": "API returned empty result after filtering reasoning content (Ollama native)"}
                    
                    return {
                        "success": True,
                        "data": {"original": prompt, "expanded": content}
                    }
                else:
                    return result

            # 其他服務走HTTP直連
            if not base_url:
                base_url = LLMService.get_provider_base_url(provider, custom_provider_config if custom_provider else None)
            
            # 檢查disable_thinking、enable_advanced_params和filter_thinking_output設定
            from ..config_manager import config_manager
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True
            enable_advanced_params = service.get('enable_advanced_params', False) if service else False
            filter_thinking_output = service.get('filter_thinking_output', True) if service else True
            effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            
            result = await LLMService._http_request_chat_completions(
                base_url=base_url,
                api_key=api_key,
                model=model,
                messages=messages,
                temperature=temperature,
                top_p=top_p,
                max_tokens=max_tokens,
                thinking_extra=thinking_extra,
                enable_advanced_params=enable_advanced_params,
                stream_callback=stream_callback,
                request_id=request_id,
                provider_display_name=provider_display_name,
                cancel_event=cancel_event,
                task_type=task_type or TASK_EXPAND,
                source=source,
                filter_thinking_output=effective_filter_thinking_output
            )

            if result["success"]:
                success, content = postprocess_model_output(
                    result["content"],
                    filter_thinking_output=effective_filter_thinking_output,
                )
                
                # 最終檢查內容是否為空
                if not success:
                    return {"success": False, "error": "API returned empty result after filtering reasoning content (Model only output thinking process)"}
                return {
                    "success": True,
                    "data": {"original": prompt, "expanded": content}
                }
            else:
                return result

        except Exception as e:
            return {"success": False, "error": format_api_error(e, "LLM服務")}
    
    @staticmethod
    async def translate(
        text: str,
        from_lang: str = 'auto',
        to_lang: str = 'zh',
        request_id: Optional[str] = None,
        stream_callback: Optional[Callable[[str], None]] = None,
        custom_provider: Optional[str] = None,
        custom_provider_config: Optional[Dict[str, Any]] = None,
        cancel_event: Optional[Any] = None,
        task_type: str = None,
        source: Optional[str] = None,
        system_prompt_override: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        使用大語言模型翻譯文字
        
        引數:
            text: 要翻譯的文字
            from_lang: 源語言
            to_lang: 目標語言
            request_id: 請求ID
            stream_callback: 流式輸出回撥
            custom_provider: 自訂服務商
            custom_provider_config: 自訂設定
        
        返回:
            Dict: {"success": bool, "data": {"original": str, "translated": str}, "error": str}
        """
        try:
            # 取得設定（翻譯使用專門的翻譯服務設定）
            if custom_provider and custom_provider_config:
                provider = custom_provider
                api_key = custom_provider_config.get('api_key')
                model = custom_provider_config.get('model')
                temperature = custom_provider_config.get('temperature', 0.7)
                top_p = custom_provider_config.get('top_p', 0.9)
                max_tokens = custom_provider_config.get('max_tokens', 2000)
                base_url = custom_provider_config.get('base_url', '')
            else:
                # 使用翻譯服務設定（而非LLM設定）
                from ..config_manager import config_manager
                config = config_manager.get_translate_config()
                provider = config.get('provider', 'unknown')
                api_key = config.get('api_key')
                model = config.get('model')
                temperature = config.get('temperature', 0.7)
                top_p = config.get('top_p', 0.9)
                max_tokens = config.get('max_tokens', 2000)
                base_url = config.get('base_url', '')

            # 注：允許空API Key，支援無認證服務商
            if not model:
                return {"success": False, "error": "未設定模型名稱"}

            provider_display_name = LLMService.get_provider_display_name(provider)

            from ..config_manager import config_manager
            service = config_manager.get_service(provider)

            from ..utils.common import REQUEST_PREFIX, PREFIX, format_model_with_thinking
            
            # 檢測是否關閉思維鏈
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True
            _thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            thinking_disabled = _thinking_extra is not None and disable_thinking_enabled
            model_display = format_model_with_thinking(model, thinking_disabled)

            # 正確修復(BUG-06): 從規則管理器讀取使用者自訂翻譯提示詞
            # translate_prompts 設定中包含 {src_lang}/{dst_lang} 佔位符，執行時動態替換
            # 語言程式碼對映為自然語言名稱，提升模型理解穩定性
            _LANG_NAMES = {
                "zh": "Simplified Chinese (簡體中文)",
                "zh-tw": "Traditional Chinese (繁體中文)",
                "en": "English",
                "ja": "Japanese (日本語)",
                "ko": "Korean (한국어)",
                "fr": "French",
                "de": "German",
                "es": "Spanish",
                "ru": "Russian",
                "ar": "Arabic",
                "pt": "Portuguese",
                "pt-br": "Brazilian Portuguese",
                "it": "Italian",
                "tr": "Turkish",
                "fa": "Persian (Farsi)",
                "auto": "the detected source language"
            }
            from_name = _LANG_NAMES.get(from_lang.lower(), from_lang)
            to_name = _LANG_NAMES.get(to_lang.lower(), to_lang)

            translate_instruction = None
            try:
                system_prompts_data = config_manager.get_system_prompts()
                translate_prompts = system_prompts_data.get("translate_prompts", {})
                # 讀取啟用的翻譯規則（目前只有 ZH，後續可擴充套件）
                active_prompts = system_prompts_data.get("active_prompts", {})
                active_translate_id = active_prompts.get("translate", "ZH")
                prompt_entry = translate_prompts.get(active_translate_id)
                # 若啟用的規則不存在，退回到第一個可用規則
                if not prompt_entry and translate_prompts:
                    prompt_entry = next(iter(translate_prompts.values()))
                if prompt_entry and prompt_entry.get("content"):
                    # 替換 {src_lang} / {dst_lang} 佔位符為自然語言名稱
                    translate_instruction = (
                        prompt_entry["content"]
                        .replace("{src_lang}", from_name)
                        .replace("{dst_lang}", to_name)
                    )
            except Exception as e:
                print(f"\n[PA] 讀取翻譯規則失敗，使用預設提示詞: {e}", flush=True)

            if system_prompt_override:
                translate_instruction = system_prompt_override

            # 終極兜底：規則管理器讀取失敗時使用英文簡化指令
            if not translate_instruction:
                translate_instruction = (
                    f"Translate the following text from {from_name} to {to_name}. "
                    f"Output only the translation result with no explanations or additional content."
                )

            if str(to_lang).lower() in ("zh-tw", "zh_tw"):
                translate_instruction += (
                    "\nUse Taiwan Traditional Chinese (繁體中文，台灣用語) only. "
                    "Use Taiwan vocabulary and natural phrasing; do not use Simplified Chinese or Mainland terms."
                )

            messages = [
                {"role": "system", "content": translate_instruction},
                {"role": "user", "content": text}
            ]


            # 判斷是否走原生 Ollama API：必須是 ollama 型別，且 base_url 不以 /v1 結尾或包含 /v1/
            is_native_ollama = False
            if service and service.get('type') == 'ollama':
                # 相容 "http://xxx:11434/v1/" 或 "http://xxx:11434/v1"
                _url = base_url.rstrip('/')
                if not _url.endswith('/v1') and '/v1/' not in base_url:
                    is_native_ollama = True

            # Ollama走原生API
            if is_native_ollama:
                # 讀取 Ollama 服務的設定
                disable_thinking_enabled = service.get('disable_thinking', True)
                enable_advanced_params = service.get('enable_advanced_params', False)
                filter_thinking_output = service.get('filter_thinking_output', True)
                effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
                _ollama_thinking_extra = build_thinking_suppression(service.get('type', provider) if service else provider, model) if disable_thinking_enabled else None
                
                # 統一計算 native_base (確保移除 /v1 和末尾斜槓)
                native_base = base_url.rstrip('/')
                if native_base.endswith('/v1'):
                    native_base = native_base[:-3].rstrip('/')
                
                # 再次兜底
                if not native_base:
                    native_base = 'http://localhost:11434'

                _cfg = {
                    'auto_unload': custom_provider_config.get('auto_unload', True) if custom_provider_config else config.get('auto_unload', True),
                    'base_url': native_base
                }
                auto_unload = _cfg['auto_unload']

                result = await LLMService._call_ollama_native(
                    model=model,
                    messages=[{"role": "system", "content": translate_instruction}, {"role": "user", "content": text}],
                    temperature=temperature,
                    top_p=top_p,
                    max_tokens=max_tokens,
                    base_url=base_url,
                    stream_callback=stream_callback,
                    request_id=request_id,
                    provider_display_name=provider_display_name,
                    auto_unload=auto_unload,
                    enable_advanced_params=enable_advanced_params,
                    thinking_extra=_ollama_thinking_extra,
                    filter_thinking_output=effective_filter_thinking_output,
                    cancel_event=cancel_event,
                    task_type=task_type or TASK_TRANSLATE,
                    source=source
                )
                
                if result["success"]:
                    success, content = postprocess_model_output(
                        result["content"],
                        filter_thinking_output=effective_filter_thinking_output,
                    )
                    
                    # 最終檢查
                    if not success:
                        return {"success": False, "error": "API returned empty result after filtering reasoning content (Ollama native)"}
                    
                    if str(to_lang).lower() in ("zh-tw", "zh_tw"):
                        content = to_taiwan_traditional(content)
                    return {
                        "success": True,
                        "data": {"original": text, "translated": content}
                    }
                else:
                    return result

            # 其他服務走HTTP直連
            if not base_url:
                base_url = LLMService.get_provider_base_url(provider, custom_provider_config if custom_provider else None)
            
            # 檢查enable_advanced_params和filter_thinking_output設定
            enable_advanced_params = service.get('enable_advanced_params', False) if service else False
            filter_thinking_output = service.get('filter_thinking_output', True) if service else True
            effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
            thinking_extra = _thinking_extra # 複用前面計算好的 suppression
            
            result = await LLMService._http_request_chat_completions(
                base_url=base_url,
                api_key=api_key,
                model=model,
                messages=messages,
                temperature=temperature,
                top_p=top_p,
                max_tokens=max_tokens,
                thinking_extra=thinking_extra,
                enable_advanced_params=enable_advanced_params,
                stream_callback=stream_callback,
                request_id=request_id,
                provider_display_name=provider_display_name,
                cancel_event=cancel_event,
                task_type=task_type or TASK_TRANSLATE,
                source=source,
                filter_thinking_output=effective_filter_thinking_output
            )

            if result["success"]:
                success, content = postprocess_model_output(
                    result["content"],
                    filter_thinking_output=effective_filter_thinking_output,
                )
                
                # 最終檢查
                if not success:
                    return {"success": False, "error": "API returned empty result after filtering reasoning content"}
                if str(to_lang).lower() in ("zh-tw", "zh_tw"):
                    content = to_taiwan_traditional(content)
                return {
                    "success": True,
                    "data": {"original": text, "translated": content}
                }
            else:
                return result

        except Exception as e:
            return {"success": False, "error": format_api_error(e, "LLM服務")}
