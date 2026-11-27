/**
 * 規則設定管理器
 * 負責管理規則規則設定彈窗和相關功能
 */

import { app } from "../../../../scripts/app.js";
import { logger } from '../utils/logger.js';
import { ResourceManager } from "../utils/resourceManager.js";
import {
    createSettingsDialog,
    createFormGroup,
    createInputGroup,
    createSelectGroup,
    createTextareaGroup,
    createComboBoxGroup,
    createSelectButtonGroup
} from "./uiComponents.js";
import { APIService } from "../services/api.js";
import { tUI } from "../utils/uiI18n.js";



class RulesConfigManager {
    constructor() {
        this.systemPrompts = null;
        // ---儲存規則列表資料---
        this.expandPrompts = [];
        this.zhVisionPrompts = [];
        this.enVisionPrompts = [];
        this.videoPrompts = [];
        // ---目前啟用的規則ID---
        this.activeExpandPromptId = null;
        this.activeZhVisionPromptId = null;
        this.activeEnVisionPromptId = null;
        this.activeVideoPromptId = null;

        this.isDirty = false;
        this.initialState = null; // 用於儲存狀態備份
    }

    /**
     * 備份目前狀態
     */
    _backupState() {
        this.initialState = {
            expandPrompts: JSON.parse(JSON.stringify(this.expandPrompts)),
            translatePrompts: JSON.parse(JSON.stringify(this.translatePrompts || [])),
            zhVisionPrompts: JSON.parse(JSON.stringify(this.zhVisionPrompts)),
            enVisionPrompts: JSON.parse(JSON.stringify(this.enVisionPrompts)),
            videoPrompts: JSON.parse(JSON.stringify(this.videoPrompts || [])),
            activeExpandPromptId: this.activeExpandPromptId,
            activeZhVisionPromptId: this.activeZhVisionPromptId,
            activeEnVisionPromptId: this.activeEnVisionPromptId,
            activeVideoPromptId: this.activeVideoPromptId,
        };
        this.isDirty = false;
        // 標記表單未修改
        const form = document.querySelector('.rules-config-dialog .rules-config-form');
        if (form && form.elements.modified_marker) {
            form.elements.modified_marker.value = 'initial';
        }
    }

    /**
     * 從備份恢復狀態
     */
    _restoreState() {
        if (this.initialState) {
            this.expandPrompts = JSON.parse(JSON.stringify(this.initialState.expandPrompts));
            this.translatePrompts = JSON.parse(JSON.stringify(this.initialState.translatePrompts || []));
            this.zhVisionPrompts = JSON.parse(JSON.stringify(this.initialState.zhVisionPrompts));
            this.enVisionPrompts = JSON.parse(JSON.stringify(this.initialState.enVisionPrompts));
            this.videoPrompts = JSON.parse(JSON.stringify(this.initialState.videoPrompts || []));
            this.activeExpandPromptId = this.initialState.activeExpandPromptId;
            this.activeZhVisionPromptId = this.initialState.activeZhVisionPromptId;
            this.activeEnVisionPromptId = this.initialState.activeEnVisionPromptId;
            this.activeVideoPromptId = this.initialState.activeVideoPromptId;
        }
        this.isDirty = false;
    }


