import { app } from "../../../scripts/app.js";
import { EventManager } from "../utils/eventManager.js";
import "../lib/Sortable.min.js";

/**
 * 除錯開關：禁止自動摺疊
 * 在控制檯輸入 window.PA_DEBUG_NO_COLLAPSE = true 可禁止自動摺疊
 * 輸入 window.PA_DEBUG_NO_COLLAPSE = false 可恢復自動摺疊
 */
window.PA_DEBUG_NO_COLLAPSE = window.PA_DEBUG_NO_COLLAPSE || false;

// 錨點位置列舉
export const ANCHOR_POSITION = {
    TOP_LEFT_H: 'top-left-h',
    TOP_LEFT_V: 'top-left-v',
    TOP_CENTER_H: 'top-center-h',
    TOP_RIGHT_H: 'top-right-h',
    TOP_RIGHT_V: 'top-right-v',
    RIGHT_CENTER_V: 'right-center-v',
    BOTTOM_RIGHT_H: 'bottom-right-h',
    BOTTOM_RIGHT_V: 'bottom-right-v',
    BOTTOM_CENTER_H: 'bottom-center-h',
    BOTTOM_LEFT_H: 'bottom-left-h',
    BOTTOM_LEFT_V: 'bottom-left-v',
    LEFT_CENTER_V: 'left-center-v'
};

export class AssistantContainer {
    constructor(options = {}) {
        this.nodeId = options.nodeId;
        this.type = options.type || 'prompt'; // 'prompt' or 'image'
        this.anchorPosition = options.anchorPosition || ANCHOR_POSITION.BOTTOM_RIGHT_H;
        this.offset = options.offset || { x: 0, y: 0 };
        this.enableDragSort = options.enableDragSort !== false;

        // 回撥函式
        this.onButtonOrderChange = options.onButtonOrderChange;
        this.shouldCollapse = options.shouldCollapse;

        // 狀態
        this.isCollapsed = true;
        this.isTransitioning = false;
        this.isDestroyed = false;
        this.buttons = [];
        this.element = null;
        this.container = null;
        this.hoverArea = null;
        this.indicator = null;
        this.content = null;

        // 定時器
        this._collapseTimer = null;
        this._expandTimer = null;

        // 事件清理函式
        this._cleanupFunctions = [];

        // Sortable 例項
        this._sortable = null;
    }

    render() {
        // 檢查是否已銷燬
        if (this.isDestroyed) return null;

        // 主容器
        this.element = document.createElement('div');
        this.element.className = `assistant-container-common ${this.type}-assistant-container`;

        // 懸停區域（不可見，用於檢測滑鼠進入/離開）
        this.hoverArea = document.createElement('div');
        this.hoverArea.className = 'assistant-hover-area';
        this.element.appendChild(this.hoverArea);

        // 指示器（圖示）
        this.indicator = document.createElement('div');
        this.indicator.className = `assistant-indicator ${this.type}-assistant-indicator`;

        // 新增入場動畫類
        this.indicator.classList.add('indicator-init');

        // 動畫結束後移除初始化類
        this.indicator.addEventListener('animationend', () => {
            this.indicator.classList.remove('indicator-init');
        }, { once: true });

        this.element.appendChild(this.indicator);

        // 按鈕內容容器
        this.content = document.createElement('div');
        this.content.className = 'assistant-content';
        this.element.appendChild(this.content);

        // 基於錨點的初始樣式
        this.updatePosition();

        // 繫結事件
        this._bindEvents();

        // 設定 Sortable
        if (this.enableDragSort) {
            this._setupSortable();
        }

        return this.element;
    }

    mount(parentElement) {
        if (parentElement) {
            parentElement.appendChild(this.element);
            // 掛載後強制迴流/更新尺寸
            requestAnimationFrame(() => this.updateDimensions());
        }
    }

