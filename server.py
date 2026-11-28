from aiohttp import web
from server import PromptServer
from .config_manager import config_manager
from .services.llm import LLMService
from .services.vlm import VisionService
from .services.caption_jobs import get_caption_job_manager
from .services.model_list import get_models_from_service
import base64
import json
import traceback
import asyncio
import folder_paths
import imageio
import os
from .utils.common import (
    # 統一日誌字首（從 common.py 匯入）
    PREFIX, ERROR_PREFIX, PROCESS_PREFIX,
    REQUEST_PREFIX, WARN_PREFIX,
    _ANSI_CLEAR_EOL,
    # 統一日誌函式和常量
    log_prepare, TASK_TRANSLATE, TASK_EXPAND, TASK_IMAGE_CAPTION, SOURCE_FRONTEND
)
from .utils.video import extract_frame_by_index, get_video_frame_info

# 動態取得外掛目錄名作為路由字首的基礎
# 這樣即使資料夾被重新命名（例如加上 comfyui- 字首），路由也會自動適配
NODE_DIR_NAME = os.path.basename(os.path.dirname(os.path.abspath(__file__)))
API_PREFIX = f'/{NODE_DIR_NAME}/api'

PROMPT_CHAT_FORMAT_SYSTEM = """你是影像與影片提示詞的結構化助手。
請根據使用者提供的原始 prompt 與繁體中文翻譯，輸出可直接使用的英文 prompt。
只輸出最終 prompt，不要 JSON，不要 Markdown code fence，不要解釋或前言。

不論生圖或生影，都必須嚴格使用以下 section 格式，所有 section 都要保留：

subject_definitions:
...

summary:
...

retention_analysis:
...

detailed_description:
Subject: ...
Identity: ...
State: ...
Motion: ...
Transitions: ...
Lighting: ...
Quality: ...
Negative: ...
Body: ...
Sound: ...
Camera: ...
Reference: ...

overall_soundscape:
...

non_diegetic_music:
...

constraints:
...

規則：
- 保留原作的主體、身份、構圖、鏡頭、光線、時間碼、Shot 編號、聲音與否定限制。
- 不確定的欄位填 None，不要省略 section。
- 不要加入原文沒有的角色或劇情。
- 生圖時 Motion / Transitions / Sound / 時間碼可使用 None 或靜態描述。
"""

# print(f"{PREFIX} API 路由已掛載至: {API_PREFIX}")

# 在伺服器初始化時驗證啟用提示詞
config_manager.validate_and_fix_active_prompts()
# 新增：在啟動時補全模型提供商及引數
config_manager.validate_and_fix_model_params()



# 用於跟蹤正在進行的非同步任務
ACTIVE_TASKS = {}

# ---流式進度設定（執行時狀態，實時生效無需重啟）---
_streaming_progress_enabled = True

def is_streaming_progress_enabled():
    """供其他模組查詢目前流式進度設定"""
    return _streaming_progress_enabled

# 不再使用RouteTableDef
# routes = web.RouteTableDef()

def get_result_text(result):
    """
    智慧提取介面返回中的文字內容，用於字元統計。
    優先順序：data.translated > data.expanded > data.description > data.result > data.text > result > data（str）
    """
    if not isinstance(result, dict):
        return str(result) if result is not None else ''
    data = result.get('data')
    if isinstance(data, dict):
        for key in ['translated', 'expanded', 'description', 'result', 'text']:
            if key in data and isinstance(data[key], str):
                return data[key]
    if isinstance(data, str):
        return data
    if 'result' in result and isinstance(result['result'], str):
        return result['result']
    if 'text' in result and isinstance(result['text'], str):
        return result['text']
    return ''

# ---流式進度設定API---

@PromptServer.instance.routes.get(f'{API_PREFIX}/settings/streaming_progress')
async def get_streaming_progress_setting(request):
    """取得流式進度設定"""
    return web.json_response({"enabled": _streaming_progress_enabled})

@PromptServer.instance.routes.post(f'{API_PREFIX}/settings/streaming_progress')
async def set_streaming_progress_setting(request):
    """設定流式進度（實時生效，不需重啟）"""
    global _streaming_progress_enabled
    try:
        data = await request.json()
        _streaming_progress_enabled = data.get("enabled", True)
        return web.json_response({"success": True})
    except Exception as e:
        print(f"{ERROR_PREFIX} 更新流式進度設定失敗: {str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/llm')
async def get_llm_config(request):
    """取得LLM設定"""
    config = config_manager.get_llm_config()
    return web.json_response(config)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/vision')
async def get_vision_config(request):
    """取得視覺模型設定"""
    config = config_manager.get_vision_config()
    return web.json_response(config)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/translate')
async def get_translate_config(request):
    """取得翻譯服務設定"""
    config = config_manager.get_translate_config()
    return web.json_response(config)

# --- 方案A：API Key掩碼介面（安全版本）---

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/llm/masked')
async def get_llm_config_masked(request):
    """
    取得LLM設定（API Key掩碼版本）
    用於前端顯示，不暴露完整API Key
    """
    config = config_manager.get_llm_config_masked()
    return web.json_response(config)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/vision/masked')
async def get_vision_config_masked(request):
    """
    取得視覺模型設定（API Key掩碼版本）
    用於前端顯示，不暴露完整API Key
    """
    config = config_manager.get_vision_config_masked()
    return web.json_response(config)

# --- 服務商管理API介面（v2.0）---

@PromptServer.instance.routes.get(f'{API_PREFIX}/services')
async def get_services_list(request):
    """
    取得所有服務商列表
    返回所有已設定的服務商（不包含敏感資訊）
    """
    try:
        services = config_manager.get_all_services()

        # 移除敏感資訊
        safe_services = []
        for service in services:
            safe_service = service.copy()
            # 移除加密的API Key
            if 'api_key_encrypted' in safe_service:
                del safe_service['api_key_encrypted']
            # 新增掩碼資訊
            safe_service['has_api_key'] = bool(service.get('api_key_encrypted'))
            safe_services.append(safe_service)

        return web.json_response({
            "success": True,
            "services": safe_services
        })
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得服務商列表失敗 | 錯誤:{str(e)}")
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/services/{{service_id}}/masked')
async def get_service_masked(request):
    """
    取得指定服務商設定（掩碼版本）
    API Key為掩碼，不暴露完整值
    """
    try:
        service_id = request.match_info['service_id']
        service = config_manager.get_service(service_id)

        if not service:
            return web.json_response({
                "success": False,
                "error": f"服務商不存在: {service_id}"
            }, status=404)

        # 掩碼處理
        safe_service = service.copy()
        if 'api_key_encrypted' in safe_service:
            # 解密後掩碼
            from .utils.common import SimpleEncryption
            api_key = SimpleEncryption.decrypt(safe_service['api_key_encrypted'])
            safe_service['api_key_masked'] = config_manager.mask_api_key(api_key)
            safe_service['api_key_exists'] = bool(api_key)
            del safe_service['api_key_encrypted']

        return web.json_response({
            "success": True,
            "service": safe_service
        })
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得服務商設定失敗 | 錯誤:{str(e)}")
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/services')
async def create_service(request):
    """
    建立新的服務商
    請求體: {type, name, base_url, api_key, description}
    """
    try:
        data = await request.json()

        service_type = data.get('type')
        name = data.get('name')
        base_url = data.get('base_url', '')
        api_key = data.get('api_key', '')
        description = data.get('description', '')

        if not service_type or not name:
            return web.json_response({
                "success": False,
                "error": "缺少必需引數: type 和 name"
            }, status=400)

        service_id = config_manager.create_service(
            service_type=service_type,
            name=name,
            base_url=base_url,
            api_key=api_key,
            description=description
        )

        if service_id:
            print(f"{PREFIX} 成功建立服務商 | 名稱:{name} | ID:{service_id}")
            return web.json_response({
                "success": True,
                "service_id": service_id
            })
        else:
            return web.json_response({
                "success": False,
                "error": "建立服務商失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 建立服務商異常 | 錯誤:{str(e)}")
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)

@PromptServer.instance.routes.put(f'{API_PREFIX}/services/{{service_id}}')
async def update_service_config(request):
    """
    更新服務商設定
    請求體: {name, description, base_url, api_key, auto_unload}
    注意：僅在payload包含api_key時才更新API Key
    """
    try:
        service_id = request.match_info['service_id']
        data = await request.json()

        # 更新服務商
        success = config_manager.update_service(service_id, **data)

        if success:
            print(f"{PREFIX} 成功更新服務商 | ID:{service_id}")
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "更新服務商失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 更新服務商異常 | 錯誤:{str(e)}")
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)

