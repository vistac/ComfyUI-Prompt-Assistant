/**
 * 資源管理器
 * 統一管理所有資源的載入、快取和訪問
 */

import { logger } from './logger.js';
import { APIService } from '../services/api.js';

class ResourceManager {
    // 資源快取
    static #iconCache = new Map();
    static #styleCache = new Map();
    static #scriptCache = new Map();
    static #tagCache = null;  // 修改為單一變數儲存
    static #userTagCache = null;  // 使用者自訂標籤快取

    // 初始化狀態
    static #initialized = false;
    static #initializing = false;

    /**
     * 初始化資源管理器
     */
    static init() {
        // 已經初始化過，直接返回
        if (this.#initialized) {
            return true;
        }

        // 正在初始化中，避免重複
        if (this.#initializing) {
            return false;
        }

        this.#initializing = true;

        try {
            // 載入所有資源
            this.#loadIcons();
            this.#loadStyles();
            this.#loadTagData();
            this.#loadUserTagData();

            this.#initialized = true;
            this.#initializing = false;

            logger.log("資源管理器 | 初始化完成");
            return true;
        } catch (error) {
            logger.error(`資源管理器 | 初始化失敗 | ${error.message}`);
            this.#initializing = false;
            return false;
        }
    }

    /**
     * 取得資源的絕對URL
     */
    static getResourceUrl(relativePath) {
        return new URL(relativePath, import.meta.url).href;
    }

    /**
     * 取得CSS檔案的URL
     */
    static getCssUrl(cssFileName) {
        return this.getResourceUrl(`../css/${cssFileName}`);
    }

    /**
     * 取得資源目錄中的資源URL
     */
    static getAssetUrl(assetFileName) {
        return this.getResourceUrl(`../assets/${assetFileName}`);
    }

    /**
     * 取得庫檔案的URL
     */
    static getLibUrl(libFileName) {
        return this.getResourceUrl(`../lib/${libFileName}`);
    }

    // ====================== 圖示管理 ======================

    /**
     * 載入所有圖示
     * @private
     */
    static #loadIcons() {
        // 所有需要載入的圖示列表
        const iconsToLoad = [
            'icon-main.svg',
            'icon-history.svg',
            'icon-undo.svg',
            'icon-redo.svg',
            'icon-tag.svg',
            'icon-library.svg',
            'icon-expand.svg',
            'icon-translate.svg',
            'icon-caption-zh.svg',
            'icon-caption-en.svg',
            'icon-box-a.svg',
            'icon-box-m.svg',
            'icon-remove.svg',
            'icon-resize-handle.svg',
        ];

        let loaded = 0;
        let failed = 0;

