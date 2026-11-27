/**
 * 提示詞小助手核心類
 * 統一管理小助手的生命週期、例項建立、UI互動等功能
 */

import { app } from "../../../../scripts/app.js";
import { logger } from '../utils/logger.js';
import { FEATURES } from "../services/features.js";
import { HistoryManager } from "./history.js";
import { TagManager } from "./tag.js";
import { HistoryCacheService, TagCacheService, TranslateCacheService, CACHE_CONFIG, CacheService } from "../services/cache.js";
import { EventManager } from "../utils/eventManager.js";
import { ResourceManager } from "../utils/resourceManager.js";
import { UIToolkit } from "../utils/UIToolkit.js";
import { PromptFormatter } from "../utils/promptFormatter.js";
import { APIService } from "../services/api.js";

import { buttonMenu } from "../services/btnMenu.js";
import { rulesConfigManager } from "./rulesConfigManager.js";
import { nodeMountService, RENDER_MODE } from "../services/NodeMountService.js";
import { AssistantContainer, ANCHOR_POSITION } from "./AssistantContainer.js";
import { PopupManager } from "../utils/popupManager.js";
import { MarkdownNoteTranslate } from "../utils/markdownNoteTranslate.js";
import { showPromptTranslationDialog, beginGlobalQuery, endGlobalQuery } from "./translationDialog.js";
import { detectMode, extractionPrompt, translationSystemPrompt } from "./promptChatPrompt.js";
import { createSettingsDialog, closeModalWithAnimation } from "./uiComponents.js";



// Prompt node 判定（沿用 PromptChat 的目標欄位概念）
const PROMPT_FIELDS = new Set(["prompt", "detail", "positive_prompt", "text"]);
const PROMPT_SKIP_TYPES = new Set([
    "TextGenerate", "TextGenerateV2", "MarkdownNote", "Note", "PreviewAny", "ShowText"
]);

function isPromptNodeWidget(widget) {
    const nodeType = widget?.nodeInfo?.nodeType || widget?.nodeInfo?.type || "";
    if (widget?.nodeInfo?.isNoteNode || PROMPT_SKIP_TYPES.has(nodeType)) return false;
    const field = String(widget?.inputId || widget?.name || "").toLowerCase();
    if (PROMPT_FIELDS.has(field)) return true;
    return nodeType === "PrimitiveStringMultiline" && field === "value";
}

const translationSessions = new Map();

function showLibrarySavingDialog() {
    const modal = createSettingsDialog({
        title: "加入 Prompt Library",
        dialogClassName: "pa-library-save-dialog",
        isConfirmDialog: true,
        hideFooter: true,
        disableBackdropAndCloseOnClickOutside: true,
        renderContent: (content) => {
            const row = document.createElement("div");
            row.className = "pa-library-save-content";
            const spinner = document.createElement("div");
            spinner.className = "pa-library-save-spinner";
            const text = document.createElement("div");
            text.textContent = "正在加入 Prompt Library…";
            row.append(spinner, text);
            content.appendChild(row);
        },
    });
    if (!modal) return { close: () => {} };
    return {
        close: () => {
            const overlay = modal.previousElementSibling?.classList.contains("settings-modal-overlay")
                ? modal.previousElementSibling
                : null;
            closeModalWithAnimation(modal, overlay);
        },
    };
}

// ====================== 工具函式 ======================

/**
 * 計算小助手UI的預設寬度
 * 根據目前啟用的功能數量返回對應的固定寬度值
 * @returns {number} 寬度值（畫素）
 */
function calculateAssistantWidth() {
    // 統計啟用的功能
    const hasHistory = window.FEATURES.history;
    const hasTag = window.FEATURES.tag;
    const hasExpand = window.FEATURES.expand;
    const hasTranslate = window.FEATURES.translate;

    // 統計非歷史功能的數量
    const otherFeaturesCount = [hasTag, hasExpand, hasTranslate].filter(Boolean).length;

    // 根據功能組合返回預設常量寬度
    if (hasHistory && otherFeaturesCount === 3) {
        return 143; // 所有功能全開 (歷史3 + 分隔線1 + 其它3)
    } else if (hasHistory && otherFeaturesCount === 2) {
        return 121; // 歷史 + 兩個其它
    } else if (hasHistory && otherFeaturesCount === 1) {
        return 99;  // 歷史 + 一個其它
    } else if (hasHistory && otherFeaturesCount === 0) {
        return 77;  // 只有歷史功能
    } else if (!hasHistory && otherFeaturesCount === 3) {
        return 72;  // 關閉歷史的三個功能
    } else if (!hasHistory && otherFeaturesCount === 2) {
        return 50;  // 只有兩個按鈕
    } else if (!hasHistory && otherFeaturesCount === 1) {
        return 28;  // 只有一個按鈕
    }

    return 28; // 預設
}



/**
 * 防抖函式
 * 限制函式呼叫頻率，避免頻繁觸發導致效能問題
 */
function debounce(func, wait = 100) {
    return EventManager.debounce(func, wait);
}

/**
 * 取得輸入元素的內容
 * 支援普通textarea、Tiptap編輯器、ProseMirror編輯器等
 * @param {object} widget - 小助手widget物件
 * @returns {string} 輸入內容
 */
function getInputValue(widget, options = {}) {
    if (!widget || !widget.inputEl) {
        return '';
    }

    const inputEl = widget.inputEl;
    const returnHtml = options.html === true;

    // 標準textarea
    if (inputEl.tagName === 'TEXTAREA' && inputEl.value !== undefined) {
        return inputEl.value;
    }

    // Tiptap/ProseMirror/comfy-markdown編輯器
    if (inputEl.classList.contains('tiptap') ||
        inputEl.classList.contains('ProseMirror') ||
        inputEl.classList.contains('comfy-markdown')) {

        let targetEl = inputEl;
        // 對於comfy-markdown，查詢內部編輯器元素
        if (inputEl.classList.contains('comfy-markdown')) {
            const editorEl = inputEl.querySelector('.tiptap, .ProseMirror');
            if (editorEl) {
                targetEl = editorEl;
            }
        }

        if (returnHtml) {
            return targetEl.innerHTML || '';
        }

        const textContent = targetEl.textContent || targetEl.innerText || '';
        if (textContent.trim()) {
            return textContent;
        }

        // 從widget.value取得
        if (widget.value !== undefined) {
            return widget.value;
        }

        // 從node.widgets找到對應的widget.value
        if (widget.node && widget.node.widgets) {
            const matchingWidget = widget.node.widgets.find(w =>
                w.name === widget.inputId || w.name === 'text'
            );
            if (matchingWidget && matchingWidget.value !== undefined) {
                return matchingWidget.value;
            }
        }
    }

    // contenteditable元素
    if (inputEl.isContentEditable || inputEl.getAttribute('contenteditable') === 'true') {
        if (returnHtml) {
            return inputEl.innerHTML || '';
        }
        return inputEl.textContent || inputEl.innerText || '';
    }

    // widget.value
    if (widget.value !== undefined && typeof widget.value === 'string') {
        return widget.value;
    }

    // inputWidget.value
    if (widget.inputWidget && widget.inputWidget.value !== undefined) {
        return widget.inputWidget.value;
    }

    return '';
}

/**
 * 設定輸入元素的內容
 * 支援普通textarea、Tiptap編輯器、ProseMirror編輯器等
 * @param {object} widget - 小助手widget物件
 * @param {string} content - 要設定的內容
 * @param {object} options - 設定選項
 * @param {boolean} options.html - 是否作為 HTML 內容設定
 * @param {boolean} options.silent - 是否靜默更新（不觸發事件，用於流式輸出）
 * @returns {boolean} 是否設定成功
 */