@PromptServer.instance.routes.delete(f'{API_PREFIX}/services/{{service_id}}')
async def delete_service(request):
    """
    刪除服務商
    """
    try:
        service_id = request.match_info['service_id']

        success = config_manager.delete_service(service_id)

        if success:
            print(f"{PREFIX} 成功刪除服務商 | ID:{service_id}")
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "刪除服務商失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 刪除服務商異常 | 錯誤:{str(e)}")
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/services/{{service_id}}')
async def get_service(request):
    """
    取得指定服務商的設定
    """
    try:
        service_id = request.match_info.get('service_id')
        service = config_manager.get_service(service_id)

        if service:
            return web.json_response({
                "success": True,
                "service": service
            })
        else:
            return web.json_response({
                "success": False,
                "error": f"服務商不存在: {service_id}"
            }, status=404)

    except Exception as e:
        print(f"{ERROR_PREFIX} 取得服務商失敗: {str(e)}")
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/services/current')
async def set_current_service_api(request):
    """
    設定目前使用的服務商
    請求體: {service_type: 'llm'|'vlm'|'translate', service_id: string, model_name?: string}
    """
    try:
        data = await request.json()
        service_type = data.get('service_type')
        service_id = data.get('service_id')
        model_name = data.get('model_name')  # 可選引數

        # 驗證引數
        if not service_type or not service_id:
            return web.json_response({
                "success": False,
                "error": "缺少必要引數: service_type 和 service_id"
            }, status=400)

        if service_type not in ['llm', 'vlm', 'translate']:
            return web.json_response({
                "success": False,
                "error": "service_type必須為'llm'、'vlm'或'translate'"
            }, status=400)

        # 呼叫設定管理器設定服務(現在支援model_name引數)
        success = config_manager.set_current_service(service_type, service_id, model_name)

        if success:
            return web.json_response({
                "success": True,
                "message": f"成功設定目前{service_type}服務"
            })
        else:
            return web.json_response({
                "success": False,
                "error": "設定服務失敗"
            }, status=500)
    except Exception as e:
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)

# ====================== 模型列表API ======================

