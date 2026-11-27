/**
 * 小助手設定服務
 * 負責管理小助手的設定選項，提供開關控制功能
 */

import { app } from "../../../../scripts/app.js";
import { logger } from '../utils/logger.js';
import { PromptAssistant } from "./PromptAssistant.js";
import { ImageCaption } from "./imageCaption.js";
import { EventManager } from "../utils/eventManager.js";
import { ResourceManager } from "../utils/resourceManager.js";
import { HistoryCacheService, TagCacheService, TranslateCacheService, CACHE_CONFIG } from "../services/cache.js";
import { UIToolkit } from "../utils/UIToolkit.js";
import { FEATURES, handleFeatureChange } from "../services/features.js";
import { APIService } from "../services/api.js";
import {
    UI_LANGUAGE_SETTING_ID,
    getStoredUiLanguage,
    persistUiLanguage,
    ensureUiLocaleLoaded,
    tUI,
    patchToastLocalization,
    syncGlobalUiLocalization,
    LANGUAGE_OPTIONS
} from "../utils/uiI18n.js";

import { createProviderSettingsWidget } from "./providerSettings.js";
import { createComfySelect } from "./comfySelect.js";
import { rulesConfigManager } from "./rulesConfigManager.js";
import {
    createSettingsDialog,
    closeModalWithAnimation,
    createFormGroup,
    createInputGroup,
    createSelectGroup,
    createHorizontalFormGroup,
    createLoadingButton
} from "./uiComponents.js";

// 標記是否是首次載入頁面
let isFirstLoad = true;

function localizeSettingsPayload(payload) {
    if (Array.isArray(payload)) {
        return payload.map(item => localizeSettingsPayload(item));
    }

    if (!payload || typeof payload !== "object") {
        return payload;
    }

    const localized = {};
    for (const [key, value] of Object.entries(payload)) {
        if (key === "category" && Array.isArray(value)) {
            localized[key] = value.map(item => tUI(item, item));
            continue;
        }

        if (["name", "tooltip", "text", "summary", "detail"].includes(key) && typeof value === "string") {
            localized[key] = tUI(value, value);
            continue;
        }

        if (typeof value === "function") {
            localized[key] = value;
            continue;
        }

        localized[key] = localizeSettingsPayload(value);
    }

    return localized;
}

// ---服務選擇器設定---
const SERVICE_TYPES = {
    translate: {
        name: tUI('翻譯'),
        configEndpoint: '/config/translate',
        serviceType: 'translate',
        filterKey: 'llm_models',
    },
    llm: {
        name: tUI('提示詞優化'),
        configEndpoint: '/config/llm',
        serviceType: 'llm',
        filterKey: 'llm_models',
    },
    vlm: {
        name: tUI('影像反推'),
        configEndpoint: '/config/vision',
        serviceType: 'vlm',
        filterKey: 'vlm_models',
    }
};

// ---服務選擇器---
const serviceSelector = {
    _servicesCache: null,
    _cacheTime: 0,
    _cacheDuration: 2000,
    _modelCache: new Map(),
    _modelCacheDuration: 30000,

    clearCache() {
        this._servicesCache = null;
        this._cacheTime = 0;
        this._modelCache.clear();
        logger.debug('服務與模型列表快取已清除');
    },

    async getServices(forceRefresh = false) {
        const now = Date.now();
        if (!forceRefresh && this._servicesCache && (now - this._cacheTime) < this._cacheDuration) {
            return this._servicesCache;
        }

        try {
            const response = await fetch(APIService.getApiUrl('/services'));
            if (response.ok) {
                const data = await response.json();
                if (data.success) {
                    this._servicesCache = data.services || [];
                    this._cacheTime = now;
                    return this._servicesCache;
                }
            }
        } catch (error) {
            logger.error(`取得服務列表失敗: ${error.message}`);
        }
        return [];
    },

    filterKey(type) {
        return type === 'vlm' ? 'vlm_models' : 'llm_models';
    },

    apiModelKey(type) {
        return type === 'vlm' ? 'vlm' : 'llm';
    },

    serviceById(services, serviceId) {
        return services.find((service) => service.id === serviceId) || null;
    },

    configuredModels(service, type) {
        const models = service?.[this.filterKey(type)] || [];
        return models
            .map((item) => (typeof item === 'string' ? item : item?.name))
            .filter(Boolean);
    },

    defaultModel(service, type) {
        const models = service?.[this.filterKey(type)] || [];
        const chosen = models.find((item) => item && item.is_default) || models[0];
        if (!chosen) return '';
        return typeof chosen === 'string' ? chosen : chosen.name || '';
    },

    async getCurrentService(type) {
        const config = SERVICE_TYPES[type];
        if (!config) return { serviceId: '', model: '' };

        try {
            const response = await fetch(APIService.getApiUrl(config.configEndpoint));
            if (response.ok) {
                const data = await response.json();
                return {
                    serviceId: data.provider || '',
                    model: data.model || '',
                };
            }
        } catch (error) {
            logger.error(`取得${config.name}目前服務失敗: ${error.message}`);
        }
        return { serviceId: '', model: '' };
    },

    async setCurrentService(type, serviceId, model) {
        const config = SERVICE_TYPES[type];
        if (!config || !serviceId) return false;

        try {
            const body = {
                service_type: config.serviceType,
                service_id: serviceId,
            };
            if (model) body.model_name = model;
            const response = await fetch(APIService.getApiUrl('/services/current'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });

            if (response.ok) {
                logger.log(`${config.name}服務切換 | 服務ID: ${serviceId} | 模型: ${model || '(預設)'}`);
                window.dispatchEvent(new CustomEvent('pa-service-changed', {
                    detail: { service_type: config.serviceType, service_id: serviceId, model_name: model }
                }));
                return true;
            }
        } catch (error) {
            logger.error(`切換${config.name}服務失敗: ${error.message}`);
        }
        return false;
    },

    async getAvailableModels(type, serviceId, forceRefresh = false) {
        const config = SERVICE_TYPES[type];
        if (!config || !serviceId) return [];

        const cacheKey = `${type}:${serviceId}`;
        const now = Date.now();
        const cached = this._modelCache.get(cacheKey);
        if (!forceRefresh && cached && (now - cached.time) < this._modelCacheDuration) {
            return cached.models;
        }

        let names = [];
        try {
            const response = await fetch(
                APIService.getApiUrl(`/services/${encodeURIComponent(serviceId)}/models?model_type=${this.apiModelKey(type)}`)
            );
            if (response.ok) {
                const data = await response.json();
                const models = data.models?.[this.apiModelKey(type)] || [];
                names = models
                    .map((item) => (typeof item === 'string' ? item : item?.name))
                    .filter(Boolean);
            }
        } catch (error) {
            logger.warn(`取得 ${serviceId} 模型列表失敗，改用已設定模型: ${error.message}`);
        }

        if (!names.length) {
            const services = await this.getServices();
            names = this.configuredModels(this.serviceById(services, serviceId), type);
        }

        const unique = [...new Set(names)];
        this._modelCache.set(cacheKey, { time: now, models: unique });
        return unique;
    },

    async ensureModel(serviceId, modelType, modelName) {
        if (!serviceId || !modelName) return;
        const resolvedType = modelType === 'vlm' ? 'vlm' : 'llm';

        try {
            const detailResponse = await fetch(APIService.getApiUrl(`/services/${encodeURIComponent(serviceId)}`));
            if (!detailResponse.ok) return;
            const detail = await detailResponse.json();
            const service = detail.service || {};
            const exists = this.configuredModels(service, resolvedType).includes(modelName);
            if (!exists) {
                await fetch(APIService.getApiUrl(`/services/${encodeURIComponent(serviceId)}/models`), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        model_type: resolvedType,
                        model_name: modelName,
                        temperature: 0.7,
                        top_p: 0.9,
                        max_tokens: 4096,
                    }),
                });
            }
        } catch (error) {
            logger.error(`加入模型失敗: ${error.message}`);
            throw error;
        }
    },
};

