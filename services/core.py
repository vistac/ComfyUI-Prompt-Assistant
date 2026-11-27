"""
核心基礎設施模組
提供HTTP客戶端池管理
"""

import httpx
import os
from typing import Dict, Optional, Any, Tuple
import re


class HTTPClientPool:
    """
    HTTP客戶端池
    管理持久化的 httpx.AsyncClient，支援連線複用
    """
    _clients: Dict[Tuple[Any, ...], httpx.AsyncClient] = {}
    _loop_id: Optional[int] = None  # 記錄建立客戶端時的事件迴圈ID
    
    @classmethod
    def _check_loop_change(cls) -> bool:
        """
        檢測事件迴圈是否發生變化
        返回: True = 迴圈已變化，需要清理舊客戶端
        """
        try:
            import asyncio
            current_loop = asyncio.get_running_loop()
            current_loop_id = id(current_loop)
            
            if cls._loop_id is None:
                cls._loop_id = current_loop_id
                return False
            
            if cls._loop_id != current_loop_id:
                # 事件迴圈已變化，清理所有舊客戶端
                cls._loop_id = current_loop_id
                # 不能 await close，直接丟棄引用（讓 GC 處理）
                cls._clients.clear()
                return True
            
            return False
        except RuntimeError:
            # 沒有執行中的事件迴圈，保守處理
            return False
    
    @classmethod
    def get_client(
        cls,
        provider: str,
        base_url: Optional[str] = None,
        timeout: float = 60.0,
        proxy: Optional[str] = None,
        verify_ssl: bool = True,
        **kwargs
    ) -> httpx.AsyncClient:
        """
        取得或建立HTTP客戶端（支援連線複用）
        
        引數:
            provider: 服務商標識（用於日誌）
            base_url: API基礎URL，作為快取的Key
            timeout: 超時時間（秒）
            proxy: 代理設定
            verify_ssl: 是否驗證SSL證書
        """
        # 檢測事件迴圈變化，必要時清理舊客戶端
        cls._check_loop_change()
        
        # 智慧判定是否為本地地址
        is_local = False
        if base_url:
            is_local = any(host in str(base_url) for host in ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'])
        
        trust_env = not is_local
        cache_key = (
            base_url or provider,
            float(timeout),
            proxy or "",
            bool(verify_ssl),
            trust_env,
            tuple(sorted((key, repr(value)) for key, value in kwargs.items())),
        )
        
        if cache_key in cls._clients:
            client = cls._clients[cache_key]
            if not client.is_closed:
                return client
            
        # 建立新客戶端
        client_kwargs = {
            'timeout': httpx.Timeout(timeout, connect=10.0, read=timeout, write=60.0),
            'verify': verify_ssl,
            'follow_redirects': True,
            'http2': False,
            # 關鍵修復：根據目標地址智慧控制系統代理設定
            # 避免 HTTP_PROXY/HTTPS_PROXY 攔截本地請求，同時允許外部請求（如xflow, openai）使用代理
            'trust_env': trust_env,
            # 設定連線池保持連線
            'limits': httpx.Limits(max_keepalive_connections=10, max_connections=20, keepalive_expiry=60.0)
        }        
        if proxy:
            client_kwargs['proxies'] = proxy
        
        client_kwargs.update(kwargs)
        
        client = httpx.AsyncClient(**client_kwargs)
        cls._clients[cache_key] = client
        
        return client

    
    @classmethod
    async def close_all(cls):
        """關閉所有已建立的客戶端，徹底釋放資源"""
        for key in list(cls._clients.keys()):
            client = cls._clients.pop(key)
            try:
                await client.aclose()
            except:
                pass


# Logger 類已移除，請直接從 ..utils.common 匯入 log_prepare, log_complete, log_error 等函式使用。



class BaseAPIService:
    """
    API服務抽象基類
    所有服務（LLM, VLM, Baidu）的基礎
    """
    
    def __init__(self, http_client_pool: HTTPClientPool = None):
        """
        初始化基類
        
        引數:
            http_client_pool: HTTP客戶端池（可選，預設使用全域性池）
        """
        self.http_client_pool = http_client_pool or HTTPClientPool
    
    def get_config(self) -> Dict[str, Any]:
        """
        取得服務設定（子類必須實現）
        
        返回:
            Dict: 設定字典
        """
        raise NotImplementedError("子類必須實現 get_config 方法")
    
    async def handle_error(self, error: Exception, provider: str) -> Dict[str, Any]:
        """
        統一錯誤處理
        
        引數:
            error: 異常物件
            provider: 服務商標識
        
        返回:
            Dict: 錯誤響應
        """
        from ..utils.common import format_api_error
        error_message = format_api_error(error, provider)
        return {
            "success": False,
            "error": error_message
        }
