/**
 * 彈窗工具類
 * 提供通用的彈窗管理功能
 */

import { logger } from './logger.js';
import { UIToolkit } from "./UIToolkit.js";
import { promptAssistant } from "../modules/PromptAssistant.js";
import { ResourceManager } from './resourceManager.js';

class PopupManager {
    // 儲存目前活動彈窗及其資訊
    static activePopup = null;
    static activePopupInfo = null;
    static eventHandlers = {
        mousedown: null,
        keydown: null,
        focus: null,
        mousemove: null,
        mouseup: null
    };





    /**
     * 顯示彈窗，確保同時只有一個彈窗顯示
     */
    static async showPopup(options) {
        const { popup, anchorButton, buttonInfo, onClose, preventCloseOnElementTypes = [], enableResize = false } = options;

        // Close any open context menus first
        const { buttonMenu } = await import('../services/btnMenu.js');
        buttonMenu.hideMenu();

        // 如果已有其他彈窗，先關閉它
        if (this.activePopup && this.activePopup !== popup) {
            // 【關鍵】標記正在切換彈窗
            this._isTransitioning = true;

            // 清除目前活動彈窗引用，避免hidePopup中的狀態衝突
            this.activePopup = null;
            this.activePopupInfo = null;

            // 清理所有事件監聽器
            this.cleanupAllEventListeners();

            // 關閉舊彈窗
            if (oldPopupInfo && oldPopupInfo.onClose) {
                try {
                    oldPopupInfo.onClose();
                } catch (error) {
                    logger.error(`執行關閉回撥失敗: ${error.message}`);
                }
            }

            // 新增關閉動畫
            const isPopupUp = oldPopup.classList.contains('popup-up');
            oldPopup.classList.add(isPopupUp ? 'popup-closing-up' : 'popup-closing-down');

            // 等待動畫完成後再顯示新彈窗
            return new Promise(resolve => {
                setTimeout(() => {
                    if (oldPopup.parentNode) {
                        oldPopup.parentNode.removeChild(oldPopup);
                    }
                    // 顯示新彈窗
                    this._showNewPopup(options);
                    // 清除切換標記
                    this._isTransitioning = false;
                    resolve();
                }, 200);
            });
        } else {
            // 沒有活動彈窗，直接顯示新彈窗
            return Promise.resolve(this._showNewPopup(options));
        }
    }

    /**
     * 顯示新彈窗的內部方法
     */
    static _showNewPopup(options) {
        const { popup, anchorButton, buttonInfo, onClose, preventCloseOnElementTypes = [], enableResize = false } = options;

        // 在所有其他視窗關閉後，設定活動按鈕狀態
        if (buttonInfo) {
            UIToolkit.setActiveButton(buttonInfo);
        }

        // 儲存目前彈窗資訊
        this.activePopup = popup;
        this.activePopupInfo = {
            anchorButton,
            buttonInfo,
            onClose,
            preventCloseOnElementTypes
        };

        // 計算彈窗位置
        this.positionPopup(popup, anchorButton);

        // 新增到文件
        document.body.appendChild(popup);

        // 設定關閉事件
        this.setupCloseEvents(popup, () => {
            this.hidePopup(popup, onClose);
        });

        // 設定拖動事件
        this.setupDragEvents(popup);

        // 如果啟用視窗大小調節，在彈窗完全初始化後設定
        if (enableResize) {
            // 使用 setTimeout 確保在 DOM 完全渲染後再新增調節功能
            setTimeout(() => {
                this.setupResizeEvents(popup);
            }, 0);
        }

        // 返回彈窗元素
        return popup;
    }

    /**
     * 清理所有事件監聽器
     */
    static cleanupAllEventListeners() {
        // 清理全域性事件監聽器
        Object.entries(this.eventHandlers).forEach(([event, handler]) => {
            if (handler) {
                try {
                    if (event === 'focus') {
                        document.removeEventListener(event, handler, true);
                    } else {
                        document.removeEventListener(event, handler);
                    }
                } catch (error) {
                    logger.error(`移除事件監聽器失敗: ${event}, ${error.message}`);
                }
                this.eventHandlers[event] = null;
            }
        });

        // 恢復原始的選擇變化事件處理函式
        if (window.app?.canvas && this.activePopup?._originalOnSelectionChange) {
            window.app.canvas.onSelectionChange = this.activePopup._originalOnSelectionChange;
            this.activePopup._originalOnSelectionChange = null;
        }

        // 執行彈窗自身的清理函式
        if (this.activePopup && typeof this.activePopup._cleanup === 'function') {
            try {
                this.activePopup._cleanup();
            } catch (error) {
                logger.error(`執行彈窗清理函式失敗: ${error.message}`);
            }
        }

        // 確保所有事件處理函式引用都被重置
        this.eventHandlers = {
            mousedown: null,
            keydown: null,
            focus: null,
            mousemove: null,
            mouseup: null
        };

        // logger.debug('彈窗管理 | 動作:清理所有事件監聽器');
    }

