/**
 * 一級註釋：本地快取服務模組
 * 統一管理歷史記錄和標籤的本地快取
 */

import { logger } from '../utils/logger.js';
import { PromptFormatter } from "../utils/promptFormatter.js";

// ---快取設定---
const CACHE_CONFIG = {
    // 統一字首
    GLOBAL_PREFIX: "PromptAssistant_",

    // 歷史快取設定
    HISTORY_CACHE_KEY: "PromptAssistant_history_cache_all",
    MAX_HISTORY_PER_NODE: 20,  // 每個節點最多儲存的歷史條數
    MAX_HISTORY_GLOBAL: 100,   // 全域性最多儲存的歷史條數
    MAX_CONTENT_LENGTH: 5000,  // 單條歷史最大長度限制

    // 標籤快取設定
    TAG_CACHE_KEY: "PromptAssistant_tag_cache_all",
    MAX_TAGS_PER_INPUT: 100,    // 每個輸入框最多儲存的標籤數量
    MAX_TAGS_GLOBAL: 500,      // 全域性最多儲存的標籤數量

    // 翻譯快取設定
    TRANSLATE_CACHE_KEY: "PromptAssistant_translate_cache",
    MAX_TRANSLATE_CACHE: 200,  // 最多儲存的翻譯快取條數
};

/**
 * 通用快取服務
 * 提供基礎的快取操作方法
 */
class CacheService {
    /**
     * 從localStorage取得資料
     */
    static get(key) {
        try {
            const data = localStorage.getItem(key);
            return data ? JSON.parse(data) : null;
        } catch (error) {
            logger.error(`快取服務 | 讀取失敗 | 鍵:${key} | 錯誤:${error.message}`);
            return null;
        }
    }

