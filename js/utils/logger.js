/**
 * 日誌管理模組
 * 提供統一的日誌記錄和管理功能
 */

// ====================== 日誌等級常量 ======================

/**
 * 日誌等級常量
 * 用於控制日誌輸出的詳細程度
 */
export const LOG_LEVELS = {
    ERROR: 0,   // 僅錯誤(生產環境)
    BASIC: 1,   // 基礎日誌(監控環境)
    DEBUG: 2    // 詳細日誌(開發環境)
};

// ====================== 日誌管理器 ======================

/**
 * 統一日誌管理器
 * 集中管理不同等級的日誌記錄
 */
class Logger {
    constructor() {
        this.level = LOG_LEVELS.DEBUG; // 預設使用詳細日誌等級
    }

    log(message) {
        if (this.level >= LOG_LEVELS.BASIC) {
            const msg = typeof message === 'function' ? message() : message;
            console.log(`[PromptAssistant-系統] ${msg}`);
        }
    }

    debug(message) {
        if (this.level >= LOG_LEVELS.DEBUG) {
            // 支援傳入函式以實現惰性求值，避免在非除錯模式下的效能開銷
            const msg = typeof message === 'function' ? message() : message;
            console.debug(`[PromptAssistant-除錯] ${msg}`);
        }
    }

    /**
     * 輕量除錯（取樣）
     * 僅當隨機命中機率時才輸出，用於高頻路徑
     * @param {string|Function} message
     * @param {number} rate 0~1，預設0.1表示10%取樣
     */
    debugSample(message, rate = 0.1) {
        if (this.level >= LOG_LEVELS.DEBUG && Math.random() < rate) {
            const msg = typeof message === 'function' ? message() : message;
            console.debug(`[PromptAssistant-除錯] ${msg}`);
        }
    }

    error(message) {
        const msg = typeof message === 'function' ? message() : message;
        console.error(`[PromptAssistant-錯誤] ${msg}`);
    }

    warn(message) {
        const msg = typeof message === 'function' ? message() : message;
        console.warn(`[PromptAssistant-警告] ${msg}`);
    }

    /**
     * 設定日誌等級
     * @param {number} level - 日誌等級 (0: ERROR, 1: BASIC, 2: DEBUG)
     */
    setLevel(level) {
        if (typeof level !== 'number' || level < 0 || level > 2) {
            console.error("[PromptAssistant-錯誤] 無效的日誌等級:", level);
            return;
        }
        this.level = level;
    }
}

// 建立單例例項
const logger = new Logger();

// 匯出日誌管理器例項和日誌等級常量
export { logger }; 