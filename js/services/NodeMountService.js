/**
 * 節點掛載服務 (NodeMountService)
 * 統一管理小助手在不同渲染模式下的建立和掛載
 * 
 * 支援兩種渲染模式：
 * - litegraph.js: 傳統Canvas渲染 + DOM Widget覆蓋層
 * - Vue node2.0: 純Vue元件渲染
 */

import { app } from "../../../../scripts/app.js";
import { logger } from '../utils/logger.js';
import { EventManager } from '../utils/eventManager.js';

// ---渲染模式列舉---
export const RENDER_MODE = {
    LITEGRAPH: 'litegraph',
    VUE_NODES: 'vue_nodes',
    UNKNOWN: 'unknown'
};

/**
 * 節點掛載服務類
 * 提供渲染模式檢測、容器查詢、掛載管理等功能
 */
class NodeMountService {
    constructor() {
        // 目前渲染模式
        this.currentMode = RENDER_MODE.UNKNOWN;
        // 模式切換回撥列表
        this._modeChangeCallbacks = [];
        // 是否已初始化
        this._initialized = false;
        // 設定監聽清理函式
        this._cleanupFunctions = [];
        // 模式檢測快取，避免頻繁檢測
        this._modeCache = null;
        this._modeCacheTime = 0;
        this._modeCacheTTL = 1000; // 快取有效期1秒

        // 掛載觀察者對映 { nodeId: observer }
        this._observers = new Map();

        // ---模式切換互斥鎖---
        this._modeSwitching = false;
        // 待處理的模式切換請求
        this._pendingModeChange = null;
    }

    // ---初始化與生命週期---

    /**
     * 初始化服務並設定模式監聽
     */
    initialize() {
        if (this._initialized) {
            logger.debug('[NodeMountService] 已初始化，跳過');
            return;
        }

        // 檢測初始渲染模式
        this.currentMode = this.detectRenderMode();

        // 設定模式變更監聽
        this._setupModeWatcher();

        this._initialized = true;
        logger.log(`[NodeMountService] 初始化完成 | 渲染模式: ${this.currentMode}`);
    }

