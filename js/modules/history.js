/**
 * 歷史記錄管理器
 * 負責管理歷史記錄的顯示和操作
 */

import { app } from "../../../../scripts/app.js";
import { logger } from '../utils/logger.js';
import { HistoryCacheService } from "../services/cache.js";
import { PopupManager } from "../utils/popupManager.js";
import { EventManager } from "../utils/eventManager.js";
import { UIToolkit } from "../utils/UIToolkit.js";
import { ResourceManager } from "../utils/resourceManager.js";

/**
 * 歷史記錄管理器類
 * 管理歷史記錄彈窗和歷史記錄選擇
 */
class HistoryManager {
    static popupInstance = null;
    static onCloseCallback = null;
    static currentNodeId = null;  // 目前節點ID
    static currentInputId = null; // 目前輸入框ID
    static currentWidgetKey = null; // 目前widgetKey
    static eventCleanups = [];    // 事件清理函式陣列
    static activeTooltip = null;  // 目前活動的 tooltip

    /**
     * 顯示歷史記錄彈窗
     */
    static async showHistoryPopup(params) {
        const { anchorButton, nodeId, inputId, onClose } = params;

        try {
            // 儲存資料
            this.currentNodeId = nodeId;
            this.currentInputId = inputId;
            this.currentWidgetKey = params.widgetKey || null;

            // logger.debug(`歷史彈窗 | 觸發顯示 | 節點:${nodeId} | 輸入框:${inputId}`);

            // 清理現有事件監聽
            this._cleanupEvents();

            // 取得歷史資料
            const historyList = HistoryCacheService.getHistoryList({
                nodeId: nodeId,
                limit: 100,  // 增加限制以確保有足夠的歷史資料
                workflowId: app.graph?._workflow_id
            });

            // 建立新彈窗
            const popup = this._createHistoryPopup({ historyList, nodeId });

            // 使用PopupManager顯示彈窗
            await PopupManager.showPopup({
                popup: popup,
                anchorButton: anchorButton,
                buttonInfo: params.buttonInfo,
                onClose: () => {
                    // 清理事件監聽
                    this._cleanupEvents();
                    // 執行傳入的關閉回撥
                    if (typeof onClose === 'function') {
                        onClose();
                    }
                }
            });

            // logger.debug(`歷史彈窗 | 結果:顯示成功 | 節點:${nodeId}`);
        } catch (error) {
            logger.error(`歷史彈窗 | 結果:失敗 | 錯誤:${error.message}`);
            this._cleanupAll();
        }
    }

