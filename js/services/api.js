/**
 * API服務
 * 透過後端API代理呼叫第三方服務，保護API金鑰安全
 */

import { logger } from '../utils/logger.js';

// 用於儲存進行中的請求的AbortController
const runningRequests = new Map();

// ---基礎路由推斷邏輯---
// 自動取得目前外掛的掛載點，消除硬編碼路徑
// 透過解析目前指令碼的 URL，提取出 extensions/ 後的目錄名
let apiBaseUrl = null;

function getDynamicApiBase() {
    if (apiBaseUrl) return apiBaseUrl;

    try {
        const scriptUrl = import.meta.url;
        const url = new URL(scriptUrl);
        const pathParts = url.pathname.split('/');

        // 策略1：尋找 /js/ 目錄段，並取其前一個段作為外掛名 (最通用)
        const jsIdx = pathParts.indexOf('js');
        if (jsIdx > 0) {
            const nodeDir = pathParts[jsIdx - 1];
            apiBaseUrl = `/${nodeDir}/api`;
        }
        // 策略2：退回到 extensions 關鍵詞尋找 (ComfyUI 標準結構)
        else {
            const extIdx = pathParts.indexOf('extensions');
            if (extIdx !== -1 && pathParts.length > extIdx + 1) {
                const nodeDir = pathParts[extIdx + 1];
                apiBaseUrl = `/${nodeDir}/api`;
            } else {
                // 策略3：硬編碼兜底
                apiBaseUrl = '/prompt-assistant/api';
            }
        }
    } catch (e) {
        apiBaseUrl = '/prompt-assistant/api';
    }
    return apiBaseUrl;
}

class APIService {
    /**
     * 取得動態 API 基礎路徑
     * 暴露模組級的 getDynamicApiBase 函式供外部呼叫
     */
    static getDynamicApiBase() {
        return getDynamicApiBase();
    }

    /**
     * 構建完整的API URL
     */
    static getApiUrl(path) {
        // 取得動態基礎路由 (例如 /comfyui_prompt_assistant/api)
        const baseApi = getDynamicApiBase();

        // 確保 path 不含重複的字首，且格式正確
        let subPath = path.startsWith('/') ? path : `/${path}`;

        // 如果 path 已經包含了 baseApi，則不再重複新增
        const fullPath = subPath.startsWith(baseApi) ? subPath : `${baseApi}${subPath}`;

        const url = `${window.location.origin}${fullPath}`;
        // logger.debug(`構建API URL: ${url}`);
        return url;
    }

    /**
     * 解析形如 [{"id":0,"text":"..."}, ...] 的JSON陣列
     * 返回 Map<id, text>
     */
    static _extractIndexedTranslations(text) {
        const arr = APIService._extractJsonArray(text);
        if (!Array.isArray(arr)) return null;
        const map = new Map();
        for (const item of arr) {
            if (!item || typeof item !== 'object') return null;
            if (!('id' in item) || !('text' in item)) return null;
            map.set(Number(item.id), String(item.text ?? ''));
        }
        return map;
    }

