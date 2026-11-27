"""
提示詞翻譯節點 - V3 版本

V3 遷移說明：
    - 繼承 LLMNodeBase（工具基類 Mixin）+ io.ComfyNode（V3 節點基類）
    - INPUT_TYPES → define_schema()，返回 io.Schema
    - IS_CHANGED → fingerprint_inputs()
    - def translate(self, ...) → @classmethod execute(cls, ...)
    - 原輔助例項方法全部轉換為 @classmethod
    - 返回 io.NodeOutput(val) 代替 (val,)
    - hidden unique_id 透過 cls.hidden.unique_id 訪問
    - 不再匯出 NODE_CLASS_MAPPINGS，由頂層 __init__.py 的 ComfyExtension 統一註冊
"""

import hashlib
import re

from comfy.model_management import InterruptProcessingException
from comfy_api.latest import io

from ..services.llm import LLMService
from ..utils.common import (
    format_api_error, format_model_with_thinking, generate_request_id,
    log_prepare, log_error, TASK_TRANSLATE, SOURCE_NODE
)
from ..services.thinking_control import build_thinking_suppression
from .base import LLMNodeBase


class PromptTranslate(LLMNodeBase, io.ComfyNode):
    """
    提示詞翻譯節點（V3）
    自動識別輸入語言並翻譯成目標語言，支援多種翻譯服務
    """

    @classmethod
    def define_schema(cls):
        """定義節點 Schema（V3 替代 INPUT_TYPES + 類屬性）"""
        # ---動態取得翻譯服務/模型列表---
        service_options = cls.get_translate_service_options()
        default_service = service_options[0] if service_options else ""

        return io.Schema(
            node_id="PromptTranslate",
            display_name="✨Prompt Translate",
            category="✨Prompt Assistant",
            description="Auto-detect input language and translate to target language",
            inputs=[
                io.String.Input(
                    "source_text",
                    force_input=True,
                    default="",
                    multiline=True,
                    placeholder="Input text to translate...",
                    tooltip="Text to translate",
                ),
                io.Combo.Input(
                    "target_language",
                    options=["English", "Chinese"],
                    default="English",
                ),
                io.Combo.Input(
                    "translate_service",
                    options=service_options,
                    default=default_service,
                    tooltip="Select translation service and model",
                ),
                # Ollama 自動釋放視訊記憶體
                io.Boolean.Input(
                    "ollama_auto_unload",
                    default=True,
                    label_on="Enable",
                    label_off="Disable",
                    tooltip="Auto unload Ollama model after generation",
                ),
                io.Int.Input(
                    "seed",
                    default=0,
                    min=0,
                    max=0xffffffffffffffff,
                    control_after_generate=True,
                ),
            ],
            outputs=[
                io.String.Output("translated_text"),
            ],
            hidden=[io.Hidden.unique_id],
        )

    @classmethod
    def fingerprint_inputs(
        cls,
        source_text=None, target_language=None, translate_service=None,
        ollama_auto_unload=None, seed=None
    ):
        """
        替代 V1 IS_CHANGED，只在輸入內容真正變化時才觸發重新執行
        使用輸入引數的雜湊值作為判斷依據
        """
        text_hash = ""
        if source_text:
            text_hash = hashlib.md5(source_text.encode('utf-8')).hexdigest()

        input_hash = hash((
            text_hash,
            target_language,
            translate_service,
            bool(ollama_auto_unload),
            seed
        ))
        return input_hash

    @classmethod
    def _contains_chinese(cls, text: str) -> bool:
        """檢查文字是否包含中文字元"""
        if not text:
            return False
        return bool(re.search('[\u4e00-\u9fa5]', text))

    @classmethod
    def _detect_language(cls, text: str) -> str:
        """自動檢測文字語言"""
        if not text:
            return "auto"

        # 檢查是否為純英文（只包含 ASCII 可列印字元）
        is_pure_english = bool(re.fullmatch(r'[ -~]+', text))
        # 檢查是否包含中文字元
        contains_chinese = cls._contains_chinese(text)

        if contains_chinese:
            return "zh"
        elif is_pure_english:
            return "en"
        else:
            return "auto"

    @classmethod
    def _translate_with_llm(cls, text, from_lang, to_lang, service_id, model_name, service, service_display_name, from_lang_name, to_lang_name, auto_unload, unique_id):
        """使用 LLM 翻譯服務"""
        # ---構建 provider_config---
        llm_models = service.get('llm_models', [])
        target_model = None

        if model_name:
            target_model = next((m for m in llm_models if m.get('name') == model_name), None)

        if not target_model:
            target_model = next(
                (m for m in llm_models if m.get('is_default')),
                llm_models[0] if llm_models else None
            )

        if not target_model:
            return None, {"success": False, "error": f"Service {service_display_name} has no available models"}

        provider_config = {
            'provider': service_id,
            'model': target_model.get('name', ''),
            'base_url': service.get('base_url', ''),
            'api_key': service.get('api_key', ''),
            'temperature': target_model.get('temperature', 0.7),
            'max_tokens': target_model.get('max_tokens', 1000),
            'top_p': target_model.get('top_p', 0.9),
        }

        # Ollama 特殊處理：新增 auto_unload 設定
        if service.get('type') == 'ollama':
            provider_config['auto_unload'] = auto_unload

        # 建立請求 ID
        request_id = generate_request_id("trans", "llm", unique_id)

        # 檢查是否關閉思維鏈
        model_full_name = provider_config.get('model')
        disable_thinking_enabled = service.get('disable_thinking', True)
        thinking_extra = build_thinking_suppression(service_id, model_full_name) if disable_thinking_enabled else None
        model_display = format_model_with_thinking(model_full_name, bool(thinking_extra))

        # 取得服務顯示名稱
        service_display_name = service.get('name', service_id)

        # 準備階段日誌
        log_prepare(TASK_TRANSLATE, request_id, SOURCE_NODE, service_display_name, model_display, None, {"方向": f"{from_lang_name}→{to_lang_name}", "長度": len(text)})

        # 檢查 API 金鑰和模型
        api_key = provider_config.get('api_key', '')
        model = provider_config.get('model', '')

        if not model:
            return request_id, {"success": False, "error": f"Please configure model for {service_display_name}"}
        if cls._service_requires_api_key(service) and not api_key:
            return request_id, {"success": False, "error": f"Please configure API key and model for {service_display_name}"}

        # 執行翻譯（非同步執行緒 + 可中斷）
        result = cls._run_llm_task(
            LLMService.translate,
            service_id,
            text=text,
            from_lang=from_lang,
            to_lang=to_lang,
            request_id=request_id,
            stream_callback=None,
            custom_provider=service_id,
            custom_provider_config=provider_config,
            task_type=TASK_TRANSLATE,
            source=SOURCE_NODE
        )
        return request_id, result

    @classmethod
    def execute(cls, source_text, target_language, translate_service, ollama_auto_unload, seed=None):
        """
        翻譯文字函式（V3 classmethod 版本）
        透過 cls.hidden.unique_id 訪問節點唯一 ID
        """
        # 從 cls.hidden 取得節點唯一 ID
        unique_id = cls.hidden.unique_id
        request_id = None

        try:
            # 檢查輸入
            if not source_text or not source_text.strip():
                return io.NodeOutput("")

            # 自動檢測源語言
            detected_lang = cls._detect_language(source_text)
            to_lang = "en" if target_language == "English" else "zh"

            # 智慧跳過翻譯邏輯
            skip_translation = False
            if to_lang == 'en' and detected_lang == 'en':
                from ..utils.common import _ANSI_CLEAR_EOL
                print(f"\r{_ANSI_CLEAR_EOL}{cls.REQUEST_PREFIX} 檢測到英文輸入，目標為英文，無需翻譯", flush=True)
                skip_translation = True
            elif to_lang == 'zh' and detected_lang == 'zh':
                from ..utils.common import _ANSI_CLEAR_EOL
                print(f"\r{_ANSI_CLEAR_EOL}{cls.REQUEST_PREFIX} 檢測到中文輸入，目標為中文，無需翻譯", flush=True)
                skip_translation = True

            if skip_translation:
                return io.NodeOutput(source_text)

            # 對映語言名稱
            lang_map = {'zh': '中文', 'en': '英文', 'auto': '原文'}
            from_lang_name = lang_map.get(detected_lang, detected_lang)
            to_lang_name = lang_map.get(to_lang, to_lang)

            # ---解析服務/模型字串---
            service_id, model_name = cls.parse_service_model(translate_service)
            if not service_id:
                raise ValueError(f"Invalid service selection: {translate_service}")

            # ---LLM 翻譯：取得服務設定---
            from ..config_manager import config_manager
            service = config_manager.get_service(service_id)
            if not service:
                raise ValueError(f"Service config not found: {translate_service}")

            request_id, result = cls._translate_with_llm(
                source_text, detected_lang, to_lang,
                service_id, model_name, service,
                translate_service, from_lang_name, to_lang_name,
                ollama_auto_unload, unique_id
            )

            if result and result.get('success'):
                translated_text = result.get('data', {}).get('translated', '').strip()
                if not translated_text:
                    error_msg = 'API returned empty result'
                    raise RuntimeError(f"❌Translation failed: {error_msg}")
                # 結果階段日誌由服務層統一輸出，節點層不再重複列印
                return io.NodeOutput(translated_text)
            else:
                error_msg = result.get('error', 'Unknown error') if result else 'No result returned'
                if error_msg == "任務被中斷":
                    raise InterruptProcessingException()
                log_error(TASK_TRANSLATE, request_id, error_msg)
                raise RuntimeError(f"Translation failed: {error_msg}")

        except InterruptProcessingException:
            # 不列印日誌，由基類統一列印
            raise
        except Exception as e:
            error_msg = format_api_error(e, translate_service)
            log_error(TASK_TRANSLATE, request_id, error_msg)
            raise RuntimeError(f"Translation error: {error_msg}")
