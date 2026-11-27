/**
 * 標籤管理器
 * 負責管理標籤的顯示和操作
 */

import { logger } from '../utils/logger.js';
import { CacheService, TagCacheService } from "../services/cache.js";
import { UIToolkit } from "../utils/UIToolkit.js";
import { PopupManager } from "../utils/popupManager.js";
import { ResourceManager } from "../utils/resourceManager.js";
import { EventManager } from "../utils/eventManager.js";
import { PromptFormatter } from "../utils/promptFormatter.js";
import { createSettingsDialog, showContextMenu, createConfirmPopup } from "./uiComponents.js";
/**
 * 標籤管理器類
 * 管理標籤彈窗和標籤選擇
 */
class TagManager {
    // ---UI狀態持久化設定---
    static LAST_TAB_KEY = 'PromptAssistant_TagPopup_LastTab';           // 上次啟用的標籤頁
    static ACCORDION_STATE_KEY = 'PromptAssistant_TagPopup_AccordionState'; // 手風琴展開狀態
    static POPUP_SIZE_KEY = 'PromptAssistant_TagPopup_Size';            // 彈窗尺寸

    /**
     * 取得上次啟用的標籤頁（分類名）
     */
    static getLastActiveTab() {
        try {
            return CacheService.get(this.LAST_TAB_KEY) || null;
        } catch (e) {
            return null;
        }
    }

    /**
     * 記錄本次啟用的標籤頁（分類名）
     */
    static setLastActiveTab(category) {
        try {
            if (category && typeof category === 'string') {
                CacheService.set(this.LAST_TAB_KEY, category);
            }
        } catch (e) { }
    }

    /**
     * 取得手風琴展開狀態
     * @returns {Object} { tabName: { accordionPath: isExpanded } }
     */
    static getAccordionState() {
        try {
            const state = CacheService.get(this.ACCORDION_STATE_KEY);
            return state ? JSON.parse(state) : {};
        } catch (e) {
            return {};
        }
    }

    /**
     * 儲存手風琴展開狀態
     * @param {string} tabName 標籤頁名稱
     * @param {string} accordionPath 手風琴路徑（用分類名錶示）
     * @param {boolean} isExpanded 是否展開
     */
    static setAccordionState(tabName, accordionPath, isExpanded) {
        try {
            const state = this.getAccordionState();
            if (!state[tabName]) {
                state[tabName] = {};
            }
            state[tabName][accordionPath] = isExpanded;
            CacheService.set(this.ACCORDION_STATE_KEY, JSON.stringify(state));
        } catch (e) {
            logger.error(`儲存手風琴狀態失敗: ${e.message}`);
        }
    }

    /**
     * 取得儲存的彈窗尺寸
     * @returns {Object|null} { width: number, height: number }
     */
    static getPopupSize() {
        try {
            const size = CacheService.get(this.POPUP_SIZE_KEY);
            return size ? JSON.parse(size) : null;
        } catch (e) {
            return null;
        }
    }

    /**
     * 儲存彈窗尺寸
     * @param {number} width 寬度
     * @param {number} height 高度
     */
    static setPopupSize(width, height) {
        try {
            const size = { width, height };
            CacheService.set(this.POPUP_SIZE_KEY, JSON.stringify(size));
        } catch (e) {
            logger.error(`儲存視窗大小失敗: ${e.message}`);
        }
    }

    /**
     * 遞迴查詢分類物件
     * @param {Object} obj 資料物件
     * @param {string} catName 分類名稱
     * @returns {Object|null} 找到的分類物件或 null
     * @note 對於虛擬分類"標籤"（僅在沒有實際分類時使用），返回根物件本身
     */
    static _findCategoryRecursively(obj, catName) {
        if (!obj || typeof obj !== 'object') return null;
        // 虛擬分類"標籤"代表根等級，返回根物件本身
        // 這個分類僅在 CSV 中沒有任何實際分類，只有根標籤時使用
        if (catName === "" || catName === "標籤") return obj;

        for (const [key, value] of Object.entries(obj)) {
            if (key === catName && typeof value === 'object' && value !== null) {
                return value;
            }
            if (typeof value === 'object' && value !== null) {
                const result = this._findCategoryRecursively(value, catName);
                if (result) return result;
            }
        }
        return null;
    }

    /**
     * 遞迴查詢標籤及其父物件
     * @param {Object} obj 資料物件
     * @param {string} tagName 標籤名稱
     * @param {string} tagValue 標籤值
     * @returns {Object|null} 包含 {parent, key} 的物件或 null
     */
    static _findTagRecursively(obj, tagName, tagValue) {
        if (!obj || typeof obj !== 'object') return null;

        for (const [key, value] of Object.entries(obj)) {
            if (key === tagName && value === tagValue) {
                return { parent: obj, key: key };
            }
            if (typeof value === 'object' && value !== null) {
                const result = this._findTagRecursively(value, tagName, tagValue);
                if (result) return result;
            }
        }
        return null;
    }
    static popupInstance = null;
    static onCloseCallback = null;  // 新增關閉回撥儲存
    static eventCleanups = [];      // 事件清理函式陣列
    static searchTimeout = null;    // 搜尋延遲定時器
    static currentNodeId = null;
    static currentInputId = null;
    static currentWidgetKey = null;
    static activeTooltip = null;
    static usedTags = new Map();    // 儲存已使用標籤的Map: key為標籤值，value為對應的DOM元素
    static currentCsvFile = null;   // 目前選取的CSV檔案
    static favorites = {};          // 收藏列表快取 {name: value}
    static tagLookup = new Map();   // 標籤值到名稱的對映表
    static Sortable = null;         // Sortable 庫引用
    static sortables = [];          // 儲存 sortable 例項以供清理
    static tagData = null;          // 目前CSV檔案的標籤資料

    /**
     * 初始化 Sortable
     */
    static async _initSortable() {
        if (this.Sortable) return;
        try {
            this.Sortable = await ResourceManager.getSortable();
        } catch (error) {
            logger.warn('Sortable library not loaded', error);
        }
    }


    /**
     * 檢查標籤是否已插入到輸入框中
     */
    static isTagUsed(tagValue, nodeId, inputId) {
        const mapping = UIToolkit._findMapping(nodeId, inputId, this.currentWidgetKey);
        if (!mapping || !mapping.inputEl) return false;

        // 檢查輸入框內容是否包含標籤的任一格式
        const inputValue = mapping.inputEl.value;
        return TagCacheService.isTagInInput(nodeId, inputId, tagValue, inputValue);
    }

    /**
     * 更新標籤狀態
     */
    static updateTagState(tagElement, isUsed) {
        if (isUsed) {
            tagElement.classList.add('used');
        } else {
            tagElement.classList.remove('used');
        }
    }

    /**
     * 處理標籤點選
     */
    static handleTagClick(tagElement, tagName, tagValue, e) {
        // 阻止事件冒泡，確保彈窗不會關閉
        e.stopPropagation();

        // 取得輸入框資訊
        const mapping = UIToolkit._findMapping(this.currentNodeId, this.currentInputId, this.currentWidgetKey);
        if (!mapping || !mapping.inputEl) return;

        const inputEl = mapping.inputEl;
        const inputValue = inputEl.value;

        // 判斷標籤是否已使用
        const isUsed = this.isTagUsed(tagValue, this.currentNodeId, this.currentInputId);

        try {
            if (isUsed) {
                // 標籤已使用，移除
                // 確保移除tooltip
                this._hideTooltip();
                this.removeTag(tagValue, this.currentNodeId, this.currentInputId, true);
                this.updateTagState(tagElement, false);
                this.usedTags.delete(tagValue);

                // 立即更新所有標籤頁中的標籤狀態
                this.updateAllTagsState(this.currentNodeId, this.currentInputId);
                // 如果目前在搜尋狀態，也要更新搜尋結果中的標籤狀態
                const searchResultList = document.querySelector('.tag_search_result_list');
                if (searchResultList) {
                    this.refreshSearchResultsState();
                }

                // logger.debug(`標籤操作 | 動作:移除 | 標籤:"${tagName}" | 原始值:"${tagValue}"`);
            } else {
                // 標籤未使用，插入
                // 取得游標位置前後的文字
                const cursorPos = inputEl.selectionStart;
                const beforeText = inputValue.substring(0, cursorPos);
                const afterText = inputValue.substring(cursorPos);

                // 確定使用哪種格式
                const formatType = PromptFormatter.determineFormatType(beforeText, afterText);

                // 取得或建立標籤格式
                let formats;
                const existingFormats = TagCacheService.getTagFormats(this.currentNodeId, this.currentInputId, tagValue);
                if (existingFormats) {
                    // 如果快取中已有該標籤的格式，直接使用快取的格式
                    formats = existingFormats;
                } else {
                    // 如果快取中沒有，建立新的格式
                    formats = PromptFormatter.formatTag(tagValue);
                }

                // 根據formatType選擇要插入的格式
                let insertFormat;
                switch (formatType) {
                    case 1:
                        insertFormat = formats.format1;
                        break;
                    case 2:
                        insertFormat = formats.format2;
                        break;
                    case 3:
                        insertFormat = formats.format3;
                        break;
                    case 4:
                        insertFormat = formats.format4;
                        break;
                    default:
                        insertFormat = formats.format2; // 預設使用格式2
                }

                // 如果是新建立的格式，新增到快取
                if (!existingFormats) {
                    formats.insertedFormat = insertFormat;
                    TagCacheService.addTag(this.currentNodeId, this.currentInputId, tagValue, formats);
                } else {
                    // 如果是已存在的格式，更新insertedFormat
                    TagCacheService.updateInsertedFormat(this.currentNodeId, this.currentInputId, tagValue, insertFormat);
                }

                // 插入到游標位置
                UIToolkit.insertAtCursor(insertFormat, this.currentNodeId, this.currentInputId, {
                    highlight: true,
                    keepFocus: true,
                    widgetKey: this.currentWidgetKey
                });

                // 更新游標位置到插入內容之後
                setTimeout(() => {
                    if (inputEl === document.activeElement) {
                        const newPos = cursorPos + insertFormat.length;
                        inputEl.setSelectionRange(newPos, newPos);
                        inputEl.focus();
                    }
                }, 0);

                // 更新標籤狀態
                this.updateTagState(tagElement, true);
                this.usedTags.set(tagValue, tagElement);

                // 立即更新所有標籤頁中的標籤狀態
                this.updateAllTagsState(this.currentNodeId, this.currentInputId);
                // 如果目前在搜尋狀態，也要更新搜尋結果中的標籤狀態
                const searchResultList = document.querySelector('.tag_search_result_list');
                if (searchResultList) {
                    this.refreshSearchResultsState();
                }

                // logger.debug(`標籤操作 | 動作:插入 | 標籤:"${tagName}" | 原始值:"${tagValue}" | 格式型別:${formatType} | 插入格式:"${insertFormat}"`);
            }
        } catch (error) {
            logger.error(`標籤操作失敗 | 標籤:"${tagName}" | 錯誤:${error.message}`);
        }
    }

    /**
     * 從輸入框中移除標籤
     */
    static removeTag(tagValue, nodeId, inputId, keepFocus = true) {
        const mapping = UIToolkit._findMapping(nodeId, inputId, this.currentWidgetKey);

        if (mapping && mapping.inputEl) {
            const inputEl = mapping.inputEl;
            const currentValue = inputEl.value;

            // 取得標籤的所有格式
            const formatInfo = TagCacheService.getTagFormats(nodeId, inputId, tagValue);
            if (!formatInfo) return false;

            // 優先使用insertedFormat進行精確匹配
            if (formatInfo.insertedFormat) {
                const tagIndex = currentValue.indexOf(formatInfo.insertedFormat);
                if (tagIndex !== -1) {
                    // 直接使用精確替換，不進行額外的清理
                    const newValue = currentValue.substring(0, tagIndex) +
                        currentValue.substring(tagIndex + formatInfo.insertedFormat.length);

                    // 更新輸入框值
                    inputEl.value = newValue;

                    // 觸發事件
                    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                    inputEl.dispatchEvent(new Event('change', { bubbles: true }));

                    if (keepFocus) {
                        inputEl.focus();
                    }

                    logger.debug(`標籤移除 | 方式:精確匹配 | 標籤:${tagValue} | 格式:"${formatInfo.insertedFormat}"`);
                    return true;
                }
            }

            // 如果insertedFormat不存在或未找到，按優先順序嘗試其他格式
            const removeOrder = ['format4', 'format3', 'format2', 'format1'];

            for (const formatKey of removeOrder) {
                const format = formatInfo[formatKey];
                if (!format) continue;

                const tagIndex = currentValue.indexOf(format);
                if (tagIndex !== -1) {
                    // 檢查是否是獨立的標籤（前後是空格或標點）
                    const isValidRemoval = this._isValidTagRemoval(currentValue, tagIndex, format);
                    if (isValidRemoval) {
                        // 直接使用精確替換，不進行額外的清理
                        const newValue = currentValue.substring(0, tagIndex) +
                            currentValue.substring(tagIndex + format.length);

                        // 更新輸入框值
                        inputEl.value = newValue;

                        // 觸發事件
                        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                        inputEl.dispatchEvent(new Event('change', { bubbles: true }));

                        if (keepFocus) {
                            inputEl.focus();
                        }

                        logger.debug(`標籤移除 | 方式:格式匹配 | 標籤:${tagValue} | 格式:${formatKey}`);
                        return true;
                    }
                }
            }
        }

        return false;
    }

    /**
     * 檢查標籤移除是否有效
     */
    static _isValidTagRemoval(value, index, format) {
        // 取得標籤前後的字元
        const beforeChar = index > 0 ? value[index - 1] : '';
        const afterChar = index + format.length < value.length ? value[index + format.length] : '';

        // 檢查前後字元是否是空格或標點
        const isValidChar = char => !char || char === ' ' || char === ',' || char === '.' || char === ';';

        return isValidChar(beforeChar) && isValidChar(afterChar);
    }

    /**
     * 清理標籤移除後的文字
     */
    static _cleanupAfterRemoval(text, removePosition, removeLength) {
        // 取得移除位置前後的一小段文字進行清理
        const cleanRange = 10; // 清理範圍（前後各10個字元）
        const startClean = Math.max(0, removePosition - cleanRange);
        const endClean = Math.min(text.length, removePosition + cleanRange);

        // 分割文字為三部分：前段、清理段、後段
        const beforeText = text.substring(0, startClean);
        let cleanText = text.substring(startClean, endClean);
        const afterText = text.substring(endClean);

        // 只清理中間部分
        cleanText = cleanText
            // 移除連續的逗號
            .replace(/,\s*,/g, ',')
            // 確保逗號後有一個空格
            .replace(/,(\S)/g, ', $1')
            // 移除多餘的空格
            .replace(/\s+/g, ' ')
            .trim();

        // 重新組合文字
        let result = beforeText + cleanText + afterText;

        // 處理首尾
        if (removePosition === 0) {
            result = result.replace(/^\s*,\s*/, ''); // 如果標籤在開頭，移除開頭的逗號和空格
        }
        if (removePosition + removeLength >= text.length) {
            result = result.replace(/\s*,\s*$/, ''); // 如果標籤在結尾，移除結尾的逗號和空格
        }

        return result;
    }

    /**
     * 建立並顯示tooltip
     */
    static _showTooltip(target, text) {
        // 移除已存在的tooltip
        this._hideTooltip();

        // 建立tooltip元素
        const tooltip = document.createElement('div');
        tooltip.className = 'tag_tooltip';
        tooltip.innerHTML = text; // 使用 innerHTML 以支援 HTML 內容
        document.body.appendChild(tooltip);

        // 取得目標元素的位置和尺寸
        const rect = target.getBoundingClientRect();

        // 計算tooltip位置
        const tooltipRect = tooltip.getBoundingClientRect();
        const left = rect.left + (rect.width - tooltipRect.width) / 2;
        const top = rect.top - tooltipRect.height - 8; // 8px的間距

        // 設定tooltip位置
        tooltip.style.left = `${left}px`;
        tooltip.style.top = `${top}px`;

        // 儲存目前tooltip引用
        this.activeTooltip = tooltip;
    }

    /**
     * 隱藏tooltip
     */
    static _hideTooltip() {
        if (this.activeTooltip) {
            this.activeTooltip.remove();
            this.activeTooltip = null;
        }
    }

    /**
     * 優化的手風琴切換方法 - 使用動態高度計算，解決跳幀問題
     */
    static _toggleAccordion(header, content, headerIcon) {
        const isExpanding = !header.classList.contains('active');

        // 防止重複觸發動畫
        if (content.dataset.animating === 'true') {
            return;
        }

        // 標記動畫狀態
        content.dataset.animating = 'true';

        if (isExpanding) {
            // 展開手風琴
            header.classList.add('active');
            content.classList.add('active');

            // 臨時移除過渡效果來測量高度
            content.style.transition = 'none';
            content.style.maxHeight = 'none';
            content.style.overflow = 'visible';
            content.style.padding = '2px 0'; // 確保padding正確

            // 強制迴流並取得準確高度
            void content.offsetHeight;
            const contentHeight = content.scrollHeight;

            // 設定動畫起始狀態
            content.style.maxHeight = '0px';
            content.style.padding = '0';
            content.style.overflow = 'hidden';

            // 再次強制迴流
            void content.offsetHeight;

            // 啟用過渡效果並開始動畫
            content.style.transition = 'max-height 0.2s cubic-bezier(0.25, 0.46, 0.45, 0.94), padding 0.2s cubic-bezier(0.25, 0.46, 0.45, 0.94)';

            // 使用requestAnimationFrame確保動畫平滑
            requestAnimationFrame(() => {
                content.style.maxHeight = contentHeight + 'px';
                content.style.padding = '2px 0';
            });

            // 監聽動畫結束事件
            const handleTransitionEnd = (e) => {
                if (e.target === content && e.propertyName === 'max-height') {
                    content.removeEventListener('transitionend', handleTransitionEnd);

                    // 動畫完成後的清理工作
                    if (content.classList.contains('active')) {
                        content.style.maxHeight = 'none';
                        content.style.overflow = 'visible';
                        content.style.transition = '';
                    }

                    // 清除動畫狀態標記
                    content.dataset.animating = 'false';
                }
            };

            content.addEventListener('transitionend', handleTransitionEnd);

            // 備用清理機制（防止事件未觸發）
            setTimeout(() => {
                if (content.dataset.animating === 'true') {
                    content.dataset.animating = 'false';
                    if (content.classList.contains('active')) {
                        content.style.maxHeight = 'none';
                        content.style.overflow = 'visible';
                        content.style.transition = '';
                    }
                }
            }, 250); // 調整為0.2s + 50ms緩衝

        } else {
            // 收起手風琴
            // 立即移除header的active類以更新視覺狀態
            header.classList.remove('active');

            // 取得目前高度作為動畫起點
            const currentHeight = content.scrollHeight;

            // 設定起始狀態
            content.style.transition = 'none';
            content.style.maxHeight = currentHeight + 'px';
            content.style.overflow = 'hidden';

            // 強制迴流
            void content.offsetHeight;

            // 啟用過渡效果
            content.style.transition = 'max-height 0.2s cubic-bezier(0.25, 0.46, 0.45, 0.94), padding 0.2s cubic-bezier(0.25, 0.46, 0.45, 0.94)';

            // 使用requestAnimationFrame確保動畫平滑
            requestAnimationFrame(() => {
                content.style.maxHeight = '0px';
                content.style.padding = '0';
            });

            // 監聽動畫結束事件
            const handleTransitionEnd = (e) => {
                if (e.target === content && e.propertyName === 'max-height') {
                    content.removeEventListener('transitionend', handleTransitionEnd);

                    // 動畫完成後移除active類和清理樣式
                    content.classList.remove('active');
                    content.style.transition = '';
                    content.style.maxHeight = '';
                    content.style.padding = '';
                    content.style.overflow = '';

                    // 清除動畫狀態標記
                    content.dataset.animating = 'false';
                }
            };

            content.addEventListener('transitionend', handleTransitionEnd);

            // 備用清理機制（防止事件未觸發）
            setTimeout(() => {
                if (content.dataset.animating === 'true') {
                    content.dataset.animating = 'false';
                    content.classList.remove('active');
                    content.style.transition = '';
                    content.style.maxHeight = '';
                    content.style.padding = '';
                    content.style.overflow = '';
                }
            }, 250); // 調整為0.2s + 50ms緩衝
        }

        // 切換圖示旋轉
        const arrowIcon = headerIcon.querySelector('.pi.pi-chevron-down, .accordion_arrow_icon');
        if (arrowIcon) {
            arrowIcon.classList.toggle('rotate-180');
        }
    }