        // 逐個載入圖示
        iconsToLoad.forEach(iconName => {
            const iconUrl = this.getAssetUrl(iconName);

            // 使用fetch載入SVG內容
            fetch(iconUrl)
                .then(response => {
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    return response.text();
                })
                .then(svgContent => {
                    // 快取SVG內容
                    this.#iconCache.set(iconName, svgContent);
                    loaded++;

                    // 所有圖示載入完成後輸出日誌
                    if (loaded + failed === iconsToLoad.length) {
                        logger.debug(`圖示載入完成 | 成功:${loaded}個 | 失敗:${failed}個`);
                    }
                })
                .catch(error => {
                    failed++;
                    logger.warn(`圖示載入失敗 | ${iconName} | ${error.message}`);

                    // 所有圖示載入完成後輸出日誌
                    if (loaded + failed === iconsToLoad.length) {
                        logger.debug(`圖示載入完成 | 成功:${loaded}個 | 失敗:${failed}個`);
                    }
                });
        });
    }

    /**
     * 取得快取的圖示
     */
    static getIcon(iconName) {
        const svgContent = this.#iconCache.get(iconName);
        if (!svgContent) {
            return null;
        }

        // 建立一個包含SVG的span元素
        const iconContainer = document.createElement('span');
        iconContainer.className = 'svg-icon';
        iconContainer.innerHTML = svgContent;

        // 取得SVG元素並新增樣式
        const svgElement = iconContainer.querySelector('svg');
        if (svgElement) {
            // 新增樣式以確保SVG可以透過color屬性控制顏色
            svgElement.style.width = '100%';
            svgElement.style.height = '100%';
            svgElement.style.fill = 'currentColor';

            // 移除可能存在的固定顏色屬性
            svgElement.querySelectorAll('*').forEach(el => {
                if (el.hasAttribute('fill') && el.getAttribute('fill') !== 'none') {
                    el.setAttribute('fill', 'currentColor');
                }
                if (el.hasAttribute('stroke') && el.getAttribute('stroke') !== 'none') {
                    el.setAttribute('stroke', 'currentColor');
                }
            });
        }

        return iconContainer;
    }

    // ====================== 樣式管理 ======================

    /**
     * 載入所有樣式表
     * @private
     */
    static #loadStyles() {
        const stylesToLoad = [
            { id: 'prompt-assistant-common-styles', file: 'common.css' },
            { id: 'prompt-assistant-styles', file: 'assistant.css' },
            { id: 'prompt-assistant-popup-styles', file: 'popup.css' },
            { id: 'prompt-assistant-ui-components-styles', file: 'uiComponents.css' }
        ];

        stylesToLoad.forEach(style => {
            this.#loadStyle(style.id, style.file);
        });
    }

    /**
     * 載入單個樣式表
     */
    static #loadStyle(id, file) {
        // 檢查是否已存在
        if (document.getElementById(id)) {
            return;
        }

        const link = document.createElement("link");
        link.id = id;
        link.rel = "stylesheet";
        link.type = "text/css";
        link.href = this.getCssUrl(file);

        link.onload = () => {
            this.#styleCache.set(id, link);
        };

        link.onerror = () => {
            logger.error(`樣式表載入失敗 | ${id}`);
        };

        document.head.appendChild(link);
    }

    // ====================== 標籤資料管理 ======================

    /**
     * 取得標籤資料檔案的URL
     */
    static getTagUrl() {
        // 使用API路由取得標籤資料
        return APIService.getApiUrl('/config/tags');
    }

    /**
     * 取得使用者自訂標籤資料檔案的URL
     */
    static getUserTagUrl() {
        // 使用API路由取得使用者自訂標籤資料
        return APIService.getApiUrl('/config/tags_user');
    }

    /**
     * 統計標籤資料
     */
    static #getTagStats(data) {
        const stats = {
            categories: 0,  // 所有分類數量（包括所有層級）
            tags: 0        // 葉子節點數量（實際標籤數）
        };

        /**
         * 遞迴統計標籤資料
         */
        const countRecursively = (obj) => {
            // 遍歷目前層級的所有鍵
            for (const key in obj) {
                const value = obj[key];

                // 如果值是字串，說明這是一個標籤（葉子節點）
                if (typeof value === 'string') {
                    stats.tags++;
                }
                // 如果值是物件，說明這是一個分類，需要繼續遞迴
                else if (typeof value === 'object' && value !== null) {
                    stats.categories++;
                    countRecursively(value);
                }
            }
        };

        // 開始遞迴統計
        countRecursively(data);

        return stats;
    }

    /**
     * 重新整理標籤資料
     */
    static refreshTagData() {
        return new Promise((resolve, reject) => {
            const tagUrl = this.getTagUrl();
            logger.debug("開始重新載入標籤資料...");

            fetch(tagUrl + '?t=' + new Date().getTime())  // 新增時間戳防止快取
                .then(response => {
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    return response.json();
                })
                .then(data => {
                    // 檢查是否有錯誤資訊
                    if (data.error) {
                        throw new Error(`API返回錯誤: ${data.error}`);
                    }

                    this.#tagCache = data;
                    const stats = this.#getTagStats(data);
                    logger.log(`標籤資料重新整理完成 | 分類數量: ${stats.categories} | 標籤數量: ${stats.tags}`);
                    resolve(data);
                })
                .catch(error => {
                    logger.error(`標籤資料重新整理失敗 | ${error.message}`);
                    reject(error);
                });
        });
    }

    /**
     * 重新整理使用者自訂標籤資料
     */
    static refreshUserTagData() {
        return new Promise((resolve, reject) => {
            const userTagUrl = this.getUserTagUrl();
            logger.debug("開始重新載入使用者自訂標籤資料...");

            fetch(userTagUrl + '?t=' + new Date().getTime())  // 新增時間戳防止快取
                .then(response => {
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    return response.json();
                })
                .then(data => {
                    // 檢查是否有錯誤資訊
                    if (data.error) {
                        throw new Error(`API返回錯誤: ${data.error}`);
                    }

                    this.#userTagCache = data;
                    const stats = this.#getTagStats(data);
                    logger.log(`使用者標籤資料重新整理完成 | 分類數量: ${stats.categories} | 標籤數量: ${stats.tags}`);
                    resolve(data);
                })
                .catch(error => {
                    logger.error(`使用者標籤資料重新整理失敗 | ${error.message}`);
                    reject(error);
                });
        });
    }

    /**
     * 載入標籤資料
     */
    static #loadTagData() {
        return this.refreshTagData();
    }

    /**
     * 載入使用者自訂標籤資料
     */
    static #loadUserTagData() {
        return this.refreshUserTagData();
    }

    /**
     * 取得標籤資料
     */
    static async getTagData(refresh = false) {
        if (refresh || !this.#tagCache) {
            try {
                await this.refreshTagData();
            } catch (error) {
                logger.error(`取得標籤資料失敗 | ${error.message}`);
                return {};
            }
        }
        return this.#tagCache || {};
    }

    /**
     * 取得使用者自訂標籤資料
     */
    static async getUserTagData(refresh = false) {
        if (refresh || !this.#userTagCache) {
            try {
                await this.refreshUserTagData();
            } catch (error) {
                logger.error(`取得使用者標籤資料失敗 | ${error.message}`);
                return {};
            }
        }
        return this.#userTagCache || {};
    }

    /**
     * 取得標籤統計資料
     */
    static async getTagStats() {
        const tagData = await this.getTagData();
        const stats = this.#getTagStats(tagData);
        return stats.tags;
    }

    // ---CSV標籤系統---

    /**
     * 取得CSV檔案列表
     */
    static async getTagFileList() {
        try {
            const response = await fetch(APIService.getApiUrl('/config/tags_files'));
            const result = await response.json();
            if (result.success) {
                return result.files || [];
            }
            logger.error(`取得標籤檔案列表失敗 | ${result.error}`);
            return [];
        } catch (error) {
            logger.error(`取得標籤檔案列表失敗 | ${error.message}`);
            return [];
        }
    }

    /**
     * 取得使用者選擇的標籤檔案
     */
    static async getSelectedTagFile() {
        try {
            const response = await fetch(APIService.getApiUrl('/config/tags_selection'));
            const result = await response.json();
            if (result.success) {
                return result.selection?.selected_file || '用户标签.csv';
            }
            return '用户标签.csv';
        } catch (error) {
            logger.error(`取得標籤選擇失敗 | ${error.message}`);
            return '用户标签.csv';
        }
    }

    /**
     * 儲存使用者選擇的標籤檔案
     */
    static async setSelectedTagFile(filename) {
        try {
            const response = await fetch(APIService.getApiUrl('/config/tags_selection'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ selected_file: filename })
            });
            const result = await response.json();
            return result.success;
        } catch (error) {
            logger.error(`儲存標籤選擇失敗 | ${error.message}`);
            return false;
        }
    }

    /**
     * 載入CSV標籤資料
     * @param {string} filename - CSV檔名
     * @param {boolean} forceReload - 是否強制重新載入(目前總是重新載入)
     */
    static async loadTagsCsv(filename, forceReload = false) {
        try {
            const response = await fetch(APIService.getApiUrl(`/config/tags_csv/${filename}`));
            const result = await response.json();
            if (result.success) {
                this.#tagCache = result.data;
                const stats = this.#getTagStats(result.data);
                logger.log(`CSV標籤載入完成 | 檔案:${filename} | 分類:${stats.categories} | 標籤:${stats.tags}`);
                return result.data;
            }
            logger.error(`載入CSV標籤失敗 | ${result.error}`);
            return {};
        } catch (error) {
            logger.error(`載入CSV標籤失敗 | ${error.message}`);
            return {};
        }
    }

    /**
     * 儲存CSV標籤資料
     */
    static async saveTagsCsv(filename, data) {
        try {
            const response = await fetch(APIService.getApiUrl(`/config/tags_csv/${filename}`), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ data })
            });
            const result = await response.json();
            if (result.success) {
                logger.log(`CSV標籤儲存成功 | 檔案:${filename}`);
                return true;
            }
            logger.error(`儲存CSV標籤失敗 | ${result.error}`);
            return false;
        } catch (error) {
            logger.error(`儲存CSV標籤失敗 | ${error.message}`);
            return false;
        }
    }

    /**
     * 取得收藏列表
     */
    static async getFavorites() {
        try {
            const response = await fetch(APIService.getApiUrl('/config/favorites'));
            const result = await response.json();
            if (result.success) {
                return result.favorites || [];
            }
            return [];
        } catch (error) {
            logger.error(`取得收藏列表失敗 | ${error.message}`);
            return [];
        }
    }

    /**
     * 新增收藏
     */
    static async addFavorite(tagValue, tagName = null, category = null) {
        try {
            const body = { tag_value: tagValue };
            if (tagName) {
                body.tag_name = tagName;
            }
            if (category) {
                body.category = category;
            }
            const response = await fetch(APIService.getApiUrl('/config/favorites/add'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const result = await response.json();
            return result.success;
        } catch (error) {
            logger.error(`新增收藏失敗 | ${error.message}`);
            return false;
        }
    }

    /**
     * 移除收藏
     */
    static async removeFavorite(tagValue, category = null) {
        try {
            const body = { tag_value: tagValue };
            if (category) {
                body.category = category;
            }
            const response = await fetch(APIService.getApiUrl('/config/favorites/remove'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const result = await response.json();
            return result.success;
        } catch (error) {
            logger.error(`移除收藏失敗 | ${error.message}`);
            return false;
        }
    }

    /**
     * 檢查是否已初始化
     */
    static isInitialized() {
        return this.#initialized;
    }


    // ====================== 資源清理 ======================

    /**
     * 清理所有資源
     */
    static async cleanup() {
        // 清理圖示快取
        this.#iconCache.clear();

        // 移除樣式表
        this.#styleCache.forEach((style) => {
            if (style && style.parentNode) {
                style.parentNode.removeChild(style);
            }
        });
        this.#styleCache.clear();

        // 清理指令碼快取
        this.#scriptCache.clear();

        // 清理標籤資料
        this.#tagCache = null;
        this.#userTagCache = null;

        // 重置狀態
        this.#initialized = false;
        this.#initializing = false;

        // 重新初始化資源
        await this.init();

        logger.log("資源管理器 | 資源已清理並重新初始化");
    }

    /**
     * 儲存使用者自訂標籤資料
     */
    static async saveUserTags(data) {
        try {
            const response = await fetch(APIService.getApiUrl('/config/tags_user'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });
            const result = await response.json();
            if (result.success) {
                logger.log("使用者標籤資料儲存成功");
                this.#userTagCache = data; // 更新快取
                return true;
            }
            logger.error(`儲存使用者標籤資料失敗 | ${result.error}`);
            return false;
        } catch (error) {
            logger.error(`儲存使用者標籤資料失敗 | ${error.message}`);
            return false;
        }
    }

    /**
     * 載入外部指令碼
     */
    static async loadScript(url) {
        try {
            if (this.#scriptCache.has(url)) {
                return this.#scriptCache.get(url);
            }

            const promise = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = url;
                script.async = true;
                script.onload = () => resolve();
                script.onerror = () => reject(new Error(`Failed to load script: ${url}`));
                document.head.appendChild(script);
            });

            this.#scriptCache.set(url, promise);
            await promise;
            logger.debug(`指令碼載入成功 | URL:${url}`);
            return promise;
        } catch (error) {
            logger.error(`指令碼載入失敗 | URL:${url} | 錯誤:${error.message}`);
            throw error;
        }
    }

    /**
     * 取得 SortableJS 例項
     */
    static async getSortable() {
        try {
            if (window.Sortable) {
                return window.Sortable;
            }

            const sortableUrl = this.getLibUrl('Sortable.min.js');
            await this.loadScript(sortableUrl);

            if (!window.Sortable) {
                throw new Error('Sortable.js 載入後，window.Sortable 未定義');
            }

            logger.debug('Sortable.js 載入成功');
            return window.Sortable;
        } catch (error) {
            logger.error(`Sortable.js 取得失敗 | 錯誤:${error.message}`);
            throw error;
        }
    }

    /**
     * 取得系統提示詞設定檔的URL
     */
    static getSystemPromptsUrl() {
        return this.getResourceUrl('../config/system_prompts.json');
    }

    /**
     * 載入系統提示詞設定
     */
    static async loadSystemPrompts(forceRefresh = true) {
        try {
            const url = this.getSystemPromptsUrl();
            // 新增時間戳或隨機引數以防止快取
            const finalUrl = forceRefresh ? `${url}?t=${Date.now()}` : url;

            logger.debug(`載入系統提示詞設定 | URL: ${finalUrl}`);

            const response = await fetch(finalUrl);
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const data = await response.json();
            logger.debug(`系統提示詞設定載入成功`);

            // 驗證資料結構
            if (!data.vision_prompts) {
                logger.warn(`系統提示詞設定中缺少vision_prompts欄位`);
            } else {
                logger.debug(`視覺提示詞設定: ${Object.keys(data.vision_prompts).join(', ')}`);
            }

            return data;
        } catch (error) {
            logger.error(`系統提示詞設定載入失敗 | ${error.message}`);
            return null;
        }
    }
}

export { ResourceManager };