@PromptServer.instance.routes.get(f'{API_PREFIX}/services/{{service_id}}/models')
async def get_service_models(request):
    """
    取得服務商的模型列表
    """
    try:
        service_id = request.match_info.get('service_id')

        # 取得服務商資訊
        service = config_manager.get_service(service_id)

        if not service:
            print(f"{ERROR_PREFIX} 服務商不存在 | ID:{service_id}")
            return web.json_response({
                "success": False,
                "error": f"服務商不存在: {service_id}"
            }, status=404)

        base_url = service.get('base_url', '')
        api_key = service.get('api_key', '')
        service_type = service.get('type', 'openai_compatible')

        # 特殊處理:智譜服務強制使用 'zhipu' 型別(使用預定義列表)
        if service_id == 'zhipu':
            service_type = 'zhipu'

        # 取得模型列表（新格式包含success和error）
        result = get_models_from_service(base_url, api_key, service_type)

        # 檢查是否成功
        if not result.get('success'):
            error_msg = result.get('error', '未知錯誤')
            print(f"{ERROR_PREFIX} 取得模型列表失敗: {error_msg}")
            return web.json_response({
                "success": False,
                "error": error_msg
            }, status=400)

        models = result.get('models', {'llm': [], 'vlm': []})

        # 統計模型總數(LLM和VLM列表相同,只統計一個)
        total_count = len(models.get('llm', []))
        print(f"{PREFIX} 模型列表取得成功 | 共 {total_count} 個模型")

        return web.json_response({
            "success": True,
            "models": models
        })

    except Exception as e:
        print(f"{ERROR_PREFIX} 取得模型列表失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)


@PromptServer.instance.routes.post(f'{API_PREFIX}/services/{{service_id}}/models')
async def add_model_to_service_api(request):
    """
    新增模型到服務商

    Request body: {model_type, model_name, temperature, top_p, max_tokens}
    """
    try:
        service_id = request.match_info.get('service_id')
        data = await request.json()

        model_type = data.get('model_type')
        model_name = data.get('model_name')
        temperature = data.get('temperature', 0.7)
        top_p = data.get('top_p', 0.9)
        max_tokens = data.get('max_tokens', 4096)

        if not model_type or not model_name:
            return web.json_response({
                "success": False,
                "error": "缺少必需引數: model_type 和 model_name"
            }, status=400)

        success = config_manager.add_model_to_service(
            service_id, model_type, model_name, temperature, top_p, max_tokens
        )

        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "新增模型失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 新增模型失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)


@PromptServer.instance.routes.delete(f'{API_PREFIX}/services/{{service_id}}/models/{{model_type}}/{{model_name}}')
async def delete_model_from_service_api(request):
    """
    從服務商刪除模型
    """
    try:
        service_id = request.match_info.get('service_id')
        model_type = request.match_info.get('model_type')
        model_name = request.match_info.get('model_name')

        success = config_manager.delete_model_from_service(service_id, model_type, model_name)

        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "刪除模型失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 刪除模型失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)


@PromptServer.instance.routes.put(f'{API_PREFIX}/services/{{service_id}}/models/default')
async def set_default_model_api(request):
    """
    設定預設模型

    Request body: {model_type, model_name}
    """
    try:
        service_id = request.match_info.get('service_id')
        data = await request.json()

        model_type = data.get('model_type')
        model_name = data.get('model_name')

        if not model_type or not model_name:
            return web.json_response({
                "success": False,
                "error": "缺少必需引數: model_type 和 model_name"
            }, status=400)

        success = config_manager.set_default_model(service_id, model_type, model_name)

        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "設定預設模型失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 設定預設模型失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)


@PromptServer.instance.routes.put(f'{API_PREFIX}/services/{{service_id}}/models/order')
async def update_model_order_api(request):
    """
    更新模型順序

    Request body: {model_type, model_names}
    """
    try:
        service_id = request.match_info.get('service_id')
        data = await request.json()

        model_type = data.get('model_type')
        model_names = data.get('model_names', [])

        if not model_type:
            return web.json_response({
                "success": False,
                "error": "缺少必需引數: model_type"
            }, status=400)

        success = config_manager.update_model_order(service_id, model_type, model_names)

        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "更新模型順序失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 更新模型順序失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)


@PromptServer.instance.routes.put(f'{API_PREFIX}/services/order')
async def update_services_order_api(request):
    """
    更新服務商順序

    Request body: {service_ids: ['id1', 'id2', ...]}
    """
    try:
        data = await request.json()
        service_ids = data.get('service_ids', [])

        if not service_ids:
            return web.json_response({
                "success": False,
                "error": "缺少必需引數: service_ids"
            }, status=400)

        success = config_manager.update_services_order(service_ids)

        if success:
            print(f"{PREFIX} 成功更新服務商順序 | 順序:{', '.join(service_ids)}")
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "更新服務商順序失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 更新服務商順序失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)


@PromptServer.instance.routes.put(f'{API_PREFIX}/services/{{service_id}}/models/parameter')
async def update_model_parameter_api(request):
    """
    更新模型引數

    Request body: {model_type, model_name, parameter_name, parameter_value}
    """
    try:
        service_id = request.match_info.get('service_id')
        data = await request.json()

        model_type = data.get('model_type')
        model_name = data.get('model_name')
        parameter_name = data.get('parameter_name')
        parameter_value = data.get('parameter_value')

        if not all([model_type, model_name, parameter_name, parameter_value is not None]):
            return web.json_response({
                "success": False,
                "error": "缺少必需引數"
            }, status=400)

        success = config_manager.update_model_parameter(
            service_id, model_type, model_name, parameter_name, parameter_value
        )

        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({
                "success": False,
                "error": "更新模型引數失敗"
            }, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 更新模型引數失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return web.json_response({
            "success": False,
            "error": str(e)
        }, status=500)


# ====================== 設定API ======================

def _load_ui_locale_messages(language: str):
    """載入介面本地化詞典"""
    # 基礎路徑
    locales_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "locales")

    # 嘗試載入請求的語言，如果失敗退回到中文
    locale_path = os.path.join(locales_dir, language, "ui.json")
    if os.path.exists(locale_path):
        normalized = language
    else:
        normalized = "zh"
        locale_path = os.path.join(locales_dir, normalized, "ui.json")

    try:
        with open(locale_path, "r", encoding="utf-8") as f:
            return normalized, json.load(f)
    except Exception as e:
        print(f"{ERROR_PREFIX} 無法讀取語言檔案 {locale_path}: {str(e)}")
        # 最後的兜底，返回空詞典
        return "zh", {}

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/ui_locale/{{language}}')
async def get_ui_locale(request):
    """取得前端UI本地化詞典"""
    try:
        language = request.match_info.get("language", "zh")
        normalized, messages = _load_ui_locale_messages(language)
        return web.json_response({
            "success": True,
            "language": normalized,
            "messages": messages
        })
    except Exception as e:
        print(f"{ERROR_PREFIX} UI本地化詞典載入失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/system_prompts')
async def get_system_prompts_config(request):
    """取得系統提示詞設定"""
    config = config_manager.get_system_prompts()
    return web.json_response(config)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/default_system_prompts')
async def get_default_system_prompts_config(request):
    """取得預設系統提示詞設定"""
    default_prompts = config_manager.default_system_prompts
    return web.json_response(default_prompts)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/tags')
async def get_tags_config(request):
    """取得標籤設定（已廢棄，tags.json 已被 CSV 系統替代）"""
    try:
        # tags.json 已廢棄，返回空物件
        return web.json_response({})
    except Exception as e:
        print(f"{ERROR_PREFIX} 標籤設定載入失敗 | 錯誤:{str(e)}")
        return web.json_response({"error": str(e)}, status=500)



@PromptServer.instance.routes.get(f'{API_PREFIX}/config/tags_user')
async def get_user_tags_config(request):
    """取得使用者自訂標籤設定"""
    try:
        # 使用設定管理器載入使用者標籤
        user_tags = config_manager.load_user_tags()

        return web.json_response(user_tags)
    except Exception as e:
        print(f"{ERROR_PREFIX} 使用者標籤設定載入失敗 | 錯誤:{str(e)}")
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/tags_user')
async def update_user_tags_config(request):
    """更新使用者自訂標籤設定"""
    try:
        data = await request.json()

        # 檢查資料結構是否正確
        if not isinstance(data, dict):
            print(f"{ERROR_PREFIX} 使用者標籤設定更新失敗 | 錯誤:引數格式錯誤")
            return web.json_response({"error": "引數格式錯誤"}, status=400)

        # 使用設定管理器儲存使用者標籤
        success = config_manager.save_user_tags(data)

        if success:
            return web.json_response({"success": True})
        else:
            print(f"{ERROR_PREFIX} 使用者標籤設定檔更新失敗")
            return web.json_response({"error": "儲存失敗"}, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 使用者標籤設定更新異常 | 錯誤:{str(e)}")
        return web.json_response({"error": str(e)}, status=500)

# ---CSV標籤系統API---

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/tags_files')
async def get_tags_files(request):
    """取得tags目錄下所有CSV檔案列表"""
    try:
        files = config_manager.list_tags_files()
        return web.json_response({"success": True, "files": files})
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得標籤檔案列表失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/tags_csv/{{filename}}')
async def get_tags_csv(request):
    """載入指定CSV標籤檔案"""
    try:
        filename = request.match_info.get('filename')
        if not filename or not filename.endswith('.csv'):
            return web.json_response({"success": False, "error": "無效的檔名"}, status=400)

        tags_data = config_manager.load_tags_csv(filename)
        return web.json_response({"success": True, "data": tags_data})
    except Exception as e:
        print(f"{ERROR_PREFIX} 載入CSV標籤檔案失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/tags_csv/{{filename}}')
async def save_tags_csv(request):
    """儲存標籤資料到指定CSV檔案"""
    try:
        filename = request.match_info.get('filename')
        if not filename or not filename.endswith('.csv'):
            return web.json_response({"success": False, "error": "無效的檔名"}, status=400)

        data = await request.json()
        tags_data = data.get('data', {})

        success = config_manager.save_tags_csv(filename, tags_data)
        if success:
            print(f"{PREFIX} CSV標籤檔案儲存成功 | 檔案:{filename}")
            return web.json_response({"success": True})
        else:
            return web.json_response({"success": False, "error": "儲存失敗"}, status=500)
    except Exception as e:
        print(f"{ERROR_PREFIX} 儲存CSV標籤檔案失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/tags_selection')
async def get_tags_selection(request):
    """取得使用者選擇的標籤檔案"""
    try:
        selection = config_manager.get_tags_selection()
        return web.json_response({"success": True, "selection": selection})
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得標籤選擇失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/tags_selection')
async def save_tags_selection(request):
    """儲存使用者選擇的標籤檔案"""
    try:
        data = await request.json()
        success = config_manager.save_tags_selection(data)
        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({"success": False, "error": "儲存失敗"}, status=500)
    except Exception as e:
        print(f"{ERROR_PREFIX} 儲存標籤選擇失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/config/favorites')
async def get_favorites(request):
    """取得收藏列表"""
    try:
        favorites = config_manager.get_favorites()
        return web.json_response({"success": True, "favorites": favorites})
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得收藏列表失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/favorites/add')
async def add_favorite(request):
    """新增單個收藏"""
    try:
        data = await request.json()
        tag_value = data.get('tag_value')
        tag_name = data.get('tag_name')  # 取得可選的標籤名稱
        category = data.get('category')  # 取得可選的分類（來原始檔）
        if not tag_value:
            return web.json_response({"success": False, "error": "缺少tag_value引數"}, status=400)

        success = config_manager.add_favorite(tag_value, tag_name, category)
        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({"success": False, "error": "新增失敗"}, status=500)
    except Exception as e:
        print(f"{ERROR_PREFIX} 新增收藏失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/favorites/remove')
async def remove_favorite(request):
    """移除單個收藏"""
    try:
        data = await request.json()
        tag_value = data.get('tag_value')
        category = data.get('category')
        if not tag_value:
            return web.json_response({"success": False, "error": "缺少tag_value引數"}, status=400)

        success = config_manager.remove_favorite(tag_value, category)
        if success:
            return web.json_response({"success": True})
        else:
            return web.json_response({"success": False, "error": "移除失敗"}, status=500)
    except Exception as e:
        print(f"{ERROR_PREFIX} 移除收藏失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/system_prompts')
async def update_system_prompts_config(request):
    """更新系統提示詞設定"""
    try:
        data = await request.json()

        # 檢查資料結構是否正確
        if not isinstance(data, dict):
            print(f"{ERROR_PREFIX} 系統提示詞設定更新失敗 | 錯誤:引數格式錯誤")
            return web.json_response({'error': '引數格式錯誤'}, status=400)

        # 前端會直接傳送包含 active_prompts 的完整設定，後端只需驗證並儲存
        if 'active_prompts' not in data:
            print(f"{WARN_PREFIX} 系統提示詞設定更新警告 | 錯誤:缺少 active_prompts，嘗試從現有設定恢復")
            # 即使缺少，也嘗試從目前設定中恢復，以增強健壯性
            current_config = config_manager.get_system_prompts()
            data['active_prompts'] = current_config.get('active_prompts', {
                "expand": None, "vision_zh": None, "vision_en": None
            })

        # 將 active_prompts 分離出來單獨處理
        active_prompts_to_update = data.pop('active_prompts', None)

        # 清理提示詞資料中可能存在的isActive標誌（以防萬一）
        for prompt_type in ['expand_prompts', 'vision_prompts']:
            if prompt_type in data:
                for prompt_id, prompt_data in data[prompt_type].items():
                    if isinstance(prompt_data, dict) and 'isActive' in prompt_data:
                        del prompt_data['isActive']

        # 更新提示詞定義
        success = config_manager.update_system_prompts(data)

        # 如果有 active_prompts，則更新它們
        if active_prompts_to_update:
            success = success and config_manager.update_active_prompts(active_prompts_to_update)

        if success:
            active_prompts = active_prompts_to_update or {}
            expand_id = active_prompts.get('expand', '無')
            vision_zh_id = active_prompts.get('vision_zh', '無')
            vision_en_id = active_prompts.get('vision_en', '無')
            print(f"{PREFIX} 系統提示詞設定更新成功 | 啟用提示詞: 提示詞優化={expand_id}, 中文反推={vision_zh_id}, 英文反推={vision_en_id}")

            # 在更新設定後驗證啟用提示詞
            print(f"{PREFIX} 正在驗證更新後的啟用提示詞設定...")
            config_manager.validate_and_fix_active_prompts()

            return web.json_response({'success': True})
        else:
            print(f"{ERROR_PREFIX} 系統提示詞設定更新失敗")
            return web.json_response({'error': '設定更新失敗'}, status=500)
    except Exception as e:
        print(f"{ERROR_PREFIX} 系統提示詞設定更新異常 | 錯誤:{str(e)}")
        return web.json_response({'error': str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/active_prompt')
async def update_active_prompt_config(request):
    """更新單個啟用的提示詞設定"""
    try:
        data = await request.json()
        prompt_type = data.get('type')
        prompt_id = data.get('prompt_id')

        if not prompt_type or not prompt_id:
            return web.json_response({'error': '缺少引數 type 或 prompt_id'}, status=400)

        success = config_manager.update_active_prompt(prompt_type, prompt_id)

        if success:
            print(f"{PREFIX} 啟用的提示詞已更新 | 型別:{prompt_type} | ID:{prompt_id}")

            # 在更新單個啟用提示詞後驗證設定
            print(f"{PREFIX} 正在驗證更新後的啟用提示詞設定...")
            config_manager.validate_and_fix_active_prompts()

            return web.json_response({'success': True})
        else:
            print(f"{ERROR_PREFIX} 啟用的提示詞更新失敗")
            return web.json_response({'error': '設定更新失敗'}, status=500)
    except Exception as e:
        print(f"{ERROR_PREFIX} 啟用的提示詞更新異常 | 錯誤:{str(e)}")
        return web.json_response({'error': str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/llm')
async def update_llm_config(request):
    """更新LLM設定"""
    try:
        data = await request.json()
        current_provider = data.get('current_provider')
        providers = data.get('providers', {})

        # 確保至少有一個引數提供
        if not current_provider and not providers:
            print(f"{ERROR_PREFIX} LLM設定更新失敗 | 錯誤:引數不能全為空")
            return web.json_response({'error': '引數不能全為空'}, status=400)

        success = True

        # 先更新各提供商的設定
        if providers:
            # 逐個更新各提供商的設定
            for provider, provider_config in providers.items():
                if provider not in ['zhipu', 'siliconflow', '302ai', 'ollama', 'custom']:
                    continue

                model = provider_config.get('model')
                api_key = provider_config.get('api_key')
                base_url = provider_config.get('base_url')
                temperature = provider_config.get('temperature')
                max_tokens = provider_config.get('max_tokens')
                top_p = provider_config.get('top_p')
                auto_unload = provider_config.get('auto_unload')

                # 更新設定，但不更新current_provider
                success = success and config_manager.update_llm_config(
                    provider=provider,
                    model=model,
                    base_url=base_url,
                    api_key=api_key,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    top_p=top_p,
                    auto_unload=auto_unload,
                    update_current=False
                )

        # 最後更新目前提供商
        if current_provider:
            success = success and config_manager.update_llm_config(
                provider=current_provider,
                update_current=True
            )

        if success:
            print(f"{PREFIX} LLM設定更新成功")
            return web.json_response({'success': True})
        else:
            print(f"{ERROR_PREFIX} LLM設定更新失敗")
            return web.json_response({'error': '設定更新失敗'}, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} LLM設定更新異常 | 錯誤:{str(e)}")
        return web.json_response({'error': str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/config/vision')
async def update_vision_config(request):
    """更新視覺模型設定"""
    try:
        data = await request.json()
        current_provider = data.get('current_provider')
        providers = data.get('providers', {})

        # 確保至少有一個引數提供
        if not current_provider and not providers:
            print(f"{ERROR_PREFIX} 視覺模型設定更新失敗 | 錯誤:引數不能全為空")
            return web.json_response({'error': '引數不能全為空'}, status=400)

        success = True

        # 先更新各提供商的設定
        if providers:
            # 逐個更新各提供商的設定
            for provider, provider_config in providers.items():
                if provider not in ['zhipu', 'siliconflow', '302ai', 'ollama', 'custom']:
                    continue

                model = provider_config.get('model')
                api_key = provider_config.get('api_key')
                base_url = provider_config.get('base_url')
                temperature = provider_config.get('temperature')
                max_tokens = provider_config.get('max_tokens')
                top_p = provider_config.get('top_p')
                auto_unload = provider_config.get('auto_unload')

                # 更新設定，但不更新current_provider
                success = success and config_manager.update_vision_config(
                    provider=provider,
                    model=model,
                    base_url=base_url,
                    api_key=api_key,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    top_p=top_p,
                    auto_unload=auto_unload,
                    update_current=False
                )

        # 最後更新目前提供商
        if current_provider:
            success = success and config_manager.update_vision_config(
                provider=current_provider,
                update_current=True
            )

        if success:
            print(f"{PREFIX} 視覺模型設定更新成功")
            return web.json_response({'success': True})
        else:
            print(f"{ERROR_PREFIX} 視覺模型設定更新失敗")
            return web.json_response({'error': '設定更新失敗'}, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 視覺模型設定更新異常 | 錯誤:{str(e)}")
        return web.json_response({'error': str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/request/cancel')
async def cancel_request(request):
    """取消一個正在進行的非同步請求"""
    try:
        data = await request.json()
        request_id = data.get("request_id")

        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)

        task = ACTIVE_TASKS.get(request_id)
        if task and not task.done():
            task.cancel()
            # 從字典中移除已取消的任務
            del ACTIVE_TASKS[request_id]
            print(f"{WARN_PREFIX} 請求已取消 | ID:{request_id}")
            return web.json_response({"success": True, "message": "請求已取消"})
        else:
            return web.json_response({"success": False, "error": "未找到活動任務或任務已完成"}, status=404)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} 取消請求時發生異常 | 錯誤:{error_msg}")
        return web.json_response({"success": False, "error": error_msg}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/caption/jobs')
async def caption_job_create(request):
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"error": "invalid JSON body"}, status=400)

    node_id = str(data.get("node_id") or "").strip()
    image_key = str(data.get("image_key") or "").strip()
    image = data.get("image")
    workflow_id = str(data.get("workflow_id") or "").strip()
    kind = str(data.get("kind") or "image").strip() or "image"
    video = data.get("video") if isinstance(data.get("video"), dict) else None
    selection_mode = str(data.get("selection_mode") or "auto").strip() or "auto"
    segments = data.get("segments") if isinstance(data.get("segments"), list) else None
    fps = data.get("fps")
    if selection_mode == "manual":
        from .utils.video_sampling import validate_segments
        try:
            segments = validate_segments(segments or [])
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        if not segments:
            return web.json_response({"error": "manual selection requires segments"}, status=400)
    if not node_id or not image_key:
        return web.json_response({"error": "node_id and image_key are required"}, status=400)
    if kind == "video":
        if not video or not str(video.get("filename") or "").strip():
            return web.json_response({"error": "video filename is required"}, status=400)
    elif not isinstance(image, str) or not image:
        return web.json_response({"error": "image is required"}, status=400)

    try:
        job = await get_caption_job_manager().create(
            node_id, image_key, image, workflow_id,
            kind=kind, video=video, selection_mode=selection_mode,
            segments=segments, fps=fps,
        )
        return web.json_response({"job": job})
    except Exception as exc:
        return web.json_response({"error": str(exc)}, status=500)

@PromptServer.instance.routes.get(f'{API_PREFIX}/caption/jobs/latest')
async def caption_job_latest(request):
    node_id = str(request.query.get("node_id") or "").strip()
    image_key = str(request.query.get("image_key") or "").strip()
    if not node_id or not image_key:
        return web.json_response({"error": "node_id and image_key are required"}, status=400)
    job = get_caption_job_manager().store.latest(node_id, image_key)
    return web.json_response({"job": job})

@PromptServer.instance.routes.get(f'{API_PREFIX}/caption/jobs/active')
async def caption_job_active(request):
    node_id = str(request.query.get("node_id") or "").strip()
    kind = str(request.query.get("kind") or "").strip() or None
    if not node_id:
        return web.json_response({"error": "node_id is required"}, status=400)
    job = get_caption_job_manager().store.active_for_node(node_id, kind)
    return web.json_response({"job": job})

@PromptServer.instance.routes.get(f'{API_PREFIX}/caption/jobs/{{job_id}}')
async def caption_job_get(request):
    job = get_caption_job_manager().store.get(request.match_info["job_id"])
    if job is None:
        return web.json_response({"error": "not found"}, status=404)
    return web.json_response({"job": job})

@PromptServer.instance.routes.post(f'{API_PREFIX}/caption/jobs/{{job_id}}/cancel')
async def caption_job_cancel(request):
    job = await get_caption_job_manager().cancel(request.match_info["job_id"])
    if job is None:
        return web.json_response({"error": "not found"}, status=404)
    return web.json_response({"job": job})

# 新增API路由

@PromptServer.instance.routes.post(f'{API_PREFIX}/llm/expand')
async def llm_expand(request):
    """LLM擴寫API"""
    request_id = None
    try:
        data = await request.json()
        prompt = data.get("prompt")
        request_id = data.get("request_id")

        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)

        # 準備階段日誌
        from .services.thinking_control import build_thinking_suppression
        from .utils.common import format_model_with_thinking
        from .services.openai_base import OpenAICompatibleService

        llm_config = config_manager.get_llm_config()
        if llm_config:
            provider = llm_config.get('provider', 'ollama')
            model = llm_config.get('model', '')
            provider_display = OpenAICompatibleService.get_provider_display_name(provider)

            # 檢查disable_thinking設定
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True

            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            model_display = format_model_with_thinking(model, bool(thinking_extra))

            # 取得規則名稱
            system_prompts = config_manager.get_system_prompts()
            rule_name = "未知規則"
            if system_prompts and 'expand_prompts' in system_prompts:
                active_prompt_id = system_prompts.get('active_prompts', {}).get('expand', 'expand_default')
                if active_prompt_id in system_prompts['expand_prompts']:
                    rule_name = system_prompts['expand_prompts'][active_prompt_id].get('name', active_prompt_id)
                elif len(system_prompts['expand_prompts']) > 0:
                    # 如果啟用的ID不存在,使用第一個
                    first_id = list(system_prompts['expand_prompts'].keys())[0]
                    rule_name = system_prompts['expand_prompts'][first_id].get('name', first_id)

            log_prepare(TASK_EXPAND, request_id, SOURCE_FRONTEND, provider_display, model_display, rule_name, {"長度": len(prompt)})

        # 建立並註冊任務
        task = asyncio.create_task(LLMService.expand_prompt(prompt, request_id, task_type=TASK_EXPAND, source=SOURCE_FRONTEND))
        ACTIVE_TASKS[request_id] = task

        result = await task

        # 服務層已輸出錯誤日誌，此處不再重複輸出
        return web.json_response(result)
    except asyncio.CancelledError:
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} LLM提示詞優化任務被取消 | ID:{request_id}", flush=True)
        return web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} LLM提示詞優化請求異常 | 請求ID:{request_id if request_id else '未知'} | 錯誤:{error_msg}")
        return web.json_response({"success": False, "error": error_msg})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]




@PromptServer.instance.routes.post(f'{API_PREFIX}/llm/format-prompt/stream')
async def llm_format_prompt_stream(request):
    """串流生成 PromptChat section 格式 prompt。"""
    request_id = None
    response = None
    try:
        data = await request.json()
        source = data.get("source", "")
        translation = data.get("translation", "")
        instruction = data.get("instruction", "")
        system_prompt = data.get("system_prompt", "")
        provided_user_prompt = data.get("user_prompt", "")
        request_id = data.get("request_id")
        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)
        if not source and not translation and not provided_user_prompt:
            return web.json_response({"success": False, "error": "缺少 prompt 內容"}, status=400)

        response = web.StreamResponse(
            status=200,
            headers={
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',
            }
        )
        await response.prepare(request)

        user_prompt = provided_user_prompt or (
            "原始 prompt:\n" + source +
            "\n\n繁體中文翻譯:\n" + translation +
            ("\n\n使用者指示:\n" + instruction if instruction else "") +
            "\n\n請輸出最終英文 prompt。"
        )
        system_content = system_prompt or PROMPT_CHAT_FORMAT_SYSTEM
        full_content = []

        def stream_callback(chunk):
            full_content.append(chunk)
            return chunk

        async def run_format():
            return await LLMService.expand_prompt(
                user_prompt,
                request_id,
                system_message_override={"name": "PromptChat systemPrompt", "content": system_content},
                stream_callback=stream_callback,
                task_type=TASK_EXPAND,
                source=SOURCE_FRONTEND,
            )

        task = asyncio.create_task(run_format())
        ACTIVE_TASKS[request_id] = task

        last_sent_index = 0
        while not task.done():
            while last_sent_index < len(full_content):
                chunk = full_content[last_sent_index]
                sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
                await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
                last_sent_index += 1
            await asyncio.sleep(0.05)

        while last_sent_index < len(full_content):
            chunk = full_content[last_sent_index]
            sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
            await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
            last_sent_index += 1

        result = await task
        done_data = json.dumps({"done": True, "result": result}, ensure_ascii=False)
        await response.write(f"data: {done_data}\n\n".encode('utf-8'))
        await response.write_eof()
        return response

    except asyncio.CancelledError:
        if response:
            error_data = json.dumps({"error": "請求已取消", "cancelled": True}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
        return response if response else web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} 串流 Prompt 格式生成異常 | 請求ID:{request_id or '未知'} | 錯誤:{error_msg}")
        if response:
            error_data = json.dumps({"error": error_msg}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
            return response
        return web.json_response({"success": False, "error": error_msg})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]


@PromptServer.instance.routes.post(f'{API_PREFIX}/llm/format-prompt')
async def llm_format_prompt(request):
    """用提示詞優化模型產生 PromptChat section 格式的 prompt。"""
    request_id = None
    try:
        data = await request.json()
        source = data.get("source", "")
        translation = data.get("translation", "")
        instruction = data.get("instruction", "")
        system_prompt = data.get("system_prompt", "")
        provided_user_prompt = data.get("user_prompt", "")
        request_id = data.get("request_id")
        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)
        if not source and not translation and not provided_user_prompt:
            return web.json_response({"success": False, "error": "缺少 prompt 內容"}, status=400)

        user_prompt = provided_user_prompt or (
            "原始 prompt:\n" + source +
            "\n\n繁體中文翻譯:\n" + translation +
            ("\n\n使用者指示:\n" + instruction if instruction else "") +
            "\n\n請輸出最終英文 prompt。"
        )
        task = asyncio.create_task(LLMService.expand_prompt(
            user_prompt,
            request_id,
            system_message_override={
                "name": "PromptChat systemPrompt",
                "content": system_prompt or PROMPT_CHAT_FORMAT_SYSTEM,
            },
            task_type=TASK_EXPAND,
            source=SOURCE_FRONTEND,
        ))
        ACTIVE_TASKS[request_id] = task
        result = await task
        return web.json_response(result)
    except asyncio.CancelledError:
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} Prompt 格式生成任務被取消 | ID:{request_id}", flush=True)
        return web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        print(f"{ERROR_PREFIX} Prompt 格式生成異常 | 請求ID:{request_id or '未知'} | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]


@PromptServer.instance.routes.post(f'{API_PREFIX}/llm/translate')
async def llm_translate(request):
    """LLM翻譯API"""
    request_id = None
    try:
        data = await request.json()
        text = data.get("text")
        from_lang = data.get("from", "auto")
        to_lang = data.get("to", "zh")
        request_id = data.get("request_id")
        is_auto = data.get("is_auto", False)
        system_prompt = data.get("system_prompt") or None

        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)

        # 準備階段日誌
        from .services.thinking_control import build_thinking_suppression
        from .utils.common import format_model_with_thinking
        from .services.openai_base import OpenAICompatibleService

        prefix = AUTO_TRANSLATE_REQUEST_PREFIX if is_auto else REQUEST_PREFIX
        # 語言顯示文字對映
        lang_names = {
            "auto": "自動檢測", "zh": "簡體中文", "en": "英文", "zh-TW": "繁體中文",
            "ja": "日語", "ko": "韓語", "ar": "阿拉伯語", "es": "西班牙語",
            "fa": "波斯語", "fr": "法語", "pt-BR": "葡萄牙語(巴西)", "ru": "俄語", "tr": "土耳其語"
        }
        from_lang_name = lang_names.get(from_lang, from_lang)
        to_lang_name = lang_names.get(to_lang, to_lang)

        # 使用獨立的翻譯設定
        translate_config = config_manager.get_translate_config()
        if translate_config:
            provider = translate_config.get('provider', '')
            model = translate_config.get('model', '')
            provider_display = OpenAICompatibleService.get_provider_display_name(provider)

            # 檢查disable_thinking設定
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True

            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            model_display = format_model_with_thinking(model, bool(thinking_extra))

            log_prepare(TASK_TRANSLATE, request_id, SOURCE_FRONTEND, provider_display, model_display, None, {"方向": f"{from_lang_name}→{to_lang_name}", "長度": len(text)})

        # 建立並註冊任務
        task = asyncio.create_task(LLMService.translate(
            text=text,
            from_lang=from_lang,
            to_lang=to_lang,
            request_id=request_id,
            custom_provider=provider if translate_config else None,
            custom_provider_config=translate_config,
            cancel_event=None,
            task_type=TASK_TRANSLATE,
            source=SOURCE_FRONTEND,
            system_prompt_override=system_prompt
        ))
        ACTIVE_TASKS[request_id] = task

        result = await task

        # 服務層已輸出錯誤日誌，此處不再重複輸出
        return web.json_response(result)
    except asyncio.CancelledError:
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} LLM翻譯任務被取消 | ID:{request_id}", flush=True)
        return web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} LLM翻譯請求異常 | 請求ID:{request_id if request_id else '未知'} | 錯誤:{error_msg}")
        return web.json_response({"success": False, "error": error_msg})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]

@PromptServer.instance.routes.post(f'{API_PREFIX}/vlm/analyze')
async def vlm_analyze(request):
    """視覺分析API"""
    request_id = None
    try:
        data = await request.json()
        image_data = data.get("image")
        request_id = data.get("request_id")
        # 從請求中取得提示詞內容，這是關鍵的修復
        prompt_content = data.get("prompt")

        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)

        # 準備階段日誌
        from .services.thinking_control import build_thinking_suppression
        from .utils.common import format_model_with_thinking
        from .services.openai_base import OpenAICompatibleService

        vision_config = config_manager.get_vision_config()
        if vision_config:
            provider = vision_config.get('provider', 'ollama')
            model = vision_config.get('model', '')
            provider_display = OpenAICompatibleService.get_provider_display_name(provider)

            # 檢查disable_thinking設定
            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True

            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            model_display = format_model_with_thinking(model, bool(thinking_extra))

            # 取得規則名稱
            rule_name = "預設規則"
            if prompt_content:
                # 如果前端傳了自訂提示詞,嘗試匹配規則名稱
                system_prompts = config_manager.get_system_prompts()
                if system_prompts and 'vision_prompts' in system_prompts:
                    # 嘗試從vision_prompts中匹配
                    for prompt_id, prompt_data in system_prompts['vision_prompts'].items():
                        if prompt_data.get('content') == prompt_content:
                            rule_name = prompt_data.get('name', prompt_id)
                            break
                    else:
                        # 如果沒有匹配到,說明是自訂的
                        rule_name = "自訂規則"
            else:
                # 使用啟用的系統提示詞(需要判斷語言)
                # 這裡簡化為取得啟用的中文規則,實際應該根據提示詞判斷語言
                system_prompts = config_manager.get_system_prompts()
                if system_prompts:
                    active_prompts = system_prompts.get('active_prompts', {})
                    # 優先使用中文規則
                    active_prompt_id = active_prompts.get('vision_zh')
                    if active_prompt_id and 'vision_prompts' in system_prompts:
                        if active_prompt_id in system_prompts['vision_prompts']:
                            rule_name = system_prompts['vision_prompts'][active_prompt_id].get('name', active_prompt_id)

            log_prepare(TASK_IMAGE_CAPTION, request_id, SOURCE_FRONTEND, provider_display, model_display, rule_name)

        # 建立並註冊任務，使用新的介面簽名
        task = asyncio.create_task(VisionService.analyze_image(
            image_data=image_data,
            request_id=request_id,
            prompt_content=prompt_content,
            task_type=TASK_IMAGE_CAPTION,
            source=SOURCE_FRONTEND
        ))
        ACTIVE_TASKS[request_id] = task

        result = await task

        # 服務層已輸出錯誤日誌，此處不再重複輸出
        return web.json_response(result)
    except asyncio.CancelledError:
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} 視覺分析任務被取消 | ID:{request_id}", flush=True)
        return web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} 視覺分析請求異常 | 請求ID:{request_id if request_id else '未知'} | 錯誤:{error_msg}")
        return web.json_response({"success": False, "error": error_msg})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]

