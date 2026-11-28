/**
 * 通用UI元件庫
 * 提供專案中可複用的UI元件
 */

import { app } from "../../../../scripts/app.js";
import { logger } from '../utils/logger.js';
import { tUI, localizeElement, observeLocalizedMutations } from "../utils/uiI18n.js";

// ---動態 Z-Index 計算---
/**
 * 取得 ComfyUI 設定彈窗的 z-index 值
 * 只針對 ComfyUI 的 p-dialog 元素進行查詢，避免遍歷所有 DOM 元素造成效能問題
 * @returns {number} ComfyUI 彈窗的 z-index 值，如果不存在則返回基礎值
 */
function getComfyUIDialogZIndex() {
    // ComfyUI 使用 PrimeVue，設定彈窗的類名是 .p-dialog
    const comfyDialog = document.querySelector('.p-dialog');
    if (comfyDialog) {
        const zIndex = parseInt(window.getComputedStyle(comfyDialog).zIndex, 10);
        if (!isNaN(zIndex)) {
            return zIndex;
        }
    }
    // 如果沒有找到 ComfyUI 彈窗，返回 CSS 變數定義的基礎值
    return 10200;
}

/**
 * 建立通用的設定彈窗
 * @param {Object} options 彈窗設定選項
 * @param {string} options.title 彈窗標題
 * @param {Function} options.renderContent 渲染彈窗內容的函式
 * @param {Function} options.renderNotice 渲染通知區域的函式（可選，顯示在標題和內容之間）
 * @param {Function} options.onSave 儲存按鈕點選回撥
 * @param {Function} options.onCancel 取消按鈕點選回撥（可選）
 * @param {boolean} options.isConfirmDialog 是否是確認對話方塊（可選）
 * @param {string} options.saveButtonText 儲存按鈕文字（可選）
 * @param {string} options.cancelButtonText 取消按鈕文字（可選）
 * @param {string} options.saveButtonIcon 儲存按鈕圖示（可選）
 * @param {boolean} options.isDangerButton 儲存按鈕是否為危險按鈕樣式（可選，紅色背景）
 * @param {boolean} options.disableBackdropAndCloseOnClickOutside 停用遮罩層和點選外部關閉（可選）
 */
export function createSettingsDialog(options) {
    try {
        const {
            title,
            renderContent,
            renderNotice = null,
            onSave,
            onCancel = null,
            onClose = null,  // 關閉回撥（無論儲存還是取消都會呼叫）
            isConfirmDialog = false,
            saveButtonText = tUI('儲存'),
            cancelButtonText = tUI('取消'),
            saveButtonIcon = 'pi-check',
            isDangerButton = false,  // 是否為危險按鈕
            dialogClassName = null,
            disableBackdropAndCloseOnClickOutside = false,
            onBackdropClick = null,
            hideFooter = false,  // 是否隱藏底部按鈕
            hideCancelButton = false,
            saveButtonClassName = null,
        } = options;

        let overlay = null;
        if (!disableBackdropAndCloseOnClickOutside) {
            // 建立遮罩層
            overlay = document.createElement('div');
            overlay.className = 'settings-modal-overlay';
            document.body.appendChild(overlay);
        }


        // 建立彈窗
        const modal = document.createElement('div');
        modal.className = 'settings-modal pa-settings-root';

        // 如果提供了額外的對話方塊類名，新增到modal
        if (dialogClassName) {
            modal.classList.add(dialogClassName);
        }

        // 如果是確認對話方塊，設定特殊樣式
        if (isConfirmDialog) {
            // 只有在沒有提供自訂類名的情況下才設定預設寬度
            if (!dialogClassName) {
                modal.style.width = 'min(90vw, 400px)';
            }
            modal.style.minHeight = 'auto';
            // z-index 由 CSS 的 .settings-modal 和 .settings-modal-overlay 統一管理，不需要在 JS 中設定
        }

        // 表單修改狀態
        let isFormModified = false;

        // 內部關閉函式：關閉彈窗並呼叫 onClose 回撥
        let stopContentLocalization = null;
        const closeDialog = () => {
            if (stopContentLocalization) {
                stopContentLocalization();
                stopContentLocalization = null;
            }
            closeModalWithAnimation(modal, overlay);
            // 在動畫完成後呼叫 onClose 回撥
            if (onClose) {
                setTimeout(() => {
                    onClose();
                }, 300); // 與動畫時間匹配
            }
        };

        // 處理關閉彈窗的邏輯
        const handleCloseModal = async (saveAction) => {
            // 如果是儲存操作，直接儲存並關閉，不彈出確認對話方塊
            if (saveAction) {
                try {
                    await onSave(content);
                    closeDialog();
                } catch (error) {
                    app.extensionManager.toast.add({
                        severity: "error",
                        summary: tUI("儲存失敗"),
                        detail: error.message,
                        life: 3000
                    });
                }
                return;
            }

            // 只有在表單被修改、不是確認對話方塊、且未提供 onCancel 時才顯示確認對話方塊
            // 如果提供了 onCancel，表示呼叫者選擇跳過二次確認
            if (isFormModified && !isConfirmDialog && !onCancel) {
                // 建立確認對話方塊
                createSettingsDialog({
                    title: tUI('確認操作'),
                    isConfirmDialog: true,
                    saveButtonText: tUI('返回'),
                    saveButtonIcon: 'pi-undo',
                    cancelButtonText: tUI('關閉'),
                    renderContent: (content) => {
                        content.style.textAlign = 'center';
                        content.style.padding = '1rem';

                        const confirmMessage = document.createElement('p');
                        confirmMessage.textContent = tUI('設定已修改，是否儲存？');
                        confirmMessage.style.margin = '0';
                        confirmMessage.style.fontSize = '1rem';

                        content.appendChild(confirmMessage);
                    },
                    onSave: () => {
                        // 返回按鈕只關閉確認對話方塊，不執行儲存操作
                        // 這裡不需要做任何操作，因為預設的對話方塊關閉邏輯會在點選按鈕後執行
                    },
                    onCancel: () => {
                        // 關閉主對話方塊
                        closeDialog();
                    }
                });
            } else {
                // 沒有修改或是確認對話方塊或有 onCancel，直接關閉
                if (onCancel && !isConfirmDialog) {
                    onCancel();
                }
                closeDialog();
            }
        };

        if (!disableBackdropAndCloseOnClickOutside) {
            // 點選遮罩層關閉彈窗
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    if (onBackdropClick) onBackdropClick();
                    else handleCloseModal(false);
                }
            });
        }

        // 建立彈窗頭部
        const header = document.createElement('div');
        header.className = 'p-dialog-header';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'p-dialog-title';
        titleSpan.innerHTML = title;

        const closeButton = document.createElement('button');
        closeButton.className = 'p-dialog-header-icon p-dialog-header-close p-link';
        closeButton.setAttribute('aria-label', tUI('關閉'));
        closeButton.innerHTML = '<span class="pi pi-times"></span>';
        closeButton.onclick = () => {
            handleCloseModal(false);
        };

        const headerIcons = document.createElement('div');
        headerIcons.className = 'p-dialog-header-icons';
        headerIcons.appendChild(closeButton);

        header.appendChild(titleSpan);
        header.appendChild(headerIcons);

        // 建立通知區域（在標題和內容之間）
        let noticeArea = null;
        if (renderNotice) {
            noticeArea = document.createElement('div');
            noticeArea.className = 'p-dialog-notice';
            renderNotice(noticeArea);
        }

        // 建立彈窗內容
        const content = document.createElement('div');
        content.className = 'p-dialog-content';

        // 監聽表單變化
        const trackFormChanges = (formElement) => {
            // 為所有輸入元素新增變更監聽
            const inputs = formElement.querySelectorAll('input, textarea, select');
            inputs.forEach(input => {
                const originalValue = input.type === 'checkbox' ? input.checked : input.value;

                input.addEventListener('change', () => {
                    const currentValue = input.type === 'checkbox' ? input.checked : input.value;
                    // 只有當值真正改變時才標記為已修改
                    if (currentValue !== originalValue) {
                        isFormModified = true;
                    }
                });

                if (input.tagName.toLowerCase() === 'textarea' || input.type === 'text') {
                    input.addEventListener('input', () => {
                        const currentValue = input.value;
                        // 只有當值真正改變時才標記為已修改
                        if (currentValue !== originalValue) {
                            isFormModified = true;
                        }
                    });
                }
            });

            // 監聽自訂下拉框變化
            const dropdowns = formElement.querySelectorAll('.p-dropdown');
            dropdowns.forEach(dropdown => {
                // 儲存原始選取值
                const hiddenSelect = dropdown.querySelector('select');
                const originalValue = hiddenSelect ? hiddenSelect.value : '';

                const observer = new MutationObserver(() => {
                    const currentValue = hiddenSelect ? hiddenSelect.value : '';
                    // 只有當值真正改變時才標記為已修改
                    if (currentValue !== originalValue) {
                        isFormModified = true;
                    }
                });
                observer.observe(dropdown, { attributes: true, childList: true, subtree: true });
            });
        };

        // 渲染內容並跟蹤變化
        renderContent(content, header);
        localizeElement(header);
        if (noticeArea) {
            localizeElement(noticeArea);
        }
        localizeElement(content);
        stopContentLocalization = observeLocalizedMutations(modal);

        // 如果不是確認對話方塊且內容中有表單，新增變更跟蹤
        if (!isConfirmDialog) {
            const forms = content.querySelectorAll('form');
            forms.forEach(trackFormChanges);

            // 如果沒有找到表單，則監視整個內容區域
            if (forms.length === 0) {
                trackFormChanges(content);
            }
        }

        // 建立彈窗底部
        const footer = document.createElement('div');
        footer.className = 'p-dialog-footer';

        const cancelButton = document.createElement('button');
        cancelButton.className = 'p-button p-component p-button-secondary';
        cancelButton.innerHTML = `<span class="p-button-icon-left pi pi-times"></span><span class="p-button-label">${cancelButtonText}</span>`;

        // 為不同型別的對話方塊設定不同的關閉行為
        if (isConfirmDialog) {
            cancelButton.onclick = () => {
                // 對於確認對話方塊，"關閉"按鈕應執行onCancel回撥（該回撥負責關閉主視窗），然後關閉自己
                if (onCancel) {
                    onCancel();
                }
                closeDialog();
            };
        } else {
            cancelButton.onclick = () => {
                // 對於普通對話方塊，使用標準的關閉處理邏輯
                handleCloseModal(false);
            };
        }

        const saveButton = document.createElement('button');
        // 根據isDangerButton引數設定按鈕樣式
        saveButton.className = isDangerButton
            ? 'p-button p-component p-button-danger'
            : 'p-button p-component';
        if (saveButtonClassName) saveButton.classList.add(saveButtonClassName);
        saveButton.innerHTML = `<span class="p-button-icon-left pi ${saveButtonIcon}"></span><span class="p-button-label">${saveButtonText}</span>`;
        saveButton.onclick = () => {
            // 如果是確認對話方塊中的返回按鈕，直接關閉確認對話方塊
            if (isConfirmDialog) {
                try {
                    // 對於確認對話方塊，先執行onSave回撥，然後關閉彈窗
                    const result = onSave && onSave(content);
                    // 如果onSave返回Promise，等待其完成
                    if (result instanceof Promise) {
                        result.then(() => {
                            closeDialog();
                        }).catch(error => {
                            logger.error(`確認對話方塊處理失敗: ${error.message}`);
                            closeDialog();
                        });
                    } else {
                        // 普通返回值，直接關閉
                        closeDialog();
                    }
                } catch (error) {
                    logger.error(`確認對話方塊處理失敗: ${error.message}`);
                    closeDialog();
                }
            } else {
                handleCloseModal(true);
            }
        };

        if (!hideCancelButton) footer.appendChild(cancelButton);
        footer.appendChild(saveButton);

        // 加入拖動功能
        let isDragging = false;
        let startX = 0;
        let startY = 0;
        let offsetX = 0;
        let offsetY = 0;

        const startDragging = (e) => {
            if (e.target === closeButton || closeButton.contains(e.target)) return;

            e.preventDefault();
            isDragging = true;

            // 取得滑鼠相對於彈窗的偏移量
            const rect = modal.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;

            // 移除居中定位
            modal.style.transform = 'none';
            modal.style.left = rect.left + 'px';
            modal.style.top = rect.top + 'px';

            // 新增拖動狀態
            modal.classList.add('dragging');

            document.addEventListener('mousemove', onDrag);
            document.addEventListener('mouseup', stopDragging);
        };

        const onDrag = (e) => {
            if (!isDragging) return;
            e.preventDefault();

            // 計算新位置（考慮滑鼠在彈窗內的偏移量）
            let newLeft = e.clientX - offsetX;
            let newTop = e.clientY - offsetY;

            // 取得視口和彈窗尺寸
            const viewportWidth = window.innerWidth;
            const viewportHeight = window.innerHeight;
            const modalRect = modal.getBoundingClientRect();
            const modalWidth = modalRect.width;
            const modalHeight = modalRect.height;

            // 邊界檢查（保持10px邊距）
            const margin = 10;
            newLeft = Math.max(margin, Math.min(newLeft, viewportWidth - modalWidth - margin));
            newTop = Math.max(margin, Math.min(newTop, viewportHeight - modalHeight - margin));

            // 更新位置
            modal.style.left = `${newLeft}px`;
            modal.style.top = `${newTop}px`;
        };

        const stopDragging = () => {
            isDragging = false;
            modal.classList.remove('dragging');
            document.removeEventListener('mousemove', onDrag);
            document.removeEventListener('mouseup', stopDragging);
        };

        header.addEventListener('mousedown', startDragging);

        // 組裝彈窗
        modal.appendChild(header);
        if (noticeArea) {
            modal.appendChild(noticeArea);
        }
        modal.appendChild(content);

        // 只有在 hideFooter 為 false 時才新增底部按鈕
        if (!hideFooter) {
            modal.appendChild(footer);
        }

        // 動態計算 z-index，確保始終在 ComfyUI 彈窗之上
        // 必須在 appendChild 之前設定，否則動畫起始幀會使用 CSS 靜態值
        const baseZIndex = getComfyUIDialogZIndex() + 10;
        modal.style.zIndex = baseZIndex;
        if (overlay) {
            overlay.style.zIndex = baseZIndex - 1;
        }

        // 顯示彈窗和遮罩層
        document.body.appendChild(modal);

        // 新增顯示動畫
        requestAnimationFrame(() => {
            modal.classList.add('modal-show');
            if (overlay) {
                overlay.classList.add('overlay-show');
            }
        });

        return modal;
    } catch (error) {
        logger.error(`建立設定彈窗失敗: ${error.message}`);
        app.extensionManager.toast.add({
            severity: "error",
            summary: tUI("建立彈窗失敗"),
            detail: error.message || tUI("建立設定彈窗過程中發生錯誤"),
            life: 3000
        });
    }
}