    /**
     * 設定拖動事件
     */
    static setupDragEvents(popup) {
        const titleBar = popup.querySelector('.popup_title_bar');
        if (!titleBar) return;

        // 設定滑鼠樣式，表示可拖動
        titleBar.style.cursor = 'move';

        // 拖動相關變數
        let isDragging = false;
        let dragOffset = { x: 0, y: 0 };

        const handleMouseDown = (e) => {
            // 如果點選的是按鈕、輸入框或調節手柄，不啟動拖動
            if (e.target.closest('.popup_btn') ||
                e.target.closest('.popup_action_btn') ||
                e.target.closest('.popup_resize_handle') ||
                e.target.tagName === 'INPUT' ||
                e.target.closest('input')) {
                return;
            }

            // 如果點選的是標題欄或標題文字，允許拖動
            if (e.target.closest('.popup_title') || e.target === titleBar || e.target.closest('.popup_search_container')) {
                e.preventDefault();
                isDragging = true;

                // 新增拖動狀態類
                popup.classList.add('dragging');
                titleBar.classList.add('dragging');

                // 計算滑鼠點選位置與彈窗左上角的偏移
                // 使用強制迴流確保取得準確的位置資訊
                void popup.offsetWidth; // 強制迴流
                const rect = popup.getBoundingClientRect();
                dragOffset = {
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top
                };

                // 新增拖動時的樣式
                popup.style.transition = 'none';
                titleBar.style.cursor = 'grabbing';

                // 新增臨時的全域性事件監聽器
                document.addEventListener('mousemove', handleMouseMove, { passive: false });
                document.addEventListener('mouseup', handleMouseUp, { once: true });
            }
        };

        const handleMouseMove = (e) => {
            if (!isDragging) return;

            e.preventDefault();

            // 計算新位置，確保不超出視窗邊界
            const newLeft = Math.max(0, Math.min(
                e.clientX - dragOffset.x,
                window.innerWidth - popup.offsetWidth
            ));
            const newTop = Math.max(0, Math.min(
                e.clientY - dragOffset.y,
                window.innerHeight - popup.offsetHeight
            ));

            // 更新彈窗位置
            popup.style.left = `${newLeft}px`;
            popup.style.top = `${newTop}px`;
        };

        const handleMouseUp = () => {
            if (!isDragging) return;

            isDragging = false;

            // 移除拖動狀態類
            popup.classList.remove('dragging');
            titleBar.classList.remove('dragging');

            titleBar.style.cursor = 'move';
            popup.style.transition = ''; // 恢復過渡效果

            // 移除臨時的事件監聽器
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };

        // 只新增初始的mousedown事件監聽
        titleBar.addEventListener('mousedown', handleMouseDown);

        // 改進清理函式的儲存方式，避免覆蓋
        if (!popup._cleanupFunctions) {
            popup._cleanupFunctions = [];
        }

        popup._cleanupFunctions.push(() => {
            titleBar.removeEventListener('mousedown', handleMouseDown);
            // 確保清理可能殘留的事件監聽器
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        });

        // 如果還沒有總的清理函式，建立一個
        if (!popup._cleanup) {
            popup._cleanup = () => {
                if (popup._cleanupFunctions) {
                    popup._cleanupFunctions.forEach(cleanup => cleanup());
                    popup._cleanupFunctions = [];
                }
            };
        }
    }