# ---流式輸出API（SSE）---

@PromptServer.instance.routes.post(f'{API_PREFIX}/vlm/analyze/stream')
async def vlm_analyze_stream(request):
    """
    視覺分析API（流式版本）
    使用 Server-Sent Events (SSE) 逐 token 推送分析結果
    """
    request_id = None
    response = None
    try:
        data = await request.json()
        image_data = data.get("image")
        request_id = data.get("request_id")
        prompt_content = data.get("prompt")

        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)

        # 建立 SSE 響應
        response = web.StreamResponse(
            status=200,
            headers={
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',  # 停用 nginx 緩衝
            }
        )
        await response.prepare(request)

        # 準備階段日誌
        from .services.thinking_control import build_thinking_suppression
        from .utils.common import format_model_with_thinking
        from .services.openai_base import OpenAICompatibleService

        vision_config = config_manager.get_vision_config()
        if vision_config:
            provider = vision_config.get('provider', 'ollama')
            model = vision_config.get('model', '')
            provider_display = OpenAICompatibleService.get_provider_display_name(provider)

            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True

            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            model_display = format_model_with_thinking(model, bool(thinking_extra))

            # 取得規則名稱
            rule_name = "預設規則"
            if prompt_content:
                system_prompts = config_manager.get_system_prompts()
                if system_prompts and 'vision_prompts' in system_prompts:
                    for prompt_id, prompt_data in system_prompts['vision_prompts'].items():
                        if prompt_data.get('content') == prompt_content:
                            rule_name = prompt_data.get('name', prompt_id)
                            break
                    else:
                        rule_name = "自訂規則"

            log_prepare(TASK_IMAGE_CAPTION, request_id, SOURCE_FRONTEND, provider_display, model_display, rule_name)

        # 用於收集完整內容
        full_content = []

        # 定義流式回撥
        def stream_callback(chunk):
            full_content.append(chunk)
            # 將 chunk 作為 SSE 事件傳送（同步版本，由呼叫者處理）
            return chunk

        # 建立任務
        async def run_analysis():
            return await VisionService.analyze_image(
                image_data=image_data,
                request_id=request_id,
                prompt_content=prompt_content,
                stream_callback=stream_callback,
                task_type=TASK_IMAGE_CAPTION,
                source=SOURCE_FRONTEND
            )

        task = asyncio.create_task(run_analysis())
        ACTIVE_TASKS[request_id] = task

        # 輪詢併傳送流式內容
        last_sent_index = 0
        while not task.done():
            # 傳送新的 chunks
            while last_sent_index < len(full_content):
                chunk = full_content[last_sent_index]
                sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
                await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
                last_sent_index += 1
            await asyncio.sleep(0.05)  # 50ms 輪詢間隔

        # 傳送剩餘的 chunks
        while last_sent_index < len(full_content):
            chunk = full_content[last_sent_index]
            sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
            await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
            last_sent_index += 1

        # 取得結果
        result = await task

        # 傳送完成訊號
        done_data = json.dumps({"done": True, "result": result}, ensure_ascii=False)
        await response.write(f"data: {done_data}\n\n".encode('utf-8'))

        await response.write_eof()
        return response

    except asyncio.CancelledError:
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} 流式視覺分析任務被取消 | ID:{request_id}", flush=True)
        if response:
            error_data = json.dumps({"error": "請求已取消", "cancelled": True}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
        return response if response else web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} 流式視覺分析請求異常 | 請求ID:{request_id if request_id else '未知'} | 錯誤:{error_msg}")
        if response:
            error_data = json.dumps({"error": error_msg}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
            return response
        return web.json_response({"success": False, "error": error_msg})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]

