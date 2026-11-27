/**
 * 按鈕選單服務
 * 處理按鈕右鍵點選彈出選單的邏輯
 */

import { EventManager } from "../utils/eventManager.js";
import { logger } from "../utils/logger.js";
import { ResourceManager } from "../utils/resourceManager.js";
import { UIToolkit } from "../utils/UIToolkit.js";

/**
 * 按鈕選單管理類
 * 負責建立、顯示和隱藏按鈕右鍵選單
 */
export class ButtonMenu {
    /**
     * 單例例項
     */
    static _instance = null;

    /**
     * 取得單例例項
     */
    static getInstance() {
        if (!ButtonMenu._instance) {
            ButtonMenu._instance = new ButtonMenu();
        }
        return ButtonMenu._instance;
    }

    /**
     * 建構函式
     * 初始化選單狀態和事件處理
     */
    constructor() {
        // 目前選單DOM元素
        this.menuElement = null;

        // 目前觸發選單的按鈕
        this.targetButton = null;

        // 選單項設定
        this.menuItems = [];

        // 選單是否顯示中
        this.isMenuVisible = false;

        // 選單上下文資料
        this.menuContext = {};

        // 初始化全域性點選事件，用於關閉選單
        this._setupGlobalEvents();

        // 日誌
        logger.log("按鈕選單服務已初始化");
    }

    /**
     * 設定全域性事件處理
     * 主要處理點選其他區域關閉選單
     */
    _setupGlobalEvents() {
        // 使用事件管理器新增文件點選事件
        EventManager.addDOMListener(document, 'click', async (event) => {
            // 如果選單可見，且點選的不是選單內部元素，則隱藏選單
            if (this.isMenuVisible && this.menuElement) {
                if (!this.menuElement.contains(event.target)) {
                    await this.hideMenu();
                }
            }
        });

        // 按ESC鍵關閉選單
        EventManager.addDOMListener(document, 'keydown', async (event) => {
            if (event.key === 'Escape' && this.isMenuVisible) {
                await this.hideMenu();
            }
        });
    }