/**
 * 關閉彈窗時新增動畫效果
 * @param {HTMLElement} modal 彈窗元素
 * @param {HTMLElement} overlay 遮罩層元素
 */
export function closeModalWithAnimation(modal, overlay) {
    // 新增關閉動畫類
    modal.classList.remove('modal-show');
    modal.classList.add('modal-hide');
    if (overlay) {
        overlay.classList.remove('overlay-show');
        overlay.classList.add('overlay-hide');
    }

    // 等待動畫完成後移除彈窗和遮罩層
    setTimeout(() => {
        if (modal.parentNode) {
            modal.parentNode.removeChild(modal);
        }
        if (overlay && overlay.parentNode) {
            overlay.parentNode.removeChild(overlay);
        }
    }, 300); // 與 CSS transition 時間相匹配
}

/**
 * 建立表單組
 * @param {string} title 表單組標題
 * @param {Array<{text: string, url: string}>} links 標題右側的連結陣列
 * @param {Object} [options] 額外可選項
 * @param {string} [options.prefixText] 連結前的字首純文字（不作為連結，不包在標籤內）
 * @returns {HTMLElement} 表單組容器
 */
export function createFormGroup(title, links = [], options = {}) {
    const { prefixText = null } = options;

    const group = document.createElement('div');
    group.className = 'settings-form-section';

    const titleContainer = document.createElement('div');
    titleContainer.className = 'settings-form-section-header';
    titleContainer.style.display = 'flex';
    titleContainer.style.alignItems = 'center';
    titleContainer.style.justifyContent = 'space-between';
    titleContainer.style.marginBottom = '10px';

    const titleElem = document.createElement('h3');
    titleElem.className = 'settings-form-section-title';
    titleElem.textContent = tUI(title, title);
    titleElem.style.margin = '0';

    const linksContainer = document.createElement('div');
    linksContainer.style.display = 'flex';
    linksContainer.style.gap = '8px';
    linksContainer.style.alignItems = 'center';

    if (links.length > 0) {
        const serviceLinksContainer = document.createElement('div');
        serviceLinksContainer.className = 'settings-service-links';

        // 可選的字首文字，保持與連結字號一致（不包在<a>標籤內）
        if (prefixText) {
            const prefix = document.createElement('span');
            prefix.className = 'settings-service-prefix';
            prefix.textContent = tUI(prefixText, prefixText);
            serviceLinksContainer.appendChild(prefix);
        }

        links.forEach((linkInfo, index) => {
            if (index > 0) {
                // 新增分隔符
                const separator = document.createElement('span');
                separator.textContent = '｜';
                separator.className = 'settings-service-separator';
                serviceLinksContainer.appendChild(separator);
            }

            const link = document.createElement('a');
            link.href = linkInfo.url;
            link.target = '_blank';
            link.textContent = tUI(linkInfo.text, linkInfo.text);
            link.className = 'settings-service-link';

            serviceLinksContainer.appendChild(link);
        });

        linksContainer.appendChild(serviceLinksContainer);
    }

    titleContainer.appendChild(titleElem);
    titleContainer.appendChild(linksContainer);
    group.appendChild(titleContainer);

    return group;
}

/**
 * 建立浮動標籤輸入框組 (PrimeVue FloatLabel variant="on" 風格)
 * @param {string} label 標籤文字
 * @param {string} placeholder 佔位符文字
 * @param {string} type 輸入框型別
 * @returns {Object} 包含 group 和 input 的物件
 */
export function createInputGroup(label, placeholder, type = 'text') {
    const group = document.createElement('div');
    group.className = 'settings-form-group';

    // 建立浮動標籤容器
    const floatContainer = document.createElement('div');
    floatContainer.className = 'float-label-container';

    // 建立輸入框
    const input = document.createElement('input');
    input.className = 'p-inputtext p-component';
    input.type = type;
    // 使用空格作為 placeholder 以觸發 :not(:placeholder-shown) 選擇器
    input.placeholder = ' ';

    // 建立浮動標籤
    const floatLabel = document.createElement('label');
    floatLabel.textContent = tUI(label, label);

    // 組裝結構: input 在前, label 在後 (使用 ~ 選擇器)
    floatContainer.appendChild(input);
    floatContainer.appendChild(floatLabel);

    // 如果是數字輸入框,新增自訂上下調整按鈕
    if (type === 'number') {
        const buttonsContainer = document.createElement('div');
        buttonsContainer.className = 'number-input-buttons';

        // 增加按鈕
        const increaseBtn = document.createElement('button');
        increaseBtn.className = 'number-input-button';
        increaseBtn.type = 'button';
        increaseBtn.innerHTML = '<i class="pi pi-chevron-up"></i>';
        increaseBtn.addEventListener('click', () => {
            const step = parseFloat(input.step) || 1;
            const max = input.max ? parseFloat(input.max) : Infinity;
            const currentValue = parseFloat(input.value) || 0;
            const newValue = Math.min(currentValue + step, max);
            input.value = newValue;
            // 觸發change事件以儲存資料
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });

        // 減少按鈕
        const decreaseBtn = document.createElement('button');
        decreaseBtn.className = 'number-input-button';
        decreaseBtn.type = 'button';
        decreaseBtn.innerHTML = '<i class="pi pi-chevron-down"></i>';
        decreaseBtn.addEventListener('click', () => {
            const step = parseFloat(input.step) || 1;
            const min = input.min ? parseFloat(input.min) : -Infinity;
            const currentValue = parseFloat(input.value) || 0;
            const newValue = Math.max(currentValue - step, min);
            input.value = newValue;
            // 觸發change事件以儲存資料
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });

        buttonsContainer.appendChild(increaseBtn);
        buttonsContainer.appendChild(decreaseBtn);
        floatContainer.appendChild(buttonsContainer);
    }

    group.appendChild(floatContainer);

    return { group, input };
}

/**
 * 建立下拉選擇框組 (PrimeVue FloatLabel variant="on" 風格)
 * @param {string} label 標籤文字
 * @param {Array<{value: string, text: string}>} options 選項列表
 * @param {string} [initialValue=null] 初始選取的值
 * @param {Object} [config={}] 設定選項
 * @param {boolean} [config.showLabel=true] 是否顯示浮動標籤
 * @returns {Object} 包含 group 和 select 的物件
 */
