/**
 * 提示詞小助手 (PromptAssistant) 主入口檔案
 * 負責擴充套件初始化、節點檢測和功能注入
 */

import { app } from "../../../scripts/app.js";
import { promptAssistant, PromptAssistant } from './modules/PromptAssistant.js';
import { registerSettings } from './modules/settings.js';
import { FEATURES as ASSISTANT_FEATURES, handleFeatureChange, setFeatureModuleDeps } from './services/features.js';
import { EventManager } from './utils/eventManager.js';
import { ResourceManager } from './utils/resourceManager.js';
import { UIToolkit } from "./utils/UIToolkit.js";
import { logger } from './utils/logger.js';
import { HistoryCacheService, TagCacheService } from './services/cache.js';
import { imageCaption, ImageCaption } from './modules/imageCaption.js';
import { nodeHelpTranslator } from './modules/nodeHelpTranslator.js';
import { nodeMountService, RENDER_MODE } from './services/NodeMountService.js';
import { tUI } from "./utils/uiI18n.js";
import './node/captionFrame.js'; // 匯入影片手動抽幀功能



// ====================== 全域性設定與狀態 ======================

// 設定全域性物件供其他模組訪問
window.FEATURES = ASSISTANT_FEATURES;

// 將例項新增到全域性物件
window.promptAssistant = promptAssistant;
window.imageCaption = imageCaption;

// 將例項新增到全域性app物件
app.promptAssistant = promptAssistant;
app.imageCaption = imageCaption;

// ====================== 擴充套件註冊 ======================

/**
 * 註冊ComfyUI擴充套件
 */