    /**
     * 清理服務資源
     */
    cleanup() {
        // 清理所有觀察者
        this._observers.forEach(observer => observer.disconnect());
        this._observers.clear();

        // 執行所有清理函式
        this._cleanupFunctions.forEach(fn => {
            try {
                if (typeof fn === 'function') fn();
            } catch (e) {
                logger.debug(`[NodeMountService] 清理函式執行失敗: ${e.message}`);
            }
        });
        this._cleanupFunctions = [];
        this._modeChangeCallbacks = [];
        this._initialized = false;
        this._modeCache = null;
        logger.debug('[NodeMountService] 資源清理完成');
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

        // 已知的使用comfy-markdown的節點型別
        const markdownNodeTypes = ['Note', 'MarkdownNote', 'PreviewAny', 'PreviewTextNode'];
        if (markdownNodeTypes.includes(node.type)) {
            return true;
        }

        // 檢查節點型別名稱是否包含相關關鍵詞
        const typeLower = node.type.toLowerCase();
        return typeLower.includes('markdown') ||
            (typeLower.includes('preview') && typeLower.includes('text'));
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

    // ---渲染模式檢測---

    /**
     * 檢測目前渲染模式
     * 【優化】只使用最可靠的 LiteGraph.vueNodesMode 全域性標誌
     * @param {boolean} forceRefresh - 是否強制重新整理快取
     * @returns {string} 渲染模式列舉值
     */
    detectRenderMode(forceRefresh = false) {
        // 檢查快取
        const now = Date.now();
        if (!forceRefresh && this._modeCache && (now - this._modeCacheTime) < this._modeCacheTTL) {
            return this._modeCache;
        }

        // 【簡化】只使用最可靠的全域性標誌
        const mode = (typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true)
            ? RENDER_MODE.VUE_NODES
            : RENDER_MODE.LITEGRAPH;

        // 更新快取
        this._modeCache = mode;
        this._modeCacheTime = now;

        return mode;
    }

    /**
     * 檢查是否為 Vue node2.0 模式
     * @returns {boolean}
     */
    isVueNodesMode() {
        return this.detectRenderMode() === RENDER_MODE.VUE_NODES;
    }

    /**
     * 檢查是否為 litegraph.js 模式
     * @returns {boolean}
     */
    isLitegraphMode() {
        return this.detectRenderMode() === RENDER_MODE.LITEGRAPH;
    }

    // ---模式切換監聽---

    /**
     * 註冊模式切換回撥
     * @param {Function} callback - 回撥函式，接收 (newMode, oldMode) 引數
     */
    onModeChange(callback) {
        if (typeof callback === 'function') {
            this._modeChangeCallbacks.push(callback);
        }
    }

    /**
     * 移除模式切換回撥
     * @param {Function} callback - 要移除的回撥函式
     */
    offModeChange(callback) {
        const index = this._modeChangeCallbacks.indexOf(callback);
        if (index > -1) {
            this._modeChangeCallbacks.splice(index, 1);
        }
    }

    /**
     * 檢查是否正在進行模式切換
     * @returns {boolean}
     */
    isModeSwitching() {
        return this._modeSwitching;
    }

    /**
     * 觸發模式切換事件（帶鎖保護）
     * @param {string} newMode - 新模式
     * @param {string} oldMode - 舊模式
     */
    _triggerModeChange(newMode, oldMode) {
        // 如果已在切換中，記錄待處理請求並返回
        if (this._modeSwitching) {
            this._pendingModeChange = { newMode, oldMode };
            logger.debug('[NodeMountService] 模式切換已加鎖，請求入佇列');
            return;
        }

        this._modeSwitching = true;
        logger.log(`[NodeMountService] 渲染模式切換 | ${oldMode} -> ${newMode}`);

        // 清除快取
        this._modeCache = null;

        // 執行所有回撥，等待非同步回撥完成
        Promise.all(this._modeChangeCallbacks.map(async callback => {
            try {
                await callback(newMode, oldMode);
            } catch (e) {
                logger.error(`[NodeMountService] 模式切換回撥執行失敗: ${e.message}`);
            }
        })).finally(() => {
            this._modeSwitching = false;
            // 處理待處理的請求
            if (this._pendingModeChange) {
                const pending = this._pendingModeChange;
                this._pendingModeChange = null;
                this._triggerModeChange(pending.newMode, pending.oldMode);
            }
        });
    }

    /**
     * 設定模式變更監聽器
     * 使用 ComfyUI 官方事件監聽渲染模式切換
     */
    _setupModeWatcher() {
        // 記錄狀態用於比對
        let lastMode = this.currentMode;

        // 統一的狀態變更檢查函式
        const checkModeChange = () => {
            const currentMode = this.detectRenderMode(true);
            if (currentMode !== lastMode) {
                const oldMode = lastMode;
                lastMode = currentMode;
                this.currentMode = currentMode;
                this._triggerModeChange(currentMode, oldMode);
            }
        };

        try {
            if (app.ui?.settings) {
                // 監聽 ComfyUI 官方 CustomEvent
                const eventName = 'Comfy.VueNodes.Enabled.change';
                const handleEvent = () => {
                    // 延遲 50ms 確保 LiteGraph.vueNodesMode 已完成全域性同步
                    setTimeout(checkModeChange, 50);
                };

                app.ui.settings.addEventListener(eventName, handleEvent);
                this._cleanupFunctions.push(() => {
                    app.ui.settings.removeEventListener(eventName, handleEvent);
                });

                logger.debug('[NodeMountService] 渲染模式監聽器已就緒 (事件監聽模式)');
            } else {
                // 兜底策略: 如果 app.ui.settings 尚未就緒，保留低頻輪詢
                const intervalId = setInterval(checkModeChange, 2000);
                this._cleanupFunctions.push(() => clearInterval(intervalId));
                logger.debug('[NodeMountService] app.ui.settings 未就緒，啟動低頻輪詢兜底 (2s)');
            }
        } catch (e) {
            logger.debug(`[NodeMountService] 模式監聽器設定失敗: ${e.message}`);
        }
    }

    // ---容器查詢---

    /**
     * 為節點的輸入控制元件查詢掛載容器
     * @param {object} node - LiteGraph節點物件
     * @param {object} widget - 輸入控制元件物件
     * @returns {object|null} 容器資訊物件或null
     */
    findMountContainer(node, widget) {
        if (!node || !widget) {
            logger.debug('[NodeMountService] findMountContainer: 引數無效');
            return null;
        }

        const mode = this.detectRenderMode();

        if (mode === RENDER_MODE.VUE_NODES) {
            return this._findVueNodeContainer(node, widget);
        } else {
            return this._findDomWidgetContainer(node, widget);
        }
    }

    /**
     * Vue node2.0 模式下查詢容器
     * @param {object} node - LiteGraph節點物件
     * @param {object} widget - 輸入控制元件物件
     * @returns {object|null} 容器資訊
     */
    /**
     * 判斷一個 widget 是否應該被渲染為 Textarea
     * @param {object} widget 
     */
    _isTextareaWidget(widget) {
        if (!widget) return false;
        
        let targetWidget = widget;
        if (typeof widget.resolveDeepest === 'function') {
            try {
                const deepest = widget.resolveDeepest();
                if (deepest && deepest.widget) targetWidget = deepest.widget;
            } catch (e) {}
        }
        
        // 1. 明確的 customtext 型別 或 string
        if (targetWidget.type === 'customtext' || targetWidget.type === 'string') return true;
        // 2. STRING 型別且 multiline: true
        if (targetWidget.type === 'STRING' && targetWidget.options?.multiline) return true;
        // 3. 已經繫結了 textarea 元素
        if (targetWidget.element && targetWidget.element.tagName === 'TEXTAREA') return true;

        return false;
    }

    /**
     * Vue node2.0 模式下查詢容器
     * @param {object} node - LiteGraph節點物件
     * @param {object} widget - 輸入控制元件物件
     * @returns {object|null} 容器資訊
     */
    _findVueNodeContainer(node, widget) {
        try {
            let targetWidget = widget;
            if (typeof widget.resolveDeepest === 'function') {
                try {
                    const deepest = widget.resolveDeepest();
                    if (deepest && deepest.widget) targetWidget = deepest.widget;
                } catch (e) {}
            }

            // 查詢帶有 data-node-id 的 Vue 節點容器
            const nodeContainer = document.querySelector(`[data-node-id="${node.id}"]`);
            if (!nodeContainer) {

                return null;
            }

            // 取得widget名稱用於查詢對應的textarea
            const widgetName = targetWidget.name || targetWidget.id || widget.name;
            let textarea = null;

            // 識別節點型別
            const isSubgraph = this._isSubgraphNode(node);
            const isMarkdown = this._isMarkdownNode(node);

            // --- 策略1: 優先使用 widget.inputEl (如果已繫結且為 PrimeVue 元件) ---
            if (targetWidget.inputEl && targetWidget.inputEl.tagName === 'TEXTAREA') {
                if (nodeContainer.contains(targetWidget.inputEl)) {
                    textarea = targetWidget.inputEl;

                }
            }

            // --- 策略2: 計算索引位置匹配 (子圖節點多輸入框場景必用) ---
            // 適用於多個同型別輸入框的情況 (如 Subgraph, CLIPTextEncodeSDXL 等)
            if (!textarea && node.widgets) {
                // 1. 計算目前 widget 在所有 Textarea 類 widget 中的索引
                let targetIndex = -1;
                let currentIndex = 0;

                for (const w of node.widgets) {
                    // Skip hidden widgets because they are not rendered in the DOM
                    if (w.hidden || w.type === 'hidden') {
                        continue;
                    }
                    if (this._isTextareaWidget(w)) {
                        // 嘗試解包動態代理 (如 Subgraph 的 PromotedWidgetView) 以比對底層真實引用
                        let wInternal = w;
                        if (typeof w.resolveDeepest === 'function') {
                            try {
                                const deepest = w.resolveDeepest();
                                if (deepest && deepest.widget) wInternal = deepest.widget;
                            } catch (e) {}
                        }

                        if (w === widget || wInternal === targetWidget) {
                            targetIndex = currentIndex;
                            break;
                        }
                        // 支援 SubgraphNode 代理控制元件（利用核心來源標識嚴格比對，可徹底解決重名文字框衝突問題）
                        else if (
                            w.sourceNodeId && widget.sourceNodeId &&
                            w.sourceWidgetName && widget.sourceWidgetName &&
                            w.sourceNodeId === widget.sourceNodeId &&
                            w.sourceWidgetName === widget.sourceWidgetName
                        ) {
                            targetIndex = currentIndex;
                            break;
                        }
                        // 支援其他動態代理控制元件
                        // 且無法透過解析到底層引用的情況
                        // 透過名稱精確匹配。如果名字存在重複，且無法解析到底層元件，這裡會記錄第一個匹配到的。
                        else if (targetIndex === -1 && w.name && widget.name && w.name === widget.name) {
                            // 暫存匹配到的索引，但不要 break，以防後面出現嚴格引用比對成功的物件
                            targetIndex = currentIndex;
                        }
                        currentIndex++;
                    }
                }

                if (targetIndex !== -1) {
                    // 2. 取得 DOM 中所有的 PrimeVue textarea（優先）或普通 textarea
                    // 【修正】必須保證查詢到的是真正與 widget 對應的 textarea
                    // 有可能子圖中有些 widget 被隱藏並未渲染，會導致 DOM 中的 textarea 數量
                    // 少於 node.widgets 裡收集到的數量。
                    const primeTextareas = Array.from(nodeContainer.querySelectorAll('textarea.p-textarea'));
                    const textareas = primeTextareas.length > 0
                        ? primeTextareas
                        : Array.from(nodeContainer.querySelectorAll('textarea'));

                    // 3. 按索引匹配
                    if (targetIndex < textareas.length) {
                        textarea = textareas[targetIndex];
                        logger.debugSample(() => `[NodeMountService] Vue模式: 索引匹配成功 [${targetIndex}] | Widget: ${widgetName} | 子圖: ${isSubgraph}`);
                    }
                }
            }

            // --- 策略3: 標籤/Placeholder 模糊匹配 (相容舊邏輯作為補充) ---
            if (!textarea) {
                const textareas = nodeContainer.querySelectorAll('textarea');
                const searchName = widgetName.toLowerCase().replace(/_/g, ' '); // snake_case -> space separated

                for (const ta of textareas) {
                    //檢查 placeholder
                    const placeholder = (ta.getAttribute('placeholder') || '').toLowerCase();
                    // 檢查 aria-label
                    const ariaLabel = (ta.getAttribute('aria-label') || '').toLowerCase();
                    // 檢查父級 label
                    const label = ta.closest('label')?.textContent?.toLowerCase() || '';
                    // 檢查前置 label (Vue 浮動標籤結構)
                    const floatLabel = ta.parentElement?.querySelector('label')?.textContent?.toLowerCase() || '';

                    if (placeholder.includes(searchName) ||
                        ariaLabel.includes(searchName) ||
                        label.includes(searchName) ||
                        floatLabel.includes(searchName)) {
                        textarea = ta;
                        // logger.debug(`[NodeMountService] Vue模式: 模糊匹配成功 | Widget: ${widgetName}`);
                        break;
                    }
                }
            }

            // --- 策略4: 最後的兜底 (僅當只有一個 textarea 時才敢用) ---
            if (!textarea) {
                const textareas = nodeContainer.querySelectorAll('textarea');
                if (textareas.length === 1) {
                    textarea = textareas[0];

                }
            }

            if (!textarea) {

                // 對於使用comfy-markdown的節點（Note/MarkdownNote/PreviewTextNode等），返回nodeContainer作為容器但textarea為null
                if (this._isMarkdownNode(node)) {
                    return {
                        container: nodeContainer,
                        textarea: null, // 標記需要進一步查詢
                        nodeContainer: nodeContainer,
                        mode: RENDER_MODE.VUE_NODES,
                        widgetName: widgetName,
                        isNoteNode: true
                    };
                }
                return null;
            }

            // 找到textarea的父容器作為掛載點
            // 優先找 floatlabel 容器，否則找父級
            const mountContainer = textarea.closest('.p-floatlabel, [class*="float"]') || textarea.parentElement;

            return {
                container: mountContainer,
                textarea: textarea,
                nodeContainer: nodeContainer,
                mode: RENDER_MODE.VUE_NODES,
                widgetName: widgetName,
                isSubgraph: isSubgraph,  // 標記是否為子圖節點
                isNoteNode: isMarkdown   // 標記是否為 Markdown 類節點
            };
        } catch (e) {
            logger.error(`[NodeMountService] Vue容器查詢失敗: ${e.message}`);
            return null;
        }
    }

    /**
     * litegraph.js 模式下查詢容器
     * @param {object} node - LiteGraph節點物件
     * @param {object} widget - 輸入控制元件物件
     * @returns {object|null} 容器資訊
     */
    _findDomWidgetContainer(node, widget) {
        try {
            let targetWidget = widget;
            if (typeof widget.resolveDeepest === 'function') {
                try {
                    const deepest = widget.resolveDeepest();
                    if (deepest && deepest.widget) targetWidget = deepest.widget;
                } catch (e) {}
            }

            const inputEl = targetWidget.inputEl || targetWidget.element;
            if (!inputEl) {
                logger.debug('[NodeMountService] Litegraph模式: 輸入元素不存在');
                return null;
            }

            // 向上查詢 dom-widget 容器
            let parent = inputEl.parentElement;
            let domWidgetContainer = null;

            while (parent) {
                if (parent.classList?.contains('dom-widget')) {
                    domWidgetContainer = parent;
                    break;
                }
                parent = parent.parentElement;
            }

            if (!domWidgetContainer) {
                logger.debug(`[NodeMountService] Litegraph模式: 未找到dom-widget容器 | 節點ID: ${node.id}`);
                return null;
            }

            return {
                container: domWidgetContainer,
                textarea: inputEl,
                mode: RENDER_MODE.LITEGRAPH,
                widgetName: targetWidget.name || targetWidget.id
            };
        } catch (e) {
            logger.error(`[NodeMountService] dom-widget容器查詢失敗: ${e.message}`);
            return null;
        }
    }

    // ---影像節點容器查詢---

    /**
     * 為影像節點查詢掛載容器（用於ImageCaption）
     * @param {object} node - LiteGraph節點物件
     * @returns {object|null} 容器資訊
     */
    findImageNodeContainer(node) {
        if (!node) return null;

        const mode = this.detectRenderMode();

        if (mode === RENDER_MODE.VUE_NODES) {
            return this._findVueImageNodeContainer(node);
        } else {
            // litegraph模式下，影像小助手使用fixed定位，不需要容器
            return {
                container: document.body,
                mode: RENDER_MODE.LITEGRAPH,
                useFixedPositioning: true
            };
        }
    }

    /**
     * Vue node2.0 模式下查詢影像節點容器
     * @param {object} node - LiteGraph節點物件
     * @returns {object|null} 容器資訊
     */
    _findVueImageNodeContainer(node) {
        try {
            const nodeContainer = document.querySelector(`[data-node-id="${node.id}"]`);
            if (!nodeContainer) {
                logger.debug(`[NodeMountService] Vue模式: 未找到影像節點容器 | ID: ${node.id}`);
                return null;
            }

            return {
                container: nodeContainer,
                mode: RENDER_MODE.VUE_NODES,
                useFixedPositioning: false
            };
        } catch (e) {
            logger.error(`[NodeMountService] Vue影像節點容器查詢失敗: ${e.message}`);
            return null;
        }
    }

    // ---掛載輔助方法---

    /**
     * 將小助手元素掛載到容器
     * @param {HTMLElement} assistantElement - 小助手DOM元素
     * @param {object} containerInfo - findMountContainer返回的容器資訊
     * @param {object} options - 掛載選項
     * @returns {boolean} 是否掛載成功
     */
    mountAssistant(assistantElement, containerInfo, options = {}) {
        if (!assistantElement || !containerInfo?.container) {
            logger.debug('[NodeMountService] mountAssistant: 引數無效');
            return false;
        }

        try {
            const { container, mode } = containerInfo;
            const { position = 'bottom-right', offset = { x: 4, y: 4 } } = options;

            if (mode === RENDER_MODE.VUE_NODES) {
                // Vue node2.0 模式：使用相對定位
                assistantElement.style.position = 'absolute';
                assistantElement.style.zIndex = '10';

                if (position === 'bottom-right') {
                    assistantElement.style.right = `${offset.x}px`;
                    assistantElement.style.bottom = `${offset.y}px`;
                    assistantElement.style.left = 'auto';
                    assistantElement.style.top = 'auto';
                } else if (position === 'bottom-left') {
                    assistantElement.style.left = `${offset.x}px`;
                    assistantElement.style.bottom = `${offset.y}px`;
                    assistantElement.style.right = 'auto';
                    assistantElement.style.top = 'auto';
                }

                // 確保容器有相對定位
                const containerPosition = window.getComputedStyle(container).position;
                if (containerPosition === 'static') {
                    container.style.position = 'relative';
                }

                container.appendChild(assistantElement);

            } else {
                // litegraph.js 模式：使用絕對定位（在dom-widget內）
                assistantElement.style.position = 'absolute';
                assistantElement.style.right = `${offset.x}px`;
                assistantElement.style.bottom = `${offset.y}px`;
                assistantElement.style.height = '20px';
                assistantElement.style.minHeight = '20px';

                container.appendChild(assistantElement);
            }

            // 觸發迴流確保樣式生效
            void assistantElement.offsetWidth;


            return true;

        } catch (e) {
            logger.error(`[NodeMountService] 掛載失敗: ${e.message}`);
            return false;
        }
    }

    /**
     * 等待元素出現 (使用 MutationObserver)
     * 替代輪詢，實現幾乎零延遲的響應
     * @param {HTMLElement} parent - 要監聽的父元素
     * @param {string} selector - 目標選擇器 (或者檢查函式)
     * @param {number} timeout - 超時時間 (ms)
     * @returns {Promise<HTMLElement|null>}
     */
    waitForElement(parent, selector, timeout = 2000) {
        return new Promise((resolve) => {
            // 1. 立即檢查是否存在
            let element = null;
            if (typeof selector === 'function') {
                element = selector(parent);
            } else {
                element = parent.querySelector(selector);
            }

            if (element) {
                return resolve(element);
            }

            // 2. 設定觀察者
            const observer = new MutationObserver((mutations) => {
                let found = null;
                if (typeof selector === 'function') {
                    found = selector(parent);
                } else {
                    found = parent.querySelector(selector);
                }

                if (found) {
                    observer.disconnect();
                    resolve(found);
                }
            });

            observer.observe(parent, {
                childList: true,
                subtree: true,
                attributes: true // 有時元素可能只是屬性變化（如hidden移除）
            });

            // 3. 設定超時
            setTimeout(() => {
                observer.disconnect();
                resolve(null);
            }, timeout);
        });
    }

    /**
     * 帶重試/等待的容器查詢
     * 優化：使用 MutationObserver 替代單純的輪詢
     * @param {object} node - 節點物件
     * @param {object} widget - 控制元件物件
     * @param {object} options - 選項
     * @returns {Promise<object|null>} 容器資訊
     */
    async findMountContainerWithRetry(node, widget, options = {}) {
        // 【優化】根據測試驗證，Vue nodes 2.0 中 textarea 在節點容器新增時就已存在
        // 因此大多數情況下不需要複雜的等待邏輯
        const { timeout = 500 } = options;

        // 嘗試立即查詢（大多數情況下應該成功）
        const immediateResult = this.findMountContainer(node, widget);
        if (immediateResult && immediateResult.textarea) {
            return immediateResult;
        }

        // 如果是 Markdown/Note 節點且找到了容器但沒找到 textarea
        if (immediateResult && immediateResult.isNoteNode) {
            // 繼續往下，等待 textarea 出現
        }

        const mode = this.detectRenderMode();

        // Vue 模式下：簡化的等待策略
        if (mode === RENDER_MODE.VUE_NODES) {
            const nodeContainer = document.querySelector(`[data-node-id="${node.id}"]`);

            if (nodeContainer) {
                // 使用 Observer 短暫等待 textarea 出現


                await this.waitForElement(nodeContainer, () => {
                    const result = this.findMountContainer(node, widget);
                    return (result && result.textarea) ? result : null;
                }, timeout);

                // 取得最終結果
                const finalResult = this.findMountContainer(node, widget);
                if (finalResult && finalResult.textarea) {

                    return finalResult;
                }
            }
        } else if (mode === RENDER_MODE.VUE_NODES) {
            // 【關鍵】nodeContainer 還不存在，需要等待節點容器渲染
            // 監聽畫布容器，等待 nodeContainer 出現
            const graphCanvas = document.querySelector('.graph-canvas-container') ||
                document.querySelector('[class*="graph"]') ||
                document.body;



            // 使用 Observer 等待 nodeContainer 出現
            const waitResult = await this.waitForElement(graphCanvas, () => {
                const container = document.querySelector(`[data-node-id="${node.id}"]`);
                if (container) {
                    // 找到節點容器後，再查詢 textarea
                    const result = this.findMountContainer(node, widget);
                    return (result && result.textarea) ? result : null;
                }
                return null;
            }, timeout);

            if (waitResult) {

                return this.findMountContainer(node, widget);
            }
        }

        // 降級策略：快速重試一次（僅用於 LiteGraph 模式或 Observer 失效情況）
        await new Promise(r => setTimeout(r, 100));
        const retryResult = this.findMountContainer(node, widget);
        if (retryResult && retryResult.textarea) return retryResult;

        logger.debugSample(() => `[NodeMountService] 容器查詢未就緒 | 節點ID: ${node?.id}`);
        return null;
    }
}

// 建立單例例項
export const nodeMountService = new NodeMountService();

// 匯出類（用於型別檢查或繼承）
export { NodeMountService };