export function createSelectGroup(label, options, initialValue = null, config = {}) {
    const { showLabel = true } = config;

    const group = document.createElement('div');
    group.className = 'settings-form-group';

    // 建立浮動標籤容器
    const floatContainer = document.createElement('div');
    floatContainer.className = 'float-label-container';

    // Main Container
    const dropdownContainer = document.createElement('div');
    // 增加自訂樣式類 pa-dropdown，保留 p-dropdown 以相容現有邏輯（如髒檢查與佈局選擇器）
    dropdownContainer.className = 'pa-dropdown p-dropdown p-component w-full';
    dropdownContainer.style.position = 'relative'; // Needed for panel positioning

    // Hidden select for form data and accessibility
    const select = document.createElement('select');
    const hiddenContainer = document.createElement('div');
    hiddenContainer.className = 'p-hidden-accessible';
    hiddenContainer.appendChild(select);

    // Visible Part: Label and Trigger
    const dropdownLabel = document.createElement('span');
    dropdownLabel.className = 'pa-dropdown-label p-dropdown-label p-inputtext';

    const dropdownTrigger = document.createElement('div');
    dropdownTrigger.className = 'pa-dropdown-trigger p-dropdown-trigger';
    dropdownTrigger.innerHTML = '<span class="p-dropdown-trigger-icon pi pi-chevron-down"></span>';

    // Dropdown Panel (the menu)
    const dropdownPanel = document.createElement('div');
    dropdownPanel.className = 'pa-dropdown-panel p-dropdown-panel p-component settings-modal-dropdown-panel';
    dropdownPanel.style.display = 'none'; // Initially hidden
    // z-index 由 CSS 的 --settings-dropdown-z-index 變數管理

    const dropdownItemsWrapper = document.createElement('div');
    dropdownItemsWrapper.className = 'p-dropdown-items-wrapper';

    const dropdownList = document.createElement('ul');
    dropdownList.className = 'p-dropdown-items';
    dropdownList.setAttribute('role', 'listbox');

    /**
     * 更新下拉框選項
     * @param {Array<{value: string, text: string}>} newOptions - 新選項列表
     * @param {string} [newValue=null] - 新選取的值
     */
    const updateOptions = (newOptions, newValue = null) => {
        // 清空現有選項
        select.innerHTML = '';
        dropdownList.innerHTML = '';

        if (!newOptions || newOptions.length === 0) {
            dropdownLabel.textContent = tUI('暫無選項');
            return;
        }

        // 填充新選項
        newOptions.forEach(opt => {
            const optionEl = document.createElement('option');
            optionEl.value = opt.value;
            optionEl.textContent = tUI(opt.text, opt.text);
            select.appendChild(optionEl);

            const itemEl = document.createElement('li');
            itemEl.className = 'p-dropdown-item';
            itemEl.textContent = tUI(opt.text, opt.text);
            itemEl.dataset.value = opt.value;
            itemEl.setAttribute('role', 'option');

            itemEl.addEventListener('click', (e) => {
                e.stopPropagation();
                // Update highlight
                dropdownList.querySelectorAll('.p-dropdown-item').forEach(el => el.classList.remove('p-highlight'));
                itemEl.classList.add('p-highlight');

                select.value = opt.value;
                dropdownLabel.textContent = tUI(opt.text, opt.text);
                closePanel();
                select.dispatchEvent(new Event('change', { bubbles: true }));
            });

            dropdownList.appendChild(itemEl);
        });

        // 設定選取的值
        // 如果提供了 newValue 且在選項中，則使用它；否則嘗試保持目前值；最後預設首項
        const currentVal = select.value;
        const valToSet = (newValue !== null && newOptions.some(o => o.value === newValue))
            ? newValue
            : (newOptions.some(o => o.value === currentVal) ? currentVal : newOptions[0].value);

        if (valToSet !== null) {
            const selectedOption = newOptions.find(o => o.value === valToSet);
            if (selectedOption) {
                dropdownLabel.textContent = tUI(selectedOption.text, selectedOption.text);
                select.value = selectedOption.value;
                // 設定高亮
                const initialItem = [...dropdownList.querySelectorAll('.p-dropdown-item')]
                    .find((item) => item.dataset.value === valToSet);
                if (initialItem) {
                    initialItem.classList.add('p-highlight');
                }
            }
        }
    };

    // 初始化渲染選項
    updateOptions(options, initialValue);

    // Assemble dropdown
    dropdownItemsWrapper.appendChild(dropdownList);
    dropdownPanel.appendChild(dropdownItemsWrapper);

    dropdownContainer.appendChild(hiddenContainer);
    dropdownContainer.appendChild(dropdownLabel);
    dropdownContainer.appendChild(dropdownTrigger);

    // 根據 showLabel 決定是否建立浮動標籤
    if (showLabel) {
        // 建立浮動標籤
        const floatLabel = document.createElement('label');
        floatLabel.textContent = tUI(label, label);

        // 組裝浮動標籤結構: dropdown 在前, label 在後
        floatContainer.appendChild(dropdownContainer);
        floatContainer.appendChild(floatLabel);
    } else {
        // 不顯示浮動標籤，直接新增下拉框
        floatContainer.appendChild(dropdownContainer);
    }

    group.appendChild(floatContainer);

    // --- Event Handling ---
    let isOpen = false;

    // 更新面板位置的函式
    const updatePanelPosition = () => {
        if (!isOpen) return;

        const rect = dropdownContainer.getBoundingClientRect();
        dropdownPanel.style.top = rect.bottom + 'px';
        dropdownPanel.style.left = rect.left + 'px';
        dropdownPanel.style.width = rect.width + 'px';
    };

    const closePanel = () => {
        if (!isOpen) return;
        isOpen = false;

        dropdownPanel.classList.add('p-hidden');
        dropdownPanel.classList.remove('p-enter-active');
        dropdownContainer.classList.remove('p-dropdown-open', 'p-focus');

        // 移除事件監聽器
        window.removeEventListener('resize', updatePanelPosition);
        window.removeEventListener('scroll', updatePanelPosition, true);

        // 等待動畫完成後再移除面板和事件監聽
        setTimeout(() => {
            if (dropdownPanel.parentNode === document.body) {
                document.body.removeChild(dropdownPanel);
            }
            document.removeEventListener('click', handleOutsideClick, true);
        }, 120); // 與CSS中的transition時間相匹配
    };

    const openPanel = () => {
        isOpen = true;

        // 將面板臨時附加到 body 上以避免裁切
        document.body.appendChild(dropdownPanel);

        // 計算下拉框相對於視口的位置
        const rect = dropdownContainer.getBoundingClientRect();

        // 設定面板樣式
        dropdownPanel.style.position = 'fixed';
        dropdownPanel.style.display = 'block';
        dropdownPanel.style.top = rect.bottom + 'px';
        dropdownPanel.style.left = rect.left + 'px';
        dropdownPanel.style.width = rect.width + 'px';
        // 動態計算 z-index，確保在 ComfyUI 彈窗之上
        dropdownPanel.style.zIndex = getComfyUIDialogZIndex() + 15;

        dropdownPanel.classList.remove('p-hidden');
        // 強制重排，確保動畫生效
        dropdownPanel.offsetHeight;
        dropdownPanel.classList.add('p-enter-active');
        dropdownContainer.classList.add('p-dropdown-open', 'p-focus');

        document.addEventListener('click', handleOutsideClick, true);

        // 新增視窗大小變化和滾動事件監聽器，以便重新定位面板
        window.addEventListener('resize', updatePanelPosition);
        window.addEventListener('scroll', updatePanelPosition, true);
    };

    const handleOutsideClick = (e) => {
        // 如果點選的是下拉框本身，切換狀態
        if (dropdownContainer.contains(e.target)) {
            e.stopPropagation();
            if (isOpen) {
                closePanel();
            } else {
                openPanel();
            }
            return;
        }
        // 如果點選的是其他區域，關閉面板
        closePanel();
    };

    // 初始化面板狀態
    dropdownPanel.classList.add('p-hidden');
    dropdownContainer.addEventListener('click', handleOutsideClick);

    select.addEventListener('change', () => {
        const selectedOption = options.find(o => o.value === select.value);
        if (selectedOption) {
            dropdownLabel.textContent = tUI(selectedOption.text, selectedOption.text);
            // Update highlight
            dropdownList.querySelectorAll('.p-dropdown-item').forEach(el => {
                if (el.dataset.value === select.value) {
                    el.classList.add('p-highlight');
                } else {
                    el.classList.remove('p-highlight');
                }
            });
        }
    });

    return { group, select, updateOptions };
}

/**
 * 建立可輸入下拉框組（Combo Box）
 * 支援從下拉選單選擇或自訂輸入
 * @param {string} label 標籤文字
 * @param {Array<{value: string, text: string}>} options 選項列表（動態傳入）
 * @param {string} [initialValue=''] 初始值
 * @param {Object} [config={}] 設定選項
 * @param {string} [config.placeholder=''] 輸入框佔位符
 * @param {string} [config.emptyText='暫無選項'] 無選項時的提示文字
 * @param {boolean} [config.showLabel=true] 是否顯示浮動標籤
 * @returns {Object} 包含 group, input, setValue, getValue, updateOptions 的物件
 */