    /**
     * 遞迴建立標籤結構
     * @param {Object} data 資料物件
     * @param {string} level 層級
     * @param {string} tabName 標籤頁名稱（用於恢復狀態）
     */
    static _createAccordionContent(data, level = '0', tabName = null, categoryName = null) {
        // 如果是頂級（一級分類），則建立標籤頁結構
        if (level === '0') {
            // 建立外層容器
            const container = document.createElement('div');
            container.style.display = 'flex';
            container.style.flexDirection = 'column';
            container.style.height = '100%';
            container.style.overflow = 'hidden';

            // 建立標籤頁容器
            const tabsContainer = document.createElement('div');
            tabsContainer.className = 'popup_tabs_container';

            // 建立標籤滾動區域
            const tabsScroll = document.createElement('div');
            tabsScroll.className = 'popup_tabs_scroll';

            // 建立標籤欄
            const tabs = document.createElement('div');
            tabs.className = 'popup_tabs';

            // 建立內容區域
            const tabContents = document.createElement('div');
            tabContents.className = 'tag_category_container';
            tabContents.style.overflow = 'hidden';
            tabContents.style.display = 'flex';
            tabContents.style.flexDirection = 'column';
            tabContents.style.flex = '1'; // 確保內容區域佔滿剩餘空間
            tabContents.style.minHeight = '0'; // 允許flex收縮
            tabContents.style.flex = '1'; // 確保內容區域佔滿剩餘空間
            tabContents.style.minHeight = '0'; // 允許flex收縮

            // 取得所有一級分類和標籤
            const categories = Object.keys(data);

            // 分離根等級標籤（字串值）和實際分類（物件值）
            // 注意：我們只在渲染時分離，不修改原始 data 物件
            const rootTags = {};
            const actualCategories = [];
            categories.forEach(key => {
                if (typeof data[key] === 'string') {
                    rootTags[key] = data[key];
                } else {
                    actualCategories.push(key);
                }
            });

            // 如果沒有分類且沒有根標籤，返回空容器
            if (actualCategories.length === 0 && Object.keys(rootTags).length === 0) {
                const emptyContainer = document.createElement('div');
                emptyContainer.className = 'tag_category_container';
                return emptyContainer;
            }

            // 建立左右滾動指示器
            const leftIndicator = document.createElement('div');
            leftIndicator.className = 'tabs_scroll_indicator left';

            // 新增圖示
            const leftIconSpan = document.createElement('span');
            leftIconSpan.className = 'pi pi-angle-left scroll_indicator_icon';
            leftIndicator.appendChild(leftIconSpan);
            leftIndicator.style.display = 'none'; // 初始隱藏

            const rightIndicator = document.createElement('div');
            rightIndicator.className = 'tabs_scroll_indicator right';

            // 新增圖示
            const rightIconSpan = document.createElement('span');
            rightIconSpan.className = 'pi pi-angle-right scroll_indicator_icon';
            rightIndicator.appendChild(rightIconSpan);
            rightIndicator.style.display = 'none'; // 初始隱藏

            // 更新指示器狀態的函式
            const updateIndicators = () => {
                const canScroll = tabsScroll.scrollWidth > tabsScroll.clientWidth;
                if (!canScroll) {
                    leftIndicator.style.display = 'none';
                    rightIndicator.style.display = 'none';
                    return;
                }
                // 使用更大的閾值（5畫素）確保邊界情況下能正確隱藏
                const scrollLeft = tabsScroll.scrollLeft;
                const maxScroll = tabsScroll.scrollWidth - tabsScroll.clientWidth;

                // 移除高頻滾動除錯日誌

                leftIndicator.style.display = scrollLeft > 5 ? 'flex' : 'none';
                rightIndicator.style.display = scrollLeft < (maxScroll - 5) ? 'flex' : 'none';
            };

            // 新增指示器點選事件 - 每次滾動一個標籤
            const leftClickCleanup = EventManager.addDOMListener(leftIndicator, 'click', () => {
                // 取得所有標籤
                const allTabs = tabs.querySelectorAll('.popup_tab');
                if (allTabs.length === 0) return;

                // 找到目前第一個可見的標籤
                const scrollRect = tabsScroll.getBoundingClientRect();
                let firstVisibleTab = null;

                for (const tab of allTabs) {
                    const tabRect = tab.getBoundingClientRect();
                    // 如果標籤的右邊緣在可視區域內，說明它至少部分可見
                    if (tabRect.right > scrollRect.left + 10) {
                        firstVisibleTab = tab;
                        break;
                    }
                }

                // 找到前一個標籤
                if (firstVisibleTab) {
                    const currentIndex = Array.from(allTabs).indexOf(firstVisibleTab);
                    if (currentIndex > 0) {
                        const prevTab = allTabs[currentIndex - 1];
                        prevTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
                        // 滾動完成後更新指示器狀態（使用更長的延遲確保動畫完成）
                        setTimeout(updateIndicators, 600);
                    }
                }
            });

            const rightClickCleanup = EventManager.addDOMListener(rightIndicator, 'click', () => {
                // 取得所有標籤
                const allTabs = tabs.querySelectorAll('.popup_tab');
                if (allTabs.length === 0) return;

                // 找到目前最後一個可見的標籤
                const scrollRect = tabsScroll.getBoundingClientRect();
                let lastVisibleTab = null;

                for (let i = allTabs.length - 1; i >= 0; i--) {
                    const tab = allTabs[i];
                    const tabRect = tab.getBoundingClientRect();
                    // 如果標籤的左邊緣在可視區域內，說明它至少部分可見
                    if (tabRect.left < scrollRect.right - 10) {
                        lastVisibleTab = tab;
                        break;
                    }
                }

                // 找到下一個標籤
                if (lastVisibleTab) {
                    const currentIndex = Array.from(allTabs).indexOf(lastVisibleTab);
                    if (currentIndex < allTabs.length - 1) {
                        const nextTab = allTabs[currentIndex + 1];
                        nextTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'end' });
                        // 滾動完成後更新指示器狀態（使用更長的延遲確保動畫完成）
                        setTimeout(updateIndicators, 600);
                    }
                }
            });

            // 監聽滾動事件，顯示/隱藏滾動指示器
            const scrollCleanup = EventManager.addDOMListener(tabsScroll, 'scroll', updateIndicators);

            // 監聽視窗大小調整事件
            const resizeObserver = new ResizeObserver(() => {
                updateIndicators();
            });
            resizeObserver.observe(popup);

            // 新增清理函式
            const resizeCleanup = () => {
                resizeObserver.disconnect();
            };

            this.eventCleanups.push(leftClickCleanup, rightClickCleanup, scrollCleanup, resizeCleanup);

            // 初始檢測是否需要滾動指示器，並自動定位到啟用的標籤頁
            setTimeout(() => {
                // 檢查是否需要滾動
                const canScroll = tabsScroll.scrollWidth > tabsScroll.clientWidth;

                if (canScroll) {
                    // 找到啟用的標籤頁
                    const activeTab = tabs.querySelector('.popup_tab.active');
                    if (activeTab) {
                        // 將啟用的標籤頁滾動到可見區域
                        activeTab.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
                    }

                    // 等待滾動完成後，更新滾動指示器顯示狀態
                    setTimeout(updateIndicators, 50);
                }
            }, 100);

            // 如果沒有實際分類但有根標籤，建立一個預設 Tab 來顯示它們
            const finalCategories = actualCategories.length > 0 ? actualCategories : (Object.keys(rootTags).length > 0 ? ["標籤"] : []);

            // 為每個分類建立標籤和內容
            finalCategories.forEach((category, index) => {
                // 建立標籤
                const tab = document.createElement('div');
                tab.className = 'popup_tab';
                tab.textContent = category;
                tab.setAttribute('data-category', category);

                // 第一個標籤預設啟用
                if (index === 0) {
                    tab.classList.add('active');
                }

                // 新增標籤點選事件
                const tabClickCleanup = EventManager.addDOMListener(tab, 'click', (e) => {
                    // 取得目前啟用的標籤
                    const currentActiveTab = tabs.querySelector('.popup_tab.active');

                    // 如果點選的是目前啟用的標籤，不做任何處理
                    if (currentActiveTab === tab) return;

                    // 為目前啟用的標籤新增退出動畫
                    if (currentActiveTab) {
                        currentActiveTab.classList.add('exiting');
                        // 監聽動畫結束
                        const animationEndHandler = () => {
                            currentActiveTab.classList.remove('active', 'exiting');
                            currentActiveTab.removeEventListener('transitionend', animationEndHandler);
                        };
                        currentActiveTab.addEventListener('transitionend', animationEndHandler);
                    }

                    // 移除所有內容的active類
                    tabContents.querySelectorAll('.popup_tab_content').forEach(c => {
                        c.classList.remove('active');
                        c.style.display = 'none';
                    });

                    // 新增目前標籤的active類
                    tab.classList.add('active');

                    // 新增對應內容的active類
                    const contentId = tab.getAttribute('data-category');
                    const content = tabContents.querySelector(`.popup_tab_content[data-category="${contentId}"]`);
                    if (content) {
                        content.classList.add('active');
                        content.style.display = 'flex';
                        content.style.flexDirection = 'column';
                    }

                    // 改進滾動邏輯：確保選取的標籤完全可見
                    const tabRect = tab.getBoundingClientRect();
                    const scrollRect = tabsScroll.getBoundingClientRect();

                    // 檢查標籤是否完全在可視區域內
                    const isFullyVisible =
                        tabRect.left >= scrollRect.left &&
                        tabRect.right <= scrollRect.right;

                    if (!isFullyVisible) {
                        // 如果標籤在左側不完全可見
                        if (tabRect.left < scrollRect.left) {
                            tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
                        }
                        // 如果標籤在右側不完全可見
                        else if (tabRect.right > scrollRect.right) {
                            tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'end' });
                        }
                    }
                });

                this.eventCleanups.push(tabClickCleanup);
                tabs.appendChild(tab);

                // 建立對應的內容區域
                const content = document.createElement('div');
                content.className = 'popup_tab_content';
                content.setAttribute('data-category', category);
                content.style.flex = '1';
                content.style.display = 'none';
                content.style.minHeight = '0'; // 允許flex收縮
                content.style.overflow = 'auto'; // 確保內容溢位時顯示捲軸

                // 第一個內容預設顯示
                if (index === 0) {
                    content.classList.add('active');
                    content.style.display = 'flex';
                    content.style.flexDirection = 'column';
                }

                // 取得該分類的資料
                // 如果是"標籤"虛擬分類（僅在沒有實際分類時使用），使用根標籤作為資料
                const categoryData = category === "標籤" ? rootTags : data[category];

                if (typeof categoryData === 'object' && categoryData !== null) {
                    // 使用 _createInnerAccordion，它已經支援混合內容（標籤+子分類）
                    const innerContent = this._createInnerAccordion(categoryData, '1', category, category);
                    content.appendChild(innerContent);
                }