    /**
     * 隱藏曆史記錄彈窗
     */
    static hideHistoryPopup() {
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
     * 強制清理所有相關資源
     */
    static _cleanupAll() {
        // 清理事件監聽
        this._cleanupEvents();

        // 使用PopupManager關閉所有彈窗
        PopupManager.closeAllPopups();
    }

    /**
     * 格式化歷史內容，進行適當的截斷和處理
     */
    static _formatHistoryContent(content, operationType) {
        // 不再新增操作型別字首，直接返回內容
        return content;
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
        tooltip.textContent = text;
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
     * 建立歷史記錄彈窗
     */
    static _createHistoryPopup({ historyList, nodeId }) {
        const popup = document.createElement('div');
        popup.className = 'popup_container';

        // 建立標題欄
        const titleBar = document.createElement('div');
        titleBar.className = 'popup_title_bar';

        const title = document.createElement('div');
        title.className = 'popup_title';
        title.style.display = 'flex';
        title.style.alignItems = 'center';

        // 新增圖示
        const iconContainer = ResourceManager.getIcon('icon-history.svg');
        if (iconContainer) {
            iconContainer.style.width = '18px';
            iconContainer.style.height = '18px';
            iconContainer.style.color = 'var(--p-dialog-color)';
            iconContainer.style.marginRight = '8px';
            title.appendChild(iconContainer);
        }

        title.appendChild(document.createTextNode('歷史記錄'));

        const actions = document.createElement('div');
        actions.className = 'popup_actions';

        // 建立清除目前按鈕
        const clearCurrentBtn = document.createElement('button');
        clearCurrentBtn.className = 'popup_action_btn';
        clearCurrentBtn.textContent = '清除目前';

        // 使用EventManager新增點選事件
        const clearCurrentCleanup = EventManager.addDOMListener(clearCurrentBtn, 'click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.hideHistoryPopup();
            try {
                // 取得目前輸入框內容
                const mapping = UIToolkit._findMapping(nodeId, this.currentInputId, this.currentWidgetKey);
                const inputEl = mapping?.inputEl;
                const currentContent = inputEl?.value || '';

                // 清除目前節點的歷史
                await HistoryCacheService.clearNodeHistory(nodeId);

                // 如果輸入框有內容，新增到歷史記錄
                if (currentContent.trim()) {
                    HistoryCacheService.addHistory({
                        workflow_id: '',
                        node_id: nodeId,
                        input_id: this.currentInputId,
                        content: currentContent,
                        operation_type: 'input',
                        timestamp: Date.now()
                    });
                    logger.debug(`歷史記錄 | 清除後儲存目前內容 | 節點:${nodeId} | 輸入框:${this.currentInputId}`);
                }

                // 更新按鈕狀態
                if (mapping?.widget) {
                    const widget = mapping.widget;
                    UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
                }

                logger.debug(`歷史記錄 | 清除目前節點歷史 | 節點:${nodeId}`);
            } catch (error) {
                logger.error(`歷史記錄 | 清除失敗 | 錯誤:${error.message}`);
            }
        });
        this.eventCleanups.push(clearCurrentCleanup);

        // 建立清除所有按鈕
        const clearAllBtn = document.createElement('button');
        clearAllBtn.className = 'popup_action_btn danger';
        clearAllBtn.textContent = '清除所有';

        // 使用EventManager新增點選事件
        const clearAllCleanup = EventManager.addDOMListener(clearAllBtn, 'click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.hideHistoryPopup();
            try {
                // 取得目前輸入框內容
                const mapping = UIToolkit._findMapping(nodeId, this.currentInputId, this.currentWidgetKey);
                const inputEl = mapping?.inputEl;
                const currentContent = inputEl?.value || '';

                // 清除所有歷史
                await HistoryCacheService.clearAllHistory();

                // 如果輸入框有內容，新增到歷史記錄
                if (currentContent.trim()) {
                    HistoryCacheService.addHistory({
                        workflow_id: '',
                        node_id: nodeId,
                        input_id: this.currentInputId,
                        content: currentContent,
                        operation_type: 'input',
                        timestamp: Date.now()
                    });
                    logger.debug(`歷史記錄 | 清除後儲存目前內容 | 節點:${nodeId} | 輸入框:${this.currentInputId}`);
                }

                // 更新按鈕狀態
                if (mapping?.widget) {
                    const widget = mapping.widget;
                    UIToolkit.updateUndoRedoButtonState(widget, HistoryCacheService);
                }

                logger.debug('歷史記錄 | 清除所有歷史');
            } catch (error) {
                logger.error(`歷史記錄 | 清除失敗 | 錯誤:${error.message}`);
            }
        });
        this.eventCleanups.push(clearAllCleanup);

        const closeBtn = document.createElement('button');
        closeBtn.className = 'popup_btn';
        UIToolkit.addIconToButton(closeBtn, 'pi-times', '關閉');

        // 使用EventManager新增點選事件
        const closeCleanup = EventManager.addDOMListener(closeBtn, 'click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.hideHistoryPopup();
        });
        this.eventCleanups.push(closeCleanup);

        // 新增按鈕到操作區域
        actions.appendChild(clearCurrentBtn);
        actions.appendChild(clearAllBtn);
        actions.appendChild(closeBtn);
        titleBar.appendChild(title);
        titleBar.appendChild(actions);