    setIconContent(svgContent) {
        if (this.indicator) {
            this.indicator.innerHTML = svgContent;
        }
    }

    addButton(buttonElement, id) {
        if (!buttonElement) return;
        buttonElement.dataset.id = id; // 用於 Sortable

        // 設定按鈕索引，用於遞進動畫延遲
        const buttonIndex = this.buttons.length;
        buttonElement.style.setProperty('--button-index', buttonIndex);

        this.content.appendChild(buttonElement);
        this.buttons.push({ id, element: buttonElement });

        // 如果是分割線，根據目前佈局方向設定類名
        if (buttonElement.classList.contains('prompt-assistant-divider') ||
            buttonElement.classList.contains('image-assistant-divider')) {
            const isVertical = this.anchorPosition.endsWith('-v');
            if (isVertical) {
                buttonElement.classList.add('divider-horizontal');
            }
        }

        this.updateDimensions();
    }

    // 批次新增按鈕，如果已存在Sortable，則會遵循Sortable的邏輯（通常append）
    // 如果需要特定順序，應該在新增前排好序
    addButtons(buttonElementsWithIds) {
        buttonElementsWithIds.forEach(({ element, id }) => {
            this.addButton(element, id);
        });
    }

    // 清空按鈕
    clearButtons() {
        this.content.innerHTML = '';
        this.buttons = [];
    }

    setAnchorPosition(position) {
        if (Object.values(ANCHOR_POSITION).includes(position)) {
            this.anchorPosition = position;
            this.updatePosition();
        }
    }

    updatePosition() {
        if (!this.element) return;

        // 儲存目前展開/摺疊狀態
        const wasExpanded = !this.isCollapsed;

        // 重置類名，保持目前狀態
        const stateClass = wasExpanded ? 'expanded' : 'collapsed';
        this.element.className = `assistant-container-common ${this.type}-assistant-container ${stateClass}`;

        // 新增布局類名
        this.element.classList.add(`layout-${this.anchorPosition}`);

        // 確保內容容器的 Flex 方向正確
        const isVertical = this.anchorPosition.endsWith('-v');
        if (isVertical) {
            this.content.classList.add('flex-col');
            this.content.classList.remove('flex-row');
        } else {
            this.content.classList.add('flex-row');
            this.content.classList.remove('flex-col');
        }

        // 更新分割線類名：垂直佈局時新增 divider-horizontal 類
        this._updateDividerOrientation(isVertical);

        // 觸發尺寸重新計算
        this.updateDimensions();
    }

    // 更新分割線方向類名
    _updateDividerOrientation(isVertical) {
        if (!this.content) return;
        const dividers = this.content.querySelectorAll('.prompt-assistant-divider, .image-assistant-divider');
        dividers.forEach(divider => {
            if (isVertical) {
                divider.classList.add('divider-horizontal');
            } else {
                divider.classList.remove('divider-horizontal');
            }
        });
    }