@PromptServer.instance.routes.post(f'{API_PREFIX}/llm/expand/stream')
async def llm_expand_stream(request):
    """
    LLM擴寫API（流式版本）
    使用 Server-Sent Events (SSE) 逐 token 推送擴寫結果
    """
    request_id = None
    response = None
    try:
        data = await request.json()
        prompt = data.get("prompt")
        request_id = data.get("request_id")

        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)

        # 建立 SSE 響應
        response = web.StreamResponse(
            status=200,
            headers={
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',
            }
        )
        await response.prepare(request)

        # 準備階段日誌
        from .services.thinking_control import build_thinking_suppression
        from .utils.common import format_model_with_thinking
        from .services.openai_base import OpenAICompatibleService

        llm_config = config_manager.get_llm_config()
        if llm_config:
            provider = llm_config.get('provider', 'ollama')
            model = llm_config.get('model', '')
            provider_display = OpenAICompatibleService.get_provider_display_name(provider)

            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True

            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            model_display = format_model_with_thinking(model, bool(thinking_extra))

            # 取得規則名稱
            system_prompts = config_manager.get_system_prompts()
            rule_name = "未知規則"
            if system_prompts and 'expand_prompts' in system_prompts:
                active_prompt_id = system_prompts.get('active_prompts', {}).get('expand', 'expand_default')
                if active_prompt_id in system_prompts['expand_prompts']:
                    rule_name = system_prompts['expand_prompts'][active_prompt_id].get('name', active_prompt_id)
                elif len(system_prompts['expand_prompts']) > 0:
                    first_id = list(system_prompts['expand_prompts'].keys())[0]
                    rule_name = system_prompts['expand_prompts'][first_id].get('name', first_id)

            log_prepare(TASK_EXPAND, request_id, SOURCE_FRONTEND, provider_display, model_display, rule_name, {"長度": len(prompt)})

        # 用於收集完整內容
        full_content = []

        # 定義流式回撥
        def stream_callback(chunk):
            full_content.append(chunk)
            return chunk

        # 建立任務
        async def run_expand():
            return await LLMService.expand_prompt(
                prompt=prompt,
                request_id=request_id,
                stream_callback=stream_callback,
                task_type=TASK_EXPAND,
                source=SOURCE_FRONTEND
            )

        task = asyncio.create_task(run_expand())
        ACTIVE_TASKS[request_id] = task

        # 輪詢併傳送流式內容
        last_sent_index = 0
        while not task.done():
            while last_sent_index < len(full_content):
                chunk = full_content[last_sent_index]
                sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
                await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
                last_sent_index += 1
            await asyncio.sleep(0.05)

        # 傳送剩餘的 chunks
        while last_sent_index < len(full_content):
            chunk = full_content[last_sent_index]
            sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
            await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
            last_sent_index += 1

        # 取得結果
        result = await task

        # 傳送完成訊號
        done_data = json.dumps({"done": True, "result": result}, ensure_ascii=False)
        await response.write(f"data: {done_data}\n\n".encode('utf-8'))

        await response.write_eof()
        return response

    except asyncio.CancelledError:
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} 流式LLM擴寫任務被取消 | ID:{request_id}", flush=True)
        if response:
            error_data = json.dumps({"error": "請求已取消", "cancelled": True}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
        return response if response else web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} 流式LLM擴寫請求異常 | 請求ID:{request_id if request_id else '未知'} | 錯誤:{error_msg}")
        if response:
            error_data = json.dumps({"error": error_msg}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
            return response
        return web.json_response({"success": False, "error": error_msg})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]