        // 將歷史記錄按節點分組並排序
        const { orderedNodeIds, nodeGroups } = this._groupAndSortHistoryByNode(historyList, nodeId);

        // 建立tabs容器
        const tabsContainer = document.createElement('div');
        tabsContainer.className = 'popup_tabs_container';

        // 建立可滾動區域
        const tabsScroll = document.createElement('div');
        tabsScroll.className = 'popup_tabs_scroll';

        // 建立tabs
        const tabs = document.createElement('div');
        tabs.className = 'popup_tabs';

        // 建立左右滾動指示器
        const leftIndicator = document.createElement('div');
        leftIndicator.className = 'tabs_scroll_indicator left';

        // 新增圖示
        const leftIcon = ResourceManager.getIcon('icon-movedown.svg');
        if (leftIcon) {
            leftIcon.classList.add('rotate_left', 'scroll_indicator_icon');
            leftIndicator.appendChild(leftIcon);
        }
        leftIndicator.style.display = 'none'; // 初始隱藏

        const rightIndicator = document.createElement('div');
        rightIndicator.className = 'tabs_scroll_indicator right';

        // 新增圖示
        const rightIcon = ResourceManager.getIcon('icon-movedown.svg');
        if (rightIcon) {
            rightIcon.classList.add('rotate_right', 'scroll_indicator_icon');
            rightIndicator.appendChild(rightIcon);
        }
        rightIndicator.style.display = 'none'; // 初始隱藏

        // 新增指示器點選事件 - 改進滾動邏輯
        const leftScrollCleanup = EventManager.addDOMListener(leftIndicator, 'click', () => {
            // 取得可視區域寬度
            const visibleWidth = tabsScroll.clientWidth;

            // 計算滾動距離，PrimeVue風格是滾動一個較大的距離
            const scrollDistance = visibleWidth * 0.75;

            // 平滑滾動
            tabsScroll.scrollBy({
                left: -scrollDistance,
                behavior: 'smooth'
            });
        });
        this.eventCleanups.push(leftScrollCleanup);

        const rightScrollCleanup = EventManager.addDOMListener(rightIndicator, 'click', () => {
            // 取得可視區域寬度
            const visibleWidth = tabsScroll.clientWidth;

            // 計算滾動距離，PrimeVue風格是滾動一個較大的距離
            const scrollDistance = visibleWidth * 0.75;

            // 平滑滾動
            tabsScroll.scrollBy({
                left: scrollDistance,
                behavior: 'smooth'
            });
        });
        this.eventCleanups.push(rightScrollCleanup);

        // 監聽滾動事件，顯示/隱藏滾動指示器
        const scrollCleanup = EventManager.addDOMListener(tabsScroll, 'scroll', () => {
            // 檢查是否需要滾動
            const canScroll = tabsScroll.scrollWidth > tabsScroll.clientWidth;

            if (!canScroll) {
                // 如果不需要滾動，隱藏兩個指示器
                leftIndicator.style.display = 'none';
                rightIndicator.style.display = 'none';
                return;
            }

            // 顯示/隱藏左右滾動指示器
            leftIndicator.style.display = tabsScroll.scrollLeft > 0 ? 'flex' : 'none';
            rightIndicator.style.display =
                tabsScroll.scrollLeft < (tabsScroll.scrollWidth - tabsScroll.clientWidth - 2) ? 'flex' : 'none';
        });
        this.eventCleanups.push(scrollCleanup);

        // 初始檢測是否需要滾動指示器
        setTimeout(() => {
            // 檢查是否需要滾動
            const canScroll = tabsScroll.scrollWidth > tabsScroll.clientWidth;

            if (canScroll) {
                // 如果需要滾動，顯示右側指示器
                rightIndicator.style.display = 'flex';
            }
        }, 100);