app.registerExtension({
    name: "Comfy.PromptAssistant",

    // ---擴充套件生命週期鉤子---
    /**
     * 初始化擴充套件
     */
    async setup() {
        try {
            // 初始化節點掛載服務（需要在其他初始化之前）
            nodeMountService.initialize();

            // 註冊渲染模式切換處理
            nodeMountService.onModeChange(async (newMode, oldMode) => {
                logger.log(`[index] 渲染模式切換檢測 | ${oldMode} -> ${newMode}`);
                // 重新初始化所有小助手
                if (window.FEATURES.enabled) {
                    // 先清理所有現有例項
                    promptAssistant.cleanup(null, true);
                    imageCaption.cleanup(null, true);

                    // 等待一幀確保 DOM 更新
                    await new Promise(resolve => requestAnimationFrame(resolve));

                    await promptAssistant.toggleGlobalFeature(true, true);
                    if (window.FEATURES.imageCaption) {
                        await imageCaption.toggleGlobalFeature(true, true);
                    }
                    logger.log(`[index] 渲染模式切換後重新初始化完成`);
                }
            });

            // 註冊設定選項
            await registerSettings();

            // 初始化自動翻譯攔截器（獨立於提示詞小助手）


            // 初始化提示詞小助手（內部會處理版本號檢查和總開關狀態）
            await promptAssistant.initialize();

            // 初始化影像小助手（只初始化一次）
            if (!imageCaption.initialized) {
                await imageCaption.initialize();
            }

            // 清理舊引用
            if (app.canvas) {
                app.canvas.updateNodeAssistantsVisibility = null;
                app.canvas._onNodeSelectionChange = null;
            }

            // 將管理器新增到app物件，使其可以透過window.app訪問
            app.EventManager = EventManager;
            app.ResourceManager = ResourceManager;
            app.UIToolkit = UIToolkit;

            // 先初始化 features.js 依賴
            setFeatureModuleDeps({
                promptAssistant,
                PromptAssistant,
                UIToolkit,
                HistoryCacheService,
                TagCacheService,
                imageCaption,
                ImageCaption,
                nodeHelpTranslator
            });

            // 然後再自動註冊服務功能
            if (window.FEATURES.enabled) {
                await promptAssistant.toggleGlobalFeature(true, true);
                // 避免重複初始化，只在必要時啟用影像小助手功能
                if (window.FEATURES.imageCaption) {
                    await imageCaption.toggleGlobalFeature(true, false);
                }
                // 初始化節點說明翻譯模組（根據功能開關）
                if (window.FEATURES.nodeHelpTranslator) {
                    nodeHelpTranslator.initialize();
                }
            }

            logger.debug("擴充套件初始化完成");
        } catch (error) {
            logger.error(`擴充套件初始化失敗: ${error.message}`);
        }

        // 延遲hook Note/MarkdownNote/PreviewAny節點型別
        setTimeout(() => {
            try {
                const NoteNodeType = LiteGraph.registered_node_types['Note'];
                const MarkdownNoteNodeType = LiteGraph.registered_node_types['MarkdownNote'];
                const PreviewAnyNodeType = LiteGraph.registered_node_types['PreviewAny'];
                const PreviewTextNodeType = LiteGraph.registered_node_types['PreviewTextNode'];

                if (NoteNodeType) this._hookNoteNodeType(NoteNodeType, 'Note');
                if (MarkdownNoteNodeType) this._hookNoteNodeType(MarkdownNoteNodeType, 'MarkdownNote');
                if (PreviewAnyNodeType) this._hookNoteNodeType(PreviewAnyNodeType, 'PreviewAny');
                if (PreviewTextNodeType) this._hookNoteNodeType(PreviewTextNodeType, 'PreviewTextNode');

                // 可能的其他名稱變體
                const altNames = ['PreviewText', 'Preview as Text', 'Markdown Preview'];
                altNames.forEach(name => {
                    const nodeType = LiteGraph.registered_node_types[name];
                    if (nodeType) {
                        this._hookNoteNodeType(nodeType, name);
                        logger.debug(`[setup] 注入Preview節點成功 | 型別: ${name}`);
                    }
                });
            } catch (error) {
                logger.error(`[setup] Hook Note節點失敗: ${error.message}`);
            }
        }, 50);

        // ---全域性節點監聽---
        this._bindGraphHooks(app.graph);

        // ---子圖進入/退出監聽（Vue Node 2.0 自動建立支援）---
        this._setupGraphSwitchListener();

        // 暴露 _injectUniversalHooks 供外部使用
        app.registerExtension._injectUniversalHooks = this._injectUniversalHooks.bind(this);

        // --- 監聽後端警告事件 (如幀數截斷) ---
        app.api.addEventListener("prompt_assistant.warning", ({ detail }) => {
            if (detail?.type === "frame_truncated") {
                const summary = tUI("幀數已截斷", "⚠️ Frames Truncated");
                const detailMsg = tUI("幀數截斷詳情", "Model supports max {max} frames, {truncated} frame(s) ignored")
                    .replace("{max}", detail.max_images)
                    .replace("{truncated}", detail.truncated);
                
                app.extensionManager?.toast?.add({
                    severity: "warn",
                    summary: summary,
                    detail: detailMsg,
                    life: 8000,
                });
            }
        });
    },

    /**
     * 設定畫布 graph 切換監聽器
     * 檢測進入/退出子圖事件，自動建立模式下重新掃描節點
     */
    _setupGraphSwitchListener() {
        if (!app.canvas) return;

        // 記錄上一次的 graph 引用
        let lastGraph = app.canvas.graph;
        const self = this;

        // 透過 Object.defineProperty hook app.canvas.graph 的 setter
        // 當 graph 切換（進入/退出子圖）時觸發掃描
        const originalDescriptor = Object.getOwnPropertyDescriptor(app.canvas, 'graph') || {
            value: app.canvas.graph,
            writable: true,
            configurable: true
        };
        
        // 備份以便除錯恢復
        window.__PA_ORIG_GRAPH_DESC__ = originalDescriptor;

        // 儲存原始值
        let _graphValue = app.canvas.graph;

        Object.defineProperty(app.canvas, 'graph', {
            get() {
                return _graphValue;
            },
            set(newGraph) {
                const oldGraph = _graphValue;
                _graphValue = newGraph;

                // 如果有原始 setter，呼叫它
                if (originalDescriptor.set) {
                    originalDescriptor.set.call(this, newGraph);
                }

                // 檢測 graph 切換
                if (newGraph && newGraph !== oldGraph) {
                    logger.debug(`[graphSwitch] 檢測到畫布切換 | 舊Graph: ${oldGraph?._workflow_id || 'unknown'} -> 新Graph: ${newGraph?._workflow_id || 'unknown'}`);

                    // 延遲執行，確保畫布切換完成
                    const isVueMode = typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true;
                    const delay = isVueMode ? 300 : 100;

                    setTimeout(() => {
                        self._onGraphSwitch(newGraph);
                    }, delay);
                }
            },
            configurable: true,
            enumerable: true
        });

        logger.debug('[graphSwitch] 畫布切換監聽器已設定');
    },

    /**
     * 畫布切換後的處理邏輯
     * 複用 _bindGraphHooks 的掃描邏輯，避免程式碼重複
     * @param {object} graph - 新的 graph 物件
     */
    _onGraphSwitch(graph) {
        if (!graph || !window.FEATURES.enabled) return;

        // 呼叫已有的繫結鉤子方法，並傳入 resetFlags 選項以重置節點初始化標記
        this._bindGraphHooks(graph, { resetFlags: true });
    },

    /**
     * 為指定 graph 繫結節點掛載鉤子
     * 支援主畫布和子圖內部
     * @param {object} graph - graph 物件
     * @param {object} options - 選項 { resetFlags: 是否重置節點初始化標記 }
     */
    _bindGraphHooks(graph, options = {}) {
        if (!graph) return;
        const { resetFlags = false } = options;

        // 繫結鉤子（只執行一次）
        if (!graph._promptAssistantHooksInjected) {
            graph._promptAssistantHooksInjected = true;

            const origOnNodeAdded = graph.onNodeAdded;
            graph.onNodeAdded = (node) => {
                if (origOnNodeAdded) origOnNodeAdded.apply(graph, [node]);

                if (!window.FEATURES.enabled || !node) return;

                // 1. 動態注入 Hooks (onSelected, onRemoved)
                this._injectUniversalHooks(node);

                // 2. 自動掛載嘗試
                this._handleNodeActive(node, { delay: true });
            };

            // logger.log(`[graphHooks] 已繫結 graph 鉤子 | ID: ${graph._workflow_id || graph.constructor?.name || 'unknown'}`);

            // 【關鍵】處理進入子圖時已存在的節點
            // Vue 模式需要更長延遲，確保 DOM 渲染完成
            const isVueMode = typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true;
            const scanDelay = isVueMode ? 500 : 100;

            const scanExistingNodes = () => {
                if (!window.FEATURES.enabled) return;

                const creationMode = app.ui.settings.getSettingValue("PromptAssistant.Settings.CreationMode") || "auto";
                const icCreationMode = app.ui.settings.getSettingValue("PromptAssistant.Settings.ImageCaptionCreationMode") || "auto";

                // 只要任意一個模組開啟了自動建立，就需要掃描現有節點
                if (creationMode !== "auto" && icCreationMode !== "auto") {
                    // logger.debugSample(() => `[graphHooks] 跳過初始掃描 | PA模式: ${creationMode} | IC模式: ${icCreationMode}`);
                    return;
                }

                const nodes = graph._nodes || [];
                if (nodes.length === 0) return;

                nodes.forEach(node => {
                    if (!node || node.id === -1) return;

                    // 1. 注入鉤子 (確保 onSelected/onRemoved 等能正常工作)
                    this._injectUniversalHooks(node);

                    // 2. 統一分發到啟用處理函式，它內部會根據各自的自動建立設定進行判斷
                    this._handleNodeActive(node, { delay: false });
                });
            };

            setTimeout(scanExistingNodes, scanDelay);
        }

        // 【新增】如果需要重置標記（子圖切換場景），立即掃描現有節點
        if (resetFlags) {
            // 切換圖時，先清理目前 UI 例項（不清理快取），防止 ID 衝突的殘留
            promptAssistant.cleanup(null, true);

            const isVueMode = typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode === true;
            const delay = isVueMode ? 300 : 100;

            setTimeout(() => {
                const nodes = graph._nodes || [];
                nodes.forEach(node => {
                    if (!node || node.id === -1) return;

                    // 重置初始化標記，允許重新建立
                    node._promptAssistantInitialized = false;
                    node._imageCaptionInitialized = false;

                    // 注入鉤子
                    this._injectUniversalHooks(node);

                    // 觸發自動建立
                    this._handleNodeActive(node, { delay: false });
                });

                if (nodes.length > 0) {
                    const gId = graph.id || graph._workflow_id || 'main';
                    logger.debug(`[graphSwitch] 自動掃描完成 | 節點數: ${nodes.length} | Graph: ${gId}`);
                }
            }, delay);
        }
    },

    /**
     * 為所有節點注入通用的互動鉤子 (onSelected, onRemoved)
     * 特別是針對動態建立的子圖節點，確確保能夠響應點選和資源清理
     * @param {object} node - LiteGraph 節點例項
     */
    _injectUniversalHooks(node) {
        if (!node || node._promptAssistantHooksInjected) return;

        const self = this;
        const origOnSelected = node.onSelected;
        const origOnRemoved = node.onRemoved;

        // 例項級覆蓋 (針對動態建立或特殊節點)
        node.onSelected = function () {
            if (origOnSelected) origOnSelected.apply(this, arguments);
            self._handleNodeActive(this, { reset: true, delay: true });
        };

        node.onRemoved = function () {
            self._handleNodeCleanup(this);
            if (origOnRemoved) origOnRemoved.apply(this, arguments);
        };

        node._promptAssistantHooksInjected = true;
    },

    /**
     * @deprecated 已由 _injectUniversalHooks 替代，保留用於註冊時的遺留支援
     */
    _hookNoteNodeType(NodeType, typeName) {
        if (!NodeType || !NodeType.prototype) return;

        // 我們不再重寫原型方法，而是透過 onNodeAdded 動態注入例項方法
        // 這在 Node 2.0 動態建立時更可靠
        // logger.debug(`[_hookNoteNodeType] 型別已註冊: ${typeName}`);
    },

    // ---其他方法保持不變---
    async _setupOtherMethods() {
        const self = this;
        // 僅保留工作流ID識別功能，不處理工作流切換事件
        try {
            const LGraph = app.graph.constructor;
            const origConfigure = LGraph.prototype.configure;
            LGraph.prototype.configure = function (data) {
                // 在圖表物件上儲存工作流ID
                this._workflow_id = data.id || LiteGraph.uuidv4();

                // 執行原始方法
                return origConfigure.apply(this, arguments);
            };

            // 新增工作流載入監聽，只標記切換狀態，不做特殊處理
            const origLoadGraphData = app.loadGraphData;
            app.loadGraphData = async function (data) {
                // 設定工作流切換標記，避免刪除快取
                window.PROMPT_ASSISTANT_WORKFLOW_SWITCHING = true;

                // 簡化日誌：僅在工作流ID變化時列印一次
                const workflowId = data?.id || (data?.extra?.workflow_id) || "未知工作流";
                if (app.graph?._workflow_id !== workflowId) {
                    logger.log(`[工作流] 切換: ${workflowId}`);
                }

                try {
                    // 呼叫原始載入方法
                    const result = await origLoadGraphData.apply(this, arguments);

                    // 工作流載入完成後，統一處理現有節點的啟用（包括自動建立判定）
                    requestAnimationFrame(() => {
                        if (app.graph && app.graph._nodes) {
                            app.graph._nodes.forEach(node => {
                                if (node && node.id !== -1) {
                                    self._handleNodeActive(node, { delay: false });
                                }
                            });
                        }
                    });

                    return result;
                } finally {
                    // 延遲重置工作流切換標記
                    setTimeout(() => {
                        window.PROMPT_ASSISTANT_WORKFLOW_SWITCHING = false;
                    }, 500);
                }
            };
        } catch (e) {
            logger.error("[PromptAssistant] 注入 LGraph 設定工作流ID失敗", e);
        }
    },

    // ---節點生命週期鉤子---
    /**
     * 節點建立鉤子
     * 在節點建立時初始化特定型別節點的小助手
     */
    async nodeCreated(node) {
        // nodeCreated 鉤子現在主要用於補齊子圖節點的特殊互動，大部分邏輯已透過 onNodeCreated 注入
        if (!node || node.id === -1) return;
        this._injectUniversalHooks(node);
    },

    async nodeRemoved(node) {
        if (window.PROMPT_ASSISTANT_WORKFLOW_SWITCHING) return;
        this._handleNodeCleanup(node);
    },

    /**
     * 節點定義註冊前鉤子
     * 向所有節點型別注入小助手相關功能
     */


    // --- 統一生命週期管理邏輯 (重構點) ---

    /**
     * 統一處理節點的“進入/啟用”邏輯
     * 涵蓋：新節點建立(onNodeCreated), 全域性節點新增(onNodeAdded), 節點選取(onSelected)
     * @param {object} node - 節點例項
     * @param {object} options - 設定引數 { reset: 是否強制重置標記, delay: 是否使用 raf 延遲 }
     */
    _handleNodeActive(node, options = {}) {
        if (!node || !window.FEATURES.enabled) return;
        if (node.id === -1) return;

        const { reset = false, delay = true } = options;
        if (reset) {
            node._promptAssistantInitialized = false;
            node._imageCaptionInitialized = false;
        }

        const run = () => {
            if (!node || !node.id || node.id === -1) return;

            // 1. 提示詞小助手核心入口
            if (PromptAssistant.isValidNode(node)) {
                const creationMode = app.ui.settings.getSettingValue("PromptAssistant.Settings.CreationMode") || "auto";
                if ((creationMode === "auto" || reset) && !node._promptAssistantInitialized) {
                    node._promptAssistantInitialized = true;
                    promptAssistant.checkAndSetupNode(node);
                }
            }

            // 2. 影像反推小助手入口
            const isSupportedICNode = imageCaption.isSupportedNode && imageCaption.isSupportedNode(node);
            if (window.FEATURES.imageCaption && isSupportedICNode) {
                const icCreationMode = app.ui.settings.getSettingValue("PromptAssistant.Settings.ImageCaptionCreationMode") || "auto";
                if (reset && app.canvas?._imageCaptionSelectionHandler) {
                    node._imageCaptionInitialized = false;
                    app.canvas._imageCaptionSelectionHandler({ [node.id]: node });
                } else if (icCreationMode === "auto" && !node._imageCaptionInitialized) {
                    node._imageCaptionInitialized = true;
                    imageCaption.checkAndSetupNode(node);
                }
            }
        };

        if (delay) {
            requestAnimationFrame(() => requestAnimationFrame(run));
        } else {
            run();
        }
    },

    /**
     * 統一處理節點的“銷燬/清理”邏輯
     * @param {object} node - 節點例項
     */
    _handleNodeCleanup(node) {
        if (!node || node.id === undefined || node.id === -1) return;
        const nodeId = node.id;

        // 執行清理並標記狀態
        if (node._promptAssistantInitialized || !node._promptAssistantCleaned) {
            promptAssistant.cleanup(nodeId, false);
            node._promptAssistantCleaned = true;
        }
        if (node._imageCaptionInitialized || !node._imageCaptionCleaned) {
            imageCaption.cleanup(nodeId, false);
            node._imageCaptionCleaned = true;
        }
    },

    /**
     * 註冊前的批次原型注入
     */
    async beforeRegisterNodeDef(nodeType, nodeData) {
        const self = this;
        const proto = nodeType.prototype;

        const origOnCreated = proto.onNodeCreated;
        const origOnSelected = proto.onSelected;
        const origOnRemoved = proto.onRemoved;

        // 注入建立鉤子 (原型級補救)
        proto.onNodeCreated = function () {
            if (origOnCreated) origOnCreated.apply(this, arguments);
            self._handleNodeActive(this, { delay: true });
        };

        // 注入選取鉤子 (原型級補救)
        proto.onSelected = function () {
            if (origOnSelected) origOnSelected.apply(this, arguments);
            self._handleNodeActive(this, { reset: true, delay: true });
        };

        // 注入移除鉤子 (原型級補救)
        proto.onRemoved = function () {
            self._handleNodeCleanup(this);
            if (origOnRemoved) origOnRemoved.apply(this, arguments);
        };
    },

    /**
     * 擴充套件解除安裝鉤子
     * 在擴充套件被解除安裝時清理所有資源
     */
    async beforeExtensionUnload() {
        promptAssistant.cleanup();
        imageCaption.cleanup();
    }
});

export { EventManager, UIToolkit };
