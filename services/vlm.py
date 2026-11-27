"""
VLM服務 - 重構版本
提供視覺模型的影像分析功能
繼承OpenAICompatibleService以複用通用邏輯
"""

import time
import asyncio
from typing import Optional, Dict, Any, List, Callable
from .openai_base import OpenAICompatibleService
from .thinking_filter import postprocess_model_output
from ..utils.common import (
    format_api_error, preprocess_image, check_multi_image_support, ProgressBar,
    log_complete, log_error,
    PREFIX, PROCESS_PREFIX, WARN_PREFIX, ERROR_PREFIX, format_elapsed_time,
    TASK_IMAGE_CAPTION, TASK_VIDEO_CAPTION
)
from .thinking_control import build_thinking_suppression, should_append_no_thinking_instruction


class VisionService(OpenAICompatibleService):
    """
    視覺模型服務
    支援單圖和多圖分析
    """
    
    @staticmethod
    def _get_config() -> Dict[str, Any]:
        """取得視覺模型設定"""
        from ..config_manager import config_manager
        config = config_manager.get_vision_config()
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
    async def _call_ollama_native_vision(
        model: str,
        system_prompt: str,
        images_b64: List[str],
        temperature: float,
        top_p: float,
        max_tokens: int,
        base_url: str,
        stream_callback: Optional[Callable[[str], None]] = None,
        request_id: Optional[str] = None,
        is_multi: bool = False,
        auto_unload: bool = True,
        enable_advanced_params: bool = False,
        thinking_extra: Optional[Dict[str, Any]] = None,
        filter_thinking_output: bool = True,
        cancel_event: Optional[Any] = None,
        task_type: str = None,
        source: str = None
    ) -> Dict[str, Any]:
        """
        呼叫Ollama原生視覺API (/api/chat)
        支援單圖和多圖分析
        
        引數:
            enable_advanced_params: 是否傳送高階引數(temperature/top_p/num_predict)
            thinking_extra: 思維鏈控制引數
        """
        from ..server import is_streaming_progress_enabled
        
        try:
            start_time = time.perf_counter()
            
            _thinking_extra = thinking_extra  # 使用傳入的引數
            _thinking_tag = "💭" if _thinking_extra else ""
            
            # 計算基準 URL (確保移除 /v1 和末尾斜槓)
            native_base = base_url.rstrip('/') if base_url else 'http://localhost:11434'
            if native_base.endswith('/v1'):
                native_base = native_base[:-3].rstrip('/')
            
            # 動態計算num_ctx（根據影像數量）
            # 每張圖片約需要1024-2048 tokens
            img_count = len(images_b64)
            
            # 文字Token估算 (0.6係數)
            prompt_ctx = int(len(system_prompt) * 0.6)
            
            # 影像Token估算 (每張2048作為基準)
            image_ctx = img_count * 2048
            
            # --- 智慧預留策略 (適配 Vision 模型) ---
            # 關鍵點：Vision模型的思考過程同樣佔用大量 Output Token
            
            is_safe_standard_model = False
            if model:
                m = model.lower()
                if "instruct" in m or "chat" in m:
                    is_safe_standard_model = True

            if _thinking_extra or is_safe_standard_model:
                # 已關閉思維鏈 OR 標準指令模型 -> 極致節省模式
                min_output = 512
                # 單圖允許進一步下探至 2048，多圖保持 3072 起步以確保穩定
                ctx_floor = 2048 if not is_multi else 3072
                sys_buffer = 384
            else:
                # 未關閉思維鏈 -> 安全能夠模式
                min_output = 1024
                # 單圖下限從 4096 降至 2048 (適配 Ollama 視訊記憶體分配優化)
                ctx_floor = 2048 if not is_multi else 4096
                sys_buffer = 384 if not is_multi else 1024
            
            # 輸出預留 (多圖需更多)
            # 如果是單圖模式，預留 512 已足夠描述；如果是多圖，使用 min_output
            base_reserve = (img_count * 512) if is_multi else 512
            output_reserve = max(512 if not is_multi else min_output, base_reserve)
            
            required_ctx = prompt_ctx + image_ctx + output_reserve + sys_buffer
            
            # 範圍: [ctx_floor, 65536]
            num_ctx = max(ctx_floor, min(65536, required_ctx))
            num_ctx = ((num_ctx + 1023) // 1024) * 1024
            
            # [Debug] 輸出多圖請求資訊
            print(f"{PREFIX} 🐏 視覺請求 | 圖片數量:{len(images_b64)} | num_ctx:{num_ctx} | 模型:{model}")
            
            # 構建基礎請求體
            payload = {
                "model": model,
                "messages": [{"role": "user", "content": system_prompt, "images": images_b64}],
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
            
            # 設定超時
            # 基礎讀取超時60秒 + 每張圖片增加30秒 + 上下文長度自適應
            base_read_timeout = 60.0
            per_image_read_timeout = 30.0
            ctx_based_timeout = (num_ctx / 1000) * 2.0 # 每1000tokens增加2秒
            
            calculated_read_timeout = base_read_timeout + (img_count * per_image_read_timeout) + ctx_based_timeout
            
            # 最大讀取超時限制為 10 分鐘 (600s)
            final_read_timeout = min(600.0, max(60.0, calculated_read_timeout))
            
            # 建立統一進度條（自動處理等待→生成→完成的完整生命週期）
            extra_info = f"Context:{num_ctx} | Timeout:{int(final_read_timeout)}s"
            pbar = ProgressBar(
                request_id=request_id,
                service_name="Ollama",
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
                    timeout=final_read_timeout,
                    pbar=pbar,
                    stream_callback=stream_callback,
                    cancel_event=cancel_event,
                    provider_label="Ollama(Vision)",
                    include_reasoning=not filter_thinking_output,
                )
            finally:
                try:
                    from .llm import LLMService
                    await LLMService._unload_ollama_model(model, {"base_url": native_base, "auto_unload": auto_unload})
                except:
                    pass
        
        # 關鍵修復：單獨捕獲外層 CancelledError，確保 pbar 被正確停止
        except asyncio.CancelledError:
            if 'pbar' in locals() and pbar:
                pbar.cancel(f"{WARN_PREFIX} 任務被外部取消 | 服務:Ollama(Vision)")
            return {"success": False, "error": "任務被取消", "interrupted": True}
        
        except Exception as e:
            # 關鍵修復：確保 pbar 在異常時也被停止
            if 'pbar' in locals() and pbar:
                pbar.error(format_api_error(e, "Ollama"))
            return {"success": False, "error": format_api_error(e, "Ollama")}
    
    @staticmethod
    async def analyze_image(
        image_data: str,
        request_id: Optional[str] = None,
        stream_callback: Optional[Callable[[str], None]] = None,
        prompt_content: Optional[str] = None,
        custom_provider: Optional[str] = None,
        custom_provider_config: Optional[Dict[str, Any]] = None,
        cancel_event: Optional[Any] = None,
        task_type: str = None,
        source: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        使用視覺模型分析單張影像
        
        引數:
            image_data: 影像資料（Base64編碼）
            request_id: 請求ID
            stream_callback: 流式輸出回撥
            prompt_content: 自訂提示詞
            custom_provider: 自訂服務商
            custom_provider_config: 自訂設定
        
        返回:
            Dict: {"success": bool, "data": {"description": str}, "error": str}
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
                config = VisionService._get_config()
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

            provider_display_name = VisionService.get_provider_display_name(provider)

            from ..utils.common import REQUEST_PREFIX, PREFIX, format_model_with_thinking
            
            # 檢查服務設定以確定是否顯示思維鏈標識
            from ..config_manager import config_manager
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True
            # 只有當開關開啟且模型支援時才顯示標識
            _thinking_check = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            thinking_disabled = _thinking_check is not None
            model_display = format_model_with_thinking(model, thinking_disabled)

            # 預處理影像
            processed_image = preprocess_image(image_data, request_id=request_id)

            # 取得系統提示詞
            system_prompt = prompt_content or "請詳細描述這張圖片的內容，包括主要物件、場景、顏色、氛圍等。"
            provider_type = service.get('type', provider) if service else provider
            if should_append_no_thinking_instruction(provider_type, model, disable_thinking_enabled):
                system_prompt += " 請直接輸出結果，不要包含任何思考過程、推理過程或 <think> 標籤。"

            # Ollama走原生API：/v1 地址保持 OpenAI-compatible 路徑
            is_native_ollama = False
            if service and service.get('type') == 'ollama':
                _url = base_url.rstrip('/') if base_url else ''
                if not _url.endswith('/v1') and '/v1/' not in _url:
                    is_native_ollama = True

            if is_native_ollama:
                # 讀取 Ollama 服務的設定
                enable_advanced_params = service.get('enable_advanced_params', False)
                filter_thinking_output = service.get('filter_thinking_output', True)
                effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
                _ollama_thinking_extra = build_thinking_suppression(service.get('type', provider), model) if disable_thinking_enabled else None
                
                # 提取純base64
                b64 = processed_image.split(',')[1] if ',' in processed_image else processed_image
                
                # 提前計算auto_unload設定
                native_base = base_url[:-3] if base_url and base_url.endswith('/v1') else (base_url or 'http://localhost:11434')
                native_base = native_base.rstrip('/')
                _cfg = {
                    'auto_unload': custom_provider_config.get('auto_unload', True) if custom_provider_config else config.get('auto_unload', True),
                    'base_url': native_base
                }
                auto_unload = _cfg['auto_unload']

                result = await VisionService._call_ollama_native_vision(
                    model=model,
                    system_prompt=system_prompt,
                    images_b64=[b64],
                    temperature=temperature,
                    top_p=top_p,
                    max_tokens=max_tokens,
                    base_url=base_url,
                    stream_callback=stream_callback,
                    request_id=request_id,
                    is_multi=False,
                    auto_unload=auto_unload,
                    enable_advanced_params=enable_advanced_params,
                    thinking_extra=_ollama_thinking_extra,
                    filter_thinking_output=effective_filter_thinking_output,
                    cancel_event=cancel_event,
                    task_type=task_type or TASK_IMAGE_CAPTION,
                    source=source
                )
                
                if result["success"]:
                    success, content = postprocess_model_output(
                        result["content"],
                        filter_thinking_output=effective_filter_thinking_output,
                    )
                    if not success:
                        return {"success": False, "error": "API returned empty result after filtering reasoning content (Model only output thinking process)"}
                    
                    return {
                        "success": True,
                        "data": {"description": content}
                    }
                else:
                    return result

            # 其他服務走HTTP直連
            if not base_url:
                base_url = VisionService.get_provider_base_url(provider, custom_provider_config if custom_provider else None)
            
            # 構建訊息（影像格式）
            # 關鍵修復(BUG-01): system_prompt 獨立作為 system role 傳送
            # Zhipu GLM-4V 等嚴格服務商要求 system/user role 嚴格分離
            # user content array 僅包含簡短的任務觸發詞和圖片 URL
            messages = []
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            messages.append({
                "role": "user",
                "content": [
                    {"type": "text", "text": "Please analyze this image."},
                    {"type": "image_url", "image_url": {"url": processed_image}}
                ]
            })
            
            # 檢查disable_thinking、enable_advanced_params和filter_thinking_output設定
            from ..config_manager import config_manager
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True
            enable_advanced_params = service.get('enable_advanced_params', False) if service else False
            filter_thinking_output = service.get('filter_thinking_output', True) if service else True
            effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            
            result = await VisionService._http_request_chat_completions(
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
                task_type=task_type or TASK_IMAGE_CAPTION,
                source=source,
                filter_thinking_output=effective_filter_thinking_output
            )

            if result["success"]:
                success, content = postprocess_model_output(
                    result["content"],
                    filter_thinking_output=effective_filter_thinking_output,
                )
                if not success:
                    return {"success": False, "error": "API returned empty result after filtering reasoning content (Model only output thinking process)"}
                return {
                    "success": True,
                    "data": {"description": content}
                }
            else:
                return result

        except Exception as e:
            return {"success": False, "error": format_api_error(e, "VLM服務")}
    
    @staticmethod
    async def analyze_images(
        images_data: List[str],
        request_id: Optional[str] = None,
        stream_callback: Optional[Callable[[str], None]] = None,
        prompt_content: Optional[str] = None,
        custom_provider: Optional[str] = None,
        custom_provider_config: Optional[Dict[str, Any]] = None,
        cancel_event: Optional[Any] = None,
        task_type: str = None,
        source: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        使用視覺模型分析多張影像
        
        引數:
            images_data: 影像資料列表（Base64編碼）
            request_id: 請求ID
            stream_callback: 流式輸出回撥
            prompt_content: 自訂提示詞
            custom_provider: 自訂服務商
            custom_provider_config: 自訂設定
        
        返回:
            Dict: {"success": bool, "data": {"description": str}, "error": str}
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
                config = VisionService._get_config()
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

            provider_display_name = VisionService.get_provider_display_name(provider)

            from ..utils.common import REQUEST_PREFIX, PREFIX, format_model_with_thinking
            
            # 檢查服務設定以確定是否顯示思維鏈標識
            from ..config_manager import config_manager
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True
            # 只有當開關開啟且模型支援時才顯示標識
            _thinking_check = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            thinking_disabled = _thinking_check is not None
            model_display = format_model_with_thinking(model, thinking_disabled)

            # 智慧推斷上限（節點層已做截斷，此處作為服務層最後防線，靜默處理）
            from ..utils.common import get_model_max_images
            max_images = get_model_max_images(model)
            if len(images_data) > max_images:
                images_data = images_data[:max_images]

            # 預處理所有影像（智慧壓縮：根據影像數量動態調整品質）
            img_count = len(images_data)
            from ..utils.common import get_optimal_image_params
            _, _, compression_level = get_optimal_image_params(img_count)
            
            # 使用 ProgressBar 管理預處理進度
            pbar = ProgressBar(request_id=request_id, service_name="影像預處理", streaming=False)
            processed_images = []
            for idx, img in enumerate(images_data, 1):
                processed = preprocess_image(img, request_id=request_id, silent=True, image_count=img_count)
                processed_images.append(processed)
            
            pbar.done(f"{PREFIX} 🟡 預處理完成: {img_count}/{img_count} | 壓縮:{compression_level}")

            # 取得系統提示詞
            system_prompt = prompt_content or "請詳細描述這些圖片，分析它們之間的關係和差異。"
            provider_type = service.get('type', provider) if service else provider
            if should_append_no_thinking_instruction(provider_type, model, disable_thinking_enabled):
                system_prompt += " 請直接輸出結果，不要包含任何思考過程、推理過程或 <think> 標籤。"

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
                from ..config_manager import config_manager
                # 此處保持型別判斷，不再硬編碼 ID 'ollama'
                disable_thinking_enabled = service.get('disable_thinking', True)
                enable_advanced_params = service.get('enable_advanced_params', False)
                filter_thinking_output = service.get('filter_thinking_output', True)
                effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
                _ollama_thinking_extra = build_thinking_suppression(service.get('type', provider), model) if disable_thinking_enabled else None
                
                # 提前計算auto_unload設定
                native_base = base_url[:-3] if base_url.endswith('/v1') else (base_url or 'http://localhost:11434')
                native_base = native_base.rstrip('/')
                _cfg = {
                    'auto_unload': custom_provider_config.get('auto_unload', True) if custom_provider_config else config.get('auto_unload', True),
                    'base_url': native_base
                }
                auto_unload = _cfg['auto_unload']

                # 提取純base64
                b64_images = [img.split(',')[1] if ',' in img else img for img in processed_images]
                
                result = await VisionService._call_ollama_native_vision(
                    model=model,
                    system_prompt=system_prompt,
                    images_b64=b64_images,
                    temperature=temperature,
                    top_p=top_p,
                    max_tokens=max_tokens,
                    base_url=base_url,
                    stream_callback=stream_callback,
                    request_id=request_id,
                    is_multi=True,
                    auto_unload=auto_unload,
                    enable_advanced_params=enable_advanced_params,
                    thinking_extra=_ollama_thinking_extra,
                    filter_thinking_output=effective_filter_thinking_output,
                    cancel_event=cancel_event,
                    task_type=task_type or TASK_VIDEO_CAPTION,
                    source=source
                )
                
                if result["success"]:
                    success, content = postprocess_model_output(
                        result["content"],
                        filter_thinking_output=effective_filter_thinking_output,
                    )
                    if not success:
                        return {"success": False, "error": "API returned empty result after filtering reasoning content (Model only output thinking process)"}
                    
                    return {
                        "success": True,
                        "data": {"description": content}
                    }
                else:
                    return result

            # 其他服務走HTTP直連
            if not base_url:
                base_url = VisionService.get_provider_base_url(provider, custom_provider_config if custom_provider else None)
            
            # 構建多圖訊息
            # 關鍵修復(BUG-01): system_prompt 獨立作為 system role 傳送
            # 多圖 user content array 僅包含簡短指令和所有圖片 URL
            messages = []
            if system_prompt:
                messages.append({"role": "system", "content": system_prompt})
            
            multi_content = [{"type": "text", "text": "Please analyze these images."}]
            for img in processed_images:
                multi_content.append({"type": "image_url", "image_url": {"url": img}})
            messages.append({"role": "user", "content": multi_content})
            
            # 檢查disable_thinking、enable_advanced_params和filter_thinking_output設定
            from ..config_manager import config_manager
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True
            enable_advanced_params = service.get('enable_advanced_params', False) if service else False
            filter_thinking_output = service.get('filter_thinking_output', True) if service else True
            effective_filter_thinking_output = filter_thinking_output or disable_thinking_enabled
            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            
            result = await VisionService._http_request_chat_completions(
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
                task_type=task_type or TASK_VIDEO_CAPTION,
                source=source,
                filter_thinking_output=effective_filter_thinking_output
            )

            if result["success"]:
                success, content = postprocess_model_output(
                    result["content"],
                    filter_thinking_output=effective_filter_thinking_output,
                )
                if not success:
                    return {"success": False, "error": "API returned empty result after filtering reasoning content (Model only output thinking process)"}
                return {
                    "success": True,
                    "data": {"description": content}
                }
            else:
                return result

        except Exception as e:
            # 確保進度條在異常時被停止
            if 'pbar' in locals() and pbar and not getattr(pbar, '_closed', False):
                pbar.error(format_api_error(e, "VLM服務"))
            return {"success": False, "error": format_api_error(e, "VLM服務")}