        // 建立內容區域
        const tabContentsContainer = document.createElement('div');
        tabContentsContainer.className = 'popup_content';

        // 記錄tab和內容元素的對映
        const tabContentPairs = [];

        // 遍歷已排序的節點ID陣列，確保目前節點在最前面，其他節點按序號排序
        orderedNodeIds.forEach((groupNodeId) => {
            const nodeItems = nodeGroups[groupNodeId];

            // 如果沒有資料，跳過
            if (!nodeItems || nodeItems.length === 0) return;

            // 建立tab
            const tab = document.createElement('div');
            tab.className = 'popup_tab';

            // 設定tab標題
            if (groupNodeId === nodeId) {
                tab.textContent = '目前節點';
                tab.classList.add('current_node');

                // 目前節點tab預設選取並啟用
                tab.classList.add('active');
            } else {
                // 提取節點編號（假設格式為數字+可能的字母）
                const nodeNumMatch = String(groupNodeId).match(/\d+/);
                const nodeNum = nodeNumMatch ? nodeNumMatch[0] : groupNodeId;
                tab.textContent = `節點 ${nodeNum}`;
            }

            // 建立內容容器
            const tabContent = document.createElement('div');
            tabContent.className = 'popup_tab_content';

            // 如果該tab預設選取，顯示其內容
            if (tab.classList.contains('active')) {
                tabContent.classList.add('active');
            }

            // 渲染該節點的歷史記錄
            if (nodeItems.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'popup_empty';
                empty.textContent = '暫無歷史記錄';
                tabContent.appendChild(empty);
            } else {
                nodeItems.forEach((item) => {
                    const itemDiv = document.createElement('div');
                    itemDiv.className = 'popup_list_item';

                    // 新增後設資料容器
                    const metaDiv = document.createElement('div');
                    metaDiv.className = 'history_meta';

                    // 新增輸入框ID（始終顯示）
                    const inputIdSpan = document.createElement('span');
                    inputIdSpan.className = 'input_id';
                    inputIdSpan.textContent = `${item.input_id}`;
                    metaDiv.appendChild(inputIdSpan);

                    // 根據操作型別新增對應標籤
                    if (item.operation_type) {
                        const operationSpan = document.createElement('span');

                        switch (item.operation_type) {
                            case 'translate':
                                operationSpan.className = 'history_operation translated';
                                operationSpan.textContent = '翻譯';
                                break;
                            case 'expand':
                                operationSpan.className = 'history_operation expanded';
                                operationSpan.textContent = '提示詞優化';
                                break;
                            case 'caption':
                                operationSpan.className = 'history_operation caption';
                                operationSpan.textContent = '提示詞反推';
                                break;
                            // 其他操作型別可以在這裡新增
                        }

                        if (operationSpan.textContent) {
                            metaDiv.appendChild(operationSpan);
                        }
                    }

                    // 建立內容容器
                    const contentDiv = document.createElement('div');
                    contentDiv.className = 'history_content';

                    // 設定顯示內容 - 使用格式化方法
                    const displayContent = this._formatHistoryContent(item.content, item.operation_type);
                    contentDiv.textContent = displayContent;

                    // 組裝歷史記錄項
                    itemDiv.appendChild(metaDiv);
                    itemDiv.appendChild(contentDiv);

                    // 新增滑鼠懸浮事件，顯示完整內容的tooltip
                    const mouseEnterCleanup = EventManager.addDOMListener(itemDiv, 'mouseenter', () => {
                        this._showTooltip(itemDiv, displayContent);
                    });

                    const mouseLeaveCleanup = EventManager.addDOMListener(itemDiv, 'mouseleave', () => {
                        this._hideTooltip();
                    });

                    this.eventCleanups.push(mouseEnterCleanup, mouseLeaveCleanup);

                    // 使用EventManager新增點選事件
                    const itemCleanup = EventManager.addDOMListener(itemDiv, 'click', (e) => {
                        e.preventDefault();
                        e.stopPropagation();

                        // 主動關閉 tooltip
                        this._hideTooltip();

                        // 使用UIToolkit寫入內容到輸入框
                        const success = UIToolkit.writeToInput(item.content, this.currentNodeId, this.currentInputId, {
                            highlight: true,
                            focus: true,
                            widgetKey: this.currentWidgetKey
                        });

                        if (success) {
                            // 如果內容來自其他輸入框，使用新方法新增歷史並更新撤銷狀態
                            if (item.node_id !== this.currentNodeId || item.input_id !== this.currentInputId) {
                                HistoryCacheService.addHistoryAndUpdateUndoState(
                                    this.currentNodeId,
                                    this.currentInputId,
                                    item.content,
                                    'input'
                                );
                            }

                            // 隱藏曆史彈窗
                            this.hideHistoryPopup();
                        }
                    });
                    this.eventCleanups.push(itemCleanup);

                    tabContent.appendChild(itemDiv);
                });
            }

            // 新增到容器
            tabs.appendChild(tab);
            tabContentsContainer.appendChild(tabContent);

            // 儲存tab和內容的對映關係，用於點選tab時切換內容
            tabContentPairs.push({ tab, content: tabContent });

            // 新增tab點選事件
            const tabCleanup = EventManager.addDOMListener(tab, 'click', () => {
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
                tabContentPairs.forEach(pair => {
                    pair.content.classList.remove('active');
                });

                // 啟用目前點選的tab
                tab.classList.add('active');
                tabContent.classList.add('active');

                // 滾動到可見區域
                tab.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
            });
            this.eventCleanups.push(tabCleanup);
        });

