/**
 * 影像節點小助手類
 * 用於檢測和處理影像節點，提供影像反推功能
 */

import { app } from "../../../../scripts/app.js";
import { logger } from '../utils/logger.js';
import { ResourceManager } from "../utils/resourceManager.js";
import { UIToolkit } from "../utils/UIToolkit.js";
import { EventManager } from "../utils/eventManager.js";
import { APIService } from '../services/api.js';
import { HistoryCacheService } from '../services/cache.js';
import { buttonMenu } from "../services/btnMenu.js";
import { rulesConfigManager } from "./rulesConfigManager.js";
import { nodeMountService, RENDER_MODE } from "../services/NodeMountService.js";
import { AssistantContainer, ANCHOR_POSITION } from "./AssistantContainer.js";
import { PopupManager } from "../utils/popupManager.js";



class ImageCaption {
    /** 儲存所有小助手例項的Map集合 */
    static instances = new Map();

    constructor() {
        this.initialized = false;
    }

    /**
     * 取得低畫質渲染閾值
     * 將此方法提取為類方法，確保所有地方使用相同的閾值計算邏輯
     */
    _getQualityThreshold() {
        // 優先從系統設定取得
        if (app.ui?.settings) {
            try {
                // 修復：不使用已棄用的defaultValue引數
                const settingValue = app.ui.settings.getSettingValue('Comfy.Graph.CanvasInfo');
                if (typeof settingValue === 'number') {
                    return settingValue;
                }
            } catch (e) {
                // 忽略錯誤，使用預設值
            }
        }
        // 從canvas物件取得
        return app.canvas?.low_quality_zoom_threshold || 0.6;
    }

    /**
     * 檢查節點型別是否是允許的影像節點型別（公開方法）
     */
    isSupportedNode(node) {
        return this._isAllowedNodeType(node);
    }

    /**
     * 檢查節點型別是否是允許的影像節點型別
     * @param {object} node - LiteGraph節點物件
     * @param {boolean} debug - 是否列印除錯日誌
     * @returns {boolean} 是否是允許的節點型別
     */
    _isAllowedNodeType(node, debug = false) {
        if (!node || !node.type) return false;

        // 允許的節點型別列表（可根據實際情況調整）
        const allowedTypes = [
            // 載入影像節點
            'LoadImage',
            'LoadImageFromUrl',

            // 預覽影像節點
            'PreviewImage',
            'ImagePreview',

            // 儲存影像節點
            'SaveImage',
            'SaveImages'
        ];

        // 檢查節點型別是否在允許列表中
        // 使用部分匹配方式，以便相容不同外掛中的類似節點
        const isAllowed = allowedTypes.some(type =>
            node.type.includes(type) ||
            (node.title && node.title.includes(type))
        );

        // 開發階段可開啟除錯日誌
        if (debug && !isAllowed) {
            logger.debug(`[影像小助手] 節點型別不允許: ${node.type || '未知'} | 標題: ${node.title || '未知'}`);
        }

        return isAllowed;
    }

    /**
     * 檢查節點和畫布狀態是否適合顯示小助手
     * @param {object} node - LiteGraph節點物件
     * @returns {object} 返回檢測結果物件
     */
    _checkNodeAndCanvasState(node) {
        const result = {
            isValid: false,
            isCollapsed: false,
            isLowQuality: false,
            hasValidImage: false
        };

        if (!node) {
            return result;
        }

        // 檢查節點是否是允許的影像節點型別
        if (!this._isAllowedNodeType(node)) {
            return result;
        }

        // 檢查節點是否被摺疊
        if (node.flags && node.flags.collapsed) {
            result.isCollapsed = true;
            return result;
        }

        // 檢查是否處於低品質渲染狀態
        if (app.canvas) {
            // 取得低畫質渲染閾值
            const threshold = this._getQualityThreshold();
            const scale = app.canvas.ds.scale;

            // 新增一個較大的容差值，解決浮點數比較和閾值應用延遲問題
            const epsilon = 0.001;
            if (scale <= threshold + epsilon) {
                result.isLowQuality = true;
                return result;
            }
        }

        // 檢查節點是否有有效影像
        if (node.imgs && Array.isArray(node.imgs) && node.imgs.length > 0) {
            const imageIndex = node.imageIndex || 0;
            if (imageIndex >= 0 && imageIndex < node.imgs.length && node.imgs[imageIndex]) {
                result.hasValidImage = true;
                result.isValid = true;
            }
        }

        // --- 補充檢測: Vue Node 2.0 DOM 檢測 ---
        if (!result.hasValidImage && nodeMountService.isVueNodesMode()) {
            const nodeContainer = document.querySelector(`[data-node-id="${node.id}"]`);
            if (nodeContainer) {
                const imgElement = nodeContainer.querySelector('img');
                if (imgElement && imgElement.src && !imgElement.src.includes('error')) {
                    // logger.debugSample(() => `[影像小助手] 透過 DOM 檢測到影像 | ID: ${node.id}`);
                    result.hasValidImage = true;
                    result.isValid = true;
                }
            }
        }

        return result;
    }

    /**
     * 檢查節點是否有有效影像
     * @param {object} node - LiteGraph節點物件
     * @returns {boolean} 是否有有效影像
     */
    hasValidImage(node) {
        if (!node) return false;

        // 檢查節點型別是否允許
        if (!this._isAllowedNodeType(node)) {
            return false;
        }

        // 檢查節點是否有imgs屬性
        if (!node.imgs || !Array.isArray(node.imgs) || node.imgs.length === 0) {
            return false;
        }

        // 取得目前顯示的影像
        const imageIndex = node.imageIndex || 0;
        return imageIndex >= 0 && imageIndex < node.imgs.length && node.imgs[imageIndex] != null;
    }

    /**
     * 取得節點目前顯示的影像物件
     * @param {object} node - LiteGraph節點物件
     * @returns {object|null} 返回影像物件或null
     */
    getNodeImage(node) {
        // 檢查節點型別是否允許
        if (!this._isAllowedNodeType(node)) {
            return null;
        }

        const state = this._checkNodeAndCanvasState(node);

        if (!state.isValid) {
            return null;
        }

        // 返回目前顯示的影像
        const imageIndex = node.imageIndex || 0;
        return node.imgs[imageIndex];
    }

    /**
     * 初始化影像小助手
     */
    async initialize() {
        if (this.initialized) return true;

        try {
            // 檢查總開關的初始狀態
            const initialEnabled = app.ui.settings.getSettingValue("PromptAssistant.Features.ImageCaption");
            window.FEATURES.imageCaption = initialEnabled !== undefined ? initialEnabled : true;

            // 只在除錯模式下記錄初始化狀態
            logger.debug(`影像反推功能初始化 | 狀態:${window.FEATURES.imageCaption ? "啟用" : "停用"}`);

            // 註冊節點選擇監聽器
            this.registerNodeSelectionListener();

            // 標記為已初始化
            this.initialized = true;
            logger.log("影像小助手初始化完成");
            return true;
        } catch (error) {
            logger.error(() => `影像小助手初始化失敗 | 錯誤: ${error.message}`);
            this.initialized = false;
            return false;
        }
    }

    /**
     * 註冊節點選擇事件監聽
     */
    registerNodeSelectionListener() {
        if (!app.canvas) {
            logger.error("畫布未初始化，無法註冊節點選擇事件監聽器");
            return;
        }

        // 如果已經註冊過選擇事件處理器，則不再重複註冊
        if (app.canvas._imageCaptionSelectionHandler) {
            logger.debug("影像小助手節點選擇監聽器已存在，跳過註冊");
            return;
        }

        // 建立選擇事件處理器
        const selectionHandler = (selected_nodes) => {
            // 當總開關或影像反推功能關閉時，跳過所有節點處理
            if (!window.FEATURES || !window.FEATURES.enabled || !window.FEATURES.imageCaption) {
                return;
            }

            // 處理空選擇情況
            if (!selected_nodes || Object.keys(selected_nodes).length === 0) {
                return;
            }

            // 處理選取的節點
            for (const nodeId in selected_nodes) {
                const node = app.canvas.graph._nodes_by_id[nodeId];
                if (!node || node.id === -1) continue;

                // 移除初始化標記判斷，每次選取都重新檢測節點狀態
                this.checkAndSetupNode(node);
            }
        };

        // 儲存原始的選擇事件處理器
        if (app.canvas.onSelectionChange && app.canvas.onSelectionChange !== selectionHandler) {
            app.canvas._originalImageCaptionSelectionChange = app.canvas.onSelectionChange;
        }

        // 設定新的選擇事件處理器
        app.canvas._imageCaptionSelectionHandler = selectionHandler;

        // 新增到LiteGraph的事件系統
        if (app.canvas.graph) {
            app.canvas.graph._imageCaptionNodeSelectionChange = selectionHandler;
        }

        logger.debug("影像小助手節點選擇監聽器註冊成功");

        // 初始檢查目前選取的節點
        if (app.canvas.selected_nodes && Object.keys(app.canvas.selected_nodes).length > 0) {
            selectionHandler(app.canvas.selected_nodes);
        }
    }

