"""
OpenAI相容服務基類
為LLM和VLM服務提供統一的OpenAI相容API處理邏輯
"""

import json
import time
import asyncio
import httpx
from typing import Optional, Dict, Any, List, Callable
from .core import BaseAPIService, HTTPClientPool
from .ollama_utils import wait_before_ollama_unload
from ..utils.common import (
    format_api_error, ProgressBar, log_complete, log_error,
    PREFIX, PROCESS_PREFIX, WARN_PREFIX, ERROR_PREFIX, format_elapsed_time,
    TASK_IMAGE_CAPTION, TASK_VIDEO_CAPTION
)
from .thinking_control import build_thinking_suppression


class OpenAICompatibleService(BaseAPIService):
    """
    OpenAI相容API服務基類
    處理所有OpenAI格式的API請求（智譜、矽基流動、302.ai、Ollama等）
    """
    
    # ---已知的API端點路徑（用於智慧檢測）---
    _known_endpoints = ['/chat/completions', '/v1/messages', '/completions']
    
    @staticmethod
    def parse_api_url(raw_url: str) -> str:
        """
        智慧解析 base_url，生成最終請求地址
        
        規則：
        1. '#' 結尾 → 強制使用完整地址（移除#）
        2. 已包含已知端點路徑 → 直接使用，不再拼接
        3. 其他 → 正常拼接 /chat/completions
        
        引數:
            raw_url: 使用者輸入的原始URL
            
        返回:
            str: 最終請求地址
        """
        if not raw_url:
            return ''
        
        url = raw_url.strip()
        
        # 規則1：井號強制模式 - 使用者明確要求使用完整地址
        if url.endswith('#'):
            return url[:-1].rstrip('/')
        
        # 規則2：智慧檢測 - 檢查URL中是否已包含已知的API端點
        for endpoint in OpenAICompatibleService._known_endpoints:
            if endpoint in url:
                # 已包含完整端點，直接返回（移除末尾斜槓）
                return url.rstrip('/')
        
        if 'api.openai.com' in url and '/v1' not in url:
            url = url.rstrip('/') + '/v1'
        
        # 規則3：常規模式 - 需要拼接 /chat/completions
        return url.rstrip('/') + '/chat/completions'
    
    # _provider_base_urls 和 _provider_display_names 已移除，相關邏輯改由 config_manager 統一管理
    
    @staticmethod
    def _filter_payload(payload: Dict[str, Any], level: int) -> Dict[str, Any]:
        """
        根據重試等級清洗請求體 (簡化的三級降級策略)
        
        Level 0: 完整請求 (按使用者設定傳送)
        Level 1: 移除思維鏈引數 (thinking, enable_thinking, reasoning_effort, 等)
        Level 2: 最小可用集 (僅 model, messages, stream)
        """
        if level <= 0:
            return payload.copy()
            
        filtered = payload.copy()
        
        # Level 1: 移除思維鏈引數 + response_format
        # 注：response_format 在 Zhipu GLM-4V 等嚴格服務商上會觸發 400，Level-1 同步移除
        thinking_keys = [
            "thinking", "enable_thinking", "reasoning_effort", 
            "reasoning", "thinking_level", "think",
            "response_format",  # BUG-02 修復：Level-1 一併移除，防止部分服務商拒絕該欄位
        ]
        for k in thinking_keys:
            filtered.pop(k, None)
            
        if level >= 2:
            # Level 2: 最小可用集 - 僅保留必選引數
            core_keys = ["model", "messages", "stream"]
            filtered = {k: filtered[k] for k in core_keys if k in filtered}
            
        return filtered

    @staticmethod
    def _merge_system_prompts(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """
        合併多條System Message為單一條目
        並將System Message置於列表首位
        解決部分服務商不支援多條System Message的問題
        """
        system_contents = []
        other_messages = []
        
        for msg in messages:
            if msg.get('role') == 'system':
                content = msg.get('content', '')
                if content:
                    system_contents.append(content)
            else:
                other_messages.append(msg)
        
        if not system_contents:
            return messages
            
        # 合併內容
        merged_system = "\n\n".join(system_contents)
        
        # 構建新列表：System在首位 + 其他訊息
        return [{"role": "system", "content": merged_system}] + other_messages

    @classmethod
    async def _http_request_chat_completions(
        cls,
        base_url: str,
        api_key: str,
        model: str,
        messages: List[Dict[str, Any]],
        temperature: float = 0.7,
        top_p: float = 0.9,
        max_tokens: int = 2000,
        thinking_extra: Optional[Dict[str, Any]] = None,
        enable_advanced_params: bool = False,
        stream_callback: Optional[Callable[[str], None]] = None,
        request_id: Optional[str] = None,
        provider_display_name: str = "未知服務",
        cancel_event: Optional[Any] = None,
        task_type: str = None,
        source: str = None,
        filter_thinking_output: bool = True
    ) -> Dict[str, Any]:
        """
        使用HTTP直連呼叫/chat/completions介面
        統一處理所有OpenAI相容的服務商 (支援三級降級重試)
        
        引數:
            enable_advanced_params: 是否傳送高階引數(temperature/top_p/max_tokens)
        """
        from ..server import is_streaming_progress_enabled
        
        try:
            # 清理輸入引數
            base_url = cls._sanitize_config_str(base_url)
            api_key = cls._sanitize_config_str(api_key)
            
            # 構建請求URL
            url = cls.parse_api_url(base_url)
            
            # 預處理：合併System Prompts (Level 0 預設應用)
            merged_messages = cls._merge_system_prompts(messages)
            
            # 構建基礎請求體 (僅必選引數)
            initial_payload = {
                "model": model,
                "messages": merged_messages,
                "stream": True
            }
            
            # 視覺任務(影像/影片反推)對於某些模型嚴格要求帶有 max_tokens，否則會觸發 openai_error，相容 V1
            is_vision_task = task_type in [TASK_IMAGE_CAPTION, TASK_VIDEO_CAPTION] if task_type else False
            
            # 僅在使用者開啟"啟用高階引數"時才傳送 temperature、top_p、max_tokens（視覺任務強制傳送）
            if enable_advanced_params or is_vision_task:
                initial_payload["temperature"] = temperature
                initial_payload["top_p"] = top_p
                if is_vision_task and not enable_advanced_params:
                    # BUG-07 修復：視覺任務強制傳送 max_tokens 時，使用保守上限
                    # 部分中轉站（如 Gemini Flash via 代理）的 max_tokens 上限為 1024-1500
                    # 採用 min(max_tokens, 1500) 作為兜底，降低相容性問題
                    initial_payload["max_tokens"] = min(max_tokens, 1500)
                else:
                    initial_payload["max_tokens"] = max_tokens

            

            # 新增思維鏈控制引數
            if thinking_extra:
                initial_payload.update(thinking_extra)
            
            # 構建請求頭
            headers = {"Content-Type": "application/json"}
            if api_key and api_key.strip():
                headers["Authorization"] = f"Bearer {api_key}"
            
            # 取得HTTP客戶端
            request_timeout = 180.0
            if task_type in (TASK_IMAGE_CAPTION, TASK_VIDEO_CAPTION):
                request_timeout = 300.0
            client = HTTPClientPool.get_client(
                provider=provider_display_name,
                base_url=base_url,
                timeout=request_timeout
            )

            # 前置中斷檢查：如果 ComfyUI 已經中斷了，不啟動請求
            from server import PromptServer
            if hasattr(PromptServer.instance, 'execution_interrupted') and PromptServer.instance.execution_interrupted:
                return {"success": False, "error": "任務被中斷", "interrupted": True}
            
            # 建立統一進度條（自動處理等待→生成→完成的完整生命週期）
            pbar = ProgressBar(
                request_id=request_id,
                service_name=provider_display_name,
                streaming=is_streaming_progress_enabled(),
                task_type=task_type,
                source=source
            )
            
            start_time = time.perf_counter()
            last_error_msg = ""
            
            # 三級降級重試迴圈 (Level 0 -> Level 2)
            for retry_level in range(3):
                current_payload = cls._filter_payload(initial_payload, retry_level)
                
                # 如果不是Level 0，列印降級重試警告（換行輸出）
                if retry_level > 0:
                    removed_keys = set(initial_payload.keys()) - set(current_payload.keys())
                    removed_str = ", ".join(removed_keys) if removed_keys else "無引數變動"
                    print(f"\n{WARN_PREFIX} ⚠️ HTTP 400錯誤, 觸發Level-{retry_level}降級重試 | 服務:{provider_display_name} | 移除引數:[{removed_str}]", flush=True)
                    
                    # 關鍵修復：停止舊的進度條後再建立新的，防止執行緒洩漏
                    if pbar:
                        try:
                            pbar.error(f"Retry Level {retry_level}...") # 標記前一個進度條為錯誤/重試狀態
                        except:
                            pbar._stop_timer()

                    
                    # 重新建立進度條用於新一輪重試
                    pbar = ProgressBar(
                        request_id=request_id,
                        service_name=provider_display_name,
                        extra_info=f"Retry-{retry_level}",
                        streaming=is_streaming_progress_enabled(),
                        task_type=task_type,
                        source=source
                    )
                
                async def _do_stream_request():
                    nonlocal pbar
                    
                    # 定義請求核心邏輯
                    async def _request_core():
                        async with client.stream('POST', url, headers=headers, json=current_payload, follow_redirects=True) as response:
                            if response.status_code != 200:
                                error_text = await response.aread()
                                try:
                                    error_data = json.loads(error_text)
                                    msg = error_data.get('error', {}).get('message', f'HTTP {response.status_code}')
                                except:
                                    msg = f'HTTP {response.status_code}: {error_text.decode("utf-8", errors="ignore")[:200]}'
                                
                                # 智慧識別認證錯誤
                                from ..utils.common import _is_auth_error
                                if response.status_code == 401 or _is_auth_error(msg.lower()):
                                    msg = "API Key無效或缺失"
                                
                                return {
                                    "success": False, 
                                    "error": msg, 
                                    "status_code": response.status_code,
                                    "should_retry": response.status_code == 400
                                }
                            
                            full_content = ""
                            reasoning_content = ""
                            stream_error = None  # 用於捕獲流內錯誤
                            
                            async for line in response.aiter_lines():
                                # 此處的迴圈檢查依然保留，作為雙重保險
                                if cancel_event is not None and cancel_event.is_set():
                                    raise asyncio.CancelledError()
                                
                                if not line or line == "data: [DONE]" or line == "data:[DONE]": continue
                                if line.startswith("data: "): line = line[6:]
                                elif line.startswith("data:"): line = line[5:]
                                
                                try:
                                    chunk = json.loads(line)
                                    # --- 除錯日誌 (2級): 輸出原始流式資料 ---
                                    # print(f"[DEBUG-2] Chunk: {line[:200]}...", flush=True)
                                    
                                    # 關鍵修復：檢測流內錯誤（部分代理以HTTP 200+SSE方式返回錯誤）
                                    if chunk.get('error'):
                                        err = chunk['error']
                                        if isinstance(err, dict):
                                            stream_error = err.get('message', str(err))
                                        else:
                                            stream_error = str(err)
                                        break  # 立即中止流讀取
                                    
                                    if chunk.get('choices'):
                                        delta = chunk['choices'][0].get('delta', {})
                                        content = delta.get('content', '') or ''
                                        # 針對不同廠商的推理欄位進行廣譜捕獲
                                        reasoning = (
                                            delta.get('reasoning_content', '') or 
                                            delta.get('reasoning', '') or 
                                            delta.get('thinking', '') or 
                                            delta.get('thinking_process', '') or  # 備選
                                            ''
                                        )
                                        if reasoning:
                                            reasoning_content += reasoning
                                            progress_count = len(full_content) + len(reasoning_content)
                                            pbar.set_generating(progress_count)
                                            pbar.update(progress_count)
                                        if content:
                                            full_content += content
                                            if stream_callback: stream_callback(content)
                                            progress_count = len(full_content) + len(reasoning_content)
                                            pbar.set_generating(progress_count)
                                            pbar.update(progress_count)
                                except json.JSONDecodeError:
                                    continue  # 非 JSON 行（如註釋、空行），正常跳過
                                except asyncio.CancelledError:
                                    raise  # 必須重新丟擲，不能被吐掉
                                except Exception as chunk_err:
                                    # 其他異常：記錄警告後繼續，避免因單塊錯誤中斷整個流
                                    print(f"\n{WARN_PREFIX} SSE 塊解析異常: {chunk_err}", flush=True)
                                    continue
                            
                            # 如果流中檢測到錯誤，動態判斷是否應該觸發降級重試
                            if stream_error:
                                # BUG-05 修復: 部分代理（xFlow/Grok等）以 HTTP 200+SSE error 返回引數錯誤時
                                # 應當觸發降級重試，而非直接永久失敗
                                _RETRYABLE_STREAM_ERROR_KEYWORDS = [
                                    "unsupported", "invalid parameter", "invalid_request",
                                    "unknown field", "extra inputs", "not supported",
                                    "unrecognized", "unexpected", "disallowed",
                                    "does not support"
                                ]
                                stream_error_lower = stream_error.lower()
                                is_retryable_stream_error = any(
                                    kw in stream_error_lower
                                    for kw in _RETRYABLE_STREAM_ERROR_KEYWORDS
                                )
                                return {
                                    "success": False,
                                    "error": stream_error,
                                    "status_code": 200,  # HTTP層面成功，業務層面失敗
                                    "should_retry": is_retryable_stream_error  # 動態判斷是否應該降級重試
                                }
                            
                            final_content = full_content
                            # 只有當使用者沒有開啟“過濾思維鏈”時，才手動把 reasoning_content 拼回去
                            if reasoning_content and not filter_thinking_output:
                                final_content = f"<think>{reasoning_content}</think>\n{full_content}"
                            
                            elapsed_ms = int((time.perf_counter() - start_time) * 1000)
                            if not final_content.strip():
                                pbar.error("響應內容為空")
                                # --- 除錯日誌 (1級): 警告響應內容為空 ---
                                print(f"\n{WARN_PREFIX} [API響應除錯] 模型:{model} | 狀態:成功 | 但最終內容為空字串，觸發降級重試", flush=True)
                                return {
                                    "success": False,
                                    "error": "API returned empty content",
                                    "status_code": 200,
                                    "should_retry": True
                                }
                            
                            pbar.done(char_count=len(final_content), elapsed_ms=elapsed_ms)
                            
                            return {"success": True, "content": final_content}

                    # 定義監視器邏輯：每100ms檢查一次中斷訊號
                    async def _monitor_interrupts(target_task):
                        while not target_task.done():
                            is_interrupted = False
                            if cancel_event is not None and cancel_event.is_set():
                                is_interrupted = True
                            else:
                                try:
                                    from server import PromptServer
                                    if hasattr(PromptServer.instance, 'execution_interrupted') and PromptServer.instance.execution_interrupted:
                                        is_interrupted = True
                                except:
                                    pass
                            
                            if is_interrupted:
                                target_task.cancel()
                                return True
                            await asyncio.sleep(0.1)
                        return False

                    # 併發執行請求和監視器
                    req_task = asyncio.create_task(_request_core())
                    monitor_task = asyncio.create_task(_monitor_interrupts(req_task))
                    
                    try:
                        result = await req_task
                        # 關鍵修復：API 返回錯誤時，確保進度條被停止
                        if not result.get("success") and not result.get("interrupted"):
                            if not getattr(pbar, '_closed', False):
                                pbar.error(result.get("error", "API 錯誤"))
                        return result
                    except asyncio.CancelledError:
                        pbar.cancel(f"{WARN_PREFIX} 任務被中斷 | 服務:{provider_display_name}")
                        return {"success": False, "error": "中斷", "interrupted": True}
                    finally:
                        if not monitor_task.done():
                            monitor_task.cancel()

                # 執行請求
                try:
                    result = await _do_stream_request()
                except Exception as req_err:
                    # 網路層面的異常（非HTTP響應）
                    
                    # 特別處理編碼錯誤 (UnicodeEncodeError)
                    if isinstance(req_err, UnicodeEncodeError):
                        error_detail = "網路請求編碼異常: 檢測到非法字元 (\u2026 或其他非 ASCII 字元)。請檢查服務商設定中的 API Key 或 URL 是否包含多餘的省略號、引號或空格。"
                        if 'pbar' in locals() and pbar:
                            pbar.error(error_detail)
                        return {"success": False, "error": error_detail}
                    
                    if 'pbar' in locals() and pbar:
                        pbar.error(f"網路請求異常: {req_err}")
                    return {"success": False, "error": f"網路請求異常: {req_err}"}

                # 檢查結果
                if result["success"]:
                    # Ollama 服務成功後嘗試解除安裝模型
                    if provider_display_name.lower().find("ollama") != -1:
                        try:
                            from ..config_manager import config_manager
                            service_config = config_manager.get_service(provider_display_name) or {}
                            # 注入目前實際使用的 base_url，防止退回到 localhost 導致清理視訊記憶體失敗
                            service_config['base_url'] = base_url
                            await cls._unload_ollama_model(model, service_config)
                        except:
                            pass
                    return result
                
                if result.get("interrupted"):
                    return result

                last_error_msg = result["error"]
                
                # 只有 should_retry 為 True (HTTP 400) 且還有重試機會時，才繼續迴圈
                if not result.get("should_retry"):
                    break # 非400錯誤（如401, 500等），不進行降級重試，直接返回錯誤
            
            # 所有重試耗盡或非可重試錯誤
            if 'pbar' in locals() and pbar:
                pbar.error(last_error_msg)
            return {"success": False, "error": last_error_msg}
        
        # 關鍵修復：單獨捕獲 CancelledError，確保進度條被正確停止
        except asyncio.CancelledError:
            if 'pbar' in locals() and pbar:
                pbar.cancel(f"{WARN_PREFIX} 任務被外部取消 | 服務:{provider_display_name}")
            return {"success": False, "error": "任務被取消", "interrupted": True}
                    
        except Exception as e:
            if 'pbar' in locals() and pbar:
                pbar.error(format_api_error(e, provider_display_name))
            return {"success": False, "error": format_api_error(e, provider_display_name)}
    
    @staticmethod
    async def _unload_ollama_model(model: str, provider_config: Dict[str, Any]):
        """
        解除安裝Ollama模型以釋放視訊記憶體和記憶體
        
        引數:
            model: 模型名稱
            provider_config: 提供商設定字典
        """
        try:
            # 檢查是否啟用自動釋放
            auto_unload = provider_config.get('auto_unload', True)
            if not auto_unload:
                from ..utils.common import PROCESS_PREFIX
                print(f"{PROCESS_PREFIX} Ollama模型已保留 | 模型:{model}")
                return
            
            await wait_before_ollama_unload()
            
            # 取得base_url
            base_url = provider_config.get('base_url', 'http://localhost:11434')
            if base_url.endswith('/v1'):
                base_url = base_url[:-3]
            
            # 呼叫Ollama API解除安裝模型
            url = f"{base_url}/api/generate"
            payload = {
                "model": model,
                "keep_alive": 0
            }
            
            # 建立臨時客戶端（解除安裝操作不需要複用，停用代理避免localhost請求被攔截）
            async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
                response = await client.post(url, json=payload)
                if response.status_code == 200:
                    from ..utils.common import PROCESS_PREFIX
                    print(f"{PROCESS_PREFIX} Ollama模型已釋放 | 模型:{model}")
                
        except Exception as e:
            from ..utils.common import WARN_PREFIX
            print(f"{WARN_PREFIX} Ollama模型釋放失敗（不影響結果） | 模型:{model} | 錯誤:{str(e)[:50]}")
    
    @classmethod
    def get_provider_display_name(cls, provider: str) -> str:
        """
        取得提供商顯示名稱
        優先從config_manager取得服務的真實名稱，兜底使用provider key
        """
        # 優先嚐試從config_manager取得服務名稱
        try:
            from ..config_manager import config_manager
            service = config_manager.get_service(provider)
            if service and 'name' in service:
                return service['name']
        except Exception:
            pass
        
        # 兜底直接返回key
        return provider
    
    @classmethod
    def get_provider_base_url(cls, provider: str, config: Optional[Dict[str, Any]] = None) -> Optional[str]:
        """
        取得提供商的base_url
        僅用於custom provider的邏輯，其他情況應直接從config取得
        """
        if provider == 'custom' and config:
            base_url = config.get('base_url')
            # 確保base_url不以/chat/completions結尾
            if base_url and base_url.endswith('/chat/completions'):
                base_url = base_url[:-len('/chat/completions')]
            return base_url
        
        return None

    @staticmethod
    def _sanitize_config_str(s: str) -> str:
        """
        清理設定字串中的非法字元（如空格、引號、不可見字元等）
        防止因複製貼上導致的請求失敗。
        
        關鍵修復：傳入 None 或非字串時統一返回空字串 ""，
        避免後續拼接產生 "Bearer None" 等無效認證頭。
        """
        if not s or not isinstance(s, str):
            return ""  # 統一返回空字串，不返回 None
        # 1. 移除兩端空格和常見引號
        s = s.strip().strip('"').strip("'")
        # 2. 移除常見的 Unicode 干擾字元（如 \u2026 省略號）
        # 注意：這裡我們選擇將其替換為空，因為 API Key 中不應包含這些字元
        s = s.replace('\u2026', '') 
        # 3. 移除不可見的製表符和換行符
        s = s.replace('\t', '').replace('\n', '').replace('\r', '')
        return s