export function createComboBoxGroup(label, options = [], initialValue = '', config = {}) {
    const {
        placeholder = '',
        emptyText = tUI('暫無選項'),
        showLabel = true
    } = config;

    const group = document.createElement('div');
    group.className = 'settings-form-group';

    // 建立浮動標籤容器
    const floatContainer = document.createElement('div');
    floatContainer.className = 'float-label-container';

    // ---主容器---
    const comboContainer = document.createElement('div');
    comboContainer.className = 'pa-combobox pa-dropdown p-dropdown p-component w-full';
    comboContainer.style.position = 'relative';

    // ---輸入框（可見且可編輯）---
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pa-combobox-input pa-dropdown-label p-dropdown-label p-inputtext';
    input.placeholder = placeholder || ' ';
    input.value = initialValue;

    // ---下拉觸發器（箭頭圖示）---
    const dropdownTrigger = document.createElement('div');
    dropdownTrigger.className = 'pa-dropdown-trigger p-dropdown-trigger';
    dropdownTrigger.innerHTML = '<span class="p-dropdown-trigger-icon pi pi-chevron-down"></span>';

    // ---下拉麵板---
    const dropdownPanel = document.createElement('div');
    dropdownPanel.className = 'pa-dropdown-panel pa-combobox-panel p-dropdown-panel p-component settings-modal-dropdown-panel';
    dropdownPanel.style.display = 'none';

    const dropdownItemsWrapper = document.createElement('div');
    dropdownItemsWrapper.className = 'p-dropdown-items-wrapper';

    const dropdownList = document.createElement('ul');
    dropdownList.className = 'p-dropdown-items';
    dropdownList.setAttribute('role', 'listbox');

    // ---狀態變數---
    let isOpen = false;
    let currentOptions = [...options];

    // ---渲染選項列表---
    const renderOptions = (optionsList) => {
        dropdownList.innerHTML = '';

        if (optionsList.length === 0) {
            // 顯示空狀態提示
            const emptyItem = document.createElement('li');
            emptyItem.className = 'p-dropdown-item pa-combobox-empty';
            emptyItem.textContent = tUI(emptyText, emptyText);
            emptyItem.style.color = 'var(--p-text-muted-color)';
            emptyItem.style.fontStyle = 'italic';
            emptyItem.style.pointerEvents = 'none';
            dropdownList.appendChild(emptyItem);
            return;
        }

        optionsList.forEach(opt => {
            const itemEl = document.createElement('li');
            itemEl.className = 'p-dropdown-item';
            itemEl.textContent = tUI(opt.text, opt.text);
            itemEl.dataset.value = opt.value;
            itemEl.setAttribute('role', 'option');

            // 高亮目前選取項
            if (input.value === opt.value) {
                itemEl.classList.add('p-highlight');
            }

            itemEl.addEventListener('click', (e) => {
                e.stopPropagation();
                // 更新輸入框值
                input.value = opt.value;
                // 更新高亮
                dropdownList.querySelectorAll('.p-dropdown-item').forEach(el => el.classList.remove('p-highlight'));
                itemEl.classList.add('p-highlight');
                // 關閉面板
                closePanel();
                // 觸發 change 事件
                input.dispatchEvent(new Event('change', { bubbles: true }));
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });

            dropdownList.appendChild(itemEl);
        });
    };

    // 初始渲染
    renderOptions(currentOptions);

    // ---組裝下拉麵板---
    dropdownItemsWrapper.appendChild(dropdownList);
    dropdownPanel.appendChild(dropdownItemsWrapper);

    // ---組裝主容器---
    comboContainer.appendChild(input);
    comboContainer.appendChild(dropdownTrigger);

    // ---根據 showLabel 決定是否建立浮動標籤---
    if (showLabel) {
        const floatLabel = document.createElement('label');
        floatLabel.textContent = tUI(label, label);
        floatContainer.appendChild(comboContainer);
        floatContainer.appendChild(floatLabel);
    } else {
        floatContainer.appendChild(comboContainer);
    }

    group.appendChild(floatContainer);

    // ---更新面板位置---
    const updatePanelPosition = () => {
        if (!isOpen) return;
        const rect = comboContainer.getBoundingClientRect();
        dropdownPanel.style.top = rect.bottom + 'px';
        dropdownPanel.style.left = rect.left + 'px';
        dropdownPanel.style.width = rect.width + 'px';
    };

    // ---關閉面板---
    const closePanel = () => {
        if (!isOpen) return;
        isOpen = false;

        dropdownPanel.classList.add('p-hidden');
        dropdownPanel.classList.remove('p-enter-active');
        comboContainer.classList.remove('p-dropdown-open', 'p-focus');

        window.removeEventListener('resize', updatePanelPosition);
        window.removeEventListener('scroll', updatePanelPosition, true);

        setTimeout(() => {
            if (dropdownPanel.parentNode === document.body) {
                document.body.removeChild(dropdownPanel);
            }
            document.removeEventListener('click', handleOutsideClick, true);
        }, 120);
    };

    // ---開啟面板---
    const openPanel = () => {
        if (isOpen) return;
        isOpen = true;

        document.body.appendChild(dropdownPanel);

        const rect = comboContainer.getBoundingClientRect();
        dropdownPanel.style.position = 'fixed';
        dropdownPanel.style.display = 'block';
        dropdownPanel.style.top = rect.bottom + 'px';
        dropdownPanel.style.left = rect.left + 'px';
        dropdownPanel.style.width = rect.width + 'px';
        // 動態計算 z-index，確保在 ComfyUI 彈窗之上
        dropdownPanel.style.zIndex = getComfyUIDialogZIndex() + 15;

        dropdownPanel.classList.remove('p-hidden');
        dropdownPanel.offsetHeight; // 強制重排
        dropdownPanel.classList.add('p-enter-active');
        comboContainer.classList.add('p-dropdown-open', 'p-focus');

        document.addEventListener('click', handleOutsideClick, true);
        window.addEventListener('resize', updatePanelPosition);
        window.addEventListener('scroll', updatePanelPosition, true);

        // 更新高亮狀態
        dropdownList.querySelectorAll('.p-dropdown-item').forEach(el => {
            if (el.dataset.value === input.value) {
                el.classList.add('p-highlight');
            } else {
                el.classList.remove('p-highlight');
            }
        });
    };

    // ---處理外部點選---
    const handleOutsideClick = (e) => {
        // 點選面板內部不關閉
        if (dropdownPanel.contains(e.target)) {
            return;
        }
        // 點選輸入框或觸發器時切換狀態
        if (comboContainer.contains(e.target)) {
            return; // 由輸入框或觸發器的事件處理
        }
        closePanel();
    };

    // ---輸入框事件---
    input.addEventListener('focus', () => {
        openPanel();
        comboContainer.classList.add('p-focus');
    });

    input.addEventListener('blur', () => {
        // 延遲關閉，允許點選選項
        setTimeout(() => {
            if (!dropdownPanel.contains(document.activeElement)) {
                comboContainer.classList.remove('p-focus');
            }
        }, 150);
    });

    // ---觸發器點選事件---
    dropdownTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isOpen) {
            closePanel();
        } else {
            openPanel();
            input.focus();
        }
    });

    // ---初始化面板狀態---
    dropdownPanel.classList.add('p-hidden');

    // ---公開方法---
    const setValue = (value) => {
        input.value = value;
        // 更新高亮
        dropdownList.querySelectorAll('.p-dropdown-item').forEach(el => {
            if (el.dataset.value === value) {
                el.classList.add('p-highlight');
            } else {
                el.classList.remove('p-highlight');
            }
        });
    };

    const getValue = () => {
        return input.value;
    };

    const updateOptions = (newOptions) => {
        currentOptions = [...newOptions];
        renderOptions(currentOptions);
    };

    return { group, input, setValue, getValue, updateOptions };
}

/**
 * 建立水平佈局的表單組
 * @param {Array<{label: string, element: HTMLElement}>} items 表單項陣列
 * @returns {HTMLElement} 水平佈局的表單組
 */
export function createHorizontalFormGroup(items) {
    const group = document.createElement('div');
    group.className = 'settings-form-group horizontal';

    items.forEach(item => {
        const container = document.createElement('div');

        const label = document.createElement('label');
        label.className = 'settings-form-label';
        label.textContent = tUI(item.label, item.label);

        container.appendChild(label);
        container.appendChild(item.element);

        group.appendChild(container);
    });

    return group;
}

/**
 * 建立多行文字輸入框組 (PrimeVue FloatLabel variant="on" 風格)
 * @param {string} label 標籤文字
 * @param {string} placeholder 佔位符文字（未使用，保留引數以相容舊程式碼）
 * @param {number} rows 預設行數
 * @returns {Object} 包含 group 和 textarea 的物件
 */
export function createTextareaGroup(label, placeholder, rows = 8) {
    const group = document.createElement('div');
    group.className = 'settings-form-group';

    // 建立浮動標籤容器
    const floatContainer = document.createElement('div');
    floatContainer.className = 'float-label-container';

    // 建立文字域
    const textarea = document.createElement('textarea');
    textarea.className = 'p-inputtext p-component settings-form-textarea';
    // 使用空格作為 placeholder 以觸發 :not(:placeholder-shown) 選擇器
    textarea.placeholder = ' ';
    textarea.rows = rows;
    textarea.style.resize = 'vertical';
    textarea.style.minHeight = '150px';

    // 建立浮動標籤
    const floatLabel = document.createElement('label');
    floatLabel.textContent = tUI(label, label);

    // 組裝結構: textarea 在前, label 在後 (使用 ~ 選擇器)
    floatContainer.appendChild(textarea);
    floatContainer.appendChild(floatLabel);

    group.appendChild(floatContainer);

    return { group, textarea };
}

/**
 * 建立開關控制元件
 * @param {string} label 標籤文字
 * @param {string} description 描述文字
 * @param {boolean} defaultChecked 預設選取狀態
 * @param {Function} onChange 變化回撥函式
 * @returns {HTMLElement} 開關容器元素
 */
export function createSwitchControl(label, description, defaultChecked, onChange) {
    const container = document.createElement('div');
    container.className = 'switch-control-container';

    const textContainer = document.createElement('div');
    textContainer.className = 'switch-control-text';

    const labelEl = document.createElement('div');
    labelEl.className = 'switch-control-label';
    labelEl.textContent = tUI(label, label);
    textContainer.appendChild(labelEl);

    if (description) {
        const descEl = document.createElement('div');
        descEl.className = 'switch-control-desc';
        descEl.textContent = tUI(description, description);
        textContainer.appendChild(descEl);
    }

    container.appendChild(textContainer);

    // 建立開關
    const switchWrapper = document.createElement('label');
    switchWrapper.className = 'switch-wrapper';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = defaultChecked;

    const slider = document.createElement('span');
    slider.className = `switch-slider${defaultChecked ? ' checked' : ''}`;

    const sliderButton = document.createElement('span');
    sliderButton.className = `switch-button${defaultChecked ? ' checked' : ''}`;
    slider.appendChild(sliderButton);

    input.addEventListener('change', async (e) => {
        const isChecked = e.target.checked;
        if (isChecked) {
            slider.classList.add('checked');
            sliderButton.classList.add('checked');
        } else {
            slider.classList.remove('checked');
            sliderButton.classList.remove('checked');
        }
        if (onChange) {
            await onChange(isChecked);
        }
    });

    switchWrapper.appendChild(input);
    switchWrapper.appendChild(slider);
    container.appendChild(switchWrapper);

    return container;
}

/**
 * 建立載入按鈕
 * @param {string} text 按鈕文字
 * @param {Function} onClick 點選回撥函式
 * @param {boolean} showSuccessToast 是否顯示成功提示
 * @returns {HTMLElement} 按鈕元素
 */
export function createLoadingButton(text, onClick, showSuccessToast = true) {
    const button = document.createElement('button');
    button.className = 'p-button p-component p-button-primary';
    button.style.width = '208px'; // 相當於w-52
    button.innerHTML = `<span class="p-button-label">${tUI(text, text)}</span>`;

    button.addEventListener('click', async () => {
        if (button.disabled) return;

        // 開始載入狀態
        button.disabled = true;
        button.classList.add('p-disabled');

        try {
            await onClick();

            // 只有在 showSuccessToast 為 true 時才顯示成功提示
            if (showSuccessToast) {
                app.extensionManager.toast.add({
                    severity: "success",
                    summary: tUI("清理已清理完成"),
                    life: 3000
                });
            }

        } catch (error) {
            // 顯示錯誤提示
            app.extensionManager.toast.add({
                severity: "error",
                summary: tUI("操作失敗"),
                detail: error.message || tUI("操作過程中發生錯誤"),
                life: 3000
            });
            logger.error(`按鈕操作失敗: ${error.message}`);
        } finally {
            // 恢復按鈕狀態
            button.disabled = false;
            button.classList.remove('p-disabled');
        }
    });

    return button;
}