app.paServiceSelector = serviceSelector;

// ---版本檢查工具函式---

// 版本檢查狀態快取
let versionCheckCache = {
    checked: false,        // 是否已檢查過
    latestVersion: null,   // 最新版本號
    hasUpdate: false       // 是否有更新
};

/**
 * 從 jsDelivr 取得最新版本號（透過讀取 pyproject.toml）
 * @returns {Promise<string|null>} 返回最新版本號，格式如 "1.2.3"，失敗返回 null
 */
async function fetchLatestVersion() {
    // 如果已經檢查過，直接返回快取結果
    if (versionCheckCache.checked) {
        return versionCheckCache.latestVersion;
    }

    try {
        const response = await fetch('https://cdn.jsdelivr.net/gh/yawiii/ComfyUI-Prompt-Assistant@main/pyproject.toml', {
            cache: 'no-cache'
        });

        if (!response.ok) {
            logger.warn(`[版本檢查] 請求失敗: ${response.status}`);
            versionCheckCache.checked = true;
            return null;
        }

        const tomlContent = await response.text();
        const versionMatch = tomlContent.match(/^version\s*=\s*["']([^"']+)["']/m);
        const version = versionMatch ? versionMatch[1] : null;

        // 快取檢查結果
        versionCheckCache.checked = true;
        versionCheckCache.latestVersion = version;

        return version;
    } catch (error) {
        logger.warn(`[版本檢查] 取得失敗: ${error.message}`);
        versionCheckCache.checked = true;
        return null;
    }
}

/**
 * 比較兩個版本號
 * @param {string} v1 - 第一個版本號
 * @param {string} v2 - 第二個版本號
 * @returns {number} v1 > v2 返回 1，v1 < v2 返回 -1，v1 === v2 返回 0
 */
function compareVersion(v1, v2) {
    // 將版本號分割為數字陣列
    const parts1 = v1.split('.').map(n => parseInt(n, 10) || 0);
    const parts2 = v2.split('.').map(n => parseInt(n, 10) || 0);

    // 確保兩個陣列長度相同
    const maxLength = Math.max(parts1.length, parts2.length);

    for (let i = 0; i < maxLength; i++) {
        const num1 = parts1[i] || 0;
        const num2 = parts2[i] || 0;

        if (num1 > num2) return 1;
        if (num1 < num2) return -1;
    }

    return 0;
}


// ====================== 設定管理 ======================

/**
 * 建立服務選擇器下拉框
 * @param {string} type - 服務型別: 'translate' | 'llm' | 'vlm'
 * @param {string} label - 顯示名稱
 * @returns {HTMLElement} 設定行元素
 */
function createServiceSelector(type, label) {
    const pair = document.createElement("div");
    pair.className = "pa-service-pair";

    const providerSelect = createComfySelect({ ariaLabel: `${label} Provider` });
    const modelSelect = createComfySelect({ ariaLabel: `${label} Model` });
    pair.append(providerSelect.element, modelSelect.element);

    const state = {
        services: [],
        generation: 0,
        applying: false,
        providerHasOptions: false,
        modelHasOptions: false,
    };

    const fillSelect = (select, options, selected, emptyText, key) => {
        select.setOptions(options, selected, emptyText);
        state[key] = options.length > 0;
        select.setDisabled(!state[key]);
    };

    const setSelectsBusy = (busy) => {
        providerSelect.setDisabled(busy || !state.providerHasOptions);
        modelSelect.setDisabled(busy || !state.modelHasOptions);
    };

    const chooseProvider = (services, currentId) => {
        if (currentId && services.some((service) => service.id === currentId)) return currentId;
        const withModels = services.find((service) => serviceSelector.configuredModels(service, type).length > 0);
        return (withModels || services[0])?.id || "";
    };

    const applySelection = async (serviceId, modelName) => {
        if (!serviceId || !modelName || state.applying) return;
        state.applying = true;
        setSelectsBusy(true);
        try {
            await serviceSelector.ensureModel(serviceId, type, modelName);
            const success = await serviceSelector.setCurrentService(type, serviceId, modelName);
            if (!success) logger.error(`設定${label}服務失敗`);
        } catch (error) {
            logger.error(`設定${label}服務異常: ${error.message}`);
        } finally {
            state.applying = false;
            setSelectsBusy(false);
        }
    };

    const loadModelOptions = async (serviceId, preferredModel, apply) => {
        const generation = ++state.generation;
        const service = state.services.find((item) => item.id === serviceId);
        if (!service) {
            fillSelect(modelSelect, [], "", "尚無可用模型", "modelHasOptions");
            return;
        }

        state.modelHasOptions = false;
        modelSelect.setDisabled(true);
        let names = [];
        try {
            names = await serviceSelector.getAvailableModels(type, serviceId);
        } catch (error) {
            logger.warn(`取得${label}模型失敗: ${error.message}`);
        }
        if (generation !== state.generation) return;

        const configured = serviceSelector.configuredModels(service, type);
        const allNames = [...new Set([...names, ...configured, ...(preferredModel ? [preferredModel] : [])])];
        const selected = allNames.includes(preferredModel)
            ? preferredModel
            : (serviceSelector.defaultModel(service, type) || allNames[0] || "");

        fillSelect(
            modelSelect,
            allNames.map((name) => ({ value: name, text: name })),
            selected,
            "尚無可用模型",
            "modelHasOptions",
        );

        if (apply && selected) {
            await applySelection(serviceId, selected);
        }
    };

    const updateContent = async (force = false) => {
        if (state.applying) return;
        try {
            if (force) serviceSelector.clearCache();
            const [services, current] = await Promise.all([
                serviceSelector.getServices(force),
                serviceSelector.getCurrentService(type),
            ]);
            state.services = services;

            const providerOptions = services.map((service) => ({
                value: service.id,
                text: service.name || service.id,
            }));
            const providerId = chooseProvider(services, current.serviceId);
            fillSelect(providerSelect, providerOptions, providerId, "尚無可用 Provider", "providerHasOptions");

            const selectedProvider = providerSelect.getValue();
            const preferredModel = current.serviceId === selectedProvider ? current.model : "";
            await loadModelOptions(selectedProvider, preferredModel, false);
        } catch (error) {
            logger.error(`同步${label}設定失敗: ${error.message}`);
        }
    };

    providerSelect.onChange(() => {
        const serviceId = providerSelect.getValue();
        if (!serviceId) return;
        loadModelOptions(serviceId, "", true);
    });

    modelSelect.onChange(() => {
        const serviceId = providerSelect.getValue();
        const modelName = modelSelect.getValue();
        if (!serviceId || !modelName) return;
        applySelection(serviceId, modelName);
    });

    const onConfigUpdated = () => {
        updateContent(true);
    };
    window.addEventListener("pa-config-updated", onConfigUpdated);
    window.addEventListener("pa-service-changed", onConfigUpdated);

    updateContent();
    return pair;
}

