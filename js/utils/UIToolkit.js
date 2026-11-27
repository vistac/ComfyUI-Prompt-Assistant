/**
 * UI工具包
 * 提供通用的UI操作工具函式，供各模組共用
 */

import { logger } from './logger.js';
import { ResourceManager } from "./resourceManager.js";
import { APIService } from "../services/api.js";

class UIToolkit {
    // 中央按鈕狀態管理器 - 記錄啟用狀態的按鈕
    static #activeButtonInfo = null; // {widget, buttonId, popupInstance}

    // 狀態提示管理器 - 記錄每個按鈕的狀態提示元素
    static #statusTips = new Map(); // Map<buttonElement, tipElement>

    // 支援的輸入欄位ID
    static VALID_INPUT_IDS = ["text", "text_positive", "text_negative", "text_g", "text_l", "prompt", "string"];

    // 狀態文字管理
    static STATUS_TEXTS = {
        translate: {
            loading: '翻譯中',
            // success: (from, to) => `翻譯完成 (${from} → ${to})`,
            success: (from, to) => '翻譯完成',
            error: (msg) => msg || '翻譯失敗'
        },
        expand: {
            loading: '提示詞優化中',
            success: '提示詞優化完成',
            error: (msg) => msg || '提示詞優化失敗'
        }
    };

    /**
     * 檢查輸入控制元件是否為有效的文字輸入
     * 支援傳統litegraph模式和Vue node2.0模式
     */
    static isValidInput(widget, options = {}) {
        const { debug = false, node = null } = options;
        let isValid = false;
        let reason = '';

        const widgetName = (widget.name || widget.id || '').toLowerCase();

        // 方法1: 標準文字輸入控制元件（傳統litegraph模式）
        if (widget.inputEl && widget.inputEl.tagName === "TEXTAREA" &&
            (this.VALID_INPUT_IDS.includes(widget.name) || widgetName.includes('prompt'))) {
            isValid = true;
            reason = 'litegraph textarea matched';
        }
        // 方法2: Note節點或帶文字框的特殊輸入
        else if (widget.element && widget.element.tagName === "TEXTAREA") {
            isValid = true;
            reason = 'Note/Element textarea matched';
        }
        // 方法3: Markdown Note節點特殊輸入（Tiptap編輯器）
        else if (this.isMarkdownNoteInput(widget)) {
            isValid = true;
            reason = 'Markdown Note matched';
        }
        // 方法4: Vue node2.0 模式檢測 - 透過節點型別判斷
        else if (this._isVueNodesModeWidget(widget, node)) {
            isValid = true;
            reason = 'Vue node2.0 mode widget';
        }
        // 方法5: 代理 Widget 解包 (例如子圖上的 PromotedWidgetView)
        else if (typeof widget.resolveDeepest === 'function') {
            try {
                const deepest = widget.resolveDeepest();
                if (deepest && deepest.widget) {
                    const realWidget = deepest.widget;
                    const realWidgetName = (realWidget.name || '').toLowerCase();
                    const typeLower = (realWidget.type || '').toLowerCase();
                    if (typeLower === "customtext" || 
                        (typeLower === "string" && realWidget.options?.multiline) || 
                        this.VALID_INPUT_IDS.includes(realWidget.name) || realWidgetName.includes('prompt')) {
                        isValid = true;
                        reason = 'Unwrapped PromotedWidgetView matched';
                    }
                }
            } catch (e) {
                const name = (widget.name || widget.sourceWidgetName || '').toLowerCase();
                if (this.VALID_INPUT_IDS.includes(widget.name) || name.includes('prompt')) {
                    isValid = true;
                    reason = 'PromotedWidgetView name matched fallback';
                }
            }
        }

        // ---可見性檢測補救---
        // 如果基本檢測透過，但元素本身是隱藏的，則視為無效
        // 注意：有些節點的 textarea 可能在初始化時 display:none，隨後被 ComfyUI 指令碼顯示
        if (isValid) {
            const element = widget.inputEl || widget.element;
            if (element && !this.isElementVisible(element)) {
                // 如果是標準 textarea，嘗試檢查父級可見性，或者放寬判斷（有些節點在後台渲染）
                const isMarkdown = this.isMarkdownNoteInput(widget);
                if (!isMarkdown) {
                    isValid = false;
                    reason += ' (but element is hidden)';
                }
            }
        }

        if (debug || (node && node.id === 74)) {
            const nodeType = node?.type || widget.node?.type || 'unknown';
            logger.debug(`[isValidInput] 節點[${node?.id || '?'}] | 控制元件: ${widget.name || '?'}| 型別: ${nodeType} | 有效: ${isValid} | 原因: ${reason}`);
        }

        return isValid;
    }