    /**
     * 設定視窗大小調節事件
     */
    static setupResizeEvents(popup) {
        // ---視窗大小調節功能---
        // 檢查是否已經有調節手柄，避免重複建立
        if (popup.querySelector('.popup_resize_handle')) {
            return;
        }

        // 建立右下角拖拽手柄
        const resizeHandle = document.createElement('div');
        resizeHandle.className = 'popup_resize_handle';

        // 新增調節手柄圖示
        const handleIcon = ResourceManager.getIcon('icon-resize-handle.svg');
        if (handleIcon) {
            resizeHandle.appendChild(handleIcon);
        }

        popup.appendChild(resizeHandle);

        // 強制迴流確保手柄正確渲染
        void resizeHandle.offsetWidth;

        // 視窗大小調節相關變數
        let isResizing = false;
        let startX, startY, startWidth, startHeight;
        const minWidth = 300; // 最小寬度
        const minHeight = 200; // 最小高度

        const handleResizeStart = (e) => {
            // 阻止事件冒泡到拖動處理器
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();

            isResizing = true;
            startX = e.clientX;
            startY = e.clientY;

            // 強制迴流確保取得準確尺寸
            void popup.offsetWidth;
            const rect = popup.getBoundingClientRect();
            startWidth = rect.width;
            startHeight = rect.height;

            // 新增調節狀態類
            popup.classList.add('resizing');

            // 停用過渡效果
            popup.style.transition = 'none';

            // 阻止文字選擇
            document.body.style.userSelect = 'none';
            document.body.style.cursor = 'nw-resize';

            // 新增臨時的全域性事件監聽器
            document.addEventListener('mousemove', handleResizeMove, { passive: false, capture: true });
            document.addEventListener('mouseup', handleResizeEnd, { once: true, capture: true });

            logger.debug('開始調節視窗大小');
        };

        const handleResizeMove = (e) => {
            if (!isResizing) return;

            e.preventDefault();
            e.stopPropagation();

            // 計算新的尺寸
            const deltaX = e.clientX - startX;
            const deltaY = e.clientY - startY;

            let newWidth = Math.max(minWidth, startWidth + deltaX);
            let newHeight = Math.max(minHeight, startHeight + deltaY);

            // 確保不超出視窗邊界
            const rect = popup.getBoundingClientRect();
            const maxWidth = window.innerWidth - rect.left - 8;
            const maxHeight = window.innerHeight - rect.top - 8;

            newWidth = Math.min(newWidth, maxWidth);
            newHeight = Math.min(newHeight, maxHeight);

            // 應用新尺寸
            popup.style.width = `${newWidth}px`;
            popup.style.height = `${newHeight}px`;
        };

        const handleResizeEnd = (e) => {
            if (!isResizing) return;

            isResizing = false;

            // 移除調節狀態類
            popup.classList.remove('resizing');

            // 恢復過渡效果
            popup.style.transition = '';

            // 恢復預設樣式
            document.body.style.userSelect = '';
            document.body.style.cursor = '';

            // 移除臨時的事件監聽器
            document.removeEventListener('mousemove', handleResizeMove, { capture: true });
            document.removeEventListener('mouseup', handleResizeEnd, { capture: true });

            // 儲存標籤彈窗的尺寸
            if (popup.classList.contains('tag_popup')) {
                const rect = popup.getBoundingClientRect();
                // 動態匯入 TagManager 並儲存尺寸
                import('../modules/tag.js').then(({ TagManager }) => {
                    TagManager.setPopupSize(rect.width, rect.height);
                }).catch(err => {
                    logger.error(`儲存視窗大小失敗: ${err.message}`);
                });
            }

            logger.debug('完成調節視窗大小');
        };

        // 新增初始的mousedown事件監聽，使用 capture 模式確保優先處理
        resizeHandle.addEventListener('mousedown', handleResizeStart, { capture: true });

        // 新增滑鼠懸停效果來提高可見性
        resizeHandle.addEventListener('mouseenter', () => {
            resizeHandle.style.opacity = '1';
        });

        resizeHandle.addEventListener('mouseleave', () => {
            if (!isResizing) {
                resizeHandle.style.opacity = '0.7';
            }
        });

        // 改進清理函式的儲存方式，避免覆蓋
        if (!popup._cleanupFunctions) {
            popup._cleanupFunctions = [];
        }

        popup._cleanupFunctions.push(() => {
            resizeHandle.removeEventListener('mousedown', handleResizeStart, { capture: true });
            resizeHandle.removeEventListener('mouseenter', () => { });
            resizeHandle.removeEventListener('mouseleave', () => { });
            // 確保清理可能殘留的事件監聽器
            document.removeEventListener('mousemove', handleResizeMove, { capture: true });
            document.removeEventListener('mouseup', handleResizeEnd, { capture: true });

            // 恢復預設樣式
            document.body.style.userSelect = '';
            document.body.style.cursor = '';
        });

        // 如果還沒有總的清理函式，建立一個
        if (!popup._cleanup) {
            popup._cleanup = () => {
                if (popup._cleanupFunctions) {
                    popup._cleanupFunctions.forEach(cleanup => cleanup());
                    popup._cleanupFunctions = [];
                }
            };
        }

        // logger.debug('視窗大小調節功能已啟用');
    }