/**
 * 建立確認氣泡框 (參考 PrimeVue ConfirmPopup)
 * @param {Object} options 設定選項
 * @param {HTMLElement} options.target 觸發元素，氣泡框的指標會指向它
 * @param {string} options.message 確認訊息文字
 * @param {string} [options.icon] 訊息圖示類名（可選，預設為 'pi-info-circle'）
 * @param {Function} options.renderFormContent 渲染表單內容的函式（可選）
 * @param {Function} options.onConfirm 確認回撥函式
 * @param {Function} [options.onCancel] 取消回撥函式（可選）
 * @param {string} [options.confirmLabel='確認'] 確認按鈕文字
 * @param {string} [options.cancelLabel='取消'] 取消按鈕文字
 * @param {string} [options.position='bottom'] 氣泡相對於觸發元素的位置 ('top', 'bottom', 'left', 'right')
 * @param {boolean} [options.autoPosition=true] 是否自動計算最佳彈出位置（基於元素在視窗中的位置）
 * @param {boolean} [options.singleButton=false] 是否只顯示單個確認按鈕（適用於資訊提示場景）
 * @returns {Object} 包含 popup 元素和 close 方法的物件
 */
export function createConfirmPopup(options) {
    const {
        target,
        message,
        icon = 'pi-info-circle',
        iconColor = null,
        renderFormContent = null,
        onConfirm,
        onCancel = null,
        confirmLabel = tUI('確認'),
        cancelLabel = tUI('取消'),
        position = 'bottom',
        autoPosition = true,
        singleButton = false,
        confirmDanger = false
    } = options;

    // 建立氣泡框容器
    const popup = document.createElement('div');
    popup.className = 'pa-confirm-popup';

    // 建立氣泡框內容
    const content = document.createElement('div');
    content.className = 'pa-confirm-popup-content';

    // 建立訊息區域
    const messageContainer = document.createElement('div');
    messageContainer.className = 'pa-confirm-popup-message';

    const iconElement = document.createElement('i');
    iconElement.className = `pi ${icon} pa-confirm-popup-icon`;
    if (iconColor) {
        iconElement.style.color = iconColor;
    }
    messageContainer.appendChild(iconElement);

    const messageText = document.createElement('span');
    messageText.textContent = tUI(message, message);
    messageContainer.appendChild(messageText);

    content.appendChild(messageContainer);

    // 如果提供了表單渲染函式，建立表單區域
    let formContainer = null;
    if (renderFormContent) {
        // 調整訊息區域的下邊距
        messageContainer.style.marginBottom = '12px';

        // 新增分割線
        const divider = document.createElement('div');
        divider.className = 'pa-confirm-popup-divider';
        content.appendChild(divider);

        formContainer = document.createElement('div');
        formContainer.className = 'pa-confirm-popup-form';
        renderFormContent(formContainer);
        content.appendChild(formContainer);
    }

    // 建立按鈕組
    const footer = document.createElement('div');
    footer.className = 'pa-confirm-popup-footer';

    // 單按鈕模式：只顯示確認按鈕
    if (singleButton) {
        const confirmButton = document.createElement('button');
        confirmButton.className = confirmDanger
            ? 'p-button p-component p-button-sm p-button-danger'
            : 'p-button p-component p-button-sm';
        confirmButton.innerHTML = `<span class="p-button-icon-left pi pi-check"></span><span class="p-button-label">${tUI(confirmLabel, confirmLabel)}</span>`;
        confirmButton.onclick = async () => {
            try {
                if (onConfirm) {
                    await onConfirm(formContainer);
                }
                closePopup();
            } catch (error) {
                logger.error('確認操作失敗', error);
                // 如果確認操作失敗，不關閉氣泡框
            }
        };
        footer.appendChild(confirmButton);
    } else {
        // 雙按鈕模式：顯示取消和確認按鈕
        const cancelButton = document.createElement('button');
        cancelButton.className = 'p-button p-component p-button-secondary p-button-sm';
        cancelButton.innerHTML = `<span class="p-button-icon-left pi pi-times"></span><span class="p-button-label">${tUI(cancelLabel, cancelLabel)}</span>`;
        cancelButton.onclick = () => {
            if (onCancel) {
                onCancel();
            }
            closePopup();
        };

        const confirmButton = document.createElement('button');
        confirmButton.className = confirmDanger
            ? 'p-button p-component p-button-sm p-button-danger'
            : 'p-button p-component p-button-sm';
        confirmButton.innerHTML = `<span class="p-button-icon-left pi pi-check"></span><span class="p-button-label">${tUI(confirmLabel, confirmLabel)}</span>`;
        confirmButton.onclick = async () => {
            try {
                // 將表單容器傳遞給 onConfirm 回撥
                await onConfirm(formContainer);
                closePopup();
            } catch (error) {
                logger.error('確認操作失敗', error);
                // 如果確認操作失敗，不關閉氣泡框
            }
        };

        footer.appendChild(cancelButton);
        footer.appendChild(confirmButton);
    }
    content.appendChild(footer);

    // 建立指標（箭頭）
    const arrow = document.createElement('div');
    arrow.className = 'pa-confirm-popup-arrow';

    popup.appendChild(arrow);
    popup.appendChild(content);

    const stopPopupLocalization = observeLocalizedMutations(popup);

    // 關閉氣泡框的函式
    const closePopup = () => {
        stopPopupLocalization();
        popup.classList.add('pa-confirm-popup-hide');
        setTimeout(() => {
            if (popup.parentNode) {
                popup.parentNode.removeChild(popup);
            }
            // 移除點選外部關閉的事件監聽
            document.removeEventListener('click', handleOutsideClick, true);
        }, 200);
    };

    // 點選外部關閉
    const handleOutsideClick = (e) => {
        if (!popup.contains(e.target) && !target.contains(e.target)) {
            if (onCancel) {
                onCancel();
            }
            closePopup();
        }
    };

    // ---定位氣泡框---
    const positionPopup = () => {
        const targetRect = target.getBoundingClientRect();
        const popupRect = popup.getBoundingClientRect();
        const margin = 10;
        const gap = 12; // 氣泡與目標之間的間隙
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;

        let top, left;
        let arrowPosition = '';
        let finalPosition = position;

        // 如果開啟自動定位，根據目標元素位置計算最佳方向
        if (autoPosition) {
            // 計算各方向可用空間
            const spaceTop = targetRect.top - margin;
            const spaceBottom = viewportHeight - targetRect.bottom - margin;
            const spaceLeft = targetRect.left - margin;
            const spaceRight = viewportWidth - targetRect.right - margin;

            // 判斷各方向是否能容納氣泡
            const canFitTop = spaceTop >= popupRect.height + gap;
            const canFitBottom = spaceBottom >= popupRect.height + gap;
            const canFitLeft = spaceLeft >= popupRect.width + gap;
            const canFitRight = spaceRight >= popupRect.width + gap;

            // 根據目標元素位置選擇最佳方向
            // 優先順序：使用者指定的方向 > 相反方向 > 垂直/水平替代方向
            const preferHorizontal = (position === 'left' || position === 'right');

            if (preferHorizontal) {
                // 使用者偏好水平方向
                if (position === 'left' && canFitLeft) {
                    finalPosition = 'left';
                } else if (position === 'right' && canFitRight) {
                    finalPosition = 'right';
                } else if (canFitRight) {
                    finalPosition = 'right';
                } else if (canFitLeft) {
                    finalPosition = 'left';
                } else if (canFitBottom) {
                    finalPosition = 'bottom';
                } else if (canFitTop) {
                    finalPosition = 'top';
                } else {
                    // 空間都不夠，選擇垂直空間最大的方向
                    finalPosition = spaceBottom >= spaceTop ? 'bottom' : 'top';
                }
            } else {
                // 使用者偏好垂直方向（預設）
                if (position === 'bottom' && canFitBottom) {
                    finalPosition = 'bottom';
                } else if (position === 'top' && canFitTop) {
                    finalPosition = 'top';
                } else if (canFitBottom) {
                    finalPosition = 'bottom';
                } else if (canFitTop) {
                    finalPosition = 'top';
                } else if (canFitRight) {
                    finalPosition = 'right';
                } else if (canFitLeft) {
                    finalPosition = 'left';
                } else {
                    // 空間都不夠，選擇垂直空間最大的方向
                    finalPosition = spaceBottom >= spaceTop ? 'bottom' : 'top';
                }
            }
        }

        // 根據最終方向計算位置
        switch (finalPosition) {
            case 'top':
                top = targetRect.top - popupRect.height - gap;
                left = targetRect.left + (targetRect.width / 2) - (popupRect.width / 2);
                arrowPosition = 'bottom';
                break;
            case 'left':
                top = targetRect.top + (targetRect.height / 2) - (popupRect.height / 2);
                left = targetRect.left - popupRect.width - gap;
                arrowPosition = 'right';
                break;
            case 'right':
                top = targetRect.top + (targetRect.height / 2) - (popupRect.height / 2);
                left = targetRect.right + gap;
                arrowPosition = 'left';
                break;
            case 'bottom':
            default:
                top = targetRect.bottom + gap;
                left = targetRect.left + (targetRect.width / 2) - (popupRect.width / 2);
                arrowPosition = 'top';
                break;
        }

        // 水平邊界檢查（確保氣泡不超出視口）
        if (left < margin) {
            left = margin;
        } else if (left + popupRect.width > viewportWidth - margin) {
            left = viewportWidth - popupRect.width - margin;
        }

        // 垂直邊界檢查
        if (top < margin) {
            top = margin;
        } else if (top + popupRect.height > viewportHeight - margin) {
            top = viewportHeight - popupRect.height - margin;
        }

        popup.style.top = `${top}px`;
        popup.style.left = `${left}px`;

        // 設定箭頭位置
        arrow.className = `pa-confirm-popup-arrow ${arrowPosition}`;

        // 計算箭頭的偏移，使其指向觸發元素的中心
        if (arrowPosition === 'top' || arrowPosition === 'bottom') {
            let arrowLeft = targetRect.left + (targetRect.width / 2) - left;
            // 確保箭頭不超出氣泡邊界
            arrowLeft = Math.max(16, Math.min(arrowLeft, popupRect.width - 16));
            arrow.style.left = `${arrowLeft}px`;
            arrow.style.top = '';
        } else if (arrowPosition === 'left' || arrowPosition === 'right') {
            let arrowTop = targetRect.top + (targetRect.height / 2) - top;
            // 確保箭頭不超出氣泡邊界
            arrowTop = Math.max(16, Math.min(arrowTop, popupRect.height - 16));
            arrow.style.top = `${arrowTop}px`;
            arrow.style.left = '';
        }
    };

    // 將氣泡框新增到 body
    document.body.appendChild(popup);
    localizeElement(popup);

    // 定位氣泡框
    requestAnimationFrame(() => {
        positionPopup();
        popup.classList.add('pa-confirm-popup-show');

        // 延遲新增外部點選監聽，防止立即觸發
        setTimeout(() => {
            document.addEventListener('click', handleOutsideClick, true);
        }, 100);
    });

    return {
        popup,
        close: closePopup
    };
}