    /**
     * 標記設定已修改
     */
    _setDirty() {
        this.isDirty = true;
        // 觸發表單修改，以便通用對話方塊檢測到未儲存的更改
        const form = document.querySelector('.rules-config-dialog .rules-config-form');
        if (form && form.elements.modified_marker) {
            form.elements.modified_marker.value = 'modified_' + Date.now();
            form.elements.modified_marker.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }

    /**
     * 顯示規則設定彈窗
     */
    showRulesConfigModal() {
        try {
            logger.debug('開啟規則設定彈窗');

            createSettingsDialog({
                title: `<i class="pi pi-list" style="margin-right: 8px;"></i>${tUI('規則管理器')}`,
                dialogClassName: 'rules-config-dialog',
                disableBackdropAndCloseOnClickOutside: true,
                renderContent: (container) => {
                    this._createRulesConfigUI(container);
                },
                onSave: async () => {
                    if (this.isDirty) {
                        try {
                            await this._saveConfigToServer();
                            this._backupState(); // 儲存成功後更新備份
                            app.extensionManager.toast.add({
                                severity: "success",
                                summary: "設定已儲存",
                                detail: "所有更改已成功儲存到伺服器",
                                life: 3000
                            });
                        } catch (error) {
                            // 錯誤提示已在 _saveConfigToServer 中處理
                            return false; // 儲存失敗時阻止關閉對話方塊
                        }
                    } else {
                        app.extensionManager.toast.add({
                            severity: "info",
                            summary: "無更改",
                            detail: "設定沒有未儲存的更改",
                            life: 3000
                        });
                    }
                    return true; // 關閉對話方塊
                },
                onCancel: () => {
                    // createSettingsDialog 的通用邏輯會處理確認
                    // 如果使用者確認取消，我們在這裡恢復狀態
                    if (this.isDirty) {
                        this._restoreState();
                        this._renderPromptLists(); // 重新渲染以顯示恢復後的狀態
                    }
                    return true; // 允許關閉
                }
            });
        } catch (error) {
            logger.error(`開啟規則設定彈窗失敗: ${error.message}`);
            app.extensionManager.toast.add({
                severity: "error",
                    summary: tUI("開啟設定失敗"),
                    detail: error.message || "開啟設定彈窗過程中發生錯誤",
                    life: 3000
                });
        }
    }

    /**
     * 建立規則設定UI
     * @param {HTMLElement} container 容器元素
     */
    _createRulesConfigUI(container) {
        const form = document.createElement('form');
        form.onsubmit = (e) => e.preventDefault();
        form.className = 'rules-config-form';

        // 新增一個隱藏輸入，用於髒檢查
        const hiddenInput = document.createElement('input');
        hiddenInput.type = 'hidden';
        hiddenInput.name = 'modified_marker';
        hiddenInput.value = 'initial';
        form.appendChild(hiddenInput);

        // ---建立標籤頁容器---
        const tabContainer = document.createElement('div');
        tabContainer.className = 'rules-config-tabs';

        // ---建立標籤頁頭部包裝容器（包含標籤按鈕和新增按鈕）---
        const tabHeaderWrapper = document.createElement('div');
        tabHeaderWrapper.className = 'tab-header-wrapper';

        // ---建立標籤頁頭部---
        const tabHeader = document.createElement('div');
        tabHeader.className = 'tab-header';

        // ---建立新增按鈕容器---
        const addButtonContainer = document.createElement('div');
        addButtonContainer.className = 'tab-header-actions';

        // 定義標籤頁設定（包含是否有新增按鈕）
        const tabs = [
            { id: 'expand', title: tUI('提示詞優化規則'), subtitle: tUI('提示詞優化潤色提示詞'), addLabel: tUI('新增提示詞優化規則') },
            { id: 'zhVision', title: tUI('中文反推'), subtitle: tUI('影像反推中文提示詞'), addLabel: tUI('新增中文反推規則') },
            { id: 'enVision', title: tUI('英文反推'), subtitle: tUI('影像反推英文提示詞'), addLabel: tUI('新增英文反推規則') },
            { id: 'video', title: tUI('影片反推'), subtitle: tUI('將影片反推提示詞'), addLabel: tUI('新增影片反推規則') },
            { id: 'translate', title: tUI('翻譯規則'), subtitle: tUI('大模型翻譯規則'), addLabel: null }
        ];

        // 建立標籤按鈕
        tabs.forEach((tab, index) => {
            const button = this._createRuleTabButton(tab.id, tab.title, tab.subtitle);
            if (index === 0) {
                button.classList.add('active');
            }
            tabHeader.appendChild(button);
        });

        // 建立各標籤頁對應的新增按鈕（初始只顯示第一個）
        tabs.forEach((tab, index) => {
            if (tab.addLabel) {
                const addButton = document.createElement('button');
                addButton.className = 'p-button p-component p-button-sm tab-add-button';
                addButton.type = 'button';
                addButton.dataset.tab = tab.id;
                addButton.innerHTML = `<span class="p-button-icon-left pi pi-plus"></span><span class="p-button-label">${tab.addLabel}</span>`;
                addButton.onclick = () => {
                    this._showPromptEditDialog(tab.id, null);
                };
                // 只顯示第一個標籤頁的按鈕
                addButton.style.display = index === 0 ? 'inline-flex' : 'none';
                addButtonContainer.appendChild(addButton);
            }
        });

        tabHeaderWrapper.appendChild(tabHeader);
        tabHeaderWrapper.appendChild(addButtonContainer);
        tabContainer.appendChild(tabHeaderWrapper);

        // ---建立標籤頁內容容器---
        const tabContent = document.createElement('div');
        tabContent.className = 'tab-content';

        // 建立各個標籤頁內容
        const expandPane = this._createExpandTabPane();
        const zhVisionPane = this._createVisionTabPane('zhVision', '中文反推規則');
        const enVisionPane = this._createVisionTabPane('enVision', '英文反推規則');
        const videoPane = this._createVideoTabPane();
        const translatePane = this._createTranslateTabPane();

        tabContent.appendChild(expandPane);
        tabContent.appendChild(zhVisionPane);
        tabContent.appendChild(enVisionPane);
        tabContent.appendChild(videoPane);
        tabContent.appendChild(translatePane);

        tabContainer.appendChild(tabContent);
        form.appendChild(tabContainer);
        container.appendChild(form);

        // 預設顯示第一個標籤頁
        this._switchRuleTab('expand', tabHeader, tabContent);

        // 載入系統規則設定
        this._loadSystemPrompts();
    }

    /**
     * 建立規則標籤按鈕
     * @param {string} tabId 標籤ID
     * @param {string} title 標籤標題
     * @param {string} subtitle 標籤副標題
     * @returns {HTMLElement} 標籤按鈕元素
     */
    _createRuleTabButton(tabId, title, subtitle) {
        const button = document.createElement('button');
        button.className = 'tab-button';
        button.dataset.tab = tabId;
        button.type = 'button';

        const titleEl = document.createElement('div');
        titleEl.className = 'tab-title';
        titleEl.textContent = title;
        button.appendChild(titleEl);

        if (subtitle) {
            const subtitleEl = document.createElement('div');
            subtitleEl.className = 'tab-subtitle';
            subtitleEl.textContent = subtitle;
            button.appendChild(subtitleEl);
        }

        // 點選切換標籤
        button.addEventListener('click', () => {
            const tabHeader = button.parentElement;
            // tabHeader 在 tab-header-wrapper 內，tabContent 是 wrapper 的下一個兄弟元素
            const tabHeaderWrapper = tabHeader.parentElement;
            const tabContent = tabHeaderWrapper.nextElementSibling;
            this._switchRuleTab(tabId, tabHeader, tabContent);
        });

        return button;
    }

    /**
     * 切換規則標籤頁
     * @param {string} tabId 標籤ID
     * @param {HTMLElement} header 標籤頭部容器
     * @param {HTMLElement} contentContainer 內容容器
     */
    _switchRuleTab(tabId, header, contentContainer) {
        // 更新標籤按鈕狀態
        header.querySelectorAll('.tab-button').forEach(btn => {
            if (btn.dataset.tab === tabId) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });

        // 顯示對應內容
        contentContainer.querySelectorAll('.tab-pane').forEach(pane => {
            pane.style.display = pane.dataset.tab === tabId ? 'block' : 'none';
        });

        // 切換新增按鈕的顯示狀態
        const actionsContainer = header.parentElement?.querySelector('.tab-header-actions');
        if (actionsContainer) {
            actionsContainer.querySelectorAll('.tab-add-button').forEach(btn => {
                btn.style.display = btn.dataset.tab === tabId ? 'inline-flex' : 'none';
            });
        }
    }

    /**
     * 建立擴寫規則標籤頁內容
     * @returns {HTMLElement} 標籤頁內容元素
     */
    _createExpandTabPane() {
        const pane = document.createElement('div');
        pane.className = 'tab-pane';
        pane.dataset.tab = 'expand';
        pane.style.display = 'none';
        pane.style.padding = '16px';

        // 建立規則列表容器
        const listContainer = document.createElement('div');
        listContainer.className = 'prompt-list-container';

        const listHeader = document.createElement('div');
        listHeader.className = 'prompt-list-header';
        listHeader.innerHTML = `
            <div class="prompt-list-cell status-cell">狀態</div>
            <div class="prompt-list-cell name-cell">規則名稱</div>
            <div class="prompt-list-cell content-cell">規則內容</div>
            <div class="prompt-list-cell action-cell">操作</div>
        `;
        this._addHeaderResizers(listHeader);

        const scrollList = document.createElement('div');
        scrollList.className = 'prompt-scroll-list';

        listContainer.appendChild(listHeader);
        listContainer.appendChild(scrollList);
        pane.appendChild(listContainer);

        // 儲存列表引用
        this.expandScrollList = scrollList;

        return pane;
    }

    /**
     * 建立翻譯規則標籤頁內容（只讀編輯模式）
     * @returns {HTMLElement} 標籤頁內容元素
     */
    _createTranslateTabPane() {
        const pane = document.createElement('div');
        pane.className = 'tab-pane';
        pane.dataset.tab = 'translate';
        pane.style.display = 'none';
        pane.style.padding = '16px';



        // 建立翻譯規則列表容器
        const listContainer = document.createElement('div');
        listContainer.className = 'prompt-list-container';

        const listHeader = document.createElement('div');
        listHeader.className = 'prompt-list-header';
        listHeader.innerHTML = `
            <div class="prompt-list-cell name-cell">規則名稱</div>
            <div class="prompt-list-cell content-cell">規則內容</div>
            <div class="prompt-list-cell action-cell">操作</div>
        `;
        this._addHeaderResizers(listHeader);

        const scrollList = document.createElement('div');
        scrollList.className = 'prompt-scroll-list';

        listContainer.appendChild(listHeader);
        listContainer.appendChild(scrollList);
        pane.appendChild(listContainer);
        // 建立提示資訊
        const notice = document.createElement('div');
        notice.className = 'rule-pane-notice';
        notice.innerHTML = `<i class="pi pi-info-circle"></i> ${tUI('翻譯規則僅支援編輯，不支援新增和刪除')}`;
        pane.appendChild(notice);

        // 儲存列表引用
        this.translateScrollList = scrollList;

        return pane;
    }

    /**
     * 建立反推規則標籤頁內容
     * @param {string} type 型別 (zhVision/enVision)
     * @param {string} title 標題
     * @returns {HTMLElement} 標籤頁內容元素
     */
    _createVisionTabPane(type, title) {
        const pane = document.createElement('div');
        pane.className = 'tab-pane';
        pane.dataset.tab = type;
        pane.style.display = 'none';
        pane.style.padding = '16px';

        // 建立規則列表容器
        const listContainer = document.createElement('div');
        listContainer.className = 'prompt-list-container vision-prompt-list-container';

        const listHeader = document.createElement('div');
        listHeader.className = 'prompt-list-header';
        listHeader.innerHTML = `
            <div class="prompt-list-cell status-cell">狀態</div>
            <div class="prompt-list-cell name-cell">規則名稱</div>
            <div class="prompt-list-cell content-cell">規則內容</div>
            <div class="prompt-list-cell action-cell">操作</div>
        `;
        this._addHeaderResizers(listHeader);

        const scrollList = document.createElement('div');
        scrollList.className = 'prompt-scroll-list';

        listContainer.appendChild(listHeader);
        listContainer.appendChild(scrollList);
        pane.appendChild(listContainer);

        // 儲存列表引用
        if (type === 'zhVision') {
            this.zhVisionScrollList = scrollList;
        } else {
            this.enVisionScrollList = scrollList;
        }

        return pane;
    }

    /**
     * 建立影片反推規則標籤頁內容
     * @returns {HTMLElement} 標籤頁內容元素
     */
    _createVideoTabPane() {
        const pane = document.createElement('div');
        pane.className = 'tab-pane';
        pane.dataset.tab = 'video';
        pane.style.display = 'none';
        pane.style.padding = '16px';

        // 建立規則列表容器
        const listContainer = document.createElement('div');
        listContainer.className = 'prompt-list-container video-prompt-list-container';

        const listHeader = document.createElement('div');
        listHeader.className = 'prompt-list-header';
        listHeader.innerHTML = `
            <div class="prompt-list-cell status-cell">狀態</div>
            <div class="prompt-list-cell name-cell">規則名稱</div>
            <div class="prompt-list-cell content-cell">規則內容</div>
            <div class="prompt-list-cell action-cell">操作</div>
        `;
        this._addHeaderResizers(listHeader);

        const scrollList = document.createElement('div');
        scrollList.className = 'prompt-scroll-list';

        listContainer.appendChild(listHeader);
        listContainer.appendChild(scrollList);
        pane.appendChild(listContainer);

        // 儲存列表引用
        this.videoScrollList = scrollList;

        return pane;
    }

    /**
     * 載入系統規則設定
     */
    async _loadSystemPrompts() {
        try {
            const response = await fetch(APIService.getApiUrl('/config/system_prompts'));
            if (!response.ok) {
                throw new Error(`載入系統規則設定失敗: ${response.status} ${response.statusText}`);
            }

            const data = await response.json();
            this.systemPrompts = data;

            // 取得啟用的規則ID
            const activePrompts = data.active_prompts || {};
            const activeExpandId = activePrompts.expand;
            const activeZhVisionId = activePrompts.vision_zh;
            const activeEnVisionId = activePrompts.vision_en;

            // 輸出載入的啟用ID
            logger.debug(`載入的啟用規則ID | expand:${activeExpandId || '無'} | vision_zh:${activeZhVisionId || '無'} | vision_en:${activeEnVisionId || '無'}`);

            // 轉換擴寫規則資料
            this.expandPrompts = [];
            if (data.expand_prompts) {
                // 儲存原始順序，以便在儲存時恢復
                this.originalExpandOrder = Object.keys(data.expand_prompts);

                // 使用原始順序遍歷鍵
                this.originalExpandOrder.forEach(key => {
                    const prompt = data.expand_prompts[key];
                    // 使用設定中的鍵作為ID，而不是生成新的ID
                    this.expandPrompts.push({
                        id: key,
                        name: prompt.name || key, // 如果沒有名稱，使用鍵作為名稱
                        tags: prompt.tags || [],
                        category: prompt.category || '',
                        showIn: prompt.showIn || ['frontend', 'node'],
                        content: prompt.content,
                        isActive: key === activeExpandId, // 根據active_prompts判斷是否啟用
                        order: this.originalExpandOrder.indexOf(key) // 儲存原始順序
                    });
                });

                // 如果沒有找到啟用的規則，則啟用第一個
                if (!activeExpandId && this.expandPrompts.length > 0) {
                    this.expandPrompts[0].isActive = true;
                    this.activeExpandPromptId = this.expandPrompts[0].id;
                } else {
                    this.activeExpandPromptId = activeExpandId;
                }

                // 按原始順序排序
                this.expandPrompts.sort((a, b) => a.order - b.order);
            }

            // 轉換反推規則資料
            this.zhVisionPrompts = [];
            this.enVisionPrompts = [];
            if (data.vision_prompts) {
                // 儲存原始順序
                this.originalVisionOrder = Object.keys(data.vision_prompts);

                // 分別儲存中文和英文規則的鍵
                const zhKeys = [];
                const enKeys = [];

                // 先分類所有鍵
                this.originalVisionOrder.forEach(key => {
                    const prompt = data.vision_prompts[key];
                    // 根據ID或內容判斷是中文還是英文
                    const isChinese = key.includes('zh') || /[\u4e00-\u9fa5]/.test(prompt.content);

                    if (isChinese) {
                        zhKeys.push(key);
                    } else {
                        enKeys.push(key);
                    }
                });

                // 處理中文規則
                zhKeys.forEach((key, index) => {
                    const prompt = data.vision_prompts[key];
                    this.zhVisionPrompts.push({
                        id: key,
                        name: prompt.name || key,
                        tags: prompt.tags || [],
                        category: prompt.category || '',
                        showIn: prompt.showIn || ['frontend', 'node'],
                        content: prompt.content,
                        isActive: key === activeZhVisionId,
                        order: this.originalVisionOrder.indexOf(key) // 儲存原始順序
                    });
                });

                // 處理英文規則
                enKeys.forEach((key, index) => {
                    const prompt = data.vision_prompts[key];
                    this.enVisionPrompts.push({
                        id: key,
                        name: prompt.name || key,
                        tags: prompt.tags || [],
                        category: prompt.category || '',
                        showIn: prompt.showIn || ['frontend', 'node'],
                        content: prompt.content,
                        isActive: key === activeEnVisionId,
                        order: this.originalVisionOrder.indexOf(key) // 儲存原始順序
                    });
                });

                // 按原始順序排序
                this.zhVisionPrompts.sort((a, b) => a.order - b.order);
                this.enVisionPrompts.sort((a, b) => a.order - b.order);

                // 如果沒有找到啟用的中文規則，則啟用第一個
                if (!activeZhVisionId && this.zhVisionPrompts.length > 0) {
                    this.zhVisionPrompts[0].isActive = true;
                    this.activeZhVisionPromptId = this.zhVisionPrompts[0].id;
                } else {
                    this.activeZhVisionPromptId = activeZhVisionId;
                }

                // 如果沒有找到啟用的英文規則，則啟用第一個
                if (!activeEnVisionId && this.enVisionPrompts.length > 0) {
                    this.enVisionPrompts[0].isActive = true;
                    this.activeEnVisionPromptId = this.enVisionPrompts[0].id;
                } else {
                    this.activeEnVisionPromptId = activeEnVisionId;
                }
            }

            // 轉換翻譯規則資料（只讀編輯模式）
            this.translatePrompts = [];
            if (data.translate_prompts) {
                Object.keys(data.translate_prompts).forEach(key => {
                    const prompt = data.translate_prompts[key];
                    this.translatePrompts.push({
                        id: key,
                        name: key, // 使用鍵作為名稱
                        content: prompt.content,
                        role: prompt.role || 'system',
                        isReadOnly: true // 標記為只讀（不可增刪）
                    });
                });
            }

            // 轉換影片反推規則資料
            this.videoPrompts = [];
            const activeVideoId = activePrompts.video;
            if (data.video_prompts) {
                const videoKeys = Object.keys(data.video_prompts);
                videoKeys.forEach((key, index) => {
                    const prompt = data.video_prompts[key];
                    this.videoPrompts.push({
                        id: key,
                        name: prompt.name || key,
                        tags: prompt.tags || [],
                        category: prompt.category || '',
                        showIn: prompt.showIn || ['frontend', 'node'],
                        content: prompt.content,
                        isActive: key === activeVideoId,
                        order: index
                    });
                });

                // 如果沒有找到啟用的影片反推規則，則啟用第一個
                if (!activeVideoId && this.videoPrompts.length > 0) {
                    this.videoPrompts[0].isActive = true;
                    this.activeVideoPromptId = this.videoPrompts[0].id;
                } else {
                    this.activeVideoPromptId = activeVideoId;
                }
            }

            // 備份初始狀態
            this._backupState();

            // 渲染列表
            this._renderPromptLists();

        } catch (error) {
            logger.error("載入系統規則設定失敗:", error);
            app.extensionManager.toast.add({
                severity: "error",
                summary: "載入失敗",
                detail: error.message || "載入系統規則設定過程中發生錯誤",
                life: 3000
            });
        }
    }

    /**
     * 渲染規則列表
     */
    _renderPromptLists() {
        logger.debug(`開始渲染規則列表 | 提示詞優化規則:${this.expandPrompts.length}個 | 翻譯規則:${this.translatePrompts?.length || 0}個 | 中文反推:${this.zhVisionPrompts.length}個 | 英文反推:${this.enVisionPrompts.length}個`);

        // 渲染擴寫規則列表
        if (this.expandScrollList) {
            this._renderPromptList(this.expandScrollList, this.expandPrompts, 'expand');
            logger.debug(`渲染提示詞優化規則列表完成`);
        } else {
            logger.error(`提示詞優化規則列表容器不存在`);
        }

        // 渲染翻譯規則列表（只讀編輯模式）
        if (this.translateScrollList) {
            this._renderTranslateList(this.translateScrollList, this.translatePrompts || []);
            logger.debug(`渲染翻譯規則列表完成`);
        }

        // 渲染中文反推規則列表
        if (this.zhVisionScrollList) {
            this._renderPromptList(this.zhVisionScrollList, this.zhVisionPrompts, 'zhVision');
            logger.debug(`渲染中文反推規則列表完成`);
        } else {
            logger.error(`中文反推規則列表容器不存在`);
        }

        // 渲染英文反推規則列表
        if (this.enVisionScrollList) {
            this._renderPromptList(this.enVisionScrollList, this.enVisionPrompts, 'enVision');
            logger.debug(`渲染英文反推規則列表完成`);
        } else {
            logger.error(`英文反推規則列表容器不存在`);
        }

        // 渲染影片反推規則列表
        if (this.videoScrollList) {
            this._renderPromptList(this.videoScrollList, this.videoPrompts || [], 'video');
            logger.debug(`渲染影片反推規則列表完成`);
        }
    }


    /**
     * 渲染翻譯規則列表（只讀編輯模式）
     * @param {HTMLElement} container 列表容器
     * @param {Array} prompts 翻譯規則陣列
     */
    _renderTranslateList(container, prompts) {
        container.innerHTML = '';

        prompts.forEach(prompt => {
            const row = document.createElement('div');
            row.className = 'prompt-list-row translate-row';
            row.dataset.promptId = prompt.id;
            row.dataset.type = 'translate';

            // 名稱列
            const nameCell = document.createElement('div');
            nameCell.className = 'prompt-list-cell name-cell';
            nameCell.textContent = prompt.name;
            nameCell.title = prompt.name;

            // 內容列
            const contentCell = document.createElement('div');
            contentCell.className = 'prompt-list-cell content-cell';
            contentCell.textContent = prompt.content;
            contentCell.title = prompt.content;

            // 操作列（只有編輯按鈕）
            const actionCell = document.createElement('div');
            actionCell.className = 'prompt-list-cell action-cell';

            const editBtn = document.createElement('button');
            editBtn.className = 'prompt-action-btn edit-btn';
            editBtn.innerHTML = '<span class="pi pi-pencil"></span>';
            editBtn.title = tUI('編輯翻譯規則');
            editBtn.onclick = (e) => {
                e.stopPropagation();
                this._showTranslateEditDialog(prompt.id);
            };

            actionCell.appendChild(editBtn);

            row.appendChild(nameCell);
            row.appendChild(contentCell);
            row.appendChild(actionCell);

            container.appendChild(row);
        });
    }

    /**
     * 顯示翻譯規則編輯對話方塊
     * @param {string} promptId 翻譯規則ID
     */
    _showTranslateEditDialog(promptId) {
        const prompt = (this.translatePrompts || []).find(p => p.id === promptId);
        if (!prompt) {
            logger.error(`找不到翻譯規則: ${promptId}`);
            return;
        }

        createSettingsDialog({
            title: `<i class="pi pi-pencil" style="margin-right: 8px;"></i>${tUI('編輯翻譯規則')}`,
            isConfirmDialog: true,
            dialogClassName: 'translate-edit-dialog',
            renderContent: (content) => {
                content.className += ' dialog-form-content';
                content.style.padding = '1rem';
                content.style.display = 'flex';
                content.style.flexDirection = 'column';
                content.style.flex = '1';

                // 顯示規則名稱（只讀）
                const nameGroup = document.createElement('div');
                nameGroup.className = 'settings-form-group-item';
                nameGroup.innerHTML = `
                    <label class="settings-form-label">規則名稱</label>
                    <div class="settings-input-wrapper">
                        <input type="text" class="settings-input" value="${prompt.name}" disabled style="opacity: 0.7;" />
                    </div>
                `;
                nameGroup.style.marginBottom = '10px';

                // 建立內容編輯區
                const contentTextarea = createTextareaGroup('規則內容', tUI('請輸入翻譯規則內容'), 10);
                contentTextarea.group.style.flex = '1';
                contentTextarea.group.style.display = 'flex';
                contentTextarea.group.style.flexDirection = 'column';
                contentTextarea.textarea.value = prompt.content || '';

                content.appendChild(nameGroup);
                content.appendChild(contentTextarea.group);

                content.contentTextarea = contentTextarea.textarea;
            },
            onSave: (content) => {
                const newContent = content.contentTextarea.value.trim();

                if (!newContent) {
                    app.extensionManager.toast.add({
                        severity: "error",
                        summary: tUI("編輯失敗"),
                        detail: "規則內容不能為空",
                        life: 3000
                    });
                    return false;
                }

                // 更新翻譯規則內容
                prompt.content = newContent;

                // 標記為已修改
                this._setDirty();

                // 重新渲染列表
                this._renderPromptLists();

                return true;
            }
        });
    }

    /**
     * 渲染單個規則列表
     * @param {HTMLElement} container 列表容器
     * @param {Array} prompts 規則陣列
     * @param {string} type 型別
     */
    _renderPromptList(container, prompts, type) {
        container.innerHTML = '';

        prompts.forEach(prompt => {
            const row = document.createElement('div');
            row.className = 'prompt-list-row';
            row.dataset.promptId = prompt.id;
            row.dataset.type = type;
            row.dataset.order = prompt.order; // 新增順序屬性到DOM元素，方便除錯

            // 狀態列 - 可點選切換狀態
            const statusCell = document.createElement('div');
            statusCell.className = 'prompt-list-cell status-cell';
            const statusIcon = document.createElement('span');
            statusIcon.className = prompt.isActive ? 'pi pi-check-circle active-status' : 'pi pi-circle-off inactive-status';
            statusIcon.title = prompt.isActive ? tUI('目前使用中，點選取消啟用') : tUI('未啟用，點選啟用');
            statusCell.appendChild(statusIcon);
            statusCell.onclick = (e) => {
                e.stopPropagation();
                this._togglePromptActive(type, prompt.id);
            };

            // 名稱列
            const nameCell = document.createElement('div');
            nameCell.className = 'prompt-list-cell name-cell';
            // 使用name屬性顯示名稱，而不是id
            nameCell.textContent = prompt.name;
            nameCell.title = prompt.name;

            // 新增列寬調整手柄
            const nameResizer = document.createElement('div');
            nameResizer.className = 'column-resizer';
            nameCell.appendChild(nameResizer);
            this._addColumnResizer(nameResizer, nameCell);

            // 內容列
            const contentCell = document.createElement('div');
            contentCell.className = 'prompt-list-cell content-cell';
            const contentPreview = prompt.content.length > 50 ?
                prompt.content.substring(0, 50) + '...' : prompt.content;
            contentCell.textContent = contentPreview;
            contentCell.title = prompt.content;

            // 新增列寬調整手柄
            const contentResizer = document.createElement('div');
            contentResizer.className = 'column-resizer';
            contentCell.appendChild(contentResizer);
            this._addColumnResizer(contentResizer, contentCell);

            // 操作列
            const actionCell = document.createElement('div');
            actionCell.className = 'prompt-list-cell action-cell';

            // 編輯按鈕
            const editButton = document.createElement('button');
            editButton.className = 'prompt-action-btn edit-btn';
            editButton.innerHTML = '<span class="pi pi-pencil"></span>';
            editButton.title = tUI('編輯');
            editButton.onclick = (e) => {
                e.stopPropagation();
                this._showPromptEditDialog(type, prompt.id);
            };

            // 刪除按鈕
            const deleteButton = document.createElement('button');
            deleteButton.className = 'prompt-action-btn delete-btn';
            deleteButton.innerHTML = '<span class="pi pi-trash"></span>';
            deleteButton.title = tUI('刪除');
            deleteButton.onclick = (e) => {
                e.stopPropagation();
                this._deletePrompt(type, prompt.id);
            };

            actionCell.appendChild(editButton);
            actionCell.appendChild(deleteButton);

            row.appendChild(statusCell);
            row.appendChild(nameCell);
            row.appendChild(contentCell);
            row.appendChild(actionCell);

            container.appendChild(row);
        });

        // 初始化拖拽排序
        this._initSortable(container, type);
    }

    /**
     * 取得已存在的分類列表
     * 從所有規則型別中提取已使用的分類
     * @returns {Array<{value: string, text: string}>} 分類選項列表
     */
    _getExistingCategories() {
        const categories = new Set();

        // 從所有規則型別中提取分類
        const allPrompts = [
            ...this.expandPrompts,
            ...this.zhVisionPrompts,
            ...this.enVisionPrompts,
            ...this.videoPrompts
        ];

        allPrompts.forEach(prompt => {
            if (prompt.category && typeof prompt.category === 'string') {
                categories.add(prompt.category);
            }
        });

        // 轉換為下拉選項格式
        return Array.from(categories)
            .sort() // 按字母順序排序
            .map(cat => ({ value: cat, text: cat }));
    }

    /**
     * 顯示規則編輯對話方塊
     * @param {string} type 型別
     * @param {string|null} promptId 規則ID，null表示新建
     */
    _showPromptEditDialog(type, promptId) {
        this._showPromptConfigDialog(type, promptId);
    }



    /**
     * 顯示通用的規則設定彈窗
     * @param {string} defaultType 預設型別
     * @param {string|null} promptId 規則ID，null表示新建
     */
    _showPromptConfigDialog(defaultType = 'expand', promptId = null) {
        const isEdit = !!promptId;
        let editData = null;

        // 如果是編輯模式，查詢對應的資料
        if (isEdit) {
            if (defaultType === 'expand') {
                editData = this.expandPrompts.find(p => p.id === promptId);
            } else if (defaultType === 'zhVision') {
                editData = this.zhVisionPrompts.find(p => p.id === promptId);
            } else if (defaultType === 'enVision') {
                editData = this.enVisionPrompts.find(p => p.id === promptId);
            } else if (defaultType === 'video') {
                editData = this.videoPrompts.find(p => p.id === promptId);
            }
        }

        createSettingsDialog({
            title: isEdit ? tUI('編輯規則') : tUI('新增規則'),
            isConfirmDialog: true,
            dialogClassName: 'prompt-edit-dialog',
            disableBackdropAndCloseOnClickOutside: true,
            saveButtonText: isEdit ? tUI('儲存') : tUI('新增'),
            cancelButtonText: tUI('取消'),
            renderContent: (content) => {
                content.className += ' dialog-form-content';
                content.style.padding = '10px 40px'; // 增加兩側留白
                content.style.display = 'flex';
                content.style.flexDirection = 'column';
                content.style.flex = '1';
                content.style.overflow = 'hidden'; // 整體不滾動，內部 textarea 滾動

                // 建立規則名稱輸入框
                const nameInput = createInputGroup('規則名稱', tUI('請輸入規則名稱'));
                nameInput.group.style.marginBottom = '10px';
                if (isEdit && editData) {
                    nameInput.input.value = editData.name || '';
                }

                // 建立規則型別下拉框
                const typeOptions = [
                    { value: 'expand', text: '提示詞優化' },
                    { value: 'zhVision', text: '反推（中文）' },
                    { value: 'enVision', text: '反推（英文）' },
                    { value: 'video', text: '影片反推' }
                ];
                const typeSelect = createSelectGroup('規則型別', typeOptions, defaultType);
                typeSelect.group.style.marginBottom = '10px';

                // 建立分類選擇框（可輸入）
                const categoryOptions = this._getExistingCategories();
                const initialCategory = (isEdit && editData) ? (editData.category || '') : '';
                const categoryComboBox = createComboBoxGroup('分類', categoryOptions, initialCategory, {
                    placeholder: '輸入或選擇分類（可留空）',
                    emptyText: '暫無分類'
                });
                categoryComboBox.group.style.flex = '1';
                categoryComboBox.group.style.marginBottom = '0';

                // 建立顯示位置選擇元件
                const showInOptions = [
                    { value: 'frontend', label: '小助手上顯示' },
                    { value: 'node', label: '節點上顯示' }
                ];
                // 取得初始值：編輯時從規則資料讀取，新建時預設都選取
                const initialShowIn = (isEdit && editData && editData.showIn)
                    ? editData.showIn
                    : ['frontend', 'node'];
                const showInSelectButton = createSelectButtonGroup('', showInOptions, initialShowIn, {
                    mode: 'multiple',
                    size: 'small',
                    allowEmpty: true
                });
                showInSelectButton.group.style.marginBottom = '0';

                // 建立行容器放置分類和顯示位置元件
                const categoryRow = document.createElement('div');
                categoryRow.style.display = 'flex';
                categoryRow.style.flexDirection = 'row';
                categoryRow.style.alignItems = 'flex-end';
                categoryRow.style.gap = '1rem';
                categoryRow.style.marginBottom = '10px';
                categoryRow.appendChild(categoryComboBox.group);
                categoryRow.appendChild(showInSelectButton.group);

                // 建立規則內容多行輸入框
                const contentTextarea = createTextareaGroup('規則內容', tUI('請輸入規則內容'));
                contentTextarea.group.style.marginBottom = '0';
                contentTextarea.group.style.flex = '1';
                contentTextarea.group.style.display = 'flex';
                contentTextarea.group.style.flexDirection = 'column';

                // 確保 textarea 填充容器
                const textareaContainer = contentTextarea.group.querySelector('.float-label-container');
                if (textareaContainer) {
                    textareaContainer.style.flex = '1';
                    textareaContainer.style.display = 'flex';
                    textareaContainer.style.flexDirection = 'column';
                    contentTextarea.textarea.style.flex = '1';
                }

                if (isEdit && editData) {
                    contentTextarea.textarea.value = editData.content || '';
                }

                content.appendChild(nameInput.group);
                content.appendChild(typeSelect.group);
                content.appendChild(categoryRow);
                content.appendChild(contentTextarea.group);

                content.nameInput = nameInput.input;
                content.typeSelect = typeSelect.select;
                content.categoryInput = categoryComboBox.input;
                content.showInSelectButton = showInSelectButton;
                content.contentTextarea = contentTextarea.textarea;

                // 聚焦名稱輸入框
                setTimeout(() => {
                    nameInput.input.focus();
                }, 100);
            },
            onSave: (content) => {
                const name = content.nameInput.value.trim();
                const type = content.typeSelect.value;
                const category = content.categoryInput.value.trim();
                const showIn = content.showInSelectButton.getValue();
                const promptContent = content.contentTextarea.value.trim();

                if (!name || !promptContent) {
                    app.extensionManager.toast.add({
                        severity: "error",
                        summary: isEdit ? tUI("編輯失敗") : tUI("新增失敗"),
                        detail: "規則名稱和內容不能為空",
                        life: 3000
                    });
                    return;
                }

                // 根據型別取得對應的陣列
                let targetArray;
                if (type === 'expand') {
                    targetArray = this.expandPrompts;
                } else if (type === 'zhVision') {
                    targetArray = this.zhVisionPrompts;
                } else if (type === 'enVision') {
                    targetArray = this.enVisionPrompts;
                } else if (type === 'video') {
                    targetArray = this.videoPrompts;
                } else {
                    logger.error(`未知的規則型別: ${type}`);
                    return;
                }

                // 檢查名稱是否重複（排除編輯時的自身）
                const isDuplicate = targetArray.some(p =>
                    (p.name === name || p.id === name) && (!isEdit || p.id !== promptId)
                );

                if (isDuplicate) {
                    app.extensionManager.toast.add({
                        severity: "error",
                        summary: isEdit ? tUI("編輯失敗") : tUI("新增失敗"),
                        detail: `${tUI('規則名稱')} "${name}" ${tUI('已存在')}`,
                        life: 3000
                    });
                    return;
                }

                if (isEdit) {
                    // 編輯模式：更新現有資料
                    if (editData) {
                        // 如果型別發生變化，需要從原陣列中移除，新增到新陣列
                        if (type !== defaultType) {
                            // 從原陣列中移除
                            let originalArray;
                            if (defaultType === 'expand') {
                                originalArray = this.expandPrompts;
                            } else if (defaultType === 'zhVision') {
                                originalArray = this.zhVisionPrompts;
                            } else if (defaultType === 'enVision') {
                                originalArray = this.enVisionPrompts;
                            }
                            const index = originalArray.findIndex(p => p.id === promptId);
                            if (index !== -1) {
                                originalArray.splice(index, 1);
                            }

                            // 新增到新陣列
                            // 為不同型別的規則設定不同的ID字首
                            let newId;
                            if (type === 'expand') {
                                newId = 'expand_' + name.replace(/\s+/g, '_');
                            } else if (type === 'zhVision') {
                                newId = 'vision_zh_' + name.replace(/\s+/g, '_');
                            } else if (type === 'enVision') {
                                newId = 'vision_en_' + name.replace(/\s+/g, '_');
                            } else {
                                newId = this._generateId();
                            }

                            const newPrompt = {
                                id: newId,
                                name: name,
                                category: category,
                                showIn: showIn,
                                content: promptContent,
                                isActive: false,
                                order: targetArray.length // 設定順序為目前陣列長度
                            };
                            targetArray.push(newPrompt);
                            logger.debug(`跨型別編輯規則 | 原型別:${defaultType} | 新型別:${type} | 新ID:${newId}`);
                        } else {
                            // 同型別編輯，直接更新
                            const oldName = editData.name;
                            editData.name = name;
                            editData.category = category;
                            editData.showIn = showIn;
                            editData.content = promptContent;

                            // 如果名稱發生了變化，則更新ID
                            if (oldName !== name) {
                                const oldId = editData.id;
                                let newId;

                                // 根據型別設定不同的ID字首
                                if (type === 'expand') {
                                    newId = 'expand_' + name.replace(/\s+/g, '_');
                                } else if (type === 'zhVision') {
                                    newId = 'vision_zh_' + name.replace(/\s+/g, '_');
                                } else if (type === 'enVision') {
                                    newId = 'vision_en_' + name.replace(/\s+/g, '_');
                                } else if (type === 'video') {
                                    newId = 'video_' + name.replace(/\s+/g, '_');
                                } else {
                                    newId = name;
                                }

                                editData.id = newId;
                                logger.debug(`更新規則ID | 型別:${type} | 舊ID:${oldId} | 新ID:${newId}`);
                            }
                        }
                    }
                } else {
                    // 新增模式：建立新資料
                    // 根據型別設定不同的ID字首
                    let newId;
                    if (type === 'expand') {
                        newId = 'expand_' + name.replace(/\s+/g, '_');
                    } else if (type === 'zhVision') {
                        newId = 'vision_zh_' + name.replace(/\s+/g, '_');
                    } else if (type === 'enVision') {
                        newId = 'vision_en_' + name.replace(/\s+/g, '_');
                    } else if (type === 'video') {
                        newId = 'video_' + name.replace(/\s+/g, '_');
                    } else {
                        newId = name;
                    }

                    const newPrompt = {
                        id: newId,
                        name: name,
                        category: category,
                        showIn: showIn,
                        content: promptContent,
                        isActive: false, // 預設不啟用
                        order: targetArray.length // 設定順序為目前陣列長度，確保新增到末尾
                    };
                    targetArray.push(newPrompt);

                    // 輸出除錯資訊
                    logger.debug(`新增新規則 | 型別:${type} | ID:${newId} | 順序:${newPrompt.order} | 陣列長度:${targetArray.length}`);
                }

                // 標記為已修改
                this._setDirty();

                // 重新渲染對應的列表
                this._renderPromptLists();

                return true;
            }
        });
    }

    /**
     * 生成唯一ID
     * @returns {string} 唯一ID
     */
    _generateId() {
        return 'prompt_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    }

    /**
     * 重新整理所有規則列表
     * 注意：為了保持一致性，建議直接使用_renderPromptLists方法
     */
    _refreshPromptLists() {
        // 直接呼叫_renderPromptLists方法，確保一致性
        this._renderPromptLists();
    }

    /**
     * 切換規則啟用狀態
     * @param {string} type 型別
     * @param {string} promptId 規則ID
     */
    _togglePromptActive(type, promptId) {
        // 取得對應的資料陣列
        let dataArray;
        let activeIdProperty;
        let configKey; // 用於儲存到設定中的鍵名

        switch (type) {
            case 'expand':
                dataArray = this.expandPrompts;
                activeIdProperty = 'activeExpandPromptId';
                configKey = 'expand';
                break;
            case 'zhVision':
                dataArray = this.zhVisionPrompts;
                activeIdProperty = 'activeZhVisionPromptId';
                configKey = 'vision_zh';
                break;
            case 'enVision':
                dataArray = this.enVisionPrompts;
                activeIdProperty = 'activeEnVisionPromptId';
                configKey = 'vision_en';
                break;
            case 'video':
                dataArray = this.videoPrompts;
                activeIdProperty = 'activeVideoPromptId';
                configKey = 'video';
                break;
            default:
                return;
        }


        // 找到目標規則
        const targetPrompt = dataArray.find(p => p.id === promptId);
        if (!targetPrompt) return;

        // 記錄之前的啟用狀態
        const oldActiveId = this[activeIdProperty];
        const wasActive = targetPrompt.isActive;

        // 如果目前規則已啟用，則取消啟用
        if (targetPrompt.isActive) {
            targetPrompt.isActive = false;
            this[activeIdProperty] = null;
            logger.debug(`取消啟用規則 | 型別:${type} | ID:${promptId} | 設定鍵:${configKey}`);
        } else {
            // 取消其他規則的啟用狀態
            dataArray.forEach(p => p.isActive = false);
            // 啟用目前規則
            targetPrompt.isActive = true;
            this[activeIdProperty] = promptId;
            logger.debug(`啟用規則 | 型別:${type} | ID:${promptId} | 設定鍵:${configKey} | 舊ID:${oldActiveId}`);
        }

        // 標記為已修改
        this._setDirty();

        // 重新渲染列表
        this._renderPromptLists();

        // 輸出啟用狀態變化
        logger.debug(`啟用狀態變化 | 型別:${type} | 規則:${targetPrompt.name} | ID:${promptId} | 舊狀態:${wasActive} | 新狀態:${targetPrompt.isActive} | 例項屬性:${this[activeIdProperty]}`);

        // 如果系統規則物件存在，直接更新其中的active_prompts
        if (this.systemPrompts && this.systemPrompts.active_prompts) {
            const oldValue = this.systemPrompts.active_prompts[configKey];
            this.systemPrompts.active_prompts[configKey] = targetPrompt.isActive ? promptId : null;
            logger.debug(`更新系統規則物件 | 設定鍵:${configKey} | 舊值:${oldValue} | 新值:${this.systemPrompts.active_prompts[configKey]}`);
        }

        logger.debug(`${type} 規則狀態切換: ${promptId} -> ${targetPrompt.isActive ? '啟用' : '取消啟用'}`);
    }

    /**
     * 刪除規則
     * @param {string} type 型別
     * @param {string} promptId 規則ID
     */
    _deletePrompt(type, promptId) {
        // 取得對應的資料陣列
        let dataArray;
        switch (type) {
            case 'expand':
                dataArray = this.expandPrompts;
                break;
            case 'zhVision':
                dataArray = this.zhVisionPrompts;
                break;
            case 'enVision':
                dataArray = this.enVisionPrompts;
                break;
            case 'video':
                dataArray = this.videoPrompts;
                break;
            default:
                return;
        }

        // 找到要刪除的規則索引
        const index = dataArray.findIndex(p => p.id === promptId);
        if (index === -1) return;

        // 取得規則名稱用於提示
        const promptName = dataArray[index].name;

        // 建立確認對話方塊（使用危險按鈕樣式）
        createSettingsDialog({
            title: `<i class="pi pi-exclamation-triangle" style="margin-right: 8px; color: var(--p-orange-500);"></i>${tUI('確認刪除')}`,
            isConfirmDialog: true,
            dialogClassName: 'confirm-dialog',
            disableBackdropAndCloseOnClickOutside: true,
            saveButtonText: tUI('刪除'),
            saveButtonIcon: 'pi-trash',
            isDangerButton: true,
            cancelButtonText: tUI('取消'),
            renderContent: (content) => {
                content.style.textAlign = 'center';
                content.style.padding = '1rem';

                const confirmMessage = document.createElement('p');
                confirmMessage.textContent = `${tUI('確定要刪除規則')} "${promptName}" ${tUI('嗎？')}`;
                confirmMessage.style.margin = '0';
                confirmMessage.style.fontSize = '1rem';

                content.appendChild(confirmMessage);
            },
            onSave: () => {
                // 從陣列中刪除規則
                dataArray.splice(index, 1);

                // 標記為已修改
                this._setDirty();

                // 重新渲染列表
                this._renderPromptLists();

                return true;
            }
        });
    }


    /**
     * 將目前設定儲存到伺服器
     * @returns {Promise} 儲存操作的Promise
     */
    async _saveConfigToServer() {
        try {
            // 取得原始版本號（從載入時儲存的 systemPrompts 取得）
            const configVersion = this.systemPrompts?.__config_version || '2.0';

            // 構建系統規則設定（保留版本號）
            const systemPrompts = {
                __config_version: configVersion,
                expand_prompts: {},
                translate_prompts: {},
                vision_prompts: {},
                video_prompts: {},
                active_prompts: {
                    expand: null,
                    vision_zh: null,
                    vision_en: null,
                    video: null
                }
            };

            // 新增翻譯規則（從 this.translatePrompts 動態構建）
            (this.translatePrompts || []).forEach(prompt => {
                systemPrompts.translate_prompts[prompt.id] = {
                    role: prompt.role || 'system',
                    content: prompt.content
                };
            });


            // 建立一個有序的規則列表
            const orderedExpandPrompts = [...this.expandPrompts].sort((a, b) => a.order - b.order);

            // 新增擴寫規則，並記錄啟用的規則ID
            orderedExpandPrompts.forEach(prompt => {
                systemPrompts.expand_prompts[prompt.id] = {
                    name: prompt.name,
                    tags: prompt.tags || [],
                    category: prompt.category || '',
                    showIn: prompt.showIn || ['frontend', 'node'],
                    role: "system",
                    content: prompt.content
                };

                // 記錄啟用的規則ID
                if (prompt.isActive) {
                    systemPrompts.active_prompts.expand = prompt.id;
                    logger.debug(`儲存啟用的提示詞優化規則ID: ${prompt.id}`);
                }
            });

            // 如果沒有找到啟用的擴寫規則，使用例項屬性中儲存的ID
            if (!systemPrompts.active_prompts.expand && this.activeExpandPromptId) {
                systemPrompts.active_prompts.expand = this.activeExpandPromptId;
                logger.debug(`使用例項屬性中的提示詞優化規則ID: ${this.activeExpandPromptId}`);
            }

            // 建立有序的中文和英文反推規則列表
            const orderedZhVisionPrompts = [...this.zhVisionPrompts].sort((a, b) => a.order - b.order);
            const orderedEnVisionPrompts = [...this.enVisionPrompts].sort((a, b) => a.order - b.order);

            // 新增中文反推規則
            orderedZhVisionPrompts.forEach(prompt => {
                systemPrompts.vision_prompts[prompt.id] = {
                    name: prompt.name,
                    tags: prompt.tags || [],
                    category: prompt.category || '',
                    showIn: prompt.showIn || ['frontend', 'node'],
                    role: "system",
                    content: prompt.content
                };

                // 記錄啟用的規則ID
                if (prompt.isActive) {
                    systemPrompts.active_prompts.vision_zh = prompt.id;
                    logger.debug(`儲存啟用的中文反推規則ID: ${prompt.id}`);
                }
            });

            // 如果沒有找到啟用的中文反推規則，使用例項屬性中儲存的ID
            if (!systemPrompts.active_prompts.vision_zh && this.activeZhVisionPromptId) {
                systemPrompts.active_prompts.vision_zh = this.activeZhVisionPromptId;
                logger.debug(`使用例項屬性中的中文反推規則ID: ${this.activeZhVisionPromptId}`);
            }

            // 新增英文反推規則
            orderedEnVisionPrompts.forEach(prompt => {
                systemPrompts.vision_prompts[prompt.id] = {
                    name: prompt.name,
                    tags: prompt.tags || [],
                    category: prompt.category || '',
                    showIn: prompt.showIn || ['frontend', 'node'],
                    role: "system",
                    content: prompt.content
                };

                // 記錄啟用的規則ID
                if (prompt.isActive) {
                    systemPrompts.active_prompts.vision_en = prompt.id;
                    logger.debug(`儲存啟用的英文反推規則ID: ${prompt.id}`);
                }
            });

            // 如果沒有找到啟用的英文反推規則，使用例項屬性中儲存的ID
            if (!systemPrompts.active_prompts.vision_en && this.activeEnVisionPromptId) {
                systemPrompts.active_prompts.vision_en = this.activeEnVisionPromptId;
                logger.debug(`使用例項屬性中的英文反推規則ID: ${this.activeEnVisionPromptId}`);
            }

            // 新增影片反推規則
            const orderedVideoPrompts = [...(this.videoPrompts || [])].sort((a, b) => a.order - b.order);
            orderedVideoPrompts.forEach(prompt => {
                systemPrompts.video_prompts[prompt.id] = {
                    name: prompt.name,
                    tags: prompt.tags || [],
                    category: prompt.category || '',
                    showIn: prompt.showIn || ['frontend', 'node'],
                    role: "system",
                    content: prompt.content
                };

                // 記錄啟用的規則ID
                if (prompt.isActive) {
                    systemPrompts.active_prompts.video = prompt.id;
                    logger.debug(`儲存啟用的影片反推規則ID: ${prompt.id}`);
                }
            });

            // 如果沒有找到啟用的影片反推規則，使用例項屬性中儲存的ID
            if (!systemPrompts.active_prompts.video && this.activeVideoPromptId) {
                systemPrompts.active_prompts.video = this.activeVideoPromptId;
                logger.debug(`使用例項屬性中的影片反推規則ID: ${this.activeVideoPromptId}`);
            }

            // 輸出最終的啟用狀態
            logger.debug(`最終啟用的規則ID: expand=${systemPrompts.active_prompts.expand}, vision_zh=${systemPrompts.active_prompts.vision_zh}, vision_en=${systemPrompts.active_prompts.vision_en}, video=${systemPrompts.active_prompts.video}`);


            const response = await fetch(APIService.getApiUrl('/config/system_prompts'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(systemPrompts)
            });

            if (!response.ok) {
                throw new Error(`儲存失敗: ${response.status} ${response.statusText}`);
            }

            logger.debug('設定已成功儲存到伺服器');
            return true;
        } catch (error) {
            logger.error(`儲存系統規則設定失敗: ${error.message}`);
            throw error;
        }
    }

    /**
     * 為頭部單元格新增列寬調整手柄
     * @param {HTMLElement} headerRow 頭部行元素
     */
    _addHeaderResizers(headerRow) {
        const cells = headerRow.querySelectorAll('.prompt-list-cell');
        // 為前三列新增調整手柄（最後一列操作列不需要）
        for (let i = 0; i < cells.length - 1; i++) {
            const cell = cells[i];
            const resizer = document.createElement('div');
            resizer.className = 'column-resizer';
            cell.appendChild(resizer);
            this._addColumnResizer(resizer, cell);
        }
    }

    /**
     * 新增列寬調整功能
     * @param {HTMLElement} resizer 調整手柄元素
     * @param {HTMLElement} column 列元素
     */
    _addColumnResizer(resizer, column) {
        let isResizing = false;
        let startX = 0;
        let startWidth = 0;

        resizer.addEventListener('mousedown', (e) => {
            isResizing = true;
            startX = e.clientX;
            startWidth = parseInt(document.defaultView.getComputedStyle(column).width, 10);

            // 新增拖拽狀態樣式
            resizer.classList.add('resizing');
            document.body.classList.add('column-resizing');

            // 新增事件監聽器
            document.addEventListener('mousemove', handleMouseMove, { capture: true });
            document.addEventListener('mouseup', handleMouseUp, { capture: true });

            e.preventDefault();
            e.stopPropagation();
        });

        const handleMouseMove = (e) => {
            if (!isResizing) return;

            e.preventDefault();
            e.stopPropagation();

            const deltaX = e.clientX - startX;
            const newWidth = startWidth + deltaX;

            // 設定最小和最大寬度限制
            const minWidth = 80;
            const maxWidth = 500;

            if (newWidth >= minWidth && newWidth <= maxWidth) {
                // 取得列的類名以確定是哪一列
                const columnClass = Array.from(column.classList).find(cls =>
                    cls.includes('-cell') && cls !== 'prompt-list-cell'
                );

                if (columnClass) {
                    // 同時調整所有相同型別的列
                    const allColumns = document.querySelectorAll(`.${columnClass}`);
                    allColumns.forEach(col => {
                        col.style.width = newWidth + 'px';
                        col.style.flexShrink = '0';
                        col.style.flexGrow = '0';
                        col.style.flexBasis = newWidth + 'px';
                    });
                } else {
                    // 如果沒有找到特定類名，只調整目前列
                    column.style.width = newWidth + 'px';
                    column.style.flexShrink = '0';
                    column.style.flexGrow = '0';
                    column.style.flexBasis = newWidth + 'px';
                }
            }
        };

        const handleMouseUp = (e) => {
            if (!isResizing) return;

            isResizing = false;

            // 取得列的類名以確定是哪一列
            const columnClass = Array.from(column.classList).find(cls =>
                cls.includes('-cell') && cls !== 'prompt-list-cell'
            );

            // 重置 flex 屬性，允許下次調整
            if (columnClass) {
                const allColumns = document.querySelectorAll(`.${columnClass}`);
                allColumns.forEach(col => {
                    col.style.flexShrink = '';
                    col.style.flexGrow = '';
                    col.style.flexBasis = '';
                });
            } else {
                column.style.flexShrink = '';
                column.style.flexGrow = '';
                column.style.flexBasis = '';
            }

            // 移除拖拽狀態樣式
            resizer.classList.remove('resizing');
            document.body.classList.remove('column-resizing');

            // 移除事件監聽器
            document.removeEventListener('mousemove', handleMouseMove, { capture: true });
            document.removeEventListener('mouseup', handleMouseUp, { capture: true });

            e.preventDefault();
            e.stopPropagation();
        };

        // 新增滑鼠進入和離開事件以增強視覺反饋
        resizer.addEventListener('mouseenter', () => {
            if (!isResizing) {
                resizer.style.opacity = '0.6';
            }
        });

        resizer.addEventListener('mouseleave', () => {
            if (!isResizing) {
                resizer.style.opacity = '';
            }
        });
    }

    /**
     * 初始化拖拽排序功能
     * @param {HTMLElement} container 列表容器
     * @param {string} type 型別
     */
    _initSortable(container, type) {
        // 檢查是否已載入Sortable庫
        if (typeof Sortable === 'undefined') {
            this._loadSortableLibrary().then(() => {
                this._createSortableInstance(container, type);
            }).catch(error => {
                logger.error('載入Sortable庫失敗:', error);
            });
        } else {
            this._createSortableInstance(container, type);
        }
    }

    /**
     * 載入Sortable庫
     * @returns {Promise}
     */
    _loadSortableLibrary() {
        return new Promise((resolve, reject) => {
            if (typeof Sortable !== 'undefined') {
                resolve();
                return;
            }

            const script = document.createElement('script');
            script.src = '/custom_nodes/comfyui_prompt_assistant/js/lib/Sortable.min.js';
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('Failed to load Sortable library'));
            document.head.appendChild(script);
        });
    }

    /**
     * 建立Sortable例項
     * @param {HTMLElement} container 列表容器
     * @param {string} type 型別
     */
    _createSortableInstance(container, type) {
        new Sortable(container, {
            animation: 150,
            ghostClass: 'sortable-ghost',
            chosenClass: 'sortable-chosen',
            dragClass: 'sortable-drag',
            handle: '.prompt-list-row',
            // 排除狀態列和操作列，只允許從名稱和內容列拖拽
            filter: '.status-cell, .action-cell',
            preventOnFilter: true,
            onStart: (evt) => {
                logger.debug(`開始拖拽: 型別=${type}, 索引=${evt.oldIndex}`);
            },
            onEnd: (evt) => {
                logger.debug(`結束拖拽: 型別=${type}, 舊索引=${evt.oldIndex}, 新索引=${evt.newIndex}`);
                this._handleSortEnd(evt, type);
            }
        });
    }

    /**
     * 處理拖拽排序結束事件
     * @param {Event} evt 排序事件
     * @param {string} type 型別
     */
    _handleSortEnd(evt, type) {
        const { oldIndex, newIndex } = evt;
        if (oldIndex === newIndex) return;

        // 取得對應的資料陣列
        let dataArray;
        switch (type) {
            case 'expand':
                dataArray = this.expandPrompts;
                break;
            case 'zhVision':
                dataArray = this.zhVisionPrompts;
                break;
            case 'enVision':
                dataArray = this.enVisionPrompts;
                break;
            case 'video':
                dataArray = this.videoPrompts;
                break;
            default:
                return;
        }

        // 輸出排序前的順序資訊
        logger.debug(`排序前資料: ${JSON.stringify(dataArray.map(item => ({ id: item.id, order: item.order })))}`);

        // 重新排序資料
        const movedItem = dataArray.splice(oldIndex, 1)[0];
        dataArray.splice(newIndex, 0, movedItem);

        // 更新所有專案的順序屬性
        dataArray.forEach((item, index) => {
            item.order = index;
        });

        // 輸出排序後的順序資訊
        logger.debug(`排序後資料: ${JSON.stringify(dataArray.map(item => ({ id: item.id, order: item.order })))}`);
        logger.debug(`${type} 列表排序已更新: ${oldIndex} -> ${newIndex} | 移動項ID: ${movedItem.id}`);

        // 標記為已修改
        this._setDirty();
    }
}

// 匯出規則設定管理器例項
export const rulesConfigManager = new RulesConfigManager();
