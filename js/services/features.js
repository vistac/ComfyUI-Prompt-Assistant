/**
 * 小助手功能特性管理模組
 * 負責管理所有功能開關、按鈕可見性、功能狀態變更等
 */

import { logger } from '../utils/logger.js';

// 外部注入的 promptAssistant 例項
let promptAssistant = null;
// 外部注入的 PromptAssistant 類
let PromptAssistant = null;
// 外部注入的 UIToolkit
let UIToolkit = null;
// 外部注入的 HistoryCacheService
let HistoryCacheService = null;
// 外部注入的 imageCaption 例項
let imageCaption = null;
// 外部注入的 ImageCaption 類
let ImageCaption = null;
// 外部注入的 nodeHelpTranslator 例項
let nodeHelpTranslator = null;

/**
 * 注入依賴例項（由主入口呼叫）
 */
export function setFeatureModuleDeps({ promptAssistant: pa, PromptAssistant: PAC, UIToolkit: ui, HistoryCacheService: hc, imageCaption: ic, ImageCaption: ICC, nodeHelpTranslator: nht }) {
    promptAssistant = pa;
    PromptAssistant = PAC;
    UIToolkit = ui;
    HistoryCacheService = hc;
    imageCaption = ic;
    ImageCaption = ICC;
    nodeHelpTranslator = nht;
    // 初始化時同步日誌等級
    try {
        if (typeof window !== 'undefined' && window.FEATURES) {
            if (typeof window.FEATURES.logLevel === 'undefined') {
                window.FEATURES.logLevel = 0;
            }
            if (typeof logger.setLevel === 'function') {
                logger.setLevel(window.FEATURES.logLevel);
            }
        }
    } catch (e) { }
}

/**
 * 功能特性設定物件
 * 控制各個功能的啟用狀態
 */
export const FEATURES = {
    // 基礎功能開關
    enabled: true,

    // 具體功能開關
    history: true, // 歷史功能（包含歷史、撤銷、重做）
    tag: true,
    expand: true,
    translate: true,
    autoTranslate: false, // 自動翻譯功能
    imageCaption: true, // 影像反推提示詞功能
    nodeHelpTranslator: true, // 節點說明文件翻譯功能

    // 翻譯格式化選項
    translateFormatPunctuation: true, // 標點符號自動轉成半形
    translateFormatSpace: true, // 移除多餘空格
    translateFormatDots: false, // 處理連續點號
    translateFormatNewline: false, // 保留換行符

    // 混合語言翻譯快取
    cacheMixedLangTranslation: false, // 是否快取混合語言翻譯結果

    // 混合語言翻譯規則
    mixedLangTranslateRule: 'auto_minor', // 自動翻譯小比例語言

    // 系統設定
    showStreamingProgress: true, // 顯示流式輸出進度（終端日誌）
    enableStreaming: true, // 啟用前端流式輸出效果

    /**
     * 從設定載入功能開關狀態
     * 必須在 app.ui.settings 載入完成後呼叫
     */
    loadSettings() {
        if (typeof app === 'undefined' || !app.ui || !app.ui.settings) return;

        // 輔助函式：載入布林值設定，如果未設定則保持預設值
        const loadBool = (key, settingId) => {
            const val = app.ui.settings.getSettingValue(settingId);
            if (typeof val === 'boolean') {
                this[key] = val;
            }
        };

        // 載入基礎功能開關
        loadBool('enabled', "PromptAssistant.Features.Enabled");
        loadBool('history', "PromptAssistant.Features.History");
        loadBool('tag', "PromptAssistant.Features.Tag");
        loadBool('expand', "PromptAssistant.Features.Expand");
        loadBool('translate', "PromptAssistant.Features.Translate");
        loadBool('imageCaption', "PromptAssistant.Features.ImageCaption");
        loadBool('nodeHelpTranslator', "PromptAssistant.Features.NodeHelpTranslator");
        loadBool('useTranslateCache', "PromptAssistant.Features.UseTranslateCache");

        // 載入翻譯格式化選項
        loadBool('translateFormatPunctuation', "PromptAssistant.Features.TranslateFormatPunctuation");
        loadBool('translateFormatSpace', "PromptAssistant.Features.TranslateFormatSpace");
        loadBool('translateFormatDots', "PromptAssistant.Features.TranslateFormatDots");

        // 載入混合語言快取選項
        loadBool('cacheMixedLangTranslation', "PromptAssistant.Features.CacheMixedLangTranslation");
        loadBool('translateFormatNewline', "PromptAssistant.Features.TranslateFormatNewline");

        // 載入混合語言翻譯規則
        const mixedLangRule = app.ui.settings.getSettingValue("PromptAssistant.Features.MixedLangTranslateRule");
        if (mixedLangRule) {
            this.mixedLangTranslateRule = mixedLangRule;
        }

        // 載入系統設定
        loadBool('showStreamingProgress', "PromptAssistant.Settings.ShowStreamingProgress");
        loadBool('enableStreaming', "PromptAssistant.Settings.EnableStreaming");

        // 載入日誌等級
        const logLevel = app.ui.settings.getSettingValue("PromptAssistant.Settings.LogLevel");
        if (logLevel !== undefined) {
            // 確保是數字
            const level = parseInt(logLevel);
            if (!isNaN(level)) {
                if (typeof window !== 'undefined') {
                    if (!window.FEATURES) window.FEATURES = {};
                    window.FEATURES.logLevel = level;
                }
                if (logger) logger.setLevel(level);
            }
        }
    },

    /**
     * 更新所有例項的按鈕顯示狀態
     * 根據功能開關狀態控制UI元素的顯示和隱藏
     */
    updateButtonsVisibility() {
        if (!PromptAssistant) return;
        // 遍歷所有助手例項
        PromptAssistant.instances.forEach((instance) => {
            if (instance.buttons) {
                // 歷史相關按鈕 - 由單一的history開關控制
                if (instance.buttons['history']) {
                    instance.buttons['history'].style.display = this.history ? 'block' : 'none';
                }
                if (instance.buttons['undo']) {
                    instance.buttons['undo'].style.display = this.history ? 'block' : 'none';
                }
                if (instance.buttons['redo']) {
                    instance.buttons['redo'].style.display = this.history ? 'block' : 'none';
                }

                // 分隔線1 - 在歷史功能之後
                if (instance.buttons['divider1']) {
                    const hasHistoryFeature = this.history;
                    const hasOtherFeatures = this.tag || this.expand || this.translate;
                    const showDivider1 = hasHistoryFeature && hasOtherFeatures;
                    instance.buttons['divider1'].style.display = showDivider1 ? 'block' : 'none';
                }

                // 其他功能按鈕
                if (instance.buttons['tag']) {
                    instance.buttons['tag'].style.display = this.tag ? 'block' : 'none';
                }
                if (instance.buttons['expand']) {
                    instance.buttons['expand'].style.display = this.expand ? 'block' : 'none';
                }
                if (instance.buttons['translate']) {
                    instance.buttons['translate'].style.display = this.translate ? 'block' : 'none';
                }

                // 記錄日誌 (太頻繁，已移除)
                // logger.debug(`按鈕更新 | 節點ID: ${instance.nodeId}`);
            }
        });

        // 處理影像小助手的按鈕顯示
        if (ImageCaption) {
            ImageCaption.instances.forEach((assistant) => {
                if (assistant.buttons) {
                    // 影像反推按鈕
                    if (assistant.buttons['caption_zh']) {
                        assistant.buttons['caption_zh'].style.display = this.imageCaption ? 'block' : 'none';
                    }
                    if (assistant.buttons['caption_en']) {
                        assistant.buttons['caption_en'].style.display = this.imageCaption ? 'block' : 'none';
                    }

                    // 如果影像反推功能被停用，隱藏整個小助手
                    if (assistant.element) {
                        if (!this.imageCaption) {
                            assistant.element.style.display = 'none';
                        } else {
                            // 始終顯示影像小助手
                            assistant.element.style.display = 'flex';
                        }
                    }
                }
            });
        }
    }
};