    /**
     * 檢查節點並設定小助手
     */
    checkAndSetupNode(node) {
        // 檢查總開關和影像反推功能開關狀態
        if (!window.FEATURES || !window.FEATURES.enabled || !window.FEATURES.imageCaption) {
            return;
        }

        // 檢查節點是否有效
        if (!node) return;

        // 檢查節點型別是否允許
        if (!this._isAllowedNodeType(node)) {
            return;
        }

        // 檢查節點是否已被刪除（只有在刪除時才清理例項）
        if (!app.canvas || !app.canvas.graph || !app.canvas.graph._nodes_by_id[node.id]) {
            // 節點已被刪除，清理例項
            this.cleanup(node.id);
            return;
        }

        // 檢查節點和畫布狀態
        const nodeState = this._checkNodeAndCanvasState(node);

        // 如果節點摺疊或畫布縮放過小，隱藏已存在的例項但不建立新例項
        if (nodeState.isCollapsed || nodeState.isLowQuality) {
            if (ImageCaption.hasInstance(node.id)) {
                const instance = ImageCaption.getInstance(node.id);
                if (instance) {
                    this.updateAssistantVisibility(instance);
                }
            }
            return;
        }

        // 驗證現有例項是否有效
        const existingInstance = ImageCaption.getInstance(node.id);
        const isElementValid = existingInstance && existingInstance.element && document.body.contains(existingInstance.element);
        const isVueMode = nodeMountService.isVueNodesMode();

        // 在 Vue 模式下，element 可能掛載在節點容器內而不是 body
        const isVueElementValid = isVueMode && existingInstance && existingInstance.element &&
            document.querySelector(`[data-node-id="${node.id}"]`)?.contains(existingInstance.element);

        if (existingInstance && (isElementValid || isVueElementValid)) {
            // 例項有效，更新其顯示狀態（內部會處理圖片檢測）
            this.updateAssistantVisibility(existingInstance);
        } else {
            // 例項無效或不存在，清理並強制建立（白名單機制）
            if (existingInstance) {
                this.cleanup(node.id);
            }

            // 建立新的小助手例項
            const assistant = this.setupNodeAssistant(node);
            if (assistant) {
                logger.debug(() => `[影像小助手] 預掛載成功 | ID: ${node.id} | 等待影像載入...`);
            }
        }
    }

    /**
     * 為節點設定小助手
     */
    setupNodeAssistant(node) {
        if (!node) return null;

        // 建立小助手例項
        const assistant = this.createAssistant(node);
        if (assistant) {
            // 初始化顯示狀態
            this.showAssistantUI(assistant);
            return assistant;
        }
        return null;
    }