                tabContents.appendChild(content);
            });

            // ---在 Tab 欄末尾新增"新建分類"按鈕---
            const addTabButton = document.createElement('div');
            addTabButton.className = 'popup_tab add_category_tab';
            addTabButton.title = '新建分類';

            const addTabIcon = document.createElement('span');
            addTabIcon.className = 'pi pi-plus';
            addTabButton.appendChild(addTabIcon);

            const addTabClickCleanup = EventManager.addDOMListener(addTabButton, 'click', (e) => {
                e.stopPropagation();
                this._handleAddCategory(addTabButton, null, tabs, tabContents, data);
            });
            this.eventCleanups.push(addTabClickCleanup);
            tabs.appendChild(addTabButton);

            // 組裝標籤頁結構
            tabsScroll.appendChild(tabs);
            tabsContainer.appendChild(leftIndicator);
            tabsContainer.appendChild(tabsScroll);
            tabsContainer.appendChild(rightIndicator);

            // 組裝容器
            container.appendChild(tabsContainer);
            container.appendChild(tabContents);

            return container;
        } else {
            // 非頂級分類使用普通容器
            const container = document.createElement('div');
            container.className = 'tag_category_container';
            container.style.overflow = 'visible'; // 移除捲軸，讓父容器處理

            // 跟蹤目前層級的第一個手風琴
            let isFirstAccordionInLevel = true;

            for (const [key, value] of Object.entries(data)) {
                // 如果值是字串，說明是標籤
                if (typeof value === 'string') {
                    const tagItem = this._createTagElement(key, value, categoryName);
                    container.appendChild(tagItem);
                }
                // 遞迴處理下一級
                else if (typeof value === 'object' && value !== null) {
                    const accordion = document.createElement('div');
                    accordion.className = 'tag_accordion';
                    accordion.setAttribute('data-category', key);
                    accordion.setAttribute('data-level', level);

                    const header = document.createElement('div');
                    header.className = 'tag_accordion_header';

                    const headerTitle = document.createElement('div');
                    headerTitle.className = 'tag_accordion_title';
                    headerTitle.textContent = key;

                    const headerIcon = document.createElement('div');
                    headerIcon.className = 'tag_accordion_icon';

                    // 新增加號圖示（建立新標籤）
                    const addIconSpan = document.createElement('span');
                    addIconSpan.className = 'pi pi-plus accordion_add_icon';
                    addIconSpan.title = '在此分類下建立新標籤';
                    headerIcon.appendChild(addIconSpan);

                    // 新增箭頭圖示
                    const arrowIconSpan = document.createElement('span');
                    arrowIconSpan.className = 'pi pi-chevron-down accordion_arrow_icon';
                    headerIcon.appendChild(arrowIconSpan);

                    // 新增加號圖示點選事件
                    const addIconCleanup = EventManager.addDOMListener(addIconSpan, 'click', (e) => {
                        e.stopPropagation(); // 阻止事件冒泡，避免觸發手風琴展開/收起
                        this._handleAddTag(key, categoryName || key);
                    });
                    this.eventCleanups.push(addIconCleanup);

                    header.appendChild(headerTitle);
                    header.appendChild(headerIcon);

                    // 新增拖拽時自動展開功能
                    let hoverTimer = null;
                    const dragOverCleanup = EventManager.addDOMListener(header, 'dragover', (e) => {
                        e.preventDefault(); // 必須阻止預設行為才能響應 drop/dragover
                        // 檢查是否有正在拖拽的標籤
                        const draggingTag = document.querySelector('.tag_item.tag-dragging');
                        if (draggingTag && !header.classList.contains('active')) {
                            if (!hoverTimer) {
                                hoverTimer = setTimeout(() => {
                                    logger.debug(`[AutoExpand] 拖拽懸停自動展開: ${key}`);
                                    header.click();
                                    hoverTimer = null;
                                }, 500); // 500ms 延遲
                            }
                        }
                    });

                    const dragLeaveCleanup = EventManager.addDOMListener(header, 'dragleave', () => {
                        if (hoverTimer) {
                            clearTimeout(hoverTimer);
                            hoverTimer = null;
                        }
                    });
                    // 還要處理 drop 事件，防止計時器殘留
                    const dropCleanup = EventManager.addDOMListener(header, 'drop', () => {
                        if (hoverTimer) {
                            clearTimeout(hoverTimer);
                            hoverTimer = null;
                        }
                    });

                    this.eventCleanups.push(dragOverCleanup, dragLeaveCleanup, dropCleanup);

                    const content = document.createElement('div');
                    content.className = 'tag_accordion_content';

                    // 遞迴建立子內容，傳遞 tabName
                    const childContent = this._createAccordionContent(value, (parseInt(level) + 1).toString(), tabName, key);
                    content.appendChild(childContent);

                    // 根據儲存的狀態或預設行為確定是否展開
                    const accordionState = this.getAccordionState();
                    const shouldExpand = tabName && accordionState[tabName]?.[key] !== undefined
                        ? accordionState[tabName][key]  // 使用儲存的狀態
                        : isFirstAccordionInLevel;       // 預設展開第一個

                    if (shouldExpand) {
                        header.classList.add('active');
                        content.classList.add('active');
                        const arrowIconSpan = headerIcon.querySelector('.accordion_arrow_icon');
                        if (arrowIconSpan) {
                            arrowIconSpan.classList.add('rotate-180');
                        }
                        if (!tabName || !accordionState[tabName]?.[key]) {
                            // 只有在使用預設行為時才更新標誌
                            isFirstAccordionInLevel = false;
                        }
                    }

                    // 新增手風琴切換事件
                    const accordionCleanup = EventManager.addDOMListener(header, 'click', (e) => {
                        e.stopPropagation();

                        // 取得目前手風琴的層級
                        const currentLevel = accordion.getAttribute('data-level');
                        // 取得目前標籤頁下的所有同級手風琴
                        const parentTab = header.closest('.popup_tab_content');
                        if (parentTab) {
                            // 只關閉同等級的其他手風琴
                            const siblingAccordions = parentTab.querySelectorAll(`.tag_accordion[data-level="${currentLevel}"] .tag_accordion_header.active`);
                            if (!header.classList.contains('active')) {
                                siblingAccordions.forEach(otherHeader => {
                                    if (otherHeader !== header) {
                                        // 取得父級手風琴
                                        const parentAccordion = otherHeader.closest('.tag_accordion');
                                        // 確保是同級的手風琴
                                        if (parentAccordion && parentAccordion.getAttribute('data-level') === currentLevel) {
                                            const otherContent = otherHeader.nextElementSibling;
                                            const otherHeaderIcon = otherHeader.querySelector('.tag_accordion_icon');
                                            // 使用優化的切換方法關閉其他手風琴
                                            if (otherHeader.classList.contains('active')) {
                                                this._toggleAccordion(otherHeader, otherContent, otherHeaderIcon);
                                                // 儲存關閉狀態
                                                const otherAccordionCategory = parentAccordion.getAttribute('data-category');
                                                const otherTabName = parentTab.getAttribute('data-category');
                                                if (otherTabName && otherAccordionCategory) {
                                                    this.setAccordionState(otherTabName, otherAccordionCategory, false);
                                                }
                                            }
                                        }
                                    }
                                });
                            }
                        }

                        // 使用優化的切換方法切換目前手風琴
                        this._toggleAccordion(header, content, headerIcon);

                        // 儲存目前手風琴狀態
                        const accordionCategory = accordion.getAttribute('data-category');
                        const tabName = parentTab?.getAttribute('data-category');
                        if (tabName && accordionCategory) {
                            const isExpanded = header.classList.contains('active');
                            this.setAccordionState(tabName, accordionCategory, isExpanded);
                        }
                    });

                    this.eventCleanups.push(accordionCleanup);

                    accordion.appendChild(header);
                    accordion.appendChild(content);
                    container.appendChild(accordion);
                }
            }

            // 初始化拖拽排序（如果有 Sortable）
            // 分別處理手風琴排序和標籤排序
            if (this.Sortable) {
                // 檢測容器內容型別
                const hasAccordions = container.querySelector(':scope > .tag_accordion') !== null;
                const hasTags = container.querySelector(':scope > .tag_item') !== null;

                // 手風琴排序
                if (hasAccordions) {
                    const accordionSortable = new this.Sortable(container, {
                        group: { name: 'accordions', pull: false, put: false },
                        animation: 150,
                        ghostClass: 'tag-ghost',
                        handle: '.tag_accordion_header',
                        draggable: '.tag_accordion',
                        delay: 50,
                        onEnd: async (evt) => {
                            const { oldIndex, newIndex } = evt;
                            if (oldIndex === newIndex) return;

                            const newOrderKeys = [];
                            Array.from(container.children).forEach(el => {
                                if (el.classList.contains('tag_accordion')) {
                                    const cat = el.getAttribute('data-category');
                                    if (cat) newOrderKeys.push(cat);
                                }
                            });

                            const tempObj = { ...data };
                            for (const key in data) delete data[key];

                            newOrderKeys.forEach(key => {
                                if (Object.prototype.hasOwnProperty.call(tempObj, key)) {
                                    data[key] = tempObj[key];
                                }
                            });

                            for (const key in tempObj) {
                                if (!Object.prototype.hasOwnProperty.call(data, key)) {
                                    data[key] = tempObj[key];
                                }
                            }

                            await this._saveTagOrder(data, tabName, categoryName);
                        }
                    });
                    this.sortables.push(accordionSortable);
                }

                // 標籤排序（支援跨分類拖拽）
                // 始終初始化標籤 Sortable，確保空分類或只有子分類的容器也能接收標籤
                if (true) {
                    // 為容器新增分類標識，用於跨分類拖拽時識別
                    container.setAttribute('data-sortable-category', categoryName || tabName);
                    // 確保容器有最小高度，以便空容器也能因 drop-zone 樣式而被看到
                    container.style.minHeight = '10px';

                    const tagSortable = new this.Sortable(container, {
                        group: {
                            name: 'tags',
                            pull: true,
                            put: function (to) {
                                // 如果目標容器包含手風琴，則不允許放入標籤
                                return to.el.querySelector(':scope > .tag_accordion') === null;
                            }
                        }, // 允許跨分類拖拽
                        animation: 150,
                        ghostClass: 'tag-ghost',
                        draggable: '.tag_item',
                        delay: 50,
                        onStart: function (evt) {
                            evt.item.classList.add('tag-dragging');
                            // 高亮所有可放置的分類容器（僅限底層容器）
                            document.querySelectorAll('[data-sortable-category]').forEach(el => {
                                if (el !== evt.from && !el.querySelector(':scope > .tag_accordion')) {
                                    el.classList.add('tag-drop-zone');
                                }
                            });
                        },
                        onEnd: async (evt) => {
                            evt.item.classList.remove('tag-dragging');
                            // 移除高亮
                            document.querySelectorAll('.tag-drop-zone').forEach(el => {
                                el.classList.remove('tag-drop-zone');
                            });

                            // 如果是跨分類移動，由 onAdd 處理
                            if (evt.from !== evt.to) return;

                            const { oldIndex, newIndex } = evt;
                            if (oldIndex === newIndex) return;

                            const newOrderKeys = [];
                            Array.from(container.children).forEach(el => {
                                if (el.classList.contains('tag_item')) {
                                    const name = el.getAttribute('data-name');
                                    if (name) newOrderKeys.push(name);
                                }
                            });

                            const tempObj = { ...data };
                            for (const key in data) delete data[key];

                            newOrderKeys.forEach(key => {
                                if (Object.prototype.hasOwnProperty.call(tempObj, key)) {
                                    data[key] = tempObj[key];
                                }
                            });

                            for (const key in tempObj) {
                                if (!Object.prototype.hasOwnProperty.call(data, key)) {
                                    data[key] = tempObj[key];
                                }
                            }

                            await this._saveTagOrder(data, tabName, categoryName);
                        },
                        onAdd: async (evt) => {
                            // 跨分類移動標籤
                            const tagItem = evt.item;
                            const tagName = tagItem.getAttribute('data-name');
                            const tagValue = tagItem.getAttribute('data-value');
                            const fromCategory = evt.from.getAttribute('data-sortable-category');
                            const toCategory = evt.to.getAttribute('data-sortable-category');

                            logger.debug(`[onAdd(root)] 開始移動標籤: ${tagName}, 從: ${fromCategory}, 到: ${toCategory}`);

                            // 更新標籤元素的分類屬性
                            tagItem.setAttribute('data-category', toCategory);

                            // 呼叫移動函式 (不立即儲存，等待排序)
                            const success = await this._moveTagToCategory(tagName, tagValue, fromCategory, toCategory, tabName, false);

                            logger.debug(`[onAdd(root)] 移動結果: ${success}`);

                            if (!success) {
                                // 如果移動失敗，將標籤移回原位置
                                logger.warn(`[onAdd(root)] 移動失敗，回滾 DOM`);
                                evt.from.appendChild(tagItem);
                            } else {
                                // 移動成功，現在根據 DOM 順序重新排序並儲存

                                // 取得新的 DOM 順序
                                const newOrderKeys = [];
                                Array.from(evt.to.children).forEach(el => {
                                    if (el.classList.contains('tag_item')) {
                                        const name = el.getAttribute('data-name');
                                        if (name) newOrderKeys.push(name);
                                    }
                                });

                                // 重構 data 物件
                                const tempObj = { ...data };
                                for (const key in data) delete data[key];

                                newOrderKeys.forEach(key => {
                                    if (Object.prototype.hasOwnProperty.call(tempObj, key)) {
                                        data[key] = tempObj[key];
                                    }
                                });

                                // 確保沒有遺漏
                                for (const key in tempObj) {
                                    if (!Object.prototype.hasOwnProperty.call(data, key)) {
                                        data[key] = tempObj[key];
                                    }
                                }

                                // 儲存排序後的資料
                                await this._saveTagOrder(data, tabName, toCategory);

                                // 顯示成功提示
                                logger.debug(`[標籤移動(root)] 成功並排序 | 標籤: ${tagName} | 到: ${toCategory}`);
                                app.extensionManager.toast.add({
                                    severity: "success",
                                    summary: "移動成功",
                                    detail: `標籤 "${tagName}" 已移動到 "${toCategory}"`,
                                    life: 2000
                                });
                            }
                        }
                    });
                    this.sortables.push(tagSortable);
                }
            }

            return container;
        }
    }

    /**
     * 為二級分類建立手風琴元素
     */
    static _createAccordionElement(key, value, level) {
        const accordion = document.createElement('div');
        accordion.className = 'tag_accordion';

        accordion.setAttribute('data-category', key);

        const header = document.createElement('div');
        header.className = 'tag_accordion_header';

        const headerTitle = document.createElement('div');
        headerTitle.className = 'tag_accordion_title';
        headerTitle.textContent = key;

        const headerIcon = document.createElement('div');
        headerIcon.className = 'tag_accordion_icon';

        // 建立圖示元素
        const arrowIconSpan = document.createElement('span');
        arrowIconSpan.className = 'pi pi-chevron-down accordion_arrow_icon';
        headerIcon.appendChild(arrowIconSpan);

        header.appendChild(headerTitle);
        header.appendChild(headerIcon);

        const content = document.createElement('div');
        content.className = 'tag_accordion_content';

        // 遞迴建立子內容
        const childContent = this._createInnerAccordion(data, (parseInt(level) + 1).toString(), tabName, categoryName);
        accordion.appendChild(childContent);

        // 新增手風琴切換事件，包含關閉其他手風琴的邏輯
        const accordionCleanup = EventManager.addDOMListener(header, 'click', (e) => {
            e.stopPropagation();
            // 取得目前標籤頁下的所有手風琴
            const parentTab = header.closest('.popup_tab_content');
            if (parentTab) {
                if (!header.classList.contains('active')) {
                    const otherAccordions = parentTab.querySelectorAll('.tag_accordion_header.active');
                    otherAccordions.forEach(otherHeader => {
                        if (otherHeader !== header) {
                            otherHeader.classList.remove('active');
                            const otherContent = otherHeader.nextElementSibling;
                            if (otherContent && otherContent.classList.contains('active')) {
                                otherContent.classList.remove('active');
                            }
                            const otherIcon = otherHeader.querySelector('.accordion_arrow_icon');
                            if (otherIcon) {
                                otherIcon.classList.add('rotate-180');
                            }
                        }
                    });
                }
            }
            // 切換目前手風琴狀態
            header.classList.toggle('active');
            content.classList.toggle('active');
            // 圖示旋轉
            const toggleArrowIcon = headerIcon.querySelector('.accordion_arrow_icon');
            if (toggleArrowIcon) {
                if (header.classList.contains('active')) {
                    toggleArrowIcon.classList.add('rotate-180');
                } else {
                    toggleArrowIcon.classList.remove('rotate-180');
                }
            }
        });
        this.eventCleanups.push(accordionCleanup);

        accordion.appendChild(header);
        accordion.appendChild(content);

        // 預設展開第一個手風琴（根據父元素的位置）
        if (accordion.parentElement && accordion.parentElement.firstChild === accordion) {
            header.classList.add('active');
            content.classList.add('active');
        }

        return accordion;
    }

    /**
     * 為二級分類建立內容
     * @param {Object} data 資料物件
     * @param {string} level 層級
     * @param {string} tabName 標籤頁名稱（用於恢復狀態）
     */
    static _createInnerAccordion(data, level, tabName = null, categoryName = null) {
        const container = document.createElement('div');
        container.className = 'tag_category_container';
        container.style.flex = '1';
        container.style.overflow = 'visible'; // 移除捲軸，讓父容器處理
        container.style.minHeight = '0'; // 允許flex收縮

        // 跟蹤是否為第一個手風琴
        let isFirstAccordion = true;

        for (const [key, value] of Object.entries(data)) {
            // 如果值是物件，建立新的手風琴
            if (typeof value === 'object' && value !== null) {
                const accordion = document.createElement('div');
                accordion.className = 'tag_accordion';
                accordion.setAttribute('data-category', key);
                const header = document.createElement('div');
                header.className = 'tag_accordion_header';

                const headerTitle = document.createElement('div');
                headerTitle.className = 'tag_accordion_title';
                headerTitle.textContent = key;

                const headerIcon = document.createElement('div');
                headerIcon.className = 'tag_accordion_icon';

                // 新增加號圖示（建立新標籤）- 收藏頁面不顯示
                if (tabName !== 'favorites') {
                    const addIconSpan = document.createElement('span');
                    addIconSpan.className = 'pi pi-plus accordion_add_icon';
                    addIconSpan.title = '在此分類下建立新標籤';
                    headerIcon.appendChild(addIconSpan);

                    // 新增加號圖示點選事件
                    const addIconCleanup = EventManager.addDOMListener(addIconSpan, 'click', (e) => {
                        e.stopPropagation(); // 阻止事件冒泡，避免觸發手風琴展開/收起
                        this._handleAddTag(key, categoryName || key, addIconSpan);
                    });
                    this.eventCleanups.push(addIconCleanup);
                }

                // 新增箭頭圖示
                const arrowIconSpan = document.createElement('span');
                arrowIconSpan.className = 'pi pi-chevron-down accordion_arrow_icon';
                headerIcon.appendChild(arrowIconSpan);

                header.appendChild(headerTitle);
                header.appendChild(headerIcon);

                // 新增右鍵選單事件（收藏頁面不顯示）
                if (tabName !== 'favorites') {
                    const headerContextMenuCleanup = EventManager.addDOMListener(header, 'contextmenu', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        this._showCategoryContextMenu(e, key, false, tabName);
                    });
                    this.eventCleanups.push(headerContextMenuCleanup);
                }

                // 新增拖拽時自動展開功能
                let hoverTimer = null;
                const dragOverCleanup = EventManager.addDOMListener(header, 'dragover', (e) => {
                    e.preventDefault(); // 必須阻止預設行為才能響應 drop/dragover
                    // 檢查是否有正在拖拽的標籤
                    const draggingTag = document.querySelector('.tag_item.tag-dragging');
                    if (draggingTag && !header.classList.contains('active')) {
                        if (!hoverTimer) {
                            hoverTimer = setTimeout(() => {
                                logger.debug(`[AutoExpand] 拖拽懸停自動展開: ${key}`);
                                header.click();
                                hoverTimer = null;
                            }, 500); // 500ms 延遲
                        }
                    }
                });

                const dragLeaveCleanup = EventManager.addDOMListener(header, 'dragleave', () => {
                    if (hoverTimer) {
                        clearTimeout(hoverTimer);
                        hoverTimer = null;
                    }
                });
                // 還要處理 drop 事件，防止計時器殘留
                const dropCleanup = EventManager.addDOMListener(header, 'drop', () => {
                    if (hoverTimer) {
                        clearTimeout(hoverTimer);
                        hoverTimer = null;
                    }
                });

                this.eventCleanups.push(dragOverCleanup, dragLeaveCleanup, dropCleanup);

                const content = document.createElement('div');
                content.className = 'tag_accordion_content';

                // 遞迴建立子內容
                // 傳遞目前手風琴的分類名稱（key）作為 categoryName，而不是父分類名稱
                // 這樣每個容器的 data-sortable-category 才能正確標識其所屬分類
                const childContent = this._createInnerAccordion(value, (parseInt(level) + 1).toString(), tabName, key);
                childContent.style.flex = '1'; // 讓子內容佔滿可用空間
                childContent.style.minHeight = '0'; // 允許flex收縮
                content.appendChild(childContent);

                // 根據儲存的狀態或預設行為確定是否展開
                let shouldExpand;
                const accordionState = this.getAccordionState();

                if (tabName === 'favorites') {
                    // 收藏頁特殊處理：預設展開目前CSV對應的分類
                    // 取得目前CSV檔名（無副檔名）
                    let currentCsvName = this.currentCsvFile || "";
                    currentCsvName = currentCsvName.replace(/\.(csv|json|yaml|yml)$/i, '');

                    // 檢查目前key是否匹配目前CSV (key就是分類名)
                    const isCurrentCsv = key === currentCsvName;

                    // 檢查是否存在匹配的分類
                    const hasCurrentCsv = Object.keys(data).includes(currentCsvName);

                    // 如果目前Key匹配目前CSV，展開
                    // 或者如果沒有對應的CSV分類，且這是第一個，展開
                    shouldExpand = isCurrentCsv || (!hasCurrentCsv && isFirstAccordion);

                    // console.log(`[AutoExpand] Key: ${key}, Current: ${currentCsvName}, Match: ${isCurrentCsv}, HasCurrent: ${hasCurrentCsv}, Should: ${shouldExpand}`);
                } else {
                    // 普通頁邏輯：優先使用儲存狀態，否則預設展開第一個
                    shouldExpand = tabName && accordionState[tabName]?.[key] !== undefined
                        ? accordionState[tabName][key]
                        : isFirstAccordion;
                }

                if (shouldExpand) {
                    header.classList.add('active');
                    content.classList.add('active');
                    const firstArrowIcon = headerIcon.querySelector('.pi.pi-chevron-down');
                    if (firstArrowIcon) {
                        firstArrowIcon.classList.add('rotate-180');
                    }
                    if (!tabName || !accordionState[tabName]?.[key]) {
                        // 只有在使用預設行為時才更新標誌
                        isFirstAccordion = false;
                    }
                }

                // 新增手風琴切換事件，包含關閉同級其他手風琴的邏輯
                const accordionCleanup = EventManager.addDOMListener(header, 'click', (e) => {
                    e.stopPropagation();

                    // 取得目前手風琴的父容器（而不是整個標籤頁）
                    const parentContainer = accordion.parentElement;
                    const parentTab = header.closest('.popup_tab_content');

                    if (parentContainer) {
                        if (!header.classList.contains('active')) {
                            // 只查詢同一父容器內的直接子手風琴（同級手風琴），而不是所有層級
                            const siblingAccordions = parentContainer.querySelectorAll(':scope > .tag_accordion > .tag_accordion_header.active');
                            siblingAccordions.forEach(otherHeader => {
                                if (otherHeader !== header) {
                                    const otherContent = otherHeader.nextElementSibling;
                                    const otherHeaderIcon = otherHeader.querySelector('.tag_accordion_icon');
                                    // 使用優化的切換方法關閉同級其他手風琴
                                    if (otherHeader.classList.contains('active')) {
                                        this._toggleAccordion(otherHeader, otherContent, otherHeaderIcon);
                                        // 儲存關閉狀態
                                        const otherAccordion = otherHeader.closest('.tag_accordion');
                                        const otherAccordionCategory = otherAccordion?.getAttribute('data-category');
                                        const tabName = parentTab?.getAttribute('data-category');
                                        if (tabName && otherAccordionCategory) {
                                            this.setAccordionState(tabName, otherAccordionCategory, false);
                                        }
                                    }
                                }
                            });
                        }
                    }
                    // 使用優化的切換方法切換目前手風琴
                    this._toggleAccordion(header, content, headerIcon);

                    // 儲存目前手風琴狀態
                    const accordionCategory = accordion.getAttribute('data-category');
                    const tabName = parentTab?.getAttribute('data-category');
                    if (tabName && accordionCategory) {
                        const isExpanded = header.classList.contains('active');
                        this.setAccordionState(tabName, accordionCategory, isExpanded);
                    }
                });

                this.eventCleanups.push(accordionCleanup);

                accordion.appendChild(header);
                accordion.appendChild(content);
                container.appendChild(accordion);
            } else if (typeof value === 'string') {
                // 如果值是字串，建立標籤項
                const tagItem = this._createTagElement(key, value, categoryName);
                container.appendChild(tagItem);
            }
        }

        // ---在手風琴列表末尾新增"新建子分類"按鈕（僅限 level='1'，即第一級手風琴）---
        if (level === '1' && tabName !== 'favorites') {
            const addSubCategoryBtn = document.createElement('div');
            addSubCategoryBtn.className = 'add_subcategory_button';
            addSubCategoryBtn.title = '新建子分類';

            const addSubCategoryIcon = document.createElement('span');
            addSubCategoryIcon.className = 'pi pi-plus';
            addSubCategoryBtn.appendChild(addSubCategoryIcon);

            const addSubCategoryClickCleanup = EventManager.addDOMListener(addSubCategoryBtn, 'click', (e) => {
                e.stopPropagation();
                this._handleAddCategory(addSubCategoryBtn, tabName, null, null, data, categoryName);
            });
            this.eventCleanups.push(addSubCategoryClickCleanup);
            container.appendChild(addSubCategoryBtn);
        }

        // 初始化拖拽排序（如果有 Sortable）
        // 分別處理手風琴排序和標籤排序，避免拖拽標籤時誤觸發手風琴排序
        if (this.Sortable) {
            // 檢測容器內容型別（只檢測直接子元素）
            const hasAccordions = container.querySelector(':scope > .tag_accordion') !== null;
            const hasTags = container.querySelector(':scope > .tag_item') !== null;

            // 手風琴排序：只有手風琴頭部可以觸發，且只排序手風琴元素
            if (hasAccordions) {
                const accordionSortable = new this.Sortable(container, {
                    group: { name: 'accordions', pull: false, put: false }, // 獨立分組，不與標籤混排
                    animation: 150,
                    ghostClass: 'tag-ghost',
                    handle: '.tag_accordion_header', // 只有手風琴頭部可以拖拽
                    draggable: '.tag_accordion', // 只排序手風琴元素
                    delay: 50,
                    onEnd: async (evt) => {
                        const { oldIndex, newIndex } = evt;
                        if (oldIndex === newIndex) return;

                        // 取得新順序（只處理手風琴）
                        const newOrderKeys = [];
                        Array.from(container.children).forEach(el => {
                            if (el.classList.contains('tag_accordion')) {
                                const cat = el.getAttribute('data-category');
                                if (cat) newOrderKeys.push(cat);
                            }
                        });

                        // 重構 data 物件
                        const tempObj = { ...data };
                        for (const key in data) delete data[key];

                        newOrderKeys.forEach(key => {
                            if (Object.prototype.hasOwnProperty.call(tempObj, key)) {
                                data[key] = tempObj[key];
                            }
                        });

                        // 保留未在DOM中的資料
                        for (const key in tempObj) {
                            if (!Object.prototype.hasOwnProperty.call(data, key)) {
                                data[key] = tempObj[key];
                            }
                        }

                        // 儲存排序
                        await this._saveTagOrder(data, tabName, categoryName);
                    }
                });
                this.sortables.push(accordionSortable);
            }


            // 標籤排序（支援跨分類拖拽）
            // 始終初始化標籤 Sortable，確保空分類或只有子分類的容器也能接收標籤
            if (true) {
                // 為容器新增分類標識，用於跨分類拖拽時識別
                container.setAttribute('data-sortable-category', categoryName || tabName);
                // 確保容器有最小高度，以便空容器也能因 drop-zone 樣式而被看到
                container.style.minHeight = '10px';

                const tagSortable = new this.Sortable(container, {
                    group: {
                        name: 'tags',
                        pull: true,
                        put: function (to) {
                            // 如果目標容器包含手風琴（由 .tag_accordion 子元素判斷），則不允許放入標籤
                            // 標籤只能放入最底層的分類容器（即手風琴的內容區域）
                            return to.el.querySelector(':scope > .tag_accordion') === null;
                        }
                    }, // 允許跨分類拖拽
                    animation: 150,
                    ghostClass: 'tag-ghost',
                    draggable: '.tag_item',
                    delay: 50,
                    onStart: function (evt) {
                        evt.item.classList.add('tag-dragging');
                        // 高亮所有可放置的分類容器（僅限底層容器）
                        document.querySelectorAll('[data-sortable-category]').forEach(el => {
                            if (el !== evt.from && !el.querySelector(':scope > .tag_accordion')) {
                                el.classList.add('tag-drop-zone');
                            }
                        });
                    },
                    onEnd: async (evt) => {
                        evt.item.classList.remove('tag-dragging');
                        // 移除高亮
                        document.querySelectorAll('.tag-drop-zone').forEach(el => {
                            el.classList.remove('tag-drop-zone');
                        });

                        // 如果是跨分類移動，由 onAdd 處理
                        if (evt.from !== evt.to) return;

                        const { oldIndex, newIndex } = evt;
                        if (oldIndex === newIndex) return;

                        const newOrderKeys = [];
                        Array.from(container.children).forEach(el => {
                            if (el.classList.contains('tag_item')) {
                                const name = el.getAttribute('data-name');
                                if (name) newOrderKeys.push(name);
                            }
                        });

                        const tempObj = { ...data };
                        for (const key in data) delete data[key];

                        // 先新增排序後的標籤
                        newOrderKeys.forEach(key => {
                            if (Object.prototype.hasOwnProperty.call(tempObj, key)) {
                                data[key] = tempObj[key];
                            }
                        });

                        // 補回其他鍵（即該層級下的子分類）
                        for (const key in tempObj) {
                            if (!Object.prototype.hasOwnProperty.call(data, key)) {
                                data[key] = tempObj[key];
                            }
                        }

                        await this._saveTagOrder(data, tabName, categoryName);
                    },
                    onAdd: async (evt) => {
                        // 跨分類移動標籤
                        const tagItem = evt.item;
                        const tagName = tagItem.getAttribute('data-name');
                        const tagValue = tagItem.getAttribute('data-value');
                        const fromCategory = evt.from.getAttribute('data-sortable-category');
                        const toCategory = evt.to.getAttribute('data-sortable-category');

                        logger.debug(`[onAdd] 開始移動標籤: ${tagName}, 從: ${fromCategory}, 到: ${toCategory}`);

                        // 更新標籤元素的分類屬性
                        tagItem.setAttribute('data-category', toCategory);

                        // 呼叫移動函式 (不立即儲存，等待排序)
                        const success = await this._moveTagToCategory(tagName, tagValue, fromCategory, toCategory, tabName, false);

                        logger.debug(`[onAdd] 移動結果: ${success}`);

                        if (!success) {
                            // 如果移動失敗，將標籤移回原位置
                            logger.warn(`[onAdd] 移動失敗，回滾 DOM`);
                            evt.from.appendChild(tagItem);
                        } else {
                            // 移動成功，現在根據 DOM 順序重新排序並儲存

                            // 取得新的 DOM 順序
                            const newOrderKeys = [];
                            Array.from(evt.to.children).forEach(el => {
                                if (el.classList.contains('tag_item')) {
                                    const name = el.getAttribute('data-name');
                                    if (name) newOrderKeys.push(name);
                                }
                            });

                            // 重構 data 物件
                            const tempObj = { ...data };
                            for (const key in data) delete data[key];

                            // 先新增排序後的標籤
                            newOrderKeys.forEach(key => {
                                if (Object.prototype.hasOwnProperty.call(tempObj, key)) {
                                    data[key] = tempObj[key];
                                }
                            });

                            // 補回其他鍵（即該層級下的子分類/原本就在此處的子分類）
                            for (const key in tempObj) {
                                if (!Object.prototype.hasOwnProperty.call(data, key)) {
                                    data[key] = tempObj[key];
                                }
                            }


                            // 儲存排序後的資料
                            await this._saveTagOrder(data, tabName, toCategory);

                            // 顯示成功提示
                            logger.debug(`[標籤移動] 成功並排序 | 標籤: ${tagName} | 到: ${toCategory}`);
                            app.extensionManager.toast.add({
                                severity: "success",
                                summary: "移動成功",
                                detail: `標籤 "${tagName}" 已移動到 "${toCategory}"`,
                                life: 2000
                            });
                        }
                    }
                });
                this.sortables.push(tagSortable);
            }
        }

        return container;
    }

    /**
     * 儲存標籤排序
     * @param {Object} data 資料物件
     * @param {string} tabName 標籤頁名稱
     * @param {string} categoryName 分類名稱
     */
    static async _saveTagOrder(data, tabName, categoryName) {
        try {
            let success = false;
            const isFavorites = tabName === 'favorites' || categoryName === 'favorites';

            if (isFavorites) {
                // 儲存到 tags_user.json
                const userTagData = await ResourceManager.getUserTagData();
                if (!userTagData.favorites) {
                    userTagData.favorites = {};
                }
                userTagData.favorites = TagManager.favorites;

                success = await ResourceManager.saveUserTags(userTagData);
                if (success) {
                    logger.debug(`[標籤排序] 收藏排序已儲存`);
                    app.extensionManager.toast.add({
                        severity: "success",
                        summary: "排序儲存成功",
                        detail: "收藏標籤順序已更新",
                        life: 2000
                    });
                }
            } else {
                // 儲存到 CSV
                if (TagManager.currentCsvFile && TagManager.tagData) {
                    success = await ResourceManager.saveTagsCsv(TagManager.currentCsvFile, TagManager.tagData);
                    if (success) {
                        logger.debug(`[標籤排序] CSV排序已儲存 | 檔案: ${TagManager.currentCsvFile}`);
                        app.extensionManager.toast.add({
                            severity: "success",
                            summary: "排序儲存成功",
                            detail: "標籤檔案順序已更新",
                            life: 2000
                        });
                    }
                }
            }

            if (!success) {
                app.extensionManager.toast.add({
                    severity: "error",
                    summary: "儲存失敗",
                    detail: "排序未能儲存到伺服器",
                    life: 3000
                });
            }
        } catch (err) {
            logger.error(`[標籤排序] 儲存出錯: ${err.message}`);
        }
    }

    /**
     * 移動標籤到新分類
     * @param {string} tagName 標籤名稱
     * @param {string} tagValue 標籤值
     * @param {string} fromCategory 原分類名
     * @param {string} toCategory 目標分類名
     * @param {string} tabName 標籤頁名稱
     */
    static async _moveTagToCategory(tagName, tagValue, fromCategory, toCategory, tabName, shouldSave = true) {
        try {
            // 收藏頁不支援跨分類移動
            if (tabName === 'favorites' || fromCategory === 'favorites' || toCategory === 'favorites') {
                logger.debug('[標籤移動] 收藏頁標籤不支援跨分類移動');
                return false;
            }

            // 如果源分類和目標分類相同，不處理
            if (fromCategory === toCategory) {
                return false;
            }

            const filename = this.currentCsvFile;
            if (!filename || !TagManager.tagData) {
                logger.error('[標籤移動] 無法取得目前CSV檔案或標籤資料');
                return false;
            }

            // 取得源分類和目標分類
            const sourceCategory = TagManager._findCategoryRecursively(TagManager.tagData, fromCategory);
            const targetCategory = TagManager._findCategoryRecursively(TagManager.tagData, toCategory);

            if (!sourceCategory) {
                logger.error(`[標籤移動] 找不到源分類: ${fromCategory}`);
                return false;
            }

            if (!targetCategory) {
                logger.error(`[標籤移動] 找不到目標分類: ${toCategory}`);
                return false;
            }

            // 檢查目標分類是否已存在同名標籤
            if (targetCategory.hasOwnProperty(tagName)) {
                app.extensionManager.toast.add({
                    severity: "warn",
                    summary: "移動失敗",
                    detail: `目標分類中已存在同名標籤 "${tagName}"`,
                    life: 3000
                });
                return false;
            }

            // 從源分類刪除標籤
            delete sourceCategory[tagName];

            // 新增到目標分類
            targetCategory[tagName] = tagValue;

            if (!shouldSave) {
                return true;
            }

            // 儲存到 CSV
            const success = await ResourceManager.saveTagsCsv(filename, TagManager.tagData);

            if (success) {
                logger.debug(`[標籤移動] 成功 | 標籤: ${tagName} | 從: ${fromCategory} | 到: ${toCategory}`);
                app.extensionManager.toast.add({
                    severity: "success",
                    summary: "移動成功",
                    detail: `標籤 "${tagName}" 已移動到 "${toCategory}"`,
                    life: 2000
                });
                return true;
            } else {
                // 回滾操作
                targetCategory[tagName] && delete targetCategory[tagName];
                sourceCategory[tagName] = tagValue;

                app.extensionManager.toast.add({
                    severity: "error",
                    summary: "移動失敗",
                    detail: "儲存到伺服器失敗",
                    life: 3000
                });
                return false;
            }
        } catch (err) {
            logger.error(`[標籤移動] 出錯: ${err.message}`);
            app.extensionManager.toast.add({
                severity: "error",
                summary: "移動失敗",
                detail: err.message,
                life: 3000
            });
            return false;
        }
    }

    /**
     * 檢查標籤是否已收藏
     */
    static _isTagFavorited(tagValue, category = null) {
        if (!this.favorites) return false;

        // 如果提供了分類，優先檢查該分類
        if (category) {
            // 標準化分類名稱（去除副檔名）
            const normalize = (name) => name.replace(/\.(csv|json|yaml|yml)$/i, '');
            const targetCat = normalize(category);

            // 檢查直接匹配
            if (this.favorites[targetCat]) {
                return Object.values(this.favorites[targetCat]).includes(tagValue);
            }

            // 如果沒找到直接匹配的Key，可能需要遍歷Keys進行模糊匹配?
            // 目前假設 Keys 都是已標準化。
            // 但如果 favorites 還是舊結構（平鋪），直接檢查 values
            const isOldStructure = Object.values(this.favorites).some(v => typeof v !== 'object');
            if (isOldStructure) {
                // 舊結構忽略 category
                return Object.values(this.favorites).includes(tagValue);
            }

            return false;
        }

        // 如果沒有提供分類（比如全域性搜尋），則遞迴檢查
        // 遞迴查詢值
        const checkRecursive = (obj) => {
            if (typeof obj !== 'object' || obj === null) return false;

            for (const value of Object.values(obj)) {
                if (typeof value === 'object' && value !== null) {
                    if (checkRecursive(value)) return true;
                } else if (value === tagValue) {
                    return true;
                }
            }
            return false;
        };

        return checkRecursive(this.favorites);
    }

    /**
     * 建立標籤元素
     */
    static _createTagElement(tagName, tagValue, categoryName = null) {
        const tagItem = document.createElement('div');
        tagItem.className = 'tag_item';
        tagItem.setAttribute('data-name', tagName);
        tagItem.setAttribute('data-value', tagValue);
        if (categoryName) {
            tagItem.setAttribute('data-category', categoryName);
        }

        // 檢查標籤是否已使用
        if (this.isTagUsed(tagValue, this.currentNodeId, this.currentInputId)) {
            tagItem.classList.add('used');
            this.usedTags.set(tagValue, tagItem);
        }

        const tagText = document.createElement('span');
        tagText.className = 'tag_item_text';

        // 檢查是否已收藏 (考慮分類)
        // 如果是收藏頁，TagElement的 categoryName 本身就是 SourceCategory
        // 如果是常規頁，categoryName 就是 SourceCategory

        // 注意：categoryName 在這裡通常是檔名，比如 "foo.csv" 或 "foo"
        // 我們後端/快取的 key 通常是去掉了副檔名的。
        // _isTagFavorited 內部會嘗試處理，但最好我們傳進去的是原始 categoryName，在內部處理。
        const isFavorited = this._isTagFavorited(tagValue, categoryName);
        tagText.textContent = isFavorited ? `⭐️ ${tagName}` : tagName;

        tagItem.appendChild(tagText);

        // 新增滑鼠事件監聽
        const mouseEnterCleanup = EventManager.addDOMListener(tagItem, 'mouseenter', () => {
            this._showTooltip(tagItem, tagValue);
        });

        const mouseLeaveCleanup = EventManager.addDOMListener(tagItem, 'mouseleave', () => {
            this._hideTooltip();
        });

        // 新增點選事件
        const tagClickCleanup = EventManager.addDOMListener(tagItem, 'click', (e) => {
            // 先隱藏tooltip
            this._hideTooltip();
            this.handleTagClick(tagItem, tagName, tagValue, e);
            // 移除後，重新載入已插入標籤
            setTimeout(() => {
                // 重新載入已插入標籤頁
                const insertedTabContent = document.querySelector('.popup_tab_content[data-category="已插入"]');
                if (insertedTabContent && insertedTabContent.classList.contains('active')) {
                    this._loadInsertedTagsContent(insertedTabContent);
                }
                // 更新所有標籤頁中的標籤狀態
                this.updateAllTagsState(this.currentNodeId, this.currentInputId);
                // 如果目前在搜尋狀態，也要更新搜尋結果中的標籤狀態
                const searchResultList = document.querySelector('.tag_search_result_list');
                if (searchResultList) {
                    this.refreshSearchResultsState();
                }
            }, 0);
        });

        // 新增右鍵選單
        const contextMenuCleanup = EventManager.addDOMListener(tagItem, 'contextmenu', (e) => {
            e.preventDefault();
            this._showContextMenu(e, tagValue, tagName, categoryName);
        });

        this.eventCleanups.push(mouseEnterCleanup, mouseLeaveCleanup, tagClickCleanup, contextMenuCleanup);



        return tagItem;
    }

    /**
     * 顯示右鍵選單
     */
    static _showContextMenu(e, tagValue, tagName, category = null) {
        // 檢查是否已收藏 (使用傳入的 category)
        const isFavorited = this._isTagFavorited(tagValue, category);

        // 查詢觸發右鍵的標籤元素
        const tagItem = e.target.closest('.tag_item') || e.currentTarget;

        // ---為收藏標籤提供簡化選單---
        // 收藏標籤（⭐️）是引用型別，不應該被編輯或刪除，只能取消收藏
        const menuItems = isFavorited ? [
            // 收藏標籤：僅顯示取消收藏選項
            {
                label: '取消收藏',
                icon: 'pi-minus-circle',
                onClick: async () => {
                    // 使用CSV檔名作為分類名
                    let targetCategory = this.currentCsvFile || "預設";
                    targetCategory = targetCategory.replace(/\.(csv|json|yaml|yml)$/i, '');

                    const success = await ResourceManager.removeFavorite(tagValue, targetCategory);
                    if (success) {
                        // 移除本地快取 (favorites 是巢狀物件 {category: {name: value}})
                        if (this.favorites && this.favorites[targetCategory]) {
                            const catData = this.favorites[targetCategory];
                            for (const key in catData) {
                                if (catData[key] === tagValue) {
                                    delete catData[key];
                                    break;
                                }
                            }
                        }

                        // 更新UI狀態
                        this.updateTagFavoriteState(tagValue, false);

                        // 如果目前在收藏頁，重新整理收藏頁
                        const activeTab = document.querySelector('.popup_tab.active');
                        if (activeTab && activeTab.getAttribute('data-category') === 'favorites') {
                            const content = document.querySelector('.popup_tab_content.active');
                            if (content) {
                                content.removeAttribute('data-loaded');
                                this._loadCategoryContent(content, this.favorites, 'favorites');
                            }
                        }
                    }
                }
            }
        ] : [
            // 常規標籤：顯示完整選單選項
            {
                label: '收藏標籤',
                icon: 'pi-star',
                onClick: async () => {
                    // 使用CSV檔名作為分類名
                    let targetCategory = this.currentCsvFile || "預設";
                    targetCategory = targetCategory.replace(/\.(csv|json|yaml|yml)$/i, '');

                    const success = await ResourceManager.addFavorite(tagValue, tagName, targetCategory);
                    if (success) {
                        if (!this.favorites) this.favorites = {};

                        // 新增到本地快取
                        if (!this.favorites[targetCategory]) {
                            this.favorites[targetCategory] = {};
                        }
                        this.favorites[targetCategory][tagName] = tagValue;

                        // 更新UI狀態
                        this.updateTagFavoriteState(tagValue, true);

                        // 立即重新整理收藏頁（如果在）
                        const activeTab = document.querySelector('.popup_tab.active');
                        if (activeTab && activeTab.getAttribute('data-category') === 'favorites') {
                            const content = document.querySelector('.popup_tab_content.active');
                            if (content) {
                                // 強制移除 data-loaded 屬性
                                content.removeAttribute('data-loaded');
                                this._loadCategoryContent(content, this.favorites, 'favorites');
                            }
                        }
                    }
                }
            },
            {
                label: '編輯標籤',
                icon: 'pi-pencil',
                onClick: () => {
                    // 使用識別出的 tagItem 執行編輯
                    this._handleEditTag(tagItem, tagName, tagValue, category);
                }
            },
            {
                separator: true
            },
            {
                label: '刪除標籤',
                icon: 'pi-trash',
                danger: true,
                onClick: () => {
                    // 使用識別出的 tagItem 執行刪除
                    this._handleDeleteTag(tagItem, tagName, tagValue);
                }
            }
        ];

        showContextMenu({
            x: e.clientX,
            y: e.clientY,
            items: menuItems
        });
    }

    /**
     * 處理新增新分類
     * @param {HTMLElement} triggerElement 觸發元素（按鈕）
     * @param {string|null} parentTabName 父 Tab 名稱（如果是新增子分類）
     * @param {HTMLElement|null} tabsContainer Tab 容器（如果是新增頂級分類）
     * @param {HTMLElement|null} tabContentsContainer Tab 內容容器（如果是新增頂級分類）
     * @param {Object} data 目前資料物件
     * @param {string|null} parentCategory 父分類名稱（如果是新增子分類）
     */
    static _handleAddCategory(triggerElement, parentTabName, tabsContainer, tabContentsContainer, data, parentCategory = null) {
        const isTopLevel = parentTabName === null; // 是否建立頂級分類（Tab）

        // 建立表單內容渲染函式
        const renderForm = (container) => {
            container.style.display = 'flex';
            container.style.flexDirection = 'column';
            container.style.gap = '16px';
            container.style.minWidth = '250px';

            // 分類名輸入組 - 使用浮動標籤樣式
            const nameGroup = document.createElement('div');
            nameGroup.className = 'settings-form-group';

            const nameFloatContainer = document.createElement('div');
            nameFloatContainer.className = 'float-label-container';

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'p-inputtext p-component';
            nameInput.placeholder = ' ';

            const nameLabel = document.createElement('label');
            nameLabel.textContent = '分類名稱';

            nameFloatContainer.appendChild(nameInput);
            nameFloatContainer.appendChild(nameLabel);
            nameGroup.appendChild(nameFloatContainer);
            container.appendChild(nameGroup);

            // 返回引用以便取得值
            return { nameInput };
        };

        let inputs = {};

        createConfirmPopup({
            target: triggerElement,
            message: isTopLevel ? '建立新的標籤頁分類' : `在 "${parentTabName}" 下建立子分類`,
            icon: 'pi-plus',
            position: 'top',
            confirmLabel: '建立',
            renderFormContent: (container) => {
                inputs = renderForm(container);
            },
            onConfirm: async () => {
                const categoryName = inputs.nameInput.value.trim();

                if (!categoryName) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "輸入無效",
                        detail: "分類名稱不能為空",
                        life: 3000
                    });
                    throw new Error("Validation failed");
                }

                // 檢查分類名是否已存在
                const targetData = isTopLevel ? TagManager.tagData : data;
                if (targetData && targetData.hasOwnProperty(categoryName)) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "建立失敗",
                        detail: `分類 "${categoryName}" 已存在`,
                        life: 3000
                    });
                    throw new Error("Category already exists");
                }

                // 儲存新分類
                await this._saveNewCategory(categoryName, isTopLevel, parentTabName, parentCategory);
            }
        });
    }

    /**
     * 儲存新分類到 CSV
     * @param {string} categoryName 分類名稱
     * @param {boolean} isTopLevel 是否為頂級分類
     * @param {string|null} parentTabName 父 Tab 名稱
     * @param {string|null} parentCategory 父分類名稱
     */
    static async _saveNewCategory(categoryName, isTopLevel, parentTabName, parentCategory) {
        try {
            // 使用 loadTagsCsv 載入目前 CSV 檔案的最新資料
            const filename = this.currentCsvFile || await ResourceManager.getSelectedTagFile();
            if (!filename) {
                throw new Error("無法確定目前 CSV 檔案");
            }

            const data = await ResourceManager.loadTagsCsv(filename);
            if (!data) {
                throw new Error("載入標籤資料失敗");
            }

            // 確定目標位置並新增新分類
            if (isTopLevel) {
                // 檢查頂級分類是否已存在
                if (data.hasOwnProperty(categoryName)) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "分類已存在",
                        detail: `分類 "${categoryName}" 已存在`,
                        life: 3000
                    });
                    throw new Error("Category already exists");
                }
                // 新增頂級分類（空分類需要有一個佔位標籤才能儲存）
                data[categoryName] = { "__placeholder__": "__empty__" };
            } else {
                // 查詢父分類
                const parentData = this._findCategoryRecursively(data, parentTabName);
                if (!parentData) {
                    throw new Error(`找不到父分類: ${parentTabName}`);
                }
                // 檢查子分類是否已存在
                if (parentData.hasOwnProperty(categoryName)) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "分類已存在",
                        detail: `分類 "${categoryName}" 已存在於 "${parentTabName}" 下`,
                        life: 3000
                    });
                    throw new Error("Category already exists");
                }
                // 新增子分類（空分類需要有一個佔位標籤才能儲存）
                parentData[categoryName] = { "__placeholder__": "__empty__" };
            }

            // 儲存到 CSV 檔案
            await ResourceManager.saveTagsCsv(filename, data);

            // 重新載入 CSV 資料以重新整理快取
            const newData = await ResourceManager.loadTagsCsv(filename);

            // 更新靜態資料引用
            TagManager.tagData = newData;

            // 實時重新整理 UI
            if (isTopLevel) {
                // 頂級分類：在 Tab 欄中新增新 Tab（在"新增分類"按鈕之前）
                const tabs = document.querySelector('.popup_tabs');
                const tabContents = document.querySelector('.tag_category_container');
                const addCategoryBtn = tabs?.querySelector('.add_category_tab');

                if (tabs && tabContents && addCategoryBtn) {
                    // 建立新 Tab
                    const tab = document.createElement('div');
                    tab.className = 'popup_tab';
                    tab.textContent = categoryName;
                    tab.setAttribute('data-category', categoryName);

                    // 建立內容區域
                    const content = document.createElement('div');
                    content.className = 'popup_tab_content';
                    content.setAttribute('data-category', categoryName);
                    content.style.flex = '1';
                    content.style.display = 'none';

                    // 新增 Tab 點選事件
                    const tabClickCleanup = EventManager.addDOMListener(tab, 'click', () => {
                        // 取消所有 Tab 啟用狀態
                        tabs.querySelectorAll('.popup_tab').forEach(t => t.classList.remove('active'));
                        tabContents.querySelectorAll('.popup_tab_content').forEach(c => {
                            c.classList.remove('active');
                            c.style.display = 'none';
                        });

                        // 啟用目前 Tab
                        tab.classList.add('active');
                        content.classList.add('active');
                        content.style.display = 'block';

                        // 記憶目前選擇的標籤頁
                        TagManager.setLastActiveTab(categoryName);

                        // 懶載入內容
                        if (content.getAttribute('data-loaded') !== 'true') {
                            this._loadCategoryContent(content, newData[categoryName], categoryName);
                            content.setAttribute('data-loaded', 'true');
                        }
                    });
                    this.eventCleanups.push(tabClickCleanup);

                    // 在"新增分類"按鈕之前插入新 Tab
                    tabs.insertBefore(tab, addCategoryBtn);
                    tabContents.appendChild(content);

                    // 自動啟用新建立的分類
                    tab.click();
                }
            } else {
                // 子分類：重新整理目前 Tab 的內容
                const activeTab = document.querySelector('.popup_tab.active');
                const content = document.querySelector('.popup_tab_content.active');
                if (activeTab && content) {
                    const cat = activeTab.getAttribute('data-category');
                    content.innerHTML = '';
                    content.removeAttribute('data-loaded');
                    this._loadCategoryContent(content, newData[cat], cat);
                }
            }

            app.extensionManager.toast.add({
                severity: "success",
                summary: "建立成功",
                detail: `分類 "${categoryName}" 已建立`,
                life: 3000
            });

        } catch (error) {
            if (error.message !== "Validation failed" && error.message !== "Category already exists") {
                logger.error(`建立分類失敗: ${error.message}`);
                app.extensionManager.toast.add({
                    severity: "error",
                    summary: "建立失敗",
                    detail: error.message,
                    life: 3000
                });
            }
        }
    }

    /**
     * 顯示分類右鍵選單
     * @param {Event} e 滑鼠事件
     * @param {string} categoryName 分類名稱
     * @param {boolean} isTopLevel 是否為頂級分類
     * @param {string|null} parentCategory 父分類名稱（對於手風琴）
     */
    static _showCategoryContextMenu(e, categoryName, isTopLevel, parentCategory = null) {
        // 特殊分類不允許修改或刪除
        const specialCategories = ['⭐️', 'favorites', '已插入', '標籤'];
        if (specialCategories.includes(categoryName)) {
            return;
        }

        // 儲存觸發元素以便後續使用
        const targetElement = e.target.closest('.popup_tab') || e.target.closest('.tag_accordion_header') || e.target;

        const menuItems = [
            {
                label: '修改名稱',
                icon: 'pi-pencil',
                onClick: () => {
                    // 從 DOM 取得最新的分類名稱
                    const currentName = isTopLevel
                        ? targetElement.getAttribute('data-category') || targetElement.textContent.trim()
                        : targetElement.closest('.tag_accordion')?.getAttribute('data-category') || categoryName;
                    this._handleEditCategory(targetElement, currentName, isTopLevel, parentCategory);
                }
            },
            {
                separator: true
            },
            {
                label: '刪除分類',
                icon: 'pi-trash',
                danger: true,
                onClick: () => {
                    // 從 DOM 取得最新的分類名稱
                    const currentName = isTopLevel
                        ? targetElement.getAttribute('data-category') || targetElement.textContent.trim()
                        : targetElement.closest('.tag_accordion')?.getAttribute('data-category') || categoryName;
                    this._handleDeleteCategory(targetElement, currentName, isTopLevel, parentCategory);
                }
            }
        ];

        showContextMenu({
            x: e.clientX,
            y: e.clientY,
            items: menuItems
        });
    }

    /**
     * 處理編輯分類名稱
     * @param {HTMLElement} target 觸發元素
     * @param {string} oldName 原分類名稱
     * @param {boolean} isTopLevel 是否為頂級分類
     * @param {string|null} parentCategory 父分類名稱
     */
    static _handleEditCategory(target, oldName, isTopLevel, parentCategory) {
        // 建立表單內容渲染函式
        const renderForm = (container) => {
            container.style.display = 'flex';
            container.style.flexDirection = 'column';
            container.style.gap = '16px';
            container.style.minWidth = '250px';

            const nameGroup = document.createElement('div');
            nameGroup.className = 'settings-form-group';

            const nameFloatContainer = document.createElement('div');
            nameFloatContainer.className = 'float-label-container';

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'p-inputtext p-component';
            nameInput.placeholder = ' ';
            nameInput.value = oldName;

            const nameLabel = document.createElement('label');
            nameLabel.textContent = '分類名稱';

            nameFloatContainer.appendChild(nameInput);
            nameFloatContainer.appendChild(nameLabel);
            nameGroup.appendChild(nameFloatContainer);
            container.appendChild(nameGroup);

            // 自動聚焦並選取文字
            setTimeout(() => {
                nameInput.focus();
                nameInput.select();
            }, 100);

            return { nameInput };
        };

        let inputs = {};

        createConfirmPopup({
            target: target,
            message: `修改分類名稱`,
            icon: 'pi-pencil',
            position: 'bottom',
            confirmLabel: '儲存',
            renderFormContent: (container) => {
                inputs = renderForm(container);
            },
            onConfirm: async () => {
                const newName = inputs.nameInput.value.trim();

                if (!newName) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "輸入無效",
                        detail: "分類名稱不能為空",
                        life: 3000
                    });
                    throw new Error("Validation failed");
                }

                if (newName === oldName) {
                    return; // 名稱未改變，無需儲存
                }

                await this._saveEditedCategory(oldName, newName, isTopLevel, parentCategory);
            }
        });
    }

    /**
     * 儲存編輯後的分類名稱
     */
    static async _saveEditedCategory(oldName, newName, isTopLevel, parentCategory) {
        try {
            const filename = this.currentCsvFile || await ResourceManager.getSelectedTagFile();
            if (!filename) {
                throw new Error("無法確定目前 CSV 檔案");
            }

            const data = await ResourceManager.loadTagsCsv(filename);
            if (!data) {
                throw new Error("載入標籤資料失敗");
            }

            if (isTopLevel) {
                // 頂級分類重新命名
                if (data.hasOwnProperty(newName)) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "名稱已存在",
                        detail: `分類 "${newName}" 已存在`,
                        life: 3000
                    });
                    throw new Error("Category already exists");
                }

                // 複製資料到新名稱，刪除舊名稱
                data[newName] = data[oldName];
                delete data[oldName];
            } else {
                // 子分類重新命名
                const parentData = this._findCategoryRecursively(data, parentCategory);
                if (!parentData) {
                    throw new Error(`找不到父分類: ${parentCategory}`);
                }

                if (parentData.hasOwnProperty(newName)) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "名稱已存在",
                        detail: `分類 "${newName}" 已存在於 "${parentCategory}" 下`,
                        life: 3000
                    });
                    throw new Error("Category already exists");
                }

                parentData[newName] = parentData[oldName];
                delete parentData[oldName];
            }

            await ResourceManager.saveTagsCsv(filename, data);
            const newData = await ResourceManager.loadTagsCsv(filename);
            TagManager.tagData = newData;

            // 重新整理 UI
            if (isTopLevel) {
                // 更新 Tab 名稱
                const tab = document.querySelector(`.popup_tab[data-category="${oldName}"]`);
                const tabContent = document.querySelector(`.popup_tab_content[data-category="${oldName}"]`);
                if (tab) {
                    tab.textContent = newName;
                    tab.setAttribute('data-category', newName);
                }
                if (tabContent) {
                    tabContent.setAttribute('data-category', newName);
                }
            } else {
                // 重新整理目前 Tab 內容
                const activeTab = document.querySelector('.popup_tab.active');
                const content = document.querySelector('.popup_tab_content.active');
                if (activeTab && content) {
                    const cat = activeTab.getAttribute('data-category');
                    content.innerHTML = '';
                    content.removeAttribute('data-loaded');
                    this._loadCategoryContent(content, newData[cat], cat);
                }
            }

            app.extensionManager.toast.add({
                severity: "success",
                summary: "修改成功",
                detail: `分類已重新命名為 "${newName}"`,
                life: 3000
            });

        } catch (error) {
            if (error.message !== "Validation failed" && error.message !== "Category already exists") {
                logger.error(`修改分類失敗: ${error.message}`);
                app.extensionManager.toast.add({
                    severity: "error",
                    summary: "修改失敗",
                    detail: error.message,
                    life: 3000
                });
            }
        }
    }

    /**
     * 處理刪除分類
     */
    static async _handleDeleteCategory(targetElement, categoryName, isTopLevel, parentCategory) {
        // 使用確認彈窗 - 定位到觸發元素
        createConfirmPopup({
            target: targetElement,
            message: `確定要刪除分類 "${categoryName}" 和該分類下的所有標籤嗎？`,
            icon: 'pi-exclamation-triangle',
            iconColor: 'var(--p-orange-500)',
            position: 'bottom',
            confirmLabel: '刪除',
            cancelLabel: '取消',
            confirmDanger: true,
            onConfirm: async () => {
                try {
                    const filename = this.currentCsvFile || await ResourceManager.getSelectedTagFile();
                    if (!filename) {
                        throw new Error("無法確定目前 CSV 檔案");
                    }

                    const data = await ResourceManager.loadTagsCsv(filename);
                    if (!data) {
                        throw new Error("載入標籤資料失敗");
                    }

                    if (isTopLevel) {
                        delete data[categoryName];
                    } else {
                        const parentData = this._findCategoryRecursively(data, parentCategory);
                        if (parentData) {
                            delete parentData[categoryName];
                        }
                    }

                    await ResourceManager.saveTagsCsv(filename, data);
                    const newData = await ResourceManager.loadTagsCsv(filename);
                    TagManager.tagData = newData;

                    // 重新整理 UI
                    if (isTopLevel) {
                        // 刪除 Tab 和內容
                        const tab = document.querySelector(`.popup_tab[data-category="${categoryName}"]`);
                        const tabContent = document.querySelector(`.popup_tab_content[data-category="${categoryName}"]`);

                        const wasActive = tab?.classList.contains('active');

                        tab?.remove();
                        tabContent?.remove();

                        // 如果刪除的是目前啟用的 Tab，啟用第一個普通 Tab
                        if (wasActive) {
                            const firstTab = document.querySelector('.popup_tab:not(.add_category_tab)');
                            if (firstTab) {
                                firstTab.click();
                            }
                        }
                    } else {
                        // 重新整理目前 Tab 內容
                        const activeTab = document.querySelector('.popup_tab.active');
                        const content = document.querySelector('.popup_tab_content.active');
                        if (activeTab && content) {
                            const cat = activeTab.getAttribute('data-category');
                            content.innerHTML = '';
                            content.removeAttribute('data-loaded');
                            this._loadCategoryContent(content, newData[cat], cat);
                        }
                    }

                    app.extensionManager.toast.add({
                        severity: "success",
                        summary: "刪除成功",
                        detail: `分類 "${categoryName}" 已刪除`,
                        life: 3000
                    });

                } catch (error) {
                    logger.error(`刪除分類失敗: ${error.message}`);
                    app.extensionManager.toast.add({
                        severity: "error",
                        summary: "刪除失敗",
                        detail: error.message,
                        life: 3000
                    });
                }
            }
        });
    }

    /**
     * 處理新增新標籤
     * @param {string} categoryKey 分類鍵
     * @param {string} categoryName 分類名
     * @param {HTMLElement} triggerElement 觸發元素（加號按鈕）
     */
    static _handleAddTag(categoryKey, categoryName, triggerElement) {
        // 建立表單內容渲染函式
        const renderForm = (container) => {
            container.style.display = 'flex';
            container.style.flexDirection = 'column';
            container.style.gap = '16px';
            container.style.minWidth = '300px';

            // 標籤名輸入組 - 使用浮動標籤樣式
            const nameGroup = document.createElement('div');
            nameGroup.className = 'settings-form-group';

            const nameFloatContainer = document.createElement('div');
            nameFloatContainer.className = 'float-label-container';

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.value = '';
            nameInput.className = 'p-inputtext p-component';
            nameInput.placeholder = ' '; // 使用空格觸發 :not(:placeholder-shown)

            const nameLabel = document.createElement('label');
            nameLabel.textContent = '標籤名稱';

            nameFloatContainer.appendChild(nameInput);
            nameFloatContainer.appendChild(nameLabel);
            nameGroup.appendChild(nameFloatContainer);
            container.appendChild(nameGroup);

            // 標籤內容輸入組 - 使用浮動標籤樣式
            const valueGroup = document.createElement('div');
            valueGroup.className = 'settings-form-group';

            const valueFloatContainer = document.createElement('div');
            valueFloatContainer.className = 'float-label-container';

            const valueInput = document.createElement('textarea');
            valueInput.value = '';
            valueInput.className = 'p-inputtext p-component settings-form-textarea';
            valueInput.placeholder = ' ';
            valueInput.rows = 3;
            valueInput.style.resize = 'vertical';
            valueInput.style.minHeight = '80px';

            const valueLabel = document.createElement('label');
            valueLabel.textContent = '標籤內容';

            valueFloatContainer.appendChild(valueInput);
            valueFloatContainer.appendChild(valueLabel);
            valueGroup.appendChild(valueFloatContainer);
            container.appendChild(valueGroup);

            // 返回引用以便取得值
            return { nameInput, valueInput };
        };

        // 使用傳入的觸發元素作為定位目標，如果沒有則降級到手風琴頭部
        const anchor = triggerElement ||
            document.querySelector(`.tag_accordion[data-category="${CSS.escape(categoryKey)}"] .tag_accordion_header`) ||
            document.body;

        let inputs = {};

        createConfirmPopup({
            target: anchor,
            message: `在 "${categoryKey}" 分類下建立新標籤`,
            icon: 'pi-plus',
            position: 'left', // 建立按鈕在右側，氣泡向左顯示
            confirmLabel: '儲存',
            renderFormContent: (container) => {
                inputs = renderForm(container);
            },
            onConfirm: async () => {
                const newName = inputs.nameInput.value.trim();
                const newValue = inputs.valueInput.value.trim();

                if (!newName || !newValue) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "輸入無效",
                        detail: "標籤名稱和內容不能為空",
                        life: 3000
                    });
                    throw new Error("Validation failed");
                }

                // 執行儲存邏輯
                await this._saveNewTag(categoryKey, categoryName, newName, newValue);
            }
        });
    }

    /**
     * 儲存新標籤
     */
    static async _saveNewTag(categoryKey, categoryName, tagName, tagValue) {
        try {
            // 使用 loadTagsCsv 載入目前 CSV 檔案的最新資料
            const filename = this.currentCsvFile || await ResourceManager.getSelectedTagFile();
            if (!filename) {
                throw new Error("無法確定目前 CSV 檔案");
            }

            const data = await ResourceManager.loadTagsCsv(filename);
            if (!data || Object.keys(data).length === 0) {
                throw new Error("載入標籤資料失敗");
            }

            // 查詢目標分類
            let targetCategory = TagManager._findCategoryRecursively(data, categoryKey);

            if (!targetCategory) {
                // 如果分類不存在，建立新分類
                data[categoryKey] = {};
                targetCategory = data[categoryKey];
            }

            // 檢查標籤名是否已存在
            if (targetCategory.hasOwnProperty(tagName)) {
                app.extensionManager.toast.add({
                    severity: "warn",
                    summary: "標籤已存在",
                    detail: `標籤 "${tagName}" 已存在於該分類中`,
                    life: 3000
                });
                throw new Error("Tag already exists");
            }

            // 新增新標籤
            targetCategory[tagName] = tagValue;

            // 儲存到 CSV 檔案
            await ResourceManager.saveTagsCsv(filename, data);

            // 重新載入 CSV 資料以重新整理快取
            const newData = await ResourceManager.loadTagsCsv(filename);

            // 更新靜態資料引用，確保後續拖拽排序使用最新資料
            TagManager.tagData = newData;

            // 重新整理目前檢視
            const activeTab = document.querySelector('.popup_tab.active');
            const content = document.querySelector('.popup_tab_content.active');
            if (activeTab && content) {
                const cat = activeTab.getAttribute('data-category');
                content.innerHTML = '';
                content.removeAttribute('data-loaded');

                if (cat === 'favorites') {
                    this._loadCategoryContent(content, this.favorites, 'favorites');
                } else {
                    this._loadCategoryContent(content, newData[cat], cat);
                }
            }

            app.extensionManager.toast.add({
                severity: "success",
                summary: "建立成功",
                detail: `標籤 "${tagName}" 已新增到 "${categoryKey}" 分類`,
                life: 3000
            });

        } catch (error) {
            // 如果是驗證錯誤，不顯示錯誤提示（已經在驗證時顯示）
            if (error.message !== "Validation failed" && error.message !== "Tag already exists") {
                logger.error(`建立標籤失敗: ${error.message}`);
                app.extensionManager.toast.add({
                    severity: "error",
                    summary: "建立失敗",
                    detail: error.message,
                    life: 3000
                });
            }
        }
    }

    /**
     * 處理編輯標籤
     */
    static _handleEditTag(target, tagName, tagValue, category) {
        // 建立表單內容渲染函式
        const renderForm = (container) => {
            container.style.display = 'flex';
            container.style.flexDirection = 'column';
            container.style.gap = '16px';
            container.style.minWidth = '300px';

            // 標籤名輸入組 - 使用浮動標籤樣式
            const nameGroup = document.createElement('div');
            nameGroup.className = 'settings-form-group';

            const nameFloatContainer = document.createElement('div');
            nameFloatContainer.className = 'float-label-container';

            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.value = tagName;
            nameInput.className = 'p-inputtext p-component';
            nameInput.placeholder = ' '; // 使用空格觸發 :not(:placeholder-shown)

            const nameLabel = document.createElement('label');
            nameLabel.textContent = '標籤名稱';

            nameFloatContainer.appendChild(nameInput);
            nameFloatContainer.appendChild(nameLabel);
            nameGroup.appendChild(nameFloatContainer);
            container.appendChild(nameGroup);

            // 標籤內容輸入組 - 使用浮動標籤樣式
            const valueGroup = document.createElement('div');
            valueGroup.className = 'settings-form-group';

            const valueFloatContainer = document.createElement('div');
            valueFloatContainer.className = 'float-label-container';

            const valueInput = document.createElement('textarea');
            valueInput.value = tagValue;
            valueInput.className = 'p-inputtext p-component settings-form-textarea';
            valueInput.placeholder = ' ';
            valueInput.rows = 3;
            valueInput.style.resize = 'vertical';
            valueInput.style.minHeight = '80px';

            const valueLabel = document.createElement('label');
            valueLabel.textContent = '標籤內容';

            valueFloatContainer.appendChild(valueInput);
            valueFloatContainer.appendChild(valueLabel);
            valueGroup.appendChild(valueFloatContainer);
            container.appendChild(valueGroup);

            // 返回引用以便取得值
            return { nameInput, valueInput, categoryInput: null };
        };

        // 查詢合適的定位目標 (tag_item)
        const tagItem = document.querySelector(`.tag_item[data-value="${CSS.escape(tagValue)}"]`);
        const anchor = tagItem || document.body; // 降級處理

        let inputs = {};

        createConfirmPopup({
            target: anchor,
            message: '編輯標籤資訊',
            icon: 'pi-pencil',
            confirmLabel: '儲存',
            renderFormContent: (container) => {
                inputs = renderForm(container);
            },
            onConfirm: async () => {
                const newName = inputs.nameInput.value.trim();
                const newValue = inputs.valueInput.value.trim();
                const newCategory = inputs.categoryInput ? inputs.categoryInput.value.trim() : category;

                if (!newName || !newValue) {
                    app.extensionManager.toast.add({
                        severity: "warn",
                        summary: "輸入無效",
                        detail: "標籤名稱和內容不能為空",
                        life: 3000
                    });
                    throw new Error("Validation failed");
                }

                // 執行儲存邏輯
                await this._saveTagEdit(tagName, tagValue, category, newName, newValue, newCategory);
            }
        });
    }

    /**
     * 儲存標籤編輯
     */
    static async _saveTagEdit(oldName, oldValue, oldCategory, newName, newValue, newCategory) {
        try {
            // 使用 loadTagsCsv 載入目前 CSV 檔案的最新資料
            const filename = this.currentCsvFile || await ResourceManager.getSelectedTagFile();
            if (!filename) {
                throw new Error("無法確定目前 CSV 檔案");
            }

            const data = await ResourceManager.loadTagsCsv(filename);
            if (!data || Object.keys(data).length === 0) {
                throw new Error("載入標籤資料失敗");
            }

            // 查詢原始標籤
            const found = TagManager._findTagRecursively(data, oldName, oldValue);

            if (!found) {
                throw new Error("無法定位原始標籤資料，請重新整理後重試");
            }

            const { parent } = found;

            // 刪除舊標籤
            delete parent[oldName];

            // 確定目標分類物件
            let targetCategoryObj;
            if (oldCategory !== newCategory && newCategory) {
                // 如果分類改變，移動到新分類
                targetCategoryObj = TagManager._findCategoryRecursively(data, newCategory);
                if (!targetCategoryObj) {
                    // 如果目標分類不存在，建立它
                    data[newCategory] = {};
                    targetCategoryObj = data[newCategory];
                }
            } else {
                // 分類未變，仍在原父物件中
                targetCategoryObj = parent;
            }

            // 新增新標籤（或更新後的標籤）
            targetCategoryObj[newName] = newValue;

            // 儲存到 CSV 檔案
            const saveSuccess = await ResourceManager.saveTagsCsv(filename, data);
            if (!saveSuccess) {
                throw new Error("儲存檔案失敗");
            }

            // 重新載入並更新狀態
            const newData = await ResourceManager.loadTagsCsv(filename);
            TagManager.tagData = newData;

            // 重新整理目前檢視
            const activeTab = document.querySelector('.popup_tab.active');
            const content = document.querySelector('.popup_tab_content.active');
            if (activeTab && content) {
                const cat = activeTab.getAttribute('data-category');
                content.innerHTML = '';
                content.removeAttribute('data-loaded');

                if (cat === 'favorites') {
                    this._loadCategoryContent(content, this.favorites, 'favorites');
                } else {
                    // 常規分類，如果分類名變了可能需要動態載入新分類
                    const displayCategory = newData[cat] ? cat : newCategory;
                    this._loadCategoryContent(content, newData[displayCategory] || newData, displayCategory);
                }
            }

            app.extensionManager.toast.add({
                severity: "success",
                summary: "儲存成功",
                detail: "標籤已更新",
                life: 3000
            });

        } catch (error) {
            logger.error(`儲存編輯失敗: ${error.message}`);
            app.extensionManager.toast.add({
                severity: "error",
                summary: "儲存失敗",
                detail: error.message,
                life: 3000
            });
        }
    }

    /**
     * 處理刪除標籤
     */
    static async _handleDeleteTag(targetElement, tagName, tagValue) {
        createConfirmPopup({
            target: targetElement || document.body,
            message: `確定要刪除標籤 "${tagName}" 嗎？`,
            icon: 'pi-exclamation-triangle',
            iconColor: 'var(--p-orange-500)',
            confirmLabel: '刪除',
            cancelLabel: '取消',
            confirmDanger: true,
            onConfirm: async () => {
                try {
                    // 1. 取得目前 CSV 檔名
                    const filename = this.currentCsvFile || await ResourceManager.getSelectedTagFile();
                    if (!filename) {
                        throw new Error("無法確定目前 CSV 檔案");
                    }

                    // 2. 載入 CSV 資料
                    const data = await ResourceManager.loadTagsCsv(filename);
                    if (!data) {
                        throw new Error("載入標籤資料失敗");
                    }

                    // 3. 在資料中查詢並刪除標籤
                    let deleted = false;

                    // 遞迴刪除函式
                    const deleteRecursively = (obj) => {
                        for (const key in obj) {
                            if (key === tagName && obj[key] === tagValue) {
                                delete obj[key];
                                deleted = true;
                                return true;
                            }
                            if (typeof obj[key] === 'object' && obj[key] !== null) {
                                if (deleteRecursively(obj[key])) {
                                    return true;
                                }
                            }
                        }
                        return false;
                    };

                    deleteRecursively(data);

                    if (!deleted) {
                        throw new Error("未找到指定的標籤");
                    }

                    // 4. 儲存更改
                    const saveSuccess = await ResourceManager.saveTagsCsv(filename, data);
                    if (!saveSuccess) {
                        throw new Error("儲存檔案失敗");
                    }

                    // 5. 重新整理 UI
                    TagManager.tagData = data;

                    // 重新載入目前檢視
                    const activeTab = document.querySelector('.popup_tab.active');
                    if (activeTab) {
                        const category = activeTab.getAttribute('data-category');
                        const content = document.querySelector(`.popup_tab_content[data-category="${category}"]`);

                        if (content) {
                            if (category === 'favorites') {
                                this._loadCategoryContent(content, this.favorites, 'favorites');
                            } else if (category === 'inserted') {
                                this._loadInsertedTagsContent(content);
                            } else {
                                this._loadCategoryContent(content, data[category], category);
                            }
                        }
                    }

                    app.extensionManager.toast.add({
                        severity: "success",
                        summary: "刪除成功",
                        detail: `標籤 "${tagName}" 已刪除`,
                        life: 3000
                    });

                } catch (error) {
                    logger.error(`刪除標籤失敗: ${error.message}`);
                    app.extensionManager.toast.add({
                        severity: "error",
                        summary: "刪除失敗",
                        detail: error.message,
                        life: 3000
                    });
                }
            }
        });
    }

    /**
     * 更新標籤的收藏狀態顯示
     */
    static updateTagFavoriteState(tagValue, isFavorited) {
        // 查詢所有具有該值的標籤元素
        // 注意：需要轉義引號以防止選擇器錯誤
        const safeValue = tagValue.replace(/"/g, '\\"');
        const tagItems = document.querySelectorAll(`.tag_item[data-value="${safeValue}"]`);

        tagItems.forEach(item => {
            const textSpan = item.querySelector('.tag_item_text');
            if (textSpan) {
                const currentText = textSpan.textContent;
                // 移除現有的星星字首（如果有）
                const cleanText = currentText.replace(/^⭐️\s*/, '');
                // 根據狀態新增或不新增字首
                textSpan.textContent = isFavorited ? `⭐️ ${cleanText}` : cleanText;
            }
        });
    }

    /**
     * 比對輸入框內容與標籤快取，更新標籤狀態
     */
    static compareInputWithCache(nodeId, inputId, updateUI = true) {
        const startTime = performance.now();

        // 取得輸入框值
        const mapping = UIToolkit._findMapping(nodeId, inputId, (nodeId === this.currentNodeId && inputId === this.currentInputId) ? this.currentWidgetKey : null);
        if (!mapping || !mapping.inputEl) return { cacheCount: 0, matchedCount: 0 };

        const inputValue = mapping.inputEl.value;

        // 取得快取
        const cache = TagCacheService.getTagCache(nodeId, inputId);
        const cacheCount = cache ? cache.size : 0;
        let matchedCount = 0;

        if (updateUI) {
            // 清空已使用標籤對映
            this.usedTags.clear();

            // 取得所有標籤元素
            const tagItems = document.querySelectorAll('.tag_item');

            // 遍歷所有標籤元素，更新狀態
            tagItems.forEach(tagItem => {
                const tagValue = tagItem.getAttribute('data-value');
                if (!tagValue) return;

                // 檢查是否在輸入框中
                const isUsed = TagCacheService.isTagInInput(nodeId, inputId, tagValue, inputValue);

                if (isUsed) {
                    matchedCount++;
                    this.usedTags.set(tagValue, tagItem);
                }

                // 更新標籤顯示狀態
                this.updateTagState(tagItem, isUsed);
            });
        } else {
            // 只統計匹配數量，不更新UI
            cache?.forEach((_, rawTag) => {
                if (TagCacheService.isTagInInput(nodeId, inputId, rawTag, inputValue)) {
                    matchedCount++;
                }
            });
        }

        const endTime = performance.now();
        // logger.debug(`標籤狀態 | 動作:比對 | 節點:${nodeId} | 輸入框:${inputId} | 快取數量:${cacheCount} | 匹配數量:${matchedCount} | 耗時:${(endTime - startTime).toFixed(2)}ms`);

        return { cacheCount, matchedCount };
    }

    /**
     * 建立特殊標籤頁結構（包含正常標籤、收藏標籤和已插入標籤）
     */
    static _createTabsWithSpecialCategories(tagData, favorites, container, nodeId, inputId) {
        // 建立標籤頁框架
        const tabsContainer = document.createElement('div');
        tabsContainer.className = 'popup_tabs_container';

        // 建立標籤滾動區域
        const tabsScroll = document.createElement('div');
        tabsScroll.className = 'popup_tabs_scroll';

        // 建立標籤欄
        const tabs = document.createElement('div');
        tabs.className = 'popup_tabs';

        // 建立內容區域
        const content = document.createElement('div');
        content.className = 'popup_content';

        // 準備所有分類
        const categories = [];

        // 1. 新增收藏夾分類
        categories.push({
            name: 'favorites',
            displayName: '⭐️ 收藏',
            data: favorites,
            type: 'favorites'
        });

        // 2. 新增CSV中的分類
        if (tagData) {
            // 構建查詢表
            this.tagLookup.clear();
            const buildLookup = (obj) => {
                for (const [key, value] of Object.entries(obj)) {
                    if (typeof value === 'object' && value !== null) {
                        buildLookup(value);
                    } else if (typeof value === 'string') {
                        // Value -> Name 對映
                        // 注意：如果不同標籤有相同的值，後面的會覆蓋前面的名稱。這通常是可以接受的。
                        this.tagLookup.set(value, key);
                    }
                }
            };
            buildLookup(tagData);

            Object.keys(tagData).forEach(key => {
                categories.push({
                    name: key,
                    displayName: key,
                    data: tagData[key],
                    type: 'normal'
                });
            });
        }

        // 3. 新增已插入分類
        categories.push({
            name: '已插入',
            displayName: '📝 已插入',
            data: null,
            type: 'inserted'
        });

        // 取得上次啟用的標籤頁
        let activeTabName = this.getLastActiveTab();
        // 如果上次啟用的是普通分類，但目前CSV中沒有這個分類，則重置為第一個分類
        if (activeTabName &&
            activeTabName !== 'favorites' &&
            activeTabName !== '已插入' &&
            tagData && !tagData[activeTabName]) {
            activeTabName = null;
        }

        if (!activeTabName && categories.length > 0) {
            activeTabName = categories[0].name;
        }

        // 建立標籤頁和內容
        categories.forEach((category, index) => {
            // 建立標籤
            const tab = document.createElement('div');
            tab.className = 'popup_tab';
            tab.textContent = category.displayName;
            tab.setAttribute('data-category', category.name);

            // 建立內容容器
            const tabContent = document.createElement('div');
            tabContent.className = 'popup_tab_content';
            tabContent.setAttribute('data-category', category.name);

            // 啟用狀態處理
            if (category.name === activeTabName) {
                tab.classList.add('active');
                tabContent.classList.add('active');

                // 立即載入目前啟用的標籤頁內容
                if (category.type === 'favorites') {
                    // 使用標準的 _loadCategoryContent 載入，因為資料結構已統一
                    this._loadCategoryContent(tabContent, category.data, 'favorites');
                } else if (category.type === 'inserted') {
                    this._loadInsertedTagsContent(tabContent);
                } else {
                    this._loadCategoryContent(tabContent, category.data, category.name);
                }
            }

            // 標籤點選事件
            const tabClickCleanup = EventManager.addDOMListener(tab, 'click', () => {
                // 切換標籤啟用狀態
                tabs.querySelectorAll('.popup_tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');

                // 切換內容啟用狀態
                content.querySelectorAll('.popup_tab_content').forEach(c => c.classList.remove('active'));
                tabContent.classList.add('active');

                // 記錄啟用的標籤頁
                this.setLastActiveTab(category.name);

                // 懶載入內容或需要實時重新整理的內容
                if (!tabContent.hasAttribute('data-loaded') || category.type === 'favorites') {
                    if (category.type === 'favorites') {
                        // 收藏頁每次點選都重新取得最新資料
                        // 先清空現有內容
                        tabContent.innerHTML = '';
                        // 重新取得收藏資料
                        ResourceManager.getFavorites().then(favorites => {
                            this.favorites = favorites; // 更新本地快取
                            this._loadCategoryContent(tabContent, favorites, 'favorites');
                            tabContent.setAttribute('data-loaded', 'true');
                        }).catch(err => {
                            console.error("重新整理收藏失敗", err);
                        });
                    } else if (category.type === 'inserted') {
                        this._loadInsertedTagsContent(tabContent);
                        tabContent.setAttribute('data-loaded', 'true');
                    } else {
                        // 常規分類只載入一次
                        if (!tabContent.hasAttribute('data-loaded')) {
                            this._loadCategoryContent(tabContent, category.data, category.name);
                            tabContent.setAttribute('data-loaded', 'true');
                        }
                    }
                } else if (category.type === 'inserted') {
                    // 已插入標籤頁每次點選都重新整理
                    this._loadInsertedTagsContent(tabContent);
                }

                // 確保標籤完全可見
                tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            });
            this.eventCleanups.push(tabClickCleanup);

            tabs.appendChild(tab);
            content.appendChild(tabContent);
        });

        // ---在 Tab 欄末尾新增"新建分類"按鈕---
        const addTabButton = document.createElement('div');
        addTabButton.className = 'popup_tab add_category_tab';
        addTabButton.title = '新建分類';

        const addTabIcon = document.createElement('span');
        addTabIcon.className = 'pi pi-plus';
        addTabButton.appendChild(addTabIcon);

        const addTabClickCleanup = EventManager.addDOMListener(addTabButton, 'click', (e) => {
            e.stopPropagation();
            this._handleAddCategory(addTabButton, null, tabs, content, tagData);
        });
        this.eventCleanups.push(addTabClickCleanup);
        tabs.appendChild(addTabButton);

        // 新增滾動指示器
        const leftIndicator = document.createElement('div');
        leftIndicator.className = 'popup_tabs_indicator left';
        const leftIcon = document.createElement('i');
        leftIcon.className = 'pi pi-chevron-left';
        leftIndicator.appendChild(leftIcon);

        const rightIndicator = document.createElement('div');
        rightIndicator.className = 'popup_tabs_indicator right';
        const rightIcon = document.createElement('i');
        rightIcon.className = 'pi pi-chevron-right';
        rightIndicator.appendChild(rightIcon);

        // 更新指示器狀態
        const updateIndicators = () => {
            const { scrollLeft, scrollWidth, clientWidth } = tabsScroll;
            leftIndicator.style.display = scrollLeft > 0 ? 'flex' : 'none';
            rightIndicator.style.display = scrollLeft < scrollWidth - clientWidth - 1 ? 'flex' : 'none';
        };

        // 監聽滾動事件
        const scrollCleanup = EventManager.addDOMListener(tabsScroll, 'scroll', updateIndicators);
        this.eventCleanups.push(scrollCleanup);

        // 監聽視窗大小變化
        const resizeObserver = new ResizeObserver(updateIndicators);
        resizeObserver.observe(tabsScroll);
        // 儲存清理函式
        this.eventCleanups.push(() => resizeObserver.disconnect());

        // 新增指示器點選事件
        const leftClickCleanup = EventManager.addDOMListener(leftIndicator, 'click', () => {
            tabsScroll.scrollBy({ left: -200, behavior: 'smooth' });
        });
        this.eventCleanups.push(leftClickCleanup);

        const rightClickCleanup = EventManager.addDOMListener(rightIndicator, 'click', () => {
            tabsScroll.scrollBy({ left: 200, behavior: 'smooth' });
        });
        this.eventCleanups.push(rightClickCleanup);

        // 組裝DOM
        tabsScroll.appendChild(tabs);
        tabsContainer.appendChild(leftIndicator);
        tabsContainer.appendChild(tabsScroll);
        tabsContainer.appendChild(rightIndicator);

        container.appendChild(tabsContainer);
        container.appendChild(content);

        // 初始化指示器
        setTimeout(updateIndicators, 0);
    }

    /**
     * 按照CSV檔案的分類結構重新組織收藏標籤
     * @param {Object} csvData CSV檔案的分類結構
     * @param {Object} favorites 收藏標籤資料
     * @param {string} csvFileName 目前CSV檔名
     * @returns {Object} 重新組織後的收藏標籤資料
     */
    static _reorganizeFavoritesByCSVStructure(csvData, favorites, csvFileName) {
        // 標準化CSV檔名（去除副檔名）
        const normalizedFileName = csvFileName.replace(/\.(csv|json|yaml|yml)$/i, '');

        // 取得目前CSV檔案的收藏標籤
        const csvFavorites = favorites[normalizedFileName] || {};

        // 如果沒有收藏標籤，返回空物件
        if (Object.keys(csvFavorites).length === 0) {
            return {};
        }

        // 遞迴函式：按照CSV結構組織收藏標籤
        const reorganize = (structure) => {
            const result = {};
            for (const [key, value] of Object.entries(structure)) {
                if (typeof value === 'string') {
                    // 這是一個標籤，檢查是否在收藏中
                    if (Object.values(csvFavorites).includes(value)) {
                        // 找到對應的標籤名
                        const tagName = Object.keys(csvFavorites).find(k => csvFavorites[k] === value);
                        if (tagName) {
                            result[tagName] = value;
                        }
                    }
                } else if (typeof value === 'object' && value !== null) {
                    // 這是一個分類，遞迴處理
                    const subResult = reorganize(value);
                    if (Object.keys(subResult).length > 0) {
                        result[key] = subResult;
                    }
                }
            }
            return result;
        };

        return reorganize(csvData);
    }


    /**
     * 載入單個分類的內容
     */
    static _loadCategoryContent(contentElement, categoryData, categoryName) {
        if (!contentElement) return;

        // 載入前先清空容器，避免重複新增或殘留Empty Tip
        contentElement.innerHTML = '';

        // 特殊處理收藏夾
        if (categoryName === 'favorites') {
            // 直接使用favorites的原始結構（CSV檔名作為頂層分類）
            // categoryData 的結構應該是 {CSV檔名: {分類: {標籤名: 標籤值}}}

            // 如果沒有收藏標籤，顯示空提示
            if (!categoryData || Object.keys(categoryData).length === 0) {
                const emptyTip = document.createElement('div');
                emptyTip.className = 'empty_tip';
                emptyTip.textContent = '暫無收藏標籤，在標籤上右鍵點選可新增到收藏';
                emptyTip.style.padding = '20px';
                emptyTip.style.textAlign = 'center';
                emptyTip.style.color = 'var(--text-color-secondary)';
                contentElement.appendChild(emptyTip);
                contentElement.setAttribute('data-loaded', 'true');
                return;
            }
        }

        if (!categoryData) return;

        // 建立一個內容容器，用於應用動畫效果
        const contentWrapper = document.createElement('div');
        contentWrapper.className = 'tag_content_wrapper';

        // 非同步載入分類內容
        setTimeout(() => {
            try {
                // 建立分類內容
                if (typeof categoryData === 'object' && categoryData !== null) {
                    // 對於收藏標籤頁，不傳遞rootCategory，因為頂層就是CSV檔名
                    // 對於普通標籤頁，傳遞目前CSV檔名作為根分類
                    const rootCategory = categoryName === 'favorites' ? null : this.currentCsvFile;
                    const innerContent = this._createInnerAccordion(categoryData, '1', categoryName, rootCategory);
                    contentWrapper.appendChild(innerContent);

                    // 新增到父容器
                    contentElement.appendChild(contentWrapper);

                    // 標記為已載入
                    contentElement.setAttribute('data-loaded', 'true');

                    // 觸發漸顯動畫
                    requestAnimationFrame(() => {
                        // 確保DOM已經渲染
                        setTimeout(() => {
                            contentWrapper.classList.add('visible');

                            // 對於收藏標籤頁，自動展開目前CSV檔案對應的手風琴
                            if (categoryName === 'favorites' && this.currentCsvFile) {
                                // 標準化CSV檔名（去除副檔名）
                                const normalizedFileName = this.currentCsvFile.replace(/\.(csv|json|yaml|yml)$/i, '');

                                // 查詢對應的手風琴
                                const targetAccordion = contentElement.querySelector(`.tag_accordion[data-category="${normalizedFileName}"]`);
                                if (targetAccordion) {
                                    const header = targetAccordion.querySelector('.tag_accordion_header');
                                    if (header && !header.classList.contains('active')) {
                                        // 自動展開
                                        header.click();
                                    }
                                }
                            }
                        }, 10);
                    });
                }
            } catch (error) {
                logger.error(`載入標籤分類失敗: ${categoryName} | ${error.message}`);

                // 建立錯誤提示
                const errorMessage = document.createElement('div');
                errorMessage.textContent = `載入${categoryName}分類失敗`;
                errorMessage.style.textAlign = 'center';
                errorMessage.style.padding = '20px';
                errorMessage.style.color = '#ff6b6b';

                contentWrapper.appendChild(errorMessage);
                contentElement.appendChild(contentWrapper);

                // 顯示錯誤資訊
                requestAnimationFrame(() => {
                    contentWrapper.classList.add('visible');
                });
            }
        }, 0); // 使用0延遲，讓UI執行緒有機會更新
    }

    /**
     * 顯示標籤彈窗
     */
    static showTagPopup(options) {
        const {
            anchorButton,
            nodeId,
            inputId,
            onClose,
            buttonInfo,
            onTagSelect,
            refresh = false
        } = options;

        // 儲存目前節點和輸入框ID
        this.currentNodeId = nodeId;
        this.currentInputId = inputId;
        this.currentWidgetKey = options.widgetKey || null;
        this.onTagSelectCallback = onTagSelect;

        // 清理現有事件監聽
        this._cleanupEvents();

        // 初始化 Sortable
        this._initSortable();

        try {
            // 建立彈窗容器
            const popup = document.createElement('div');
            popup.className = 'popup_container tag_popup'; // 新增tag_popup類用於特定樣式
            popup.style.display = 'flex';
            popup.style.flexDirection = 'column';
            popup.style.minHeight = '400px'; // 設定最小高度，確保 PopupManager 可以正確計算位置
            popup.style.maxHeight = '80vh';  // 設定最大高度，防止彈窗過大
            popup.style.height = 'auto';     // 允許高度自適應內容

            // 使用事件委託處理右鍵選單 - 解決某些情況下事件無法繫結的問題
            popup.addEventListener('contextmenu', (e) => {
                const tagItem = e.target.closest('.tag_item');
                if (tagItem) {
                    const tagName = tagItem.getAttribute('data-name');
                    const tagValue = tagItem.getAttribute('data-value');

                    const category = tagItem.getAttribute('data-category');

                    if (tagValue && tagName) {
                        e.preventDefault();
                        e.stopPropagation();
                        // 記錄日誌確保觸發
                        logger.debug(`Delegated context menu triggered on tag: ${tagName} | category: ${category}`);

                        try {
                            this._showContextMenu(e, tagValue, tagName, category);
                        } catch (error) {
                            logger.error(`Error showing context menu: ${error.message}`);
                            console.error(error);
                        }
                    }
                }
            }, true); // 使用捕獲階段


            // 建立標題欄
            const titleBar = document.createElement('div');
            titleBar.className = 'popup_title_bar';

            const title = document.createElement('div');
            title.className = 'popup_title';

            // 載入SVG圖示(getIcon返回已包含SVG的容器)
            const iconContainer = ResourceManager.getIcon('icon-tag.svg');
            if (iconContainer) {
                iconContainer.style.width = '18px';
                iconContainer.style.height = '18px';
                iconContainer.style.color = 'var(--p-dialog-color)'; // 設定顏色供SVG繼承
                title.appendChild(iconContainer);
            }

            // 建立CSV選擇器容器
            const csvSelectorContainer = document.createElement('div');
            csvSelectorContainer.className = 'popup_csv_selector_container';
            csvSelectorContainer.style.marginRight = '10px';
            csvSelectorContainer.style.position = 'relative';

            // 建立自訂下拉按鈕
            const csvSelector = document.createElement('button');
            csvSelector.className = 'popup_csv_selector';
            csvSelector.style.padding = '4px 12px 4px 8px';
            csvSelector.style.borderRadius = '10px';
            csvSelector.style.border = '0px solid var(--p-dialog-border-color)';
            csvSelector.style.backgroundColor = 'color-mix(in srgb, var(--comfy-menu-secondary-bg), transparent 60%)';
            csvSelector.style.color = 'var(--p-text-color)';
            csvSelector.style.outline = 'none';
            csvSelector.style.cursor = 'pointer';
            csvSelector.style.display = 'flex';
            csvSelector.style.alignItems = 'center';
            csvSelector.style.gap = '8px';
            csvSelector.style.minWidth = '120px';
            csvSelector.style.transition = 'border-color 0.2s, background-color 0.2s';

            // 新增文字標籤
            const csvSelectorLabel = document.createElement('span');
            csvSelectorLabel.style.flex = '1';
            csvSelectorLabel.style.textAlign = 'left';
            csvSelectorLabel.style.fontSize = '14px';
            csvSelector.appendChild(csvSelectorLabel);

            // 新增下拉箭頭圖示
            const csvSelectorIcon = document.createElement('i');
            csvSelectorIcon.className = 'pi pi-chevron-down';
            csvSelectorIcon.style.fontSize = '12px';
            csvSelectorIcon.style.transition = 'transform 0.2s';
            csvSelector.appendChild(csvSelectorIcon);

            // 建立下拉選單
            const csvDropdownMenu = document.createElement('div');
            csvDropdownMenu.className = 'pa-context-menu pa-dropdown-menu'; // 新增pa-dropdown-menu類用於區分
            csvDropdownMenu.style.display = 'none';
            csvDropdownMenu.style.position = 'absolute';
            csvDropdownMenu.style.top = 'calc(100% + 4px)';
            csvDropdownMenu.style.left = '0';
            csvDropdownMenu.style.minWidth = '100%';
            // z-index 由 CSS 的 --settings-context-menu-z-index 變數管理

            const csvMenuList = document.createElement('ul');
            csvMenuList.className = 'pa-context-menu-list';
            csvDropdownMenu.appendChild(csvMenuList);

            csvSelectorContainer.appendChild(csvSelector);
            csvSelectorContainer.appendChild(csvDropdownMenu);

            // 切換下拉選單顯示/隱藏
            let csvMenuOpen = false;
            const toggleCsvMenu = (e) => {
                e.stopPropagation();
                csvMenuOpen = !csvMenuOpen;

                if (csvMenuOpen) {
                    csvDropdownMenu.style.display = 'block';
                    requestAnimationFrame(() => {
                        csvDropdownMenu.classList.add('pa-context-menu-show');
                        csvSelectorIcon.style.transform = 'rotate(180deg)';
                    });
                    csvSelector.style.borderColor = 'var(--p-primary-color)';
                } else {
                    csvDropdownMenu.classList.remove('pa-context-menu-show');
                    csvDropdownMenu.classList.add('pa-context-menu-hide');
                    csvSelectorIcon.style.transform = 'rotate(0deg)';
                    csvSelector.style.borderColor = 'var(--p-dialog-border-color)';
                    setTimeout(() => {
                        csvDropdownMenu.style.display = 'none';
                        csvDropdownMenu.classList.remove('pa-context-menu-hide');
                    }, 150);
                }
            };

            // 關閉下拉選單
            const closeCsvMenu = () => {
                if (csvMenuOpen) {
                    csvMenuOpen = false;
                    csvDropdownMenu.classList.remove('pa-context-menu-show');
                    csvDropdownMenu.classList.add('pa-context-menu-hide');
                    csvSelectorIcon.style.transform = 'rotate(0deg)';
                    csvSelector.style.borderColor = 'var(--p-dialog-border-color)';
                    setTimeout(() => {
                        csvDropdownMenu.style.display = 'none';
                        csvDropdownMenu.classList.remove('pa-context-menu-hide');
                    }, 150);
                }
            };

            // 點選按鈕切換選單
            const csvSelectorClickCleanup = EventManager.addDOMListener(csvSelector, 'click', toggleCsvMenu);
            this.eventCleanups.push(csvSelectorClickCleanup);

            // 點選外部關閉選單
            const handleCsvMenuOutsideClick = (e) => {
                if (csvMenuOpen && !csvSelectorContainer.contains(e.target)) {
                    closeCsvMenu();
                }
            };
            const csvOutsideClickCleanup = EventManager.addDOMListener(document, 'click', handleCsvMenuOutsideClick, true);
            this.eventCleanups.push(csvOutsideClickCleanup);

            // 監聽右鍵選單開啟事件,自動關閉CSV下拉選單
            const handleContextMenuOpen = (e) => {
                // 如果右鍵選單不是在CSV選擇器容器內開啟的,則關閉CSV下拉選單
                if (csvMenuOpen && !csvSelectorContainer.contains(e.target)) {
                    closeCsvMenu();
                }
            };
            const contextMenuCleanup = EventManager.addDOMListener(document, 'contextmenu', handleContextMenuOpen, true);
            this.eventCleanups.push(contextMenuCleanup);

            // CSV切換處理函式
            const handleCsvChange = async (filename) => {
                if (filename && filename !== this.currentCsvFile) {
                    this.currentCsvFile = filename;
                    await ResourceManager.setSelectedTagFile(filename);

                    // 重新載入資料
                    loadingIndicator.style.display = 'block';
                    contentContainer.innerHTML = '';
                    contentContainer.appendChild(loadingIndicator);

                    try {
                        const [tagData, favorites] = await Promise.all([
                            ResourceManager.loadTagsCsv(filename),
                            ResourceManager.getFavorites()
                        ]);

                        this.favorites = favorites;

                        // 移除載入指示器
                        if (loadingIndicator.parentNode) {
                            loadingIndicator.parentNode.removeChild(loadingIndicator);
                        }

                        // 重新建立標籤頁
                        this._createTabsWithSpecialCategories(tagData, favorites, contentContainer, nodeId, inputId);

                        // 如果目前在收藏標籤頁，重新載入收藏標籤內容
                        // _loadCategoryContent會自動展開目前CSV對應的手風琴
                        setTimeout(() => {
                            const activeTab = contentContainer.querySelector('.popup_tab.active');
                            if (activeTab && activeTab.getAttribute('data-category') === '⭐️') {
                                const favoritesContent = contentContainer.querySelector('.popup_tab_content[data-category="⭐️"]');
                                if (favoritesContent) {
                                    // 重新載入收藏標籤內容（會自動展開目前CSV）
                                    this._loadCategoryContent(favoritesContent, favorites, 'favorites');
                                }
                            }
                        }, 50);
                    } catch (error) {
                        logger.error(`切換CSV檔案失敗: ${error.message}`);
                        loadingIndicator.textContent = '載入失敗，請重試';
                    }
                }
            };

            // 建立搜尋框容器
            const searchContainer = document.createElement('div');
            searchContainer.className = 'popup_search_container';

            const searchInput = document.createElement('input');
            searchInput.className = 'popup_search_input';
            searchInput.type = 'text';
            searchInput.placeholder = '搜尋標籤...';

            // 建立清除按鈕
            const clearBtn = document.createElement('button');
            clearBtn.className = 'popup_btn';
            clearBtn.title = '清除搜尋';
            clearBtn.style.display = 'none';
            UIToolkit.addIconToButton(clearBtn, 'pi-times', '清除搜尋');

            // 新增清除按鈕點選事件
            const clearBtnCleanup = EventManager.addDOMListener(clearBtn, 'click', (e) => {
                e.stopPropagation();
                searchInput.value = '';
                clearBtn.style.display = 'none';
                searchInput.blur(); // 讓搜尋框失去焦點
                this._handleSearch('');
            });
            this.eventCleanups.push(clearBtnCleanup);

            searchContainer.appendChild(searchInput);
            searchContainer.appendChild(clearBtn);

            // 建立操作按鈕容器
            const actions = document.createElement('div');
            actions.className = 'popup_actions';

            // 移除了管理標籤按鈕

            // 新增重新整理按鈕
            const refreshBtn = document.createElement('button');
            refreshBtn.className = 'popup_btn';
            refreshBtn.title = '重新整理標籤狀態';
            const refreshIcon = document.createElement('span');
            refreshIcon.className = 'pi pi-refresh';
            refreshBtn.appendChild(refreshIcon);
            refreshBtn.title = '重新整理標籤狀態';

            // 新增關閉按鈕
            const closeBtn = document.createElement('button');
            closeBtn.className = 'popup_btn';
            UIToolkit.addIconToButton(closeBtn, 'pi-times', '關閉');

            // 新增重新整理事件
            const refreshCleanup = EventManager.addDOMListener(refreshBtn, 'click', async () => {
                try {
                    refreshBtn.style.transform = 'rotate(360deg)';
                    refreshBtn.style.transition = 'transform 0.5s';

                    // 顯示載入指示器
                    contentContainer.innerHTML = '';
                    const refreshLoadingIndicator = document.createElement('div');
                    refreshLoadingIndicator.className = 'loading_indicator';
                    refreshLoadingIndicator.textContent = '重新載入標籤資料...';
                    refreshLoadingIndicator.style.textAlign = 'center';
                    refreshLoadingIndicator.style.padding = '20px';
                    refreshLoadingIndicator.style.color = 'var(--text-color-secondary)';
                    contentContainer.appendChild(refreshLoadingIndicator);

                    // 重新載入目前CSV和收藏
                    if (this.currentCsvFile) {
                        const [tagData, favorites] = await Promise.all([
                            ResourceManager.loadTagsCsv(this.currentCsvFile, true), // 強制重新載入
                            ResourceManager.getFavorites()
                        ]);
                        this.favorites = favorites;
                        TagManager.tagData = tagData;

                        // 移除載入指示器
                        if (refreshLoadingIndicator.parentNode) {
                            refreshLoadingIndicator.parentNode.removeChild(refreshLoadingIndicator);
                        }

                        // 完全重新建立標籤頁結構
                        contentContainer.innerHTML = '';
                        this._createTabsWithSpecialCategories(tagData, favorites, contentContainer, nodeId, inputId);

                        logger.debug(`[助手-標籤] 重新整理完成 | CSV檔案:${this.currentCsvFile}`);
                    }

                } catch (error) {
                    logger.error(`標籤重新整理失敗: ${error.message}`);
                    // 顯示錯誤資訊
                    contentContainer.innerHTML = '';
                    const errorMsg = document.createElement('div');
                    errorMsg.className = 'loading_indicator';
                    errorMsg.textContent = '重新整理失敗,請重試';
                    errorMsg.style.textAlign = 'center';
                    errorMsg.style.padding = '20px';
                    errorMsg.style.color = 'var(--error-color)';
                    contentContainer.appendChild(errorMsg);
                } finally {
                    setTimeout(() => {
                        refreshBtn.style.transform = '';
                        refreshBtn.style.transition = '';
                    }, 500);
                }
            });
            this.eventCleanups.push(refreshCleanup);

            // 新增關閉事件
            const closeCleanup = EventManager.addDOMListener(closeBtn, 'click', () => {
                PopupManager.closeAllPopups();
            });
            this.eventCleanups.push(closeCleanup);

            // 新增搜尋事件
            const searchCleanup = EventManager.addDOMListener(searchInput, 'input', (e) => {
                const value = e.target.value;
                clearBtn.style.display = value.length > 0 ? 'flex' : 'none';

                if (this.searchTimeout) {
                    clearTimeout(this.searchTimeout);
                }
                this.searchTimeout = setTimeout(() => {
                    this._handleSearch(value.toLowerCase());
                }, 300);
            });
            this.eventCleanups.push(searchCleanup);

            // 新增搜尋框聚焦和點選事件，防止彈窗關閉
            const searchFocusCleanup = EventManager.addDOMListener(searchInput, 'focus', (e) => {
                e.stopPropagation();
            });
            this.eventCleanups.push(searchFocusCleanup);

            const searchClickCleanup = EventManager.addDOMListener(searchInput, 'click', (e) => {
                e.stopPropagation();
            });
            this.eventCleanups.push(searchClickCleanup);

            // 組裝標題欄 - 修改組裝順序
            titleBar.appendChild(title);
            titleBar.appendChild(csvSelectorContainer); // 新增CSV選擇器
            titleBar.appendChild(searchContainer);
            titleBar.appendChild(actions);
            // 移除了舊的管理按鈕
            actions.appendChild(refreshBtn);
            actions.appendChild(closeBtn);

            // 建立內容容器
            const contentContainer = document.createElement('div');
            contentContainer.style.display = 'flex';
            contentContainer.style.flexDirection = 'column';
            contentContainer.style.flex = '1';
            contentContainer.style.overflow = 'hidden';
            contentContainer.style.minHeight = '350px'; // 設定最小高度，確保有足夠空間顯示載入狀態

            // 組裝彈窗
            popup.appendChild(titleBar);
            popup.appendChild(contentContainer);

            // 新增標籤彈窗特有的類名，用於識別
            popup.classList.add('tag_popup');

            // 恢復儲存的視窗大小或使用預設尺寸
            const savedSize = this.getPopupSize();
            if (savedSize) {
                popup.style.width = `${savedSize.width}px`;
                popup.style.height = `${savedSize.height}px`;
                // logger.debug(`[助手-標籤] 恢復視窗大小 | 寬:${savedSize.width}px | 高:${savedSize.height}px`);
            } else {
                popup.style.width = '600px';
                popup.style.height = '400px';
            }

            // 顯示彈窗
            PopupManager.showPopup({
                popup: popup,
                anchorButton: anchorButton,
                buttonInfo: buttonInfo,
                preventCloseOnElementTypes: ['tag_item', 'tag_item_text', 'tag_search_input'], // 阻止標籤和搜尋框關閉彈窗
                enableResize: true, // 啟用視窗大小調節功能
                onClose: () => {
                    try {
                        // 關閉時記住目前啟用的標籤頁
                        const activeTab = popup.querySelector('.popup_tab.active');
                        if (activeTab) {
                            const category = activeTab.getAttribute('data-category');
                            TagManager.setLastActiveTab(category);

                            // 儲存目前標籤頁中所有手風琴的展開狀態
                            const activeTabContent = popup.querySelector('.popup_tab_content.active');
                            if (activeTabContent) {
                                const accordions = activeTabContent.querySelectorAll('.tag_accordion');
                                accordions.forEach(accordion => {
                                    const accordionCategory = accordion.getAttribute('data-category');
                                    const header = accordion.querySelector('.tag_accordion_header');
                                    if (accordionCategory && header) {
                                        const isExpanded = header.classList.contains('active');
                                        TagManager.setAccordionState(category, accordionCategory, isExpanded);
                                    }
                                });
                            }
                        }
                    } catch (e) {
                        logger.error(`儲存彈窗狀態失敗: ${e.message}`);
                    }
                    this._cleanupEvents();
                    if (typeof onClose === 'function') {
                        onClose();
                    }
                }
            });

            // 顯示載入指示器
            const loadingIndicator = document.createElement('div');
            loadingIndicator.className = 'loading_indicator';
            loadingIndicator.textContent = '載入標籤資料...';
            loadingIndicator.style.textAlign = 'center';
            loadingIndicator.style.padding = '20px';
            loadingIndicator.style.color = 'var(--text-color-secondary)';
            contentContainer.appendChild(loadingIndicator);

            // 載入資料並建立標籤頁
            (async () => {
                try {
                    // 1. 取得CSV檔案列表
                    const files = await ResourceManager.getTagFileList();

                    // 2. 取得上次選擇的檔案
                    let selectedFile = await ResourceManager.getSelectedTagFile();

                    // 確保選擇的檔案在列表中
                    if (!files.includes(selectedFile) && files.length > 0) {
                        selectedFile = files[0];
                    }
                    this.currentCsvFile = selectedFile;

                    // 3. 填充下拉選單
                    csvMenuList.innerHTML = '';

                    // 設定目前選取檔案的顯示文字
                    csvSelectorLabel.textContent = selectedFile.replace('.csv', '');

                    files.forEach(file => {
                        const menuItem = document.createElement('li');
                        menuItem.className = 'pa-context-menu-item';
                        if (file === selectedFile) {
                            menuItem.classList.add('active');
                        }

                        const menuItemContent = document.createElement('div');
                        menuItemContent.className = 'pa-context-menu-item-content';

                        const label = document.createElement('span');
                        label.className = 'pa-context-menu-item-label';
                        label.textContent = file.replace('.csv', '');
                        menuItemContent.appendChild(label);

                        menuItem.appendChild(menuItemContent);

                        // 點選選單項切換CSV檔案
                        menuItem.addEventListener('click', async (e) => {
                            e.stopPropagation();

                            // 更新選取狀態
                            csvMenuList.querySelectorAll('.pa-context-menu-item').forEach(item => {
                                item.classList.remove('active');
                            });
                            menuItem.classList.add('active');

                            // 更新顯示文字
                            csvSelectorLabel.textContent = file.replace('.csv', '');

                            // 關閉選單
                            closeCsvMenu();

                            // 切換CSV檔案
                            await handleCsvChange(file);
                        });

                        csvMenuList.appendChild(menuItem);
                    });

                    // 4. 載入標籤資料和收藏
                    const [tagData, favorites] = await Promise.all([
                        ResourceManager.loadTagsCsv(selectedFile),
                        ResourceManager.getFavorites()
                    ]);

                    this.favorites = favorites;

                    // 移除載入指示器
                    if (loadingIndicator.parentNode) {
                        loadingIndicator.parentNode.removeChild(loadingIndicator);
                    }

                    // 5. 建立標籤頁
                    // 更新靜態資料引用
                    TagManager.tagData = tagData;
                    this._createTabsWithSpecialCategories(tagData, favorites, contentContainer, nodeId, inputId);

                } catch (error) {
                    logger.error(`初始化標籤彈窗失敗: ${error.message}`);
                    loadingIndicator.textContent = '載入失敗，請重試';
                }
            })();

        } catch (error) {
            logger.error(`標籤彈窗建立失敗: ${error.message}`);
            this._cleanupAll();
        }
    }

    /**
     * 建立特殊標籤頁結構（包含正常標籤、自訂標籤和已插入標籤）
     */
    static _createTabsWithSpecialCategories(tagData, userTagData, container, nodeId, inputId) {
        // 建立標籤頁框架
        const tabsContainer = document.createElement('div');
        tabsContainer.className = 'popup_tabs_container';

        // 建立標籤滾動區域
        const tabsScroll = document.createElement('div');
        tabsScroll.className = 'popup_tabs_scroll';

        // 建立標籤欄
        const tabs = document.createElement('div');
        tabs.className = 'popup_tabs';

        // 建立內容區域
        const tabContents = document.createElement('div');
        tabContents.className = 'tag_category_container';
        tabContents.style.overflow = 'hidden';
        tabContents.style.display = 'flex';
        tabContents.style.flexDirection = 'column';

        // 建立左右滾動指示器
        const leftIndicator = document.createElement('div');
        leftIndicator.className = 'tabs_scroll_indicator left';
        const leftIconSpan = document.createElement('span');
        leftIconSpan.className = 'pi pi-angle-left scroll_indicator_icon';
        leftIndicator.appendChild(leftIconSpan);
        leftIndicator.style.display = 'none';

        const rightIndicator = document.createElement('div');
        rightIndicator.className = 'tabs_scroll_indicator right';
        const rightIconSpan = document.createElement('span');
        rightIconSpan.className = 'pi pi-angle-right scroll_indicator_icon';
        rightIndicator.appendChild(rightIconSpan);
        rightIndicator.style.display = 'none';

        // 更新指示器狀態的函式
        const updateIndicators = () => {
            const canScroll = tabsScroll.scrollWidth > tabsScroll.clientWidth;
            if (!canScroll) {
                leftIndicator.style.display = 'none';
                rightIndicator.style.display = 'none';
                return;
            }
            // 使用更大的閾值（8畫素）確保邊界情況下能正確隱藏
            const scrollLeft = tabsScroll.scrollLeft;
            const maxScroll = tabsScroll.scrollWidth - tabsScroll.clientWidth;

            leftIndicator.style.display = scrollLeft > 8 ? 'flex' : 'none';
            rightIndicator.style.display = scrollLeft < (maxScroll - 8) ? 'flex' : 'none';
        };

        // 新增滾動指示器點選事件 - 每次滾動一個標籤
        const leftClickCleanup = EventManager.addDOMListener(leftIndicator, 'click', () => {
            // 取得所有標籤
            const allTabs = tabs.querySelectorAll('.popup_tab');
            if (allTabs.length === 0) return;

            // 找到目前第一個可見的標籤
            const scrollRect = tabsScroll.getBoundingClientRect();
            let firstVisibleTab = null;

            for (const tab of allTabs) {
                const tabRect = tab.getBoundingClientRect();
                // 如果標籤的右邊緣在可視區域內，說明它至少部分可見
                if (tabRect.right > scrollRect.left + 10) {
                    firstVisibleTab = tab;
                    break;
                }
            }

            // 找到前一個標籤
            if (firstVisibleTab) {
                const currentIndex = Array.from(allTabs).indexOf(firstVisibleTab);
                if (currentIndex > 0) {
                    const prevTab = allTabs[currentIndex - 1];
                    prevTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
                    // 滾動完成後更新指示器狀態（使用更長的延遲確保動畫完成）
                    setTimeout(updateIndicators, 600);
                }
            }
        });

        const rightClickCleanup = EventManager.addDOMListener(rightIndicator, 'click', () => {
            // 取得所有標籤
            const allTabs = tabs.querySelectorAll('.popup_tab');
            if (allTabs.length === 0) return;

            // 找到目前最後一個可見的標籤
            const scrollRect = tabsScroll.getBoundingClientRect();
            let lastVisibleTab = null;

            for (let i = allTabs.length - 1; i >= 0; i--) {
                const tab = allTabs[i];
                const tabRect = tab.getBoundingClientRect();
                // 如果標籤的左邊緣在可視區域內，說明它至少部分可見
                if (tabRect.left < scrollRect.right - 10) {
                    lastVisibleTab = tab;
                    break;
                }
            }

            // 找到下一個標籤
            if (lastVisibleTab) {
                const currentIndex = Array.from(allTabs).indexOf(lastVisibleTab);
                if (currentIndex < allTabs.length - 1) {
                    const nextTab = allTabs[currentIndex + 1];
                    nextTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'end' });
                    // 滾動完成後更新指示器狀態（使用更長的延遲確保動畫完成）
                    setTimeout(updateIndicators, 600);
                }
            }
        });

        // 監聽滾動事件，控制滾動指示器的顯示/隱藏
        const scrollCleanup = EventManager.addDOMListener(tabsScroll, 'scroll', updateIndicators);

        // 監聽視窗大小調整事件
        const resizeObserver = new ResizeObserver(() => {
            updateIndicators();
        });
        resizeObserver.observe(container);

        // 新增清理函式
        const resizeCleanup = () => {
            resizeObserver.disconnect();
        };

        this.eventCleanups.push(leftClickCleanup, rightClickCleanup, scrollCleanup, resizeCleanup);

        // 新增滾動指示器
        tabsContainer.appendChild(leftIndicator);
        tabsContainer.appendChild(tabsScroll);
        tabsContainer.appendChild(rightIndicator);

        // 將標籤欄新增到滾動區域
        tabsScroll.appendChild(tabs);

        // 將標籤頁容器和內容區域新增到主容器
        container.appendChild(tabsContainer);
        container.appendChild(tabContents);

        // 取得所有標籤頁，重新排序將"⭐️"放在最前面
        const normalTabs = Object.keys(tagData);
        const allTabs = ['⭐️', ...normalTabs, '已插入'];
        // 記憶上次啟用的標籤頁
        let activeTabIndex = 1; // 預設第二個標籤（即tags.json的第一個類別）
        const lastCategory = this.getLastActiveTab();
        if (lastCategory && allTabs.includes(lastCategory)) {
            activeTabIndex = allTabs.indexOf(lastCategory);
        }

        // 建立所有標籤頁但不立即載入內容
        allTabs.forEach((category, index) => {
            // 建立標籤
            const tab = document.createElement('div');
            tab.className = 'popup_tab';
            tab.textContent = category;
            tab.setAttribute('data-category', category);

            // 第一個標籤預設啟用
            if (index === activeTabIndex) {
                tab.classList.add('active');
            }

            // 新增標籤點選事件
            const tabClickCleanup = EventManager.addDOMListener(tab, 'click', () => {
                const currentActiveTab = tabs.querySelector('.popup_tab.active');
                if (currentActiveTab === tab) return;

                if (currentActiveTab) {
                    currentActiveTab.classList.add('exiting');
                    const animationEndHandler = () => {
                        currentActiveTab.classList.remove('active', 'exiting');
                        currentActiveTab.removeEventListener('transitionend', animationEndHandler);
                    };
                    currentActiveTab.addEventListener('transitionend', animationEndHandler);
                }

                tabContents.querySelectorAll('.popup_tab_content').forEach(c => {
                    c.classList.remove('active');
                    c.style.display = 'none';
                });

                tab.classList.add('active');

                const contentId = tab.getAttribute('data-category');
                const content = tabContents.querySelector(`.popup_tab_content[data-category="${contentId}"]`);
                if (content) {
                    content.classList.add('active');
                    content.style.display = 'block';

                    // 記憶目前選擇的標籤頁
                    TagManager.setLastActiveTab(contentId);

                    // 對於特殊標籤頁，每次點選都重新載入
                    if (contentId === '⭐️') {
                        this._loadCategoryContent(content, userTagData, 'favorites');
                    } else if (contentId === '已插入') {
                        this._loadInsertedTagsContent(content);
                    }
                    // 對於普通標籤頁，僅在首次載入
                    else if (content.getAttribute('data-loaded') !== 'true') {
                        this._loadCategoryContent(content, tagData[contentId], contentId);
                    }
                }

                // 確保選取的標籤完全可見
                const tabRect = tab.getBoundingClientRect();
                const scrollRect = tabsScroll.getBoundingClientRect();

                const isFullyVisible =
                    tabRect.left >= scrollRect.left &&
                    tabRect.right <= scrollRect.right;

                if (!isFullyVisible) {
                    if (tabRect.left < scrollRect.left) {
                        tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
                    } else if (tabRect.right > scrollRect.right) {
                        tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'end' });
                    }
                }
            });

            this.eventCleanups.push(tabClickCleanup);

            // 新增右鍵選單事件（特殊分類除外）
            const specialCategories = ['⭐️', 'favorites', '已插入'];
            if (!specialCategories.includes(category)) {
                const tabContextMenuCleanup = EventManager.addDOMListener(tab, 'contextmenu', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this._showCategoryContextMenu(e, category, true, null);
                });
                this.eventCleanups.push(tabContextMenuCleanup);
            }

            tabs.appendChild(tab);

            // 建立內容區域
            const content = document.createElement('div');
            content.className = 'popup_tab_content';
            content.setAttribute('data-category', category);
            content.setAttribute('data-loaded', 'false'); // 標記為未載入
            content.style.flex = '1';
            content.style.display = 'none';

            // 第一個內容預設顯示
            if (index === activeTabIndex) {
                content.classList.add('active');
                content.style.display = 'block';
            }

            tabContents.appendChild(content);
        });

        // ---在 Tab 欄末尾新增"新建分類"按鈕---
        const addTabButton = document.createElement('div');
        addTabButton.className = 'popup_tab add_category_tab';
        addTabButton.title = '新建分類';

        const addTabIcon = document.createElement('span');
        addTabIcon.className = 'pi pi-plus';
        addTabButton.appendChild(addTabIcon);

        const addTabBtnClickCleanup = EventManager.addDOMListener(addTabButton, 'click', (e) => {
            e.stopPropagation();
            this._handleAddCategory(addTabButton, null, tabs, tabContents, tagData);
        });
        this.eventCleanups.push(addTabBtnClickCleanup);
        tabs.appendChild(addTabButton);

        // ---初始化 Tab 欄拖拽排序---
        if (this.Sortable) {
            const tabsSortable = new this.Sortable(tabs, {
                animation: 150,
                ghostClass: 'tag-ghost',
                draggable: '.popup_tab:not(.add_category_tab)', // 排除新增按鈕
                delay: 50,
                onEnd: async (evt) => {
                    const { oldIndex, newIndex } = evt;
                    if (oldIndex === newIndex) return;

                    // 取得目前所有 Tab 的新順序
                    const newOrder = Array.from(tabs.querySelectorAll('.popup_tab:not(.add_category_tab)'))
                        .map(tab => tab.getAttribute('data-category'));

                    // 重新排列 tagData
                    const newTagData = {};

                    // 按照新順序重建資料物件
                    newOrder.forEach(category => {
                        // 特殊分類 (⭐️, 已插入) 不在 tagData 中，跳過
                        if (category !== '⭐️' && category !== '已插入' && tagData[category]) {
                            newTagData[category] = tagData[category];
                        }
                    });

                    // 確保沒有遺漏的資料（以防萬一）
                    Object.keys(tagData).forEach(category => {
                        if (!newTagData[category]) {
                            newTagData[category] = tagData[category];
                        }
                    });

                    // 更新記憶體中的資料
                    TagManager.tagData = newTagData;

                    // 持久化到 CSV
                    const filename = this.currentCsvFile || await ResourceManager.getSelectedTagFile();
                    if (filename) {
                        const success = await ResourceManager.saveTagsCsv(filename, newTagData);
                        if (success) {
                            app.extensionManager.toast.add({
                                severity: "success",
                                summary: "排序已儲存",
                                detail: "分類顯示順序已更新",
                                life: 2000
                            });
                        }
                    }
                }
            });
            this.sortables.push(tabsSortable);
        }

        // 初始化滾動指示器，並自動定位到啟用的標籤頁
        setTimeout(() => {
            const canScroll = tabsScroll.scrollWidth > tabsScroll.clientWidth;
            if (canScroll) {
                // 找到啟用的標籤頁
                const activeTab = tabs.querySelector('.popup_tab.active');
                if (activeTab) {
                    // 將啟用的標籤頁滾動到可見區域
                    activeTab.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'center' });
                }

                // 等待滾動完成後，更新滾動指示器顯示狀態
                setTimeout(updateIndicators, 50);
            }
        }, 50);

        // 載入第一個啟用的標籤頁內容
        const firstContent = tabContents.querySelector('.popup_tab_content.active');
        if (firstContent) {
            const firstCategory = firstContent.getAttribute('data-category');
            // 初始啟用的標籤頁也進行記憶
            TagManager.setLastActiveTab(firstCategory);
            if (firstCategory === '⭐️') {
                this._loadCategoryContent(firstContent, userTagData, 'favorites');
            } else if (firstCategory === '已插入') {
                this._loadInsertedTagsContent(firstContent);
            } else {
                this._loadCategoryContent(firstContent, tagData[firstCategory], firstCategory);
            }
        }

        // 更新標籤狀態
        setTimeout(() => {
            this.compareInputWithCache(nodeId, inputId, true);
        }, 100);
    }

    /**
     * 處理搜尋
     */
    static _handleSearch(searchText) {
        const tagItems = document.querySelectorAll('.tag_item');
        const accordions = document.querySelectorAll('.tag_accordion');
        const tabs = document.querySelectorAll('.popup_tab');
        const tabContents = document.querySelectorAll('.popup_tab_content');
        const popup = document.querySelector('.popup_container');
        const tabsContainer = document.querySelector('.popup_tabs_container');
        const tagCategoryContainers = document.querySelectorAll('.tag_category_container');

        // 搜尋結果容器class
        const SEARCH_RESULT_CLASS = 'tag_search_result_list';
        let searchResultList = document.querySelector('.' + SEARCH_RESULT_CLASS);

        if (!searchText) {
            // 恢復原有內容
            if (searchResultList) searchResultList.remove();

            // 恢復標籤頁容器
            if (tabsContainer) {
                tabsContainer.style.display = '';
                tabsContainer.style.visibility = '';
            }

            // 恢復所有相關容器
            tagCategoryContainers.forEach(container => {
                container.style.display = '';
                container.style.visibility = '';
            });

            // 恢復標籤項
            tagItems.forEach(item => {
                item.style.display = '';
                item.style.pointerEvents = '';
            });

            // 恢復手風琴
            accordions.forEach(accordion => {
                accordion.style.display = '';
                accordion.style.pointerEvents = '';
            });

            // 恢復標籤頁
            tabs.forEach(tab => {
                tab.style.display = '';
                tab.style.pointerEvents = '';
            });

            // 恢復標籤頁內容
            tabContents.forEach(content => {
                if (content.classList.contains('active')) {
                    content.style.display = 'block';
                } else {
                    content.style.display = 'none';
                }
                content.style.pointerEvents = '';
            });

            // 重置捲軸
            const tabsScroll = document.querySelector('.popup_tabs_scroll');
            if (tabsScroll) {
                const activeTab = document.querySelector('.popup_tab.active');
                if (activeTab) {
                    activeTab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
                } else {
                    tabsScroll.scrollLeft = 0;
                }
                setTimeout(() => {
                    tabsScroll.dispatchEvent(new Event('scroll'));
                }, 100);
            }

            // 重新更新標籤狀態，確保點選功能正常
            setTimeout(() => {
                this.compareInputWithCache(this.currentNodeId, this.currentInputId, true);
            }, 50);

            return;
        }

        // 有搜尋內容時，徹底隱藏原有內容和tabs欄
        if (tabsContainer) {
            tabsContainer.style.display = 'none';
            tabsContainer.style.visibility = 'hidden';
        }

        // 隱藏所有分類容器
        tagCategoryContainers.forEach(container => {
            container.style.display = 'none';
            container.style.visibility = 'hidden';
        });

        // 隱藏標籤頁內容
        tabContents.forEach(content => {
            content.style.display = 'none';
            content.style.pointerEvents = 'none';
        });

        // 隱藏標籤頁
        tabs.forEach(tab => {
            tab.style.display = 'none';
            tab.style.pointerEvents = 'none';
        });

        // 隱藏手風琴
        accordions.forEach(accordion => {
            accordion.style.display = 'none';
            accordion.style.pointerEvents = 'none';
        });

        // 移除舊的搜尋結果容器
        if (searchResultList) searchResultList.remove();

        // 建立新的搜尋結果容器
        searchResultList = document.createElement('div');
        searchResultList.className = SEARCH_RESULT_CLASS;

        // 從原始資料中搜尋標籤，而不是從DOM中搜尋
        this._searchFromData(searchText, searchResultList).then(() => {
            // 搜尋完成後重新整理標籤狀態
            setTimeout(() => {
                this.refreshSearchResultsState();
            }, 10);
        }).catch(error => {
            logger.error(`搜尋處理失敗: ${error.message}`);
        });

        // 插入到內容區（搜尋框下方）
        // 先嚐試找到彈窗的主內容容器（標題欄的下一個兄弟元素）
        const titleBar = popup.querySelector('.popup_title_bar');
        let contentContainer = null;

        if (titleBar && titleBar.nextElementSibling) {
            contentContainer = titleBar.nextElementSibling;
        } else {
            // 備用方案：查詢包含標籤頁的容器
            contentContainer = popup.querySelector('.tag_category_container')?.parentElement ||
                popup.querySelector('[class*="tab_content"]')?.parentElement;
        }

        if (contentContainer) {
            contentContainer.appendChild(searchResultList);
        } else {
            logger.error('無法找到合適的容器來插入搜尋結果');
        }
    }

    /**
     * 從原始資料中搜尋標籤
     * @param {string} searchText 搜尋文字
     * @param {HTMLElement} searchResultList 搜尋結果容器
     */
    static async _searchFromData(searchText, searchResultList) {
        try {
            // 取得原始標籤資料
            const [tagData, userTagData] = await Promise.all([
                ResourceManager.getTagData(),
                ResourceManager.getUserTagData()
            ]);

            let matchCount = 0;

            // 搜尋系統標籤
            matchCount += this._searchInDataObject(tagData, searchText, searchResultList, []);

            // 搜尋使用者自訂標籤（⭐️標籤頁）
            matchCount += this._searchInDataObject(userTagData, searchText, searchResultList, ['⭐️']);

            // 搜尋已插入標籤
            matchCount += this._searchInsertedTags(searchText, searchResultList);

            // 無結果提示
            if (matchCount === 0) {
                const empty = document.createElement('div');
                empty.textContent = '無匹配標籤';
                empty.className = 'search_empty_message';
                searchResultList.appendChild(empty);
            }

        } catch (error) {
            logger.error(`搜尋標籤資料失敗: ${error.message}`);
            const errorMessage = document.createElement('div');
            errorMessage.textContent = '搜尋失敗，請重試';
            errorMessage.className = 'search_empty_message';
            searchResultList.appendChild(errorMessage);
        }
    }

    /**
     * 在資料物件中遞迴搜尋標籤
     * @param {Object} dataObj 資料物件
     * @param {string} searchText 搜尋文字
     * @param {HTMLElement} container 結果容器
     * @param {Array} categoryPath 分類路徑
     * @returns {number} 匹配的標籤數量
     */
    static _searchInDataObject(dataObj, searchText, container, categoryPath = [], onMatch) {
        let localMatchCount = 0;

        for (const [key, value] of Object.entries(dataObj)) {
            if (typeof value === 'string') {
                // 這是一個標籤
                const tagName = key;
                const tagValue = value;
                const matches = tagName.toLowerCase().includes(searchText) ||
                    tagValue.toLowerCase().includes(searchText);

                if (matches) {
                    // 建立標籤元素
                    const tagElement = this._createSearchResultTag(tagName, tagValue, [...categoryPath]);
                    container.appendChild(tagElement);
                    localMatchCount++;
                }
            } else if (typeof value === 'object' && value !== null) {
                // 這是一個分類，遞迴搜尋
                const childMatchCount = this._searchInDataObject(value, searchText, container, [...categoryPath, key]);
                localMatchCount += childMatchCount;
            }
        }

        if (onMatch) {
            onMatch(localMatchCount);
        }

        return localMatchCount;
    }

    /**
     * 搜尋已插入標籤
     * @param {string} searchText 搜尋文字
     * @param {HTMLElement} container 結果容器
     * @returns {number} 匹配的標籤數量
     */
    static _searchInsertedTags(searchText, container) {
        let matchCount = 0;
        const cache = TagCacheService.getTagCache(this.currentNodeId, this.currentInputId);

        if (cache && cache.size > 0) {
            cache.forEach((formatInfo, tagValue) => {
                // 嘗試從已載入的DOM中找到對應的標籤名
                let tagName = tagValue; // 預設使用值作為名稱

                // 查詢已載入的標籤元素來取得顯示名稱
                const existingTag = document.querySelector(`.tag_item[data-value="${tagValue}"]`);
                if (existingTag) {
                    tagName = existingTag.getAttribute('data-name') || tagValue;
                }

                const matches = tagName.toLowerCase().includes(searchText) ||
                    tagValue.toLowerCase().includes(searchText);

                if (matches) {
                    const tagElement = this._createSearchResultTag(tagName, tagValue, ['已插入']);
                    container.appendChild(tagElement);
                    matchCount++;
                }
            });
        }

        return matchCount;
    }

    /**
     * 建立搜尋結果標籤元素
     * @param {string} tagName 標籤名稱
     * @param {string} tagValue 標籤值
     * @param {Array} categoryPath 分類路徑
     * @returns {HTMLElement} 標籤元素
     */
    static _createSearchResultTag(tagName, tagValue, categoryPath) {
        const tagItem = document.createElement('div');
        tagItem.className = 'tag_item search_result_tag_item';
        tagItem.setAttribute('data-name', tagName);
        tagItem.setAttribute('data-value', tagValue);
        // 確保搜尋結果也包含目前的分類上下文（目前檔案）
        if (this.currentCsvFile) {
            tagItem.setAttribute('data-category', this.currentCsvFile);
        }

        const tagText = document.createElement('span');
        tagText.className = 'tag_item_text';
        tagText.textContent = tagName;
        tagItem.appendChild(tagText);

        // 檢查標籤是否已使用
        if (this.isTagUsed(tagValue, this.currentNodeId, this.currentInputId)) {
            tagItem.classList.add('used');
        }

        // 新增滑鼠事件監聽
        const mouseEnterCleanup = EventManager.addDOMListener(tagItem, 'mouseenter', () => {
            const tooltipContent = `${tagValue}\n<span class="tooltip_path">類別: ${categoryPath.join(' > ')}</span>`;
            this._showTooltip(tagItem, tooltipContent);
        });

        const mouseLeaveCleanup = EventManager.addDOMListener(tagItem, 'mouseleave', () => {
            this._hideTooltip();
        });

        // 新增點選事件
        const tagClickCleanup = EventManager.addDOMListener(tagItem, 'click', (e) => {
            this.handleTagClick(tagItem, tagName, tagValue, e);
        });

        this.eventCleanups.push(mouseEnterCleanup, mouseLeaveCleanup, tagClickCleanup);

        return tagItem;
    }

    /**
     * 隱藏標籤彈窗
     */
    static hideTagPopup() {
        // 清理事件監聽
        this._cleanupEvents();

        // 使用PopupManager關閉所有彈窗
        PopupManager.closeAllPopups();
    }

    /**
     * 清理所有相關資源
     */
    static _cleanupAll() {
        // 清理事件監聽
        this._cleanupEvents();

        // 使用PopupManager關閉所有彈窗
        PopupManager.closeAllPopups();
    }

    /**
     * 清理所有事件監聽
     */
    static _cleanupEvents() {
        // 執行並清空所有事件清理函式
        if (this.eventCleanups.length > 0) {
            this.eventCleanups.forEach(cleanup => {
                if (typeof cleanup === 'function') {
                    cleanup();
                }
            });
            this.eventCleanups = [];
        }
    }

    /**
     * 更新所有標籤的狀態
     */
    static updateAllTagsState(nodeId, inputId) {
        const mapping = UIToolkit._findMapping(nodeId, inputId, (nodeId === this.currentNodeId && inputId === this.currentInputId) ? this.currentWidgetKey : null);
        if (!mapping || !mapping.inputEl) return;

        const inputValue = mapping.inputEl.value;
        const startTime = performance.now();

        // 清空已使用標籤對映
        this.usedTags.clear();

        // 取得所有標籤元素，包括所有標籤頁中的標籤
        const tagItems = document.querySelectorAll('.tag_item');
        let checkedCount = 0;
        let matchedCount = 0;

        // 檢查每個標籤是否在輸入框中
        tagItems.forEach(tagItem => {
            const tagValue = tagItem.getAttribute('data-value');
            if (!tagValue) return;

            checkedCount++;

            // 檢查是否在輸入框中
            const isUsed = TagCacheService.isTagInInput(nodeId, inputId, tagValue, inputValue);

            if (isUsed) {
                matchedCount++;
            }

            // 更新狀態
            this.updateTagState(tagItem, isUsed);

            // 如果已使用，新增到對映
            if (isUsed) {
                this.usedTags.set(tagValue, tagItem);
            }
        });

        const endTime = performance.now();
        // logger.debug(`標籤狀態 | 動作:更新所有 | 節點:${nodeId} | 輸入框:${inputId} | 檢查數量:${checkedCount} | 匹配數量:${matchedCount} | 耗時:${(endTime - startTime).toFixed(2)}ms`);
    }

    /**
     * 新增輔助方法：統計標籤總數
     */
    static _countTags(tagData) {
        let count = 0;
        const countTagsInObject = (obj) => {
            for (const key in obj) {
                if (typeof obj[key] === 'string') {
                    count++;
                } else if (typeof obj[key] === 'object' && obj[key] !== null) {
                    countTagsInObject(obj[key]);
                }
            }
        };
        countTagsInObject(tagData);
        return count;
    }

    /**
     * 重新整理搜尋結果中的標籤狀態
     * 注意：不在此處繫結點選事件，避免與建立時的事件重複導致觸發兩次（插入後又被移除）。
     */
    static refreshSearchResultsState() {
        // 取得搜尋結果中的所有標籤
        const searchResultTags = document.querySelectorAll('.search_result_tag_item');

        // 更新每個搜尋結果標籤的狀態
        searchResultTags.forEach(tagItem => {
            const tagValue = tagItem.getAttribute('data-value');
            if (!tagValue) return;

            // 檢查是否已使用
            const isUsed = this.isTagUsed(tagValue, this.currentNodeId, this.currentInputId);

            // 更新狀態
            this.updateTagState(tagItem, isUsed);
        });
    }

    /**
     * 建立收藏夾內容
     */


    /**
     * 載入已插入標籤內容
     */
    static _loadInsertedTagsContent(container) {
        container.innerHTML = ''; // 清空內容
        container.setAttribute('data-loaded', 'true');

        // 建立內容包裝器
        const contentWrapper = document.createElement('div');
        contentWrapper.className = 'tag_content_wrapper visible';

        // 建立標籤容器
        const tagsContainer = document.createElement('div');
        tagsContainer.className = 'inserted_tags_container';
        tagsContainer.style.padding = '10px';
        tagsContainer.style.display = 'flex';
        tagsContainer.style.flexWrap = 'wrap';
        tagsContainer.style.gap = '8px';

        // 取得已使用的標籤
        const usedTags = new Map();

        // 從輸入框中取得標籤
        const mapping = UIToolkit._findMapping(this.currentNodeId, this.currentInputId, this.currentWidgetKey);

        if (mapping && mapping.inputEl) {
            // 從標籤快取中取得所有標籤
            const tagCache = TagCacheService.getTagCache(this.currentNodeId, this.currentInputId);

            if (tagCache && tagCache.size > 0) {
                // 取得輸入框內容
                const inputValue = mapping.inputEl.value;

                // 遍歷快取，檢查哪些標籤在輸入框中
                tagCache.forEach((formats, rawTag) => {
                    // 檢查標籤是否在輸入框中
                    if (TagCacheService.isTagInInput(this.currentNodeId, this.currentInputId, rawTag, inputValue)) {
                        // 標籤在輸入框中，新增到已使用標籤列表
                        usedTags.set(rawTag, formats);
                    }
                });
            }
        }

        if (usedTags.size === 0) {
            // 如果沒有已插入標籤
            const emptyMessage = document.createElement('div');
            emptyMessage.className = 'empty_tags_message';
            emptyMessage.textContent = '沒有已插入標籤';
            emptyMessage.style.textAlign = 'center';
            emptyMessage.style.padding = '20px';
            emptyMessage.style.color = 'var(--text-color-secondary)';

            contentWrapper.appendChild(emptyMessage);
        } else {
            // 載入標籤資料，用於查詢中文名稱
            Promise.all([
                ResourceManager.getTagData(),
                ResourceManager.getUserTagData()
            ]).then(([tagData, userTagData]) => {
                // 建立標籤名稱對映表 (英文值 -> 中文名)
                const tagNameMap = new Map();

                // 遞迴函式，用於從標籤資料中提取標籤名稱對映
                const extractTagNames = (data) => {
                    for (const key in data) {
                        const value = data[key];
                        if (typeof value === 'string') {
                            // 找到一個標籤，新增到對映表 (值 -> 名稱)
                            tagNameMap.set(value, key);
                        } else if (typeof value === 'object' && value !== null) {
                            // 遞迴處理子分類
                            extractTagNames(value);
                        }
                    }
                };

                // 從標準標籤和使用者標籤中提取名稱對映
                extractTagNames(tagData);
                extractTagNames(userTagData);

                // 如果有已插入標籤，建立標籤元素
                usedTags.forEach((formats, rawTag) => {
                    const tagItem = document.createElement('div');
                    tagItem.className = 'tag_item used';
                    tagItem.setAttribute('data-value', rawTag);

                    // 查詢標籤的中文名稱，如果找不到則使用原始值
                    const tagName = tagNameMap.get(rawTag) || rawTag;
                    tagItem.setAttribute('data-name', tagName);

                    const tagText = document.createElement('span');
                    tagText.className = 'tag_item_text';
                    tagText.textContent = tagName; // 使用中文名稱

                    tagItem.appendChild(tagText);

                    // 新增滑鼠事件監聽
                    const mouseEnterCleanup = EventManager.addDOMListener(tagItem, 'mouseenter', () => {
                        this._showTooltip(tagItem, rawTag); // 顯示原始值作為提示
                    });

                    const mouseLeaveCleanup = EventManager.addDOMListener(tagItem, 'mouseleave', () => {
                        this._hideTooltip();
                    });

                    // 新增點選事件 - 移除標籤
                    const tagClickCleanup = EventManager.addDOMListener(tagItem, 'click', (e) => {
                        // 先隱藏tooltip
                        this._hideTooltip();
                        this.handleTagClick(tagItem, tagName, rawTag, e);
                        // 移除後，重新載入已插入標籤
                        setTimeout(() => {
                            // 重新載入已插入標籤頁
                            this._loadInsertedTagsContent(container);
                            // 更新所有標籤頁中的標籤狀態
                            this.updateAllTagsState(this.currentNodeId, this.currentInputId);
                            // 如果目前在搜尋狀態，也要更新搜尋結果中的標籤狀態
                            const searchResultList = document.querySelector('.tag_search_result_list');
                            if (searchResultList) {
                                this.refreshSearchResultsState();
                            }
                        }, 100);
                    });

                    this.eventCleanups.push(mouseEnterCleanup, mouseLeaveCleanup, tagClickCleanup);

                    tagsContainer.appendChild(tagItem);
                });

                contentWrapper.appendChild(tagsContainer);
                container.appendChild(contentWrapper);
            }).catch(error => {
                // 處理錯誤情況
                logger.error(`載入已插入標籤失敗: ${error.message}`);

                const errorMessage = document.createElement('div');
                errorMessage.className = 'error_message';
                errorMessage.textContent = '載入已插入標籤失敗';
                errorMessage.style.textAlign = 'center';
                errorMessage.style.padding = '20px';
                errorMessage.style.color = '#ff6b6b';

                contentWrapper.appendChild(errorMessage);
                container.appendChild(contentWrapper);
            });
        }

        if (usedTags.size === 0) {
            container.appendChild(contentWrapper);
        }
    }
}

export { TagManager };