    /**
     * 定位彈窗
     */
    static positionPopup(popup, anchorButton) {
        try {
            const buttonRect = anchorButton.getBoundingClientRect();
            const viewportHeight = window.innerHeight;
            const viewportWidth = window.innerWidth;

            // 設定初始顯示以取得尺寸
            popup.style.visibility = 'hidden';
            popup.style.display = 'flex'; // 使用flex佈局
            popup.style.flexDirection = 'column';
            document.body.appendChild(popup);

            // 強制迴流以確保取得準確的尺寸
            void popup.offsetWidth;
            const popupRect = popup.getBoundingClientRect();
            document.body.removeChild(popup);
            popup.style.visibility = 'visible';

            // 計算垂直位置
            const spaceAbove = buttonRect.top;
            const spaceBelow = viewportHeight - buttonRect.bottom;
            const showBelow = spaceBelow >= popupRect.height || spaceBelow > spaceAbove;

            // 設定垂直位置
            if (showBelow) {
                popup.style.top = `${buttonRect.bottom}px`;
                popup.classList.remove('popup-up');
                popup.classList.add('popup-down');
            } else {
                popup.style.top = `${buttonRect.top - popupRect.height}px`;
                popup.classList.remove('popup-down');
                popup.classList.add('popup-up');
            }

            // 計算水平位置
            const buttonCenterX = buttonRect.left + buttonRect.width / 2;
            const centeredLeftEdge = buttonCenterX - popupRect.width / 2;
            const centeredRightEdge = buttonCenterX + popupRect.width / 2;
            const canCenterHorizontally = centeredLeftEdge >= 0 && centeredRightEdge <= viewportWidth;

            if (showBelow) {
                // 下方顯示時，依然居中
                if (canCenterHorizontally) {
                    popup.style.left = `${centeredLeftEdge}px`;
                } else if (centeredLeftEdge < 0) {
                    popup.style.left = '8px';
                } else {
                    popup.style.left = `${viewportWidth - popupRect.width - 8}px`;
                }
            } else {
                // 上方顯示時，左對齊（彈窗左側與按鈕左側對齊），但保證不超出右側和左側
                let left = buttonRect.left;
                if (left + popupRect.width > viewportWidth - 8) {
                    left = viewportWidth - popupRect.width - 8;
                }
                if (left < 8) {
                    left = 8;
                }
                popup.style.left = `${left}px`;
            }
        } catch (error) {
            logger.error(`彈窗 | 位置計算失敗 | 錯誤:${error.message}`);
        }
    }