    /**
     * 檢查是否為 Vue node2.0 模式下的有效文字控制元件
     * 在Vue模式下，widget物件可能沒有inputEl/element，但節點型別可以判斷
     */
    static _isVueNodesModeWidget(widget, node = null) {
        // 取得節點引用
        const nodeRef = node || widget.node;
        if (!nodeRef) return false;

        // 檢查是否為Vue節點模式
        if (typeof LiteGraph !== 'undefined' && LiteGraph.vueNodesMode !== true) {
            return false;
        }

        // 已知支援的節點型別
        const supportedNodeTypes = [
            'Note',
            'MarkdownNote',
            'PreviewAny',       // Preview as Text節點（實際型別）
            'PreviewTextNode',  // Preview節點可能的其他名稱
            'Show any [Crystools]',
            'CLIPTextEncode',   // 顯式包含 CLIP 相關
            'CLIPTextEncodeSDXL',
            // 新增其他支援的節點型別
        ];

        // 檢查節點型別
        if (supportedNodeTypes.includes(nodeRef.type) || nodeRef.type?.includes('CLIP')) {
            return true;
        }

        // 檢查控制元件名稱是否為有效輸入
        const widgetName = (widget.name || widget.id || '').toLowerCase();
        if (this.VALID_INPUT_IDS.includes(widget.name) || widgetName.includes('prompt')) {
            return true;
        }

        // Markdown型別節點檢測（包括Preview as Text等使用comfy-markdown的節點）
        const typeLower = nodeRef.type?.toLowerCase() || '';
        if (typeLower.includes('markdown') ||
            (typeLower.includes('preview') && typeLower.includes('text'))) {
            return true;
        }

        return false;
    }

    /**
     * 檢查是否為使用comfy-markdown的節點輸入框
     * 包括 MarkdownNote、Preview as Text 等使用 Tiptap/ProseMirror 編輯器的節點
     */
    static isMarkdownNoteInput(widget) {
        // 方法1: 檢查節點型別
        const nodeRef = widget.node;
        if (nodeRef) {
            // 支援的使用comfy-markdown的節點型別
            const markdownNodeTypes = ['MarkdownNote', 'PreviewAny', 'PreviewTextNode'];
            if (markdownNodeTypes.includes(nodeRef.type)) {
                return true;
            }

            // 檢查節點型別名稱是否包含相關關鍵詞
            const typeLower = nodeRef.type?.toLowerCase() || '';
            if (typeLower.includes('markdown') ||
                (typeLower.includes('preview') && typeLower.includes('text'))) {
                return true;
            }
        }

        // 方法2: 檢查widget名稱（Vue模式下可能只有名稱）
        if (widget.name === 'text' && nodeRef && nodeRef.type?.toLowerCase().includes('markdown')) {
            return true;
        }

        // 方法3: 透過 DOM 結構檢測
        let element = widget.element || widget.inputEl;
        if (!element) return false;

        // 向上查詢 .comfy-markdown 容器
        let parent = element.parentElement;
        while (parent) {
            if (parent.classList && parent.classList.contains('comfy-markdown')) {
                return true;
            }
            // Vue模式下檢測 widget-markdown 類
            if (parent.classList && parent.classList.contains('widget-markdown')) {
                return true;
            }
            parent = parent.parentElement;
        }

        // 檢查元素本身是否是 Tiptap 編輯器
        if (element.classList &&
            (element.classList.contains('tiptap') || element.classList.contains('ProseMirror'))) {
            return true;
        }

        return false;
    }

