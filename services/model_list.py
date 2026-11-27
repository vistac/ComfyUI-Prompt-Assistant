"""
模型列表服務
支援動態API取得和預定義模型列表
"""
import httpx
import time
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Dict, List

# 匯入統一的日誌字首
try:
    from ..utils.common import ERROR_PREFIX
except ImportError:
    # 如果匯入失敗,使用預設值
    ERROR_PREFIX = "✨-錯誤"

# --- 智譜AI預定義模型列表 ---
ZHIPU_MODELS = [
    "glm-5.1",
    "glm-5",
    "glm-5-turbo",
    "glm-5v-turbo",
    "glm-4.7",
    "glm-4.7-flash",
    "glm-4.7-flashx",
    "glm-4.6",
    "glm-4.6v",
    "glm-4.6v-flash",
    "glm-4.5",
    "glm-4.5-flash",
    "glm-4.5-air",
    "glm-4.5-airx",
    "glm-4.5v",
    "glm-4-plus",
    "glm-4-flash",
    "glm-4-flash-250414",
    "glm-4-air",
    "glm-4-air-250414",
    "glm-z1-flash",
    "glm-4v-plus",
    "glm-4v-flash",
    "glm-4v",
    "glm-ocr",
    "glm-4-long",
    "glm-4-longwriter",
    "glm-zero-preview",
    "glm-4.1v-thinking-flash"
]

def get_models_from_service(base_url: str, api_key: str, service_type: str) -> Dict:

    """
    從服務提供商動態取得模型列表
    
    引數:
        base_url: API基礎URL
        api_key: API金鑰
        service_type: 服務型別 ('openai_compatible', 'ollama', 'zhipu')
    
    返回:
        Dict: {
            "success": bool,
            "models": {"llm": [...], "vlm": [...]},  # success=True時
            "error": str  # success=False時的錯誤資訊
        }
    """
    try:
        # 檢查必需引數
        if not base_url:
            return {
                "success": False,
                "error": "請填寫Base URL"
            }
        
        # 智譜使用預定義列表,不需要API Key驗證
        if service_type == 'zhipu':
            return _get_zhipu_models()
        
        if service_type == 'openai_compatible' and not api_key:
            return {
                "success": False,
                "error": "請填寫API Key"
            }
        
        # 根據服務型別呼叫不同的取得方法
        if service_type == 'ollama':
            return _fetch_ollama_models(base_url)
        else:  # openai_compatible
            return _fetch_openai_compatible_models(base_url, api_key)
            
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得模型列表異常: {str(e)}")
        return {
            "success": False,
            "error": f"取得失敗: {str(e)}"
        }


def _fetch_openai_compatible_models(base_url: str, api_key: str) -> Dict:
    """取得OpenAI相容API的模型列表"""
    try:
        url = f"{base_url.rstrip('/')}/models"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "Content-Type": "application/json"
        }
        
        response = httpx.get(url, headers=headers, timeout=10.0)
        
        if response.status_code == 401:
            return {
                "success": False,
                "error": "API Key錯誤,認證失敗"
            }
        elif response.status_code == 404:
            return {
                "success": False,
                "error": "API地址錯誤,未找到模型介面"
            }
        elif response.status_code != 200:
            return {
                "success": False,
                "error": f"API返回錯誤 (HTTP {response.status_code})"
            }
        
        data = response.json()
        models = data.get('data', [])
        
        if not models:
            return {
                "success": False,
                "error": "未找到任何可用模型"
            }
        
        # 提取模型ID並返回(LLM和VLM返回相同列表)
        model_ids = [m['id'] for m in models if 'id' in m]
        
        return {
            "success": True,
            "models": {
                "llm": model_ids.copy(),
                "vlm": model_ids.copy()
            }
        }
        
    except httpx.TimeoutException:
        return {
            "success": False,
            "error": "請求超時,請檢查網路連線"
        }
    except httpx.ConnectError:
        return {
            "success": False,
            "error": "無法連線到服務,請檢查Base URL"
        }
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得OpenAI相容模型失敗: {str(e)}")
        return {
            "success": False,
            "error": f"取得模型列表失敗: {str(e)}"
        }


_OLLAMA_CACHE = {}
_OLLAMA_CACHE_TTL = 30
_OLLAMA_CACHE_LOCK = threading.Lock()


