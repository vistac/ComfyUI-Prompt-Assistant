"""
提示詞內容提取預設節點 - V3 版本
"""

import hashlib
from typing import Dict, Any

from comfy_api.latest import io
from .base.base_node import BaseNode


class KontextPresetNode(BaseNode, io.ComfyNode):
    """
    提示詞內容提取預設節點（V3）
    允許使用者選擇一個 KonText（上下文），讀取其設定並格式化輸出預設的系統提示詞，
    將選定的引數組（包含模型和溫度）也輸出，作為後續節點的強制輸入引數。
    """
    
    # 靜態快取
    _cached_config: Dict[str, Any] = {}
    
    @classmethod
    def _load_config(cls) -> Dict[str, Any]:
        """按需取得設定，V3由於有類方法快取機制，依然可以使用"""
        from ..config_manager import config_manager
        
        config = config_manager.get_system_prompts()
        if not config:
            return {}
            
        return config

    @classmethod
    def define_schema(cls):
        config = cls._load_config()
        kontext_options = []
        
        # 解析可用的 kontext 選項
        if config and "kontexts" in config:
            for kontext in config["kontexts"]:
                kontext_options.append(kontext["name"])
                
        if not kontext_options:
            kontext_options = ["預設提取預設"]
            
        return io.Schema(
            node_id="KontextPresetNode",
            display_name="✨KonText Extractor",
            category="✨Prompt Assistant",
            description="Extract and format prompt templates from a selected KonText",
            inputs=[
                io.Combo.Input(
                    "kontext",
                    options=kontext_options,
                    default=kontext_options[0] if kontext_options else None
                ),
            ],
            outputs=[
                io.String.Output("system_prompt"),
            ],
        )

    @classmethod
    def fingerprint_inputs(cls, kontext=None):
        return hash((kontext,))

    @classmethod
    def execute(cls, kontext):
        config = cls._load_config()
        system_prompt = ""
        
        if config and "kontexts" in config:
            for k in config["kontexts"]:
                if k["name"] == kontext:
                    system_prompt = k.get("prompt", "")
                    break
                    
        return io.NodeOutput(system_prompt)