    /**
     * 建立選單DOM元素
     * @param {Array} items 選單項設定陣列
     * @param {Object} context 選單上下文資料
     * @returns {HTMLElement} 選單DOM元素
     */
    _createMenuElement(items, context) {
        // 建立選單容器
        const menuContainer = document.createElement('div');
        menuContainer.className = 'button-context-menu';

        // 建立選單項列表
        const menuList = document.createElement('ul');
        menuList.className = 'button-menu-list';

        // 新增選單項
        items.forEach(item => {
            // 如果是分隔線
            if (item.type === 'separator') {
                const separator = document.createElement('li');
                separator.className = 'button-menu-separator';
                menuList.appendChild(separator);
                return;
            }

            // 正常選單項
            const menuItem = document.createElement('li');
            menuItem.className = 'button-menu-item';

            // 如果存在子選單，標記樣式
            const hasChildren = Array.isArray(item.children) && item.children.length > 0;
            if (hasChildren) {
                menuItem.classList.add('button-menu-item-has-children');
            }

            // 如果選單項被停用
            if (item.disabled) {
                menuItem.classList.add('button-menu-item-disabled');
            } else {
                // 新增點選事件（帶子選單也可點選執行自身onClick）
                menuItem.addEventListener('click', async (e) => {
                    e.preventDefault();
                    e.stopPropagation();

                    // 若點選的是右側子選單箭頭或子選單本身，則不觸發本項點選
                    const isOnRightIcon = e.target && (e.target.classList?.contains('button-menu-right-icon') || e.target.classList?.contains('pi-chevron-right'));
                    const isInsideSubmenu = e.target && menuItem.querySelector('.button-submenu')?.contains(e.target);
                    if (isOnRightIcon || isInsideSubmenu) return;

                    // 隱藏選單
                    await this.hideMenu();

                    // 執行回撥
                    if (typeof item.onClick === 'function') {
                        item.onClick(context);
                    }
                });

                // 懸停時展示子選單（進入時立即顯示，隱藏邏輯在子選單構建後處理，避免“穿越空隙”導致關閉）
                if (hasChildren) {
                    menuItem.addEventListener('mouseenter', () => {
                        menuItem.classList.add('submenu-open');
                    });
                    // mouseleave 的隱藏放到子選單構建後新增帶延遲的邏輯
                }
            }

            // 處理選取狀態
            if (item.selected) {
                menuItem.classList.add('selected');
            }

            // 新增圖示（如果有）
            if (item.icon) {
                const iconSpan = document.createElement('span');
                iconSpan.className = 'button-menu-icon';

                // 支援SVG圖示
                if (typeof item.icon === 'string' && item.icon.startsWith('<svg')) {
                    iconSpan.innerHTML = item.icon;
                } else {
                    // 支援字元圖示或自訂HTML
                    iconSpan.innerHTML = item.icon;
                }

                menuItem.appendChild(iconSpan);
            }

            // 新增標籤
            const labelSpan = document.createElement('span');
            labelSpan.className = 'button-menu-label';
            labelSpan.textContent = item.label || '';
            menuItem.appendChild(labelSpan);

            // 如果有快捷鍵提示
            if (item.shortcut) {
                const shortcutSpan = document.createElement('span');
                shortcutSpan.className = 'button-menu-shortcut';
                shortcutSpan.textContent = item.shortcut;
                menuItem.appendChild(shortcutSpan);
            }

            // 如果有子選單，新增右側圖示
            if (hasChildren) {
                const rightIcon = document.createElement('span');
                rightIcon.className = 'button-menu-right-icon pi pi-chevron-right';
                menuItem.appendChild(rightIcon);

                // 構建子選單
                const submenu = document.createElement('div');
                submenu.className = 'button-submenu';
                const submenuList = document.createElement('ul');
                submenuList.className = 'button-menu-list';

                // —— 子選單顯示/隱藏的防抖處理，避免滑鼠穿越導致關閉 ——
                let hideTimer = null;
                // 取得子選單對齊方式，預設居中
                const submenuAlign = item.submenuAlign || 'center';
                const openSubmenu = () => {
                    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
                    menuItem.classList.add('submenu-open');
                    // 使用 requestAnimationFrame 確保子選單已渲染再調整位置
                    requestAnimationFrame(() => {
                        this._adjustSubmenuPosition(submenu, menuItem, submenuAlign);
                    });
                };
                const scheduleCloseSubmenu = () => {
                    if (hideTimer) clearTimeout(hideTimer);
                    hideTimer = setTimeout(() => {
                        menuItem.classList.remove('submenu-open');
                        hideTimer = null;
                    }, 200);
                };

                // 父項與子選單的滑鼠事件配合，允許對角線移動
                menuItem.addEventListener('mouseleave', scheduleCloseSubmenu);
                menuItem.addEventListener('mouseenter', openSubmenu);
                submenu.addEventListener('mouseenter', openSubmenu);
                submenu.addEventListener('mouseleave', scheduleCloseSubmenu);

                item.children.forEach(subItem => {
                    if (subItem.type === 'separator') {
                        const sep = document.createElement('li');
                        sep.className = 'button-menu-separator';
                        submenuList.appendChild(sep);
                        return;
                    }

                    const subMenuItem = document.createElement('li');
                    subMenuItem.className = 'button-menu-item';

                    // 檢查子選單項是否有children(支援三級及以上選單)
                    const hasSubChildren = Array.isArray(subItem.children) && subItem.children.length > 0;
                    if (hasSubChildren) {
                        subMenuItem.classList.add('button-menu-item-has-children');
                    }

                    if (subItem.disabled) {
                        subMenuItem.classList.add('button-menu-item-disabled');
                    } else {
                        subMenuItem.addEventListener('click', async (e) => {
                            e.preventDefault();
                            e.stopPropagation();

                            // 如果點選的是右側箭頭或子子選單,不觸發點選
                            const isOnRightIcon = e.target && (e.target.classList?.contains('button-menu-right-icon') || e.target.classList?.contains('pi-chevron-right'));
                            const isInsideSubSubmenu = e.target && subMenuItem.querySelector('.button-submenu')?.contains(e.target);
                            if (isOnRightIcon || isInsideSubSubmenu) return;

                            // 隱藏選單
                            await this.hideMenu();

                            if (typeof subItem.onClick === 'function') {
                                subItem.onClick(context);
                            }
                        });

                        // 如果有子子選單,新增懸停邏輯
                        if (hasSubChildren) {
                            subMenuItem.addEventListener('mouseenter', () => {
                                subMenuItem.classList.add('submenu-open');
                            });
                        }
                    }

                    if (subItem.icon) {
                        const subIcon = document.createElement('span');
                        subIcon.className = 'button-menu-icon';
                        if (typeof subItem.icon === 'string' && subItem.icon.startsWith('<svg')) {
                            subIcon.innerHTML = subItem.icon;
                        } else {
                            subIcon.innerHTML = subItem.icon;
                        }
                        subMenuItem.appendChild(subIcon);
                    }

                    const subLabel = document.createElement('span');
                    subLabel.className = 'button-menu-label';
                    subLabel.textContent = subItem.label || '';
                    subMenuItem.appendChild(subLabel);

                    if (subItem.shortcut) {
                        const subShortcut = document.createElement('span');
                        subShortcut.className = 'button-menu-shortcut';
                        subShortcut.textContent = subItem.shortcut;
                        subMenuItem.appendChild(subShortcut);
                    }

                    // 如果有子子選單,遞迴建立
                    if (hasSubChildren) {
                        const subRightIcon = document.createElement('span');
                        subRightIcon.className = 'button-menu-right-icon pi pi-chevron-right';
                        subMenuItem.appendChild(subRightIcon);

                        // 構建子子選單
                        const subSubmenu = document.createElement('div');
                        subSubmenu.className = 'button-submenu';
                        const subSubmenuList = document.createElement('ul');
                        subSubmenuList.className = 'button-menu-list';

                        // 防抖處理
                        let subHideTimer = null;
                        // 取得子選單對齊方式，預設居中
                        const subSubmenuAlign = subItem.submenuAlign || 'center';
                        const openSubSubmenu = () => {
                            if (subHideTimer) { clearTimeout(subHideTimer); subHideTimer = null; }
                            subMenuItem.classList.add('submenu-open');
                            // 使用 requestAnimationFrame 確保子選單已渲染再調整位置
                            requestAnimationFrame(() => {
                                this._adjustSubmenuPosition(subSubmenu, subMenuItem, subSubmenuAlign);
                            });
                        };
                        const scheduleCloseSubSubmenu = () => {
                            if (subHideTimer) clearTimeout(subHideTimer);
                            subHideTimer = setTimeout(() => {
                                subMenuItem.classList.remove('submenu-open');
                                subHideTimer = null;
                            }, 200);
                        };

                        subMenuItem.addEventListener('mouseleave', scheduleCloseSubSubmenu);
                        subMenuItem.addEventListener('mouseenter', openSubSubmenu);
                        subSubmenu.addEventListener('mouseenter', openSubSubmenu);
                        subSubmenu.addEventListener('mouseleave', scheduleCloseSubSubmenu);

                        // 渲染第三級選單項
                        subItem.children.forEach(subSubItem => {
                            if (subSubItem.type === 'separator') {
                                const sep = document.createElement('li');
                                sep.className = 'button-menu-separator';
                                subSubmenuList.appendChild(sep);
                                return;
                            }

                            const subSubMenuItem = document.createElement('li');
                            subSubMenuItem.className = 'button-menu-item';

                            if (subSubItem.disabled) {
                                subSubMenuItem.classList.add('button-menu-item-disabled');
                            } else {
                                subSubMenuItem.addEventListener('click', async (e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    await this.hideMenu();
                                    if (typeof subSubItem.onClick === 'function') {
                                        subSubItem.onClick(context);
                                    }
                                });
                            }

                            if (subSubItem.icon) {
                                const subSubIcon = document.createElement('span');
                                subSubIcon.className = 'button-menu-icon';
                                subSubIcon.innerHTML = subSubItem.icon;
                                subSubMenuItem.appendChild(subSubIcon);
                            }

                            const subSubLabel = document.createElement('span');
                            subSubLabel.className = 'button-menu-label';
                            subSubLabel.textContent = subSubItem.label || '';
                            subSubMenuItem.appendChild(subSubLabel);

                            subSubmenuList.appendChild(subSubMenuItem);
                        });

                        subSubmenu.appendChild(subSubmenuList);
                        subMenuItem.appendChild(subSubmenu);
                    }

                    submenuList.appendChild(subMenuItem);
                });

                submenu.appendChild(submenuList);
                menuItem.appendChild(submenu);
            }

            // 新增到選單列表
            menuList.appendChild(menuItem);
        });

        // 將選單列表新增到容器
        menuContainer.appendChild(menuList);

        return menuContainer;
    }