    /**
     * 設定關閉事件
     */
    static setupCloseEvents(popup, onClose) {
        // 清理之前的事件監聽器
        this.cleanupAllEventListeners();

        // 儲存原始的選擇變化事件處理函式
        if (window.app?.canvas) {
            popup._originalOnSelectionChange = window.app.canvas.onSelectionChange;

            // 重寫選擇變化事件處理函式
            window.app.canvas.onSelectionChange = (...args) => {
                // 如果彈窗已經不存在，恢復原始處理函式
                if (!popup.isConnected) {
                    if (popup._originalOnSelectionChange) {
                        window.app.canvas.onSelectionChange = popup._originalOnSelectionChange;
                    }
                    return;
                }

                // 呼叫原始處理函式
                if (popup._originalOnSelectionChange) {
                    popup._originalOnSelectionChange.apply(window.app.canvas, args);
                }

                // 取得目前聚焦的元素
                const activeElement = document.activeElement;

                // 檢查是否為標籤相關的輸入框獲得焦點
                const preventCloseTypes = this.activePopupInfo?.preventCloseOnElementTypes || [];
                const isSpecialInput = activeElement &&
                    preventCloseTypes.some(type => {
                        return activeElement.classList.contains(type) ||
                            activeElement.closest(`.${type}`) !== null;
                    });

                // 檢查是否為目標輸入框
                const isTargetInput = activeElement && (
                    activeElement.classList.contains('comfy-multiline-input') ||
                    activeElement.closest('.comfy-multiline-input') !== null ||
                    activeElement.closest('.comfy-markdown') !== null ||
                    activeElement.closest('.widget-markdown') !== null ||
                    activeElement.closest('.tiptap') !== null ||
                    activeElement.closest('.ProseMirror') !== null
                );

                // 檢查是否是目前節點的輸入框
                const isCurrentNodeInput = this.activePopupInfo?.buttonInfo?.widget &&
                    Object.values(window.PromptAssistantInputWidgetMap || {}).some(mapping => {
                        return (mapping.inputEl === activeElement || mapping.inputEl?.contains(activeElement)) &&
                            mapping.widget === this.activePopupInfo.buttonInfo.widget;
                    });

                // 只有當是特殊輸入框或目前節點的輸入框時才阻止關閉
                if (isSpecialInput || isCurrentNodeInput || isTargetInput) {
                    logger.debug('彈窗 | 保持開啟 | 原因:' + (isSpecialInput ? '特殊輸入框聚焦' : (isCurrentNodeInput ? '目前節點輸入框聚焦' : '目標輸入框聚焦')));
                    return;
                }

                // 其他情況關閉彈窗
                if (typeof onClose === 'function') {
                    onClose();
                }
            };
        }

        // 記錄滑鼠點選時間，用於避免雙擊問題
        popup._lastClickTime = 0;

        // 點選外部關閉
        const handleOutsideClick = (e) => {
            // 如果彈窗已經不存在，移除事件監聽
            if (!popup.isConnected) {
                document.removeEventListener('mousedown', handleOutsideClick);
                return;
            }

            // 防止快速連續點選導致的問題
            const now = Date.now();
            if (now - popup._lastClickTime < 200) {
                return;
            }
            popup._lastClickTime = now;

            // 檢查點選目標是否在彈窗內或是觸發按鈕
            const isInPopup = popup.contains(e.target);
            const isInButton = e.target.closest('.prompt-assistant-button');
            const isInActiveButton = this.activePopupInfo?.anchorButton === e.target ||
                this.activePopupInfo?.anchorButton?.contains(e.target);

            // 檢查是否點選的是需要阻止關閉的元素型別
            const preventCloseTypes = this.activePopupInfo?.preventCloseOnElementTypes || [];
            const isPreventCloseElement = preventCloseTypes.some(className => {
                return e.target.classList.contains(className) ||
                    e.target.closest(`.${className}`) !== null;
            });

            // 檢查是否點選的是上下文選單、確認彈窗或設定對話方塊
            const isContextMenu = e.target.closest('.pa-context-menu') || e.target.closest('.pa-confirm-popup');
            const isSettingsModal = e.target.closest('.settings-modal') || e.target.closest('.settings-modal-overlay');
            if (isContextMenu || isSettingsModal) return;

            // 檢查是否點選的是目標輸入框
            const isTargetInput = e.target.classList.contains('comfy-multiline-input') ||
                e.target.closest('.comfy-multiline-input') !== null ||
                e.target.closest('.comfy-markdown') !== null ||
                e.target.closest('.widget-markdown') !== null ||
                e.target.closest('.tiptap') !== null ||
                e.target.closest('.ProseMirror') !== null;

            // 檢查是否是目前節點的輸入框
            const isCurrentNodeInput = this.activePopupInfo?.buttonInfo?.widget &&
                Object.values(window.PromptAssistantInputWidgetMap || {}).some(mapping => {
                    return (mapping.inputEl === e.target || mapping.inputEl?.contains(e.target)) &&
                        mapping.widget === this.activePopupInfo.buttonInfo.widget;
                });

            // 如果點選在彈窗外且不是點選啟用按鈕，且不是阻止關閉的元素，且不是目前節點的輸入框/目標輸入框，則關閉彈窗
            if (!isInPopup && !(isInButton && isInActiveButton) &&
                !isPreventCloseElement && !isCurrentNodeInput && !isTargetInput) {
                if (typeof onClose === 'function') {
                    onClose();
                }
            }
        };

        // 新增聚焦事件監聽，防止標籤相關的輸入框聚焦導致彈窗關閉
        const handleFocus = (e) => {
            // 如果彈窗已經不存在，移除事件監聽
            if (!popup.isConnected) {
                document.removeEventListener('focus', handleFocus, true);
                return;
            }

            const preventCloseTypes = this.activePopupInfo?.preventCloseOnElementTypes || [];
            const isSpecialInput = preventCloseTypes.some(type => {
                return e.target.classList.contains(type) ||
                    e.target.closest(`.${type}`) !== null;
            });

            // 檢查是否是目前節點的輸入框
            const isCurrentNodeInput = this.activePopupInfo?.buttonInfo?.widget &&
                Object.values(window.PromptAssistantInputWidgetMap || {}).some(mapping => {
                    return (mapping.inputEl === e.target || mapping.inputEl?.contains(e.target)) &&
                        mapping.widget === this.activePopupInfo.buttonInfo.widget;
                });

            // 只有當是特殊輸入框或目前節點的輸入框獲得焦點時，才阻止關閉
            if (isSpecialInput || isCurrentNodeInput) {
                e.stopPropagation();
                logger.debug('彈窗 | 阻止關閉 | 原因:' + (isSpecialInput ? '特殊輸入框聚焦' : '目前節點輸入框聚焦'));
            }
        };

        // ESC鍵關閉
        const handleEscKey = (e) => {
            // 如果彈窗已經不存在，移除事件監聽
            if (!popup.isConnected) {
                document.removeEventListener('keydown', handleEscKey);
                return;
            }

            if (e.key === 'Escape') {
                // 如果存在設定對話方塊，不關閉標籤彈窗（讓設定對話方塊處理 ESC）
                const settingsModal = document.querySelector('.settings-modal');
                if (settingsModal) return;

                if (typeof onClose === 'function') {
                    onClose();
                }
            }
        };

        // 儲存事件處理函式引用
        this.eventHandlers.mousedown = handleOutsideClick;
        this.eventHandlers.keydown = handleEscKey;
        this.eventHandlers.focus = handleFocus;

        // 確保移除可能存在的舊事件監聽器
        try {
            document.removeEventListener('mousedown', this.eventHandlers.mousedown);
            document.removeEventListener('keydown', this.eventHandlers.keydown);
            document.removeEventListener('focus', this.eventHandlers.focus, true);
        } catch (error) {
            // 忽略可能的錯誤
        }

        // 新增事件監聽
        document.addEventListener('mousedown', handleOutsideClick);
        document.addEventListener('keydown', handleEscKey);
        document.addEventListener('focus', handleFocus, true); // 使用捕獲模式

        // 儲存清理函式到彈窗例項
        popup._cleanup = () => {
            document.removeEventListener('mousedown', handleOutsideClick);
            document.removeEventListener('keydown', handleEscKey);
            document.removeEventListener('focus', handleFocus, true);

            // 恢復原始的選擇變化事件處理函式
            if (window.app?.canvas && popup._originalOnSelectionChange) {
                window.app.canvas.onSelectionChange = popup._originalOnSelectionChange;
                popup._originalOnSelectionChange = null;
            }
        };

        // logger.debug('彈窗管理 | 動作:設定關閉事件');
    }