@PromptServer.instance.routes.post(f'{API_PREFIX}/llm/translate/stream')
async def llm_translate_stream(request):
    """
    LLM翻譯API（流式版本）
    使用 Server-Sent Events (SSE) 逐 token 推送翻譯結果
    注意：僅支援 LLM 翻譯串流
    """
    request_id = None
    response = None
    try:
        data = await request.json()
        text = data.get("text")
        from_lang = data.get("from", "auto")
        to_lang = data.get("to", "zh")
        request_id = data.get("request_id")
        system_prompt = data.get("system_prompt") or None

        if not request_id:
            return web.json_response({"success": False, "error": "缺少request_id"}, status=400)

        if not text or text.strip() == '':
            return web.json_response({"success": False, "error": "缺少翻譯文字"}, status=400)

        # 建立 SSE 響應
        response = web.StreamResponse(
            status=200,
            headers={
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no',
            }
        )
        await response.prepare(request)

        # 準備階段日誌
        from .services.thinking_control import build_thinking_suppression
        from .utils.common import format_model_with_thinking
        from .services.openai_base import OpenAICompatibleService

        # 使用翻譯服務設定（而非LLM設定）
        translate_config = config_manager.get_translate_config()
        if translate_config:
            provider = translate_config.get('provider', 'ollama')
            model = translate_config.get('model', '')
            provider_display = OpenAICompatibleService.get_provider_display_name(provider)

            service = config_manager.get_service(provider)
            disable_thinking_enabled = service.get('disable_thinking', True) if service else True

            thinking_extra = build_thinking_suppression(provider, model) if disable_thinking_enabled else None
            model_display = format_model_with_thinking(model, bool(thinking_extra))

            log_prepare(TASK_TRANSLATE, request_id, SOURCE_FRONTEND, provider_display, model_display, f"{from_lang}→{to_lang}", {"長度": len(text)})

        # 用於收集完整內容
        full_content = []

        # 定義流式回撥
        def stream_callback(chunk):
            full_content.append(chunk)
            return chunk

        # 建立任務
        async def run_translate():
            return await LLMService.translate(
                text=text,
                from_lang=from_lang,
                to_lang=to_lang,
                request_id=request_id,
                stream_callback=stream_callback,
                task_type=TASK_TRANSLATE,
                source=SOURCE_FRONTEND,
                system_prompt_override=system_prompt
            )

        task = asyncio.create_task(run_translate())
        ACTIVE_TASKS[request_id] = task

        # 輪詢併傳送流式內容
        last_sent_index = 0
        while not task.done():
            while last_sent_index < len(full_content):
                chunk = full_content[last_sent_index]
                sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
                await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
                last_sent_index += 1
            await asyncio.sleep(0.05)

        # 傳送剩餘的 chunks
        while last_sent_index < len(full_content):
            chunk = full_content[last_sent_index]
            sse_data = json.dumps({"chunk": chunk}, ensure_ascii=False)
            await response.write(f"data: {sse_data}\n\n".encode('utf-8'))
            last_sent_index += 1

        # 取得結果
        result = await task

        # 傳送完成訊號
        done_data = json.dumps({"done": True, "result": result}, ensure_ascii=False)
        await response.write(f"data: {done_data}\n\n".encode('utf-8'))

        await response.write_eof()
        return response

    except asyncio.CancelledError:
        print(f"\r{_ANSI_CLEAR_EOL}{WARN_PREFIX} 流式LLM翻譯任務被取消 | ID:{request_id}", flush=True)
        if response:
            error_data = json.dumps({"error": "請求已取消", "cancelled": True}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
        return response if response else web.json_response({"success": False, "error": "請求已取消", "cancelled": True}, status=400)
    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} 流式LLM翻譯請求異常 | 請求ID:{request_id if request_id else '未知'} | 錯誤:{error_msg}")
        if response:
            error_data = json.dumps({"error": error_msg}, ensure_ascii=False)
            await response.write(f"data: {error_data}\n\n".encode('utf-8'))
            await response.write_eof()
            return response
        return web.json_response({"success": False, "error": error_msg})
    finally:
        if request_id and request_id in ACTIVE_TASKS:
            del ACTIVE_TASKS[request_id]