/**
 * 註冊設定選項
 * 將設定選項新增到ComfyUI設定面板
 */
export async function registerSettings() {
    try {
        await ensureUiLocaleLoaded();
        patchToastLocalization();
        syncGlobalUiLocalization();

        app.registerExtension({
            name: "PromptAssistant.Settings",
            settings: localizeSettingsPayload([
                {
                    id: UI_LANGUAGE_SETTING_ID,
                    name: "介面語言",
                    category: ["✨提示詞小助手", "系統", "介面語言"],
                    type: "combo",
                    options: LANGUAGE_OPTIONS,
                    defaultValue: "zh",
                    tooltip: "切換外掛介面語言，修改後自動重新整理頁面生效",
                    onChange: (value) => {
                        const previous = getStoredUiLanguage();
                        const normalized = persistUiLanguage(value);
                        if (normalized === previous) return;
                        logger.log(`介面語言已切換: ${normalized}`);
                        setTimeout(() => window.location.reload(), 80);
                    }
                },
                // 總開關 - 獨立控制小助手系統級功能
                {
                    id: "PromptAssistant.Features.Enabled",
                    name: "啟用小助手",
                    category: ["✨提示詞小助手", "小助手功能開關", "總開關"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "關閉後，提示詞小助手所有功能將停用",
                    onChange: async (value) => {
                        try {
                            // 取得目前狀態，用於判斷是否是初始化
                            const currentState = window.FEATURES.enabled;

                            // 只有狀態真正變化時才輸出日誌
                            if (currentState !== value) {
                                logger.log(`總開關狀態變更 | 狀態:${value ? "啟用" : "停用"}`);
                            } else {
                                // 如果狀態沒有變化，使用除錯等級日誌
                                logger.debug(`總開關狀態保持不變 | 狀態:${value ? "啟用" : "停用"}`);
                            }

                            // 更新全域性狀態
                            window.FEATURES.enabled = value;

                            // 從全域性 app 物件取得 promptAssistant 例項
                            const promptAssistantInstance = app.promptAssistant;
                            const imageCaptionInstance = app.imageCaption;

                            if (!promptAssistantInstance) {
                                logger.error("總開關切換失敗 | 錯誤:未找到PromptAssistant例項");
                                return;
                            }

                            // 根據開關狀態執行相應操作
                            if (value) {
                                // 啟用功能
                                await promptAssistantInstance.toggleGlobalFeature(true, currentState !== value);
                                if (imageCaptionInstance) {
                                    await imageCaptionInstance.toggleGlobalFeature(true, currentState !== value);
                                }

                                // 只在狀態真正變化且不是首次載入時記錄日誌和顯示提示
                                if (currentState !== value) {
                                    logger.debug("功能啟用完成");
                                    // 只在狀態發生變化且不是首次載入時顯示提示
                                    if (!isFirstLoad) {
                                        app.extensionManager.toast.add({
                                            severity: "info",
                                            summary: tUI("提示詞小助手已啟用"),
                                            life: 3000
                                        });
                                    }
                                }
                            } else {
                                // 停用功能
                                await promptAssistantInstance.toggleGlobalFeature(false, currentState !== value);
                                if (imageCaptionInstance) {
                                    await imageCaptionInstance.toggleGlobalFeature(false, currentState !== value);
                                }

                                // 只在狀態真正變化且不是首次載入時記錄日誌和顯示提示
                                if (currentState !== value) {
                                    logger.debug("功能停用完成");
                                    // 只在狀態發生變化且不是首次載入時顯示提示
                                    if (!isFirstLoad) {
                                        app.extensionManager.toast.add({
                                            severity: "warn",
                                            summary: tUI("提示詞小助手已停用"),
                                            life: 3000
                                        });
                                    }
                                }
                            }

                            // 設定首次載入標誌為 false，表示已經完成首次載入
                            isFirstLoad = false;
                        } catch (error) {
                            logger.error(`總開關切換異常 | 錯誤:${error.message}`);
                        }
                    }
                },

                // 小助手建立方式設定
                {
                    id: "PromptAssistant.Settings.CreationMode",
                    name: "小助手建立方式（提示詞）",
                    category: ["✨提示詞小助手", "系統", "提示詞小助手建立方式"],
                    type: "combo",
                    options: [
                        { text: "自動建立", value: "auto" },
                        { text: "選取節點時建立", value: "manual" }
                    ],
                    defaultValue: "auto",
                    tooltip: "自動建立：節點建立或載入時自動顯示小助手；選取節點時建立：僅選取節點時顯示",
                    onChange: (value) => {
                        logger.log(`小助手建立方式變更 | 模式:${value === 'auto' ? '自動建立' : '選取節點時建立'}`);
                        // 如果切換到自動建立，立即嘗試初始化所有節點
                        if (value === 'auto' && window.FEATURES.enabled && app.graph) {
                            const nodes = app.graph._nodes || [];
                            nodes.forEach(node => {
                                if (node && !node._promptAssistantInitialized) {
                                    app.promptAssistant.checkAndSetupNode(node);
                                }
                            });
                        }
                    }
                },

                // 反推小助手建立方式設定
                {
                    id: "PromptAssistant.Settings.ImageCaptionCreationMode",
                    name: "小助手建立方式（影像反推）",
                    category: ["✨提示詞小助手", "系統", "影像小助手建立方式"],
                    type: "combo",
                    options: [
                        { text: "自動建立", value: "auto" },
                        { text: "選取節點時建立", value: "manual" }
                    ],
                    defaultValue: "auto",
                    tooltip: "自動建立：節點建立或載入時自動顯示反推小助手；選取節點時建立：僅選取節點時顯示",
                    onChange: (value) => {
                        logger.log(`反推小助手建立方式變更 | 模式:${value === 'auto' ? '自動建立' : '選取節點時建立'}`);
                        // 如果切換到自動建立，立即嘗試初始化所有節點
                        if (value === 'auto' && window.FEATURES.enabled && window.FEATURES.imageCaption && app.graph) {
                            const nodes = app.graph._nodes || [];
                            nodes.forEach(node => {
                                if (node && !node._imageCaptionInitialized) {
                                    app.imageCaption.checkAndSetupNode(node);
                                }
                            });
                        }
                    }
                },

                // 小助手佈局（提示詞）
                {
                    id: "PromptAssistant.Location",
                    name: "小助手佈局（提示詞）",
                    category: ["✨提示詞小助手", "介面", "提示詞小助手佈局"],
                    type: "combo",
                    options: [
                        // { text: "左上（橫向）", value: "top-left-h" },
                        // { text: "左上（垂直）", value: "top-left-v" },
                        // { text: "中上（橫向）", value: "top-center-h" },
                        // { text: "⇗ ━", value: "top-right-h" },
                        // { text: "⇗ ┃", value: "top-right-v" },
                        { text: "右中（垂直）", value: "right-center-v" },
                        { text: "右下（橫向）", value: "bottom-right-h" },
                        { text: "右下（垂直）", value: "bottom-right-v" },
                        { text: "下中（橫向）", value: "bottom-center-h" },
                        { text: "左下（橫向）", value: "bottom-left-h" },
                        // { text: "左下（垂直）", value: "bottom-left-v" },
                        // { text: "左中（垂直）", value: "left-center-v" }
                    ],
                    defaultValue: "bottom-right-h", // 預設右下橫向
                    tooltip: "設定提示詞小助手在輸入框周圍的佈局和展開方向",
                    onChange: (value) => {
                        logger.log(`提示詞小助手佈局變更 | 佈局:${value}`);
                        // 通知所有例項更新佈局（透過 CSS 類處理）
                        PromptAssistant.instances.forEach(widget => {
                            if (widget.container && widget.container.setAnchorPosition) {
                                widget.container.setAnchorPosition(value);
                            }
                        });
                    }
                },
                // 小助手位置設定（影像反推）
                {
                    id: "ImageCaption.Location",
                    name: "小助手佈局（影像反推）",
                    category: ["✨提示詞小助手", "介面", "影像小助手佈局"],
                    type: "combo",
                    options: [
                        { text: "橫", value: "bottom-left-h" },
                        { text: "豎", value: "bottom-left-v" }
                    ],
                    defaultValue: "bottom-left-h", // 預設橫向
                    tooltip: "設定影像反推小助手的展開方向（位置固定在左下角）",
                    onChange: (value) => {
                        logger.log(`影像反推小助手佈局變更 | 佈局:${value}`);
                        // 通知所有例項更新佈局
                        ImageCaption.instances.forEach(assistant => {
                            if (assistant.container && assistant.container.setAnchorPosition) {
                                assistant.container.setAnchorPosition(value);
                            }
                        });
                    },
                },

                // ---服務類別設定---
                // 翻譯服務選擇
                {
                    id: "PromptAssistant.Service.Translate",
                    name: "選擇翻譯服務",
                    category: ["✨提示詞小助手", " 設定", "翻譯"],
                    tooltip: "這裡選擇的是實際執行翻譯使用的 Provider 與模型",
                    type: () => {
                        return createServiceSelector('translate', '翻譯');
                    }
                },

                // 提示詞優化服務選擇
                {
                    id: "PromptAssistant.Service.LLM",
                    name: "選擇提示詞優化服務",
                    category: ["✨提示詞小助手", " 設定", "提示詞優化"],
                    tooltip: "這裡選擇的是實際執行提示詞優化使用的 Provider 與模型",
                    type: () => {
                        return createServiceSelector('llm', '提示詞優化');
                    }
                },

                // 影像反推服務選擇
                {
                    id: "PromptAssistant.Service.VLM",
                    name: "選擇影像反推服務",
                    category: ["✨提示詞小助手", " 設定", "影像反推"],
                    tooltip: "這裡選擇的是實際執行影像反推使用的 Provider 與模型",
                    type: () => {
                        return createServiceSelector('vlm', '影像反推');
                    }
                },

                // Provider 設定（放在 設定 最上方）
                {
                    id: "PromptAssistant.ProviderSetup",
                    name: "設定 Provider",
                    category: ["✨提示詞小助手", " 設定", "Provider 設定"],
                    tooltip: "設定 LLM/VLM 的來源、API Key 與模型；下方可選擇各功能使用的 Provider/Model。",
                    type: () => createProviderSettingsWidget()
                },

                // 歷史功能（包含歷史、撤銷、重做按鈕）
                {
                    id: "PromptAssistant.Features.History",
                    name: "啟用歷史功能",
                    category: ["✨提示詞小助手", "小助手功能開關", "歷史功能"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟或關閉歷史、撤銷、重做功能",
                    onChange: (value) => {
                        const oldValue = FEATURES.history;
                        FEATURES.history = value;
                        handleFeatureChange('歷史功能', value, oldValue);
                        logger.log(`歷史功能 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 標籤工具
                {
                    id: "PromptAssistant.Features.Tag",
                    name: "啟用標籤工具",
                    category: ["✨提示詞小助手", "小助手功能開關", "標籤功能"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟或關閉標籤工具功能",
                    onChange: (value) => {
                        const oldValue = FEATURES.tag;
                        FEATURES.tag = value;
                        handleFeatureChange('標籤工具', value, oldValue);
                        logger.log(`標籤工具 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 擴寫功能
                {
                    id: "PromptAssistant.Features.Expand",
                    name: "啟用提示詞優化功能",
                    category: ["✨提示詞小助手", "小助手功能開關", "提示詞優化功能"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟或關閉提示詞優化功能",
                    onChange: (value) => {
                        const oldValue = FEATURES.expand;
                        FEATURES.expand = value;
                        handleFeatureChange('提示詞優化功能', value, oldValue);
                        logger.log(`提示詞優化功能 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 翻譯功能
                {
                    id: "PromptAssistant.Features.Translate",
                    name: "啟用翻譯功能",
                    category: ["✨提示詞小助手", "小助手功能開關", "翻譯功能"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟或關閉翻譯功能",
                    onChange: (value) => {
                        const oldValue = FEATURES.translate;
                        FEATURES.translate = value;
                        handleFeatureChange('翻譯功能', value, oldValue);
                        logger.log(`翻譯功能 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 使用翻譯快取功能
                {
                    id: "PromptAssistant.Features.UseTranslateCache",
                    name: "使用翻譯快取",
                    category: ["✨提示詞小助手", " 翻譯功能設定", "翻譯快取"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟後，如果翻譯內容翻譯過，則使用歷史翻譯結果，避免相同內容重複翻譯改變原意。如果需要重新翻譯，請隨便加一個空格即可跳過快取。",
                    onChange: (value) => {
                        const oldValue = FEATURES.useTranslateCache;
                        FEATURES.useTranslateCache = value;
                        logger.log(`使用翻譯快取 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 混合語言快取選項
                {
                    id: "PromptAssistant.Features.CacheMixedLangTranslation",
                    name: "混合語言翻譯進行快取",
                    category: ["✨提示詞小助手", " 翻譯功能設定", "混合語言快取"],
                    type: "boolean",
                    defaultValue: false,
                    tooltip: "關閉時，中英文混合內容的翻譯結果不會寫入快取，避免汙染快取。開啟後會正常快取。",
                    onChange: (value) => {
                        FEATURES.cacheMixedLangTranslation = value;
                        logger.log(`混合語言快取 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 混合語言翻譯規則
                {
                    id: "PromptAssistant.Features.MixedLangTranslateRule",
                    name: "混合語言翻譯規則",
                    category: ["✨提示詞小助手", " 翻譯功能設定", "混合語言規則"],
                    type: "combo",
                    options: [
                        { text: "翻譯成英文", value: "to_en" },
                        { text: "翻譯成中文", value: "to_zh" },
                        { text: "自動翻譯小比例語言", value: "auto_minor" },
                        { text: "自動翻譯大比例語言", value: "auto_major" }
                    ],
                    defaultValue: "to_en",
                    tooltip: "根據個人使用偏好設定混合中英文內容的翻譯規則",
                    onChange: (value) => {
                        FEATURES.mixedLangTranslateRule = value;
                        logger.log(`混合語言翻譯規則 - 已設定為:${value}`);
                    }
                },

                // 翻譯格式化選項
                {
                    id: "PromptAssistant.Features.TranslateFormatPunctuation",
                    name: "始終使用半形標點符號",
                    category: ["✨提示詞小助手", " 翻譯功能設定", "標點處理"],
                    type: "boolean",
                    defaultValue: false,
                    tooltip: "開啟後，翻譯結果會自動將中文標點符號替換成英文標點符號",
                    onChange: (value) => {
                        FEATURES.translateFormatPunctuation = value;
                        logger.log(`標點符號轉換 - 已${value ? "啟用" : "停用"}`);
                    }
                },
                {
                    id: "PromptAssistant.Features.TranslateFormatSpace",
                    name: "自動移除多餘空格",
                    category: ["✨提示詞小助手", " 翻譯功能設定", "空格處理"],
                    type: "boolean",
                    defaultValue: false,
                    tooltip: "開啟後，翻譯結果會自動移除多餘空格",
                    onChange: (value) => {
                        FEATURES.translateFormatSpace = value;
                        logger.log(`移除多餘空格 - 已${value ? "啟用" : "停用"}`);
                    }
                },
                {
                    id: "PromptAssistant.Features.TranslateFormatDots",
                    name: "移除多餘連續點號",
                    category: ["✨提示詞小助手", " 翻譯功能設定", "點號處理"],
                    type: "boolean",
                    defaultValue: false,
                    tooltip: "開啟後，翻譯結果會將多餘的“......”統一為“...”",
                    onChange: (value) => {
                        FEATURES.translateFormatDots = value;
                        logger.log(`處理連續點號 - 已${value ? "啟用" : "停用"}`);
                    }
                },
                {
                    id: "PromptAssistant.Features.TranslateFormatNewline",
                    name: "保留換行符",
                    category: ["✨提示詞小助手", " 翻譯功能設定", "換行處理"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟後，翻譯結果會盡量保持原文的換行，避免翻譯後丟失段落",
                    onChange: (value) => {
                        FEATURES.translateFormatNewline = value;
                        logger.log(`保留換行符 - 已${value ? "啟用" : "停用"}`);
                    }
                },



                // 影像反推功能
                {
                    id: "PromptAssistant.Features.ImageCaption",
                    name: "啟用影像反推功能",
                    category: ["✨提示詞小助手", "小助手功能開關", "影像反推"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟或關閉影像反推提示詞功能",
                    onChange: (value) => {
                        const oldValue = FEATURES.imageCaption;
                        FEATURES.imageCaption = value;
                        handleFeatureChange('影像反推', value, oldValue);
                        logger.log(`影像反推功能 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 節點幫助翻譯功能
                {
                    id: "PromptAssistant.Features.NodeHelpTranslator",
                    name: "啟用節點資訊翻譯",
                    category: ["✨提示詞小助手", "小助手功能開關", "節點資訊翻譯"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟或關閉ComfyUI側邊欄節點說明的翻譯功能",
                    onChange: (value) => {
                        const oldValue = FEATURES.nodeHelpTranslator;
                        FEATURES.nodeHelpTranslator = value;
                        handleFeatureChange('節點資訊翻譯', value, oldValue);
                        logger.log(`節點資訊翻譯功能 - 已${value ? "啟用" : "停用"}`);
                    }
                },
                // 系統設定
                {
                    id: "PromptAssistant.Settings.LogLevel",
                    name: "日誌等級",
                    category: ["✨提示詞小助手", "系統", "日誌等級"],
                    type: "hidden",
                    defaultValue: "0",
                    options: [
                        { text: "錯誤日誌", value: "0" },
                        { text: "基礎日誌", value: "1" },
                        { text: "詳細日誌", value: "2" }
                    ],
                    tooltip: "設定日誌輸出等級：錯誤日誌(僅錯誤)、基礎日誌(錯誤+基礎資訊)、詳細日誌(錯誤+基礎資訊+除錯資訊)",
                    onChange: (value) => {
                        const oldValue = window.FEATURES.logLevel;
                        window.FEATURES.logLevel = parseInt(value);
                        logger.setLevel(window.FEATURES.logLevel);
                        logger.log(`日誌等級已更新 | 原等級:${oldValue} | 新等級:${value}`);
                    }
                },

                // 顯示流式輸出進度
                {
                    id: "PromptAssistant.Settings.ShowStreamingProgress",
                    name: "控制檯流式輸出進度日誌",
                    category: ["✨提示詞小助手", "系統", "終端日誌"],
                    type: "boolean",
                    defaultValue: false,
                    tooltip: "開啟後，控制檯會顯示流式輸出過程，在某些終端可能導致刷屏；關閉後只顯示靜態的'生成中...'。",
                    onChange: async (value) => {
                        FEATURES.showStreamingProgress = value;
                        // 通知後端更新設定
                        try {
                            await fetch(APIService.getApiUrl('/settings/streaming_progress'), {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ enabled: value })
                            });
                        } catch (error) {
                            logger.error(`更新流式進度設定失敗: ${error.message}`);
                        }
                        logger.log(`流式輸出進度 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                // 流式輸出開關
                {
                    id: "PromptAssistant.Settings.EnableStreaming",
                    name: "流式輸出開關",
                    category: ["✨提示詞小助手", "系統", "流式體驗"],
                    type: "boolean",
                    defaultValue: true,
                    tooltip: "開啟時，翻譯、擴寫、識別等功能將以逐字生成的流式效果顯示；關閉時則恢復為全部生成後一次性顯示的阻塞模式。",
                    onChange: (value) => {
                        FEATURES.enableStreaming = value;
                        logger.log(`流式輸出開關 - 已${value ? "啟用" : "停用"}`);
                    }
                },

                {
                    id: "PromptAssistant.Settings.IconOpacity",
                    name: " 小助手圖示不透明度",
                    category: ["✨提示詞小助手", "介面", "小助手圖示"],
                    type: "slider",
                    min: 0,
                    max: 100,
                    step: 1,
                    defaultValue: 20,
                    tooltip: "設定摺疊後小助手圖示的不透明度",
                    onChange: (value) => {
                        // 將0-100的值轉換為0-1的透明度
                        const opacity = value * 0.01;
                        document.documentElement.style.setProperty('--assistant-icon-opacity', opacity);
                        logger.log(`小助手圖示不透明度已更新 | 值:${value}% | 透明度:${opacity}`);
                    },
                    onLoad: (value) => {
                        // 初始化時應用預設值
                        const opacity = value * 0.01;
                        document.documentElement.style.setProperty('--assistant-icon-opacity', opacity);
                        logger.debug(`小助手圖示不透明度初始化 | 值:${value}% | 透明度:${opacity}`);
                    }
                },

                {
                    id: "PromptAssistant.Settings.ClearCache",
                    name: "清理歷史、標籤、翻譯快取",
                    category: ["✨提示詞小助手", "系統", "清理快取"],
                    tooltip: "清理所有快取，包括歷史記錄、標籤、翻譯快取、節點說明翻譯快取",
                    type: () => {
                        const row = document.createElement("tr");
                        row.className = "promptwidget-settings-row";

                        const labelCell = document.createElement("td");
                        labelCell.className = "comfy-menu-label";
                        row.appendChild(labelCell);

                        const buttonCell = document.createElement("td");
                        const button = createLoadingButton(tUI("清理所有快取"), async () => {
                            try {
                                // 取得清理前的快取統計
                                const beforeStats = {
                                    history: HistoryCacheService.getHistoryStats(),
                                    tags: 0,
                                    translate: TranslateCacheService.getTranslateCacheStats(),
                                    nodeHelpTranslate: 0 // 節點說明翻譯快取
                                };

                                // 統計所有標籤數量
                                const tagCacheKeys = Object.keys(localStorage)
                                    .filter(key => key.startsWith(CACHE_CONFIG.TAG_KEY_PREFIX));

                                // 計算所有快取中的標籤總數
                                tagCacheKeys.forEach(key => {
                                    try {
                                        const cacheData = JSON.parse(localStorage.getItem(key));
                                        if (cacheData && typeof cacheData === 'object') {
                                            // 取得快取中的標籤數量
                                            const tagCount = Object.keys(cacheData).length;
                                            beforeStats.tags += tagCount;
                                        }
                                    } catch (e) {
                                        // 移除錯誤日誌，靜默處理解析錯誤
                                    }
                                });

                                // 統計節點說明翻譯快取數量
                                try {
                                    const nodeHelpCache = sessionStorage.getItem('pa_node_help_translations');
                                    if (nodeHelpCache) {
                                        const parsed = JSON.parse(nodeHelpCache);
                                        beforeStats.nodeHelpTranslate = Object.keys(parsed).length;
                                    }
                                } catch (e) {
                                    // 靜默處理
                                }

                                // 執行歷史記錄清理操作
                                HistoryCacheService.clearAllHistory();

                                // 清理所有標籤快取
                                TagCacheService.clearAllTagCache();

                                // 清理翻譯快取
                                TranslateCacheService.clearAllTranslateCache();

                                // 清理節點說明翻譯快取（sessionStorage）
                                sessionStorage.removeItem('pa_node_help_translations');

                                // 清理舊版本的標籤快取（以PromptAssistant_tag_cache_開頭的所有記錄）
                                Object.keys(localStorage)
                                    .filter(key => key.startsWith('PromptAssistant_tag_cache_'))
                                    .forEach(key => localStorage.removeItem(key));

                                // 清除1.0.3以前版本遺留的三項設定資訊，避免洩露
                                localStorage.removeItem("PromptAssistant_Settings_llm_api_key");

                                // 取得清理後的快取統計
                                const afterStats = {
                                    history: HistoryCacheService.getHistoryStats(),
                                    tags: 0, // 清理後標籤數應該為0
                                    translate: TranslateCacheService.getTranslateCacheStats()
                                };

                                // 計算清理數量
                                const clearedHistory = beforeStats.history.total - afterStats.history.total;
                                const clearedTags = beforeStats.tags;
                                const clearedTranslate = beforeStats.translate.total - afterStats.translate.total;
                                const clearedNodeHelp = beforeStats.nodeHelpTranslate;

                                // 只輸出最終統計結果
                                logger.log(`快取清理完成 | 歷史記錄: ${clearedHistory}條 | 標籤: ${clearedTags}個 | 翻譯: ${clearedTranslate}條 | 節點說明: ${clearedNodeHelp}個`);

                                // 更新所有例項的撤銷/重做按鈕狀態
                                PromptAssistant.instances.forEach((instance) => {
                                    if (instance && instance.nodeId && instance.inputId) {
                                        UIToolkit.updateUndoRedoButtonState(instance, HistoryCacheService);
                                    }
                                });

                            } catch (error) {
                                // 簡化錯誤日誌
                                logger.error(`快取清理失敗`);
                                throw error;
                            }
                        });

                        buttonCell.appendChild(button);
                        row.appendChild(buttonCell);
                        return row;
                    }
                },



                // 關於外掛資訊
                {
                    id: "PromptAssistant.Settings.About",
                    name: "關於",
                    category: ["✨提示詞小助手", " ✨提示詞小助手"],
                    type: () => {
                        const row = document.createElement("tr");
                        row.className = "promptwidget-settings-row";
                        const cell = document.createElement("td");
                        cell.colSpan = 2;
                        cell.style.display = "flex";
                        cell.style.alignItems = "center";
                        cell.style.gap = "12px";
                        // 版本徽標容器（整體可點選跳轉最新版本）
                        const versionLink = document.createElement("a");
                        versionLink.href = "https://github.com/yawiii/ComfyUI-Prompt-Assistant/releases/latest";
                        versionLink.target = "_blank";
                        versionLink.style.textDecoration = "none";
                        versionLink.style.display = "flex";
                        versionLink.style.alignItems = "center";
                        versionLink.style.cursor = "pointer";

                        const versionContainer = document.createElement("div");
                        versionContainer.style.display = "flex";
                        versionContainer.style.alignItems = "center";
                        versionContainer.style.gap = "8px";
                        versionLink.appendChild(versionContainer);

                        // 版本徽標
                        const versionBadge = document.createElement("img");
                        versionBadge.alt = "Version";
                        versionBadge.style.display = "block";
                        versionBadge.style.height = "20px";

                        // 從全域性變數取得版本號
                        if (!window.PromptAssistant_Version) {
                            logger.error(tUI("未找到版本號，徽標將無法正確顯示"));
                            versionBadge.src = `https://img.shields.io/badge/%E7%89%88%E6%9C%AC-%E6%9C%AA%E7%9F%A5-red?style=flat`;
                            versionContainer.appendChild(versionBadge);
                        } else {
                            const currentVersion = window.PromptAssistant_Version;
                            versionBadge.src = `https://img.shields.io/badge/%E7%89%88%E6%9C%AC-${currentVersion}-green?style=flat`;
                            versionContainer.appendChild(versionBadge);

                            // 使用快取檢查版本，避免重複請求
                            if (versionCheckCache.checked && versionCheckCache.hasUpdate) {
                                // 已檢查過且有更新，直接應用快取的結果
                                const latestVersion = versionCheckCache.latestVersion;
                                const labelEncoded = encodeURIComponent(tUI("有新版本"));
                                const messageEncoded = encodeURIComponent(`${currentVersion}→${latestVersion}`);
                                versionBadge.src = `https://img.shields.io/badge/${labelEncoded}-${messageEncoded}-orange?style=flat&labelColor=555555`;
                                versionBadge.style.cursor = "pointer";
                                versionBadge.title = `${tUI("目前版本:")} ${currentVersion}\n${tUI("最新版本:")} ${latestVersion}\n${tUI("點選前往下載")}`;
                            } else if (!versionCheckCache.checked) {
                                // 首次檢查，發起非同步請求
                                fetchLatestVersion().then(latestVersion => {
                                    if (latestVersion && compareVersion(latestVersion, currentVersion) > 0) {
                                        versionCheckCache.hasUpdate = true;
                                        const labelEncoded = encodeURIComponent(tUI("有新版本"));
                                        const messageEncoded = encodeURIComponent(`${currentVersion}→${latestVersion}`);
                                        versionBadge.src = `https://img.shields.io/badge/${labelEncoded}-${messageEncoded}-orange?style=flat&labelColor=555555`;
                                        versionBadge.style.cursor = "pointer";
                                        versionBadge.title = `${tUI("目前版本:")} ${currentVersion}\n${tUI("最新版本:")} ${latestVersion}\n${tUI("點選前往下載")}`;
                                        logger.log(`[版本檢查] 發現新版本: ${currentVersion} → ${latestVersion}`);
                                    } else if (latestVersion) {
                                        versionBadge.title = `${tUI("目前已是最新版本:")} ${currentVersion}`;
                                        logger.debug(`[版本檢查] 目前版本: ${currentVersion}`);
                                    }
                                }).catch(error => {
                                    logger.warn(`[版本檢查] 出錯: ${error.message}`);
                                });
                            } else {
                                // 已檢查過但沒有更新
                                versionBadge.title = `${tUI("目前已是最新版本:")} ${currentVersion}`;
                            }
                        }

                        cell.appendChild(versionLink);

                        // GitHub 徽標
                        const authorTag = document.createElement("a");
                        authorTag.href = "https://github.com/yawiii/ComfyUI-Prompt-Assistant";
                        authorTag.target = "_blank";
                        authorTag.style.textDecoration = "none";
                        authorTag.style.display = "flex";
                        authorTag.style.alignItems = "center";
                        const authorBadge = document.createElement("img");
                        authorBadge.alt = "Static Badge";
                        authorBadge.src = "https://img.shields.io/github/stars/yawiii/ComfyUI-Prompt-Assistant?style=flat&logo=github&logoColor=%23292F34&label=Yawiii&labelColor=%23FFFFFF&color=blue";
                        authorBadge.style.display = "block";
                        authorBadge.style.height = "20px";
                        authorTag.appendChild(authorBadge);
                        cell.appendChild(authorTag);

                        // B站徽標
                        const biliTag = document.createElement("a");
                        biliTag.href = "https://space.bilibili.com/520680644";
                        biliTag.target = "_blank";
                        biliTag.style.textDecoration = "none";
                        biliTag.style.display = "flex";
                        biliTag.style.alignItems = "center";
                        const biliBadge = document.createElement("img");
                        biliBadge.alt = "Bilibili";
                        biliBadge.src = "https://img.shields.io/badge/%E4%BD%BF%E7%94%A8%E6%95%99%E7%A8%8B-blue?style=flat&logo=bilibili&logoColor=2300A5DC&labelColor=%23FFFFFF&color=%2307A3D7";
                        biliBadge.style.display = "block";
                        biliBadge.style.height = "20px";
                        biliTag.appendChild(biliBadge);
                        cell.appendChild(biliTag);
                        // 交流群徽標
                        const wechatTag = document.createElement("a");
                        // 取消跳轉；點選不再開啟連結，避免本地快取連結
                        wechatTag.href = 'javascript:void(0)';
                        wechatTag.addEventListener('click', (e) => { e.preventDefault(); toggleWechatQr(); });
                        wechatTag.style.textDecoration = "none";
                        wechatTag.style.display = "flex";
                        wechatTag.style.alignItems = "center";
                        wechatTag.classList.add("has-tooltip", "pa-wechat-badge");
                        const wechatBadge = document.createElement("img");
                        wechatBadge.alt = tUI("交流反饋群");
                        wechatBadge.src = "https://img.shields.io/badge/%E4%BA%A4%E6%B5%81%E5%8F%8D%E9%A6%88-blue?logo=wechat&logoColor=green&labelColor=%23FFFFFF&color=%2307A3D7";
                        wechatBadge.style.display = "block";
                        wechatBadge.style.height = "20px";
                        wechatTag.appendChild(wechatBadge);

                        // 懸浮顯示QR Code
                        const wechatQr = document.createElement("div");
                        wechatQr.className = "pa-wechat-qr";
                        const wechatQrImg = document.createElement("img");
                        // 優先載入遠端QR Code，失敗則退回到本地備用圖
                        const remoteQrUrl = 'http://data.xflow.cc/wechat.png';
                        let qrFallbackTimer = null;
                        const localQrUrl = ResourceManager.getAssetUrl('wechat.png');

                        // 每次顯示時強制重新載入遠端QR Code（帶時間戳），避免快取
                        const loadWechatQr = () => {
                            if (qrFallbackTimer) { clearTimeout(qrFallbackTimer); qrFallbackTimer = null; }
                            wechatQrImg.dataset.fallbackApplied = '';
                            wechatQrImg.dataset.source = 'remote';
                            wechatQrImg.src = `${remoteQrUrl}?t=${Date.now()}`;
                            // 超時退回到本地，但需要判斷圖片是否已開始載入
                            qrFallbackTimer = setTimeout(() => {
                                // 檢查是否已標記為已退回
                                if (wechatQrImg.dataset.fallbackApplied === '1') return;

                                // 檢查圖片是否已開始載入（naturalHeight > 0 說明圖片正在載入）
                                if (wechatQrImg.naturalHeight > 0) {
                                    Logger.log(2, '遠端QR Code載入中，延長等待時間');
                                    // 圖片已開始載入，繼續等待 onload，取消超時退回
                                    if (qrFallbackTimer) { clearTimeout(qrFallbackTimer); qrFallbackTimer = null; }
                                } else {
                                    // 圖片未開始載入，可能是網路問題，退回到本地
                                    Logger.log(1, '遠端QR Code載入超時，切換到本地備用圖');
                                    loadLocalQr();
                                }
                            }, 3000); // 延長到 3 秒，給遠端圖片更多載入時間
                        };
                        // 手動切換到本地QR Code（帶時間戳），清理超時
                        const loadLocalQr = () => {
                            if (qrFallbackTimer) { clearTimeout(qrFallbackTimer); qrFallbackTimer = null; }
                            wechatQrImg.dataset.fallbackApplied = '1';
                            wechatQrImg.dataset.source = 'local';
                            wechatQrImg.src = localQrUrl; // 本地圖片固定，不加時間戳
                        };

                        // 點選徽標時在遠端/本地之間來回切換
                        const toggleWechatQr = () => {
                            if (wechatQrImg.dataset.source === 'local') {
                                loadWechatQr();
                            } else {
                                loadLocalQr();
                            }
                        };


                        wechatQrImg.alt = tUI("微信交流群QR Code");
                        wechatQrImg.className = "pa-wechat-qr-img";

                        // 載入成功清理超時定時器
                        wechatQrImg.onload = () => { if (qrFallbackTimer) { clearTimeout(qrFallbackTimer); qrFallbackTimer = null; } };

                        // 遠端載入失敗時退回到本地備用圖（也帶時間戳避免快取）
                        wechatQrImg.onerror = () => {
                            if (qrFallbackTimer) { clearTimeout(qrFallbackTimer); qrFallbackTimer = null; }
                            if (wechatQrImg.dataset.fallbackApplied !== '1') {
                                loadLocalQr();
                            }
                        };

                        // 初次渲染和每次滑鼠進入都觸發重新載入
                        loadWechatQr();
                        wechatTag.addEventListener('mouseenter', loadWechatQr);

                        wechatQr.appendChild(wechatQrImg);
                        wechatTag.appendChild(wechatQr);

                        cell.appendChild(wechatTag);

                        row.appendChild(cell);
                        return row;
                    }
                },

                // 規則設定按鈕
                {
                    id: "PromptAssistant.Features.RulesConfig",
                    name: "提示詞優化和反推規則修改",
                    category: ["✨提示詞小助手", " 設定", "規則"],
                    tooltip: "可以自訂提示詞優化規則，和反推提示詞規則，使得提示詞生成更加符合你的需求",
                    type: () => {
                        const row = document.createElement("tr");
                        row.className = "promptwidget-settings-row";

                        const labelCell = document.createElement("td");
                        labelCell.className = "comfy-menu-label";
                        row.appendChild(labelCell);

                        const buttonCell = document.createElement("td");
                        const button = createLoadingButton(tUI("規則管理器"), async () => {
                            showRulesConfigModal();
                        }, false);

                        buttonCell.appendChild(button);
                        row.appendChild(buttonCell);
                        return row;
                    }
                },

            ])
        });

        logger.log("小助手設定註冊成功");
        return true;
    } catch (error) {
        logger.error(`小助手設定註冊失敗: ${error.message}`);
        return false;
    }
}