/**
 * 建立右鍵選單元件 (參考 PrimeVue Menu)
 * @param {Object} options 設定選項
 * @param {HTMLElement} options.target 觸發元素，右鍵選單會在此元素上觸發
 * @param {Array<Object>} options.items 選單項列表
 * @param {string} options.items[].label 選單項文字
 * @param {string} [options.items[].icon] 選單項圖示類名（可選）
 * @param {Function} options.items[].onClick 選單項點選回撥
 * @param {boolean} [options.items[].separator] 是否為分隔符（可選）
 * @param {boolean} [options.items[].disabled] 是否停用（可選）
 * @returns {Object} 包含 destroy 方法的物件
 */
/**
 * 顯示右鍵選單 (動態顯示，不需要繫結特定元素)
 * @param {Object} options 設定選項
 * @param {number} options.x 顯示位置 X 座標
 * @param {number} options.y 顯示位置 Y 座標
 * @param {Array<Object>} options.items 選單項列表
 * @param {Function} [options.onClose] 選單關閉回撥
 */
export function showContextMenu(options) {
    const {
        x,
        y,
        items = [],
        onClose
    } = options;

    // 移除現有的右鍵選單（但不移除 Split Button 的選單和下拉選單）
    const existingMenu = document.querySelector('.pa-context-menu:not(.pa-split-button-menu):not(.pa-dropdown-menu)');
    if (existingMenu) {
        existingMenu.remove();
    }

    const menu = document.createElement('div');
    menu.className = 'pa-context-menu pa-context-menu-show'; // 直接顯示

    // 我們需要手動設定樣式以確保它立即可見但可以被定位
    menu.style.display = 'block';

    const menuList = document.createElement('ul');
    menuList.className = 'pa-context-menu-list';

    const closeMenu = () => {
        menu.classList.remove('pa-context-menu-show');
        menu.classList.add('pa-context-menu-hide');

        setTimeout(() => {
            if (menu && menu.parentNode) {
                menu.parentNode.removeChild(menu);
            }
        }, 150);

        document.removeEventListener('click', handleOutsideClick, true);
        document.removeEventListener('contextmenu', handleOutsideClick, true);

        if (onClose) {
            onClose();
        }
    };

    items.forEach(item => {
        if (item.separator) {
            const separator = document.createElement('li');
            separator.className = 'pa-context-menu-separator';
            menuList.appendChild(separator);
        } else {
            const menuItem = document.createElement('li');
            menuItem.className = 'pa-context-menu-item';

            if (item.disabled) {
                menuItem.classList.add('disabled');
            }

            if (item.danger) {
                menuItem.classList.add('danger');
            }

            const menuItemContent = document.createElement('div');
            menuItemContent.className = 'pa-context-menu-item-content';

            if (item.icon) {
                const icon = document.createElement('i');
                icon.className = `pi ${item.icon} pa-context-menu-item-icon`;
                menuItemContent.appendChild(icon);
            }

            const label = document.createElement('span');
            label.className = 'pa-context-menu-item-label';
            label.textContent = tUI(item.label, item.label);
            menuItemContent.appendChild(label);

            menuItem.appendChild(menuItemContent);

            if (!item.disabled && item.onClick) {
                menuItem.addEventListener('click', (e) => {
                    e.stopPropagation();
                    item.onClick(e);
                    closeMenu();
                });
            }

            menuList.appendChild(menuItem);
        }
    });

    menu.appendChild(menuList);
    document.body.appendChild(menu);

    // 定位選單
    const menuRect = menu.getBoundingClientRect();
    let left = x;
    let top = y;

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    if (left + menuRect.width > viewportWidth) {
        left = viewportWidth - menuRect.width - 10;
    }

    if (top + menuRect.height > viewportHeight) {
        top = viewportHeight - menuRect.height - 10;
    }

    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    // 點選外部關閉
    const handleOutsideClick = (e) => {
        if (menu && !menu.contains(e.target)) {
            closeMenu();
        }
    };

    // 延遲新增外部點選監聽
    setTimeout(() => {
        document.addEventListener('click', handleOutsideClick, true);
        document.addEventListener('contextmenu', handleOutsideClick, true);
    }, 100);

    return {
        close: closeMenu
    };
}

/**
 * 建立右鍵選單元件 (參考 PrimeVue Menu)
 * @param {Object} options 設定選項
 * @param {HTMLElement} options.target 觸發元素,右鍵選單會在此元素上觸發
 * @param {Array<Object>|Function} options.items 選單項列表或返回選單項列表的函式
 * @returns {Object} 包含 destroy 方法的物件
 */
export function createContextMenu(options) {
    const {
        target,
        items = []
    } = options;

    const handleContextMenu = (e) => {
        e.preventDefault();
        e.stopPropagation();

        // 如果 items 是函式,則呼叫它取得最新的選單項列表
        const menuItems = typeof items === 'function' ? items() : items;

        showContextMenu({
            x: e.clientX,
            y: e.clientY,
            items: menuItems
        });
    };

    target.addEventListener('contextmenu', handleContextMenu);

    const destroy = () => {
        target.removeEventListener('contextmenu', handleContextMenu);
    };

    return {
        destroy
    };
}

/**
 * 建立 Tooltip 提示框 (參考 PrimeVue Tooltip)
 * @param {Object} options 設定選項
 * @param {HTMLElement} options.target 觸發元素
 * @param {string} options.content 提示內容
 * @param {string} [options.position='top'] 提示框位置 ('top', 'bottom', 'left', 'right')
 * @returns {Object} 包含 destroy 方法的物件
 */
export function createTooltip(options) {
    const {
        target,
        content,
        position = 'top'
    } = options;

    let tooltip = null;
    let showTimeout = null;
    let hideTimeout = null;

    // 建立 tooltip 元素
    const createTooltipElement = () => {
        tooltip = document.createElement('div');
        tooltip.className = 'pa-tooltip';
        tooltip.textContent = tUI(content, content);

        // 建立箭頭
        const arrow = document.createElement('div');
        arrow.className = 'pa-tooltip-arrow';
        tooltip.appendChild(arrow);

        document.body.appendChild(tooltip);
    };

    // 定位 tooltip
    const positionTooltip = () => {
        if (!tooltip) return;

        const targetRect = target.getBoundingClientRect();
        const tooltipRect = tooltip.getBoundingClientRect();

        let top, left;
        let arrowClass = '';

        switch (position) {
            case 'top':
                top = targetRect.top - tooltipRect.height - 8;
                left = targetRect.left + (targetRect.width / 2) - (tooltipRect.width / 2);
                arrowClass = 'bottom';
                break;
            case 'bottom':
                top = targetRect.bottom + 8;
                left = targetRect.left + (targetRect.width / 2) - (tooltipRect.width / 2);
                arrowClass = 'top';
                break;
            case 'left':
                top = targetRect.top + (targetRect.height / 2) - (tooltipRect.height / 2);
                left = targetRect.left - tooltipRect.width - 8;
                arrowClass = 'right';
                break;
            case 'right':
                top = targetRect.top + (targetRect.height / 2) - (tooltipRect.height / 2);
                left = targetRect.right + 8;
                arrowClass = 'left';
                break;
        }

        // 邊界檢查
        const margin = 10;
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;

        if (left < margin) {
            left = margin;
        } else if (left + tooltipRect.width > viewportWidth - margin) {
            left = viewportWidth - tooltipRect.width - margin;
        }

        if (top < margin) {
            top = margin;
        } else if (top + tooltipRect.height > viewportHeight - margin) {
            top = viewportHeight - tooltipRect.height - margin;
        }

        tooltip.style.top = `${top}px`;
        tooltip.style.left = `${left}px`;

        const arrow = tooltip.querySelector('.pa-tooltip-arrow');
        if (arrow) {
            arrow.className = `pa-tooltip-arrow ${arrowClass}`;
        }
    };

    // 顯示 tooltip
    const showTooltip = () => {
        clearTimeout(hideTimeout);
        showTimeout = setTimeout(() => {
            if (!tooltip) {
                createTooltipElement();
            }
            positionTooltip();
            requestAnimationFrame(() => {
                tooltip.classList.add('pa-tooltip-show');
            });
        }, 200); // 延遲 200ms 顯示
    };

    // 隱藏 tooltip
    const hideTooltip = () => {
        clearTimeout(showTimeout);
        if (tooltip) {
            tooltip.classList.remove('pa-tooltip-show');
            hideTimeout = setTimeout(() => {
                if (tooltip && tooltip.parentNode) {
                    tooltip.parentNode.removeChild(tooltip);
                    tooltip = null;
                }
            }, 150);
        }
    };

    // 繫結事件
    target.addEventListener('mouseenter', showTooltip);
    target.addEventListener('mouseleave', hideTooltip);

    // 銷燬方法
    const destroy = () => {
        clearTimeout(showTimeout);
        clearTimeout(hideTimeout);
        target.removeEventListener('mouseenter', showTooltip);
        target.removeEventListener('mouseleave', hideTooltip);
        if (tooltip && tooltip.parentNode) {
            tooltip.parentNode.removeChild(tooltip);
        }
        tooltip = null;
    };

    return {
        destroy
    };
}

/**
 * 建立多選 Listbox 元件
 * @param {Object} options 設定選項
 * @param {HTMLElement} options.triggerElement 觸發元素（按鈕），用於定位
 * @param {string} options.placeholder 搜尋框佔位符
 * @param {Function} options.fetchItems 非同步取得資料的函式，返回 Promise<Array>
 * @param {Function} options.onConfirm 確認選擇回撥，引數為選取項陣列
 * @param {Function} options.onCancel 取消回撥（可選）
 * @returns {void}
 */