    /**
     * 隱藏彈窗
     */
    static hidePopup(popup, onClose) {
        if (!popup) return;

        // 如果是目前活動彈窗，則清除引用
        if (this.activePopup === popup) {
            // 儲存資訊用於下面的回撥
            const popupInfo = this.activePopupInfo;

            // 執行彈窗自身的清理函式
            if (popup._cleanup && typeof popup._cleanup === 'function') {
                try {
                    popup._cleanup();
                    popup._cleanup = null; // 防止重複呼叫
                } catch (error) {
                    logger.error(`執行彈窗清理函式失敗: ${error.message}`);
                }
            }

            // 清除活躍彈窗引用
            this.activePopup = null;
            this.activePopupInfo = null;

            // 清理所有事件監聽器
            this.cleanupAllEventListeners();

            // 重置中央按鈕狀態
            if (popupInfo && popupInfo.buttonInfo) {
                const { widget, buttonId } = popupInfo.buttonInfo;
                // 無論按鈕狀態如何，都強制重置
                UIToolkit.setActiveButton(null);
                // 強制更新所有例項的可見性
                promptAssistant.updateAllInstancesVisibility();
                // 強制更新目前widget的狀態
                if (widget) {
                    promptAssistant.updateAssistantVisibility(widget);
                }
            }

            // 即使沒有buttonInfo，也嘗試更新所有例項狀態
            if (!popupInfo || !popupInfo.buttonInfo) {
                UIToolkit.setActiveButton(null);
                promptAssistant.updateAllInstancesVisibility();
            }

            // 執行關閉回撥
            if (typeof onClose === 'function') {
                try {
                    onClose();
                } catch (error) {
                    logger.error(`執行關閉回撥失敗: ${error.message}`);
                }
            }
        }

        // 新增關閉動畫
        const isPopupUp = popup.classList.contains('popup-up');
        popup.classList.add(isPopupUp ? 'popup-closing-up' : 'popup-closing-down');

        // 動畫結束後移除元素
        return new Promise(resolve => {
            setTimeout(() => {
                if (popup.parentNode) {
                    popup.parentNode.removeChild(popup);
                }
                resolve();
            }, 200);
        });
    }