/**
 * 處理功能開關狀態變化
 */
export function handleFeatureChange(featureName, value, oldValue) {
    if (!PromptAssistant || !promptAssistant) return;
    // 無論總開關狀態如何，功能開關始終獨立工作
    // 如果是從停用變為啟用，需要重新建立按鈕
    if (value && !oldValue) {
        // 只有當小助手系統已初始化時才重建按鈕
        if (PromptAssistant.instances.size > 0) {
            // 重新建立所有例項的按鈕
            PromptAssistant.instances.forEach((instance) => {
                if (instance.element && instance.innerContent) {
                    // 清空現有按鈕容器
                    instance.innerContent.innerHTML = '';
                    instance.buttons = {};
                    // 重新建立所有按鈕
                    promptAssistant.addFunctionButtons(instance);
                }
            });
            logger.debug(`功能重建 | 結果:完成 | 功能: ${featureName}`);

            // 重新計算並更新所有例項的寬度
            promptAssistant.updateAllInstancesWidth();
            if (imageCaption && imageCaption.updateAllInstancesWidth) {
                imageCaption.updateAllInstancesWidth();
            }
        }

        // 如果是影像反推功能被啟用
        if (featureName === '影像反推' && imageCaption) {
            // 啟用影像小助手功能
            if (imageCaption.initialized) {
                // 重置節點初始化標記
                if (app.canvas && app.canvas.graph) {
                    const nodes = app.canvas.graph._nodes || [];
                    nodes.forEach(node => {
                        if (node) {
                            node._imageCaptionInitialized = false;
                        }
                    });
                }

                // 如果有目前選取的節點，立即處理
                if (app.canvas && app.canvas.selected_nodes && Object.keys(app.canvas.selected_nodes).length > 0) {
                    app.canvas._imageCaptionSelectionHandler(app.canvas.selected_nodes);
                }
            } else {
                // 如果影像小助手尚未初始化，則初始化它
                imageCaption.initialize().then(() => {
                    // 初始化完成後處理目前選取的節點
                    if (app.canvas && app.canvas.selected_nodes && Object.keys(app.canvas.selected_nodes).length > 0) {
                        app.canvas._imageCaptionSelectionHandler(app.canvas.selected_nodes);
                    }
                });
            }
        }

        // 如果是節點說明翻譯功能被啟用
        if (featureName === '節點說明翻譯' && nodeHelpTranslator) {
            // 啟用節點說明翻譯功能
            nodeHelpTranslator.initialize();
        }
    } else {
        // 否則只更新顯示狀態
        FEATURES.updateButtonsVisibility();

        // 如果是影像反推功能被停用
        if (featureName === '影像反推' && !value && imageCaption) {
            // 清理所有影像小助手例項
            imageCaption.cleanup();
        }

        // 如果是節點說明翻譯功能被停用
        if (featureName === '節點說明翻譯' && !value && nodeHelpTranslator) {
            // 清理節點說明翻譯功能
            nodeHelpTranslator.cleanup();
        }

        // 功能開關變化時，更新所有例項的寬度
        if (PromptAssistant.instances.size > 0 || (ImageCaption && ImageCaption.instances.size > 0)) {
            promptAssistant.updateAllInstancesWidth();
            if (imageCaption && imageCaption.updateAllInstancesWidth) {
                imageCaption.updateAllInstancesWidth();
            }
        }
    }
} 