    /**
     * 建立小助手例項
     */
    createAssistant(node) {
        // 檢查節點是否有效
        if (!node || !node.id || node.id === -1) {
            return null;
        }

        // 檢查是否已存在例項
        if (ImageCaption.hasInstance(node.id)) {
            return ImageCaption.getInstance(node.id);
        }

        // 儲存 nodeId 用於動態取得節點
        const nodeId = node.id;

        // 建立小助手物件
        const assistant = {
            nodeId: nodeId,
            buttons: {},
            isActive: false,
            isTransitioning: false,
            isDestroyed: false,
            _eventCleanupFunctions: [],
            _timers: {},
            // 儲存初始節點引用作為後備（Vue Node 2.0 子圖切換場景）
            _initialNode: node
        };

        // 動態取得節點的 getter，避免持有已刪除節點的引用
        // 【修復】優先從 graph 取得，失敗時退回到初始引用（解決子圖切換時畫布未同步問題）
        Object.defineProperty(assistant, 'node', {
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

        // 建立UI
        this.createAssistantUI(assistant);

        // 新增到例項集合
        ImageCaption.addInstance(nodeId, assistant);

        // 設定節點摺疊狀態監聽
        this._setupNodeCollapseListener(assistant);

        // 設定畫布縮放監聽
        this._setupCanvasScaleListener(assistant);

        // 顯示小助手
        this.updateAssistantVisibility(assistant);

        return assistant;
    }

    /**
     * 建立小助手UI
     */
    createAssistantUI(assistant) {
        // 【修復】使用 nodeId 作為有效性檢查，避免因畫布切換時 getter 返回 null 導致建立失敗
        if (!assistant?.nodeId) return null;

        try {
            // 取得位置設定
            let locationSetting = app.ui.settings.getSettingValue(
                "ImageCaption.Location"
            );

            // 根據不同的渲染模式自動分配互不衝突的最佳位置
            if (nodeMountService.isVueNodesMode()) {
                locationSetting = ANCHOR_POSITION.BOTTOM_RIGHT_H; // Vue模式右下角避開ID
            } else {
                locationSetting = ANCHOR_POSITION.BOTTOM_LEFT_H; // LiteGraph模式保持左下角
            }

            // Create AssistantContainer instance
            const container = new AssistantContainer({
                nodeId: assistant.nodeId,
                type: 'image', // Uses image-assistant-container class
                anchorPosition: locationSetting,
                enableDragSort: true,
                onButtonOrderChange: (order) => {
                    // Order preservation handled by container
                },
                shouldCollapse: () => {
                    return !this._checkAssistantActiveState(assistant);
                }
            });

            // Render
            const containerEl = container.render();

            // Set Icon
            const mainIcon = ResourceManager.getIcon('icon-main.svg');
            if (mainIcon && container.indicator) {
                container.indicator.innerHTML = '';
                container.indicator.appendChild(mainIcon);
            }

            // Save references
            assistant.container = container;
            assistant.element = containerEl;
            assistant.innerContent = container.content;
            assistant.hoverArea = container.hoverArea;
            assistant.indicator = container.indicator;
            assistant.buttons = {};

            // Sync state properties
            Object.defineProperty(assistant, 'isCollapsed', {
                get: () => container.isCollapsed,
                set: (val) => {
                    if (val) container.collapse(); else container.expand();
                }
            });
            Object.defineProperty(assistant, 'isTransitioning', {
                get: () => container.isTransitioning,
                set: (val) => { container.isTransitioning = val; }
            });

            // Add buttons
            this.addFunctionButtons(assistant);

            // Restore order
            container.restoreOrder();

            // 初始設定
            // 注意：原始程式碼設定位置固定並追加到 body
            // AssistantContainer 建立元素但不掛載。
            // 原始程式碼：
            // containerDiv.style.position = 'fixed';
            // document.body.appendChild(containerDiv);

            // 我們遵循原始邏輯，將 Image Assistant 追加到 body
            containerEl.style.position = 'fixed';
            containerEl.style.zIndex = '1';
            document.body.appendChild(containerEl);

            // 延遲設定位置
            // 優化：使用 requestAnimationFrame 確保在下一次重繪前更新位置
            requestAnimationFrame(() => {
                this._setupUIPosition(assistant);
                if (container) container.updateDimensions();
            });

            // 摺疊/展開設定由 container 處理
            // 移除手動事件設定

            return containerEl;

        } catch (error) {
            logger.error(`影像小助手UI建立失敗 | ID: ${assistant.nodeId} | ${error.message}`);
            return null;
        }
    }

    /**
     * 新增功能按鈕
     */
    addFunctionButtons(assistant) {
        if (!assistant?.element) return;

        // 建立反推按鈕（中文）
        const buttonZh = this.addButtonWithIcon(assistant, {
            id: 'caption_zh',
            title: '反推提示詞（中文）',
            icon: 'icon-caption-zh',
            onClick: async (e, assistant) => {
                e.preventDefault();
                e.stopPropagation();
                await this.handleImageAnalysis(assistant, 'zh');
            },
            // 新增中文反推按鈕的右鍵選單
            contextMenu: async (assistant) => {
                // 取得服務列表和目前啟用狀態
                let services = [];
                let currentVLMService = null;
                let currentVLMModel = null;

                // 取得中文反推規則
                let activePromptId = null;
                let visionPrompts = [];

                try {
                    // 取得服務列表
                    const servicesResp = await fetch(APIService.getApiUrl('/services'));
                    if (servicesResp.ok) {
                        const servicesData = await servicesResp.json();
                        if (servicesData.success) {
                            services = servicesData.services || [];
                        }
                    }

                    // 取得目前啟用的VLM服務和模型
                    const vlmResp = await fetch(APIService.getApiUrl('/config/vision'));
                    if (vlmResp.ok) {
                        const vlmConfig = await vlmResp.json();
                        currentVLMService = vlmConfig.provider || null;
                        currentVLMModel = vlmConfig.model || null;
                    }

                    // 取得中文反推規則
                    const response = await fetch(APIService.getApiUrl('/config/system_prompts'));
                    if (response.ok) {
                        const data = await response.json();
                        activePromptId = data.active_prompts?.vision_zh || null;

                        if (data.vision_prompts) {
                            const originalOrder = Object.keys(data.vision_prompts);
                            originalOrder.forEach(key => {
                                if (key.startsWith('vision_zh')) {
                                    const prompt = data.vision_prompts[key];
                                    const showIn = prompt.showIn || ['frontend', 'node'];

                                    // 僅當設定包含 'frontend' 時才在前端選單顯示
                                    if (showIn.includes('frontend')) {
                                        visionPrompts.push({
                                            id: key,
                                            name: prompt.name || key,
                                            category: prompt.category || '',
                                            showIn: showIn,
                                            isActive: key === activePromptId
                                        });
                                    }
                                }
                            });
                            visionPrompts.sort((a, b) =>
                                originalOrder.indexOf(a.id) - originalOrder.indexOf(b.id)
                            );
                        }
                    }
                } catch (error) {
                    logger.error(() => `取得中文反推設定失敗: ${error.message}`);
                }

                // 建立服務選單項(只顯示有VLM模型的服務)
                const serviceMenuItems = services
                    .filter(service => service.vlm_models && service.vlm_models.length > 0)
                    .map(service => {
                        const isCurrentService = currentVLMService === service.id;

                        // 建立模型子選單
                        const modelChildren = (service.vlm_models || []).map(model => {
                            const isCurrentModel = isCurrentService && currentVLMModel === model.name;
                            return {
                                label: model.display_name || model.name,
                                icon: `<span class="pi ${isCurrentModel ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                                onClick: async (context) => {
                                    try {
                                        const res = await fetch(APIService.getApiUrl('/services/current'), {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ service_type: 'vlm', service_id: service.id, model_name: model.name })
                                        });
                                        if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                        const modelLabel = model.display_name || model.name;
                                        UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name} - ${modelLabel}`);
                                        logger.log(`視覺服務切換 | 服務: ${service.name} | 模型: ${modelLabel}`);
                                    } catch (err) {
                                        logger.error(`切換視覺模型失敗: ${err.message}`);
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
                                        body: JSON.stringify({ service_type: 'vlm', service_id: service.id })
                                    });
                                    if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                    UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name}`);
                                    logger.log(`視覺服務切換 | 服務: ${service.name}`);
                                } catch (err) {
                                    logger.error(`切換視覺服務失敗: ${err.message}`);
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
                        try {
                            const response = await fetch(APIService.getApiUrl('/config/active_prompt'), {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ type: 'vision_zh', prompt_id: prompt.id })
                            });
                            if (response.ok) {
                                UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${prompt.name}`);
                            } else {
                                throw new Error(`伺服器返回錯誤: ${response.status}`);
                            }
                        } catch (error) {
                            logger.error(`切換中文反推提示詞失敗: ${error.message}`);
                            UIToolkit.showStatusTip(context.buttonElement, 'error', `切換失敗: ${error.message}`);
                        }
                    }
                });

                // 按分類分組規則
                const uncategorizedPrompts = visionPrompts.filter(p => !p.category);
                const categorizedPrompts = visionPrompts.filter(p => p.category);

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
        });

        // 建立反推按鈕（英文）
        const buttonEn = this.addButtonWithIcon(assistant, {
            id: 'caption_en',
            title: '反推提示詞（英文）',
            icon: 'icon-caption-en',
            onClick: async (e, assistant) => {
                e.preventDefault();
                e.stopPropagation();
                await this.handleImageAnalysis(assistant, 'en');
            },
            // 新增英文反推按鈕的右鍵選單
            contextMenu: async (assistant) => {
                // 取得服務列表和目前啟用狀態
                let services = [];
                let currentVLMService = null;
                let currentVLMModel = null;

                // 取得英文反推規則
                let activePromptId = null;
                let visionPrompts = [];

                try {
                    // 取得服務列表
                    const servicesResp = await fetch(APIService.getApiUrl('/services'));
                    if (servicesResp.ok) {
                        const servicesData = await servicesResp.json();
                        if (servicesData.success) {
                            services = servicesData.services || [];
                        }
                    }

                    // 取得目前啟用的VLM服務和模型
                    const vlmResp = await fetch(APIService.getApiUrl('/config/vision'));
                    if (vlmResp.ok) {
                        const vlmConfig = await vlmResp.json();
                        currentVLMService = vlmConfig.provider || null;
                        currentVLMModel = vlmConfig.model || null;
                    }

                    // 取得英文反推規則
                    const response = await fetch(APIService.getApiUrl('/config/system_prompts'));
                    if (response.ok) {
                        const data = await response.json();
                        activePromptId = data.active_prompts?.vision_en || null;

                        if (data.vision_prompts) {
                            const originalOrder = Object.keys(data.vision_prompts);
                            originalOrder.forEach(key => {
                                if (key.startsWith('vision_en')) {
                                    const prompt = data.vision_prompts[key];
                                    const showIn = prompt.showIn || ['frontend', 'node'];

                                    // 僅當設定包含 'frontend' 時才在前端選單顯示
                                    if (showIn.includes('frontend')) {
                                        visionPrompts.push({
                                            id: key,
                                            name: prompt.name || key,
                                            category: prompt.category || '',
                                            showIn: showIn,
                                            isActive: key === activePromptId
                                        });
                                    }
                                }
                            });
                            visionPrompts.sort((a, b) =>
                                originalOrder.indexOf(a.id) - originalOrder.indexOf(b.id)
                            );
                        }
                    }
                } catch (error) {
                    logger.error(`取得英文反推設定失敗: ${error.message}`);
                }

                // 建立服務選單項(只顯示有VLM模型的服務)
                const serviceMenuItems = services
                    .filter(service => service.vlm_models && service.vlm_models.length > 0)
                    .map(service => {
                        const isCurrentService = currentVLMService === service.id;

                        // 建立模型子選單
                        const modelChildren = (service.vlm_models || []).map(model => {
                            const isCurrentModel = isCurrentService && currentVLMModel === model.name;
                            return {
                                label: model.display_name || model.name,
                                icon: `<span class="pi ${isCurrentModel ? 'pi-check-circle active-status' : 'pi-circle-off inactive-status'}"></span>`,
                                onClick: async (context) => {
                                    try {
                                        const res = await fetch(APIService.getApiUrl('/services/current'), {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ service_type: 'vlm', service_id: service.id, model_name: model.name })
                                        });
                                        if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                        const modelLabel = model.display_name || model.name;
                                        UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name} - ${modelLabel}`);
                                        logger.log(`視覺服務切換 | 服務: ${service.name} | 模型: ${modelLabel}`);
                                    } catch (err) {
                                        logger.error(`切換視覺模型失敗: ${err.message}`);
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
                                        body: JSON.stringify({ service_type: 'vlm', service_id: service.id })
                                    });
                                    if (!res.ok) throw new Error(`伺服器返回錯誤: ${res.status}`);
                                    UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${service.name}`);
                                    logger.log(`視覺服務切換 | 服務: ${service.name}`);
                                } catch (err) {
                                    logger.error(`切換視覺服務失敗: ${err.message}`);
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
                        try {
                            const response = await fetch(APIService.getApiUrl('/config/active_prompt'), {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ type: 'vision_en', prompt_id: prompt.id })
                            });
                            if (response.ok) {
                                UIToolkit.showStatusTip(context.buttonElement, 'success', `已切換到: ${prompt.name}`);
                            } else {
                                throw new Error(`伺服器返回錯誤: ${response.status}`);
                            }
                        } catch (error) {
                            logger.error(`切換英文反推提示詞失敗: ${error.message}`);
                            UIToolkit.showStatusTip(context.buttonElement, 'error', `切換失敗: ${error.message}`);
                        }
                    }
                });

                // 按分類分組規則
                const uncategorizedPrompts = visionPrompts.filter(p => !p.category);
                const categorizedPrompts = visionPrompts.filter(p => p.category);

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
        });

        // Create buttons


        if (buttonZh) {
            assistant.container.addButton(buttonZh, 'caption_zh');
        }
        if (buttonEn) {
            assistant.container.addButton(buttonEn, 'caption_en');
        }
    }

    // ---流式輸出輔助方法---

    /**
     * 建立流式顯示浮層
     /**
     * 建立節點內嵌流式顯示容器
     */
    _createStreamingOverlay(assistant) {
        try {
            const nodeId = assistant.node?.id;
            // 策略1：優先嚐試取得 Vue 節點容器
            let mountContainer = document.querySelector(`[data-node-id="${nodeId}"]`);
            let isLiteGraph = false;

            if (!mountContainer) {
                // 策略2：LiteGraph 模式，使用 Body 掛載 + Fixed 定位實現“裁切隔離”
                mountContainer = document.body;
                isLiteGraph = true;
            }

            // 建立外層容器
            const container = document.createElement('div');
            container.className = 'node-streaming-text-container';
            if (isLiteGraph) {
                container.classList.add('is-litegraph');
            }

            // 建立文字內容容器
            const content = document.createElement('div');
            content.className = 'node-streaming-text-content';

            container.appendChild(content);
            mountContainer.appendChild(container);

            // LiteGraph 模式：啟動幀同步位置鎖定
            let syncHandler = null;
            if (isLiteGraph) {
                const syncPos = () => {
                    if (!assistant.streamingOverlay || !assistant.streamingOverlay.container) return;
                    this._syncLiteGraphPosition(assistant, container);
                    syncHandler = requestAnimationFrame(syncPos);
                };
                syncHandler = requestAnimationFrame(syncPos);
            }

            // 觸發入場動畫
            requestAnimationFrame(() => {
                container.classList.add('show');
            });

            return { container, content, isLiteGraph, syncHandler };
        } catch (error) {
            logger.error(`建立流式顯示容器失敗: ${error.message}`);
            return null;
        }
    }

    /**
     * LiteGraph 模式下的位置與幾何同步 (Viewport 絕對定位)
     */
    _syncLiteGraphPosition(assistant, container) {
        const node = assistant.node;
        if (!node || !app.canvas) return;

        const ds = app.canvas.ds;
        const pos = node.pos;
        const size = node.size;
        const scale = ds?.scale || 1;

        // 1. 取得節點左上角的螢幕座標
        let screenX, screenY;
        if (ds && typeof ds.canvas_to_screen === 'function') {
            const screenPos = ds.canvas_to_screen(pos[0], pos[1]);
            screenX = screenPos[0];
            screenY = screenPos[1];
        } else {
            screenX = (pos[0] + (ds?.offset?.[0] || 0)) * scale;
            screenY = (pos[1] + (ds?.offset?.[1] || 0)) * scale;
        }

        // 2. 同步幾何尺寸：將節點的邏輯寬度、高度轉換成螢幕物理畫素
        // 關鍵點：容器的寬高必須隨 scale 同步，才能防止文字“溢位”節點物理邊界
        const physicalWidth = size[0] * scale;
        const physicalHeight = 100 * scale; // 邏輯高度 100px 轉換為物理畫素

        // 3. 計算對齊位置
        // 底部工具欄高度邏輯值為 35px，轉換後為 35 * scale
        const bottomOffset = 35 * scale;
        const top = screenY + (size[1] * scale) - bottomOffset - physicalHeight;

        // 4. 應用樣式到同步容器
        container.style.width = `${physicalWidth - 16 * scale}px`; // 減去邊緣間距
        container.style.height = `${physicalHeight}px`;
        container.style.left = `${screenX + 8 * scale}px`;
        container.style.top = `${top}px`;

        // 5. 同步內容縮放：確保字號隨節點大小變化
        // 注意：我們透過改變容器的 fontSize 來影響內容。
        // content 容器內部使用相對單位或依靠父級繼承。
        const content = container.querySelector('.node-streaming-text-content');
        if (content) {
            content.style.fontSize = `${10 * scale}px`;
            content.style.lineHeight = `${1.6}`;
        }
    }

    /**
     * 移除流式內嵌容器
     */
    _removeStreamingOverlay(assistant, overlayObj) {
        if (!overlayObj || !overlayObj.container) return;
        const { container, syncHandler } = overlayObj;

        // 停止同步迴圈
        if (syncHandler) {
            cancelAnimationFrame(syncHandler);
        }

        try {
            container.classList.remove('show');
            setTimeout(() => {
                if (container.parentNode) {
                    container.parentNode.removeChild(container);
                }
            }, 300);
        } catch (error) {
            logger.error(`移除流式容器失敗: ${error.message}`);
            if (container.parentNode) container.parentNode.removeChild(container);
        }
    }

    /**
     * 處理影像分析
     */
    async handleImageAnalysis(assistant, lang) {
        // 儲存目前請求ID，用於取消操作
        let currentRequestId = null;

        try {
            const node = assistant.node;

            // Vue Node 2.0 模式：從 DOM 取得目前顯示的影像
            // 傳統 LiteGraph 模式：使用 node.imgs 屬性
            let currentImage = null;
            const isVueMode = nodeMountService.isVueNodesMode();

            if (isVueMode) {
                // Vue Node 2.0 模式：從節點容器的 DOM 中取得影像
                const nodeContainer = document.querySelector(`[data-node-id="${node.id}"]`);
                if (nodeContainer) {
                    // 查詢節點容器內的 img 元素（優先查詢預覽影像）
                    const imgElement = nodeContainer.querySelector('img');
                    if (imgElement && imgElement.src) {
                        // 使用 DOM 中的影像 src
                        currentImage = imgElement.src;
                        logger.debug(`[影像小助手-Vue模式] 從DOM取得影像 | 節點ID: ${node.id}`);
                    }
                }
            }

            // 如果 Vue 模式未找到影像，或者是傳統模式，使用 node.imgs
            if (!currentImage) {
                if (!node.imgs || node.imgs.length === 0) {
                    throw new Error('未找到有效的影像');
                }
                currentImage = node.imgs[node.imageIndex || 0];
                if (!currentImage) {
                    throw new Error('未找到有效的影像');
                }
            }

            // 取得按鈕元素
            const buttonId = lang === 'en' ? 'caption_en' : 'caption_zh';
            const buttonElement = assistant.buttons[buttonId];
            if (!buttonElement) {
                throw new Error('未找到按鈕元素');
            }

            // 檢查按鈕是否已經處於處理狀態，如果是，則取消目前請求
            if (buttonElement.classList.contains('button-processing') && assistant.currentRequestId) {
                // 取消目前請求
                await APIService.cancelRequest(assistant.currentRequestId);

                // 顯示取消提示
                UIToolkit.showStatusTip(
                    buttonElement,
                    'info',
                    '反推已取消',
                    { x: buttonElement.getBoundingClientRect().left + buttonElement.offsetWidth / 2, y: buttonElement.getBoundingClientRect().top }
                );

                // 重置按鈕狀態
                this._setButtonState(assistant, buttonId, 'processing', false);

                // 恢復其他按鈕狀態
                Object.keys(assistant.buttons).forEach(id => {
                    if (id !== buttonId) {
                        this._setButtonState(assistant, id, 'disabled', false);
                    }
                });

                // 更新小助手狀態為非啟用狀態
                this._updateAssistantActiveState(assistant, false);

                // 清除目前請求ID
                assistant.currentRequestId = null;

                return;
            }

            // 設定目前按鈕為處理中狀態
            this._setButtonState(assistant, buttonId, 'processing', true);

            // 停用其他按鈕
            Object.keys(assistant.buttons).forEach(id => {
                if (id !== buttonId) {
                    this._setButtonState(assistant, id, 'disabled', true);
                }
            });

            // 更新小助手狀態為啟用狀態
            this._updateAssistantActiveState(assistant, true);

            // 顯示載入狀態提示
            const tipMessage = lang === 'en' ? "反推提示詞...（英文）" : "反推提示詞...（中文）";
            UIToolkit.showStatusTip(
                buttonElement,
                'loading',
                tipMessage,
                { x: buttonElement.getBoundingClientRect().left + buttonElement.offsetWidth / 2, y: buttonElement.getBoundingClientRect().top }
            );

            // 生成請求ID
            // 生成請求ID
            currentRequestId = APIService.generateRequestId('icap', null, node.id);
            // 儲存到assistant物件中，以便取消操作
            assistant.currentRequestId = currentRequestId;

            // 將影像轉換為Base64
            let imageBase64;
            try {
                imageBase64 = await APIService.imageToBase64(currentImage);
                if (!imageBase64) {
                    throw new Error('影像轉換失敗');
                }
            } catch (e) {
                throw new Error(`影像轉換失敗: ${e.message || e}`);
            }

            // 確保影像資料格式正確
            if (typeof imageBase64 !== 'string') {
                throw new Error(`影像資料型別錯誤: ${typeof imageBase64}`);
            }

            // 確保影像資料是Base64格式
            if (!imageBase64.startsWith('data:image')) {
                imageBase64 = `data:image/jpeg;base64,${imageBase64}`;
            }

            // 取得目前啟用的提示詞內容
            let promptContent = '';
            try {
                const response = await fetch(APIService.getApiUrl('/config/system_prompts'));
                if (response.ok) {
                    const data = await response.json();
                    const activePromptKey = `vision_${lang}`;
                    const activePromptId = data.active_prompts?.[activePromptKey];
                    if (activePromptId && data.vision_prompts?.[activePromptId]) {
                        promptContent = data.vision_prompts[activePromptId].content;
                    }
                }
                if (!promptContent) {
                    throw new Error(`未找到有效的 ${lang === 'zh' ? '中文' : '英文'} 反推提示詞`);
                }
            } catch (error) {
                throw new Error(`取得反推規則失敗: ${error.message}`);
            }

            // 根據開關選擇流式或阻塞式 API
            let result;
            let fullContent = '';

            if (FEATURES.enableStreaming !== false) {
                // 建立內嵌流式物件
                const overlayObj = this._createStreamingOverlay(assistant);
                if (!overlayObj) {
                    logger.error("[影像小助手] 無法建立內嵌流式顯示物件");
                    return;
                }
                assistant.streamingOverlay = overlayObj;
                // 使用流式 API 呼叫影像分析服務
                result = await APIService.llmAnalyzeImageStream(
                    imageBase64,
                    promptContent,
                    currentRequestId,
                    (chunk) => {
                        // 流式回撥：實時更新浮層內容
                        fullContent += chunk;
                        if (assistant.streamingOverlay && assistant.streamingOverlay.content) {
                            const contentEl = assistant.streamingOverlay.content;

                            // 更新文字內容
                            contentEl.textContent = fullContent;

                            // 滾動容器（保持在底部）
                            const container = assistant.streamingOverlay.container;
                            container.scrollTop = container.scrollHeight;
                        }
                    }
                );

                // 確保流式內容在完成後被賦值到結果物件中
                if (result && result.success && fullContent) {
                    if (!result.data) result.data = {};
                    result.data.description = fullContent;
                }
            } else {
                // ---阻塞輸出：直接呼叫影像分析服務---
                result = await APIService.llmAnalyzeImage(
                    imageBase64,
                    promptContent,
                    currentRequestId
                );
            }

            // 移除流式內嵌容器
            if (assistant.streamingOverlay) {
                this._removeStreamingOverlay(assistant, assistant.streamingOverlay);
                assistant.streamingOverlay = null;
            }

            // 清除目前請求ID
            assistant.currentRequestId = null;

            // 檢查是否被取消
            if (result && result.cancelled) {
                logger.debug(`影像分析請求已取消 | ID: ${currentRequestId}`);
                return;
            }

            if (!result || !result.success) {
                const errorMsg = result?.error || '未知錯誤';
                throw new Error(errorMsg);
            }

            // 取得描述文字（優先使用流式收集的內容）
            const description = fullContent || result.data?.description;
            if (!description) {
                throw new Error('未取得到影像描述');
            }

            // 嘗試複製到剪貼簿
            let copySuccess = false;
            try {
                // 優先使用現代的 Clipboard API
                if (navigator.clipboard && window.isSecureContext) {
                    await navigator.clipboard.writeText(description);
                    copySuccess = true;
                } else {
                    // 建立一個臨時的textarea元素
                    const textarea = document.createElement('textarea');
                    textarea.value = description;
                    textarea.style.position = 'fixed';
                    textarea.style.left = '0';
                    textarea.style.top = '0';
                    textarea.style.opacity = '0';
                    document.body.appendChild(textarea);

                    // 嘗試聚焦並選取文字
                    textarea.focus();
                    textarea.select();
                    textarea.setSelectionRange(0, textarea.value.length);

                    // 嘗試複製
                    try {
                        copySuccess = document.execCommand('copy');
                    } catch (err) {
                        logger.warn(`execCommand複製失敗: ${err.message}`);
                    }

                    // 移除臨時元素
                    document.body.removeChild(textarea);
                }

                if (!copySuccess) {
                    throw new Error('複製到剪貼簿操作未能成功執行');
                }
            } catch (copyError) {
                logger.warn(`複製到剪貼簿失敗: ${copyError.message}`);
                // 即使複製失敗也繼續執行，不丟擲錯誤，但記錄狀態
                copySuccess = false;
            }

            // 為目前影像節點建立歷史記錄
            HistoryCacheService.addHistory({
                node_id: node.id,
                input_id: "image",
                content: description,
                operation_type: 'caption',
                timestamp: Date.now(),
                request_id: currentRequestId
            });

            // 顯示成功提示
            const successMessage = copySuccess
                ? (lang === 'en' ? "反推完成，已複製到剪貼簿" : "反推完成，已複製到剪貼簿")
                : (lang === 'en' ? "反推完成，但複製失敗" : "反推完成，但複製失敗");

            UIToolkit.showStatusTip(
                buttonElement,
                copySuccess ? 'success' : 'warning',
                successMessage,
                { x: buttonElement.getBoundingClientRect().left + buttonElement.offsetWidth / 2, y: buttonElement.getBoundingClientRect().top }
            );

            // 限制Toast顯示的文字長度
            const maxLength = 40;
            const truncatedDescription = description.length > maxLength
                ? description.substring(0, maxLength) + '...'
                : description;

            // 顯示Toast提示
            app.extensionManager.toast.add({
                severity: copySuccess ? "success" : "info",
                summary: copySuccess
                    ? (lang === 'en' ? "影像反推完成（英文），請使用 ctrl+v 貼上" : "影像反推完成（中文），請使用 ctrl+v 貼上")
                    : (lang === 'en' ? "影像反推完成（英文），但複製失敗，請手動複製" : "影像反推完成（中文），但複製失敗，請手動複製"),
                detail: truncatedDescription,
                life: 5000
            });

            // 如果複製失敗，建立一個對話方塊顯示結果，允許使用者手動複製
            if (!copySuccess) {
                this._showCopyDialog(description, lang);
            }

        } catch (error) {
            // 清除目前請求ID
            assistant.currentRequestId = null;

            logger.error(`影像分析失敗: ${error.message}`);

            // 取得按鈕元素
            const buttonId = lang === 'en' ? 'caption_en' : 'caption_zh';
            const buttonElement = assistant.buttons[buttonId];

            if (buttonElement) {
                // 顯示錯誤提示
                UIToolkit.showStatusTip(
                    buttonElement,
                    'error',
                    error.message,
                    { x: buttonElement.getBoundingClientRect().left + buttonElement.offsetWidth / 2, y: buttonElement.getBoundingClientRect().top }
                );
            };

            app.extensionManager.toast.add({
                severity: "error",
                summary: lang === 'en' ? "Error" : "錯誤",
                detail: error.message,
                life: 3000
            });
        } finally {
            // 取得按鈕ID
            const buttonId = lang === 'en' ? 'caption_en' : 'caption_zh';

            // 重置目前按鈕狀態
            this._setButtonState(assistant, buttonId, 'processing', false);

            // 恢復其他按鈕狀態
            Object.keys(assistant.buttons).forEach(id => {
                if (id !== buttonId) {
                    this._setButtonState(assistant, id, 'disabled', false);
                }
            });

            // 更新小助手狀態為非啟用狀態
            this._updateAssistantActiveState(assistant, false);
        }
    }

    /**
     * 顯示覆制對話方塊
     * 當剪貼簿API失敗時，提供一個對話方塊讓使用者手動複製內容
     */
    _showCopyDialog(content, lang) {
        // 建立對話方塊容器
        const dialogContainer = document.createElement('div');
        dialogContainer.className = 'image-assistant-copy-dialog';

        // 建立標題
        const title = document.createElement('div');
        title.className = 'image-assistant-copy-dialog-title';
        title.textContent = '由於剪貼簿許可權被限制，請手動點選複製提示詞內容';
        dialogContainer.appendChild(title);

        // 建立關閉按鈕
        const closeButton = document.createElement('button');
        closeButton.className = 'image-assistant-copy-dialog-close';
        closeButton.onclick = () => {
            document.body.removeChild(dialogContainer);
        };

        // 新增關閉圖示
        UIToolkit.addIconToButton(closeButton, 'pi-times', '關閉');
        dialogContainer.appendChild(closeButton);

        // 建立文字區域
        const contentArea = document.createElement('textarea');
        contentArea.className = 'image-assistant-copy-dialog-textarea';
        contentArea.value = content;
        contentArea.readOnly = true;
        dialogContainer.appendChild(contentArea);

        // 建立複製按鈕
        const copyButton = document.createElement('button');
        copyButton.className = 'image-assistant-copy-dialog-copy-btn';
        copyButton.textContent = '複製到剪貼簿';
        copyButton.onclick = () => {
            contentArea.select();
            try {
                const success = document.execCommand('copy');
                if (success) {
                    copyButton.textContent = '複製成功!';
                    // 複製成功後，延遲500ms關閉彈窗，讓使用者看到成功提示
                    setTimeout(() => {
                        if (document.body.contains(dialogContainer)) {
                            document.body.removeChild(dialogContainer);
                        }
                    }, 500);
                } else {
                    copyButton.textContent = '複製失敗，請手動選擇和複製';
                    contentArea.focus();
                }
            } catch (err) {
                copyButton.textContent = '複製失敗，請手動選擇和複製';
                contentArea.focus();
            }
        };
        dialogContainer.appendChild(copyButton);

        // 新增到文件
        document.body.appendChild(dialogContainer);

        // 聚焦內容區域，使使用者可以立即複製
        setTimeout(() => {
            contentArea.focus();
            contentArea.select();
        }, 100);
    }

    /**
     * 設定按鈕狀態
     */
    _setButtonState(assistant, buttonId, stateType, value = true) {
        try {
            const button = assistant.buttons[buttonId];
            if (!button) return;

            const stateClass = `button-${stateType}`;

            if (value) {
                button.classList.add(stateClass);
                // 如果是停用狀態，新增disabled屬性
                if (stateType === 'disabled') {
                    button.setAttribute('disabled', 'disabled');
                }
            } else {
                button.classList.remove(stateClass);
                // 如果取消停用狀態，移除disabled屬性
                if (stateType === 'disabled') {
                    button.removeAttribute('disabled');
                }
            }

            // 更新按鈕可點選狀態
            this._updateButtonClickability(button, stateType, value);

        } catch (error) {
            logger.error(`按鈕狀態 | 設定失敗 | 按鈕:${buttonId} | 狀態:${stateType} | 錯誤:${error.message}`);
        }
    }

    /**
     * 更新按鈕可點選狀態
     */
    _updateButtonClickability(button, stateType, value) {
        // 檢查按鈕是否處於停用狀態
        const isDisabled = button.classList.contains('button-disabled');

        // 處理中的按鈕仍然可點選（用於取消操作）
        const isProcessing = button.classList.contains('button-processing');

        if (isDisabled) {
            // 如果按鈕被停用，阻止點選事件
            button.style.pointerEvents = 'none';
        } else {
            // 恢復點選事件，包括處理中的按鈕
            button.style.pointerEvents = 'auto';
        }
    }

    /**
     * 檢查小助手是否有按鈕處於啟用狀態
     */
    _checkAssistantActiveState(assistant) {
        if (!assistant || !assistant.buttons) return false;

        // 0. 檢查是否正在切換彈窗（切換期間不允許摺疊）
        if (PopupManager._isTransitioning) {

            return true;
        }

        // 1. 檢查右鍵選單是否可見（並且屬於目前 assistant）
        if (buttonMenu.isMenuVisible && buttonMenu.menuContext?.widget === assistant) {

            return true;
        }

        // 2. 檢查 PopupManager 的活動彈窗是否屬於目前 assistant
        if (PopupManager.activePopupInfo?.buttonInfo?.widget === assistant) {

            return true;
        }

        // 3. 檢查按鈕的 active/processing 狀態
        for (const buttonId in assistant.buttons) {
            const button = assistant.buttons[buttonId];
            if (button.classList.contains('button-active') ||
                button.classList.contains('button-processing')) {

                return true;
            }
        }

        return false;
    }

    /**
     * 更新小助手啟用狀態
     */
    _updateAssistantActiveState(assistant, isActive) {
        if (!assistant) return;

        // 更新啟用狀態
        assistant.isActive = isActive;

        // 如果啟用，強制顯示小助手
        if (isActive) {
            this.showAssistantUI(assistant);
        } else {
            // 如果不再啟用，先更新可見性
            this.updateAssistantVisibility(assistant);

            // 然後手動觸發自動摺疊（如果小助手仍然可見且處於展開狀態）
            if (assistant.element &&
                assistant.element.style.display !== 'none' &&
                !assistant.isCollapsed &&
                !assistant.isTransitioning) {
                // 延遲一點時間再觸發摺疊，讓使用者有時間看到結果
                setTimeout(() => {
                    this.triggerAutoCollapse(assistant);
                }, 1500); // 1.5秒後自動摺疊，給使用者足夠時間檢視結果
            }
        }
    }

    /**
     * 顯示小助手UI
     */
    showAssistantUI(assistant) {
        if (!assistant?.element) return;

        // 避免重複顯示
        if (assistant.element.classList.contains('image-assistant-show')) {
            // 確保元素可見
            assistant.element.style.display = 'flex';
            assistant.element.style.opacity = '1';
            return;
        }

        // 直接顯示，無動畫過渡
        assistant.element.style.opacity = '1';
        assistant.element.style.display = 'flex';
        assistant.element.classList.add('image-assistant-show');

        // 確保懸停區域可見（用於摺疊狀態下的互動）
        if (assistant.isCollapsed && assistant.hoverArea) {
            assistant.hoverArea.style.display = 'block';
        }

        // 重置過渡狀態
        assistant.isTransitioning = false;

        // 只有當明確不是摺疊狀態時才觸發自動摺疊
        if (!assistant.isCollapsed) {
            this.triggerAutoCollapse(assistant);
        }
    }

    /**
     * 隱藏小助手UI
     */
    hideAssistantUI(assistant) {
        if (!assistant?.element) return;

        // 清除自動摺疊定時器
        if (assistant._autoCollapseTimer) {
            clearTimeout(assistant._autoCollapseTimer);
            assistant._autoCollapseTimer = null;
        }

        // 隱藏元素
        assistant.element.style.display = 'none';
        assistant.element.classList.remove('image-assistant-show');

        // 重置狀態
        assistant.isTransitioning = false;
    }

    /**
     * 更新小助手可見性
     */
    updateAssistantVisibility(assistant) {
        // 檢查例項是否已銷燬
        if (!assistant || assistant.isDestroyed) return;

        // 動態取得節點
        const node = assistant.node;

        // 記錄目前顯示狀態，用於檢測變化
        const wasVisible = assistant.element &&
            assistant.element.style.display !== 'none' &&
            assistant.element.classList.contains('image-assistant-show');

        // 檢查總開關和影像反推功能開關狀態
        if (!window.FEATURES || !window.FEATURES.enabled || !window.FEATURES.imageCaption) {
            this.cleanup(assistant.nodeId);
            return;
        }

        // 檢查節點是否已被刪除
        if (!node) {
            this.cleanup(assistant.nodeId);
            return;
        }

        // 檢查節點是否已被刪除
        if (!node) {
            this.cleanup(assistant.nodeId);
            return;
        }

        // --- 修復：LiteGraph 子圖“幽靈”圖示問題 ---
        // 檢查節點所屬的 graph 是否為目前啟用的 graph
        // 如果目前處在子圖中，而節點在父圖，則應隱藏
        // 注意：app.canvas.graph 是目前檢視顯示的 graph
        if (app.canvas && app.canvas.graph && node.graph && node.graph !== app.canvas.graph) {
            // 節點不在目前顯示的 graph 中，強制隱藏
            // logger.debugSample(() => `[影像小助手] 節點不在目前檢視中，強制隱藏 | ID: ${assistant.nodeId}`);
            this.hideAssistantUI(assistant);
            return;
        }

        // 使用統一的狀態檢測方法
        const nodeState = this._checkNodeAndCanvasState(assistant.node);

        // 檢查是否有按鈕處於啟用狀態
        const hasActiveButtons = this._checkAssistantActiveState(assistant);

        // 確定新的可見性狀態
        let shouldBeVisible = true;

        // 如果有啟用的按鈕，強制顯示小助手（覆蓋其他隱藏條件）
        if (hasActiveButtons) {
            this.showAssistantUI(assistant);

            // 如果目前是摺疊狀態，則展開
            if (assistant.isCollapsed) {
                this._expandAssistant(assistant);
            }

            return;
        }

        // 如果節點摺疊或畫布縮放過小，隱藏小助手但不清理例項
        if (nodeState.isCollapsed || nodeState.isLowQuality) {
            shouldBeVisible = false;
        }

        // 如果節點沒有有效影像，隱藏小助手但不清理例項
        if (!nodeState.hasValidImage) {
            shouldBeVisible = false;

            // ---非同步影像檢測邏輯 (針對效能優化)---
            // 如果節點是支援的型別但暫時沒圖，啟動一個內部輕量級探測器
            if (!assistant._imageDetectionTimer) {
                const detectImage = () => {
                    // 檢查例項是否已被清理或節點是否已不再圖中
                    if (assistant.isDestroyed || !assistant.node) {
                        assistant._imageDetectionTimer = null;
                        return;
                    }

                    const currentState = this._checkNodeAndCanvasState(assistant.node);
                    if (currentState.hasValidImage) {
                        logger.debug(() => `[影像小助手] 非同步影像載入成功 | ID: ${assistant.nodeId}`);
                        assistant._imageDetectionTimer = null;

                        // 額外檢查：如果 element 已經丟失（可能是 Vue 重新渲染），重新初始化
                        const isVueMode = nodeMountService.isVueNodesMode();
                        const nodeContainer = isVueMode ? document.querySelector(`[data-node-id="${assistant.nodeId}"]`) : null;
                        const isElementPresent = isVueMode ? nodeContainer?.contains(assistant.element) : document.body.contains(assistant.element);

                        if (!assistant.element || !isElementPresent) {
                            this.checkAndSetupNode(assistant.node);
                        } else {
                            this.updateAssistantVisibility(assistant);
                        }
                    } else {
                        // 繼續等待，每秒檢測一次 (開銷極低)
                        assistant._imageDetectionTimer = setTimeout(detectImage, 1000);
                    }
                };
                assistant._imageDetectionTimer = setTimeout(detectImage, 1000);
            }
        } else {
            // 已有影像，清理探測定時器
            if (assistant._imageDetectionTimer) {
                clearTimeout(assistant._imageDetectionTimer);
                assistant._imageDetectionTimer = null;
            }
        }

        // 跳過正在過渡的例項，避免動畫中斷
        if (assistant.isTransitioning) {
            return;
        }

        // 根據可見性狀態更新UI
        if (shouldBeVisible) {
            // 條件滿足時顯示小助手
            this.showAssistantUI(assistant);
        } else {
            // 隱藏小助手
            this.hideAssistantUI(assistant);
        }
    }

    /**
     * 展開小助手
     */

    _expandAssistant(assistant) {
        if (assistant && assistant.container) {
            assistant.container.expand();
        }
    }


    /**
     * 觸發自動摺疊
     */

    triggerAutoCollapse(assistant) {
        if (assistant && assistant.container) {
            assistant.container.collapse();
        }
    }




    /**
     * 新增帶圖示的按鈕
     */
    addButtonWithIcon(assistant, config) {
        if (!assistant?.element || !assistant?.innerContent) return null;

        const { id, title, icon, onClick, contextMenu } = config;

        // 建立按鈕
        const button = document.createElement('button');
        button.className = 'image-assistant-button';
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

                // 即使按鈕正在處理中也允許點選，用於取消操作
                // 如果按鈕被停用，不執行操作
                if (button.classList.contains('button-disabled')) {
                    return;
                }

                // 執行點選回撥
                onClick(e, assistant);
            });
        }

        // 新增右鍵選單（如果有）
        if (contextMenu && typeof contextMenu === 'function') {
            this._setupButtonContextMenu(button, contextMenu, assistant);
        }

        // 儲存引用
        if (id) {
            assistant.buttons[id] = button;
        }

        return button;
    }

    /**
     * 設定UI位置
     * 支援 Vue node2.0 和 litegraph.js 兩種渲染模式
     */
    _setupUIPosition(assistant) {
        if (!assistant?.element || !assistant?.node) return;

        const containerDiv = assistant.element;
        const renderMode = nodeMountService.detectRenderMode();

        // 儲存渲染模式到assistant
        assistant._renderMode = renderMode;

        if (renderMode === RENDER_MODE.VUE_NODES) {
            // Vue node2.0 模式：使用相對定位掛載到節點容器內
            this._setupUIPositionVueNodes(assistant, containerDiv);
        } else {
            // litegraph.js 模式：使用fixed定位和畫布座標計算
            this._setupUIPositionLitegraph(assistant, containerDiv);
        }
    }

    /**
     * Vue node2.0 模式下的定位邏輯
     */
    _setupUIPositionVueNodes(assistant, containerDiv) {
        const containerInfo = nodeMountService.findImageNodeContainer(assistant.node);

        if (!containerInfo || !containerInfo.container) {
            logger.warn(`[影像小助手-Vue定位] 未找到節點容器 | ID: ${assistant.node.id}`);
            // 降級到litegraph模式
            this._setupUIPositionLitegraph(assistant, containerDiv);
            return;
        }

        const { container: nodeContainer } = containerInfo;

        // Vue模式：使用絕對定位，掛載到節點容器內（右側對齊，無需上移避讓由於左側的ID）
        containerDiv.style.position = 'absolute';
        containerDiv.style.right = '6px';
        containerDiv.style.bottom = '6px';
        containerDiv.style.left = 'auto';
        containerDiv.style.top = 'auto';
        containerDiv.style.zIndex = '10';

        // 移除fixed定位相關樣式
        containerDiv.style.transform = 'none';

        // 新增Vue模式標記類
        containerDiv.classList.add('vue-node-mode');

        // 從document.body移除（如果之前掛載過）
        if (containerDiv.parentElement === document.body) {
            document.body.removeChild(containerDiv);
        }

        // 掛載到節點容器
        nodeContainer.appendChild(containerDiv);

        // 新增清理函式
        assistant._eventCleanupFunctions = assistant._eventCleanupFunctions || [];
        assistant._eventCleanupFunctions.push(() => {
            if (containerDiv && containerDiv.parentElement) {
                containerDiv.parentElement.removeChild(containerDiv);
            }
        });

        logger.debug(`[影像小助手-Vue定位] 完成 | 節點ID: ${assistant.node.id}`);
    }

    /**
     * litegraph.js 模式下的定位邏輯（原有邏輯）
     */
    _setupUIPositionLitegraph(assistant, containerDiv) {
        // 更新位置的函式
        const updatePosition = () => {
            if (!assistant.element || !assistant.node) return;

            try {
                const canvas = app.canvas;
                // 如果canvas未初始化，延遲重試
                if (!canvas) {
                    requestAnimationFrame(() => updatePosition());
                    return;
                }

                // 取得畫布縮放比例
                const scale = canvas.ds.scale;

                // 取得節點邊界
                const [nodeX, nodeY, nodeWidth, nodeHeight] = assistant.node.getBounding();

                // 計算內部偏移量（用於將小助手放在節點內部）
                const INNER_OFFSET_X = 6; // 水平偏移量
                const INNER_OFFSET_Y = 6; // 垂直偏移量

                // 計算定位點位置（節點左下角）
                const anchorX = nodeX + INNER_OFFSET_X;
                const anchorY = nodeY + nodeHeight - INNER_OFFSET_Y;

                // 取得畫布元素的邊界
                const rect = canvas.canvas.getBoundingClientRect();

                // 將定位點位置轉換為螢幕座標
                const canvasPoint = canvas.convertOffsetToCanvas([anchorX, anchorY]);

                if (!canvasPoint) return;

                // 計算最終的螢幕座標（考慮畫布元素的位置）
                const screenX = canvasPoint[0] + rect.left;
                const screenY = canvasPoint[1] + rect.top;

                // 設定容器位置，使其左下角與定位點對齊
                containerDiv.style.left = `${screenX}px`;
                containerDiv.style.bottom = `${window.innerHeight - screenY}px`;
                containerDiv.style.right = 'auto';
                containerDiv.style.top = 'auto';

                // 應用縮放
                containerDiv.style.setProperty('--assistant-scale', scale);

            } catch (error) {
                // 僅在首次出錯時記錄
                if (!assistant._lastPositionError) {
                    logger.error(() => `更新小助手位置失敗: ${error.message}`);
                    assistant._lastPositionError = Date.now();
                }
            }
        };

        // 初始更新位置
        updatePosition();

        // 使用防抖函式優化位置更新
        const debouncedUpdatePosition = EventManager.debounce(updatePosition, 16);

        // 新增視窗resize事件監聽
        assistant._eventCleanupFunctions = assistant._eventCleanupFunctions || [];
        const removeResizeListener = EventManager.addDOMListener(window, 'resize', debouncedUpdatePosition);
        assistant._eventCleanupFunctions.push(removeResizeListener);

        // 監聽畫布變化
        if (app.canvas) {
            // 監聽畫布重繪
            // 優化：使用requestAnimationFrame在每一幀更新位置，或者直接利用 LiteGraph 的渲染迴圈
            // 這裡為了跟隨平滑，直接在 drawBackground 鉤子中更新
            const originalDrawBackground = app.canvas.onDrawBackground;
            const onDrawWrapper = function () {
                const ret = originalDrawBackground?.apply(this, arguments);
                updatePosition();
                return ret;
            };
            app.canvas.onDrawBackground = onDrawWrapper;

            // 新增畫布重繪清理函式
            assistant._eventCleanupFunctions.push(() => {
                if (app.canvas.onDrawBackground === onDrawWrapper) {
                    app.canvas.onDrawBackground = originalDrawBackground;
                }
            });

            // 監聽節點移動
            if (assistant.node) {
                // 使用LiteGraph提供的onNodeMoved事件
                const originalOnNodeMoved = app.canvas.onNodeMoved;
                app.canvas.onNodeMoved = function (node_dragged) {
                    if (originalOnNodeMoved) {
                        originalOnNodeMoved.apply(this, arguments);
                    }

                    // 僅當移動的是目前節點時更新位置
                    if (node_dragged && node_dragged.id === assistant.node.id) {
                        updatePosition();
                    }
                };

                // 新增節點移動清理函式
                assistant._eventCleanupFunctions.push(() => {
                    if (app.canvas) {
                        app.canvas.onNodeMoved = originalOnNodeMoved;
                    }
                });

                // 為節點本身新增移動監聽（相容性處理）
                const nodeOriginalOnNodeMoved = assistant.node.onNodeMoved;
                assistant.node.onNodeMoved = function () {
                    const ret = nodeOriginalOnNodeMoved?.apply(this, arguments);
                    updatePosition();
                    return ret;
                };

                // 新增節點自身移動清理函式
                assistant._eventCleanupFunctions.push(() => {
                    if (assistant.node && nodeOriginalOnNodeMoved) {
                        assistant.node.onNodeMoved = nodeOriginalOnNodeMoved;
                    }
                });
            }

            // 監聽畫布縮放
            const originalDSModified = app.canvas.ds.onModified;
            app.canvas.ds.onModified = function (...args) {
                if (originalDSModified) {
                    originalDSModified.apply(this, args);
                }
                // 縮放時直接更新
                updatePosition();
            };

            // 新增畫布縮放清理函式
            assistant._eventCleanupFunctions.push(() => {
                if (app.canvas?.ds) {
                    app.canvas.ds.onModified = originalDSModified;
                }
            });
        }

        // 新增DOM元素清理函式
        assistant._eventCleanupFunctions.push(() => {
            if (containerDiv && document.body.contains(containerDiv)) {
                document.body.removeChild(containerDiv);
            }
        });
    }

    /**
     * 設定節點摺疊狀態監聽
     */
    _setupNodeCollapseListener(assistant) {
        if (!assistant?.node) return;

        const node = assistant.node;

        // 儲存原始的 collapse 方法
        const originalCollapse = node.collapse;

        // 重寫 collapse 方法
        node.collapse = function () {
            // 呼叫原始的 collapse 方法
            originalCollapse.apply(this, arguments);

            // 呼叫統一的可見性更新方法，而不是直接操作DOM
            const imageCaptionInstance = window.imageCaptionInstance || imageCaption;
            if (imageCaptionInstance && typeof imageCaptionInstance.updateAssistantVisibility === 'function') {
                imageCaptionInstance.updateAssistantVisibility(assistant);
            }
        };

        // 儲存清理函式
        assistant._eventCleanupFunctions.push(() => {
            // 恢復原始的 collapse 方法
            if (node.collapse !== originalCollapse) {
                node.collapse = originalCollapse;
            }
        });
    }

    /**
     * 設定畫布縮放監聽
     */
    _setupCanvasScaleListener(assistant) {
        if (!assistant?.node || !app.canvas) return;

        let lastScale = app.canvas.ds.scale;

        // 使用類方法取得閾值，確保一致性
        const threshold = this._getQualityThreshold();

        // 直接檢測縮放狀態並更新UI可見性
        const checkScaleAndUpdate = () => {
            if (!assistant.element || !assistant.node || !app.canvas) return;

            const currentScale = app.canvas.ds.scale;
            const threshold = imageCaption._getQualityThreshold(); // 修復：使用全域性例項的方法
            const epsilon = 0.001; // 增加容差值

            // 計算與上次縮放的差值
            const scaleDiff = Math.abs(currentScale - lastScale);

            // 更新上次縮放值
            lastScale = currentScale;

            // 判斷目前畫質狀態（使用容差值）
            const isCurrentlyLowQuality = currentScale <= threshold + epsilon;

            // 無條件更新UI可見性，讓_checkNodeAndCanvasState方法決定是否顯示
            this.updateAssistantVisibility(assistant);
        };

        // 確保立即響應
        const immediateUpdate = checkScaleAndUpdate;

        // 監聽畫布的滑鼠滾輪事件（縮放）
        const wheelHandler = (e) => {
            if (e.ctrlKey || e.metaKey) {
                // 立即更新並安排延遲檢查
                immediateUpdate();
                setTimeout(immediateUpdate, 50);
            }
        };

        // 監聽畫布的觸控事件（移動端縮放）
        const touchHandler = (e) => {
            if (e.touches && e.touches.length === 2) {
                // 立即更新並安排延遲檢查
                immediateUpdate();
                setTimeout(immediateUpdate, 50);
            }
        };

        // 新增事件監聽器
        const canvas = app.canvas.canvas;
        if (canvas) {
            canvas.addEventListener('wheel', wheelHandler, { passive: true });
            canvas.addEventListener('touchmove', touchHandler, { passive: true });
        }

        // 定期檢查縮放變化
        const scaleCheckInterval = setInterval(immediateUpdate, 50);

        // 初始檢查一次目前狀態
        immediateUpdate();

        // 儲存清理函式
        assistant._eventCleanupFunctions.push(() => {
            if (canvas) {
                canvas.removeEventListener('wheel', wheelHandler);
                canvas.removeEventListener('touchmove', touchHandler);
            }
            clearInterval(scaleCheckInterval);
        });

        // 監聽畫布縮放事件（直接監聽ds.scale變化）
        const originalDSScale = Object.getOwnPropertyDescriptor(app.canvas.ds, 'scale');
        if (originalDSScale && originalDSScale.set) {
            const originalSetter = originalDSScale.set;

            Object.defineProperty(app.canvas.ds, 'scale', {
                get: originalDSScale.get,
                set: function (value) {
                    // 取得舊值
                    const oldValue = this.scale;
                    const threshold = imageCaption._getQualityThreshold();

                    // 呼叫原始setter
                    originalSetter.call(this, value);

                    // 檢測是否跨越了閾值邊界
                    const epsilon = 0.001;
                    const crossedThreshold =
                        (oldValue <= threshold + epsilon && value > threshold + epsilon) ||
                        (oldValue > threshold + epsilon && value <= threshold + epsilon);

                    if (crossedThreshold) {
                        // 如果跨越了閾值，只記錄一次日誌
                        // 使用靜態變數記錄上次跨越閾值的時間，避免短時間內重複輸出
                        const now = Date.now();
                        if (!ImageCaption._lastThresholdCrossTime || now - ImageCaption._lastThresholdCrossTime > 500) {
                            logger.log(`[影像小助手-縮放監聽] 跨越閾值 | 舊值: ${oldValue.toFixed(4)} | 新值: ${value.toFixed(4)} | 閾值: ${threshold}`);
                            ImageCaption._lastThresholdCrossTime = now;
                        }
                    }

                    // 無論是否跨越閾值，都立即更新
                    immediateUpdate();

                    // 多次檢查確保狀態正確應用
                    setTimeout(immediateUpdate, 10);
                    setTimeout(immediateUpdate, 50);
                    setTimeout(() => {
                        // 更新所有已存在的影像小助手例項
                        ImageCaption.instances.forEach((instance) => {
                            if (instance && instance.node) {
                                imageCaption.updateAssistantVisibility(instance);
                            }
                        });
                    }, 100);
                },
                configurable: true
            });

            // 新增清理函式
            assistant._eventCleanupFunctions.push(() => {
                if (app.canvas && app.canvas.ds) {
                    Object.defineProperty(app.canvas.ds, 'scale', originalDSScale);
                }
            });
        }
    }

    /**
     * 設定展開摺疊事件
     */
    _setupCollapseExpandEvents(assistant) {
        // Event handling is delegated to AssistantContainer
    }



    /**
     * 設定按鈕右鍵選單
     * @param {HTMLElement} button 按鈕元素
     * @param {Function} getMenuItems 取得選單項的函式
     * @param {Object} assistant 小助手例項
     */
    _setupButtonContextMenu(button, getMenuItems, assistant) {
        if (!button || typeof getMenuItems !== 'function') return;

        // 確保assistant物件具有正確的型別標識，方便右鍵選單關閉時識別
        assistant.type = 'image_caption_assistant';

        const cleanup = buttonMenu.setupButtonMenu(button, () => {
            return getMenuItems(assistant);
        }, { widget: assistant, buttonElement: button }); // 傳遞正確的上下文

        if (cleanup) {
            assistant._eventCleanupFunctions = assistant._eventCleanupFunctions || [];
            assistant._eventCleanupFunctions.push(cleanup);
        }
    }

    // ---靜態方法---
    /**
     * 新增例項到管理器
     */
    static addInstance(nodeId, assistant) {
        if (nodeId != null && assistant != null) {
            this.instances.set(String(nodeId), assistant);
            return true;
        }
        return false;
    }

    /**
     * 取得例項
     */
    static getInstance(nodeId) {
        if (nodeId == null) return null;

        // 確保nodeId是字串型別
        const key = String(nodeId);
        const instance = this.instances.get(key);


        return instance;
    }

    /**
     * 檢查例項是否存在
     */
    static hasInstance(nodeId) {
        if (nodeId == null) return false;
        // 確保nodeId是字串型別
        return this.instances.has(String(nodeId));
    }

    /**
     * 清理小助手例項
     * @param {string|null} nodeId - 節點ID，如果為null則清理所有例項
     * @param {boolean} silent - 是否靜默清理（不輸出日誌）
     */
    cleanup(nodeId = null, silent = false) {
        // 如果正在切換工作流，完全清理影像小助手例項
        if (window.PROMPT_ASSISTANT_WORKFLOW_SWITCHING) {
            // 簡化日誌：工作流切換期間不逐條列印節點清理日誌

            if (nodeId === null) {
                // 清理所有例項，並從集合中移除
                const instanceCount = ImageCaption.instances.size;
                if (instanceCount > 0) {
                    ImageCaption.instances.forEach((assistant, id) => {
                        this._cleanupSingleInstance(assistant);
                    });
                    // 清空例項集合
                    ImageCaption.instances.clear();
                }
            } else {
                // 清理特定節點例項
                const searchId = String(nodeId);
                const keysToDelete = Array.from(ImageCaption.instances.keys())
                    .filter(key => key === searchId || key.startsWith(`${searchId}_`));

                keysToDelete.forEach(key => {
                    const assistant = ImageCaption.instances.get(key);
                    if (assistant) {
                        this._cleanupSingleInstance(assistant);
                        ImageCaption.instances.delete(key);
                    }
                });
            }

            return;
        }

        try {
            if (nodeId === null) {
                // 清理所有例項
                const instanceCount = ImageCaption.instances.size;
                if (instanceCount > 0) {
                    ImageCaption.instances.forEach((assistant, id) => {
                        this._cleanupSingleInstance(assistant);
                    });
                    ImageCaption.instances.clear();
                    if (!silent) {
                        logger.log(`清理所有影像小助手例項 | 數量: ${instanceCount}`);
                    }
                }
            } else {
                // 清理指定節點的所有例項
                const searchId = String(nodeId);
                const keysToDelete = Array.from(ImageCaption.instances.keys())
                    .filter(key => key === searchId || key.startsWith(`${searchId}_`));

                keysToDelete.forEach(key => {
                    const assistant = ImageCaption.instances.get(key);
                    if (assistant) {
                        this._cleanupSingleInstance(assistant);
                        ImageCaption.instances.delete(key);
                        if (!silent) {
                            logger.log(`清理影像小助手例項 | 鍵: ${key}`);
                        }
                    }
                });
            }
        } catch (error) {
            logger.error(`清理影像小助手例項失敗 | ${error.message}`);
        }
    }

    /**
     * 清理單個例項的內部方法
     * @param {object} assistant - 小助手例項
     */
    _cleanupSingleInstance(assistant) {
        if (!assistant) return;

        // 標記例項為已銷燬
        assistant.isDestroyed = true;

        try {
            // 清理DOM元素
            if (assistant.element && assistant.element.parentNode) {
                assistant.element.parentNode.removeChild(assistant.element);
            }

            // 清理事件監聽器
            if (assistant._eventCleanupFunctions && Array.isArray(assistant._eventCleanupFunctions)) {
                assistant._eventCleanupFunctions.forEach(cleanup => {
                    if (typeof cleanup === 'function') {
                        cleanup();
                    }
                });
                assistant._eventCleanupFunctions = [];
            }

            // 清理定時器
            if (assistant._timers) {
                Object.values(assistant._timers).forEach(timer => {
                    if (timer) {
                        clearTimeout(timer);
                    }
                });
                assistant._timers = {};
            }

            if (assistant._imageDetectionTimer) {
                clearTimeout(assistant._imageDetectionTimer);
                assistant._imageDetectionTimer = null;
            }

            // 清理引用（node 屬性為動態 getter，無需手動清理）
            assistant.element = null;
            assistant.innerContent = null;
            assistant.hoverArea = null;
            assistant.indicator = null;
            assistant.buttons = {};
        } catch (error) {
            logger.error(`清理單個例項失敗 | ${error.message}`);
        }
    }

    /**
     * 統一控制總開關功能
     */
    async toggleGlobalFeature(enable, force = false) {
        // 更新狀態
        const oldValue = window.FEATURES.imageCaption;
        window.FEATURES.imageCaption = enable;

        // 狀態未變化時不執行操作，除非force為true
        if (!force && oldValue === enable) {
            return;
        }

        // 僅當狀態變化或強制執行時才記錄日誌
        if (oldValue !== enable || force) {
            logger.log(`影像反推功能 | 動作:${enable ? "啟用" : "停用"}`);
        }

        try {
            if (enable) {
                // === 啟用影像反推功能 ===
                // 確保管理器已初始化
                if (!EventManager.initialized) {
                    EventManager.init();
                }

                // 1. 重置節點初始化標記，準備重新檢測
                if (app.canvas && app.canvas.graph) {
                    const nodes = app.canvas.graph._nodes || [];
                    nodes.forEach(node => {
                        if (node) {
                            node._imageCaptionInitialized = false;
                        }
                    });

                    // 2. 如果開啟了自動建立，立即掃描所有有效節點
                    const icCreationMode = app.ui.settings.getSettingValue("PromptAssistant.Settings.ImageCaptionCreationMode") || "auto";
                    if (icCreationMode === "auto") {
                        nodes.forEach(node => {
                            if (node && this.hasValidImage(node) && !node._imageCaptionInitialized) {
                                node._imageCaptionInitialized = true;
                                this.checkAndSetupNode(node);
                            }
                        });
                    }
                }

                // 3. 設定或恢復節點選擇事件監聽
                this.registerNodeSelectionListener();

                // 4. 檢查目前選取的節點
                if (app.canvas && app.canvas.selected_nodes) {
                    app.canvas._imageCaptionSelectionHandler(app.canvas.selected_nodes);
                }
            } else {
                // === 停用影像反推功能 ===
                // 1. 清理所有例項
                this.cleanup(null, true);
            }

            // 更新按鈕可見性
            if (window.FEATURES.updateButtonsVisibility) {
                window.FEATURES.updateButtonsVisibility();
            }
        } catch (error) {
            logger.error(`影像小助手功能開關操作失敗 | 錯誤: ${error.message}`);
        }
    }

    /**
     * 更新所有例項的預設尺寸
     * 當功能開關或設定變更時呼叫，觸發容器的常量佈局計算邏輯
     */
    updateAllInstancesWidth() {
        logger.debug(`[影像小助手] 觸發所有例項尺寸重算 | 例項數量: ${ImageCaption.instances.size}`);

        ImageCaption.instances.forEach((assistant) => {
            if (assistant && assistant.container && typeof assistant.container.updateDimensions === 'function') {
                assistant.container.updateDimensions();
            }
        });
    }

}

// 建立單例例項
const imageCaption = new ImageCaption();


// 匯出
export { imageCaption, ImageCaption };