export function createMultiSelectListbox(options) {
    const {
        triggerElement,
        placeholder = tUI('搜尋...'),
        fetchItems,
        onConfirm,
        onCancel = null
    } = options;

    // 取得觸發按鈕的位置
    const btnRect = triggerElement.getBoundingClientRect();

    // 建立listbox容器
    const listbox = document.createElement('div');
    listbox.className = 'pa-multi-listbox';

    // 建立搜尋框容器
    const searchContainer = document.createElement('div');
    searchContainer.className = 'pa-multi-listbox-search';

    const searchWrapper = document.createElement('div');
    searchWrapper.className = 'pa-multi-listbox-search-wrapper';

    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = tUI(placeholder, placeholder);
    searchInput.className = 'pa-multi-listbox-search-input';

    const searchIcon = document.createElement('i');
    searchIcon.className = 'pi pi-search pa-multi-listbox-search-icon';

    searchWrapper.appendChild(searchInput);
    searchWrapper.appendChild(searchIcon);
    searchContainer.appendChild(searchWrapper);
    listbox.appendChild(searchContainer);

    // 建立列表容器
    const listContainer = document.createElement('div');
    listContainer.className = 'pa-multi-listbox-content';
    listbox.appendChild(listContainer);

    // 建立底部操作欄
    const footer = document.createElement('div');
    footer.className = 'pa-multi-listbox-footer';

    const countLabel = document.createElement('span');
    countLabel.className = 'pa-multi-listbox-count';
    countLabel.textContent = tUI('已選 0 項');

    const actions = document.createElement('div');
    actions.className = 'pa-multi-listbox-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'p-button p-component p-button-secondary p-button-sm';
    cancelBtn.innerHTML = `<span class="p-button-icon-left pi pi-times"></span><span class="p-button-label">${tUI('取消')}</span>`;

    const confirmBtn = document.createElement('button');
    confirmBtn.className = 'p-button p-component p-button-sm';
    confirmBtn.innerHTML = `<span class="p-button-icon-left pi pi-check"></span><span class="p-button-label">${tUI('確定')}</span>`;
    confirmBtn.disabled = true;

    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);

    footer.appendChild(countLabel);
    footer.appendChild(actions);
    listbox.appendChild(footer);

    // 資料儲存
    let allItems = [];
    let selectedItems = new Set();

    // 顯示loading狀態
    const showLoading = () => {
        listContainer.innerHTML = `
            <div class="loading-container">
                <div class="loading-spinner"></div>
                <div class="loading-text">${tUI('載入中...')}</div>
            </div>
        `;
    };

    // 顯示錯誤資訊
    const showError = (message) => {
        listContainer.innerHTML = `
            <div style="text-align: center; padding: 40px 20px;">
                <div style="font-size: 48px; margin-bottom: 16px;">⚠️</div>
                <div style="font-size: 14px; color: var(--p-text-color); margin-bottom: 8px;">${tUI('載入失敗')}</div>
                <div style="font-size: 13px; color: var(--p-red-500);">${message}</div>
                <div style="font-size: 12px; color: var(--p-text-muted-color); margin-top: 12px;">${tUI('你仍然可以在搜尋框中手動輸入模型名稱')}</div>
            </div>
        `;
        // 不停用搜尋框,允許使用者手動輸入模型名稱
    };

    // 更新選取計數
    const updateCount = () => {
        countLabel.textContent = `${tUI('已選')} ${selectedItems.size} ${tUI('項')}`;
        // 如果有選取項或搜尋框有內容,則啟用確認按鈕
        const hasInput = searchInput.value.trim().length > 0;
        confirmBtn.disabled = selectedItems.size === 0 && !hasInput;
    };

    // 渲染列表
    const renderList = (searchTerm = '') => {
        listContainer.innerHTML = '';

        const filteredItems = searchTerm
            ? allItems.filter(item => item.toLowerCase().includes(searchTerm.toLowerCase()))
            : allItems;

        if (filteredItems.length === 0) {
            const emptyHint = document.createElement('div');
            emptyHint.className = 'pa-multi-listbox-empty';
            emptyHint.textContent = searchTerm ? tUI('未找到匹配項') : tUI('暫無可用項');
            listContainer.appendChild(emptyHint);
            return;
        }

        filteredItems.forEach(itemName => {
            const item = document.createElement('div');
            item.className = 'pa-multi-listbox-item';
            if (selectedItems.has(itemName)) {
                item.classList.add('selected');
            }

            const checkbox = document.createElement('div');
            checkbox.className = 'pa-multi-listbox-checkbox';

            const label = document.createElement('span');
            label.textContent = itemName;

            item.appendChild(checkbox);
            item.appendChild(label);

            // 點選切換選取狀態
            item.addEventListener('click', () => {
                if (selectedItems.has(itemName)) {
                    selectedItems.delete(itemName);
                    item.classList.remove('selected');
                } else {
                    selectedItems.add(itemName);
                    item.classList.add('selected');
                }
                updateCount();
            });

            listContainer.appendChild(item);
        });
    };

    // 初始化資料
    const initialize = async () => {
        showLoading();
        try {
            const items = await fetchItems();
            if (!items || !Array.isArray(items)) {
                throw new Error(tUI('資料格式錯誤'));
            }
            allItems = items;
            renderList();
        } catch (error) {
            showError(error.message || tUI('未知錯誤'));
        }
    };

    // 搜尋框事件
    searchInput.addEventListener('input', (e) => {
        renderList(e.target.value);
        updateCount(); // 輸入時更新按鈕狀態
    });

    // 取消按鈕
    cancelBtn.addEventListener('click', () => {
        if (onCancel) {
            onCancel();
        }
        close();
    });

    // 確定按鈕
    confirmBtn.addEventListener('click', () => {
        const selected = Array.from(selectedItems);
        const searchValue = searchInput.value; // 取得搜尋框的值
        onConfirm(selected, searchValue); // 將搜尋框的值作為第二個引數傳遞
        close();
    });

    // 建立透明背景層
    const overlay = document.createElement('div');
    overlay.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        z-index: var(--settings-multi-listbox-z-index);
    `;

    overlay.appendChild(listbox);
    document.body.appendChild(overlay);
    localizeElement(listbox);
    const stopListboxLocalization = observeLocalizedMutations(listbox);

    // 計算並設定位置（右對齊按鈕，自適應上下）
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const listboxHeight = 400; // max-height
    const spaceBelow = viewportHeight - btnRect.bottom;
    const spaceAbove = btnRect.top;

    if (spaceBelow >= listboxHeight || spaceBelow > spaceAbove) {
        // 顯示在按鈕下方
        listbox.style.top = `${btnRect.bottom + 4}px`;
    } else {
        // 顯示在按鈕上方
        listbox.style.bottom = `${viewportHeight - btnRect.top + 4}px`;
    }

    // 右對齊按鈕
    listbox.style.right = `${viewportWidth - btnRect.right}px`;

    // 關閉函式
    const close = () => {
        stopListboxLocalization();
        if (overlay.parentNode) {
            document.body.removeChild(overlay);
        }
    };

    // 點選背景關閉
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            if (onCancel) {
                onCancel();
            }
            close();
        }
    });

    // 初始化資料
    initialize();

    // 聚焦搜尋框
    setTimeout(() => searchInput.focus(), 100);
}

/**
 * 建立 SplitButton 元件 (參考 PrimeVue SplitButton)
 * @param {Object} options 設定選項
 * @param {string} options.label 按鈕文字
 * @param {string} options.icon 按鈕圖示
 * @param {string} options.className 自訂類名
 * @param {Function} options.onClick 主按鈕點選回撥
 * @param {Array} options.items 下拉選單項 [{label, icon, command, separator, checked, disabled}]
 * @returns {Object} { container, updateLabel, updateIcon, updateMenu, setMainButtonDisabled, setMenuButtonDisabled }
 */
export function createSplitButton(options) {
    const { label = '', icon = '', className = '', onClick = () => { }, items = [], align = 'left' } = options;

    const container = document.createElement('div');
    container.className = `p-splitbutton p-component${className ? ' ' + className : ''}`;
    container.style.display = 'inline-flex';
    container.style.position = 'relative';

    // 1. 主按鈕
    const mainKey = document.createElement('button');
    mainKey.className = 'p-button p-component p-button-text p-button-sm';
    mainKey.type = 'button';
    mainKey.style.borderTopRightRadius = '0';
    mainKey.style.borderBottomRightRadius = '0';
    mainKey.style.borderRight = '0 none';

    // 內容容器
    const mainContent = document.createElement('span');
    mainContent.className = 'p-button-label p-c';
    mainContent.style.display = 'flex';
    mainContent.style.alignItems = 'center';
    mainContent.style.gap = '0.5rem';

    const renderMainButton = (text, iconClass, spinning = false) => {
        mainContent.innerHTML = '';
        if (iconClass) {
            const i = document.createElement('span');
            i.className = `p-button-icon p-button-icon-left ${iconClass} ${spinning ? 'spinning' : ''}`;
            mainContent.appendChild(i);
        }
        const span = document.createElement('span');
        span.className = 'p-button-label';
        span.textContent = tUI(text, text);
        mainContent.appendChild(span);

        // 更新 stored data for subsequent updates via updateIcon
        mainKey.dataset.label = text;
        mainKey.dataset.icon = iconClass || '';
    };

    renderMainButton(label, icon);
    mainKey.appendChild(mainContent);
    mainKey.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick(e);
    });

    // 2. 下拉觸發按鈕
    const menuBtn = document.createElement('button');
    menuBtn.className = 'p-button p-component p-button-icon-only p-button-text p-button-sm p-splitbutton-menubutton';
    menuBtn.type = 'button';
    menuBtn.style.borderTopLeftRadius = '0';
    menuBtn.style.borderBottomLeftRadius = '0';
    menuBtn.innerHTML = '<span class="p-button-icon pi pi-chevron-down"></span>';

    container.appendChild(mainKey);
    container.appendChild(menuBtn);

    // 3. 下拉選單
    const menuPanel = document.createElement('div');
    menuPanel.className = 'pa-context-menu pa-split-button-menu';
    menuPanel.style.display = 'none';
    menuPanel.style.position = 'fixed';
    menuPanel.style.minWidth = '12rem';
    // z-index 由 CSS 的 --settings-context-menu-z-index 變數管理

    const menuList = document.createElement('ul');
    menuList.className = 'pa-context-menu-list';
    menuList.setAttribute('role', 'menu');
    menuPanel.appendChild(menuList);
    document.body.appendChild(menuPanel);

    let currentItems = items;
    let isOpen = false;
    let submenuPanels = []; // 儲存所有子選單面板，用於關閉時清理

    // 建立單個選單項（支援二級子選單）
    const createMenuItem = (item, parentPanel) => {
        if (item.separator) {
            const sep = document.createElement('li');
            sep.className = 'pa-context-menu-separator';
            sep.setAttribute('role', 'separator');
            return sep;
        }

        const li = document.createElement('li');
        li.className = 'pa-context-menu-item';
        li.setAttribute('role', 'menuitem');
        if (item.disabled) li.classList.add('disabled');

        const itemContent = document.createElement('div');
        itemContent.className = 'pa-context-menu-item-content';

        // Icon logic
        let iconHtml = '';
        if (typeof item.checked === 'boolean') {
            const checkIcon = item.checked ? 'pi pi-check' : '';
            iconHtml = `<span class="pa-context-menu-item-icon ${checkIcon}"></span>`;
        } else if (item.icon) {
            iconHtml = `<span class="pa-context-menu-item-icon ${item.icon}"></span>`;
        } else {
            iconHtml = '<span class="pa-context-menu-item-icon"></span>';
        }

        // 檢查是否有子選單
        const hasSubmenu = item.items && item.items.length > 0;

        itemContent.innerHTML = `
            ${iconHtml}
            <span class="pa-context-menu-item-label">${tUI(item.label, item.label)}</span>
            ${hasSubmenu ? '<span class="pa-context-menu-submenu-icon pi pi-chevron-right"></span>' : ''}
        `;

        li.appendChild(itemContent);

        // 如果有子選單
        if (hasSubmenu) {
            li.classList.add('pa-context-menu-item-has-submenu');

            // 建立子選單面板
            const submenuPanel = document.createElement('div');
            submenuPanel.className = 'pa-context-menu pa-context-submenu';
            submenuPanel.style.display = 'none';
            submenuPanel.style.position = 'fixed';

            const submenuList = document.createElement('ul');
            submenuList.className = 'pa-context-menu-list';
            submenuList.setAttribute('role', 'menu');

            item.items.forEach(subItem => {
                const subLi = createMenuItem(subItem, submenuPanel);
                submenuList.appendChild(subLi);
            });

            submenuPanel.appendChild(submenuList);
            document.body.appendChild(submenuPanel);

            // 將子選單面板新增到列表中，用於關閉時清理
            submenuPanels.push(submenuPanel);

            let submenuTimeout = null;

            // 顯示子選單
            const showSubmenu = () => {
                clearTimeout(submenuTimeout);
                submenuPanel.style.display = 'block';
                submenuPanel.style.zIndex = parseInt(menuPanel.style.zIndex || getComfyUIDialogZIndex()) + 5;
                submenuPanel.classList.add('pa-context-menu-show');

                // 定位子選單
                const liRect = li.getBoundingClientRect();
                const submenuRect = submenuPanel.getBoundingClientRect();
                const viewportWidth = window.innerWidth;
                const viewportHeight = window.innerHeight;

                let left = liRect.right + 2;
                let top = liRect.top;

                // 如果右邊空間不夠，顯示在左邊
                if (left + submenuRect.width > viewportWidth - 10) {
                    left = liRect.left - submenuRect.width - 2;
                }

                // 垂直邊界檢查
                if (top + submenuRect.height > viewportHeight - 10) {
                    top = viewportHeight - submenuRect.height - 10;
                }
                if (top < 10) top = 10;

                submenuPanel.style.left = `${left}px`;
                submenuPanel.style.top = `${top}px`;
            };

            // 隱藏子選單
            const hideSubmenu = () => {
                submenuTimeout = setTimeout(() => {
                    submenuPanel.classList.remove('pa-context-menu-show');
                    submenuPanel.classList.add('pa-context-menu-hide');
                    setTimeout(() => {
                        submenuPanel.style.display = 'none';
                        submenuPanel.classList.remove('pa-context-menu-hide');
                    }, 150);
                }, 100);
            };

            // 滑鼠進入父項顯示子選單
            li.addEventListener('mouseenter', showSubmenu);
            li.addEventListener('mouseleave', hideSubmenu);

            // 保持子選單開啟（當滑鼠在子選單上時）
            submenuPanel.addEventListener('mouseenter', () => {
                clearTimeout(submenuTimeout);
            });
            submenuPanel.addEventListener('mouseleave', hideSubmenu);

        } else if (!item.disabled) {
            // 無子選單且未停用，繫結點選事件
            li.addEventListener('click', (e) => {
                e.stopPropagation();
                if (item.command) {
                    item.command({ originalEvent: e, item });
                }
                closeMenu();
            });
        }

        return li;
    };

    const renderMenu = () => {
        // 先清理之前的子選單面板
        submenuPanels.forEach(panel => {
            if (panel.parentNode) {
                panel.parentNode.removeChild(panel);
            }
        });
        submenuPanels = [];

        menuList.innerHTML = '';
        currentItems.forEach(item => {
            const li = createMenuItem(item, menuPanel);
            menuList.appendChild(li);
        });
    };

    const updatePosition = () => {
        if (!isOpen) return;
        const containerRect = container.getBoundingClientRect();

        // 先確保面板是顯示的以便取得寬度
        menuPanel.style.display = 'block';
        const panelRect = menuPanel.getBoundingClientRect();

        let left = containerRect.left;
        let top = containerRect.bottom + 2;

        if (align === 'right') {
            left = containerRect.right - panelRect.width;
        }

        // 邊界檢查：防止溢位螢幕右側
        if (left + panelRect.width > window.innerWidth) {
            left = window.innerWidth - panelRect.width - 5;
        }
        // 邊界檢查：防止溢位螢幕左側
        if (left < 0) left = 5;

        menuPanel.style.top = `${top}px`;
        menuPanel.style.left = `${left}px`;
    };

    const closeMenu = () => {
        if (!isOpen) return;
        isOpen = false;

        // 清理所有子選單面板
        submenuPanels.forEach(panel => {
            if (panel.parentNode) {
                panel.parentNode.removeChild(panel);
            }
        });
        submenuPanels = [];

        menuPanel.classList.remove('pa-context-menu-show');
        menuPanel.classList.add('pa-context-menu-hide');

        setTimeout(() => {
            menuPanel.style.display = 'none';
            menuPanel.classList.remove('pa-context-menu-hide');
        }, 150);

        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', updatePosition, true);
        document.removeEventListener('click', outsideClickListener);
    };

    const openMenu = () => {
        if (isOpen) {
            closeMenu();
            return;
        }
        isOpen = true;

        // 支援動態取得選單項 (如果 items 是函式)
        if (typeof options.items === 'function') {
            currentItems = options.items();
        }

        renderMenu(); // Render fresh on open to catch state changes
        menuPanel.style.display = 'block';
        // 動態計算 z-index，確保在 ComfyUI 彈窗之上
        menuPanel.style.zIndex = getComfyUIDialogZIndex() + 20;
        menuPanel.classList.add('pa-context-menu-show');
        updatePosition();

        window.addEventListener('resize', updatePosition);
        window.addEventListener('scroll', updatePosition, true);
        setTimeout(() => document.addEventListener('click', outsideClickListener), 0);
    };

    const outsideClickListener = (e) => {
        if (!menuPanel.contains(e.target) && !menuBtn.contains(e.target) && !container.contains(e.target)) {
            closeMenu();
        }
    };

    menuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openMenu();
    });

    return {
        container,
        updateLabel: (text) => renderMainButton(text, mainKey.dataset.icon),
        updateIcon: (newIcon, spinning) => renderMainButton(mainKey.dataset.label, newIcon, spinning),
        updateMainButton: (text, newIcon, spinning) => renderMainButton(text, newIcon, spinning),
        updateMenu: (newItems) => {
            currentItems = newItems;
            if (isOpen) renderMenu();
        },
        setMainButtonDisabled: (disabled) => { mainKey.disabled = disabled; },
        setMenuButtonDisabled: (disabled) => { menuBtn.disabled = disabled; },
        destroy: () => {
            // Cleanup if needed
            if (menuPanel && menuPanel.parentNode) menuPanel.parentNode.removeChild(menuPanel);
            // Remove listeners... (handled by closure mostly, but good practice if needed)
        }
    };
}

/**
 * 建立 SelectButton 元件 (參考 PrimeVue SelectButton)
 * 支援單選、多選、切換三種模式
 * @param {string} label 標籤文字
 * @param {Array<Object>} options 選項陣列，每個選項包含 { value: string, label: string, icon?: string, disabled?: boolean }
 * @param {string|Array<string>} initialValue 初始值，單選為字串，多選為陣列
 * @param {Object} config 設定選項
 * @param {string} config.mode 模式：'single'(單選), 'multiple'(多選), 'toggle'(切換，相當於開關)
 * @param {string} config.size 尺寸：'small', 'normal', 'large'
 * @param {boolean} config.allowEmpty 是否允許全部不選（僅多選模式有效）
 * @param {Function} config.onChange 值變化回撥函式
 * @returns {Object} { group: HTMLElement, getValue: Function, setValue: Function }
 */
export function createSelectButtonGroup(label, options, initialValue, config = {}) {
    const {
        mode = 'multiple',
        size = 'normal',
        allowEmpty = true,
        onChange = null
    } = config;

    // ---建立容器---
    const group = document.createElement('div');
    group.className = 'pa-form-group pa-select-button-group';

    // 標籤
    if (label) {
        const labelEl = document.createElement('label');
        labelEl.className = 'pa-form-label';
        labelEl.textContent = tUI(label, label);
        group.appendChild(labelEl);
    }

    // 按鈕容器
    const buttonContainer = document.createElement('div');
    buttonContainer.className = `pa-select-button pa-select-button-${size}`;

    // 目前選取值
    let currentValue = mode === 'multiple'
        ? (Array.isArray(initialValue) ? [...initialValue] : [])
        : initialValue;

    // 渲染選項按鈕
    const renderButtons = () => {
        buttonContainer.innerHTML = '';

        options.forEach((option, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'pa-select-button-item';

            // 判斷是否選取
            const isSelected = mode === 'multiple'
                ? currentValue.includes(option.value)
                : currentValue === option.value;

            if (isSelected) {
                button.classList.add('pa-select-button-item-selected');
            }

            if (option.disabled) {
                button.classList.add('pa-select-button-item-disabled');
                button.disabled = true;
            }

            // 圖示
            if (option.icon) {
                const icon = document.createElement('span');
                icon.className = `pa-select-button-icon pi ${option.icon}`;
                button.appendChild(icon);
            }

            // 標籤
            if (option.label) {
                const labelSpan = document.createElement('span');
                labelSpan.className = 'pa-select-button-label';
                labelSpan.textContent = tUI(option.label, option.label);
                button.appendChild(labelSpan);
            }

            // 點選事件
            if (!option.disabled) {
                button.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleClick(option.value);
                });
            }

            buttonContainer.appendChild(button);
        });
    };

    // 處理點選事件
    const handleClick = (value) => {
        const prevValue = mode === 'multiple' ? [...currentValue] : currentValue;

        if (mode === 'multiple') {
            // 多選模式：切換選取狀態
            const index = currentValue.indexOf(value);
            if (index === -1) {
                currentValue.push(value);
            } else {
                // 檢查是否允許取消選擇
                if (allowEmpty || currentValue.length > 1) {
                    currentValue.splice(index, 1);
                }
            }
        } else if (mode === 'toggle') {
            // 切換模式：點選切換開關狀態
            currentValue = currentValue === value ? null : value;
        } else {
            // 單選模式：直接選取
            currentValue = value;
        }

        // 重新渲染按鈕
        renderButtons();

        // 觸發回撥
        if (onChange) {
            onChange(currentValue, prevValue);
        }
    };

    // 初始渲染
    renderButtons();
    group.appendChild(buttonContainer);

    // ---返回元件API---
    return {
        group,
        getValue: () => mode === 'multiple' ? [...currentValue] : currentValue,
        setValue: (newValue) => {
            currentValue = mode === 'multiple'
                ? (Array.isArray(newValue) ? [...newValue] : [])
                : newValue;
            renderButtons();
        },
        setOptions: (newOptions) => {
            options = newOptions;
            renderButtons();
        }
    };
}