function setInputValue(widget, content, options = {}) {
    if (!widget || !widget.inputEl) {
        return false;
    }

    const inputEl = widget.inputEl;
    const useHtml = options.html === true;
    const silent = options.silent === true;  // 流式更新時不觸發事件

    try {
        // 標準textarea
        if (inputEl.tagName === 'TEXTAREA' && inputEl.value !== undefined) {
            inputEl.value = content;

            // 關鍵修復：即使是 silent 模式，也需要同步 widget.value 和 node.widgets[].value
            // 否則後續 getInputValue 會讀取到舊值
            if (widget.value !== undefined) {
                widget.value = content;
            }
            if (widget.node && widget.node.widgets) {
                const matchingWidget = widget.node.widgets.find(w =>
                    w.name === widget.inputId || w.name === 'text'
                );
                if (matchingWidget) {
                    matchingWidget.value = content;
                }
            }

            if (!silent) {
                inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                inputEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return true;
        }

        // comfy-markdown或Tiptap/ProseMirror編輯器
        if (inputEl.classList.contains('comfy-markdown') ||
            inputEl.classList.contains('tiptap') ||
            inputEl.classList.contains('ProseMirror')) {

            // 對於comfy-markdown，找到內部編輯器
            let targetEl = inputEl;
            if (inputEl.classList.contains('comfy-markdown')) {
                const editorEl = inputEl.querySelector('.tiptap, .ProseMirror');
                if (editorEl) {
                    targetEl = editorEl;
                }
            }

            // 設定textContent/innerHTML
            if (targetEl.isContentEditable || targetEl.getAttribute('contenteditable') === 'true') {
                if (useHtml) {
                    targetEl.innerHTML = content;
                } else {
                    targetEl.textContent = content;
                }
            } else {
                targetEl.innerHTML = content;
            }

            // 觸發輸入事件（靜默模式下跳過）
            if (!silent) {
                targetEl.dispatchEvent(new Event('input', { bubbles: true }));
                targetEl.dispatchEvent(new Event('change', { bubbles: true }));
            }

            // 同時更新widget.value（無論是否 silent 都需要同步）
            if (widget.value !== undefined) {
                widget.value = content;
            }

            // 同時更新node.widgets[].value（無論是否 silent 都需要同步）
            if (widget.node && widget.node.widgets) {
                const matchingWidget = widget.node.widgets.find(w =>
                    w.name === widget.inputId || w.name === 'text'
                );
                if (matchingWidget) {
                    matchingWidget.value = content;
                }
            }

            return true;
        }

        // contenteditable元素
        if (inputEl.isContentEditable || inputEl.getAttribute('contenteditable') === 'true') {
            if (useHtml) {
                inputEl.innerHTML = content;
            } else {
                inputEl.textContent = content;
            }

            // 關鍵修復：同步 widget.value 和 node.widgets[].value
            if (widget.value !== undefined) {
                widget.value = content;
            }
            if (widget.node && widget.node.widgets) {
                const matchingWidget = widget.node.widgets.find(w =>
                    w.name === widget.inputId || w.name === 'text'
                );
                if (matchingWidget) {
                    matchingWidget.value = content;
                }
            }

            if (!silent) {
                inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                inputEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return true;
        }

        // widget.value
        if (widget.value !== undefined) {
            widget.value = content;
            return true;
        }

        return false;
    } catch (error) {
        logger.error(`[setInputValue] 設定失敗 | 錯誤: ${error.message}`);
        return false;
    }
}

// ====================== 主類實現 ======================

/**
 * 提示詞小助手主類
 * 統一管理小助手的生命週期、例項和資源
 */
class PromptAssistant {
    /** 儲存所有小助手例項的Map集合 */
    static instances = new Map();

    constructor() {
        this.initialized = false;
    }

    /**
     * 【核心優化】統一取得助手例項的唯一鍵名
     * 解決子圖節點 ID 衝突及不同掃描模式下的鍵名不一致問題
     */
    _getAssistantKey(node, inputId) {
        if (!node) return null;
        const graph = node.graph || app.graph;
        // 優先順序：graph.id (Locator ID) -> graph._workflow_id -> 'main'
        const graphId = graph?.id || graph?._workflow_id || 'main';
        return `${graphId}_${node.id}_${inputId}`;
    }

    // ---生命週期管理功能---
    /**
     * 判斷功能是否被停用
     */
    areAllFeaturesDisabled() {
        return !window.FEATURES.enabled;
    }

    /**
     * 初始化提示詞小助手
     */
    initialize() {
        if (this.initialized) return;

        try {
            // 檢查版本號
            if (!window.PromptAssistant_Version) {
                logger.error("初始化時未找到版本號！這可能導致UI顯示異常");
            } else {
                logger.debug(`初始化時檢測到版本號: ${window.PromptAssistant_Version}`);
            }

            // 初始化事件管理器
            EventManager.init();

            // 從設定載入所有功能開關狀態
            FEATURES.loadSettings();
            // 同步到 window.FEATURES 以相容舊程式碼
            window.FEATURES.enabled = FEATURES.enabled;

            // 記錄總開關狀態（改為除錯等級）
            logger.debug(`初始化時檢測總開關狀態 | 狀態:${FEATURES.enabled ? "啟用" : "停用"}`);

            // 初始化資源管理器
            ResourceManager.init();

            // 只有在總開關開啟時才做完整初始化
            if (window.FEATURES.enabled) {

            }

            this.initialized = true;
            logger.log("初始化完成 | 小助手已完全啟動");
        } catch (error) {
            logger.error(`初始化失敗 | 錯誤: ${error.message}`);
            // 重置狀態
            this.initialized = false;
            window.FEATURES.enabled = false;
            // 確保清理
            this.cleanup();
        }
    }

    /**
     * 統一控制總開關功能
     * 集中管理所有受總開關控制的服務功能
     */
    async toggleGlobalFeature(enable, force = false) {
        // 更新狀態
        const oldValue = window.FEATURES.enabled;
        window.FEATURES.enabled = enable;

        // 狀態未變化時不執行操作，除非force為true
        if (!force && oldValue === enable) {
            return;
        }

        // 僅當狀態真正變化或強制執行時才記錄日誌
        if (oldValue !== enable || force === true) {
            logger.log(`總開關 | 動作:${enable ? "啟用" : "停用"}`);
        }

        try {
            if (enable) {
                // === 啟用所有服務 ===
                // 確保管理器已初始化
                if (!EventManager.initialized) {
                    EventManager.init();
                }

                if (!ResourceManager.isInitialized()) {
                    ResourceManager.init();
                }

                // 1. 重置節點初始化標記，準備重新檢測
                if (app.canvas && app.canvas.graph) {
                    const nodes = app.canvas.graph._nodes || [];
                    nodes.forEach(node => {
                        if (node) {
                            node._promptAssistantInitialized = false;
                        }
                    });
                }

                // 2. 設定或恢復節點選擇事件監聽
                if (app.canvas) {
                    // 避免重複設定監聽器
                    if (!app.canvas._promptAssistantSelectionHandler) {
                        app.canvas._promptAssistantSelectionHandler = function (selected_nodes) {
                            // 當總開關關閉時，跳過所有節點處理
                            if (!window.FEATURES.enabled) {
                                return;
                            }

                            if (selected_nodes && Object.keys(selected_nodes).length > 0) {
                                Object.keys(selected_nodes).forEach(nodeId => {
                                    const node = app.canvas.graph.getNodeById(nodeId);
                                    if (!node) return;

                                    // 初始化未初始化的節點
                                    if (!node._promptAssistantInitialized) {
                                        node._promptAssistantInitialized = true;
                                        this.checkAndSetupNode(node);
                                    }
                                });
                            }
                        }.bind(this);
                    }

                    // 儲存目前監聽器並設定新的
                    if (app.canvas.onSelectionChange && app.canvas.onSelectionChange !== app.canvas._promptAssistantSelectionHandler) {
                        app.canvas._originalSelectionChange = app.canvas.onSelectionChange;
                    }

                    app.canvas.onSelectionChange = app.canvas._promptAssistantSelectionHandler;

                    // 3. 如果開啟了自動建立，立即掃描所有有效節點
                    const creationMode = app.ui.settings.getSettingValue("PromptAssistant.Settings.CreationMode") || "auto";
                    if (creationMode === "auto") {
                        const nodes = app.canvas.graph._nodes || [];
                        nodes.forEach(node => {
                            if (node && !node._promptAssistantInitialized) {
                                // 避免在掃描過程中重複處理
                                node._promptAssistantInitialized = true;
                                this.checkAndSetupNode(node);
                            }
                        });
                    }
                }
            } else {
                // === 停用所有服務 ===

                // 1. 計數並清理所有例項
                const instanceCount = PromptAssistant.instances.size;
                this.cleanup(null, true);

                // 2. 恢復原始節點選擇事件監聽
                if (app.canvas) {
                    if (app.canvas._originalSelectionChange) {
                        app.canvas.onSelectionChange = app.canvas._originalSelectionChange;
                    } else {
                        app.canvas.onSelectionChange = null;
                    }
                }
            }

            // 按鈕可見性更新在features中單獨處理
            window.FEATURES.updateButtonsVisibility();


        } catch (error) {
            logger.error(`總開關操作失敗 | 錯誤: ${error.message}`);
            // 恢復原始狀態
            window.FEATURES.enabled = oldValue;
        }
    }

    // ---資源管理功能---
    /**
     * 清理所有資源
     */
    cleanup(nodeId = null, silent = false) {
        // 如果正在切換工作流，則只清理UI例項，不刪除快取
        if (window.PROMPT_ASSISTANT_WORKFLOW_SWITCHING) {
            // 簡化日誌：工作流切換期間不逐條列印節點清理日誌，避免高頻刷屏
            // 如需排查問題，可將下行改回 debug 單條輸出
            // if (nodeId !== null) { logger.debug(`[清理跳過] 正在切換工作流，僅清理提示詞小助手UI，節點ID: ${nodeId}`); }

            const keysToDelete = Array.from(PromptAssistant.instances.keys())
                .filter(key => nodeId === null || key.startsWith(`${String(nodeId)}_`));

            keysToDelete.forEach(key => {
                const instance = PromptAssistant.getInstance(key);
                if (instance) {
                    this._cleanupInstance(instance, key, false); // false表示從例項集合中移除
                }
            });

            // 如果是全域性清理，清空例項集合
            if (nodeId === null) {
                PromptAssistant.instances.clear();
            }
            return;
        }

        // 檢查Id是否有效
        if (nodeId !== null && nodeId !== undefined) {
            // 確保nodeId是字串型別，便於後續比較
            const searchId = String(nodeId);

            // 取得所有匹配的例項鍵
            // 邏輯：匹配精確鍵 (graphId_nodeId_inputId) 或者以 nodeId_ 開頭的舊鍵，或者包含 _nodeId_ 的全量鍵
            const keysToDelete = Array.from(PromptAssistant.instances.keys())
                .filter(key => {
                    // 1. 精確匹配（如果傳入的是 assistantKey）
                    if (key === searchId) return true;
                    // 2. 匹配 nodeId (舊格式)
                    if (key.startsWith(`${searchId}_`)) return true;
                    // 3. 匹配帶 graphId 字首的格式 (graphId_nodeId_inputId)
                    const parts = key.split('_');
                    return parts.length >= 2 && parts[1] === searchId;
                });

            // 如果有例項需要清理
            if (keysToDelete.length > 0) {
                let historyCount = 0;
                let tagCount = 0;
                let instanceNames = [];

                try {
                    // 統計並清理歷史記錄
                    const allHistory = HistoryCacheService.getAllHistory();
                    historyCount = allHistory.filter(item => item.node_id === nodeId).length;
                    HistoryCacheService.clearNodeHistory(nodeId);

                    // 統計並清理標籤快取
                    keysToDelete.forEach(key => {
                        const instance = PromptAssistant.getInstance(key);
                        if (instance && instance.inputId) {
                            const tags = TagCacheService.getAllRawTags(nodeId, instance.inputId);
                            tagCount += tags ? tags.length : 0;
                            TagCacheService.clearCache(nodeId, instance.inputId);
                            instanceNames.push(instance.inputId);
                        }
                    });

                    // 清理例項
                    keysToDelete.forEach(key => {
                        const instance = PromptAssistant.getInstance(key);
                        if (instance) {
                            this._cleanupInstance(instance, key, true);
                            PromptAssistant.instances.delete(key);
                        }
                    });

                    if (!silent) {
                        // 取得目前剩餘的統計資訊
                        const remainingInstances = PromptAssistant.instances.size;
                        // 取得標籤快取統計
                        const tagStats = TagCacheService.getTagStats();
                        const remainingTags = tagStats.total;
                        const remainingHistory = HistoryCacheService.getAllHistory().length;

                        logger.log(`[清理彙總] 節點ID: ${nodeId} | 清理例項: ${instanceNames.join(', ')} | 歷史記錄清理: ${historyCount}條 | 標籤快取清理: ${tagCount}個`);
                    }
                } catch (error) {
                    logger.error(`[節點清理] 失敗 | 節點ID: ${nodeId} | 錯誤: ${error.message}`);
                }
            }
            return;
        }

        // 清理所有例項和歷史
        const beforeCleanupSize = PromptAssistant.instances.size;
        if (beforeCleanupSize > 0) {
            let totalHistoryCount = 0;
            let totalTagCount = 0;
            let allInstanceNames = [];

            try {
                // 統計並清理所有歷史記錄
                const allHistory = HistoryCacheService.getAllHistory();
                totalHistoryCount = allHistory.length;
                HistoryCacheService.clearAllHistory();

                // 統計標籤快取
                const tagStats = TagCacheService.getTagStats();
                totalTagCount = tagStats.total;

                // 清理所有標籤快取
                TagCacheService.clearAllTagCache();

                // 清理所有例項
                for (const [key, instance] of PromptAssistant.instances) {
                    if (instance) {
                        allInstanceNames.push(instance.inputId || key);
                        this._cleanupInstance(instance, key, true);
                    }
                }

                // 清空例項集合
                PromptAssistant.instances.clear();

                if (!silent) {
                    logger.log(`[全域性清理] 例項: ${allInstanceNames.join(', ')} | 歷史: ${totalHistoryCount}條 | 標籤: ${totalTagCount}個`);
                    logger.log(`[剩餘統計] 小助手例項: 0個 | 標籤快取: 0個 | 節點歷史快取: 0條`);
                }
            } catch (error) {
                logger.error(`[全域性清理] 失敗 | 錯誤: ${error.message}`);
            }
        }
    }

    // ---節點型別檢測工具---

    /**
     * 檢查節點是否為使用comfy-markdown的節點
     * 包括 Note、MarkdownNote、PreviewTextNode 等
     * @param {object} node - 節點物件
     * @returns {boolean}
     */
    _isMarkdownNode(node) {
        if (!node || !node.type) return false;
        const markdownNodeTypes = ['Note', 'MarkdownNote', 'PreviewAny', 'PreviewTextNode'];
        if (markdownNodeTypes.includes(node.type)) {
            return true;
        }
        const typeLower = node.type.toLowerCase();
        return typeLower.includes('markdown') ||
            (typeLower.includes('preview') && typeLower.includes('text')) ||
            typeLower.includes('subgraph'); // 增加對子圖的基礎判定支援
    }

    /**
     * 檢查節點是否為子圖節點 (Subgraph)
     * 子圖節點的型別名為 UUID 格式
     * @param {object} node - 節點物件
     * @returns {boolean}
     */
    _isSubgraphNode(node) {
        if (!node || !node.type) return false;
        // UUID 格式：8-4-4-4-12 字元
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(node.type);
    }

    // ---例項管理功能---
    /**
     * 檢查節點是否有效
     * Vue mode下Note/MarkdownNote/Subgraph節點需要特殊處理
     */
    static isValidNode(node) {
        if (!node || typeof node.id === 'undefined' || node.id === -1) {
            return false;
        }

        if (typeof node.type !== 'string') {
            return false;
        }

        // Vue mode下的特殊節點型別（可能沒有標準widgets屬性）
        const isVueMode = typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true;
        const vueSpecialNodeTypes = ['Note', 'MarkdownNote', 'PreviewAny', 'PreviewTextNode'];

        // 檢查是否為markdown型別節點
        const isMarkdownNode = vueSpecialNodeTypes.includes(node.type) ||
            (node.type && node.type.toLowerCase().includes('markdown')) ||
            (node.type && node.type.toLowerCase().includes('preview') && node.type.toLowerCase().includes('text'));

        // 檢查是否為子圖節點
        // 1. UUID 格式型別名 (Node 2.0 動態建立)
        const isUUIDType = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(node.type);
        // 2. 原生 Subgraph 關鍵字或 workflow/ 字首
        const isSubgraphType = node.type === 'Subgraph' ||
            node.type.startsWith('workflow/') ||
            (node.constructor && node.constructor.name === 'Subgraph');

        if (isVueMode && (isMarkdownNode || isUUIDType || isSubgraphType)) {
            // logger.debug(`[isValidNode] Vue+Special match: ${node.type}`);
            return true;
        }

        const valid = !!node.widgets;
        if (!valid) {
            // logger.debug(`[isValidNode] Fallback check: ${node.type}`);
        }
        // 標準檢查：需要有widgets屬性
        return valid;
    }

    /**
     * 新增例項到管理器
     */
    static addInstance(nodeId, widget) {
        if (nodeId != null && widget != null) {
            this.instances.set(String(nodeId), widget);
            return true;
        }
        return false;
    }

    /**
     * 取得例項
     */
    static getInstance(key) {
        if (key == null) return null;
        return this.instances.get(String(key));
    }

    /**
     * 檢查例項是否存在
     */
    static hasInstance(key) {
        if (key == null) return false;
        return this.instances.has(String(key));
    }

    /**
     * 檢查節點並設定小助手
     * 查詢節點中的有效輸入控制元件並建立小助手
     */
    checkAndSetupNode(node) {
        // 快速檢查
        if (!window.FEATURES.enabled || !node) return;

        const isVueMode = LiteGraph.vueNodesMode === true;
        const graph = node.graph || app.graph;
        const graphId = graph?.id || graph?._workflow_id || 'main';



        // Vue mode下特殊節點（Note/Markdown/Subgraph）即使沒有 LiteGraph widgets 也是有效的
        if (!node.widgets) {

            if (isVueMode && PromptAssistant.isValidNode(node)) {
                this._handleVueDomScanNode(node);
            }
            return;
        }

        // 後續檢查：如果雖然有 widgets 但不是我們識別的有效節點，也退回處理
        const isValid = PromptAssistant.isValidNode(node);
        if (!isValid) {

            return;
        }

        // 取得所有有效的輸入控制元件
        const validInputs = node.widgets.filter(widget => {
            if (!widget.node) widget.node = node;
            const isValidInput = UIToolkit.isValidInput(widget, { debug: false, node: node });

            return isValidInput;
        });



        if (validInputs.length === 0) {
            // 非目標節點型別（如 LoadImage）沒有文字控制元件是正常的，使用 debug 等級
            logger.debug(`[checkAndSetupNode] 節點無有效控制元件 | ID: ${node.id} | 型別: ${node.type}`);

            // Vue mode下節點可能暫時沒有識別到 LiteGraph 控制元件，強制退回到 DOM 掃描模式
            if (isVueMode && isValid) {
                this._handleVueDomScanNode(node);
            }
            return;
        }

        // 為每個有效控制元件建立小助手
        validInputs.forEach((inputWidget, widgetIndex) => {
            const inputId = inputWidget.name || inputWidget.id;

            // --- 核心修復：多圖支援的唯一鍵 ---
            let assistantKey = this._getAssistantKey(node, inputId);

            // 檢查是否存在同名的輸入框，如果存在則使用索引或 DOM 元素的唯一標識
            const sameNameWidgets = validInputs.filter(w => (w.name || w.id) === inputId);
            if (sameNameWidgets.length > 1) {
                // 多個同名輸入框，使用索引或輸入框元素的記憶體地址作為唯一標識
                const inputEl = inputWidget.inputEl || inputWidget.element;
                if (inputEl) {
                    // 為輸入框元素新增唯一標識
                    if (!inputEl.dataset.promptAssistantUniqueId) {
                        inputEl.dataset.promptAssistantUniqueId = `${graphId}_${node.id}_${inputId}_${widgetIndex}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
                    }
                    assistantKey = inputEl.dataset.promptAssistantUniqueId;
                } else {
                    // 降級方案：使用索引
                    assistantKey = `${graphId}_${node.id}_${inputId}_${widgetIndex}`;
                }
            }

            // 檢查例項是否已存在
            if (PromptAssistant.hasInstance(assistantKey)) {
                // 如果例項存在，檢查輸入控制元件是否已更新，或者 UI 元素是否已丟失
                const instance = PromptAssistant.getInstance(assistantKey);
                const currentInputEl = inputWidget.inputEl;
                const instanceInputEl = instance?.text_element;
                const instanceUIEl = instance?.element;

                // 檢查 UI 元素是否仍然在 DOM 中
                const isVueMode = nodeMountService.isVueNodesMode();
                const nodeContainer = isVueMode ? document.querySelector(`[data-node-id="${node.id}"]`) : null;
                const isUIPresent = isVueMode ? nodeContainer?.contains(instanceUIEl) : document.body.contains(instanceUIEl);

                // --- 修復：處理掛載競爭狀態 ---
                // 如果 UI 元素丟失，或者輸入元素引用變化且原元素已移除，則清理並重建
                // 增加 _isMounting 標記檢查，避免非同步掛載期間被誤判為丟失
                if (!instanceUIEl || (!isUIPresent && !instance._isMounting)) {
                    logger.debug(() => `[checkAndSetupNode] UI 元素已丟失，清理例項以觸發重建 | 節點ID: ${node.id} | 鍵: ${assistantKey}`);
                    // 傳入完整的 assistantKey 以確保精確清理
                    this.cleanup(assistantKey);
                } else if (!isUIPresent && instance._isMounting) {
                    // 正在掛載中，跳過
                    return;
                } else if (instanceInputEl && currentInputEl && instanceInputEl !== currentInputEl) {
                    // 進一步檢查：確保確實需要重建（避免誤判）
                    // 如果目前元素已經從 DOM 中移除，才需要清理
                    if (!document.body.contains(instanceInputEl)) {
                        logger.debug(() => `[checkAndSetupNode] 輸入元素已失效，清理例項 | 節點ID: ${node.id}`);
                        this.cleanup(node.id);
                    } else {
                        return;
                    }
                } else {
                    // 例項存在且一切正常，跳過
                    return;
                }
            }

            // 再次檢查總開關狀態，確保在建立過程中沒有被停用
            if (!window.FEATURES.enabled) {
                return;
            }

            // 【防重複掛載檢查】在建立前檢查 inputEl 是否已被其他例項掛載
            const inputEl = inputWidget.inputEl || inputWidget.element;
            if (inputEl && inputEl._promptAssistantMounted) {
                return;
            }

            // 建立小助手例項
            const assistant = this.setupNodeAssistant(node, inputWidget, assistantKey);
            if (assistant) {
                logger.debugSample(() => `[小助手] 建立例項 | 節點:${node.id} | 控制元件:${inputId} | 索引:${widgetIndex}`);
            }
        });
    }

    /**
 * Vue mode 下對特殊或動態節點（Note/Subgraph等）的 DOM 掃描處理
 * 當 LiteGraph widgets 尚未就緒時，直接從 DOM 中掃描 textarea 並掛載
 */
    _handleVueDomScanNode(node) {
        if (!node) return;

        const isMarkdown = this._isMarkdownNode(node);
        const isSubgraph = this._isSubgraphNode(node);

        // logger.debug(`[_handleVueDomScanNode] Scanning: ${node.type}`);

        // 僅處理我們識別的有效節點
        if (!isMarkdown && !isSubgraph) return;

        const nodeId = node.id;

        // 使用 NodeMountService 提供的邏輯，在 DOM 容器中查詢所有潛在的輸入框
        const nodeContainer = document.querySelector(`[data-node-id="${nodeId}"]`);
        if (!nodeContainer) {
            // 如果容器還沒渲染，則啟動一次帶重試的單次掛載嘗試（針對主要輸入框）
            if (isMarkdown) {
                this._retryDomScan(node, 'text');
            }
            return;
        }

        // 查詢所有 textarea（優先找 PrimeVue 的 .p-textarea）
        const primeTextareas = Array.from(nodeContainer.querySelectorAll('textarea.p-textarea'));
        const textareas = primeTextareas.length > 0 ? primeTextareas : Array.from(nodeContainer.querySelectorAll('textarea'));

        if (textareas.length === 0) {
            // 可能是 TipTap 編輯器（針對 Note 節點）
            const editor = nodeContainer.querySelector('.tiptap') || nodeContainer.querySelector('.ProseMirror');
            // logger.debug(`[Vue掃描] 節點無文字框 | ID: ${node.id}`);
            if (editor) {
                this._mountDomAssistant(node, editor, 'text', 0);
            }
            return;
        }

        // 遍歷所有找到的 textarea 並嘗試掛載
        textareas.forEach((el, index) => {
            // 生成 Key：對於 Note 節點通常只有一個，對於子圖有多個
            const inputId = textareas.length === 1 ? 'text' : `input_${index}`;
            this._mountDomAssistant(node, el, inputId, index);
        });
    }

    /**
     * 執行實際的 DOM 掛載
     */
    _mountDomAssistant(node, element, inputId, index) {
        const assistantKey = this._getAssistantKey(node, inputId);
        if (PromptAssistant.hasInstance(assistantKey)) {
            const instance = PromptAssistant.getInstance(assistantKey);
            const isVueMode = nodeMountService.isVueNodesMode();
            const nodeContainer = isVueMode ? document.querySelector(`[data-node-id="${node.id}"]`) : null;
            const isUIPresent = isVueMode ? nodeContainer?.contains(instance?.element) : document.body.contains(instance?.element);

            if (instance?.element && isUIPresent) {
                return;
            }

            // 例項存在但 UI 丟失，清理舊例項以便重建
            logger.debug(() => `[_mountDomAssistant] 檢測到孤立例項，清理重建 | 節點ID: ${node.id}`);
            this.cleanup(node.id);
        }

        // 檢查元素是否已被掛載 (基於 DOM 屬性判斷)
        if (element._promptAssistantMounted) {
            // 如果屬性還在但例項在 Map 中沒了，或者 UI 確實不可見了，應該允許重新掛載
            // 這裡我們保持原樣，透過上面的 cleanup 保證一致性
            return;
        }

        // 建立虛擬 widget
        const virtualWidget = {
            name: inputId, id: inputId, type: 'textarea',
            inputEl: element, element: element, node: node,
            _domIndex: index // 記錄 DOM 索引
        };

        const nodeInfo = {
            workflow_id: app.graph?._workflow_id || 'unknown',
            nodeType: node.type, inputType: 'text',
            isNoteNode: this._isMarkdownNode(node),
            isSubgraph: this._isSubgraphNode(node),
            isVueMode: true,
            domIndex: index
        };

        const assistant = this.createAssistant(node, inputId, virtualWidget, nodeInfo, assistantKey);
        if (assistant) {
            this.showAssistantUI(assistant);
            // logger.debugSample(() => `[DOM掃描] ${node.type}節點掛載成功 | ID: ${node.id} | Key: ${assistantKey}`);
        }
    }

    /**
     * 針對初始 DOM 未就緒的情況進行一次帶重試的掃描
     */
    _retryDomScan(node, inputId) {
        const widgetStub = { name: inputId, node: node };
        nodeMountService.findMountContainerWithRetry(node, widgetStub, { timeout: 2000 })
            .then(result => {
                if (result && result.textarea) {
                    this._mountDomAssistant(node, result.textarea, inputId, 0);
                }
            });
    }

    /**
     * 為節點設定小助手
     * 建立小助手例項並初始化顯示狀態
     */
    setupNodeAssistant(node, inputWidget, assistantKey = null) {


        // 簡化引數檢查
        if (!node || !inputWidget) {
            logger.error(`[setupNodeAssistant] 引數無效 | node: ${!!node} | inputWidget: ${!!inputWidget}`);
            return null;
        }

        try {
            const nodeId = node.id;
            const inputId = inputWidget.name || inputWidget.id || Math.random().toString(36).substring(2, 10);
            const isNoteNode = this._isMarkdownNode(node);
            const isVueMode = typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true;



            // 簡化節點資訊
            const nodeInfo = {
                workflow_id: app.graph?._workflow_id || 'unknown',
                nodeType: node.type,
                inputType: inputId,
                isNoteNode: isNoteNode,
                isVueMode: isVueMode
            };

            // 處理inputWidget的inputEl引用
            let processedWidget = inputWidget;
            if (isNoteNode) {
                const inputEl = inputWidget.element || inputWidget.inputEl;
                processedWidget = {
                    ...inputWidget,
                    inputEl: inputEl,
                    _needsDelayedTextareaLookup: isVueMode && !inputEl
                };
            }
            // 補充注入查詢到的真實 textarea (解決 Litegraph 下 PromotedWidgetView 取得不到 inputEl 導致中止的問題)
            const mountContainer = nodeMountService.findMountContainer(node, inputWidget);
            if (mountContainer && mountContainer.textarea) {
                processedWidget = Object.create(processedWidget);
                processedWidget.inputEl = mountContainer.textarea;
                processedWidget.element = mountContainer.textarea;
            }

            // 建立小助手例項

            const assistant = this.createAssistant(
                node,
                inputId,
                processedWidget,
                nodeInfo,
                assistantKey
            );

            if (assistant) {

                // 初始化顯示狀態
                // 初始化顯示狀態
                this.showAssistantUI(assistant);
                return assistant;
            } else {
                console.warn(`[setupNodeAssistant] ⚠️ createAssistant 返回 null`);
            }

            return null;
        } catch (error) {
            logger.error(`[setupNodeAssistant] ❌ 異常 | 節點: ${node.id} | 錯誤:`, error);
            logger.error(`建立小助手失敗 | 節點ID: ${node.id} | 原因: ${error.message}`);
            return null;
        }
    }

    /**
     * 建立小助手例項
     * 根據節點和輸入控制元件構建小助手物件並初始化UI
     */
    createAssistant(node, inputId, inputWidget, nodeInfo = {}, assistantKey = null) {


        // 簡化前置檢查
        if (!window.FEATURES.enabled || !node || !inputId || !inputWidget) {
            logger.error(`[createAssistant] ❌ 前置檢查失敗 | enabled: ${window.FEATURES.enabled} | node: ${!!node} | inputId: ${inputId} | inputWidget: ${!!inputWidget}`);
            return null;
        }


        // 確保widget設定了node引用
        if (!inputWidget.node) {
            inputWidget.node = node;
        }

        // 驗證是否為有效輸入

        if (!UIToolkit.isValidInput(inputWidget, { node: node })) {
            console.warn(`[createAssistant] ⚠️ 輸入無效 | 節點: ${node?.id} | 控制元件: ${inputId}`);
            return null;
        }


        // 取得輸入元素
        let inputEl = inputWidget.inputEl || inputWidget.element;
        const isVueMode = typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true;



        // 非Vue mode下，inputEl必須存在
        if (!inputEl && !isVueMode) {
            logger.error(`[createAssistant] ❌ 非Vue模式下inputEl不存在 | 節點: ${node?.id}`);
            return null;
        }

        const nodeId = node.id;
        const widgetKey = assistantKey || this._getAssistantKey(node, inputId);



        // 檢查是否已存在例項
        if (PromptAssistant.hasInstance(widgetKey)) {

            return PromptAssistant.getInstance(widgetKey);
        }



        // 建立小助手物件
        const widget = {
            type: "prompt_assistant",
            name: inputId,
            nodeId,
            inputId,
            widgetKey,
            buttons: {},
            text_element: inputEl,
            inputEl: inputEl,
            isDestroyed: false,
            _isMounting: true, // 標記掛載中狀態
            nodeInfo: {
                ...nodeInfo,
                nodeId: nodeId,
                nodeType: node.type,
                isVueMode: isVueMode
            },
            isTransitioning: false,
            // 儲存初始節點引用作為後備（Vue Node 2.0 子圖切換場景）
            _initialNode: node
        };

        // 動態取得節點的 getter，避免持有已刪除節點的引用
        // 【修復】優先從 graph 取得，失敗時退回到初始引用（解決子圖切換時畫布未同步問題）
        Object.defineProperty(widget, 'node', {
            get() {
                if (this.isDestroyed) return null;
                // 優先從目前畫布 graph 動態取得
                const graphNode = app.canvas?.graph?._nodes_by_id?.[this.nodeId];
                if (graphNode) return graphNode;
                // 退回：使用初始節點引用（如果仍有效）
                if (this._initialNode && this._initialNode.id === this.nodeId) {
                    return this._initialNode;
                }
                return null;
            },
            configurable: true
        });



        // 建立全域性輸入框對映
        if (!window.PromptAssistantInputWidgetMap) {
            window.PromptAssistantInputWidgetMap = {};
        }

        window.PromptAssistantInputWidgetMap[widgetKey] = {
            inputEl: inputEl,
            widget: widget
        };



        // 建立UI並新增到例項集合
        this.createAssistantUI(widget, inputWidget);

        PromptAssistant.addInstance(widgetKey, widget);



        // 初始化繫結
        if (inputEl) {
            this._initializeInputElBindings(widget, inputWidget, node, inputId, nodeInfo);
        } else {

        }


        return widget;
    }

    /**
     * 初始化inputEl相關的事件繫結
     * 在傳統模式下立即呼叫，Vue mode下在找到textarea後呼叫
     */
    _initializeInputElBindings(widget, inputWidget, node, inputId, nodeInfo) {
        const inputEl = inputWidget.inputEl || widget.inputEl;
        if (!inputEl) {
            logger.warn(`[_initializeInputElBindings] inputEl不存在 | 節點ID: ${node?.id}`);
            return;
        }

        const nodeId = node.id;

        // 初始化撤銷狀態（只初始化一次，使用widget等級的標記）
        if (!widget._undoStateInitialized) {
            const initialValue = inputEl.value || '';
            // 如果初始值不為空，則直接新增到歷史記錄中，確保可以撤銷回初始狀態
            if (initialValue.trim()) {
                HistoryCacheService.addHistoryAndUpdateUndoState(nodeId, inputId, initialValue, 'input');
            } else {
                HistoryCacheService.initUndoState(nodeId, inputId, initialValue);
            }
            widget._undoStateInitialized = true;
        }
        // 初始化時立即更新撤銷/重做按鈕狀態
        UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);

        // 檢查是否已繫結事件（避免重複繫結）
        // 【關鍵修復】使用 widget 等級的標記來精確控制繫結狀態
        // 確保不會因為 _eventCleanupFunctions 中包含其他清理函式（如按鈕選單）而誤判
        if (widget._inputEventsBound) {
            logger.debug(`[_initializeInputElBindings] 跳過繫結 | 節點ID: ${nodeId} | 原因: 已繫結`);
            return;
        }

        // 如果檢測到遺留標記，靜默處理

        inputEl._promptAssistantBound = true;
        widget._inputEventsBound = true;
        widget._eventCleanupFunctions = widget._eventCleanupFunctions || [];

        // 繫結輸入框失焦事件，寫入歷史
        // 使用事件管理器新增DOM事件監聽
        const removeBlurListener = EventManager.addDOMListener(inputEl, 'blur', async () => {
            // logger.debug(`歷史寫入準備｜ 原因：失焦事件觸發 node_id=${node.id} input_id=${inputId}`);
            HistoryCacheService.addHistory({
                workflow_id: nodeInfo?.workflow_id || '',
                node_id: node.id,
                input_id: inputId,
                content: inputEl.value,
                operation_type: 'input',
                timestamp: Date.now()
            });
            // 重置撤銷狀態
            HistoryCacheService.initUndoState(node.id, inputId, inputEl.value);
            // 更新按鈕狀態
            UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
            // logger.debug(`歷史寫入完成｜原因：輸入框失焦 node_id=${node.id} input_id=${inputId}`);
        });

        // 儲存清理函式引用，以便後續清理
        widget._eventCleanupFunctions = widget._eventCleanupFunctions || [];
        widget._eventCleanupFunctions.push(removeBlurListener);

        // 新增輸入事件監聽，實時更新撤銷/重做按鈕狀態和位置調整
        const removeInputListener = EventManager.addDOMListener(inputEl, 'input', () => {
            UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
            // 檢測捲軸狀態並調整位置
            this._adjustPositionForScrollbar(widget, inputEl);
        });
        widget._eventCleanupFunctions.push(removeInputListener);

        // 新增ResizeObserver監聽輸入框尺寸變化
        if (window.ResizeObserver) {
            const resizeObserver = new ResizeObserver(() => {
                // 延遲執行，確保瀏覽器完成佈局更新
                setTimeout(() => {
                    this._adjustPositionForScrollbar(widget, inputEl);
                }, 10);
            });

            resizeObserver.observe(inputEl);

            // 新增清理函式
            widget._eventCleanupFunctions.push(() => {
                resizeObserver.disconnect();
            });
        } else {
            // 降級方案：監聽window resize事件
            const removeResizeListener = EventManager.addDOMListener(window, 'resize',
                EventManager.debounce(() => {
                    this._adjustPositionForScrollbar(widget, inputEl);
                }, 100)
            );
            widget._eventCleanupFunctions.push(removeResizeListener);
        }
    }

    // ---UI管理功能---
    /**
     * 建立小助手UI
     * 構建DOM元素並設定事件監聽和初始樣式
     */
    createAssistantUI(widget, inputWidget) {
        const nodeId = widget.nodeId;
        const inputId = widget.inputId;



        try {

            // Get location setting
            const locationSetting = app.ui.settings.getSettingValue(
                "PromptAssistant.Location"
            );



            // Create AssistantContainer instance
            const container = new AssistantContainer({
                nodeId: nodeId,
                type: 'prompt',
                anchorPosition: locationSetting,
                enableDragSort: true,
                onButtonOrderChange: (order) => {
                    logger.debug(`[排序更新] 節點:${nodeId} | 新順序: ${order.join(',')}`);
                },
                shouldCollapse: () => {
                    return !this._checkAssistantActiveState(widget);
                }
            });



            // Render container
            const containerEl = container.render();



            // Set Icon
            const mainIcon = ResourceManager.getIcon('icon-main.svg');
            if (mainIcon) {
                if (container.indicator) {
                    container.indicator.innerHTML = '';
                    container.indicator.appendChild(mainIcon);
                }
            }



            // Save references
            widget.container = container;
            widget.element = containerEl;
            widget.innerContent = container.content;
            widget.hoverArea = container.hoverArea;
            widget.indicator = container.indicator;
            widget.buttons = {};

            Object.defineProperty(widget, 'isCollapsed', {
                get: () => container.isCollapsed,
                set: (val) => {
                    if (val) container.collapse(); else container.expand();
                }
            });
            Object.defineProperty(widget, 'isTransitioning', {
                get: () => container.isTransitioning,
                set: (val) => { container.isTransitioning = val; }
            });



            // Initialize buttons
            this.addFunctionButtons(widget);



            // Restore button order
            container.restoreOrder();

            // 新按鈕固定放在翻譯左邊，即使已有儲存的按鈕順序也一樣
            const libraryButton = widget.buttons.library;
            const translateButton = widget.buttons.translate;
            if (libraryButton && translateButton && libraryButton.parentElement === translateButton.parentElement) {
                translateButton.parentElement.insertBefore(libraryButton, translateButton);
            }



            // Setup Positioning
            const inputEl = inputWidget.inputEl || widget.inputEl;
            const graphCanvasContainer = document.querySelector('.graphcanvas');
            const canvasContainerRect = graphCanvasContainer?.getBoundingClientRect();




            this._setupUIPosition(widget, inputEl, containerEl, canvasContainerRect, inputWidget, (success) => {

                if (widget.isDestroyed) {
                    logger.debug(`[定位] 回撥跳過：例項已銷燬 | ID: ${nodeId}`);
                    return;
                }

                if (!success) {
                    logger.debugSample(() => `[小助手] 建立暫緩 | 節點ID: ${nodeId} | 原因: 定位容器未就緒 (等待DOM渲染)`);
                    container.destroy();
                    const widgetKey = widget.widgetKey;
                    if (widgetKey && PromptAssistant.instances.has(widgetKey)) {
                        PromptAssistant.instances.delete(widgetKey);
                    }
                    if (window.PromptAssistantInputWidgetMap && widgetKey) {
                        delete window.PromptAssistantInputWidgetMap[widgetKey];
                    }
                    return;
                }

                // 定位成功後更新尺寸
                container.updateDimensions();
                // 掛載完成，清除標記
                widget._isMounting = false;
            });

            return containerEl;
        } catch (error) {
            console.error(`[createAssistantUI] ❌ 異常 | 節點: ${nodeId} | 錯誤:`, error);
            logger.error(`建立小助手失敗 | 節點ID: ${nodeId} | 原因: ${error.message}`);
            return null;
        }
    }

    /**
     * 顯示小助手UI
     * 控制UI顯示動畫和狀態，建立時直接以摺疊狀態顯示
     */
    showAssistantUI(widget, forceAnimation = false) {
        if (!widget?.element) return;

        // 避免重複顯示
        if (widget.element.classList.contains('assistant-show')) {
            // 確保元素可見
            widget.element.style.display = 'flex';
            widget.element.style.opacity = '1';
            return;
        }

        // 直接顯示，無動畫過渡
        widget.element.style.opacity = '1';
        widget.element.style.display = 'flex';
        widget.element.classList.add('assistant-show');

        // 確保懸停區域可見（用於摺疊狀態下的互動）
        if (widget.isCollapsed && widget.hoverArea) {
            widget.hoverArea.style.display = 'block';
        }

        // 重置過渡狀態
        widget.isTransitioning = false;

        // 只有當明確不是摺疊狀態時才觸發自動摺疊
        if (!widget.isCollapsed) {
            this.triggerAutoCollapse(widget);
        }
    }

    /**
     * 檢查並觸發自動摺疊（如果需要）
     */
    _triggerAutoCollapseIfNeeded(widget) {
        if (widget && widget.container) {
            widget.container.collapse();
        }
    }




    /**
     * 展開小助手
     */
    _expandAssistant(widget) {
        if (widget && widget.container) {
            widget.container.expand();
        }
    }



    /**
     * 公開方法：觸發小助手自動摺疊
     * 供外部模組呼叫，用於在操作完成後摺疊小助手UI
     */
    triggerAutoCollapse(widget) {
        return this._triggerAutoCollapseIfNeeded(widget);
    }

    /**
     * 更新小助手可見性
     * 始終顯示小助手，不再根據滑鼠懸停狀態來決定
     */
    updateAssistantVisibility(widget) {
        if (!widget) return;

        // 總開關關閉時不處理可見性更新
        if (!window.FEATURES || !window.FEATURES.enabled) {
            return;
        }

        // 檢查是否有按鈕處於啟用或處理中狀態
        const hasActiveButtons = this._checkAssistantActiveState(widget);

        // 如果有啟用的按鈕，強制顯示小助手（帶動畫）並取消自動摺疊
        if (hasActiveButtons) {
            this.showAssistantUI(widget, true);

            // 取消可能的自動摺疊定時器
            if (widget._autoCollapseTimer) {
                clearTimeout(widget._autoCollapseTimer);
                widget._autoCollapseTimer = null;
            }

            // 如果目前是摺疊狀態，則展開 - 使用requestAnimationFrame
            if (widget.isCollapsed) {
                requestAnimationFrame(() => {
                    this._expandAssistant(widget);
                });
            }

            return;
        }

        // 始終顯示小助手，不再檢查滑鼠狀態
        const isCurrentlyShown = widget.element?.classList.contains('assistant-show');
        if (!isCurrentlyShown) {
            this.showAssistantUI(widget, false);
            logger.debug(`UI顯示 | 節點:${widget.nodeId} | 原因:始終顯示`);
        } else {
            // 已經顯示，檢查是否需要自動摺疊
            this.triggerAutoCollapse(widget);
        }
    }

    /**
     * 檢查小助手是否有按鈕處於啟用狀態
     */
    _checkAssistantActiveState(widget) {
        if (!widget || !widget.buttons) return false;

        // 0. 檢查是否正在切換彈窗（切換期間不允許摺疊）
        if (PopupManager._isTransitioning) {
            return true;
        }

        // 1. 檢查右鍵選單是否可見（並且屬於目前 widget）
        if (buttonMenu.isMenuVisible && buttonMenu.menuContext?.widget === widget) {
            return true;
        }

        // 2. 檢查中央按鈕狀態管理器是否有該widget的啟用按鈕
        const activeButtonInfo = UIToolkit.getActiveButtonInfo();
        if (activeButtonInfo && activeButtonInfo.widget === widget) {
            return true;
        }

        // 3. 檢查 PopupManager 的活動彈窗是否屬於目前 widget
        if (PopupManager.activePopupInfo?.buttonInfo?.widget === widget) {
            return true;
        }

        // 4. 檢查按鈕的 active/processing 狀態
        for (const buttonId in widget.buttons) {
            const button = widget.buttons[buttonId];
            if (button.classList.contains('button-active') ||
                button.classList.contains('button-processing')) {
                return true;
            }
        }

        return false;
    }

    /**
     * 更新所有例項的可見性
     * 在按鈕狀態變化時呼叫
     */
    updateAllInstancesVisibility() {
        PromptAssistant.instances.forEach(widget => {
            this.updateAssistantVisibility(widget);
        });
    }

    /**
     * 更新所有例項的預設寬度
     * 在功能開關變更時呼叫，重新計算並設定寬度
     */
    updateAllInstancesWidth() {
        // 優化：不再手動計算寬度並注入，而是觸發每個容器自身的常量佈局邏輯
        logger.debug(`[佈局更新] 觸發所有例項尺寸重算 | 例項數量:${PromptAssistant.instances.size}`);

        PromptAssistant.instances.forEach((widget) => {
            if (widget && widget.container && typeof widget.container.updateDimensions === 'function') {
                widget.container.updateDimensions();
            }
        });
    }

    /**
     * 顯示狀態提示
     * 建立臨時提示資訊氣泡
     */
    showStatusTip(anchorElement, type, message, position = null) {
        return UIToolkit.showStatusTip(anchorElement, type, message, position);
    }

    // ---事件處理功能---
    /**
     * 設定UI事件處理
     * 設定按鈕事件監聽 - 簡化版本
     */
    _setupUIEventHandling(widget, inputEl, containerDiv) {
        // 事件處理已委託給 AssistantContainer
        // 我們保留此方法是為了相容外部呼叫，但現在它不執行任何操作。
    }



    // ---輔助功能---
    /**
     * 更新輸入框內容並新增高亮效果
     */
    updateInputWithHighlight(widget, content, options = {}) {
        if (!widget?.inputEl) return;

        try {
            // 更新輸入框內容 - 使用統一的setInputValue函式
            const success = setInputValue(widget, content, options);

            if (!success) {
                logger.warn(`輸入框更新 | 結果:失敗 | setInputValue返回false`);
                return;
            }

            // 使用統一的高亮工具方法 (處理了定時器管理和重繪)
            UIToolkit._highlightInput(widget.inputEl);
        } catch (error) {
            logger.error(`輸入框更新 | 結果:異常 | 錯誤:${error.message}`);
        }
    }

    // ---按鈕管理功能---
    /**
     * 新增功能按鈕
     */
    addFunctionButtons(widget) {
        if (!widget?.element) {
            logger.error('新增按鈕 | 結果:失敗 | 原因: 容器不存在');
            return;
        }

        // 檢查總開關狀態
        if (!FEATURES.enabled) {
            logger.debug('新增按鈕 | 結果:跳過 | 原因: 總功能已停用');
            return;
        }

        // 檢查是否有至少一個功能啟用
        const hasEnabledFeatures = FEATURES.history || FEATURES.tag || FEATURES.expand || FEATURES.translate;
        if (!hasEnabledFeatures) {
            logger.debug('新增按鈕 | 結果:跳過 | 原因: 沒有啟用任何功能');
            return;
        }

        // 檢查是否是Note/MarkdownNote節點
        const isNoteNode = widget.nodeInfo && (widget.nodeInfo.isNoteNode === true || widget.nodeInfo.nodeType === 'MarkdownNote');

        // 取得歷史狀態（用於初始化撤銷/重做按鈕狀態）
        const canUndo = HistoryCacheService.canUndo(widget.nodeId, widget.inputId);
        const canRedo = HistoryCacheService.canRedo(widget.nodeId, widget.inputId);

        // 按鈕設定
        const buttonConfigs = [
            {
                id: 'history',
                title: '歷史',
                icon: 'icon-history',
                onClick: (e, widget) => {
                    UIToolkit.handlePopupButtonClick(
                        e,
                        widget,
                        'history',
                        HistoryManager.showHistoryPopup.bind(HistoryManager),
                        HistoryManager.hideHistoryPopup.bind(HistoryManager)
                    );
                },
                visible: !isNoteNode && FEATURES.history, // Note節點不顯示此按鈕
                initialState: { disabled: false }
            },
            {
                id: 'undo',
                title: '撤銷',
                icon: 'icon-undo',
                onClick: (e, widget) => {
                    e.preventDefault();
                    e.stopPropagation();
                    logger.debug('按鈕點選 | 動作: 撤銷');

                    // 執行撤銷操作
                    const undoContent = HistoryCacheService.undo(widget.nodeId, widget.inputId);
                    if (undoContent !== null) {
                        // 更新輸入框內容並新增高亮效果
                        this.updateInputWithHighlight(widget, undoContent);

                        // 更新按鈕狀態
                        UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);

                        logger.debug(`撤銷操作 | 結果:成功 | 節點:${widget.nodeId}`);
                    } else {
                        logger.debug(`撤銷操作 | 結果:失敗 | 節點:${widget.nodeId} | 原因:無可用內容`);
                    }
                },
                visible: !isNoteNode && FEATURES.history,
                initialState: { disabled: !canUndo }
            },
            {
                id: 'redo',
                title: '重做',
                icon: 'icon-redo',
                onClick: (e, widget) => {
                    e.preventDefault();
                    e.stopPropagation();
                    logger.debug('按鈕點選 | 動作: 重做');

                    // 執行重做操作
                    const redoContent = HistoryCacheService.redo(widget.nodeId, widget.inputId);
                    if (redoContent !== null) {
                        // 更新輸入框內容並新增高亮效果
                        this.updateInputWithHighlight(widget, redoContent);

                        // 更新按鈕狀態
                        UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);

                        logger.debug(`重做操作 | 結果:成功 | 節點:${widget.nodeId}`);
                    } else {
                        logger.debug(`重做操作 | 結果:失敗 | 節點:${widget.nodeId} | 原因:無可用內容`);
                    }
                },
                visible: !isNoteNode && FEATURES.history,
                initialState: { disabled: !canRedo }
            },
            {
                id: 'divider1',
                type: 'divider',
                visible: !isNoteNode && FEATURES.history // Note節點不顯示，且跟隨歷史功能開關
            },
            {
                id: 'tag',
                title: '標籤工具',
                icon: 'icon-tag',
                onClick: (e, widget) => {
                    // 建立一個帶有標籤選擇功能的顯示函式
                    const showTagPopup = (options) => {
                        // 處理標籤選擇功能
                        const enhancedOptions = {
                            ...options,
                            onTagSelect: (tag) => {
                                // 取得目前輸入框的值和游標位置
                                const currentValue = widget.inputEl.value;
                                const cursorPos = widget.inputEl.selectionStart;
                                const beforeText = currentValue.substring(0, cursorPos);
                                const afterText = currentValue.substring(widget.inputEl.selectionEnd);

                                // 新增標籤（英文值）
                                const newValue = beforeText + tag.en + afterText;

                                // 更新輸入框內容並新增高亮效果
                                this.updateInputWithHighlight(widget, newValue);

                                // 更新游標位置
                                const newPos = cursorPos + tag.en.length;
                                widget.inputEl.setSelectionRange(newPos, newPos);

                                // 保持焦點在輸入框
                                widget.inputEl.focus();
                            }
                        };

                        // 呼叫標籤管理器顯示彈窗
                        TagManager.showTagPopup(enhancedOptions);
                    };

                    // 使用統一的彈窗按鈕點選處理
                    UIToolkit.handlePopupButtonClick(
                        e,
                        widget,
                        'tag',
                        showTagPopup,
                        TagManager.hideTagPopup.bind(TagManager)
                    );
                },
                visible: !isNoteNode && FEATURES.tag // Note節點不顯示此按鈕
            },
            {
                id: 'expand',
                title: '提示詞優化',
                icon: 'icon-expand',
                onClick: async (e, widget) => {
                    logger.debug('按鈕點選 | 動作: 提示詞優化');

                    // 如果按鈕處於 processing 狀態且被點選，直接返回，
                    // 讓UIToolkit中的取消邏輯接管
                    if (e.currentTarget.classList.contains('button-processing')) {
                        return;
                    }

                    await UIToolkit.handleAsyncButtonOperation(
                        widget,
                        'expand',
                        e.currentTarget,
                        async (notifyCancelReady) => {
                            try {
                                // 取得輸入值 - 使用統一的getInputValue函式
                                const inputValue = getInputValue(widget);
                                logger.debug(`[提示詞優化] 取得到的輸入值長度: ${inputValue?.length || 0}`);

                                if (!inputValue || inputValue.trim() === '') {
                                    throw new Error('請輸入要優化的提示詞');
                                }

                                // 生成唯一request_id
                                const request_id = APIService.generateRequestId('exp', null, widget.nodeId);

                                translationRequestId = request_id;
                                activePromptRequestId = request_id;
                                // 通知UI可以準備取消操作了
                                notifyCancelReady(request_id);

                                // 根據開關選擇流式或阻塞式 API
                                let result;
                                let streamContent = '';

                                if (FEATURES.enableStreaming !== false) {
                                    // 顯示流式優化中提示
                                    const btnRect = e.currentTarget.getBoundingClientRect();
                                    UIToolkit.showStatusTip(
                                        e.currentTarget,
                                        'loading',
                                        '提示詞優化中',
                                        { x: btnRect.left + btnRect.width / 2, y: btnRect.top }
                                    );

                                    result = await APIService.llmExpandPromptStream(
                                        inputValue,
                                        request_id,
                                        (chunk) => {
                                            // 流式回撥：實時更新輸入框內容
                                            streamContent += chunk;
                                            // 使用 setInputValue 更新輸入框（不觸發事件，避免頻繁抖動）
                                            setInputValue(widget, streamContent, { silent: true });
                                        }
                                    );
                                } else {
                                    // 顯示阻塞式優化中提示
                                    const btnRect = e.currentTarget.getBoundingClientRect();
                                    UIToolkit.showStatusTip(
                                        e.currentTarget,
                                        'loading',
                                        '提示詞優化中',
                                        { x: btnRect.left + btnRect.width / 2, y: btnRect.top }
                                    );

                                    result = await APIService.llmExpandPrompt(inputValue, request_id);
                                }

                                // 流式完成後，取得最終內容
                                const finalContent = streamContent || result?.data?.expanded || '';

                                if (result && result.success && finalContent) {
                                    // 最終更新（觸發事件和高亮）
                                    this.updateInputWithHighlight(widget, finalContent);

                                    // 新增擴寫結果到歷史記錄（只記錄最終結果）
                                    HistoryCacheService.addHistory({
                                        workflow_id: widget.nodeInfo?.workflow_id || '',
                                        node_id: widget.nodeId,
                                        input_id: widget.inputId,
                                        content: finalContent,
                                        operation_type: 'expand',
                                        request_id: request_id,
                                        timestamp: Date.now()
                                    });

                                    // 重置撤銷狀態
                                    HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, finalContent);

                                    // 更新按鈕狀態
                                    UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);

                                    return {
                                        success: true,
                                        useCache: false,
                                        tipType: 'success',
                                        tipMessage: '提示詞優化完成'
                                    };
                                } else {
                                    // 不在這裡顯示錯誤提示，直接丟擲錯誤讓 handleAsyncButtonOperation 處理
                                    throw new Error(result?.error || '擴寫失敗');
                                }
                            } catch (error) {
                                // 不在這裡顯示錯誤提示，直接丟擲錯誤讓 handleAsyncButtonOperation 處理
                                throw error;
                            }
                        }
                    );
                },
                visible: !isNoteNode && FEATURES.expand, // Note節點不顯示此按鈕
                // 新增右鍵選單設定
                contextMenu: async (widget) => {
                    // 取得服務列表和目前啟用狀態
                    let services = [];
                    let currentLLMService = null;
                    let currentLLMModel = null;

                    // 取得擴寫規則
                    let activePromptId = null;
                    let expandPrompts = [];

                    try {
                        // 取得服務列表
                        const servicesResp = await fetch(APIService.getApiUrl('/services'));
                        if (servicesResp.ok) {
                            const servicesData = await servicesResp.json();
                            if (servicesData.success) {
                                services = servicesData.services || [];
                            }
                        }

                        // 取得目前啟用的LLM服務和模型
                        const llmResp = await fetch(APIService.getApiUrl('/config/llm'));
                        if (llmResp.ok) {
                            const llmConfig = await llmResp.json();
                            currentLLMService = llmConfig.provider || null;
                            currentLLMModel = llmConfig.model || null;
                        }

                        // 取得擴寫規則
                        const response = await fetch(APIService.getApiUrl('/config/system_prompts'));
                        if (response.ok) {
                            const data = await response.json();
                            activePromptId = data.active_prompts?.expand || null;

                            if (data.expand_prompts) {
                                const originalOrder = Object.keys(data.expand_prompts);
                                originalOrder.forEach(key => {
                                    const prompt = data.expand_prompts[key];
                                    const showIn = prompt.showIn || ['frontend', 'node'];

                                    // 僅當設定包含 'frontend' 時才在前端選單顯示
                                    if (showIn.includes('frontend')) {
                                        expandPrompts.push({
                                            id: key,
                                            name: prompt.name || key,
                                            category: prompt.category || '',
                                            content: prompt.content,
                                            showIn: showIn,
                                            isActive: key === activePromptId
                                        });
                                    }
                                });
                                expandPrompts.sort((a, b) =>
                                    originalOrder.indexOf(a.id) - originalOrder.indexOf(b.id)
                                );
                            }
                        }
                    } catch (error) {
                        logger.error(`取得提示詞優化設定失敗: ${error.message}`);
                    }

                    // 建立服務選單（只顯示有 LLM 模型的服務）
                    const serviceMenuItems = services
                        .filter(service => service.llm_models && service.llm_models.length > 0)
                        .map(service => {
                            const isCurrentService = currentLLMService === service.id;

                            // 建立模型子選單
                            const modelChildren = (service.llm_models || []).map(model => {
                                const isCurrentModel = isCurrentService && currentLLMModel === model.name;
                                return {
                                    label: model.display_name || model.name,
                                    icon: `<span class="pi ${isCurrentModel ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                                    onClick: async (context) => {
                                        try {
                                            const res = await fetch(APIService.getApiUrl('/services/current'), {
                                                method: 'POST',
                                                headers: { 'Content-Type': 'application/json' },
                                                body: JSON.stringify({ service_type: 'llm', service_id: service.id, model_name: model.name })
                                            });
                                            if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                            const modelLabel = model.display_name || model.name;
                                            UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name} - ${modelLabel}`);
                                            logger.log(`提示詞優化服務切換 | 服務: ${service.name} | 模型: ${modelLabel}`);
                                        } catch (err) {
                                            logger.error(`切換提示詞優化模型失敗: ${err.message}`);
                                            UIToolkit.showStatusTip(context.buttonElement, 'error', `切換失敗: ${err.message}`);
                                        }
                                    }
                                };
                            });

                            return {
                                label: service.name || service.id,
                                icon: `<span class="pi ${isCurrentService ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                                onClick: async (context) => {
                                    try {
                                        const res = await fetch(APIService.getApiUrl('/services/current'), {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ service_type: 'llm', service_id: service.id })
                                        });
                                        if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                        UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name}`);
                                        logger.log(`提示詞優化服務切換 | 服務: ${service.name}`);
                                    } catch (err) {
                                        logger.error(`切換提示詞優化服務失敗: ${err.message}`);
                                        UIToolkit.showStatusTip(context.buttonElement, 'error', `切換失敗: ${err.message}`);
                                    }
                                },
                                children: modelChildren.length > 0 ? modelChildren : undefined
                            };
                        });

                    // ---建立規則選單項（支援分類分組）---
                    const ruleMenuItems = [];

                    // 輔助函式：建立單個規則選單項
                    const createRuleMenuItem = (prompt) => ({
                        label: prompt.name,
                        icon: `<span class="pi ${prompt.isActive ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                        onClick: async (context) => {
                            logger.log(`右鍵選單 | 動作: 切換提示詞優化 | ID: ${prompt.id}`);
                            try {
                                const response = await fetch(APIService.getApiUrl('/config/active_prompt'), {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ type: 'expand', prompt_id: prompt.id })
                                });
                                if (response.ok) {
                                    UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${prompt.name}`);
                                } else {
                                    throw new Error(`伺服器返回錯誤: ${response.status}`);
                                }
                            } catch (error) {
                                logger.error(`切換提示詞優化失敗: ${error.message}`);
                                UIToolkit.showStatusTip(context.buttonElement, 'error', `切換失敗: ${error.message}`);
                            }
                        }
                    });

                    // 按分類分組規則
                    const uncategorizedPrompts = expandPrompts.filter(p => !p.category);
                    const categorizedPrompts = expandPrompts.filter(p => p.category);

                    // 收集所有分類並排序
                    const categories = [...new Set(categorizedPrompts.map(p => p.category))].sort();

                    // 新增無分類的規則（放在頂層）
                    uncategorizedPrompts.forEach(prompt => {
                        ruleMenuItems.push(createRuleMenuItem(prompt));
                    });

                    // 新增分類分組（每個分類作為二級選單）
                    categories.forEach(category => {
                        const promptsInCategory = categorizedPrompts.filter(p => p.category === category);
                        const hasActivePrompt = promptsInCategory.some(p => p.isActive);

                        ruleMenuItems.push({
                            label: category,
                            icon: `<span class="pi ${hasActivePrompt ? 'pi-folder-open' : 'pi-folder'}"></span>`,
                            submenuAlign: 'center',
                            children: promptsInCategory.map(prompt => createRuleMenuItem(prompt))
                        });
                    });


                    // 新增規則管理選項
                    ruleMenuItems.push({ type: 'separator' });
                    ruleMenuItems.push({
                        label: '規則管理',
                        icon: '<span class="pi pi-pen-to-square"></span>',
                        onClick: () => {
                            rulesConfigManager.showRulesConfigModal();
                        }
                    });

                    return [
                        ...ruleMenuItems,
                        // { type: 'separator' },
                        {
                            label: "選擇服務",
                            icon: '<span class="pi pi-sparkles"></span>',
                            submenuAlign: 'bottom',
                            children: serviceMenuItems
                        }
                    ];
                }
            },
            {
                id: 'library',
                title: '加入 Prompt Library',
                icon: 'icon-library',
                onClick: async (e, widget) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const button = e.currentTarget;
                    if (button.disabled) return;

                    const prompt = getInputValue(widget)?.trim();
                    if (!prompt) {
                        UIToolkit.showStatusTip(button, 'warn', '沒有可加入的 prompt');
                        return;
                    }

                    button.disabled = true;
                    const savingDialog = showLibrarySavingDialog();
                    try {
                        let llmConfig = {};
                        try {
                            const response = await fetch(APIService.getApiUrl('/config/llm'));
                            if (response.ok) llmConfig = await response.json();
                        } catch {
                            llmConfig = {};
                        }
                        const provider = llmConfig.provider === 'ollama' ? 'ollama' : 'openai';
                        const mode = detectMode();
                        const type = mode.startsWith('h3_') ? 'video' : 'image';
                        const response = await fetch('/prompt-chat/library', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                type,
                                title: '',
                                english_prompt: prompt,
                                tags: [],
                                vector: true,
                                workflow_id: '',
                                workflow_hash_input: '',
                                workflow_json: '',
                                asset: null,
                                llm: {
                                    provider,
                                    base_url: llmConfig.base_url || '',
                                    api_key: llmConfig.api_key || '',
                                    model: llmConfig.model || '',
                                },
                                embedding_base_url: provider === 'ollama' ? (llmConfig.base_url || '') : '',
                                embedding_model: 'bge-m3:latest',
                            }),
                        });
                        const data = await response.json().catch(() => ({}));
                        if (!response.ok || data.error) {
                            throw new Error(data.error || `HTTP ${response.status}`);
                        }
                        UIToolkit.showStatusTip(button, 'success', '已加入 Prompt Library');
                    } catch (error) {
                        logger.error(`加入 Prompt Library 失敗: ${error.message}`);
                        UIToolkit.showStatusTip(button, 'error', `加入失敗: ${error.message}`);
                    } finally {
                        savingDialog.close();
                        button.disabled = false;
                    }
                },
                visible: !isNoteNode
            },
            {
                id: 'translate',
                title: '翻譯',
                icon: 'icon-translate',
                onClick: async (e, widget) => {
                    logger.debug('按鈕點選 | 動作: 翻譯');
                    const promptTarget = isPromptNodeWidget(widget);
                    const sessionKey = widget.widgetKey || `${widget.nodeId}_${widget.inputId}`;

                    if (promptTarget) {
                        const existing = translationSessions.get(sessionKey);
                        if (existing) {
                            const currentValue = getInputValue(widget);
                            if (existing.busy || existing.original === currentValue) {
                                existing.dialog?.show();
                                return;
                            }
                            existing.dialog?.dispose();
                            translationSessions.delete(sessionKey);
                        }
                    }

                    // 如果按鈕處於 processing 狀態且被點選，直接返回，
                    // 讓UIToolkit中的取消邏輯接管
                    if (e.currentTarget.classList.contains('button-processing')) {
                        return;
                    }

                    await UIToolkit.handleAsyncButtonOperation(
                        widget,
                        'translate',
                        e.currentTarget,
                        async (notifyCancelReady) => {
                            try {
                                // --- Markdown LiteGraph 模式處理 ---
                                // 增強判斷邏輯：除了檢查nodeType，也檢查DOM類名
                                const hasMarkdownClass = widget.inputEl?.classList?.contains('comfy-markdown');
                                const isMarkdownLiteGraph = (widget.nodeInfo?.nodeType === 'MarkdownNote' || hasMarkdownClass) &&
                                    widget.nodeInfo?.isVueMode !== true;

                                logger.debug(`[翻譯除錯] Markdown檢測: ${isMarkdownLiteGraph} (Type: ${widget.nodeInfo?.nodeType}, HasClass: ${hasMarkdownClass})`);

                                // 取得輸入值 - 根據模式決定是否取得HTML
                                const inputValue = getInputValue(widget, { html: isMarkdownLiteGraph });

                                if (!inputValue || inputValue.trim() === '') {
                                    throw new Error('請輸入要翻譯的內容');
                                }

                                let contentToTranslate = inputValue;
                                let mdData = null;

                                if (isMarkdownLiteGraph) {
                                    mdData = MarkdownNoteTranslate.protectAndExtract(inputValue);
                                    if (mdData.texts && mdData.texts.length > 0) {
                                        contentToTranslate = mdData.texts.join('\n');
                                    } else {
                                        // 如果提取後沒有文字（只有標籤/程式碼），則認為空或者無需翻譯
                                        if (!contentToTranslate || contentToTranslate.trim() === '') {
                                            // 保持原樣或丟擲錯誤，這裡選擇丟擲提示
                                            throw new Error('沒有檢測到可翻譯的內容');
                                        }
                                        // 如果原內容有東西但提取為空，可能全是程式碼塊，保留原內容作為待翻譯（實際上API可能跳過）
                                        // 或者這裡 contentToTranslate 為 inputValue ?
                                        // 不，protectAndExtract 沒提取到，說明不該翻譯。
                                        // 但為了流程繼續，如果不拋錯，我們假設 contentToTranslate 為空導致後續報錯
                                    }
                                }

                                if (!contentToTranslate || contentToTranslate.trim() === '') {
                                    throw new Error('請輸入要翻譯的內容');
                                }

                                const isPromptTarget = isPromptNodeWidget(widget);
                                const langResult = PromptFormatter.detectLanguage(contentToTranslate);
                                const targetLang = langResult.to === 'zh' ? 'zh-TW' : langResult.to;
                                const canUseCache = FEATURES.useTranslateCache && !isPromptTarget && targetLang !== 'zh-TW';

                                let translationRequestId = null;
                                let activePromptRequestId = null;
                                let promptDialog = null;
                                const sessionKey = widget.widgetKey || `${widget.nodeId}_${widget.inputId}`;
                                const targetLabel = `${widget.nodeInfo?.nodeType || ""} / ${widget.inputId || ""}`;
                                let translationSystemPrompt = null;
                                if (isPromptTarget) {
                                    const mode = detectMode();
                                    const context = {
                                        mode,
                                        target: { label: targetLabel },
                                        lastPrompt: contentToTranslate,
                                        conditions: "",
                                    };
                                    translationSystemPrompt = targetLang === "zh-TW"
                                        ? extractionPrompt(context)
                                        : translationSystemPrompt(context);
                                }

                                const openPromptDialog = () => {
                                    if (promptDialog || !isPromptTarget) return;
                                    const applyText = (text) => {
                                        HistoryCacheService.addHistory({
                                            workflow_id: widget.nodeInfo?.workflow_id || '',
                                            node_id: widget.nodeId,
                                            input_id: widget.inputId,
                                            content: text,
                                            operation_type: 'translate',
                                            request_id: translationRequestId,
                                            timestamp: Date.now()
                                        });
                                        this.updateInputWithHighlight(widget, text, { html: false });
                                        HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, text);
                                        UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
                                    };

                                    promptDialog = showPromptTranslationDialog({
                                        original: contentToTranslate,
                                        translated: "",
                                        targetLabel,
                                        getCurrentTargetValue: () => getInputValue(widget),
                                        onApply: (text, kind) => {
                                            applyText(text, kind);
                                            translationSessions.delete(sessionKey);
                                        },
                                        onRequestStart: (requestId) => {
                                            activePromptRequestId = requestId;
                                            notifyCancelReady(requestId);
                                        },
                                    });
                                    if (promptDialog) {
                                        translationSessions.set(sessionKey, {
                                            original: contentToTranslate,
                                            busy: true,
                                            dialog: promptDialog,
                                        });
                                    }
                                };

                                if (isPromptTarget) openPromptDialog();

                                // 顯示翻譯中提示
                                const btnRect = e.currentTarget.getBoundingClientRect();
                                UIToolkit.showStatusTip(
                                    e.currentTarget,
                                    'loading',
                                    '翻譯中',
                                    { x: btnRect.left + btnRect.width / 2, y: btnRect.top }
                                );

                                // 1. 查詢快取
                                let cacheResult = null;
                                if (canUseCache) {
                                    cacheResult = TranslateCacheService.queryTranslateCache(contentToTranslate);
                                }

                                if (cacheResult) {
                                    let rawResultText = '';
                                    let tipMessage = '';
                                    let useCache = true;

                                    // 根據快取匹配型別處理
                                    if (cacheResult.type === 'source') {
                                        // 命中原文，返回譯文
                                        rawResultText = cacheResult.translatedText;
                                        tipMessage = '譯文';
                                    } else if (cacheResult.type === 'translated') {
                                        // 命中譯文，返回原文
                                        rawResultText = cacheResult.sourceText;
                                        tipMessage = '原文';
                                    }

                                    // 處理 Markdown 格式還原
                                    let finalResultText = rawResultText;
                                    if (isMarkdownLiteGraph && mdData) {
                                        const translatedSegments = rawResultText.split('\n');
                                        finalResultText = MarkdownNoteTranslate.restoreWithTranslations(mdData.placeholderHTML, mdData.placeholders, translatedSegments);
                                    }

                                    // 更新輸入框內容並新增高亮效果
                                    this.updateInputWithHighlight(widget, finalResultText, { html: isMarkdownLiteGraph });

                                    // 新增翻譯結果到歷史記錄
                                    HistoryCacheService.addHistory({
                                        workflow_id: widget.nodeInfo?.workflow_id || '',
                                        node_id: widget.nodeId,
                                        input_id: widget.inputId,
                                        content: finalResultText,
                                        operation_type: 'translate',
                                        timestamp: Date.now()
                                    });

                                    // 重置撤銷狀態
                                    HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, finalResultText);

                                    // 更新按鈕狀態
                                    UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);

                                    return {
                                        success: true,
                                        useCache: useCache,
                                        tipType: 'info',
                                        tipMessage: tipMessage,
                                        buttonElement: e.currentTarget // 傳遞按鈕元素
                                    };
                                }

                                // 快取未命中，使用API翻譯

                                // 生成唯一request_id
                                const request_id = APIService.generateRequestId('trans', null, widget.nodeId);

                                // 通知UI可以準備取消操作了
                                notifyCancelReady(request_id);

                                // 取得翻譯服務設定
                                let result;
                                let streamContent = '';  // 用於流式收集內容
                                let promptTranslationBusy = false;
                                if (isPromptTarget && promptDialog) {
                                    beginGlobalQuery();
                                    promptTranslationBusy = true;
                                }
                                try {
                                    if (isPromptTarget) {
                                        // Prompt node：先取得完整譯文，再開預覽 Dialog
                                        result = await APIService.llmTranslate(
                                            contentToTranslate,
                                            langResult.from,
                                            targetLang,
                                            request_id,
                                            false,
                                            translationSystemPrompt
                                        );
                                    } else if (FEATURES.enableStreaming !== false) {
                                        // ---流式輸出：LLM翻譯使用流式 API---
                                        result = await APIService.llmTranslateStream(
                                            contentToTranslate,
                                            langResult.from,
                                            targetLang,
                                            request_id,
                                            (chunk) => {
                                                // 流式回撥：實時更新輸入框內容
                                                streamContent += chunk;
                                                // 使用 silent 模式更新，避免頻繁觸發事件
                                                setInputValue(widget, streamContent, { silent: true, html: isMarkdownLiteGraph });
                                            },
                                            translationSystemPrompt
                                        );
                                    } else {
                                        // ---阻塞輸出：LLM翻譯使用普通 API---
                                        result = await APIService.llmTranslate(
                                            contentToTranslate,
                                            langResult.from,
                                            targetLang,
                                            request_id
                                        );
                                    }

                                    if (!result) {
                                        throw new Error('翻譯服務返回空結果');
                                    }
                                } catch (error) {
                                    if (promptTranslationBusy) {
                                        endGlobalQuery();
                                        promptTranslationBusy = false;
                                    }
                                    if (promptDialog) {
                                        promptDialog.dispose();
                                        promptDialog = null;
                                    }
                                    translationSessions.delete(sessionKey);
                                    logger.error(`翻譯失敗 | 錯誤:${error.message}`);
                                    if (String(error.message).includes('取消')) {
                                        return { success: false, cancelled: true, error: '翻譯已取消' };
                                    }
                                    throw new Error(`翻譯失敗: ${error.message}`);
                                }

                                if (result.success) {
                                    // 格式化翻譯結果（優先使用流式收集的內容，否則使用API返回的內容）
                                    const rawTranslated = streamContent || result.data?.translated || '';
                                    const formattedText = PromptFormatter.formatTranslatedText(rawTranslated);

                                    // 處理 Markdown 格式還原
                                    let finalResultText = formattedText;
                                    if (isMarkdownLiteGraph && mdData) {
                                        const translatedSegments = formattedText.split('\n');
                                        finalResultText = MarkdownNoteTranslate.restoreWithTranslations(mdData.placeholderHTML, mdData.placeholders, translatedSegments);
                                    }

                                    if (isPromptTarget) {
                                        promptDialog?.setTranslation(formattedText);
                                        if (promptDialog) {
                                            // 翻譯完成後才開始 Chat；先 begin chat，再結束 translation，
                                            // 讓全域 spinner 不會在兩個 query 間閃一下。
                                            const chatPromise = promptDialog.startChat();
                                            if (promptTranslationBusy) {
                                                endGlobalQuery();
                                                promptTranslationBusy = false;
                                            }
                                            chatPromise?.then(() => {
                                                const session = translationSessions.get(sessionKey);
                                                if (session) session.busy = false;
                                            });
                                        } else if (promptTranslationBusy) {
                                            endGlobalQuery();
                                            promptTranslationBusy = false;
                                        }
                                        return {
                                            success: true,
                                            useCache: false,
                                            tipType: 'success',
                                            tipMessage: '翻譯完成'
                                        };
                                    }

                                    // 新增翻譯結果到歷史記錄
                                    HistoryCacheService.addHistory({
                                        workflow_id: widget.nodeInfo?.workflow_id || '',
                                        node_id: widget.nodeId,
                                        input_id: widget.inputId,
                                        content: finalResultText,
                                        operation_type: 'translate',
                                        request_id: request_id,
                                        timestamp: Date.now()
                                    });

                                    // 更新輸入框內容並新增高亮效果
                                    this.updateInputWithHighlight(widget, finalResultText, { html: isMarkdownLiteGraph });

                                    // 重置撤銷狀態
                                    HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, finalResultText);

                                    // 更新按鈕狀態
                                    UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);

                                    // 只有開啟快取時才寫入快取 (使用提取文字和翻譯後的片段文字，以便下次能複用)
                                    if (canUseCache) {
                                        // 檢查是否是混合語言
                                        const isMixedLang = PromptFormatter.isMixedChineseEnglish(contentToTranslate);

                                        // 只有當不是混合語言，或者使用者允許快取混合語言時才寫入快取
                                        if (!isMixedLang || FEATURES.cacheMixedLangTranslation) {
                                            TranslateCacheService.addTranslateCache(contentToTranslate, formattedText);
                                        } else {
                                            logger.debug(`翻譯快取 | 跳過:混合語言內容`);
                                        }
                                    }

                                    return {
                                        success: true,
                                        useCache: false,
                                        tipType: 'success',
                                        tipMessage: '翻譯完成'
                                    };
                                } else {
                                    // 不在這裡顯示錯誤提示，直接丟擲錯誤讓 handleAsyncButtonOperation 處理
                                    throw new Error(result.error);
                                }
                            } catch (error) {
                                // 不在這裡顯示錯誤提示，直接丟擲錯誤讓 handleAsyncButtonOperation 處理
                                throw error;
                            }
                        },
                        promptTarget ? { allowCancel: false } : undefined
                    );
                },
                visible: FEATURES.translate, // Note節點只顯示此按鈕
                // 新增右鍵選單設定
                contextMenu: async (widget) => {
                    const useTranslateCache = app.ui.settings.getSettingValue("PromptAssistant.Features.UseTranslateCache");

                    // 取得所有服務列表和目前啟用狀態
                    let services = [];
                    let currentTranslateService = null;
                    let currentTranslateModel = null;

                    try {
                        // 取得服務列表
                        const servicesResp = await fetch(APIService.getApiUrl('/services'));
                        if (servicesResp.ok) {
                            const servicesData = await servicesResp.json();
                            if (servicesData.success) {
                                services = servicesData.services || [];
                            }
                        }

                        // 取得目前啟用的翻譯服務和模型
                        const translateResp = await fetch(APIService.getApiUrl('/config/translate'));
                        if (translateResp.ok) {
                            const translateConfig = await translateResp.json();
                            currentTranslateService = translateConfig.provider || null;
                            currentTranslateModel = translateConfig.model || null;
                        }
                    } catch (e) {
                        logger.error(`取得服務列表失敗: ${e.message}`);
                    }

                    // 建立服務選單項
                    const serviceMenuItems = [];

                    // 動態新增 LLM 服務
                    const otherServiceMenuItems = services
                        .filter(service => service.llm_models && service.llm_models.length > 0)
                        .map(service => {
                            const isCurrentService = currentTranslateService === service.id;

                            // 建立模型子選單
                            const modelChildren = (service.llm_models || []).map(model => {
                                const isCurrentModel = isCurrentService && currentTranslateModel === model.name;
                                return {
                                    label: model.display_name || model.name,
                                    icon: `<span class="pi ${isCurrentModel ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                                    onClick: async (context) => {
                                        try {
                                            const res = await fetch(APIService.getApiUrl('/services/current'), {
                                                method: 'POST',
                                                headers: { 'Content-Type': 'application/json' },
                                                body: JSON.stringify({ service_type: 'translate', service_id: service.id, model_name: model.name })
                                            });
                                            if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                            const modelLabel = model.display_name || model.name;
                                            UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name} - ${modelLabel}`);
                                            logger.log(`翻譯服務切換 | 服務: ${service.name} | 模型: ${modelLabel}`);

                                            // 派發全域性事件通知其他元件同步
                                            window.dispatchEvent(new CustomEvent('pa-service-changed', {
                                                detail: { service_type: 'translate', service_id: service.id, model_name: model.name }
                                            }));
                                        } catch (err) {
                                            logger.error(`切換翻譯模型失敗: ${err.message}`);
                                            UIToolkit.showStatusTip(context.buttonElement, 'error', `切換失敗: ${err.message}`);
                                        }
                                    }
                                };
                            });

                            return {
                                label: service.name || service.id,
                                icon: `<span class="pi ${isCurrentService ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                                onClick: async (context) => {
                                    try {
                                        const res = await fetch(APIService.getApiUrl('/services/current'), {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ service_type: 'translate', service_id: service.id })
                                        });
                                        if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                        UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name}`);
                                        logger.log(`翻譯服務切換 | 服務: ${service.name}`);

                                        // 派發全域性事件通知其他元件同步
                                        window.dispatchEvent(new CustomEvent('pa-service-changed', {
                                            detail: { service_type: 'translate', service_id: service.id }
                                        }));
                                    } catch (err) {
                                        logger.error(`切換翻譯服務失敗: ${err.message}`);
                                        UIToolkit.showStatusTip(context.buttonElement, 'error', `切換失敗: ${err.message}`);
                                    }
                                },
                                children: modelChildren.length > 0 ? modelChildren : undefined
                            };
                        });

                    // 將其他服務新增到serviceMenuItems
                    serviceMenuItems.push(...otherServiceMenuItems);

                    return [
                        {
                            label: "選擇服務",
                            icon: '<span class="pi pi-sparkles"></span>',
                            children: serviceMenuItems
                        },
                        { type: 'separator' },
                        {
                            label: "翻譯快取",
                            icon: `<span class="pi ${useTranslateCache ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                            onClick: (context) => {
                                const newStatus = !useTranslateCache;
                                app.ui.settings.setSettingValue("PromptAssistant.Features.UseTranslateCache", newStatus);
                                const statusText = newStatus ? '已開啟' : '已關閉';
                                logger.log(`右鍵選單 | 動作: 切換翻譯快取 | 狀態: ${statusText}`);
                                UIToolkit.showStatusTip(context.buttonElement, 'success', `翻譯快取${statusText}`);
                            }
                        }
                    ];
                }
            },
        ];

        // 記錄新增的按鈕
        let historyButtons = [];
        let otherButtons = [];
        let divider = null;

        // ---Add buttons to AssistantContainer---
        for (const config of buttonConfigs) {
            if (config.type === 'divider') {
                // Check visibility for divider
                if (config.visible === false) continue;

                const divider = document.createElement('div');
                divider.className = 'prompt-assistant-divider';
                // Add divider to container
                widget.container.addButton(divider, config.id || `divider_${Date.now()}`);
                // Save reference if needed
                if (config.id) widget.buttons[config.id] = divider;
                continue;
            }

            // Check visibility
            if (config.visible === false) continue;

            // Create button using existing helper
            // Note: addButtonWithIcon returns the button element and saves it to widget.buttons
            const button = this.addButtonWithIcon(widget, config);
            if (!button) continue;

            // Set initial state
            if (config.initialState) {
                Object.entries(config.initialState).forEach(([stateType, value]) => {
                    UIToolkit.setButtonState(widget, config.id, stateType, value);
                });
            }

            // Add to container
            widget.container.addButton(button, config.id);
        }


    }

    /**
     * 新增帶圖示的按鈕
     */
    addButtonWithIcon(widget, config) {
        if (!widget?.element || !widget?.innerContent) return null;

        const { id, title, icon, onClick, contextMenu } = config;

        // 建立按鈕
        const button = document.createElement('button');
        button.className = 'prompt-assistant-button';
        button.title = title || '';
        button.dataset.id = id || `btn_${Date.now()}`;

        // 新增圖示 - 使用UIToolkit的SVG圖示方法
        if (icon) {
            UIToolkit.addIconToButton(button, icon, title || '');
        }

        // 新增事件
        if (typeof onClick === 'function') {
            button.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();

                // 如果按鈕被停用，不執行操作
                if (button.classList.contains('button-disabled')) {
                    return;
                }

                // 執行點選回撥
                onClick(e, widget);
            });
        }

        // 新增右鍵選單（如果有）
        if (contextMenu && typeof contextMenu === 'function') {
            this._setupButtonContextMenu(button, contextMenu, widget);
        }

        // 儲存引用
        if (id) {
            widget.buttons[id] = button;
        }

        return button;
    }

    /**
     * 檢測輸入框是否有捲軸
     * @param {HTMLElement} inputEl - 輸入框元素
     * @returns {boolean} 是否有垂直捲軸
     */
    _detectScrollbar(inputEl) {
        if (!inputEl || inputEl.tagName !== 'TEXTAREA') {
            return false;
        }

        try {
            // 檢查垂直捲軸：scrollHeight > clientHeight
            const hasVerticalScrollbar = inputEl.scrollHeight > inputEl.clientHeight;
            // 日誌簡化：詳細捲軸檢測日誌移至 _adjustPositionForScrollbar，並僅在狀態變更時輸出
            return hasVerticalScrollbar;
        } catch (error) {
            logger.error(`[捲軸檢測] 檢測失敗 | 錯誤: ${error.message}`);
            return false;
        }
    }

    /**
     * 根據捲軸狀態調整小助手位置
     * @param {Object} widget - 小助手例項
     * @param {HTMLElement} inputEl - 輸入框元素
     * @param {Boolean} forceUpdate - 是否強制更新（用於初始化）
     */
    _adjustPositionForScrollbar(widget, inputEl, forceUpdate = false) {
        if (!widget?.element || !inputEl) return;

        const hasScrollbar = this._detectScrollbar(inputEl);
        const containerDiv = widget.element;

        // 僅在捲軸狀態發生變化時更新位置（除非強制更新）
        const prevState = containerDiv.dataset.hasScrollbar === 'true';
        if (!forceUpdate && prevState === hasScrollbar) {
            return; // 狀態未變，不做任何操作
        }

        // 【關鍵修復】在位置/佈局調整前，顯式移除輸入框的高亮狀態
        // 防止瀏覽器在重排（Relayout）過程中產生動畫殘留
        UIToolkit.removeHighlight(inputEl);

        containerDiv.dataset.hasScrollbar = String(hasScrollbar);

        // 有捲軸時向左偏移，避開捲軸
        const rightOffset = hasScrollbar ? '16px' : '4px';
        containerDiv.style.right = rightOffset;
    }

    /**
     * 設定UI位置
     * 支援 Vue node2.0 和 litegraph.js 兩種渲染模式
     * @param {Function} onComplete - 定位完成回撥，接收boolean引數，true表示成功，false表示失敗
     */
    _setupUIPosition(widget, inputEl, containerDiv, canvasContainerRect, inputWidget, onComplete) {


        // 清理函式列表
        widget._eventCleanupFunctions = widget._eventCleanupFunctions || [];

        // 【關鍵修復】直接使用 widget.node 而不是透過 app.graph.getNodeById 查詢
        // 因為進入子圖後 app.graph 已經切換到子圖的 graph，無法找到主畫布節點
        const node = widget.node;
        if (!node) {
            logger.debug(`[定位] widget.node 不存在 | ID: ${widget.nodeId}`);
            if (onComplete) onComplete(false);
            return;
        }


        // 使用真實的 inputWidget，用於適配 Subgraph 的 PromotedWidgetView 解包
        const widgetObj = inputWidget || {
            inputEl: inputEl,
            element: inputEl,
            name: widget.inputId,
            id: widget.inputId
        };

        // 使用 NodeMountService 進行帶重試的容器查詢
        // Vue mode下需要更多重試次數和更長間隔
        const isVueMode = typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true;
        nodeMountService.findMountContainerWithRetry(node, widgetObj, {
            maxRetries: isVueMode ? 5 : 3,
            retryInterval: isVueMode ? 800 : 500
        }).then(containerInfo => {
            if (!containerInfo) {
                // logger.debug(`[定位] 容器查詢失敗 | 節點ID: ${widget.nodeId}`);
                if (onComplete) onComplete(false);
                return;
            }

            // 根據渲染模式應用不同的定位策略
            if (containerInfo.mode === RENDER_MODE.VUE_NODES) {
                this._applyVueNodesPositioning(widget, containerDiv, containerInfo);
            } else {
                this._applyLitegraphPositioning(widget, containerDiv, containerInfo);
            }

            // 儲存渲染模式到widget，用於後續調整
            widget._renderMode = containerInfo.mode;

            // 觸發迴流確保樣式生效
            void containerDiv.offsetWidth;

            // 最終成功日誌保持精簡
            logger.debug(`[定位] 成功 | ID: ${widget.nodeId} | 模式: ${containerInfo.mode} | 錨點: ${widget.container?.anchorPosition}`);
            if (onComplete) onComplete(true);

        }).catch(error => {
            logger.error(`[定位] 異常 | 節點ID: ${widget.nodeId} | 錯誤: ${error.message}`);
            if (onComplete) onComplete(false);
        });
    }

    /**
     * Vue node2.0 模式下的定位邏輯
     */
    _applyVueNodesPositioning(widget, containerDiv, containerInfo) {
        let { container, textarea, nodeContainer, isNoteNode } = containerInfo;

        // 【特殊處理】Note節點在Vue mode下可能需要二次查詢textarea
        if (!textarea && isNoteNode && nodeContainer) {
            const textareas = nodeContainer.querySelectorAll('textarea');
            if (textareas.length > 0) {
                textarea = textareas[0];
                container = textarea.parentElement;
            } else {
                logger.warn(`[Vue定位] Note節點仍未找到textarea | 節點ID: ${widget.nodeId}`);
            }
        }

        // 定期更新輸入框引用及事件繫結
        if (textarea && textarea !== widget.inputEl) {
            widget.inputEl = textarea;
            widget.text_element = textarea;
            if (window.PromptAssistantInputWidgetMap && window.PromptAssistantInputWidgetMap[widget.widgetKey]) {
                window.PromptAssistantInputWidgetMap[widget.widgetKey].inputEl = textarea;
            }

            if (!textarea._promptAssistantBound) {
                textarea._promptAssistantBound = true;
                widget._eventCleanupFunctions = widget._eventCleanupFunctions || [];

                widget._eventCleanupFunctions.push(EventManager.addDOMListener(textarea, 'blur', async () => {
                    HistoryCacheService.addHistory({
                        workflow_id: widget.nodeInfo?.workflow_id || '',
                        node_id: widget.nodeId,
                        input_id: widget.inputId,
                        content: textarea.value,
                        operation_type: 'input',
                        timestamp: Date.now()
                    });
                    HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, textarea.value);
                    UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
                }));

                widget._eventCleanupFunctions.push(EventManager.addDOMListener(textarea, 'input', () => {
                    UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
                    this._adjustPositionForScrollbar(widget, textarea);
                }));

                if (window.ResizeObserver) {
                    const resizeObserver = new ResizeObserver(() => {
                        setTimeout(() => this._adjustPositionForScrollbar(widget, textarea), 10);
                    });
                    resizeObserver.observe(textarea);
                    widget._eventCleanupFunctions.push(() => resizeObserver.disconnect());
                }

                if (!widget._undoStateInitialized) {
                    HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, textarea.value);
                    widget._undoStateInitialized = true;
                }
            }
            UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
        }

        // 防重複掛載檢查
        if (textarea && textarea._promptAssistantMounted && textarea._promptAssistantWidgetKey !== widget.widgetKey) {
            this._cleanupRedundantWidget(widget);
            return;
        }

        const existingAssistant = container.querySelector('.assistant-container-common');
        if (existingAssistant && !container.contains(containerDiv)) {
            this._cleanupRedundantWidget(widget);
            return;
        }

        if (textarea) {
            textarea._promptAssistantMounted = true;
            textarea._promptAssistantWidgetKey = widget.widgetKey;
        }

        containerDiv.style.position = 'absolute';
        containerDiv.style.zIndex = '10';
        if (window.getComputedStyle(container).position === 'static') {
            container.style.position = 'relative';
        }

        containerDiv.classList.add('vue-node-mode');
        if (!container.contains(containerDiv)) {
            container.appendChild(containerDiv);
        }

        if (textarea) {
            requestAnimationFrame(() => this._adjustPositionForScrollbar(widget, textarea, true));
            setTimeout(() => this._adjustPositionForScrollbar(widget, textarea, true), 150);
        }
    }

    /**
     * 清理冗餘的 Widget 例項（當由於併發原因導致重複建立時）
     * @private
     */
    _cleanupRedundantWidget(widget) {
        if (widget.widgetKey && PromptAssistant.instances.has(widget.widgetKey)) {
            PromptAssistant.instances.delete(widget.widgetKey);
        }
        if (widget.container) {
            widget.container.destroy();
        }
    }

    /**
     * litegraph.js 模式下的定位邏輯
     * 【修復】新增後備事件繫結邏輯，與 Vue mode 保持一致
     */
    _applyLitegraphPositioning(widget, containerDiv, containerInfo) {
        const { container: domWidgetContainer, textarea } = containerInfo;

        // 【關鍵修復】確保 inputEl 引用正確
        if (textarea && textarea !== widget.inputEl) {
            widget.inputEl = textarea;
            widget.text_element = textarea;

            // 更新全域性輸入框對映
            if (window.PromptAssistantInputWidgetMap && window.PromptAssistantInputWidgetMap[widget.widgetKey]) {
                window.PromptAssistantInputWidgetMap[widget.widgetKey].inputEl = textarea;
            }

            // logger.debug(`[Litegraph定位] 更新inputEl引用 | 節點ID: ${widget.nodeId}`);
        }

        // 【關鍵修復】確保事件繫結（與 Vue mode 一致的後備邏輯）
        const inputEl = widget.inputEl || textarea;

        // 使用 widget 等級的 flag 判斷
        const isBound = widget._inputEventsBound;

        // 精簡定位開始日誌
        // logger.debug(`[_setupUIPosition] 開始定位 | 節點ID: ${widget.nodeId}`);
        // logger.debug(`[Litegraph定位] 事件繫結檢查 | 節點ID: ${widget.nodeId} | inputEl存在: ${!!inputEl} | isBound: ${isBound}`);

        // 如果沒有繫結，則繫結事件
        if (inputEl && !isBound) {
            // 如果是遺留標記，記錄日誌
            if (inputEl._promptAssistantBound) {
                logger.debug(`[Litegraph定位] 檢測到遺留標記，重新繫結 | 節點ID: ${widget.nodeId}`);
            }

            inputEl._promptAssistantBound = true;
            widget._inputEventsBound = true; // 設定標記
            widget._eventCleanupFunctions = widget._eventCleanupFunctions || [];
            // logger.debug(`[Litegraph定位] 開始繫結事件 | 節點ID: ${widget.nodeId}`);

            // 繫結blur事件用於歷史記錄
            const removeBlurListener = EventManager.addDOMListener(inputEl, 'blur', async () => {
                // logger.debug(`[Litegraph] 歷史寫入準備 | 原因：失焦事件觸發 node_id=${widget.nodeId} input_id=${widget.inputId}`);
                HistoryCacheService.addHistory({
                    workflow_id: widget.nodeInfo?.workflow_id || '',
                    node_id: widget.nodeId,
                    input_id: widget.inputId,
                    content: inputEl.value,
                    operation_type: 'input',
                    timestamp: Date.now()
                });
                // 重置撤銷狀態
                HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, inputEl.value);
                // 更新按鈕狀態
                UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
            });
            widget._eventCleanupFunctions.push(removeBlurListener);

            // 繫結input事件用於實時更新按鈕狀態
            const removeInputListener = EventManager.addDOMListener(inputEl, 'input', () => {
                UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
                this._adjustPositionForScrollbar(widget, inputEl);
            });
            widget._eventCleanupFunctions.push(removeInputListener);

            if (!widget._undoStateInitialized) {
                HistoryCacheService.initUndoState(widget.nodeId, widget.inputId, inputEl.value);
                widget._undoStateInitialized = true;
            }

            UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
            // logger.debug(`[Litegraph定位] 事件繫結完成 | 節點ID: ${widget.nodeId}`);
        } else if (inputEl && inputEl._promptAssistantBound) {
            // 已繫結，只更新按鈕狀態
            UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
        }

        // 【防重複掛載檢查】檢查 inputEl 是否已被小助手繫結
        if (inputEl && inputEl._promptAssistantMounted) {
            logger.debug(`[Litegraph定位] 跳過掛載 | 原因: inputEl 已被其他小助手繫結 | 節點ID: ${widget.nodeId}`);
            // 清理目前 widget 例項（因為無法正確掛載）
            if (widget.widgetKey && PromptAssistant.instances.has(widget.widgetKey)) {
                PromptAssistant.instances.delete(widget.widgetKey);
            }
            if (widget.container) {
                widget.container.destroy();
            }
            return;
        }

        // 【防重複掛載檢查】檢查容器內是否已存在小助手元素
        const existingAssistant = domWidgetContainer.querySelector('.assistant-container-common');
        if (existingAssistant) {
            logger.debug(`[Litegraph定位] 跳過掛載 | 原因: 容器內已存在小助手 | 節點ID: ${widget.nodeId}`);
            // 清理目前 widget 例項（因為無法正確掛載）
            if (widget.widgetKey && PromptAssistant.instances.has(widget.widgetKey)) {
                PromptAssistant.instances.delete(widget.widgetKey);
            }
            if (widget.container) {
                widget.container.destroy();
            }
            return;
        }

        // 在 inputEl 上新增掛載標記
        if (inputEl) {
            inputEl._promptAssistantMounted = true;
            inputEl._promptAssistantWidgetKey = widget.widgetKey;
        }

        // 確保 dom-widget 容器有相對定位
        const containerPosition = window.getComputedStyle(domWidgetContainer).position;
        if (containerPosition === 'static') {
            domWidgetContainer.style.position = 'relative';
        }

        // 標準模式使用絕對定位
        containerDiv.style.position = 'absolute';



        // 直接新增到dom-widget容器
        domWidgetContainer.appendChild(containerDiv);

        // 觸發迴流，確保樣式更新
        void containerDiv.offsetWidth;

        // 掛載完成後檢測並調整捲軸位置
        if (inputEl) {
            requestAnimationFrame(() => this._adjustPositionForScrollbar(widget, inputEl, true));
        }
    }

    /**
     * 清理單個例項的資源
     */
    _cleanupInstance(instance, instanceKey, skipRemove = false) {
        try {
            // 檢查例項是否有效
            if (!instance) {
                logger.debug(`例項清理 | 結果:跳過 | 例項:${instanceKey || 'unknown'} | 原因:例項不存在`);
                return;
            }

            // 標記例項為已銷燬
            instance.isDestroyed = true;

            // 1. 重置所有按鈕狀態
            if (instance.buttons) {
                Object.keys(instance.buttons).forEach(buttonId => {
                    try {
                        const button = instance.buttons[buttonId];
                        if (button) {
                            // 移除所有狀態類
                            button.classList.remove('button-active', 'button-processing', 'button-disabled');
                            // 移除所有事件監聽器
                            button.replaceWith(button.cloneNode(true));
                        }
                    } catch (err) {
                        logger.debug(`按鈕清理 | 按鈕:${buttonId} | 錯誤:${err.message}`);
                    }
                });
                // 清空按鈕引用
                instance.buttons = {};
            }

            // 2. 清理事件監聽器
            if (instance.cleanupListeners && typeof instance.cleanupListeners === 'function') {
                try {
                    instance.cleanupListeners();
                } catch (err) {
                    logger.debug(`監聽器清理 | 錯誤:${err.message}`);
                }
            }

            // 3. 清理所有儲存的事件清理函式
            if (instance._eventCleanupFunctions && Array.isArray(instance._eventCleanupFunctions)) {
                instance._eventCleanupFunctions.forEach(cleanup => {
                    if (typeof cleanup === 'function') {
                        try {
                            cleanup();
                        } catch (err) {
                            logger.debug(`事件清理 | 錯誤:${err.message}`);
                        }
                    }
                });
                instance._eventCleanupFunctions = [];
            }

            // 3.5【關鍵修復】重置 inputEl 上的事件繫結標記
            // 確保模式切換後可以重新繫結事件
            if (instance.inputEl && instance.inputEl._promptAssistantBound) {
                instance.inputEl._promptAssistantBound = false;
            }
            if (instance.text_element && instance.text_element._promptAssistantBound) {
                instance.text_element._promptAssistantBound = false;
            }

            // 3.6【防重複掛載修復】重置 textarea 上的掛載標記
            // 確保清理後可以重新掛載小助手
            if (instance.inputEl && instance.inputEl._promptAssistantMounted) {
                instance.inputEl._promptAssistantMounted = false;
                delete instance.inputEl._promptAssistantWidgetKey;
            }
            if (instance.text_element && instance.text_element._promptAssistantMounted && instance.text_element !== instance.inputEl) {
                instance.text_element._promptAssistantMounted = false;
                delete instance.text_element._promptAssistantWidgetKey;
            }

            // 同時重置 widget 等級的標記
            instance._undoStateInitialized = false;
            instance._inputEventsBound = false; // 重置輸入事件繫結標記


            // 4. 從DOM中移除元素
            if (instance.element) {
                try {
                    // 確保在移除元素前清理所有子元素的事件
                    const allButtons = instance.element.querySelectorAll('button');
                    allButtons.forEach(button => {
                        button.replaceWith(button.cloneNode(true));
                    });

                    // 清理指示器元素
                    if (instance.indicator && instance.indicator.parentNode) {
                        instance.indicator.innerHTML = '';
                    }

                    if (instance.element.parentNode) {
                        instance.element.parentNode.removeChild(instance.element);
                    }
                } catch (err) {
                    logger.debug(`DOM元素清理 | 錯誤:${err.message}`);
                }
            }

            // 5. 清理輸入框對映
            if (window.PromptAssistantInputWidgetMap && instanceKey) {
                try {
                    delete window.PromptAssistantInputWidgetMap[instanceKey];
                } catch (err) {
                    logger.debug(`輸入框對映清理 | 錯誤:${err.message}`);
                }
            }

            // 6. 清理彈窗狀態
            if (window.FEATURES && window.FEATURES.updateButtonsVisibility) {
                try {
                    window.FEATURES.updateButtonsVisibility();
                } catch (err) {
                    logger.debug(`按鈕可見性更新 | 錯誤:${err.message}`);
                }
            }

            // 7. 從例項集合中移除（除非明確指定跳過）
            if (!skipRemove && instanceKey) {
                try {
                    PromptAssistant.instances.delete(instanceKey);
                } catch (err) {
                    logger.debug(`例項集合清理 | 錯誤:${err.message}`);
                }
            }

            // 8. 清理例項屬性
            try {
                Object.keys(instance).forEach(key => {
                    try {
                        delete instance[key];
                    } catch (err) {
                        logger.debug(`屬性清理 | 屬性:${key} | 錯誤:${err.message}`);
                    }
                });
            } catch (err) {
                logger.debug(`屬性清理 | 錯誤:${err.message}`);
            }

            // logger.debug(`例項清理 | 結果:成功 | 例項:${instanceKey || 'unknown'}`);
        } catch (error) {
            logger.error(`例項清理失敗 | 例項:${instanceKey || 'unknown'} | 錯誤:${error.message}`);
        }
    }

    /**
     * 設定按鈕右鍵選單
     * @param {HTMLElement} button 按鈕元素
     * @param {Function} getMenuItems 取得選單項的函式
     * @param {Object} widget 小助手例項
     */
    _setupButtonContextMenu(button, getMenuItems, widget) {
        if (!button || typeof getMenuItems !== 'function') return;

        // 設定右鍵選單
        const cleanup = buttonMenu.setupButtonMenu(button, () => {
            // 呼叫getMenuItems函式取得選單項，傳入widget作為上下文
            return getMenuItems(widget);
        }, { widget, buttonElement: button });

        // 儲存清理函式到widget的事件清理函式列表中
        if (cleanup) {
            widget._eventCleanupFunctions = widget._eventCleanupFunctions || [];
            widget._eventCleanupFunctions.push(cleanup);
        }
    }
}

// 建立單例例項
const promptAssistant = new PromptAssistant();

// 匯出
export { promptAssistant, PromptAssistant };