    /**
     * 結構化批次翻譯（純前端封裝，單次LLM請求）
     * 要求模型嚴格返回 JSON 陣列，與輸入 texts 一一對應
     */
    static async llmBatchTranslate(texts, from = 'auto', to = 'zh', request_id = null) {
        try {
            if (!Array.isArray(texts) || texts.length === 0) {
                throw new Error('待翻譯文字陣列不能為空');
            }

            // 構造結構化指令，使用索引，要求輸出嚴格的 JSON 物件陣列
            const indexed = texts.map((t, i) => ({ id: i, text: t }));
            // 強化提示詞：明確禁止 Markdown 表格格式，禁止新增 '|' 字首
            const sysHint = `你是一個專業的翻譯API。請將輸入的 JSON 陣列中的 text 欄位內容從 ${from} 翻譯為 ${to}。
            規則：
            1. 保持 JSON 結構不變，返回包含 id 和 text 的陣列。
            2. 嚴禁使用 Markdown 表格格式，嚴禁在譯文前新增 '|' 符號。
            3. 對於引數名、變數名（如 snake_case 格式），請儘可能將其翻譯為中文含義（例如：pose_images -> 姿勢影像），除非是專有名詞（如 CLIP, VAE）。
            4. 保持陣列長度與輸入一致。
            5. 直接輸出 JSON，不要包含 Markdown 程式碼塊標記（如 \`\`\`json）。`;

            const payload = { segments: indexed };
            const prompt = [
                sysHint,
                'Input: ' + JSON.stringify(payload)
            ].join('\n');

            // 複用單文字介面
            const res = await this.llmTranslate(prompt, from, to, request_id);
            if (!res || !res.success) {
                return { success: false, error: res?.error || '批次翻譯失敗' };
            }

            const content = (res.data && (res.data.translated || res.data.expanded || res.data.content)) || res.translated || res.content || '';
            // 解析為索引對映
            let mapped = APIService._extractIndexedTranslations(content);
            if (!mapped) {
                // 退回：嘗試解析為純字串陣列並順序對齊
                const arr = APIService._extractJsonArray(content);
                if (Array.isArray(arr) && arr.length === texts.length) {
                    mapped = new Map(arr.map((v, i) => [i, v]));
                }
            }

            if (!mapped) {
                return { success: false, error: '解析批次譯文失敗：未檢測到有效JSON' };
            }

            // 如果缺項，針對缺失索引做單次補救呼叫，避免整次失敗
            const translations = new Array(texts.length).fill("");
            const missingIdx = [];
            for (let i = 0; i < texts.length; i++) {
                if (mapped.has(i)) {
                    translations[i] = mapped.get(i);
                } else {
                    missingIdx.push(i);
                }
            }

            if (missingIdx.length > 0) {
                for (const i of missingIdx) {
                    const single = await this.llmTranslate(texts[i], from, to, request_id);
                    if (single && single.success) {
                        translations[i] = (single.data && single.data.translated) || '';
                    } else {
                        translations[i] = '';
                    }
                }
            }

            return { success: true, data: { translations } };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    /**
     * 並行分塊批次翻譯（優化版本）
     * 將文字陣列分塊後並行發起多個翻譯請求，顯著提升翻譯速度
     * 
     * @param {string[]} texts - 待翻譯的文字陣列
     * @param {string} from - 源語言
     * @param {string} to - 目標語言
     * @param {Object} options - 設定選項
     * @param {number} options.chunkSize - 每塊包含的文字數量（預設5）
     * @param {number} options.concurrency - 最大併發數（預設3）
     * @param {Function} options.onProgress - 進度回撥 (completedChunks, totalChunks)
     * @returns {Promise<{success: boolean, data?: {translations: string[]}, error?: string}>}
     */
    static async llmParallelBatchTranslate(texts, from = 'auto', to = 'zh', options = {}) {
        const { chunkSize = 5, concurrency = 3, onProgress = null } = options;

        try {
            if (!Array.isArray(texts) || texts.length === 0) {
                throw new Error('待翻譯文字陣列不能為空');
            }

            // 1. 分塊
            const chunks = [];
            for (let i = 0; i < texts.length; i += chunkSize) {
                chunks.push({
                    startIndex: i,
                    texts: texts.slice(i, i + chunkSize)
                });
            }

            logger.log(`[APIService] 並行分塊翻譯 | 總文字數:${texts.length} | 分塊數:${chunks.length} | 每塊:${chunkSize} | 併發:${concurrency}`);

            // 2. 建立結果陣列
            const allTranslations = new Array(texts.length).fill('');
            let completedChunks = 0;
            let hasError = false;
            let lastError = null;

            // 3. 併發控制函式
            const translateChunk = async (chunk) => {
                try {
                    const result = await this.llmBatchTranslate(chunk.texts, from, to);

                    if (result.success && result.data && result.data.translations) {
                        // 將翻譯結果填充到對應位置
                        result.data.translations.forEach((translation, idx) => {
                            allTranslations[chunk.startIndex + idx] = translation || '';
                        });
                    } else {
                        // 單塊失敗，記錄但不中斷
                        hasError = true;
                        lastError = result.error || '翻譯失敗';
                        logger.warn(`[APIService] 分塊翻譯失敗 | 起始索引:${chunk.startIndex} | 錯誤:${lastError}`);
                    }
                } catch (err) {
                    hasError = true;
                    lastError = err.message;
                    logger.error(`[APIService] 分塊翻譯異常 | 起始索引:${chunk.startIndex} | 錯誤:${err.message}`);
                } finally {
                    completedChunks++;
                    if (onProgress) {
                        onProgress(completedChunks, chunks.length);
                    }
                }
            };

            // 4. 分批併發執行（控制最大併發數）
            for (let i = 0; i < chunks.length; i += concurrency) {
                const batch = chunks.slice(i, i + concurrency);
                await Promise.all(batch.map(chunk => translateChunk(chunk)));
            }

            // 5. 檢查結果
            const successCount = allTranslations.filter(t => t && t.trim()).length;
            logger.log(`[APIService] 並行翻譯完成 | 成功:${successCount}/${texts.length}`);

            // 即使部分失敗也返回成功（有翻譯結果）
            if (successCount === 0 && texts.length > 0) {
                return { success: false, error: lastError || '所有文字翻譯失敗' };
            }

            return { success: true, data: { translations: allTranslations } };

        } catch (error) {
            logger.error(`[APIService] 並行批次翻譯失敗: ${error.message}`);
            return { success: false, error: error.message };
        }
    }

    /**
     * 從字串中提取並解析首個JSON陣列
     */
    static _extractJsonArray(text) {
        if (!text) return null;
        try {
            // 快速路徑：整段就是JSON陣列
            if (text.trim().startsWith('[')) {
                return JSON.parse(text.trim());
            }
        } catch (_) { /* ignore */ }

        // 相容模型新增的前字尾：尋找第一個 '[' 與匹配的 ']'
        const first = text.indexOf('[');
        const last = text.lastIndexOf(']');
        if (first === -1 || last === -1 || last <= first) return null;
        const candidate = text.slice(first, last + 1);
        try {
            return JSON.parse(candidate);
        } catch (e) {
            // 嘗試修正全形引號
            const normalized = candidate.replace(/[“”]/g, '"');
            try { return JSON.parse(normalized); } catch { return null; }
        }
    }

    /**
     * 生成唯一請求ID
     */
    /**
     * 生成唯一請求ID
     * 格式: 請求型別_服務型別(可選)_NodeID_四位時間戳
     */
    static generateRequestId(type, serviceType = null, nodeId = '0') {
        const timestamp = Math.floor(Date.now() / 1000).toString().slice(-4);
        const parts = [type];
        if (serviceType) {
            parts.push(serviceType);
        }
        parts.push(nodeId);
        parts.push(timestamp);
        return parts.join('_');
    }

    /**
     * 取消一個正在進行的請求
     */
    static async cancelRequest(requestId) {
        if (!requestId) return { success: false, error: "缺少requestId" };

        const controller = runningRequests.get(requestId);

        if (controller) {
            // 1. 中止前端的fetch請求
            controller.abort();
            runningRequests.delete(requestId);
            logger.debug(`前端請求已中止 | ID: ${requestId}`);
        }

        // 2. 通知後端取消任務
        try {
            const apiUrl = this.getApiUrl('request/cancel');
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ request_id: requestId })
            });
            const result = await response.json();
            logger.debug(`後端任務取消請求已傳送 | ID: ${requestId} | 結果: ${JSON.stringify(result)}`);
            return result;
        } catch (error) {
            logger.error(`後端任務取消請求失敗 | ID: ${requestId} | 錯誤: ${error.message}`);
            return { success: false, error: error.message };
        }
    }

    /**
     * 串流產生 PromptChat section 格式的 prompt
     */
    static async formatPromptStream(payload = {}, onChunk = null) {
        const {
            source = "",
            translation = "",
            instruction = "",
            system_prompt = "",
            user_prompt = "",
            request_id = null,
        } = payload;
        if (!request_id) {
            request_id = this.generateRequestId('format');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            const response = await fetch(this.getApiUrl('llm/format-prompt/stream'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ source, translation, instruction, system_prompt, user_prompt, request_id }),
                signal
            });
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let finalResult = null;
            let fullText = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';
                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    try {
                        const data = JSON.parse(line.slice(6));
                        if (data.chunk) {
                            fullText += data.chunk;
                            onChunk?.(data.chunk);
                        }
                        if (data.done) finalResult = data.result;
                        if (data.error) throw new Error(data.error);
                    } catch (parseError) {
                        if (parseError.message !== 'Unexpected end of JSON input') {
                            logger.warn(`解析 Prompt 格式 SSE 失敗: ${parseError.message}`);
                        }
                    }
                }
            }

            return finalResult || { success: true, data: { expanded: fullText } };
        } catch (error) {
            if (error.name === 'AbortError') {
                return { success: false, error: '請求已取消', cancelled: true };
            }
            return { success: false, error: error.message };
        } finally {
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    /**
     * 產生 PromptChat section 格式的 prompt（使用提示詞優化模型）
     */
    static async formatPrompt(source, translation, instruction = "", request_id = null) {
        if (!request_id) {
            request_id = this.generateRequestId('format');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            const response = await fetch(this.getApiUrl('llm/format-prompt'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ source, translation, request_id }),
                signal
            });
            return await response.json();
        } catch (error) {
            if (error.name === 'AbortError') {
                return { success: false, error: '請求已取消', cancelled: true };
            }
            return { success: false, error: error.message };
        } finally {
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    /**
     * LLM擴寫提示詞
     */
    static async llmExpandPrompt(prompt, request_id = null) {
        // 生成請求ID
        // 生成請求ID
        if (!request_id) {
            request_id = this.generateRequestId('exp');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            if (!prompt || prompt.trim() === '') {
                throw new Error('請輸入要優化的提示詞');
            }

            logger.debug(`發起LLM提示詞優化請求 | 請求ID:${request_id} | 原文:${prompt}`);

            // 呼叫後端API
            const apiUrl = this.getApiUrl('llm/expand');
            logger.debug('LLM提示詞優化API URL:', apiUrl);

            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    prompt,
                    request_id
                }),
                signal // 傳遞signal
            });

            const result = await response.json();
            logger.debug(`LLM提示詞優化請求成功 | 請求ID:${request_id} | 結果:${JSON.stringify(result)}`);

            return result;
        } catch (error) {
            if (error.name === 'AbortError') {
                logger.debug(`LLM提示詞優化請求被使用者中止 | ID: ${request_id}`);
                return { success: false, error: '請求已取消', cancelled: true };
            }
            logger.error(`LLM提示詞優化請求失敗 | 請求ID:${request_id || 'unknown'} | 錯誤:${error.message}`);
            return {
                success: false,
                error: error.message
            };
        } finally {
            // 請求完成後從Map中移除
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    /**
     * LLM翻譯文字
     */
    static async llmTranslate(text, from = 'auto', to = 'zh', request_id = null, is_auto = false, systemPrompt = null) {
        // 生成請求ID
        // 生成請求ID
        if (!request_id) {
            request_id = this.generateRequestId('trans', 'llm');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            if (!text || text.trim() === '') {
                throw new Error('請輸入要翻譯的內容');
            }

            // 呼叫後端API
            const apiUrl = this.getApiUrl('llm/translate');

            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    text,
                    from,
                    to,
                    request_id,
                    is_auto,
                    system_prompt: systemPrompt || ""
                }),
                signal // 傳遞signal
            });

            const result = await response.json();
            return result;
        } catch (error) {
            if (error.name === 'AbortError') {
                logger.debug(`LLM翻譯請求被使用者中止 | ID: ${request_id}`);
                return { success: false, error: '請求已取消', cancelled: true };
            }
            return {
                success: false,
                error: error.message
            };
        } finally {
            // 請求完成後從Map中移除
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    /**
     * 呼叫視覺模型分析影像
     */
    static async llmAnalyzeImage(imageData, prompt, request_id = null) {
        // 生成請求ID
        // 生成請求ID
        if (!request_id) {
            request_id = this.generateRequestId('icap');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            if (!imageData) {
                throw new Error('未找到有效的影像');
            }

            logger.debug(`發起視覺分析請求 | 請求ID:${request_id}`);

            // 構建API URL
            const apiUrl = this.getApiUrl('vlm/analyze');
            logger.debug('視覺分析API URL:', apiUrl);

            // 構建請求資料
            const requestData = {
                image: imageData,
                prompt: prompt, // 新增prompt
                request_id: request_id
            };

            // 傳送請求
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(requestData),
                signal // 傳遞signal
            });

            // 解析響應
            const result = await response.json();
            logger.debug(`視覺分析請求完成 | 請求ID:${request_id}`);

            return result;
        } catch (error) {
            if (error.name === 'AbortError') {
                logger.debug(`視覺分析請求被使用者中止 | ID: ${request_id}`);
                return { success: false, error: '請求已取消', cancelled: true };
            }
            logger.error(`視覺分析請求失敗 | 請求ID:${request_id || 'unknown'} | 錯誤:${error.message}`);
            return {
                success: false,
                error: error.message || '請求失敗'
            };
        } finally {
            // 請求完成後從Map中移除
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    // ---流式輸出API方法（SSE）---

    /**
     * 流式視覺分析影像
     * 使用 SSE 逐 token 接收分析結果
     * @param {string} imageData - Base64 編碼的影像資料
     * @param {string} prompt - 分析提示詞
     * @param {string} request_id - 請求ID
     * @param {Function} onChunk - 接收每個 chunk 的回撥函式
     * @returns {Promise<Object>} - 完整的分析結果
     */
    static async llmAnalyzeImageStream(imageData, prompt, request_id = null, onChunk = null) {
        if (!request_id) {
            request_id = this.generateRequestId('icap');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            if (!imageData) {
                throw new Error('未找到有效的影像');
            }

            logger.debug(`發起流式視覺分析請求 | 請求ID:${request_id}`);

            const apiUrl = this.getApiUrl('vlm/analyze/stream');
            const requestData = {
                image: imageData,
                prompt: prompt,
                request_id: request_id
            };

            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestData),
                signal
            });

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let finalResult = null;

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        try {
                            const data = JSON.parse(line.slice(6));
                            if (data.chunk && onChunk) {
                                onChunk(data.chunk);
                            }
                            if (data.done) {
                                finalResult = data.result;
                            }
                            if (data.error) {
                                throw new Error(data.error);
                            }
                        } catch (parseError) {
                            if (parseError.message !== 'Unexpected end of JSON input') {
                                logger.warn(`解析 SSE 資料失敗: ${parseError.message}`);
                            }
                        }
                    }
                }
            }

            logger.debug(`流式視覺分析請求完成 | 請求ID:${request_id}`);
            return finalResult;

        } catch (error) {
            if (error.name === 'AbortError') {
                logger.debug(`流式視覺分析請求被使用者中止 | ID: ${request_id}`);
                return { success: false, error: '請求已取消', cancelled: true };
            }
            logger.error(`流式視覺分析請求失敗 | 請求ID:${request_id || 'unknown'} | 錯誤:${error.message}`);
            return { success: false, error: error.message || '請求失敗' };
        } finally {
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    /**
     * 流式LLM擴寫提示詞
     * 使用 SSE 逐 token 接收擴寫結果
     * @param {string} prompt - 要擴寫的提示詞
     * @param {string} request_id - 請求ID
     * @param {Function} onChunk - 接收每個 chunk 的回撥函式
     * @returns {Promise<Object>} - 完整的擴寫結果
     */
    static async llmExpandPromptStream(prompt, request_id = null, onChunk = null) {
        if (!request_id) {
            request_id = this.generateRequestId('exp');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            if (!prompt || prompt.trim() === '') {
                throw new Error('請輸入要優化的提示詞');
            }

            logger.debug(`發起流式LLM提示詞優化請求 | 請求ID:${request_id}`);

            const apiUrl = this.getApiUrl('llm/expand/stream');

            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt, request_id }),
                signal
            });

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let finalResult = null;

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        try {
                            const data = JSON.parse(line.slice(6));
                            if (data.chunk && onChunk) {
                                onChunk(data.chunk);
                            }
                            if (data.done) {
                                finalResult = data.result;
                            }
                            if (data.error) {
                                throw new Error(data.error);
                            }
                        } catch (parseError) {
                            if (parseError.message !== 'Unexpected end of JSON input') {
                                logger.warn(`解析 SSE 資料失敗: ${parseError.message}`);
                            }
                        }
                    }
                }
            }

            logger.debug(`流式LLM提示詞優化請求完成 | 請求ID:${request_id}`);
            return finalResult;

        } catch (error) {
            if (error.name === 'AbortError') {
                logger.debug(`流式LLM提示詞優化請求被使用者中止 | ID: ${request_id}`);
                return { success: false, error: '請求已取消', cancelled: true };
            }
            logger.error(`流式LLM提示詞優化請求失敗 | 請求ID:${request_id || 'unknown'} | 錯誤:${error.message}`);
            return { success: false, error: error.message };
        } finally {
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    /**
     * 流式LLM翻譯
     * 使用 SSE 逐 token 接收翻譯結果
     * 注意：僅支援 LLM 翻譯服務
     * @param {string} text - 要翻譯的文字
     * @param {string} fromLang - 源語言
     * @param {string} toLang - 目標語言
     * @param {string} request_id - 請求ID
     * @param {Function} onChunk - 接收每個 chunk 的回撥函式
     * @returns {Promise<Object>} - 完整的翻譯結果
     */
    static async llmTranslateStream(text, fromLang, toLang, request_id = null, onChunk = null, systemPrompt = null) {
        if (!request_id) {
            request_id = this.generateRequestId('trans');
        }

        const controller = new AbortController();
        const signal = controller.signal;
        runningRequests.set(request_id, controller);

        try {
            if (!text || text.trim() === '') {
                throw new Error('請輸入要翻譯的內容');
            }

            logger.debug(`發起流式LLM翻譯請求 | 請求ID:${request_id} | ${fromLang}→${toLang}`);

            const apiUrl = this.getApiUrl('llm/translate/stream');

            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    text,
                    from: fromLang,
                    to: toLang,
                    request_id,
                    system_prompt: systemPrompt || ""
                }),
                signal
            });

            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let finalResult = null;

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (line.startsWith('data: ')) {
                        try {
                            const data = JSON.parse(line.slice(6));
                            if (data.chunk && onChunk) {
                                onChunk(data.chunk);
                            }
                            if (data.done) {
                                finalResult = data.result;
                            }
                            if (data.error) {
                                throw new Error(data.error);
                            }
                        } catch (parseError) {
                            if (parseError.message !== 'Unexpected end of JSON input') {
                                logger.warn(`解析 SSE 資料失敗: ${parseError.message}`);
                            }
                        }
                    }
                }
            }

            logger.debug(`流式LLM翻譯請求完成 | 請求ID:${request_id}`);
            return finalResult;

        } catch (error) {
            if (error.name === 'AbortError') {
                logger.debug(`流式LLM翻譯請求被使用者中止 | ID: ${request_id}`);
                return { success: false, error: '請求已取消', cancelled: true };
            }
            logger.error(`流式LLM翻譯請求失敗 | 請求ID:${request_id || 'unknown'} | 錯誤:${error.message}`);
            return { success: false, error: error.message };
        } finally {
            if (runningRequests.has(request_id)) {
                runningRequests.delete(request_id);
            }
        }
    }

    /**
     * 將影像轉換為Base64
     */
    static async imageToBase64(img) {
        return new Promise((resolve, reject) => {
            try {
                if (!img) {
                    reject('無效的影像');
                    return;
                }

                // 如果已經是base64字串，直接返回
                if (typeof img === 'string' && img.startsWith('data:image')) {
                    resolve(img);
                    return;
                }

                // 如果是Blob物件
                if (img instanceof Blob) {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = reject;
                    reader.readAsDataURL(img);
                    return;
                }

                // 如果是URL
                if (typeof img === 'string' && (img.startsWith('http') || img.startsWith('/'))) {
                    const image = new Image();
                    image.crossOrigin = 'Anonymous';
                    image.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = image.width;
                        canvas.height = image.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(image, 0, 0);
                        resolve(canvas.toDataURL('image/jpeg'));
                    };
                    image.onerror = () => reject('影像載入失敗');
                    image.src = img;
                    return;
                }

                // 處理ComfyUI影像物件
                if (img && typeof img === 'object' && img.src) {
                    // 如果影像物件有src屬性，使用它
                    const image = new Image();
                    image.crossOrigin = 'Anonymous';
                    image.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = image.width;
                        canvas.height = image.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(image, 0, 0);
                        resolve(canvas.toDataURL('image/jpeg'));
                    };
                    image.onerror = (e) => {
                        console.error('影像載入失敗:', e);
                        reject('影像載入失敗');
                    };
                    image.src = img.src;
                    return;
                }

                // 處理HTMLImageElement或類似的物件
                if (img && (img instanceof HTMLImageElement || (img.width && img.height && img.complete))) {
                    try {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.width;
                        canvas.height = img.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                        resolve(canvas.toDataURL('image/jpeg'));
                        return;
                    } catch (e) {
                        console.warn('使用canvas轉換影像失敗:', e);
                        // 繼續嘗試其他方法
                    }
                }

                // 處理ComfyUI的特殊格式 (dataURL快取在node中)
                if (img && img.dataURL) {
                    resolve(img.dataURL);
                    return;
                }

                // 處理ComfyUI特殊的影像資料格式
                if (img && img.data && img.width && img.height) {
                    try {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.width;
                        canvas.height = img.height;
                        const ctx = canvas.getContext('2d');
                        const imageData = new ImageData(
                            new Uint8ClampedArray(img.data.buffer || img.data),
                            img.width,
                            img.height
                        );
                        ctx.putImageData(imageData, 0, 0);
                        resolve(canvas.toDataURL('image/jpeg'));
                        return;
                    } catch (e) {
                        console.error('處理影像資料失敗:', e);
                    }
                }

                console.error('不支援的影像格式', img);
                reject('不支援的影像格式');
            } catch (error) {
                console.error('轉換影像出錯:', error);
                reject(error);
            }
        });
    }

    static async createCaptionJob({ nodeId, imageKey, image, workflowId = "", kind = "image", video = null, selectionMode = "auto", segments = null, fps = null }) {
        const response = await fetch(this.getApiUrl('/caption/jobs'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                node_id: nodeId,
                image_key: imageKey,
                workflow_id: workflowId,
                kind,
                video,
                selection_mode: selectionMode,
                segments,
                fps,
                image,
            }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.error) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }
        return data.job;
    }

    static async getCaptionJob(jobId) {
        const response = await fetch(this.getApiUrl(`/caption/jobs/${encodeURIComponent(jobId)}`));
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.error) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }
        return data.job;
    }

    static async getLatestCaptionJob(nodeId, imageKey) {
        const params = new URLSearchParams({ node_id: nodeId, image_key: imageKey });
        const response = await fetch(this.getApiUrl(`/caption/jobs/latest?${params}`));
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.error) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }
        return data.job;
    }

    static async getActiveCaptionJob(nodeId, kind = null) {
        const params = new URLSearchParams({ node_id: nodeId });
        if (kind) params.set("kind", kind);
        const response = await fetch(this.getApiUrl(`/caption/jobs/active?${params}`));
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.error) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }
        return data.job;
    }

    static async cancelCaptionJob(jobId) {
        const response = await fetch(this.getApiUrl(`/caption/jobs/${encodeURIComponent(jobId)}/cancel`), {
            method: 'POST',
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.error) {
            throw new Error(data.error || `HTTP ${response.status}`);
        }
        return data.job;
    }
}

export { APIService }; 