    /**
     * 取得 Markdown Note 的 Tiptap 編輯器例項
     * @param {HTMLElement} element - 輸入框元素或相關元素
     * @returns {Object|null} Tiptap 編輯器例項，如果找不到則返回 null
     */
    static getMarkdownNoteEditor(element) {
        if (!element) return null;

        // 查詢 .comfy-markdown 容器
        let container = element;
        if (!container.classList || !container.classList.contains('comfy-markdown')) {
            container = element.closest('.comfy-markdown');
        }

        if (!container) return null;

        // 查詢 Tiptap 編輯器元素
        const editorElement = container.querySelector('.tiptap.ProseMirror, .ProseMirror.tiptap');
        if (!editorElement) return null;

        // 嘗試從元素取得 Tiptap 編輯器例項
        // Tiptap 通常會將編輯器例項儲存在元素的某個屬性中
        if (editorElement.__tiptap_editor) {
            return editorElement.__tiptap_editor;
        }

        // 嘗試從全域性或父元素查詢
        if (container.__tiptap_editor) {
            return container.__tiptap_editor;
        }

        // 如果找不到例項，返回編輯器元素本身，後續可以透過 DOM 操作
        return {
            element: editorElement,
            getHTML: () => editorElement.innerHTML,
            getText: () => editorElement.textContent || editorElement.innerText,
            setContent: (content) => {
                if (editorElement.__tiptap_editor) {
                    editorElement.__tiptap_editor.commands.setContent(content);
                } else {
                    // 降級方案：直接操作 DOM
                    editorElement.innerHTML = content;
                    // 觸發更新事件
                    editorElement.dispatchEvent(new Event('input', { bubbles: true }));
                    editorElement.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }
        };
    }

    /**
     * 顯示狀態提示
     */
    static showStatusTip(anchorElement, type, message, position = null) {
        // 移除同一按鈕上的舊提示
        this.removeStatusTip(anchorElement);

        // 建立提示元素
        const tipElement = document.createElement('div');
        tipElement.className = `statustip ${type}`;
        tipElement.textContent = message;
        document.body.appendChild(tipElement);

        // 設定位置和樣式
        const { posX, posY } = this._calculateTipPosition(anchorElement, position);
        tipElement.style.left = `${posX}px`;
        tipElement.style.top = `${posY}px`;

        // 根據position型別調整transform
        if (position === 'top') {
            tipElement.style.transform = 'translate(-50%, -100%) translateY(-12px)';
        } else {
            tipElement.style.transform = 'translate(-50%, -100%) translateY(-8px)';
        }

        tipElement.classList.add('statustip-show');

        // 記錄提示元素
        this.#statusTips.set(anchorElement, tipElement);

        // 設定自動消失
        this._setupTipAutoHide(tipElement, anchorElement);

        return tipElement;
    }

    /**
     * 移除指定按鈕的狀態提示
     */
    static removeStatusTip(anchorElement) {
        const existingTip = this.#statusTips.get(anchorElement);
        if (existingTip) {
            // 移除動畫類
            existingTip.classList.remove('statustip-show');
            // 立即移除元素
            existingTip.parentNode?.removeChild(existingTip);
            // 從管理器中移除記錄
            this.#statusTips.delete(anchorElement);
        }
    }

    /**
     * 計算提示氣泡位置
     */
    static _calculateTipPosition(anchorElement, position) {
        let posX, posY;

        if (typeof position === 'object' && position !== null) {
            // 如果position是物件，直接使用其x,y值
            posX = position.x;
            posY = position.y;
        } else if (position === 'top') {
            // 如果position是'top'，將提示放在元素上方中央
            const rect = anchorElement.getBoundingClientRect();
            posX = rect.left + rect.width / 2;
            posY = rect.top;
        } else {
            // 預設情況，使用元素的位置
            const rect = anchorElement.getBoundingClientRect();
            posX = rect.left + rect.width / 2;
            posY = rect.top;
        }

        return { posX, posY };
    }

    /**
     * 設定提示自動隱藏
     */
    static _setupTipAutoHide(tipElement, anchorElement) {
        // 增加顯示時間到2秒
        setTimeout(() => {
            // 檢查提示是否仍然存在
            if (this.#statusTips.get(anchorElement) === tipElement) {
                tipElement.classList.remove('statustip-show');
                tipElement.classList.add('statustip-hide');

                setTimeout(() => {
                    // 再次檢查提示是否仍然存在
                    if (this.#statusTips.get(anchorElement) === tipElement) {
                        tipElement.parentNode?.removeChild(tipElement);
                        this.#statusTips.delete(anchorElement);
                    }
                }, 400); // 這是提示框淡出動畫的時長
            }
        }, 1000); // 顯示1秒
    }

    /**
     * 為按鈕新增圖示
     * @param {HTMLElement} button 按鈕元素
     * @param {string} icon 圖示名稱，支援SVG或PrimeIcons，例如'icon-history.svg'或'pi-times'
     * @param {string} alt 替代文字
     */
    static addIconToButton(button, icon, alt) {
        if (!icon) return;

        try {
            button.innerHTML = '';

            // 判斷是否是PrimeIcon
            if (icon.startsWith('pi-')) {
                const iconSpan = document.createElement('span');
                iconSpan.className = `pi ${icon}`;
                iconSpan.title = alt || '';
                button.appendChild(iconSpan);
                return;
            }

            // 取得圖示名稱（確保帶有.svg字尾）
            const iconName = icon.endsWith('.svg') ? icon : `${icon}.svg`;

            // 從ResourceManager取得圖示
            const cachedImg = ResourceManager.getIcon(iconName);
            if (cachedImg) {
                button.appendChild(cachedImg);
                cachedImg.alt = alt || '';
                cachedImg.draggable = false;
            } else {
                logger.warn(`圖示載入 | 結果:失敗 | 圖示: ${icon}, 原因: 未找到快取`);
            }
        } catch (error) {
            logger.warn(`圖示載入 | 結果:失敗 | 圖示: ${icon}, 錯誤: ${error.message}`);
        }
    }

    /**
     * 判斷元素是否可見
     */
    static isElementVisible(element) {
        return element &&
            element.style.display !== 'none' &&
            element.style.visibility !== 'hidden';
    }

    /**
     * 建立並新增DOM元素
     */
    static createElement(tagName, props = {}, parent = null) {
        const element = document.createElement(tagName);

        // 設定屬性
        Object.entries(props).forEach(([key, value]) => {
            if (key === 'className') {
                element.className = value;
            } else if (key === 'style') {
                Object.assign(element.style, value);
            } else if (key === 'content') {
                element.textContent = value;
            } else {
                element[key] = value;
            }
        });

        // 新增到父元素
        if (parent) {
            parent.appendChild(element);
        }

        return element;
    }

    // ====================== 按鈕狀態管理 ======================

    /**
     * 取得目前啟用的按鈕資訊
     */
    static getActiveButtonInfo() {
        return this.#activeButtonInfo;
    }

    /**
     * 設定目前啟用的按鈕資訊
     */
    static setActiveButton(buttonInfo) {
        // 如果新舊按鈕資訊相同，不做任何處理
        if (this.#activeButtonInfo && buttonInfo &&
            this.#activeButtonInfo.widget === buttonInfo.widget &&
            this.#activeButtonInfo.buttonId === buttonInfo.buttonId) {
            return;
        }

        // 清理舊的啟用按鈕狀態
        if (this.#activeButtonInfo) {
            const oldInfo = this.#activeButtonInfo;
            // 重置舊按鈕狀態
            this.setButtonState(oldInfo.widget, oldInfo.buttonId, 'active', false);
            // logger.debug(`按鈕狀態重置 | 按鈕:${oldInfo.buttonId} | 節點:${oldInfo.widget.nodeId}`);
        }

        // 設定新的啟用按鈕
        this.#activeButtonInfo = buttonInfo;

        // 如果有新的按鈕資訊，設定其狀態為啟用
        if (buttonInfo) {
            this.setButtonState(buttonInfo.widget, buttonInfo.buttonId, 'active', true);
            // logger.debug(`按鈕啟用 | 按鈕:${buttonInfo.buttonId} | 節點:${buttonInfo.widget.nodeId}`);
        }
    }

    /**
     * 檢查按鈕是否為目前啟用按鈕
     */
    static isActiveButton(widget, buttonId) {
        return this.#activeButtonInfo &&
            this.#activeButtonInfo.widget === widget &&
            this.#activeButtonInfo.buttonId === buttonId;
    }

    /**
     * 處理彈窗相關按鈕點選
     */
    static handlePopupButtonClick(e, widget, buttonId, showPopupFn, hidePopupFn) {
        e.preventDefault();
        e.stopPropagation();

        // logger.debug(`彈窗按鈕點選 | 按鈕: ${buttonId} | 節點: ${widget.nodeId}`);

        // 檢查目前按鈕狀態
        const isCurrentActive = this.isActiveButton(widget, buttonId);

        // 如果目前按鈕已啟用，則關閉彈窗
        if (isCurrentActive) {
            // 重置按鈕狀態並隱藏彈窗
            this.setActiveButton(null);
            hidePopupFn();
            return;
        }

        // 設定新的啟用按鈕狀態
        const buttonInfo = {
            widget,
            buttonId,
            timestamp: Date.now()
        };

        // **不要**在這裡設定啟用按鈕，讓彈窗管理器在清理完其他視窗後設定
        // this.setActiveButton(buttonInfo);

        // 顯示彈窗
        showPopupFn({
            anchorButton: e.currentTarget,
            nodeId: widget.nodeId,
            inputId: widget.inputId,
            widgetKey: widget.widgetKey,
            buttonInfo: buttonInfo,
            onClose: () => {
                // 彈窗關閉時，如果目前按鈕仍為啟用狀態，則重置
                if (this.isActiveButton(widget, buttonId)) {
                    this.setActiveButton(null);
                }

                // 確保按鈕狀態恢復預設
                this.setButtonState(widget, buttonId, 'active', false);

                // 觸發額外的回撥
                if (typeof widget.onPopupClosed === 'function') {
                    widget.onPopupClosed(buttonId);
                }
            }
        });
    }

    /**
     * 取得按鈕目前狀態
     */
    static getButtonState(widget, buttonId) {
        if (!widget || !widget.buttons || !widget.buttons[buttonId]) {
            logger.error(`按鈕狀態取得 | 結果:失敗 | 原因:按鈕未找到 | 按鈕ID:${buttonId}`);
            return null;
        }

        const button = widget.buttons[buttonId];

        return {
            active: button.classList.contains('button-active'),
            processing: button.classList.contains('button-processing'),
            disabled: button.classList.contains('button-disabled')
        };
    }

    /**
     * 設定按鈕狀態
     */
    static setButtonState(widget, buttonId, stateType, value = true) {
        try {
            const button = widget.buttons[buttonId];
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
            this._updateButtonClickability(button);

        } catch (error) {
            logger.error(`按鈕狀態 | 設定失敗 | 按鈕:${buttonId} | 狀態:${stateType} | 錯誤:${error.message}`);
        }
    }

    /**
     * 更新按鈕可點選狀態
     */
    static _updateButtonClickability(button) {
        // 檢查按鈕是否處於停用狀態
        const isDisabled = button.classList.contains('button-disabled');

        if (isDisabled) {
            // 如果按鈕被停用，阻止點選事件
            button.style.pointerEvents = 'none';
        } else {
            // 其他所有情況（包括processing）都允許點選，
            // 具體操作由事件監聽器內部邏輯決定
            button.style.pointerEvents = 'auto';
        }
    }

    /**
     * 重置按鈕狀態
     */
    static resetButtonState(widget, buttonId = null) {
        try {
            const resetButton = (button, id) => {
                if (button) {
                    // 移除所有狀態類
                    button.classList.remove('button-active', 'button-processing', 'button-disabled');
                    // 移除disabled屬性
                    button.removeAttribute('disabled');
                    // 恢復點選事件
                    button.style.pointerEvents = 'auto';
                }
            };

            if (buttonId) {
                // 重置指定按鈕
                const button = widget.buttons[buttonId];
                resetButton(button, buttonId);
            } else {
                // 重置所有按鈕
                Object.entries(widget.buttons).forEach(([id, button]) => {
                    resetButton(button, id);
                });
            }
        } catch (error) {
            logger.error(`按鈕狀態 | 重置失敗 | 按鈕:${buttonId || 'all'} | 錯誤:${error.message}`);
        }
    }

    /**
     * 更新撤銷/重做按鈕狀態
     */
    static updateUndoRedoButtonState(widget, LocalHistoryService) {
        // 更新撤銷按鈕狀態
        const undoButton = widget.buttons['undo'];
        if (undoButton) {
            const canUndo = LocalHistoryService.canUndo(widget.nodeId, widget.inputId);
            this.setButtonState(widget, 'undo', 'disabled', !canUndo);
        }

        // 更新重做按鈕狀態
        const redoButton = widget.buttons['redo'];
        if (redoButton) {
            const canRedo = LocalHistoryService.canRedo(widget.nodeId, widget.inputId);
            this.setButtonState(widget, 'redo', 'disabled', !canRedo);
        }
    }

    /**
     * 處理按鈕點選操作
     */
    static handleButtonOperation(e, widget, buttonId, operation, LocalHistoryService) {
        e.preventDefault();
        e.stopPropagation();

        // 取得按鈕狀態
        const state = this.getButtonState(widget, buttonId);

        // 如果按鈕已停用或正在處理中，不執行操作
        if (!state || state.disabled || state.processing) {
            logger.debug(`按鈕操作 | 結果:跳過 | 按鈕:${buttonId} | 原因:${state.disabled ? '已停用' : '處理中'}`);
            return;
        }

        // 設定按鈕為處理中狀態
        this.setButtonState(widget, buttonId, 'processing', true);
        // logger.debug(`按鈕操作 | 動作:開始 | 按鈕:${buttonId}`);

        // 執行操作（接收一個回撥函式用於處理操作完成後的邏輯）
        try {
            const callback = (success = true, error = null) => {
                // 重置按鈕狀態
                this.setButtonState(widget, buttonId, 'processing', false);

                // 如果操作成功且有結果，將結果寫入歷史記錄
                if (success && widget.inputEl && widget.inputEl.value) {
                    // 新增到歷史
                    // logger.debug(`準備寫入歷史｜ ${buttonId}操作完成｜ node_id=${widget.nodeId}`);
                    LocalHistoryService.addHistory({
                        workflow_id: '',
                        node_id: widget.nodeId,
                        input_id: widget.inputId,
                        content: widget.inputEl.value,
                        operation_type: buttonId, // 使用按鈕ID作為操作型別
                    });
                }

                if (error) {
                    logger.error(`按鈕操作完成 | 結果:失敗 | 按鈕:${buttonId} | 錯誤:${error}`);
                    this.showStatusTip(
                        e.currentTarget,
                        'error',
                        `操作失敗: ${error?.message || '未知錯誤'}`,
                        null
                    );
                } else {
                    // logger.debug(`按鈕操作完成 | 結果:${success ? '成功' : '失敗'} | 按鈕:${buttonId}`);
                    this.showStatusTip(
                        e.currentTarget,
                        'success',
                        `${e.currentTarget.title || buttonId} 操作完成`,
                        null
                    );
                }
            };

            // 執行操作並傳入回撥
            // logger.debug(`歷史快取 ｜ 按鈕操作準備執行 node_id=${widget.nodeId} input_id=${widget.inputId} type=${buttonId}`);
            operation(callback);
        } catch (error) {
            // 出現異常時重置按鈕狀態
            this.setButtonState(widget, buttonId, 'processing', false);
            logger.error(`按鈕操作 | 結果:異常 | 按鈕:${buttonId} | 錯誤:${error.message}`);
            this.showStatusTip(
                e.currentTarget,
                'error',
                `操作異常: ${error.message}`,
                null
            );
        }
    }

    /**
     * 處理按鈕點選
     * 顯示狀態提示資訊
     */
    static handleButtonClick(e, widget, message, type) {
        const btnRect = e.target.getBoundingClientRect();
        this.showStatusTip(
            e.target,
            type,
            message,
            { x: btnRect.left + btnRect.width / 2, y: btnRect.top }
        );
    }

    /**
     * 寫入內容到輸入框
     */
    static writeToInput(content, nodeId, inputId, options = { highlight: true, focus: false, widgetKey: null }) {
        const mapping = this._findMapping(nodeId, inputId, options.widgetKey);

        if (mapping && mapping.inputEl) {
            const inputEl = mapping.inputEl;

            // 檢查是否為 Markdown Note
            const editor = this.getMarkdownNoteEditor(inputEl);
            if (editor) {
                // 使用 Tiptap 編輯器寫入內容
                editor.setContent(content);

                // 新增高亮效果（對編輯器元素）
                if (options.highlight && editor.element) {
                    this._highlightInput(editor.element);
                }

                // 聚焦編輯器
                if (options.focus && editor.element) {
                    editor.element.focus();
                }

                logger.debug(`內容寫入 | 結果:成功 | 節點:${nodeId} | 輸入框:${inputId} | 型別:Markdown Note`);
                return true;
            }

            // 標準輸入框處理
            // 將內容寫入輸入框
            inputEl.value = content;

            // 觸發input事件，確保UI和資料同步
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.dispatchEvent(new Event('change', { bubbles: true }));

            // 新增高亮效果
            if (options.highlight) {
                this._highlightInput(inputEl);
            }

            // 聚焦輸入框
            if (options.focus) {
                inputEl.focus();
            }

            logger.debug(`內容寫入 | 結果:成功 | 節點:${nodeId} | 輸入框:${inputId}`);
            return true;
        } else {
            logger.error(`內容寫入 | 結果:失敗 | 節點:${nodeId} | 輸入框:${inputId} | 原因:找不到輸入框`);
            return false;
        }
    }

    /**
     * 在游標位置插入內容
     */
    static insertAtCursor(content, nodeId, inputId, options = { highlight: true, keepFocus: true, widgetKey: null }) {
        const mapping = this._findMapping(nodeId, inputId, options.widgetKey);

        if (mapping && mapping.inputEl) {
            const inputEl = mapping.inputEl;

            // 檢查是否為 Markdown Note
            const editor = this.getMarkdownNoteEditor(inputEl);
            if (editor) {
                // 對於 Markdown Note，使用 Tiptap 的插入命令
                if (editor.element && editor.element.__tiptap_editor) {
                    const tiptapEditor = editor.element.__tiptap_editor;
                    // 使用 Tiptap 的 insertContent 命令
                    tiptapEditor.commands.insertContent(content);
                } else {
                    // 降級方案：取得目前文字，插入內容，然後設定回去
                    const currentText = editor.getText();
                    const selection = window.getSelection();
                    let cursorPos = 0;
                    if (selection && selection.rangeCount > 0) {
                        const range = selection.getRangeAt(0);
                        const preCaretRange = range.cloneRange();
                        preCaretRange.selectNodeContents(editor.element);
                        preCaretRange.setEnd(range.endContainer, range.endOffset);
                        cursorPos = preCaretRange.toString().length;
                    }
                    const beforeText = currentText.substring(0, cursorPos);
                    const afterText = currentText.substring(cursorPos);
                    const newContent = beforeText + content + afterText;
                    editor.setContent(newContent);
                }

                // 新增高亮效果
                if (options.highlight && editor.element) {
                    this._highlightInput(editor.element);
                }

                // 保持焦點
                if (options.keepFocus && editor.element) {
                    editor.element.focus();
                }

                logger.debug(`內容插入 | 結果:成功 | 節點:${nodeId} | 輸入框:${inputId} | 型別:Markdown Note`);
                return true;
            }

            // 標準輸入框處理
            const currentValue = inputEl.value;
            const cursorPos = inputEl.selectionStart;
            const beforeText = currentValue.substring(0, cursorPos);
            const afterText = currentValue.substring(inputEl.selectionEnd);

            // 插入內容
            const newValue = beforeText + content + afterText;
            inputEl.value = newValue;

            // 觸發事件
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.dispatchEvent(new Event('change', { bubbles: true }));

            // 更新游標位置
            const newPos = cursorPos + content.length;
            inputEl.setSelectionRange(newPos, newPos);

            // 新增高亮效果
            if (options.highlight) {
                this._highlightInput(inputEl);
            }

            // 根據引數決定是否保持焦點
            if (options.keepFocus) {
                inputEl.focus();
            }

            logger.debug(`內容插入 | 結果:成功 | 節點:${nodeId} | 輸入框:${inputId}`);
            return true;
        } else {
            logger.error(`內容插入 | 結果:失敗 | 節點:${nodeId} | 輸入框:${inputId} | 原因:找不到輸入框`);
            return false;
        }
    }

    /**
     * 根據 nodeID 和 inputID 查詢對映關係的輔助方法
     * 優先使用 widgetKey，如果未提供則嘗試匹配唯一對映
     */
    static _findMapping(nodeId, inputId, widgetKey = null) {
        if (widgetKey) {
            const mapping = window.PromptAssistantInputWidgetMap?.[widgetKey];
            if (mapping) return mapping;
        }

        // 嘗試使用舊格式 key
        const oldKey = `${nodeId}_${inputId}`;
        const oldMapping = window.PromptAssistantInputWidgetMap?.[oldKey];
        if (oldMapping) return oldMapping;

        // 如果仍未找到，嘗試在所有對映中查詢匹配 nodeId 和 inputId 的項
        // 這在 graphId 無法確定的情況下非常有用
        const mappings = Object.values(window.PromptAssistantInputWidgetMap || {});
        const matches = mappings.filter(m =>
            (m.widget?.nodeId == nodeId && m.widget?.inputId == inputId) ||
            (m.inputEl && m.inputEl._nodeId == nodeId && m.inputEl._inputId == inputId)
        );

        if (matches.length === 1) {
            return matches[0];
        } else if (matches.length > 1) {
            logger.warn(`查詢對映 | 結果:衝突 | 找到多個匹配項 | 節點:${nodeId} | 輸入框:${inputId}`);
            // 如果有多個匹配，嘗試匹配 nodeId 且沒有 graphId 的那個（舊版本）
            const bestMatch = matches.find(m => !m.widgetKey || !m.widgetKey.includes('_'));
            return bestMatch || matches[0];
        }

        return null;
    }

    /**
     * 為輸入框新增高亮動畫效果
     */
    static _highlightInput(inputEl) {
        if (!inputEl) return;

        // 移除舊的高亮狀態
        this.removeHighlight(inputEl);

        // 強制重繪，確保動畫可以重新開始
        void inputEl.offsetWidth;

        // 新增動畫類
        inputEl.classList.add('input-highlight');

        // 動畫結束後移除類
        // 使用 200ms 匹配 CSS 中的動畫時長 (common.css: L181)
        inputEl._highlightTimer = setTimeout(() => {
            this.removeHighlight(inputEl);
        }, 200);
    }

    /**
     * 顯式移除元素的高亮狀態並清理定時器
     * 用於在佈局重排（如捲軸出現）前清理渲染負擔
     * @param {HTMLElement} inputEl 目標元素
     */
    static removeHighlight(inputEl) {
        if (!inputEl) return;

        // 移除動畫類
        inputEl.classList.remove('input-highlight');

        // 清理定時器
        if (inputEl._highlightTimer) {
            clearTimeout(inputEl._highlightTimer);
            inputEl._highlightTimer = null;
        }
    }

    /**
     * 處理非同步按鈕操作
     */
    static async handleAsyncButtonOperation(widget, buttonId, buttonElement, asyncOperation, options = {}) {
        const { allowCancel = true } = options;
        const statusConfig = this.STATUS_TEXTS[buttonId] || {
            loading: '處理中',
            success: '完成',
            error: (msg) => msg || '操作失敗'
        };

        let currentRequestId = null;
        let cancellationTimer = null;
        let cancelClickHandler = null;

        try {
            // 設定目前按鈕為處理中狀態
            this.setButtonState(widget, buttonId, 'processing', true);
            // 停用其他按鈕
            Object.keys(widget.buttons).forEach(id => {
                if (id !== buttonId) {
                    this.setButtonState(widget, id, 'disabled', true);
                }
            });

            // 執行非同步操作，並捕獲請求ID
            const result = await asyncOperation((requestId) => {
                currentRequestId = requestId;

                // 0.5秒後允許取消
                if (allowCancel) cancellationTimer = setTimeout(() => {
                    // 檢查按鈕是否仍在處理中
                    const currentState = this.getButtonState(widget, buttonId);
                    if (currentState && currentState.processing) {
                        buttonElement.classList.add('cancellable');
                        // 臨時新增取消事件
                        cancelClickHandler = async (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (currentRequestId) {
                                logger.debug(`使用者取消請求 | ID: ${currentRequestId}`);
                                await APIService.cancelRequest(currentRequestId);

                                // 根據按鈕ID顯示不同的取消提示
                                let cancelMessage = '請求已取消';
                                if (buttonId === 'expand') {
                                    cancelMessage = '提示詞優化已取消';
                                } else if (buttonId === 'translate') {
                                    cancelMessage = '翻譯已取消';
                                }

                                // 顯示取消提示
                                this.showStatusTip(buttonElement, 'info', cancelMessage);
                            }
                        };
                        buttonElement.addEventListener('click', cancelClickHandler);
                    }
                }, 500);
            });

            // 根據操作結果顯示不同的提示
            if (result && result.success) {
                const btnRect = buttonElement.getBoundingClientRect();
                const tipPosition = { x: btnRect.left + btnRect.width / 2, y: btnRect.top };

                if (result.useCache && result.tipType && result.tipMessage) {
                    this.showStatusTip(
                        result.buttonElement || buttonElement,
                        result.tipType,
                        result.tipMessage,
                        tipPosition
                    );
                } else if (!result.useCache) {
                    this.showStatusTip(
                        buttonElement,
                        'success',
                        typeof statusConfig.success === 'function' ? statusConfig.success(result.from, result.to) : statusConfig.success,
                        tipPosition
                    );
                }
            } else {
                // 如果是使用者取消的，則不顯示錯誤
                if (!result?.cancelled) {
                    throw new Error(statusConfig.error(result?.error));
                }
            }

        } catch (error) {
            // 如果是使用者取消的，錯誤資訊已在API層處理，這裡不再顯示
            if (error.name !== 'AbortError' && !error.message.includes('aborted')) {
                const btnRect = buttonElement.getBoundingClientRect();
                this.showStatusTip(
                    buttonElement,
                    'error',
                    error.message,
                    { x: btnRect.left + btnRect.width / 2, y: btnRect.top }
                );
                logger.error(`按鈕操作失敗 | 按鈕:${buttonId} | 錯誤:${error.message}`);
            }

        } finally {
            // 清理
            if (cancellationTimer) clearTimeout(cancellationTimer);
            if (cancelClickHandler) buttonElement.removeEventListener('click', cancelClickHandler);
            buttonElement.classList.remove('cancellable');

            // 恢復為舊的、可靠的重置邏輯
            // 重置目前按鈕狀態
            this.setButtonState(widget, buttonId, 'processing', false);
            // 恢復其他按鈕狀態
            Object.keys(widget.buttons).forEach(id => {
                if (id !== buttonId) {
                    this.setButtonState(widget, id, 'disabled', false);
                }
            });

            // 操作完成後，觸發小助手自動摺疊
            setTimeout(() => {
                if (window.promptAssistant && typeof window.promptAssistant.triggerAutoCollapse === 'function') {
                    window.promptAssistant.triggerAutoCollapse(widget);
                    logger.debug(`非同步操作完成 | 觸發自動摺疊 | 按鈕:${buttonId}`);
                }
            }, 1500);
        }
    }
}

export { UIToolkit };