    /**
     * 顯示選單
     * @param {HTMLElement} targetButton 觸發選單的按鈕
     * @param {Array} items 選單項設定
     * @param {Object} context 選單上下文資料
     * @param {Event} event 觸發事件（用於定位）
     */
    async showMenu(targetButton, items, context = {}, event) {
        // Close any open popups first
        const { PopupManager } = await import('../utils/popupManager.js');

        // 【關鍵】標記正在切換，防止容器摺疊
        PopupManager._isTransitioning = true;


        await PopupManager.closeAllPopups();

        // 先隱藏可能已存在的選單
        await this.hideMenu();

        // 在所有其他視窗關閉後，設定活動按鈕狀態
        if (context.widget && targetButton.dataset.id) {
            UIToolkit.setActiveButton({
                widget: context.widget,
                buttonId: targetButton.dataset.id
            });
            logger.debug(`右鍵選單 | 設定活動按鈕 | 按鈕ID: ${targetButton.dataset.id}`);
        }

        // 儲存引數
        this.targetButton = targetButton;
        this.menuItems = items;
        this.menuContext = context;

        // 建立選單元素
        this.menuElement = this._createMenuElement(items, context);

        // 新增到文件
        document.body.appendChild(this.menuElement);

        // 設定選單位置
        this._positionMenu(event);

        // 標記選單為可見
        this.isMenuVisible = true;

        // 【關鍵】清除切換標記，因為選單已經顯示
        PopupManager._isTransitioning = false;


        // 阻止預設右鍵選單
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }

        // 新增焦點管理
        this._setupKeyboardNavigation();
    }

    /**
     * 設定鍵盤導航
     */
    _setupKeyboardNavigation() {
        if (!this.menuElement) return;

        // 新增鍵盤事件處理
        const keyHandler = (e) => {
            if (!this.isMenuVisible) return;

            switch (e.key) {
                case 'ArrowDown':
                    this._navigateMenu(1);
                    e.preventDefault();
                    break;
                case 'ArrowUp':
                    this._navigateMenu(-1);
                    e.preventDefault();
                    break;
                case 'Enter':
                    this._activateSelectedItem();
                    e.preventDefault();
                    break;
            }
        };

        // 新增鍵盤事件監聽
        document.addEventListener('keydown', keyHandler);

        // 儲存清理函式
        this._keyboardCleanup = () => {
            document.removeEventListener('keydown', keyHandler);
        };
    }

    /**
     * 選單導航
     * @param {number} direction 導航方向 (1: 下, -1: 上)
     */
    _navigateMenu(direction) {
        if (!this.menuElement) return;

        const items = this.menuElement.querySelectorAll('.button-menu-item:not(.button-menu-item-disabled)');
        if (items.length === 0) return;

        // 找到目前選取項
        let currentIndex = -1;
        for (let i = 0; i < items.length; i++) {
            if (items[i].classList.contains('button-menu-item-focus')) {
                currentIndex = i;
                break;
            }
        }

        // 計算下一個索引
        let nextIndex;
        if (currentIndex === -1) {
            nextIndex = direction > 0 ? 0 : items.length - 1;
        } else {
            nextIndex = (currentIndex + direction + items.length) % items.length;
        }

        // 移除所有焦點
        items.forEach(item => item.classList.remove('button-menu-item-focus'));

        // 設定新焦點
        items[nextIndex].classList.add('button-menu-item-focus');
    }

    /**
     * 啟用目前選取項
     */
    _activateSelectedItem() {
        if (!this.menuElement) return;

        const focusedItem = this.menuElement.querySelector('.button-menu-item-focus');
        if (focusedItem) {
            focusedItem.click();
        }
    }

    /**
     * 隱藏選單
     */
    async hideMenu() {
        const widget = this.menuContext?.widget;

        if (this.menuElement) {
            const menuToHide = this.menuElement; // 捕獲要隱藏的選單元素

            // 移除選單元素
            menuToHide.classList.remove('button-menu-visible');

            // 清理鍵盤導航
            if (this._keyboardCleanup) {
                this._keyboardCleanup();
                this._keyboardCleanup = null;
            }

            // 使用動畫完成事件監聽器
            const handleTransitionEnd = () => {
                if (menuToHide && menuToHide.parentNode) {
                    menuToHide.removeEventListener('transitionend', handleTransitionEnd);
                    menuToHide.parentNode.removeChild(menuToHide);

                    // 僅當例項屬性仍指向我們移除的選單時，才將其置空
                    if (this.menuElement === menuToHide) {
                        this.menuElement = null;
                    }
                }
            };

            // 監聽動畫完成事件
            menuToHide.addEventListener('transitionend', handleTransitionEnd);

            // 如果動畫未開始，設定超時
            setTimeout(() => {
                if (menuToHide && menuToHide.parentNode) {
                    handleTransitionEnd();
                }
            }, 300); // 300ms後強制移除，防止動畫不觸發
        }

        // 重置中央按鈕狀態
        UIToolkit.setActiveButton(null);
        // logger.debug('右鍵選單 | 重置活動按鈕');

        // 觸發小助手可見性更新以允許其自動摺疊
        if (widget) {
            try {
                // 處理提示詞小助手的情況
                if (widget.type === 'prompt_assistant') {
                    const { promptAssistant } = await import('../modules/PromptAssistant.js');
                    // 先更新可見性
                    promptAssistant.updateAssistantVisibility(widget);

                    // 直接觸發自動摺疊（如果小助手處於展開狀態）
                    if (!widget.isCollapsed) {
                        setTimeout(() => {
                            // 在下一個事件迴圈中觸發自動摺疊
                            promptAssistant.triggerAutoCollapse(widget);
                        }, 100);
                    }
                }
                // 處理影像小助手的情況 - 使用更寬鬆的檢測條件
                else if (widget.type === 'image_caption_assistant' || widget.nodeId) {
                    const { imageCaption } = await import('../modules/imageCaption.js');
                    // 先更新可見性
                    imageCaption.updateAssistantVisibility(widget);

                    // 直接觸發自動摺疊（如果小助手處於展開狀態）
                    if (!widget.isCollapsed) {
                        setTimeout(() => {
                            // 在下一個事件迴圈中觸發自動摺疊
                            imageCaption.triggerAutoCollapse(widget);
                        }, 100);
                    }
                }
                logger.debug(`右鍵選單關閉 | 觸發小助手可見性更新 | 型別: ${widget.type || '影像小助手'}`);
            } catch (error) {
                logger.error(`觸發小助手可見性更新失敗: ${error.message}`);
            }
        }

        // 重置狀態
        this.isMenuVisible = false;
        this.targetButton = null;
        this.menuItems = [];
        this.menuContext = {};
    }

    /**
     * 定位選單
     * @param {Event} event 觸發事件
     */
    _positionMenu(event) {
        if (!this.menuElement || !this.targetButton) return;

        const buttonRect = this.targetButton.getBoundingClientRect();
        const menuRect = this.menuElement.getBoundingClientRect();

        // 計算選單位置，使其位於按鈕正上方並居中
        let x = buttonRect.left + (buttonRect.width / 2) - (menuRect.width / 2);
        let y = buttonRect.top - menuRect.height - 4; // 4px的間距

        // 設定選單初始位置
        this.menuElement.style.left = `${x}px`;
        this.menuElement.style.top = `${y}px`;

        // 確保選單在視口內
        setTimeout(() => this._adjustMenuPosition(), 0);
    }

    /**
     * 調整選單位置，確保在視口內
     */
    _adjustMenuPosition() {
        if (!this.menuElement) return;

        const menuRect = this.menuElement.getBoundingClientRect();
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        const margin = 12; // 邊距

        // 檢查並調整水平位置
        if (menuRect.right > viewportWidth - margin) {
            const newLeft = viewportWidth - menuRect.width - margin;
            this.menuElement.style.left = `${Math.max(margin, newLeft)}px`;
        } else if (menuRect.left < margin) {
            this.menuElement.style.left = `${margin}px`;
        }

        // 檢查並調整垂直位置
        if (menuRect.top < margin && this.targetButton) {
            const buttonRect = this.targetButton.getBoundingClientRect();
            let newTop = buttonRect.bottom + 4; // 4px margin

            // Check if placing it below makes it go off-screen at the bottom
            if (newTop + menuRect.height > viewportHeight - margin) {
                newTop = viewportHeight - menuRect.height - margin;
            }
            this.menuElement.style.top = `${Math.max(margin, newTop)}px`;

        } else if (menuRect.bottom > viewportHeight - margin) {
            const newTop = viewportHeight - menuRect.height - margin;
            this.menuElement.style.top = `${Math.max(margin, newTop)}px`;
        }

        // 新增顯示動畫
        requestAnimationFrame(() => {
            this.menuElement.classList.add('button-menu-visible');
        });
    }

    /**
     * 調整子選單位置
     * @param {HTMLElement} submenu 子選單元素
     * @param {HTMLElement} parentItem 父級選單項元素
     * @param {string} align 對齊方式：'top'(上對齊), 'center'(居中), 'bottom'(下對齊)，預設 'center'
     */
    _adjustSubmenuPosition(submenu, parentItem, align = 'center') {
        if (!submenu || !parentItem) return;

        const parentRect = parentItem.getBoundingClientRect();
        const submenuRect = submenu.getBoundingClientRect();
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        const margin = 12;

        // 根據對齊方式計算初始垂直位置
        let topOffset;
        switch (align) {
            case 'top':
                // 上對齊：子選單頂部與父項頂部對齊
                topOffset = 0;
                break;
            case 'bottom':
                // 下對齊：子選單底部與父項底部對齊
                topOffset = parentRect.height - submenuRect.height;
                break;
            case 'center':
            default:
                // 居中：子選單中心與父項中心對齊
                topOffset = (parentRect.height - submenuRect.height) / 2;
                break;
        }

        // 計運算元選單實際的 top 位置（基於視口）
        let actualTop = parentRect.top + topOffset;

        // 限制在視口範圍內（動態調整）
        if (actualTop < margin) {
            // 超出頂部，調整到頂部邊緣
            topOffset = margin - parentRect.top;
        } else if (actualTop + submenuRect.height > viewportHeight - margin) {
            // 超出底部，調整到底部邊緣
            topOffset = viewportHeight - margin - submenuRect.height - parentRect.top;
        }

        // 設定垂直位置
        submenu.style.top = `${topOffset}px`;
        submenu.style.bottom = 'auto';

        // 檢查水平位置：如果右側超出視口，嘗試顯示在左側
        const rightEdge = parentRect.right + submenuRect.width + 4;
        if (rightEdge > viewportWidth - margin) {
            // 顯示在父選單左側
            submenu.style.left = 'auto';
            submenu.style.right = '100%';
            submenu.style.marginLeft = '0';
            submenu.style.marginRight = '2px';
        } else {
            // 預設顯示在父選單右側
            submenu.style.left = '100%';
            submenu.style.right = 'auto';
            submenu.style.marginLeft = '2px';
            submenu.style.marginRight = '0';
        }
    }

    /**
     * 公開方法：設定按鈕右鍵選單
     * @param {HTMLElement} button 按鈕元素
     * @param {Function} getMenuItems 取得選單項的函式，接收上下文引數，返回選單項陣列或Promise
     * @param {Object} context 上下文資料
     */
    setupButtonMenu(button, getMenuItems, context = {}) {
        if (!button || typeof getMenuItems !== 'function') return;

        // 清理可能已存在的事件監聽器
        if (button._menuEventCleanup) {
            button._menuEventCleanup();
        }

        // 新增右鍵選單事件
        const removeContextMenu = EventManager.addDOMListener(button, 'contextmenu', async (event) => {
            event.preventDefault();
            event.stopPropagation();

            // 取得目前選單項 - 支援非同步函式
            try {
                const menuItems = await Promise.resolve(getMenuItems(context));
                if (!menuItems || menuItems.length === 0) return;

                // 顯示選單
                await this.showMenu(button, menuItems, context, event);
            } catch (error) {
                logger.error(`取得選單項失敗: ${error.message}`);
            }
        });

        // 儲存清理函式
        button._menuEventCleanup = () => {
            removeContextMenu();
        };

        // 返回清理函式，方便外部呼叫
        return button._menuEventCleanup;
    }
}


// 建立並匯出樣式
export function addButtonMenuStyles() {
    // 確保資源管理器已初始化
    if (!ResourceManager.isInitialized()) {
        ResourceManager.init();
    }

    // 樣式已經在popup.css中定義，不需要額外新增
    logger.debug("按鈕選單樣式已從popup.css載入");
}

/**
 * 匯出預設例項
 */
export const buttonMenu = ButtonMenu.getInstance();

// 自動新增樣式
addButtonMenuStyles(); 