@PromptServer.instance.routes.post(f'{API_PREFIX}/video/info')
async def get_video_info(request):
    """取得影片檔案資訊(FPS, 時長等)"""
    try:
        data = await request.json()
        filename = data.get("filename")
        subfolder = data.get("subfolder", "")
        type_ = data.get("type", "input")

        if not filename:
            return web.json_response({"success": False, "error": "缺少檔名引數"}, status=400)

        # 取得檔案完整路徑
        file_path = None

        # 1. 嘗試直接作為絕對路徑
        if os.path.exists(filename):
            file_path = filename
        else:
            # 2. 使用ComfyUI的路徑解析
            file_path = folder_paths.get_annotated_filepath(filename)

        if not file_path or not os.path.exists(file_path):
            # 3. 嘗試在input目錄查詢
            input_dir = folder_paths.get_input_directory()
            possible_path = os.path.join(input_dir, filename)
            if os.path.exists(possible_path):
                file_path = possible_path

        if not file_path or not os.path.exists(file_path):
            return web.json_response({"success": False, "error": "找不到影片檔案"}, status=404)

        # 讀取後設資料
        info_result = get_video_frame_info(file_path)
        if info_result["success"]:
            return web.json_response({
                "success": True,
                "fps": info_result["original_fps"],
                "duration": info_result["duration"],
                "total_frames": info_result["original_total_frames"],
                "path": file_path
            })
        else:
            return web.json_response({"success": False, "error": f"讀取影片後設資料失敗: {info_result.get('error')}"}, status=500)

    except Exception as e:
        return web.json_response({"success": False, "error": str(e)}, status=500)