    /**
     * 將資料儲存到localStorage
     */
    static set(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch (error) {
            logger.error(`快取服務 | 寫入失敗 | 鍵:${key} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 從localStorage刪除資料
     */
    static remove(key) {
        try {
            localStorage.removeItem(key);
        } catch (error) {
            logger.error(`快取服務 | 刪除失敗 | 鍵:${key} | 錯誤:${error.message}`);
        }
    }

    /**
     * 清除指定字首的所有快取
     */
    static clearByPrefix(prefix) {
        try {
            const keysToRemove = [];
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key && key.startsWith(prefix)) {
                    keysToRemove.push(key);
                }
            }
            keysToRemove.forEach(key => this.remove(key));
            // logger.debug(`快取服務 | 清除字首快取 | 字首:${prefix} | 數量:${keysToRemove.length}`);
        } catch (error) {
            logger.error(`快取服務 | 清除字首快取失敗 | 字首:${prefix} | 錯誤:${error.message}`);
        }
    }
}

/**
 * 歷史快取服務
 * 管理歷史記錄的快取操作
 */
class HistoryCacheService {
    // 新增撤銷/重做狀態記錄
    static undoStates = new Map(); // 格式: { "nodeId_inputId": { currentIndex: number, records: array } }

    /**
     * 取得所有歷史記錄
     */
    static getAllHistory() {
        const key = CACHE_CONFIG.HISTORY_CACHE_KEY;
        return CacheService.get(key) || [];
    }

    /**
     * 儲存所有歷史記錄
     */
    static saveAllHistory(history) {
        const key = CACHE_CONFIG.HISTORY_CACHE_KEY;
        CacheService.set(key, history);
    }

    /**
     * 取得歷史記錄列表
     */
    static getHistoryList({ nodeId = null, limit = 50, workflowId = null } = {}) {
        try {
            const allHistory = this.getAllHistory();

            let filteredHistory = allHistory;
            if (workflowId) {
                filteredHistory = allHistory.filter(item => item.workflow_id === workflowId);
            }

            // 確保每條歷史記錄都有必要的欄位
            const validHistory = filteredHistory.filter(item => {
                const isValid = item && item.node_id && item.input_id &&
                    item.content && item.timestamp && item.operation_type;
                if (!isValid) {
                    logger.debug(`歷史快取 | 跳過無效記錄 | 節點:${item?.node_id}`);
                }
                return isValid;
            });

            if (!nodeId) {
                return validHistory
                    .sort((a, b) => b.timestamp - a.timestamp)
                    .slice(0, limit);
            }

            const currentNodeHistory = [];
            const otherNodesHistory = [];

            validHistory.forEach(item => {
                if (item.node_id === nodeId) {
                    currentNodeHistory.push(item);
                } else {
                    otherNodesHistory.push(item);
                }
            });

            currentNodeHistory.sort((a, b) => b.timestamp - a.timestamp);
            otherNodesHistory.sort((a, b) => b.timestamp - a.timestamp);

            return [...currentNodeHistory, ...otherNodesHistory].slice(0, limit);
        } catch (error) {
            logger.error(`歷史快取 | 取得歷史失敗 | 錯誤:${error.message}`);
            return [];
        }
    }

    /**
     * 取得指定節點和輸入框的歷史記錄
     */
    static getInputHistory(nodeId, inputId, oldToNew = false) {
        try {
            const allHistory = this.getAllHistory();
            const workflowId = app.graph?._workflow_id;

            const filtered = allHistory.filter(item =>
                item.node_id === nodeId &&
                item.input_id === inputId &&
                (!workflowId || item.workflow_id === workflowId) // 如果有workflowId，則匹配
            );
            // 根據引數決定排序方向
            return filtered.sort((a, b) =>
                oldToNew ? a.timestamp - b.timestamp : b.timestamp - a.timestamp
            );
        } catch (error) {
            logger.error(`歷史快取 | 取得輸入框歷史失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return [];
        }
    }

    /**
     * 檢查是否為重複的翻譯記錄
     */
    static isRepeatedTranslation(nodeId, inputId, content, operationType) {
        try {
            if (operationType !== 'translate') {
                return false;
            }

            // 取得該節點和輸入框的歷史記錄
            const history = this.getInputHistory(nodeId, inputId, false);
            if (!history || history.length === 0) {
                return false;
            }

            // 取得最近的一條記錄
            const lastRecord = history[0];
            if (!lastRecord || lastRecord.operation_type !== 'translate') {
                return false;
            }

            // 檢查內容是否匹配
            const currentContent = content.trim();
            const lastContent = lastRecord.content.trim();

            // 查詢翻譯快取
            const cacheResult = TranslateCacheService.queryTranslateCache(currentContent);
            if (!cacheResult) {
                return false;
            }

            // 檢查是否為原文-譯文或譯文-原文的切換
            if (cacheResult.type === 'source' && cacheResult.translatedText === lastContent) {
                return true;
            }
            if (cacheResult.type === 'translated' && cacheResult.sourceText === lastContent) {
                return true;
            }

            return false;
        } catch (error) {
            logger.error(`歷史快取 | 檢查重複翻譯失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 新增歷史記錄
     */
    static addHistory(historyItem) {
        try {
            // 驗證必要欄位
            if (!historyItem.node_id || !historyItem.input_id || historyItem.content === undefined) {
                logger.error("歷史快取 | 新增歷史失敗 | 缺少必要欄位");
                return false;
            }

            // 如果內容為空或只包含空白字元，跳過記錄
            if (!historyItem.content || historyItem.content.trim() === '') {
                logger.debug(`歷史快取 | 跳過新增 | 節點:${historyItem.node_id} | 原因:空內容`);
                return false;
            }

            // 內容長度限制
            let content = historyItem.content;
            if (content.length > CACHE_CONFIG.MAX_CONTENT_LENGTH) {
                content = content.substring(0, CACHE_CONFIG.MAX_CONTENT_LENGTH) + "...";
            }

            // 檢查是否為重複的翻譯記錄
            if (this.isRepeatedTranslation(historyItem.node_id, historyItem.input_id, content, historyItem.operation_type)) {
                logger.debug(`歷史快取 | 跳過新增 | 節點:${historyItem.node_id} | 原因:重複的翻譯記錄`);
                return false;
            }

            const allHistory = this.getAllHistory();

            // 取得目前節點和輸入框的歷史記錄
            const nodeHistory = allHistory.filter(item =>
                item.node_id === historyItem.node_id &&
                item.input_id === historyItem.input_id
            );

            // 檢查是否與最近的一條歷史記錄內容相同
            if (nodeHistory.length > 0) {
                // 按時間戳降序排序，取得最新的記錄
                const latestHistory = nodeHistory.sort((a, b) => b.timestamp - a.timestamp)[0];
                if (latestHistory.content === content) {
                    logger.debug(`歷史快取 | 跳過新增 | 節點:${historyItem.node_id} | 原因:與上一條記錄相同`);
                    return false;
                }
            }

            // 建立新的歷史記錄
            const newItem = {
                workflow_id: app.graph?._workflow_id || 'unknown',
                node_id: historyItem.node_id,
                input_id: historyItem.input_id,
                content: content,
                operation_type: historyItem.operation_type || null,
                timestamp: Date.now() + 1, // 確保時間戳唯一
                request_id: historyItem.request_id || null
            };

            // 新增到歷史記錄末尾
            allHistory.push(newItem);

            // 限制每個節點的歷史記錄數量
            const currentNodeHistory = allHistory.filter(item => item.node_id === historyItem.node_id);
            if (currentNodeHistory.length > CACHE_CONFIG.MAX_HISTORY_PER_NODE) {
                // 按時間戳排序
                currentNodeHistory.sort((a, b) => b.timestamp - a.timestamp);
                // 取得要保留的記錄的時間戳
                const cutoffTimestamp = currentNodeHistory[CACHE_CONFIG.MAX_HISTORY_PER_NODE - 1].timestamp;
                // 移除舊記錄
                const filteredHistory = allHistory.filter(item =>
                    item.node_id !== historyItem.node_id ||
                    item.timestamp >= cutoffTimestamp
                );
                allHistory.length = 0;
                allHistory.push(...filteredHistory);
            }

            // 限制全域性歷史記錄數量
            if (allHistory.length > CACHE_CONFIG.MAX_HISTORY_GLOBAL) {
                // 按時間戳排序
                allHistory.sort((a, b) => b.timestamp - a.timestamp);
                allHistory.length = CACHE_CONFIG.MAX_HISTORY_GLOBAL;
            }

            this.saveAllHistory(allHistory);
            // logger.debug(`歷史快取 | 新增歷史 | 節點:${historyItem.node_id} | 內容長度:${content.length}`);
            return true;
        } catch (error) {
            logger.error(`歷史快取 | 新增歷史失敗 | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 初始化撤銷狀態
     */
    static initUndoState(nodeId, inputId, currentContent) {
        try {
            const key = `${nodeId}_${inputId}`;

            // 取得該輸入框的歷史記錄（從舊到新）
            const inputHistory = this.getInputHistory(nodeId, inputId, true);

            // 建立撤銷狀態，指向最新的記錄
            const undoState = {
                currentIndex: inputHistory.length - 1, // 指向最後一條記錄
                currentContent: currentContent,    // 儲存目前內容
                lastHistoryTimestamp: inputHistory.length > 0 ? inputHistory[inputHistory.length - 1].timestamp : 0
            };

            // 更新撤銷狀態
            this.undoStates.set(key, undoState);

            // logger.debug(`歷史快取 | 初始化撤銷狀態 | 節點:${nodeId} | 輸入框:${inputId} | 歷史數:${inputHistory.length} | 目前位置:${undoState.currentIndex}`);
        } catch (error) {
            logger.error(`歷史快取 | 初始化撤銷狀態失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
        }
    }

    /**
     * 執行撤銷操作
     */
    static undo(nodeId, inputId) {
        try {
            const key = `${nodeId}_${inputId}`;
            const state = this.undoStates.get(key);

            if (!state) {
                return null;
            }

            // 取得歷史記錄（從舊到新）
            const history = this.getInputHistory(nodeId, inputId, true);

            // 如果沒有歷史記錄，返回null
            if (history.length === 0) {
                return null;
            }

            // 如果已經是第一條記錄，無法繼續撤銷
            if (state.currentIndex <= 0) {
                return null;
            }

            // 更新目前位置
            state.currentIndex--;

            // 從歷史記錄中取得內容
            const content = history[state.currentIndex]?.content || '';

            // 更新狀態
            this.undoStates.set(key, state);

            // logger.debug(`歷史快取 | 撤銷操作 | 節點:${nodeId} | 輸入框:${inputId} | 位置:${state.currentIndex}/${history.length - 1} | 內容:${content}`);
            return content;
        } catch (error) {
            logger.error(`歷史快取 | 撤銷操作失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return null;
        }
    }

    /**
     * 執行重做操作
     */
    static redo(nodeId, inputId) {
        try {
            const key = `${nodeId}_${inputId}`;
            const state = this.undoStates.get(key);

            if (!state) {
                return null;
            }

            // 取得歷史記錄（從舊到新）
            const history = this.getInputHistory(nodeId, inputId, true);

            // 如果沒有歷史記錄，返回null
            if (history.length === 0) {
                return null;
            }

            // 如果已經是最後一條記錄，無法重做
            if (state.currentIndex >= history.length - 1) {
                return null;
            }

            // 更新目前位置
            state.currentIndex++;

            // 從歷史記錄中取得內容
            const content = history[state.currentIndex]?.content || '';

            // 更新狀態
            this.undoStates.set(key, state);

            logger.debug(`歷史快取 | 重做操作 | 節點:${nodeId} | 輸入框:${inputId} | 位置:${state.currentIndex}/${history.length - 1} | 內容:${content}`);
            return content;
        } catch (error) {
            logger.error(`歷史快取 | 重做操作失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return null;
        }
    }

    /**
     * 檢查是否可以撤銷
     */
    static canUndo(nodeId, inputId) {
        try {
            const key = `${nodeId}_${inputId}`;
            const state = this.undoStates.get(key);
            return state && state.currentIndex > 0;
        } catch (error) {
            logger.error(`歷史快取 | 檢查撤銷狀態失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 檢查是否可以重做
     */
    static canRedo(nodeId, inputId) {
        try {
            const key = `${nodeId}_${inputId}`;
            const state = this.undoStates.get(key);
            if (!state) return false;

            const history = this.getInputHistory(nodeId, inputId, true);
            return state.currentIndex < history.length - 1;
        } catch (error) {
            logger.error(`歷史快取 | 檢查重做狀態失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 清除所有歷史記錄
     */
    static clearAllHistory() {
        try {
            // 清除所有歷史記錄
            this.saveAllHistory([]);
            // 清除所有撤銷狀態
            this.undoStates.clear();
            // logger.debug("歷史快取 | 清除所有歷史");
        } catch (error) {
            logger.error(`歷史快取 | 清除所有歷史失敗 | 錯誤:${error.message}`);
        }
    }

    /**
     * 清除指定節點的歷史記錄
     */
    static clearNodeHistory(nodeId) {
        try {
            // 取得所有歷史記錄
            const allHistory = this.getAllHistory();

            // 過濾出不屬於該節點的記錄
            const filteredHistory = allHistory.filter(item => item.node_id !== nodeId);

            // 儲存過濾後的歷史記錄
            this.saveAllHistory(filteredHistory);

            // 清除該節點的撤銷狀態
            for (const [key] of this.undoStates) {
                if (key.startsWith(nodeId + "_")) {
                    this.undoStates.delete(key);
                }
            }

            // logger.debug(`歷史快取 | 清除節點歷史 | 節點:${nodeId}`);
        } catch (error) {
            logger.error(`歷史快取 | 清除節點歷史失敗 | 節點:${nodeId} | 錯誤:${error.message}`);
        }
    }

    /**
     * 清除指定工作流的所有歷史記錄
     */
    static clearWorkflowHistory(workflowId) {
        if (!workflowId) return;
        try {
            const allHistory = this.getAllHistory();
            const filteredHistory = allHistory.filter(item => item.workflow_id !== workflowId);
            this.saveAllHistory(filteredHistory);
            // logger.debug(`歷史快取 | 清除工作流歷史 | 工作流ID:${workflowId}`);
        } catch (error) {
            logger.error(`歷史快取 | 清除工作流歷史失敗 | 工作流ID:${workflowId} | 錯誤:${error.message}`);
        }
    }

    /**
     * 新增歷史記錄並更新撤銷狀態
     */
    static addHistoryAndUpdateUndoState(nodeId, inputId, content, operationType = 'input') {
        // 首先嚐試新增歷史記錄
        const success = this.addHistory({
            node_id: nodeId,
            input_id: inputId,
            content: content,
            operation_type: operationType,
            timestamp: Date.now()
        });

        if (success) {
            // 更新撤銷狀態
            const key = `${nodeId}_${inputId}`;
            const state = this.undoStates.get(key) || {
                currentIndex: 0,
                currentContent: content,
                lastHistoryTimestamp: 0
            };

            // 取得最新的歷史記錄
            const history = this.getInputHistory(nodeId, inputId, true);

            // 更新狀態
            state.currentIndex = history.length - 1;
            state.currentContent = content;
            state.lastHistoryTimestamp = Date.now();

            // 儲存狀態
            this.undoStates.set(key, state);

            // logger.debug(`歷史快取 | 更新撤銷狀態 | 節點:${nodeId} | 輸入框:${inputId} | 位置:${state.currentIndex}`);
        }

        return success;
    }

    /**
     * 取得歷史記錄統計資訊
     */
    static getHistoryStats() {
        try {
            const allHistory = this.getAllHistory();
            const stats = {
                total: allHistory.length,
                byNode: {}
            };

            // 按節點統計
            allHistory.forEach(item => {
                if (!stats.byNode[item.node_id]) {
                    stats.byNode[item.node_id] = 0;
                }
                stats.byNode[item.node_id]++;
            });

            // logger.debug(`歷史快取 | 取得統計 | 總數:${stats.total} | 節點數:${Object.keys(stats.byNode).length}`);
            return stats;
        } catch (error) {
            logger.error(`歷史快取 | 取得統計失敗 | 錯誤:${error.message}`);
            return { total: 0, byNode: {} };
        }
    }

    /**
     * 修改歷史記錄項的操作型別
     */
    static updateHistoryItemType(nodeId, inputId, timestamp, newType) {
        try {
            // 取得所有歷史記錄
            const allHistory = this.getAllHistory();

            // 查詢匹配的歷史記錄
            const itemIndex = allHistory.findIndex(item =>
                item.node_id === nodeId &&
                item.input_id === inputId &&
                item.timestamp === timestamp
            );

            // 如果找到匹配的記錄，修改其操作型別
            if (itemIndex !== -1) {
                allHistory[itemIndex].operation_type = newType;

                // 儲存修改後的歷史記錄
                this.saveAllHistory(allHistory);

                // logger.debug(`歷史快取 | 修改操作型別 | 節點:${nodeId} | 輸入框:${inputId} | 型別:${newType}`);
                return true;
            } else {
                // logger.debug(`歷史快取 | 修改操作型別失敗 | 未找到匹配記錄 | 節點:${nodeId} | 輸入框:${inputId}`);
                return false;
            }
        } catch (error) {
            logger.error(`歷史快取 | 修改操作型別失敗 | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 更新歷史記錄項
     */
    static updateHistoryItem(nodeId, inputId, timestamp, updates) {
        try {
            // 取得所有歷史記錄
            const allHistory = this.getAllHistory();

            // 查詢匹配的歷史記錄
            const itemIndex = allHistory.findIndex(item =>
                item.node_id === nodeId &&
                item.input_id === inputId &&
                item.timestamp === timestamp
            );

            // 如果找到匹配的記錄，更新指定欄位
            if (itemIndex !== -1) {
                // 更新所有提供的欄位
                Object.assign(allHistory[itemIndex], updates);

                // 儲存修改後的歷史記錄
                this.saveAllHistory(allHistory);

                logger.debug(`歷史快取 | 更新記錄 | 節點:${nodeId} | 輸入框:${inputId} | 欄位:${Object.keys(updates).join(',')}`);
                return true;
            } else {
                logger.debug(`歷史快取 | 更新失敗 | 未找到匹配記錄 | 節點:${nodeId} | 輸入框:${inputId}`);
                return false;
            }
        } catch (error) {
            logger.error(`歷史快取 | 更新記錄失敗 | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 根據請求ID取得相關聯的歷史記錄
     */
    static getHistoryByRequestId(requestId) {
        try {
            if (!requestId) return [];

            const allHistory = this.getAllHistory();
            return allHistory.filter(item =>
                item.request_id === requestId
            ).sort((a, b) => b.timestamp - a.timestamp);
        } catch (error) {
            logger.error(`歷史快取 | 取得請求關聯歷史失敗 | 請求ID:${requestId} | 錯誤:${error.message}`);
            return [];
        }
    }
}

/**
 * 標籤快取服務
 * 管理標籤的快取操作
 */
class TagCacheService {
    /**
     * 取得或建立標籤格式
     */
    static getOrCreateFormats(rawTag) {
        return PromptFormatter.formatTag(rawTag);
    }

    /**
     * 取得所有標籤快取
     */
    static getAllTagCache() {
        try {
            const data = CacheService.get(CACHE_CONFIG.TAG_CACHE_KEY);
            return data || {};
        } catch (error) {
            logger.error(`標籤快取 | 取得所有快取失敗 | 錯誤:${error.message}`);
            return {};
        }
    }

    /**
     * 儲存所有標籤快取
     */
    static saveAllTagCache(cache) {
        try {
            CacheService.set(CACHE_CONFIG.TAG_CACHE_KEY, cache);
        } catch (error) {
            logger.error(`標籤快取 | 儲存所有快取失敗 | 錯誤:${error.message}`);
        }
    }

    /**
     * 取得標籤快取
     */
    static getTagCache(nodeId, inputId) {
        try {
            const allCache = this.getAllTagCache();
            const workflowId = app.graph?._workflow_id || 'unknown';
            const key = `${workflowId}_${nodeId}_${inputId}`;
            const data = allCache[key] || {};
            return new Map(Object.entries(data));
        } catch (error) {
            logger.error(`標籤快取 | 取得快取失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return new Map();
        }
    }

    /**
     * 新增標籤到快取
     */
    static addTag(nodeId, inputId, rawTag, formats) {
        try {
            const allCache = this.getAllTagCache();
            const workflowId = app.graph?._workflow_id || 'unknown';
            const key = `${workflowId}_${nodeId}_${inputId}`;
            const cache = this.getTagCache(nodeId, inputId);

            // 確保formats包含所有必要的格式
            const format1 = formats.format1 || ` ${rawTag}`;
            const format2 = formats.format2 || ` ${rawTag},`;
            const format3 = formats.format3 || `, ${rawTag}`;
            const format4 = formats.format4 || `, ${rawTag},`;
            const insertedFormat = formats.insertedFormat || null;

            // 如果標籤已存在，直接更新
            if (cache.has(rawTag)) {
                cache.set(rawTag, {
                    format1,
                    format2,
                    format3,
                    format4,
                    insertedFormat
                });
                allCache[key] = Object.fromEntries(cache);
                this.saveAllTagCache(allCache);
                logger.debug(`標籤快取 | 更新標籤 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag}`);
                return true;
            }

            // 檢查目前輸入框的標籤數量限制
            if (cache.size >= CACHE_CONFIG.MAX_TAGS_PER_INPUT) {
                // 取得所有標籤及其最後使用時間
                const tagEntries = Array.from(cache.entries()).map(([tag, formats]) => ({
                    tag,
                    formats,
                    lastUsed: formats.lastUsed || 0
                }));

                // 按最後使用時間排序
                tagEntries.sort((a, b) => a.lastUsed - b.lastUsed);

                // 刪除最舊的標籤
                const oldestTag = tagEntries[0].tag;
                cache.delete(oldestTag);
                logger.debug(`標籤快取 | 自動淘汰 | 節點:${nodeId} | 輸入框:${inputId} | 淘汰標籤:${oldestTag}`);
            }

            // 檢查全域性標籤數量限制
            let totalTags = 0;
            const allTags = [];
            for (const [cacheKey, inputTags] of Object.entries(allCache)) {
                const [wfId, nId, iId] = cacheKey.split('_');
                for (const [tag, tagFormats] of Object.entries(inputTags)) {
                    allTags.push({
                        workflowId: wfId,
                        nodeId: nId,
                        inputId: iId,
                        tag,
                        lastUsed: tagFormats.lastUsed || 0
                    });
                }
                totalTags += Object.keys(inputTags).length;
            }

            if (totalTags >= CACHE_CONFIG.MAX_TAGS_GLOBAL) {
                // 按最後使用時間排序
                allTags.sort((a, b) => a.lastUsed - b.lastUsed);

                // 刪除最舊的標籤
                const oldest = allTags[0];
                const oldKey = `${oldest.workflowId}_${oldest.nodeId}_${oldest.inputId}`;
                const oldCache = new Map(Object.entries(allCache[oldKey] || {}));
                oldCache.delete(oldest.tag);

                if (oldCache.size > 0) {
                    allCache[oldKey] = Object.fromEntries(oldCache);
                } else {
                    delete allCache[oldKey];
                }

                logger.debug(`標籤快取 | 自動淘汰 | 全侷限制 | 淘汰標籤:${oldest.tag} | 位置:${oldKey}`);
            }

            // 新增新標籤
            cache.set(rawTag, {
                format1,
                format2,
                format3,
                format4,
                insertedFormat,
                lastUsed: Date.now() // 新增最後使用時間
            });

            // 更新全域性快取
            allCache[key] = Object.fromEntries(cache);
            this.saveAllTagCache(allCache);

            logger.debug(`標籤快取 | 新增標籤 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag}`);
            return true;
        } catch (error) {
            logger.error(`標籤快取 | 新增標籤失敗 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 從快取中移除標籤
     */
    static removeTag(nodeId, inputId, rawTag) {
        try {
            const allCache = this.getAllTagCache();
            const workflowId = app.graph?._workflow_id || 'unknown';
            const key = `${workflowId}_${nodeId}_${inputId}`;
            const cache = this.getTagCache(nodeId, inputId);

            const result = cache.delete(rawTag);
            if (result) {
                // 更新全域性快取
                if (cache.size > 0) {
                    allCache[key] = Object.fromEntries(cache);
                } else {
                    delete allCache[key];
                }
                this.saveAllTagCache(allCache);
                logger.debug(`標籤快取 | 移除標籤 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag}`);
            }
            return result;
        } catch (error) {
            logger.error(`標籤快取 | 移除標籤失敗 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 檢查標籤是否在輸入框中
     */
    static isTagInInput(nodeId, inputId, rawTag, inputValue) {
        try {
            const formats = this.getTagFormats(nodeId, inputId, rawTag);
            if (!formats) {
                return false;
            }

            // 按優先順序順序檢查各種格式
            const checkOrder = ['insertedFormat', 'format4', 'format3', 'format2', 'format1'];

            for (const formatKey of checkOrder) {
                const format = formats[formatKey];
                if (format && inputValue.includes(format)) {
                    // logger.debug(`標籤檢查 | 結果:已存在 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 匹配格式:${formatKey}`);
                    return true;
                }
            }

            return false;
        } catch (error) {
            logger.error(`標籤檢查 | 結果:異常 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 取得標籤的所有格式
     */
    static getTagFormats(nodeId, inputId, rawTag) {
        try {
            const cache = this.getTagCache(nodeId, inputId);
            return cache.get(rawTag) || null;
        } catch (error) {
            logger.error(`標籤快取 | 取得標籤格式失敗 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 錯誤:${error.message}`);
            return null;
        }
    }

    /**
     * 取得標籤的插入格式
     */
    static getInsertedFormat(nodeId, inputId, rawTag) {
        try {
            const formats = this.getTagFormats(nodeId, inputId, rawTag);
            return formats ? formats.insertedFormat : null;
        } catch (error) {
            logger.error(`標籤快取 | 取得插入格式失敗 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 錯誤:${error.message}`);
            return null;
        }
    }

    /**
     * 取得所有原始標籤
     */
    static getAllRawTags(nodeId, inputId) {
        try {
            const cache = this.getTagCache(nodeId, inputId);
            return Array.from(cache.keys());
        } catch (error) {
            logger.error(`標籤快取 | 取得所有標籤失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
            return [];
        }
    }

    /**
     * 清除標籤快取
     */
    static clearCache(nodeId, inputId) {
        try {
            const allCache = this.getAllTagCache();
            const workflowId = app.graph?._workflow_id || 'unknown';
            const key = `${workflowId}_${nodeId}_${inputId}`;

            // 刪除指定節點的快取
            if (allCache[key]) {
                delete allCache[key];
                this.saveAllTagCache(allCache);
            }

            // logger.debug(`標籤快取 | 清除快取 | 節點:${nodeId} | 輸入框:${inputId}`);
        } catch (error) {
            logger.error(`標籤快取 | 清除快取失敗 | 節點:${nodeId} | 輸入框:${inputId} | 錯誤:${error.message}`);
        }
    }

    /**
     * 取得標籤統計資訊
     */
    static getTagStats() {
        try {
            const allCache = this.getAllTagCache();
            let total = 0;
            const byNode = {};

            // 遍歷所有快取計算統計資訊
            for (const [key, tags] of Object.entries(allCache)) {
                const [workflowId, nodeId, inputId] = key.split('_');
                const count = Object.keys(tags).length;

                total += count;
                if (!byNode[nodeId]) {
                    byNode[nodeId] = {};
                }
                byNode[nodeId][inputId] = count;
            }

            const stats = { total, byNode };
            // logger.debug(`標籤快取 | 取得統計 | 總數:${total} | 節點數:${Object.keys(byNode).length}`);
            return stats;
        } catch (error) {
            logger.error(`標籤快取 | 取得統計失敗 | 錯誤:${error.message}`);
            return { total: 0, byNode: {} };
        }
    }

    /**
     * 更新標籤的插入格式
     */
    static updateInsertedFormat(nodeId, inputId, rawTag, insertedFormat) {
        try {
            const allCache = this.getAllTagCache();
            const workflowId = app.graph?._workflow_id || 'unknown';
            const key = `${workflowId}_${nodeId}_${inputId}`;
            const cache = this.getTagCache(nodeId, inputId);
            const formats = cache.get(rawTag);

            if (!formats) {
                logger.debug(`標籤快取 | 更新插入格式失敗 | 原因:標籤不存在 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag}`);
                return false;
            }

            // 更新插入格式
            formats.insertedFormat = insertedFormat;
            cache.set(rawTag, formats);

            // 更新全域性快取
            allCache[key] = Object.fromEntries(cache);
            this.saveAllTagCache(allCache);

            logger.debug(`標籤快取 | 更新插入格式 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 新格式:${insertedFormat}`);
            return true;
        } catch (error) {
            logger.error(`標籤快取 | 更新插入格式失敗 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 更新標籤的最後使用時間
     */
    static updateTagLastUsed(nodeId, inputId, rawTag) {
        try {
            const allCache = this.getAllTagCache();
            const workflowId = app.graph?._workflow_id || 'unknown';
            const key = `${workflowId}_${nodeId}_${inputId}`;
            const cache = this.getTagCache(nodeId, inputId);

            if (cache.has(rawTag)) {
                const tagData = cache.get(rawTag);
                tagData.lastUsed = Date.now();
                cache.set(rawTag, tagData);
                allCache[key] = Object.fromEntries(cache);
                this.saveAllTagCache(allCache);
                logger.debug(`標籤快取 | 更新使用時間 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag}`);
            }
        } catch (error) {
            logger.error(`標籤快取 | 更新使用時間失敗 | 節點:${nodeId} | 輸入框:${inputId} | 標籤:${rawTag} | 錯誤:${error.message}`);
        }
    }

    /**
     * 清除指定工作流的所有標籤
     */
    static clearWorkflowTags(workflowId) {
        if (!workflowId) return;
        try {
            const allCache = this.getAllTagCache();
            const newCache = {};
            for (const key in allCache) {
                // key format is `${workflowId}_${nodeId}_${inputId}`
                if (!key.startsWith(workflowId + '_')) {
                    newCache[key] = allCache[key];
                }
            }
            this.saveAllTagCache(newCache);
            logger.debug(`標籤快取 | 清除工作流標籤 | 工作流ID:${workflowId}`);
        } catch (error) {
            logger.error(`標籤快取 | 清除工作流標籤失敗 | 工作流ID:${workflowId} | 錯誤:${error.message}`);
        }
    }

    /**
     * 清除所有標籤快取
     */
    static clearAllTagCache() {
        try {
            CacheService.remove(CACHE_CONFIG.TAG_CACHE_KEY);
            logger.debug("標籤快取 | 清除所有快取");
        } catch (error) {
            logger.error(`標籤快取 | 清除快取失敗 | 錯誤:${error.message}`);
        }
    }
}

/**
 * 翻譯快取服務
 * 管理翻譯結果的快取操作
 */
class TranslateCacheService {
    /**
     * 取得所有翻譯快取
     */
    static getAllTranslateCache() {
        try {
            const data = CacheService.get(CACHE_CONFIG.TRANSLATE_CACHE_KEY);
            if (data) {
                return new Map(Object.entries(data));
            }
            return new Map();
        } catch (error) {
            logger.error(`翻譯快取 | 取得快取失敗 | 錯誤:${error.message}`);
            return new Map();
        }
    }

    /**
     * 儲存所有翻譯快取
     */
    static saveAllTranslateCache(cache) {
        try {
            // 將Map轉換為普通物件
            const data = Object.fromEntries(cache);
            CacheService.set(CACHE_CONFIG.TRANSLATE_CACHE_KEY, data);
        } catch (error) {
            logger.error(`翻譯快取 | 儲存快取失敗 | 錯誤:${error.message}`);
        }
    }

    /**
     * 新增翻譯快取
     */
    static addTranslateCache(sourceText, translatedText) {
        try {
            // 驗證引數
            if (!sourceText || !translatedText) {
                logger.error("翻譯快取 | 新增快取失敗 | 缺少必要引數");
                return false;
            }

            // 取得現有快取
            const cache = this.getAllTranslateCache();

            // 新增或更新快取
            cache.set(sourceText, translatedText);

            // 如果快取過大，刪除最舊的條目
            if (cache.size > CACHE_CONFIG.MAX_TRANSLATE_CACHE) {
                // 將Map轉換為陣列以便操作
                const entries = Array.from(cache.entries());
                // 刪除最早的條目，保留最新的MAX_TRANSLATE_CACHE條
                const newEntries = entries.slice(-CACHE_CONFIG.MAX_TRANSLATE_CACHE);
                // 重建快取
                cache.clear();
                newEntries.forEach(([key, value]) => cache.set(key, value));
            }

            // 儲存快取
            this.saveAllTranslateCache(cache);
            logger.debug(`翻譯快取 | 新增快取 | 原文長度:${sourceText.length} | 譯文長度:${translatedText.length}`);
            return true;
        } catch (error) {
            logger.error(`翻譯快取 | 新增快取失敗 | 錯誤:${error.message}`);
            return false;
        }
    }

    /**
     * 查詢翻譯快取
     */
    static queryTranslateCache(text) {
        try {
            if (!text) return null;

            const cache = this.getAllTranslateCache();

            // 檢查是否為原文(key)
            if (cache.has(text)) {
                const translatedText = cache.get(text);
                // logger.debug(`翻譯快取 | 查詢結果:命中原文 | 原文長度:${text.length} | 譯文長度:${translatedText.length}`);
                return {
                    type: 'source',
                    text: text,
                    translatedText: translatedText
                };
            }

            // 檢查是否為譯文(value)
            for (const [source, translated] of cache.entries()) {
                if (translated === text) {
                    logger.debug(`翻譯快取 | 查詢結果:命中譯文 | 原文長度:${source.length} | 譯文長度:${text.length}`);
                    return {
                        type: 'translated',
                        text: text,
                        sourceText: source
                    };
                }
            }

            // 未命中快取
            logger.debug(`翻譯快取 | 查詢結果:未命中 | 文字長度:${text.length}`);
            return null;
        } catch (error) {
            logger.error(`翻譯快取 | 查詢快取失敗 | 錯誤:${error.message}`);
            return null;
        }
    }

    /**
     * 清除所有翻譯快取
     */
    static clearAllTranslateCache() {
        try {
            CacheService.remove(CACHE_CONFIG.TRANSLATE_CACHE_KEY);
            logger.debug("翻譯快取 | 清除所有快取");
        } catch (error) {
            logger.error(`翻譯快取 | 清除快取失敗 | 錯誤:${error.message}`);
        }
    }

    /**
     * 取得翻譯快取統計資訊
     */
    static getTranslateCacheStats() {
        try {
            const cache = this.getAllTranslateCache();
            const stats = {
                total: cache.size,
                sourceTextLengths: 0,
                translatedTextLengths: 0
            };

            // 計算原文和譯文的總長度
            for (const [source, translated] of cache.entries()) {
                stats.sourceTextLengths += source.length;
                stats.translatedTextLengths += translated.length;
            }

            logger.debug(`翻譯快取 | 取得統計 | 總數:${stats.total} | 原文總長度:${stats.sourceTextLengths} | 譯文總長度:${stats.translatedTextLengths}`);
            return stats;
        } catch (error) {
            logger.error(`翻譯快取 | 取得統計失敗 | 錯誤:${error.message}`);
            return { total: 0, sourceTextLengths: 0, translatedTextLengths: 0 };
        }
    }
}

export { CacheService, HistoryCacheService, TagCacheService, TranslateCacheService, CACHE_CONFIG };