    /**
     * 更新容器尺寸 (優化版：常量佈局模式)
     * 根據目前啟用的按鈕組合直接計算尺寸，避免 DOM 克隆測量帶來的開銷
     */
    updateDimensions() {
        if (!this.element || !this.content) return;

        // --- 1. 取得目前狀態統計 ---
        const buttons = Array.from(this.content.children).filter(el =>
            el.style.display !== 'none' &&
            !el.classList.contains('assistant-indicator')
        );

        const totalCount = buttons.length;
        if (totalCount === 0) return;

        // 統計功能組
        const hasHistoryGroup = buttons.some(el => el.dataset.id === 'history' || el.dataset.id === 'undo' || el.dataset.id === 'redo');
        const hasDivider = buttons.some(el => el.classList.contains('prompt-assistant-divider') || el.classList.contains('image-assistant-divider'));

        // 計算非歷史且非分隔線的有效功能按鈕數量
        const otherFeaturesCount = buttons.filter(el =>
            !['history', 'undo', 'redo'].includes(el.dataset.id) &&
            !el.classList.contains('prompt-assistant-divider') &&
            !el.classList.contains('image-assistant-divider')
        ).length;

        // --- 2. 基於預設常量的尺寸對映 ---
        let finalDimension = 28; // 預設單個按鈕寬度 (或摺疊尺寸)

        // 邏輯規則匹配 (根據使用者提供的精確測量值)
        if (hasHistoryGroup && otherFeaturesCount === 3) {
            finalDimension = 143; // 所有功能全開 (歷史3 + 分隔線1 + 其它3)
        } else if (hasHistoryGroup && otherFeaturesCount === 2) {
            finalDimension = 121; // 歷史 + 兩個其它
        } else if (hasHistoryGroup && otherFeaturesCount === 1) {
            finalDimension = 99;  // 歷史 + 一個其它
        } else if (hasHistoryGroup && otherFeaturesCount === 0) {
            finalDimension = 77;  // 只有歷史功能
        } else if (!hasHistoryGroup && otherFeaturesCount === 3) {
            finalDimension = 72;  // 關閉歷史的三個功能
        } else if (!hasHistoryGroup && otherFeaturesCount === 2) {
            finalDimension = 50;  // 只有兩個按鈕
        } else if (!hasHistoryGroup && otherFeaturesCount === 1) {
            finalDimension = 28;  // 只有一個按鈕
        } else {
            // 兜底動態計算邏輯: 基礎28 + (額外按鈕 * 22) + (如果有分隔線 ? 5 : 0)
            const extraCount = totalCount - 1;
            finalDimension = 28 + (extraCount * 22);
            if (hasDivider) finalDimension += 5;
        }

        // --- 3. 應用尺寸 ---
        const isVertical = this.anchorPosition.endsWith('-v');
        if (isVertical) {
            // 豎向佈局：寬度固定，高度動態
            this.element.style.setProperty('--expanded-width', `28px`);
            this.element.style.setProperty('--expanded-height', `${finalDimension}px`);
        } else {
            // 橫向佈局：高度固定，寬度動態
            this.element.style.setProperty('--expanded-width', `${finalDimension}px`);
            this.element.style.setProperty('--expanded-height', `28px`);
        }

        /* 
        // --- 原有自動測量程式碼 (已註釋，備用) ---
        const clone = this.content.cloneNode(true);
        clone.style.cssText = `
            position: absolute; 
            visibility: hidden; 
            height: auto; 
            width: auto; 
            white-space: nowrap;
            display: flex;
            align-items: center;
            gap: 0;
        `;

        const isVerticalMeasure = this.anchorPosition.endsWith('-v');
        clone.style.flexDirection = isVerticalMeasure ? 'column' : 'row';

        document.body.appendChild(clone);
        const contentWidth = clone.scrollWidth;
        const contentHeight = clone.scrollHeight;
        document.body.removeChild(clone);

        const containerPadding = 4;
        const lastButtonMargin = 2;
        const collapsedSize = 28;

        let expandedWidth, expandedHeight;
        if (isVerticalMeasure) {
            expandedWidth = collapsedSize;
            expandedHeight = Math.max(contentHeight + containerPadding + lastButtonMargin, collapsedSize);
        } else {
            expandedWidth = Math.max(contentWidth + containerPadding + lastButtonMargin, collapsedSize);
            expandedHeight = collapsedSize;
        }

        this.element.style.setProperty('--expanded-width', `${expandedWidth}px`);
        this.element.style.setProperty('--expanded-height', `${expandedHeight}px`);
        */
    }

    _bindEvents() {
        // 帶中斷邏輯的懸停處理
        const onMouseEnter = () => this.expand();
        const onMouseLeave = () => this.collapse();

        // 繫結到懸停區域和元素本身
        // 使用 EventManager 來繫結，以便於清理
        this._cleanupFunctions.push(EventManager.addDOMListener(this.element, 'mouseenter', onMouseEnter));
        this._cleanupFunctions.push(EventManager.addDOMListener(this.element, 'mouseleave', onMouseLeave));
    }

