/**
 * 節點說明文件翻譯模組 (Node Help Translator)
 * 獨立模組，用於檢測 ComfyUI 側邊欄的節點文件翻譯功能
 */

import { APIService } from "../services/api.js";
import { logger } from "../utils/logger.js";
import { UIToolkit } from "../utils/UIToolkit.js";
import { createSplitButton, createTooltip } from "./uiComponents.js";
import { PromptFormatter } from "../utils/promptFormatter.js";

class NodeHelpTranslator {
    constructor() {
        this.observer = null;
        this.isObserving = false;
        this.stateCache = new Map();

        this.currentHelpPanel = {
            nodeName: null,
            element: null,
            bilingualSwitch: null
        };

        // 服務列表快取（用於選單構建）
        this._servicesCache = null;
        this._servicesCacheTime = 0;
        // 目前翻譯服務設定快取（用於選單選取狀態顯示）
        this._currentTranslateConfig = null;

        // 監聽全域性服務變更事件，確保實時同步
        window.addEventListener('pa-service-changed', () => {
            logger.debug("[NodeHelpTranslator] 收到全域性服務變更通知，正在同步設定...");
            this._getTranslateConfig();
        });
    }

    // ---翻譯服務設定管理（使用全域性設定）---

    /**
     * 取得目前全域性翻譯服務設定
     * @returns {Promise<{ serviceId: string, modelName: string } | null>}
     */
    async _getTranslateConfig() {
        try {
            const response = await fetch(APIService.getApiUrl('/config/translate'));
            if (response.ok) {
                const config = await response.json();
                this._currentTranslateConfig = config;
                return {
                    serviceId: config.provider || null,
                    modelName: config.model || null
                };
            }
        } catch (e) {
            logger.warn(`[NodeHelpTranslator] 取得翻譯設定失敗: ${e.message}`);
        }
        return null;
    }