        // 組裝tabs容器
        tabsScroll.appendChild(tabs);
        tabsContainer.appendChild(tabsScroll);
        tabsContainer.appendChild(leftIndicator);
        tabsContainer.appendChild(rightIndicator);

        // 組裝彈窗
        popup.appendChild(titleBar);
        popup.appendChild(tabsContainer);
        popup.appendChild(tabContentsContainer);

        return popup;
    }

    /**
     * 按節點分組並排序歷史記錄
     */
    static _groupAndSortHistoryByNode(historyList, currentNodeId) {
        // 按節點ID分組
        const groups = {};

        // 收集所有節點ID，用於後續排序
        const nodeIds = new Set();

        // 分組歷史記錄
        historyList.forEach(item => {
            const nodeId = item.node_id;
            if (!groups[nodeId]) {
                groups[nodeId] = [];
                nodeIds.add(nodeId);
            }
            groups[nodeId].push(item);
        });

        // 確保目前節點ID存在於節點列表中
        if (currentNodeId && !nodeIds.has(currentNodeId)) {
            nodeIds.add(currentNodeId);
            groups[currentNodeId] = [];
        }

        // 將節點ID轉換為陣列並排序
        // 排序規則：1. 目前節點最前 2. 其他節點按數字序號排序
        const sortedNodeIds = Array.from(nodeIds).sort((a, b) => {
            // 如果a是目前節點，排在最前面
            if (a === currentNodeId) return -1;
            // 如果b是目前節點，排在最前面
            if (b === currentNodeId) return 1;

            // 提取節點ID中的數字部分
            const getNodeNumber = (id) => {
                const match = String(id).match(/\d+/);
                return match ? parseInt(match[0]) : 0;
            };

            // 按數字大小排序
            return getNodeNumber(a) - getNodeNumber(b);
        });

        // 對每個組內的歷史記錄按時間戳排序（最新的在前）
        Object.keys(groups).forEach(nodeId => {
            groups[nodeId].sort((a, b) => b.timestamp - a.timestamp);
        });

        // 返回排序後的節點ID陣列和分組後的歷史記錄
        return {
            orderedNodeIds: sortedNodeIds,
            nodeGroups: groups
        };
    }
}

export { HistoryManager };