    expand() {
        // 檢查是否已銷燬
        if (this.isDestroyed) return;

        // 清除任何掛起的摺疊定時器
        if (this._collapseTimer) {
            clearTimeout(this._collapseTimer);
            this._collapseTimer = null;
        }

        // 先更新尺寸，確保 CSS 變數在展開前就設定好
        this.updateDimensions();

        // 根據錨點位置調整按鈕遞進動畫索引
        this._updateButtonStaggerIndex();

        // 立即展開
        this.isCollapsed = false;
        this.element.classList.remove('collapsed');
        this.element.classList.add('expanded');

        // 隱藏指示器
        if (this.indicator) {
            this.indicator.style.opacity = '0';
            this.indicator.style.pointerEvents = 'none';
        }

        // 顯示內容
        if (this.content) {
            this.content.style.opacity = '1';
            this.content.style.pointerEvents = 'auto';
        }
    }

    // 根據錨點位置調整按鈕遞進動畫索引
    _updateButtonStaggerIndex() {
        if (!this.content) return;

        const children = Array.from(this.content.children);
        const totalButtons = children.length;

        // 判斷是否需要反向索引
        // 右側佈局向左展開、底部佈局向上展開時，需要反向（最後的按鈕先顯示）
        const needReverse = this._isReverseStaggerDirection();

        children.forEach((child, index) => {
            const staggerIndex = needReverse ? (totalButtons - 1 - index) : index;
            child.style.setProperty('--button-index', staggerIndex);
        });
    }

    // 判斷遞進動畫是否需要反向
    _isReverseStaggerDirection() {
        // 從右側/底部展開的佈局需要反向
        // right 佈局：從右向左展開，最右邊的按鈕先顯示
        // bottom-v 佈局：從下向上展開，最下面的按鈕先顯示
        const pos = this.anchorPosition;

        // 橫向佈局：右側的需要反向
        if (pos.includes('right') && pos.endsWith('-h')) {
            return true;
        }
        // 豎向佈局：底部的需要反向（column-reverse）
        if (pos.includes('bottom') && pos.endsWith('-v')) {
            return true;
        }

        return false;
    }

    collapse() {
        // 檢查是否已銷燬
        if (this.isDestroyed) return;

        // 除錯模式：禁止自動摺疊
        if (window.PA_DEBUG_NO_COLLAPSE) return;

        // 檢查是否應阻止摺疊（例如：啟用的選單）
        if (this.shouldCollapse && !this.shouldCollapse()) {
            return;
        }

        // 摺疊前設定短暫延遲，允許滑鼠在間隙/按鈕之間移動
        // 但如果使用者移回，expand() 會取消此操作。
        this._collapseTimer = setTimeout(() => {
            // 再次檢查，因為在延遲期間狀態可能已改變
            if (this.shouldCollapse && !this.shouldCollapse()) {
                return;
            }

            this.isCollapsed = true;
            this.element.classList.remove('expanded');
            this.element.classList.add('collapsed');

            // 顯示指示器（清除內聯樣式，讓 CSS 變數 --assistant-icon-opacity 生效）
            if (this.indicator) {
                this.indicator.style.opacity = '';
                this.indicator.style.pointerEvents = '';
            }

            // 隱藏內容
            if (this.content) {
                this.content.style.opacity = '0';
                this.content.style.pointerEvents = 'none';
            }

            // 摺疊完成後，檢測滑鼠是否仍在熱區內
            // 解決自動摺疊後滑鼠仍在熱區，但需要移出再移入才能展開的問題
            this._checkMouseStillInHoverArea();
        }, 150); // 為了易用性設定的小延遲
    }

