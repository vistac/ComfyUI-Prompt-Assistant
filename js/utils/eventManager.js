/**
 * 事件管理器
 * 統一管理所有與事件相關的操作，包括DOM事件、滑鼠事件等
 */

import { logger } from './logger.js';

class EventManager {
    // 事件儲存 - 使用Map巢狀Map來儲存事件和監聽器
    static listeners = new Map();

    // 全域性滑鼠位置
    static mousePosition = { x: 0, y: 0 };

    // 初始化狀態標記
    static initialized = false;
    static _mouseHandler = null;

    /**
     * 初始化事件管理器
     */
    static init() {
        // 嚴格檢查避免重複初始化
        if (this.initialized) {
            return true;
        }

        try {
            // 設定全域性滑鼠跟蹤
            this.setupGlobalMouseTracking();

            this.initialized = true;
            logger.log("事件管理器 | 初始化完成");
            return true;
        } catch (error) {
            logger.error(`事件管理器 | 初始化失敗 | ${error.message}`);
            return false;
        }
    }

    /**
     * 設定全域性滑鼠位置跟蹤
     */
    static setupGlobalMouseTracking() {
        // 移除可能存在的舊監聽器
        if (this._mouseHandler) {
            document.removeEventListener('mousemove', this._mouseHandler);
        }

        // 建立新的滑鼠處理函式
        this._mouseHandler = (e) => {
            // 更新滑鼠位置
            this.mousePosition.x = e.clientX;
            this.mousePosition.y = e.clientY;

            // 觸發自訂事件
            this.emit('global_mouse_move', e);
        };

        // 新增滑鼠監聽
        document.addEventListener('mousemove', this._mouseHandler);
    }

    /**
     * 取得目前滑鼠位置
     */
    static getMousePosition() {
        return { ...this.mousePosition };
    }

    /**
     * 判斷滑鼠是否在元素上方
     */
    static isMouseOverElement(element) {
        if (!element) return false;

        try {
            const rect = element.getBoundingClientRect();
            return (
                this.mousePosition.x >= rect.left &&
                this.mousePosition.x <= rect.right &&
                this.mousePosition.y >= rect.top &&
                this.mousePosition.y <= rect.bottom
            );
        } catch {
            return false;
        }
    }

    /**
     * 新增事件監聽器
     */
    static on(eventKey, id, callback) {
        // 引數驗證
        if (!eventKey || !id || typeof callback !== 'function') {
            logger.error(`事件註冊失敗 | 無效引數 | 事件: ${eventKey}`);
            return false;
        }

        // 取得或建立事件監聽器集合
        if (!this.listeners.has(eventKey)) {
            this.listeners.set(eventKey, new Map());
        }

        const listeners = this.listeners.get(eventKey);

        // 檢查是否已存在相同ID的監聽器
        if (listeners.has(id)) {
            return true; // 已存在，靜默返回
        }

        // 新增新的監聽器
        listeners.set(id, callback);
        return true;
    }

    /**
     * 移除事件監聽器
     */
    static off(eventKey, id) {
        // 引數驗證
        if (!eventKey || !id) return false;

        // 檢查事件和監聽器是否存在
        if (!this.listeners.has(eventKey)) return false;

        const listeners = this.listeners.get(eventKey);
        const removed = listeners.delete(id);

        // 如果該事件沒有監聽器了，則刪除整個事件
        if (listeners.size === 0) {
            this.listeners.delete(eventKey);
        }

        return removed;
    }

    /**
     * 觸發事件
     */
    static emit(eventKey, ...args) {
        if (!eventKey) return false;

        // 檢查事件是否有監聽器
        if (!this.listeners.has(eventKey)) return false;

        const listeners = this.listeners.get(eventKey);
        if (listeners.size === 0) return false;

        // 執行所有監聽器
        for (const [id, callback] of listeners.entries()) {
            try {
                callback(...args);
            } catch (error) {
                logger.error(`事件處理錯誤 | 事件: ${eventKey}, ID: ${id} | 錯誤: ${error.message}`);
            }
        }

        return true;
    }

    /**
     * 新增DOM事件監聽器
     * 簡化的輔助方法，返回用於移除監聽器的函式
     */
    static addDOMListener(element, event, handler, options = false) {
        if (!element || !event || typeof handler !== 'function') {
            return () => { };
        }

        element.addEventListener(event, handler, options);

        return () => {
            element.removeEventListener(event, handler, options);
        };
    }

    /**
     * 建立防抖函式
     * 限制函式呼叫頻率
     */
    static debounce(func, wait = 100) {
        let timeout;
        return function (...args) {
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(this, args), wait);
        };
    }

    /**
     * 註冊元素的懸停事件（簡化版本）
     */
    static registerHoverEvents(element, id, onEnter, onLeave) {
        if (!element) return () => { };

        const enterHandler = () => onEnter && onEnter();
        const leaveHandler = () => onLeave && onLeave();

        element.addEventListener('mouseenter', enterHandler);
        element.addEventListener('mouseleave', leaveHandler);

        return () => {
            element.removeEventListener('mouseenter', enterHandler);
            element.removeEventListener('mouseleave', leaveHandler);
        };
    }

    /**
     * 清理事件管理器
     */
    static cleanup(keepGlobalEvents = true) {
        if (keepGlobalEvents) {
            // 保留全域性事件，清理其他事件
            const globalEvents = ['global_mouse_move'];

            for (const [eventKey, listeners] of this.listeners.entries()) {
                if (!globalEvents.includes(eventKey)) {
                    this.listeners.delete(eventKey);
                }
            }
        } else {
            // 清理所有事件和監聽器
            this.listeners.clear();

            // 移除全域性滑鼠監聽
            if (this._mouseHandler) {
                document.removeEventListener('mousemove', this._mouseHandler);
                this._mouseHandler = null;
            }

            // 重置狀態
            this.initialized = false;
        }
    }
}

export { EventManager };