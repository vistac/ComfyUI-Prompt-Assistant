import os
import re
import logging
from . import server

from comfy_api.latest import io, ComfyExtension

# 匯入所有重構後的 V3 節點
from .node.translate_node import PromptTranslate
from .node.image_caption_node import ImageCaptionNode
from .node.kontext_preset_node import KontextPresetNode
from .node.expand_node import PromptExpand
from .node.video_caption_node import VideoCaptionNode

WEB_DIRECTORY = "./js"

def get_version():
    """
    從pyproject.toml檔案中讀取版本號
    """
    try:
        toml_path = os.path.join(os.path.dirname(__file__), "pyproject.toml")
        with open(toml_path, "r", encoding='utf-8') as f:
            content = f.read()
            version_match = re.search(r'version\s*=\s*"([^"]+)"', content)
            if version_match:
                return version_match.group(1)
            raise ValueError("未在pyproject.toml中找到版本號")
    except Exception as e:
        print(f"讀取版本號失敗: {str(e)}")
        raise

def inject_version_to_frontend():
    """
    將版本號注入到前端全域性變數
    """
    js_code = f"""
window.PromptAssistant_Version = "{VERSION}";
    """
    
    js_dir = os.path.join(os.path.dirname(__file__), "js")
    if not os.path.exists(js_dir):
        os.makedirs(js_dir)
    
    version_file = os.path.join(js_dir, "version.js")
    with open(version_file, "w", encoding='utf-8') as f:
        f.write(js_code)

# 初始化版本號
VERSION = get_version()

# 執行初始化操作
inject_version_to_frontend()

# 停用httpx的詳細日誌，避免打斷單行動態顯示
logging.getLogger("httpx").setLevel(logging.WARNING)

# 列印初始化資訊
print(f"✨提示詞小助手 V{VERSION} 已啟動")

# =========================================================================
# ComfyUI V3 API 擴充套件序號產生器制
# =========================================================================

class PromptAssistantExtension(ComfyExtension):
    """
    Prompt Assistant 元件的擴充套件類
    透過 get_node_list 方法向系統註冊所有 V3 節點
    """
    async def get_node_list(self) -> list[type[io.ComfyNode]]:
        return [
            ImageCaptionNode,
            KontextPresetNode,
            PromptTranslate,
            PromptExpand,
            VideoCaptionNode,
        ]

async def comfy_entrypoint() -> PromptAssistantExtension:
    """
    V3 模組的入口函式，由 ComfyUI 啟動時自動呼叫
    替代了舊的 NODE_CLASS_MAPPINGS 和 NODE_DISPLAY_NAME_MAPPINGS
    """
    return PromptAssistantExtension()