    // ---檢測滑鼠是否仍在熱區內---
    _checkMouseStillInHoverArea() {
        if (!this.element) return;

        // 使用 requestAnimationFrame 確保 DOM 已更新
        requestAnimationFrame(() => {
            // 取得目前滑鼠位置下的元素
            const hoveredElements = document.querySelectorAll(':hover');

            // 檢查小助手容器或其子元素是否被懸停
            let isMouseInside = false;
            for (const el of hoveredElements) {
                if (this.element.contains(el) || el === this.element) {
                    isMouseInside = true;
                    break;
                }
            }

            // 如果滑鼠仍在熱區內，且目前是摺疊狀態，則觸發展開
            if (isMouseInside && this.isCollapsed) {
                this.expand();
            }
        });
    }

    _setupSortable() {
        if (!this.content) return;

        this._sortable = new Sortable(this.content, {
            animation: 150,
            ghostClass: 'sortable-ghost',
            onEnd: (evt) => {
                const newOrder = Array.from(this.content.children)
                    .map(el => el.dataset.id)
                    .filter(Boolean);

                // 儲存排序
                if (this.onButtonOrderChange) {
                    this.onButtonOrderChange(newOrder);
                }

                // 持久化到 settings
                this._saveOrderToSettings(newOrder);
            }
        });
    }

    _saveOrderToSettings(order) {
        const settingKey = `PromptAssistant.ButtonOrder.${this.type}`;
        // 使用 app.ui.settings 儲存
        // ComfyUI 設定通常透過 app.ui.settings.setSettingValue(id, value) 設定
        if (app.ui && app.ui.settings) {
            app.ui.settings.setSettingValue(settingKey, JSON.stringify(order));
        }
    }

    restoreOrder() {
        const settingKey = `PromptAssistant.ButtonOrder.${this.type}`;
        if (!app.ui || !app.ui.settings) return;

        const orderStr = app.ui.settings.getSettingValue(settingKey);
        if (!orderStr) return;

        try {
            const order = JSON.parse(orderStr);
            if (!Array.isArray(order) || order.length === 0) return;

            // 按ID建立現有按鈕的對映
            const buttonMap = new Map();
            Array.from(this.content.children).forEach(el => {
                if (el.dataset.id) {
                    buttonMap.set(el.dataset.id, el);
                }
            });

            // 按儲存的順序恢復按鈕位置,新增按鈕放在末尾
            const existingButtons = Array.from(this.content.children);
            const orderedIds = new Set(order);

            // 首先追加排序後的項
            order.forEach(id => {
                const el = buttonMap.get(id);
                if (el) {
                    this.content.appendChild(el);
                }
            });

            // 然後追加任何剩餘項，如果它們不在順序列表中
            existingButtons.forEach(el => {
                if (el.dataset.id && !orderedIds.has(el.dataset.id)) {
                    this.content.appendChild(el);
                }
            });

            this.updateDimensions();
        } catch (e) {
            logger.warn("[PromptAssistant] 恢復按鈕順序失敗:", e);
        }
    }

    destroy() {
        // 防止重複銷燬
        if (this.isDestroyed) return;
        this.isDestroyed = true;

        // 清理定時器
        if (this._collapseTimer) {
            clearTimeout(this._collapseTimer);
            this._collapseTimer = null;
        }
        if (this._expandTimer) {
            clearTimeout(this._expandTimer);
            this._expandTimer = null;
        }

        // 清理監聽器
        this._cleanupFunctions.forEach(fn => fn && fn());
        this._cleanupFunctions = [];

        // 銷燬 Sortable
        if (this._sortable) {
            this._sortable.destroy();
            this._sortable = null;
        }

        // 移除元素
        if (this.element && this.element.parentNode) {
            this.element.parentNode.removeChild(this.element);
        }

        // 清空所有引用
        this.element = null;
        this.container = null;
        this.content = null;
        this.indicator = null;
        this.hoverArea = null;
        this.buttons = [];
    }
}