    /**
     * 設定全域性翻譯服務設定
     * @param {string} serviceId
     * @param {string} modelName
     * @returns {Promise<boolean>}
     */
    async _setTranslateConfig(serviceId, modelName) {
        try {
            const response = await fetch(APIService.getApiUrl('/services/current'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    service_type: 'translate',
                    service_id: serviceId,
                    model_name: modelName
                })
            });
            if (response.ok) {
                const result = await response.json();
                if (result.success) {
                    logger.log(`[NodeHelpTranslator] 已更新全域性翻譯服務: ${serviceId} - ${modelName}`);
                    return true;
                }
            }
        } catch (e) {
            logger.warn(`[NodeHelpTranslator] 更新翻譯服務失敗: ${e.message}`);
        }
        return false;
    }

    /**
     * 取得可用的服務列表（帶快取）
     */
    async _getAvailableServices() {
        const now = Date.now();
        // 快取5分鐘
        if (this._servicesCache && (now - this._servicesCacheTime) < 300000) {
            return this._servicesCache;
        }

        try {
            const response = await fetch(APIService.getApiUrl('/services'));
            if (response.ok) {
                const data = await response.json();
                if (data.success && data.services) {
                    // 儲存所有服務列表
                    this._servicesCache = data.services;
                    this._servicesCacheTime = now;
                    return this._servicesCache;
                }
            }
        } catch (e) {
            logger.warn(`[NodeHelpTranslator] 取得服務列表失敗: ${e.message}`);
        }
        return [];
    }


    initialize() {
        // 檢查功能開關
        if (typeof window !== 'undefined' && window.FEATURES && !window.FEATURES.nodeHelpTranslator) {
            logger.log("[NodeHelpTranslator] 功能已停用,跳過初始化");
            return;
        }

        if (this.isObserving) return;

        logger.log("[NodeHelpTranslator] 初始化監聽器");

        this.observer = new MutationObserver((mutations) => {
            let shouldCheck = false;
            for (const mutation of mutations) {
                // 有節點增減 或 屬性變更(aria-selected)
                if (mutation.type === 'childList' ||
                    (mutation.type === 'attributes' && mutation.attributeName === 'aria-selected')) {
                    shouldCheck = true;
                    break;
                }
            }
            if (shouldCheck) {
                this._checkAndInject();
            }
        });

        this.observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['aria-selected']
        });

        this._injectStyles();
        this.isObserving = true;
    }

    _injectStyles() {
        if (document.getElementById('pa-node-help-translator-styles')) return;
        const style = document.createElement('style');
        style.id = 'pa-node-help-translator-styles';
        style.textContent = `
            .pa-help-translate-btn-container {
                opacity: 0;
                animation: pa-fade-in 0.3s ease-out forwards;
                display: flex;
                align-items: center;
            }
            @keyframes pa-fade-in {
                from { opacity: 0; transform: scale(0.95); }
                to { opacity: 1; transform: scale(1); }
            }
            .pa-help-translate-btn-container.pa-fade-out {
                animation: pa-fade-out 0.2s ease-in forwards;
                pointer-events: none;
            }
            @keyframes pa-fade-out {
                from { opacity: 1; transform: scale(1); }
                to { opacity: 0; transform: scale(0.95); }
            }
            .pa-translate-btn-icon.spinning {
                animation: pa-spin 1s linear infinite;
            }
            @keyframes pa-spin {
                from { transform: rotate(0deg); }
                to { transform: rotate(360deg); }
            }
            /* ---流式輸出容器樣式--- */
            .pa-help-streaming-container {
                position: absolute;
                bottom: 0;
                left: 0;
                right: 0;
                max-height: 150px;
                overflow-y: auto;
                padding: 12px;
                background: linear-gradient(to top, 
                    color-mix(in srgb, var(--p-content-background), transparent 10%) 0%,
                    color-mix(in srgb, var(--p-content-background), transparent 40%) 100%);
                border-top: 1px solid var(--p-panel-border-color);
                z-index: 100;
                opacity: 0;
                transform: translateY(10px);
                transition: opacity 0.3s ease, transform 0.3s ease;
                pointer-events: none;
            }
            .pa-help-streaming-container.show {
                opacity: 1;
                transform: translateY(0);
                pointer-events: auto;
            }
            .pa-help-streaming-content {
                font-size: 13px;
                line-height: 1.6;
                color: var(--p-text-color);
                white-space: pre-wrap;
                word-break: break-word;
            }
            .pa-help-streaming-cursor {
                display: inline-block;
                width: 2px;
                height: 1em;
                background: var(--p-primary-color);
                margin-left: 2px;
                animation: pa-cursor-blink 0.8s infinite;
                vertical-align: text-bottom;
            }
            @keyframes pa-cursor-blink {
                0%, 50% { opacity: 1; }
                51%, 100% { opacity: 0; }
            }
            .pa-help-streaming-container::-webkit-scrollbar {
                width: 6px;
            }
            .pa-help-streaming-container::-webkit-scrollbar-track {
                background: transparent;
            }
            .pa-help-streaming-container::-webkit-scrollbar-thumb {
                background: color-mix(in srgb, var(--p-panel-border-color), transparent 50%);
                border-radius: 3px;
            }
            .pa-streaming-trans-text {
                display: block;
                color: var(--p-primary-color);
                font-size: 0.95em;
                line-height: 1.5;
                padding: 4px 0;
                margin-top: 4px;
                opacity: 0.9;
            }
        `;
        document.head.appendChild(style);
    }

    _handleDomChange() {
        // 該方法已被 observer 直接呼叫 _checkAndInject 取代，保留空函式以防其他地方引用
        this._checkAndInject();
    }

    _checkAndInject() {
        // 檢查功能開關
        if (typeof window !== 'undefined' && window.FEATURES && !window.FEATURES.nodeHelpTranslator) {
            return;
        }

        if (this._injectTimer) clearTimeout(this._injectTimer);
        this._injectTimer = setTimeout(() => {
            const v3Panel = document.querySelector('[data-testid="properties-panel"]');

            if (!v3Panel) {
                // 如果找不到 V3 面板，直接清理所有可能的按鈕並返回 (不再支援左側邊欄)
                this._clearAllButtons();
                return;
            }

            // --- V3 邏輯 ---
            const allTabs = Array.from(v3Panel.querySelectorAll('button[role="tab"]'));
            const activeTab = allTabs.find(t => t.getAttribute('aria-selected') === 'true');
            const activeTabText = activeTab ? activeTab.textContent.trim().toLowerCase() : '';

            // 簡化識別關鍵字：只要包含 info 或 資訊 即可
            const isInfoActive = activeTabText.includes('info') || activeTabText.includes('資訊');

            // 重要：必須在目前面板內尋找幫助內容
            const helpContent = v3Panel.querySelector('.node-help-content');

            if (!isInfoActive || !helpContent) {
                this._clearAllButtons();
                return;
            }

            // 處理注入
            this._processInjection(v3Panel, helpContent);
        }, 250);
    }

    /**
     * 統一的清理函式
     */
    _clearAllButtons() {
        const strayBtns = document.querySelectorAll('.pa-help-translate-btn-container:not(.pa-fade-out)');
        if (strayBtns.length > 0) {
            strayBtns.forEach(el => {
                // 清理 tooltip（防止殘留）
                const mainBtn = el.querySelector('.pa-translate-btn');
                if (mainBtn && mainBtn._paTooltip) {
                    mainBtn._paTooltip.destroy();
                    mainBtn._paTooltip = null;
                }

                el.classList.add('pa-fade-out');
                el.addEventListener('animationend', () => el.remove(), { once: true });
                // 安全兜底：如果動畫沒觸發也強制移除
                setTimeout(() => {
                    if (el.parentNode) el.remove();
                }, 300);
            });
        }
    }

    /**
     * 核心處理邏輯：僅支援 V3 環境
     */
    _processInjection(v3Panel, helpContent) {
        if (!v3Panel) return;

        // 預載入服務列表（用於選單顯示）
        this._getAvailableServices();

        // 查詢 header (注入按鈕的位置)
        let header = v3Panel.querySelector('section .flex.gap-2');

        if (header) {
            const titleEl = v3Panel.querySelector('h3');
            const currentNodeName = titleEl ? titleEl.textContent.trim() : 'Unknown';

            const existingBtnContainer = header.querySelector('.pa-help-translate-btn-container');

            if (!existingBtnContainer) {
                // 所有 Info 內容都顯示翻譯按鈕
                this._injectTranslateButton(header, currentNodeName, helpContent);
            } else {
                const btn = existingBtnContainer.querySelector('button');
                if (btn && btn.dataset.nodeName !== currentNodeName) {
                    logger.log(`[NodeHelpTranslator] 檢測到節點切換: ${btn.dataset.nodeName} -> ${currentNodeName}，重置按鈕狀態`);
                    this._resetButtonState(btn, currentNodeName);
                }
            }
        }
    }

    _injectTranslateButton(header, nodeName, helpContent) {
        if (!header) return;
        if (header.querySelector('.pa-help-translate-btn-container')) return;

        const btnContainer = document.createElement('div');
        btnContainer.className = 'pa-help-translate-btn-container';

        const splitBtn = createSplitButton({
            label: "翻譯文件",
            icon: "pi pi-language",
            className: "p-splitbutton-compact p-splitbutton-primary",
            align: "right",
            onClick: (e) => {
                const btn = splitBtn.container.querySelector('.p-button:first-child');
                this._handleTranslateClick(e, btn);
            },
            // 使用函式式動態項，每次開啟下拉框時實時取得最新狀態
            // 不再傳遞硬編碼的 'bilingual'，由 _getMenuItems 內部動態決定
            items: () => this._getMenuItems(nodeName)
        });

        const mainBtn = splitBtn.container.querySelector('.p-button:first-child');
        mainBtn.classList.add('pa-translate-btn');
        mainBtn.dataset.nodeName = nodeName;
        mainBtn.dataset.targetLang = 'zh'; // 預設翻譯為中文
        mainBtn._paSplitBtn = splitBtn;
        this.currentHelpPanel.splitBtn = splitBtn;

        this._setButtonContent(mainBtn, 'translate');

        btnContainer.appendChild(splitBtn.container);

        // 嘗試將其插入到“關閉面板”按鈕之前
        const toggleBtn = header.querySelector('[aria-label*="panel"], [aria-label*="Panel"]');
        if (toggleBtn) {
            header.insertBefore(btnContainer, toggleBtn);
        } else {
            header.appendChild(btnContainer);
        }

        logger.log(`[NodeHelpTranslator] 已注入翻譯按鈕(SplitBtn)到節點: ${nodeName}`);

        if (helpContent) {
            this._restoreFromCache(mainBtn, helpContent, nodeName);
        }
    }

    _resetButtonState(btn, newNodeName) {
        btn.dataset.nodeName = newNodeName;
        btn.dataset.targetLang = 'zh'; // 預設重置為中文
        this._setButtonContent(btn, 'translate');
        btn.disabled = false;

        if (btn._paSplitBtn) {
            btn._paSplitBtn.updateMenu(this._getMenuItems(newNodeName, 'bilingual'));
        }

        const v3Panel = btn.closest('[data-testid="properties-panel"]');
        const helpContent = v3Panel ? v3Panel.querySelector('.node-help-content') : null;
        if (helpContent) {
            this._restoreFromCache(btn, helpContent, newNodeName);
        }
    }

    _setButtonContent(btn, type) {
        let label = '翻譯';
        let iconClass = 'pi pi-language pa-translate-btn-icon';
        let spinning = false;
        let tooltip = '';

        switch (type) {
            case 'translate':
                label = '翻譯';
                iconClass = 'pi pi-language pa-translate-btn-icon';
                tooltip = '使用✨提示詞小助手翻譯文件';
                break;
            case 'translating':
                label = '翻譯中...';
                iconClass = 'pi pi-spinner pa-translate-btn-icon';
                spinning = true;
                tooltip = '正在翻譯文件...';
                break;
            case 'translated':
                label = '已翻譯';
                iconClass = 'pi pi-check pa-translate-btn-icon';
                tooltip = '點選重新翻譯';
                break;
        }

        if (btn._paSplitBtn) {
            btn._paSplitBtn.updateMainButton(label, iconClass, spinning);
        } else {
            btn.innerHTML = `
                <span class="p-button-icon p-button-icon-left ${iconClass} pa-translate-btn-icon ${spinning ? 'spinning' : ''}"></span>
                <span class="p-button-label">${label}</span>
            `;
        }

        // 更新自訂 Tooltip
        if (btn._paTooltip) {
            btn._paTooltip.destroy();
            btn._paTooltip = null;
        }

        if (tooltip) {
            btn._paTooltip = createTooltip({
                target: btn,
                content: tooltip,
                position: 'top'
            });
        }
    }

    async _handleTranslateClick(e, btn) {
        e.stopPropagation();

        const nodeName = btn.dataset.nodeName;
        const targetLang = btn.dataset.targetLang || 'zh';
        const from = targetLang === 'zh' ? 'en' : 'zh';
        const to = targetLang;

        // 尋找內容容器的增強邏輯 (與 _handleModeChange 保持一致)
        let contentEl = null;

        // 策略1: 如果按鈕就在 properties-panel 中 (V3)
        const v3Panel = btn.closest('[data-testid="properties-panel"]');
        if (v3Panel) {
            contentEl = v3Panel.querySelector('.node-help-content');
        }

        // 策略2: 退回到舊版層級查詢
        if (!contentEl) {
            const header = btn.closest('.border-b') || btn.closest('.pa-help-translate-btn-container').parentElement;
            if (header) {
                const container = header.parentElement;
                contentEl = container.querySelector('.node-help-content');
            }
        }

        if (!contentEl) {
            UIToolkit.showStatusTip(btn, 'warn', '未找到幫助內容');
            return;
        }

        // 允許重新翻譯
        await this._performTranslation(btn, contentEl, nodeName, from, to);
    }

    async _performTranslation(btn, contentEl, nodeName, from = 'en', to = 'zh') {
        this._setButtonContent(btn, 'translating');
        btn.disabled = true;

        // 用於錯誤處理時清理流式狀態
        let textBlocks = [];

        try {
            // 重置之前的翻譯狀態（如果有）
            // 如果已經翻譯過，先還原DOM，以便重新提取文字
            const existingTranslatable = contentEl.querySelectorAll('.pa-translatable');
            if (existingTranslatable.length > 0) {
                existingTranslatable.forEach(el => {
                    if (el.dataset.paOriginal) {
                        el.innerHTML = el.dataset.paOriginal;
                    }
                    el.classList.remove('pa-translatable');
                    delete el.dataset.paTranslation;
                    // dataset.paOriginal 保留或刪除皆可，保留著也沒事，extractTextBlocks 不會利用它，而是讀 innerText
                    // 但是為了乾淨，還是清理一下
                    delete el.dataset.paOriginal;
                });
            }

            contentEl.classList.remove('pa-mode-bilingual', 'pa-mode-translation-only', 'pa-mode-original-only');

            textBlocks = this._extractTextBlocks(contentEl);
            if (textBlocks.length === 0) {
                UIToolkit.showStatusTip(btn, 'warn', '沒有找到可翻譯的內容');
                this._setButtonContent(btn, 'translate'); // 恢復為待翻譯狀態
                return;
            }
            // ... remainder is unchanged logic, but extractTextBlocks comes next


            const textsToTranslate = textBlocks.map(block => block.text);
            let translations = [];
            // 2. 使用 LLM 翻譯

            {
                // ---使用 LLM 翻譯---

                const textCount = textsToTranslate.length;
                const enableStreaming = typeof window !== 'undefined' &&
                    window.FEATURES && window.FEATURES.enableStreaming !== false;

                if (enableStreaming) {
                    // ---LLM單請求批次流式翻譯---
                    logger.log(`[NodeHelpTranslator] 使用LLM批次流式翻譯 (${from}->${to}) | 文字數:${textCount}`);

                    const totalBlocks = textsToTranslate.length;

                    // 1. 先為所有文字塊建立流式顯示區域
                    textBlocks.forEach((block, i) => {
                        const el = block.element;
                        if (!el.dataset.paOriginal) {
                            el.dataset.paOriginal = el.innerHTML;
                        }
                        el.classList.add('pa-translatable');

                        const wrappedOriginal = `<span class="pa-original-content">${el.dataset.paOriginal}</span>`;
                        const separator = `<span class="pa-trans-separator"></span>`;
                        const streamingArea = `<span class="pa-streaming-trans-text" data-block-index="${i}"></span>`;
                        el.innerHTML = `${wrappedOriginal}${separator}${streamingArea}`;
                    });

                    // 2. 構建帶編號的批次翻譯請求文字
                    // 格式：[1] 原文1\n[2] 原文2\n...
                    const numberedText = textsToTranslate
                        .map((text, i) => `[${i + 1}] ${text}`)
                        .join('\n\n');

                    // 3. 流式解析狀態
                    let fullContent = '';
                    let currentBlockIndex = -1;
                    let blockTranslations = new Array(totalBlocks).fill('');

                    // 4. 發起單次流式翻譯請求（使用全域性設定）
                    const result = await this._llmTranslateStreamWithConfig(
                        numberedText,
                        from,
                        to,
                        null,  // 使用全域性設定，不需要傳遞獨立引數
                        (chunk) => {
                            fullContent += chunk;

                            // 解析流式內容，識別編號並更新對應DOM
                            this._parseAndUpdateStreamingContent(
                                fullContent,
                                textBlocks,
                                blockTranslations
                            );

                            // 更新進度
                            const completedCount = blockTranslations.filter(t => t.length > 0).length;
                            const percent = Math.round((completedCount / totalBlocks) * 100);
                            if (btn._paSplitBtn) {
                                btn._paSplitBtn.updateMainButton(`${percent}%`, 'pi pi-spinner pa-translate-btn-icon', true);
                            }
                        }
                    );

                    // 5. 最終解析確保所有內容都被處理
                    this._parseAndUpdateStreamingContent(fullContent, textBlocks, blockTranslations, true);

                    // 6. 收集翻譯結果並更新為最終樣式
                    textBlocks.forEach((block, i) => {
                        const el = block.element;
                        const translation = blockTranslations[i]?.trim();

                        if (translation) {
                            translations.push(translation);
                            el.dataset.paTranslation = translation;
                            // 切換為正式的翻譯樣式
                            const wrappedOriginal = `<span class="pa-original-content">${el.dataset.paOriginal}</span>`;
                            const separator = `<span class="pa-trans-separator"></span>`;
                            const styledTranslation = `<span class="pa-trans-text">${translation.replace(/\n/g, '<br>')}</span>`;
                            el.innerHTML = `${wrappedOriginal}${separator}${styledTranslation}`;
                        } else {
                            translations.push(null);
                            logger.warn(`[NodeHelpTranslator] 第${i + 1}個文字塊翻譯失敗`);
                            el.innerHTML = el.dataset.paOriginal;
                            el.classList.remove('pa-translatable');
                        }
                    });

                    // 檢查翻譯成功率
                    const successCount = translations.filter(t => t !== null).length;
                    if (successCount === 0 && textsToTranslate.length > 0) {
                        throw new Error('所有文字翻譯失敗 (LLM Stream)');
                    }

                } else if (textCount <= 5) {
                    // 文字較少時，直接使用單次批次翻譯
                    logger.log(`[NodeHelpTranslator] 使用LLM單次批次翻譯 (${from}->${to}) | 文字數:${textCount}`);
                    const result = await APIService.llmBatchTranslate(textsToTranslate, from, to);

                    if (result.success && result.data && result.data.translations) {
                        translations = result.data.translations;
                    } else {
                        throw new Error(result.error || '翻譯介面返回錯誤');
                    }
                } else {
                    // 文字較多時，使用並行分塊翻譯
                    logger.log(`[NodeHelpTranslator] 使用LLM並行分塊翻譯 (${from}->${to}) | 文字數:${textCount}`);
                    const result = await APIService.llmParallelBatchTranslate(textsToTranslate, from, to, {
                        chunkSize: 5,
                        concurrency: 3,
                        onProgress: (completed, total) => {
                            const percent = Math.round((completed / total) * 100);
                            if (btn._paSplitBtn) {
                                btn._paSplitBtn.updateMainButton(`${percent}%`, 'pi pi-spinner pa-translate-btn-icon', true);
                            }
                        }
                    });

                    if (result.success && result.data && result.data.translations) {
                        translations = result.data.translations;
                    } else {
                        throw new Error(result.error || '並行翻譯失敗');
                    }
                }
            }

            // 3. 流式模式下不需要再渲染（已在迴圈中完成），非流式需要渲染
            const enableStreaming = typeof window !== 'undefined' &&
                window.FEATURES && window.FEATURES.enableStreaming !== false;

            if (!enableStreaming) {
                // 非流式模式：批次渲染結果
                const cleanedTranslations = translations.map(t => t ? t.replace(/^\|\s*/, '') : t);
                this._renderTranslations(textBlocks, cleanedTranslations, nodeName);
            } else {
                // 流式模式：清理結果並儲存快取
                const cleanedTranslations = translations.map(t => t ? t.replace(/^\|\s*/, '') : t);
                // 更新 dataset 中的翻譯結果（用於快取和模式切換）
                textBlocks.forEach((block, index) => {
                    const translation = cleanedTranslations[index];
                    if (translation) {
                        block.element.dataset.paTranslation = translation;
                    }
                });
                // 儲存快取
                const cacheData = cleanedTranslations.map((t, i) => ({ index: i, translation: t })).filter(item => item.translation);
                this._saveToCache(nodeName, {
                    translations: cacheData,
                    timestamp: Date.now(),
                    bilingual: true
                });
            }

            this.stateCache.set(nodeName, { translated: true, viewMode: 'bilingual' });

            if (this.currentHelpPanel.splitBtn) {
                this.currentHelpPanel.splitBtn.updateMenu(this._getMenuItems(nodeName, 'bilingual'));
            }

            this._setButtonContent(btn, 'translated');

        } catch (error) {
            logger.error(`[NodeHelpTranslator] 翻譯失敗: ${error.message}`);
            UIToolkit.showStatusTip(btn, 'error', '翻譯失敗: ' + error.message);
            this._setButtonContent(btn, 'translate');
            btn.disabled = false;

            // 清理流式狀態
            textBlocks?.forEach(block => {
                const el = block.element;
                if (el.dataset.paOriginal && !el.dataset.paTranslation) {
                    el.innerHTML = el.dataset.paOriginal;
                    el.classList.remove('pa-translatable');
                }
            });
        } finally {
            btn.disabled = false;
        }
    }

    /**
     * 帶可選服務/模型設定的流式翻譯
     * @param {string} text - 要翻譯的文字
     * @param {string} fromLang - 源語言
     * @param {string} toLang - 目標語言
     * @param {Object|null} config - 可選設定 { serviceId, modelName }
     * @param {Function} onChunk - 接收每個 chunk 的回撥函式
     */
    async _llmTranslateStreamWithConfig(text, fromLang, toLang, config, onChunk) {
        try {
            if (!text || text.trim() === '') {
                throw new Error('請輸入要翻譯的內容');
            }

            const request_id = APIService.generateRequestId('trans');
            const apiUrl = APIService.getApiUrl('llm/translate/stream');

            // 構建請求體，新增可選的服務/模型引數
            const body = {
                text,
                from: fromLang,
                to: toLang,
                request_id
            };

            // 如果有獨立設定，新增服務和模型引數
            if (config && config.serviceId && config.modelName) {
                body.service_id = config.serviceId;
                body.model_name = config.modelName;
                logger.debug(`[NodeHelpTranslator] 流式翻譯使用指定服務: ${config.serviceId} - ${config.modelName}`);
            }

            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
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

            return finalResult;

        } catch (error) {
            logger.error(`[NodeHelpTranslator] 流式翻譯失敗: ${error.message}`);
            return { success: false, error: error.message };
        }
    }

    /**
     * 解析流式翻譯內容並更新對應的DOM元素
     * @param {string} content - 累積的流式內容
     * @param {Array} textBlocks - 文字塊陣列
     * @param {Array} blockTranslations - 各塊翻譯結果陣列
     * @param {boolean} isFinal - 是否為最終解析
     */
    _parseAndUpdateStreamingContent(content, textBlocks, blockTranslations, isFinal = false) {
        if (!content) return;

        // 使用正則解析帶編號的翻譯內容
        // 格式：[1] 翻譯內容1\n[2] 翻譯內容2\n...
        // 或者：[1]翻譯內容1[2]翻譯內容2...（無換行）
        const blockPattern = /\[(\d+)\]\s*/g;
        const matches = [...content.matchAll(blockPattern)];

        if (matches.length === 0) {
            // 沒有找到編號，可能還在輸出第一個塊的內容
            // 嘗試更新第一個塊
            if (textBlocks.length > 0) {
                const streamingEl = textBlocks[0].element.querySelector('.pa-streaming-trans-text');
                if (streamingEl) {
                    streamingEl.textContent = content.trim();
                }
                blockTranslations[0] = content.trim();
            }
            return;
        }

        // 解析每個塊的內容
        for (let i = 0; i < matches.length; i++) {
            const match = matches[i];
            const blockNum = parseInt(match[1], 10);
            const blockIndex = blockNum - 1; // 轉為0-indexed

            if (blockIndex < 0 || blockIndex >= textBlocks.length) continue;

            // 計算該塊內容的起止位置
            const startPos = match.index + match[0].length;
            const endPos = (i + 1 < matches.length) ? matches[i + 1].index : content.length;

            // 提取該塊的翻譯內容
            const blockContent = content.substring(startPos, endPos).trim();

            // 更新翻譯陣列
            blockTranslations[blockIndex] = blockContent;

            // 更新DOM顯示
            const streamingEl = textBlocks[blockIndex].element.querySelector('.pa-streaming-trans-text');
            if (streamingEl) {
                streamingEl.textContent = blockContent;
            }
        }
    }

    /**
     * 提取文字塊
     */
    _extractTextBlocks(rootEl) {
        const blocks = [];
        // 優化1：不提取 th (表頭)，因為無需翻譯
        const candidates = rootEl.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, td');

        for (const el of candidates) {
            const text = el.innerText.trim();
            if (!text) continue;

            // 過濾純數字和標點
            if (/^[0-9\s\p{P}]+$/u.test(text)) continue;

            // 優化2：過濾看似“型別”定義的純大寫單詞 (如 IMAGE, FLOAT, BOOLEAN, COMBO等)
            // 允許特定符號如下劃線，但不包含空格（通常型別是一個單詞）
            // 限制長度<30，防止誤傷全大寫的長句子
            // 注意：引數名通常是 snake_case (小寫)，所以不會被過濾
            if (/^[A-Z0-9_]+$/.test(text) && text.length < 30) continue;

            if (el.closest('pre') || el.closest('code')) continue;
            if (el.classList.contains('pa-translatable')) continue;
            if (el.closest('.pa-translatable')) continue;

            const hasBlockChildren = Array.from(el.children).some(child =>
                ['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'UL', 'OL'].includes(child.tagName)
            );
            if (hasBlockChildren) continue;

            blocks.push({ element: el, text: text });
        }

        return blocks;
    }

    _renderTranslations(blocks, translations, nodeName) {
        // 儲存用於快取的資料
        const cacheData = [];

        blocks.forEach((block, index) => {
            const translation = translations[index];
            if (!translation) return;

            const el = block.element;
            el.classList.add('pa-translatable');

            if (!el.dataset.paOriginal) {
                el.dataset.paOriginal = el.innerHTML;
            }
            el.dataset.paTranslation = translation;

            this._updateBlockContent(el, 'bilingual');

            // 收集快取資料（儲存原始HTML的雜湊或簡單選擇器作為標識可能不可靠，因為DOM結構變化）
            // 這裡我們使用一種簡單策略：按順序儲存。
            // 只要幫助文件內容沒變，順序提取的文字塊也應該沒變。
            cacheData.push({
                index: index, // 儲存索引，以便恢復時匹配
                translation: translation
            });
        });

        // 儲存到快取
        if (nodeName) {
            this._saveToCache(nodeName, {
                translations: cacheData,
                timestamp: Date.now(),
                bilingual: true
            });
        }
    }

    _updateBlockContent(el, mode) {
        const original = el.dataset.paOriginal || '';
        const translation = el.dataset.paTranslation || '';

        // Wrap original content to allow toggling visibility
        const wrappedOriginal = `<span class="pa-original-content">${original}</span>`;
        const separator = `<span class="pa-trans-separator"></span>`;
        const styledTranslation = `<span class="pa-trans-text">${translation.replace(/\n/g, '<br>')}</span>`;

        el.innerHTML = `${wrappedOriginal}${separator}${styledTranslation}`;
    }

    // --- 快取管理 ---

    _getCacheKey() {
        return 'pa_node_help_translations';
    }

    _loadFromCache(nodeName) {
        try {
            const raw = sessionStorage.getItem(this._getCacheKey());
            if (!raw) return null;
            const cache = JSON.parse(raw);
            return cache[nodeName] || null;
        } catch (e) {
            console.error('[NodeHelpTranslator] 讀取快取失敗', e);
            return null;
        }
    }

    _saveToCache(nodeName, data) {
        try {
            const key = this._getCacheKey();
            const raw = sessionStorage.getItem(key);
            let cache = raw ? JSON.parse(raw) : {};

            cache[nodeName] = data;

            // 簡單的清理策略：如果太大了，清空舊的（雖然sessionStorage限制是按域名，但也要防止無限增長）
            // 這裡暫不實現複雜LRU，假設使用者單次會話檢視的節點有限

            sessionStorage.setItem(key, JSON.stringify(cache));
        } catch (e) {
            console.error('[NodeHelpTranslator] 寫入快取失敗', e);
        }
    }

    _restoreFromCache(btn, contentEl, nodeName) {
        const cached = this._loadFromCache(nodeName);
        if (!cached) return false;

        // 檢查是否過期（例如超過24小時？其實sessionStorage已經限制了會話生命週期，這裡可以不檢查時間）
        // 但檢查是否匹配目前內容結構很重要。
        // 我們嘗試按索引恢復。

        const textBlocks = this._extractTextBlocks(contentEl);
        if (textBlocks.length === 0) return false;

        // 簡單的完整性檢查：如果快取的索引超出了目前文字塊數量，可能內容變了
        const maxIndex = Math.max(...cached.translations.map(t => t.index));
        if (maxIndex >= textBlocks.length) {
            logger.warn(`[NodeHelpTranslator] 快取與目前內容不匹配(索引溢位)，跳過恢復: ${nodeName}`);
            return false;
        }

        // 恢復翻譯
        // 構建全量的 translations 陣列
        // cached.translations 是稀疏的，只包含有翻譯的塊
        const appliedTranslations = new Array(textBlocks.length).fill(null);
        let matchCount = 0;

        cached.translations.forEach(item => {
            if (item.index < textBlocks.length) {
                // 可選：對比一下原文內容是否大致匹配？（防止內容微調導致錯位）
                // 這裡為了效能暫不對比原文，嚴格依賴提取順序
                appliedTranslations[item.index] = item.translation;
                matchCount++;
            }
        });

        if (matchCount === 0) return false;

        // 渲染
        this._renderTranslations(textBlocks, appliedTranslations, null); // passing null as nodeName to avoid recursive save

        // 恢復狀態
        const viewMode = cached.viewMode || (cached.bilingual !== false ? 'bilingual' : 'translation-only');
        this.stateCache.set(nodeName, { translated: true, viewMode: viewMode });

        // 更新按鈕狀態
        this._setButtonContent(btn, 'translated');

        // 更新 SplitButton 選單
        if (btn._paSplitBtn) {
            btn._paSplitBtn.updateMenu(this._getMenuItems(nodeName, viewMode));
        }

        // 應用顯示模式
        this._applyViewMode(contentEl, viewMode);

        logger.log(`[NodeHelpTranslator] 已從快取恢復翻譯: ${nodeName}`);
        return true;
    }

    cleanup() {
        // 清理定時器
        if (this._injectTimer) {
            clearTimeout(this._injectTimer);
            this._injectTimer = null;
        }

        // 停止並清理 MutationObserver
        if (this.observer) {
            this.observer.disconnect();
            this.observer = null;
        }
        this.isObserving = false;

        // 移除所有已注入的翻譯按鈕
        const translationButtons = document.querySelectorAll('.pa-help-translate-btn-container');
        translationButtons.forEach(btn => {
            // 清理 tooltip
            const mainBtn = btn.querySelector('.pa-translate-btn');
            if (mainBtn && mainBtn._paTooltip) {
                mainBtn._paTooltip.destroy();
                mainBtn._paTooltip = null;
            }
            // 移除按鈕容器
            btn.remove();
        });

        // 清理狀態快取
        this.stateCache.clear();

        // 重置目前幫助面板引用
        this.currentHelpPanel = {
            nodeName: null,
            element: null,
            bilingualSwitch: null
        };

        logger.log("[NodeHelpTranslator] 已清理所有資源");
    }

    /**
     * 應用檢視模式
     * @param {HTMLElement} contentEl 內容元素
     * @param {string} mode 'bilingual' | 'translation-only' | 'original-only'
     */
    _applyViewMode(contentEl, mode) {
        if (!contentEl) return;
        contentEl.classList.remove('pa-mode-bilingual', 'pa-mode-translation-only', 'pa-mode-original-only');

        switch (mode) {
            case 'bilingual':
                contentEl.classList.add('pa-mode-bilingual');
                break;
            case 'translation-only':
                contentEl.classList.add('pa-mode-translation-only');
                break;
            case 'original-only':
                contentEl.classList.add('pa-mode-original-only');
                break;
        }
    }

    /**
     * 取得下拉選單設定
     * @param {string} nodeName
     * @param {string} currentMode
     * @returns {Array}
     */
    _getMenuItems(nodeName, currentMode) {
        // 如果未顯式傳遞模式，則從狀態快取中實時取得（解決動態選單開啟時的狀態同步問題）
        if (!currentMode) {
            currentMode = this.stateCache.get(nodeName)?.viewMode || 'bilingual';
        }

        const btn = document.querySelector(`.pa-translate-btn[data-node-name="${nodeName}"]`);
        const targetLang = btn ? (btn.dataset.targetLang || 'zh') : 'zh';

        // 非同步取得最新設定（確保下次開啟或後台更新時資料正確）
        this._getTranslateConfig();

        // 立即使用的設定
        const cachedConfig = this._currentTranslateConfig;
        const currentServiceId = cachedConfig?.provider || null;
        const currentModelName = cachedConfig?.model || null;

        // 構建服務選擇子選單
        const serviceMenuItems = this._buildServiceMenuItems(nodeName, currentMode, currentServiceId, currentModelName);

        return [
            {
                label: '翻譯成中文',
                icon: targetLang === 'zh' ? 'pi pi-check' : '',
                className: targetLang === 'zh' ? 'pa-menu-item-active' : '',
                command: () => {
                    const b = document.querySelector(`.pa-translate-btn[data-node-name="${nodeName}"]`);
                    if (b) {
                        b.dataset.targetLang = 'zh';
                        if (this.currentHelpPanel.splitBtn) {
                            this.currentHelpPanel.splitBtn.updateMenu(this._getMenuItems(nodeName, currentMode));
                        }
                    }
                }
            },
            {
                label: '翻譯成英文',
                icon: targetLang === 'en' ? 'pi pi-check' : '',
                className: targetLang === 'en' ? 'pa-menu-item-active' : '',
                command: () => {
                    const b = document.querySelector(`.pa-translate-btn[data-node-name="${nodeName}"]`);
                    if (b) {
                        b.dataset.targetLang = 'en';
                        if (this.currentHelpPanel.splitBtn) {
                            this.currentHelpPanel.splitBtn.updateMenu(this._getMenuItems(nodeName, currentMode));
                        }
                    }
                }
            },
            { separator: true },
            {
                label: '中英對照',
                checked: currentMode === 'bilingual',
                command: () => this._handleModeChange(nodeName, 'bilingual')
            },
            {
                label: '顯示譯文',
                checked: currentMode === 'translation-only',
                command: () => this._handleModeChange(nodeName, 'translation-only')
            },
            {
                label: '顯示原文',
                checked: currentMode === 'original-only',
                command: () => this._handleModeChange(nodeName, 'original-only')
            },
            { separator: true },
            {
                label: '選擇服務',
                icon: 'pi pi-server',
                items: serviceMenuItems
            },
            { separator: true },
            {
                label: '重新翻譯',
                icon: 'pi pi-refresh',
                command: () => {
                    const b = document.querySelector(`.pa-translate-btn[data-node-name="${nodeName}"]`);
                    if (b) this._handleTranslateClick(new CustomEvent('re-translate'), b);
                }
            }
        ];
    }

    /**
     * 構建服務選擇子選單
     */
    _buildServiceMenuItems(nodeName, currentMode, currentServiceId, currentModelName) {
        const services = this._servicesCache || [];

        if (services.length === 0 && !this._servicesCache) {
            // 非同步載入服務列表，載入完成後重新整理選單
            this._getAvailableServices().then(() => {
                if (this.currentHelpPanel.splitBtn) {
                    this.currentHelpPanel.splitBtn.updateMenu(this._getMenuItems(nodeName, currentMode));
                }
            });
            return [{ label: '載入中...', disabled: true }];
        }

        const menuItems = [];

        // 為每個 LLM 服務建立選單項
        services.filter(s => s.llm_models && s.llm_models.length > 0).forEach(service => {
            const isCurrentService = currentServiceId === service.id;
            const models = service.llm_models || [];

            if (models.length === 0) return;

            // 建立模型子選單
            const modelItems = models.map(model => {
                const isCurrentModel = isCurrentService && currentModelName === model.name;
                return {
                    label: model.display_name || model.name,
                    icon: isCurrentModel ? 'pi pi-check' : '',
                    command: async () => {
                        const success = await this._setTranslateConfig(service.id, model.name);
                        if (success) {
                            // 立即更新本地快取，實現實時同步
                            this._currentTranslateConfig = { provider: service.id, model: model.name };

                            const modelLabel = model.display_name || model.name;
                            UIToolkit.showStatusTip(
                                document.querySelector(`.pa-translate-btn[data-node-name="${nodeName}"]`),
                                'success',
                                `已選擇: ${service.name} - ${modelLabel}`
                            );
                            if (this.currentHelpPanel.splitBtn) {
                                this.currentHelpPanel.splitBtn.updateMenu(this._getMenuItems(nodeName, currentMode));
                            }

                            // 廣播全域性服務變更事件，通知其他元件同步
                            window.dispatchEvent(new CustomEvent('pa-service-changed', {
                                detail: { service_type: 'translate', service_id: service.id, model_name: model.name }
                            }));
                        }
                    }
                };
            });

            menuItems.push({
                label: service.name || service.id,
                icon: isCurrentService ? 'pi pi-check-circle' : '',
                items: modelItems
            });
        });

        return menuItems;
    }

    async _handleModeChange(nodeName, mode) {
        const state = this.stateCache.get(nodeName);
        if (!state) return;

        state.viewMode = mode;
        this.stateCache.set(nodeName, state);

        const btn = document.querySelector(`.pa-translate-btn[data-node-name="${nodeName}"]`);
        if (!btn) return;

        // 尋找內容容器的增強邏輯
        // Find header then panel then content
        let contentEl = null;

        // 按鈕就在 properties-panel 中 (V3)
        const v3Panel = btn.closest('[data-testid="properties-panel"]');
        if (v3Panel) {
            contentEl = v3Panel.querySelector('.node-help-content');
        }

        if (contentEl) {
            this._applyViewMode(contentEl, mode);
        }

        const cachedData = this._loadFromCache(nodeName);
        if (cachedData) {
            this._saveToCache(nodeName, { ...cachedData, viewMode: mode });
        }

        if (this.currentHelpPanel.splitBtn) {
            this.currentHelpPanel.splitBtn.updateMenu(this._getMenuItems(nodeName, mode));
        }
    }
}

export const nodeHelpTranslator = new NodeHelpTranslator();