@PromptServer.instance.routes.post(f'{API_PREFIX}/models/list')
async def get_models_list(request):
    """
    取得模型列表API
    請求引數:
    - provider: 服務提供商 (zhipu, siliconflow, 302ai, ollama, custom)
    - model_type: 模型型別 ('llm' 或 'vision')
    - recommended: 是否取得推薦列表 (可選，預設False)
    """
    try:
        data = await request.json()
        provider = data.get("provider")
        model_type = data.get("model_type", "llm")
        recommended = data.get("recommended", False)

        if not provider:
            return web.json_response({
                "success": False,
                "error": "缺少provider引數"
            }, status=400)

        # 如果請求推薦模型列表，直接返回靜態列表
        if recommended:
            result = ModelListService.get_recommended_models(provider, model_type)
            return web.json_response(result)

        # 從設定中取得對應provider的API Key
        if model_type == 'llm':
            config = config_manager.get_llm_config()
        else:
            config = config_manager.get_vision_config()

        # 取得對應provider的設定
        providers_config = config.get('providers', {})
        provider_config = providers_config.get(provider, {})
        api_key = provider_config.get('api_key', '')
        base_url = provider_config.get('base_url', '')

        # 呼叫模型列表服務
        result = ModelListService.get_models(provider, api_key, model_type, base_url)

        return web.json_response(result)

    except Exception as e:
        error_msg = str(e)
        print(f"{ERROR_PREFIX} 取得模型列表異常 | 錯誤:{error_msg}")
        return web.json_response({
            "success": False,
            "error": error_msg
        }, status=500)

# ---影片幀提取 API---

@PromptServer.instance.routes.post(f'{API_PREFIX}/video/frame')
async def get_video_frame(request):
    """
    取得影片指定幀的圖片

    請求引數：
        filename: 影片檔名
        frame_index: 幀索引（基於 force_rate 後的幀序列）
        force_rate: 強制幀率（可選，0 表示原始幀率）
        type: 檔案型別（input/output，預設 input）

    返回：
        success: 是否成功
        data: base64 編碼的 JPEG 圖片
        width/height: 圖片尺寸
    """
    try:
        data = await request.json()
        filename = data.get("filename")
        frame_index = data.get("frame_index", 0)
        force_rate = data.get("force_rate", 0)
        type_ = data.get("type", "input")

        if not filename:
            return web.json_response({"success": False, "error": "缺少檔名引數"}, status=400)

        # 取得檔案完整路徑
        file_path = None

        # 1. 嘗試直接作為絕對路徑
        if os.path.exists(filename):
            file_path = filename
        else:
            # 2. 使用 ComfyUI 的路徑解析
            file_path = folder_paths.get_annotated_filepath(filename)

        if not file_path or not os.path.exists(file_path):
            # 3. 嘗試在 input 目錄查詢
            input_dir = folder_paths.get_input_directory()
            possible_path = os.path.join(input_dir, filename)
            if os.path.exists(possible_path):
                file_path = possible_path

        if not file_path or not os.path.exists(file_path):
            return web.json_response({"success": False, "error": "找不到影片檔案"}, status=404)

        # 呼叫幀提取函式
        result = extract_frame_by_index(file_path, frame_index, force_rate)

        if result["success"]:
            return web.json_response(result)
        else:
            return web.json_response(result, status=500)

    except Exception as e:
        print(f"{ERROR_PREFIX} 幀提取失敗 | 錯誤:{str(e)}")
        return web.json_response({"success": False, "error": str(e)}, status=500)