    /**
     * 關閉所有開啟的彈窗
     */
    static async closeAllPopups() {
        if (this.activePopup) {
            // 儲存目前活動彈窗資訊
            const popupInfo = this.activePopupInfo;
            const activePopup = this.activePopup;

            // 執行彈窗自身的清理函式
            if (activePopup._cleanup && typeof activePopup._cleanup === 'function') {
                try {
                    activePopup._cleanup();
                    activePopup._cleanup = null; // 防止重複呼叫
                } catch (error) {
                    logger.error(`執行彈窗清理函式失敗: ${error.message}`);
                }
            }

            // 清除活躍彈窗引用
            this.activePopup = null;
            this.activePopupInfo = null;

            // 清理所有事件監聽器
            this.cleanupAllEventListeners();

            // 重置中央按鈕狀態
            if (popupInfo && popupInfo.buttonInfo) {
                const { widget, buttonId } = popupInfo.buttonInfo;
                // 無論按鈕狀態如何，都強制重置
                UIToolkit.setActiveButton(null);
                // 強制更新所有例項的可見性
                promptAssistant.updateAllInstancesVisibility();
                // 強制更新目前widget的狀態
                if (widget) {
                    promptAssistant.updateAssistantVisibility(widget);
                }
            }

            // 即使沒有buttonInfo，也嘗試更新所有例項狀態
            if (!popupInfo || !popupInfo.buttonInfo) {
                UIToolkit.setActiveButton(null);
                promptAssistant.updateAllInstancesVisibility();
            }

            // 執行關閉回撥
            if (popupInfo && popupInfo.onClose) {
                try {
                    popupInfo.onClose();
                } catch (error) {
                    logger.error(`執行關閉回撥失敗: ${error.message}`);
                }
            }
        }

        // 取得所有彈窗
        const popups = document.querySelectorAll('.popup_container');
        const closePromises = [];

        // 為所有彈窗新增關閉動畫
        popups.forEach(popup => {
            // 執行彈窗自身的清理函式
            if (popup._cleanup && typeof popup._cleanup === 'function') {
                try {
                    popup._cleanup();
                    popup._cleanup = null; // 防止重複呼叫
                } catch (error) {
                    logger.error(`執行彈窗清理函式失敗: ${error.message}`);
                }
            }

            const isPopupUp = popup.classList.contains('popup-up');
            popup.classList.add(isPopupUp ? 'popup-closing-up' : 'popup-closing-down');

            // 新增到Promise陣列
            closePromises.push(new Promise(resolve => {
                setTimeout(() => {
                    if (popup.parentNode) {
                        popup.parentNode.removeChild(popup);
                    }
                    resolve();
                }, 200);
            }));
        });

        // 等待所有彈窗關閉完成
        await Promise.all(closePromises);

        logger.debug('彈窗管理 | 動作:關閉所有彈窗');
    }

    /**
     * 寫入內容到輸入框
     */
    static writeToInput(content, nodeId, inputId) {
        return UIToolkit.writeToInput(content, nodeId, inputId, { highlight: true, focus: false });
    }

    /**
     * 在游標位置插入內容
     */
    static insertAtCursor(content, nodeId, inputId) {
        return UIToolkit.insertAtCursor(content, nodeId, inputId, { highlight: true });
    }
}

export { PopupManager };