def _ollama_model_capabilities(client: httpx.Client, clean_url: str, model_name: str) -> List[str]:
    """讀取單個 Ollama 模型的 capabilities；失敗時返回空列表。"""
    try:
        response = client.post(
            f"{clean_url}/api/show",
            json={"model": model_name},
            timeout=6.0,
        )
        if response.status_code != 200:
            return []
        return response.json().get("capabilities") or []
    except Exception:
        return []


def _fetch_ollama_models(base_url: str) -> Dict:
    """取得Ollama的模型列表，並用 capabilities 區分 LLM / VLM。"""
    try:
        # Ollama 原生 API 在根路徑,需要移除可能存在的 /v1 字尾
        clean_url = base_url.rstrip('/')
        if clean_url.endswith('/v1'):
            clean_url = clean_url[:-3]
        
        url = f"{clean_url}/api/tags"
        
        # 新增必需的請求頭(參考 ollama-python SDK)
        import platform
        headers = {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': f'comfyui-prompt-assistant/1.0 ({platform.machine()} {platform.system().lower()}) Python/{platform.python_version()}'
        }
        
        # 建立停用代理的客戶端，避免系統代理干擾localhost請求
        # 這是502錯誤的常見原因：系統代理無法正確轉發localhost請求
        with httpx.Client(proxy=None, trust_env=False) as client:
            response = client.get(url, headers=headers, timeout=10.0)
        
        if response.status_code == 404:
            return {
                "success": False,
                "error": "Ollama服務未啟動或Base URL錯誤"
            }
        elif response.status_code == 400:
            error_detail = response.text[:500] if response.text else "無響應體"
            return {
                "success": False,
                "error": f"Ollama返回400錯誤。詳情: {error_detail}"
            }
        elif response.status_code == 502:
            return {
                "success": False,
                "error": f"Ollama返回錯誤 (HTTP 502): 閘道器錯誤，請檢查Ollama服務是否正常執行"
            }
        elif response.status_code != 200:
            return {
                "success": False,
                "error": f"Ollama返回錯誤 (HTTP {response.status_code}): {response.text[:200]}"
            }
        
        data = response.json()
        models = data.get('models', [])
        
        if not models:
            return {
                "success": False,
                "error": "未找到任何Ollama模型"
            }
        
        model_names = [m['name'] for m in models if 'name' in m]

        cache_key = clean_url
        now = time.time()
        with _OLLAMA_CACHE_LOCK:
            cached = _OLLAMA_CACHE.get(cache_key)
            if cached and (now - cached[0]) < _OLLAMA_CACHE_TTL:
                return cached[1]

        with httpx.Client(proxy=None, trust_env=False) as client:
            with ThreadPoolExecutor(max_workers=6) as executor:
                capabilities = list(executor.map(
                    lambda name: _ollama_model_capabilities(client, clean_url, name),
                    model_names,
                ))

        known = [caps for caps in capabilities if caps]
        # 舊版 Ollama 不返回 capabilities：退回原本的「全部模型」行為。
        if not known:
            result = {
                "success": True,
                "models": {
                    "llm": model_names.copy(),
                    "vlm": model_names.copy(),
                },
            }
        else:
            llm_models = []
            vlm_models = []
            for name, caps in zip(model_names, capabilities):
                if not caps:
                    # 單模型查詢失敗時不要讓它消失，至少保留為 LLM。
                    llm_models.append(name)
                    continue
                if "completion" in caps:
                    llm_models.append(name)
                if "vision" in caps:
                    vlm_models.append(name)
            result = {
                "success": True,
                "models": {
                    "llm": llm_models,
                    "vlm": vlm_models,
                },
            }

        with _OLLAMA_CACHE_LOCK:
            _OLLAMA_CACHE[cache_key] = (now, result)
        return result
        
    except httpx.TimeoutException:
        return {
            "success": False,
            "error": "請求超時,Ollama可能未啟動"
        }
    except httpx.ConnectError as e:
        print(f"{ERROR_PREFIX} 無法連線到Ollama服務: {str(e)}")
        return {
            "success": False,
            "error": "無法連線到Ollama服務"
        }
    except Exception as e:
        print(f"{ERROR_PREFIX} 取得Ollama模型失敗: {str(e)}")
        import traceback
        traceback.print_exc()
        return {
            "success": False,
            "error": f"取得Ollama模型失敗: {str(e)}"
        }


def _get_zhipu_models() -> Dict:
    """
    取得智譜AI的預定義模型列表
    智譜AI暫不提供公開的模型列表API,使用預定義列表
    """
    return {
        "success": True,
        "models": {
            "llm": ZHIPU_MODELS.copy(),
            "vlm": ZHIPU_MODELS.copy()
        }
    }


