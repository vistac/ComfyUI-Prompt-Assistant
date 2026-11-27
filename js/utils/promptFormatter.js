/**
 * 提示詞格式化工具
 * 提供提示詞相關的格式化方法
 */

import { logger } from './logger.js';

class PromptFormatter {
    // 定義特殊分隔符
    static SEPARATORS = {
        START: '【T:', // 標籤開始標記
        END: ':T】',   // 標籤結束標記
        NEWLINE: '\n'  // 換行符用於分隔多個標籤
    };

    // 定義標點符號對映表
    static PUNCTUATION_MAP = {
        // 基礎標點
        '，': ',',
        '。': '.',
        '、': ',',
        '；': ';',
        '：': ':',
        '？': '?',
        '！': '!',

        // 引號
        '\u201C': '"', // 中文左雙引號
        '\u201D': '"', // 中文右雙引號
        '\u2018': "'", // 中文左單引號
        '\u2019': "'", // 中文右單引號

        // 括號
        '（': '(',
        '）': ')',
        '【': '[',
        '】': ']',
        '「': '{',
        '」': '}',
        '『': '{',
        '』': '}',
        '〔': '[',
        '〕': ']',
        '［': '[',
        '］': ']',
        '｛': '{',
        '｝': '}',
        '《': '<',
        '》': '>',
        '〈': '<',
        '〉': '>',

        // 其他符號
        '～': '~',
        '｜': '|',
        '·': '.',
        '…': '...',
        '━': '-',
        '—': '-',
        '──': '--',
        '－': '-',
        '＿': '_',
        '＋': '+',
        '×': '*',
        '÷': '/',
        '＝': '=',
        '＠': '@',
        '＃': '#',
        '＄': '$',
        '％': '%',
        '＾': '^',
        '＆': '&',
        '＊': '*',
    };

    // 定義需要檢測的標點符號集合
    static PUNCTUATION_SET = new Set([',', '.', '，', '。']);

    /**
     * 在文字中查詢最近的標點符號
     */
    static findNearestPunctuation(text, searchForward = true) {
        if (!text) return false;

        // 移除開頭和結尾的空格
        const cleanText = searchForward ? text.trimStart() : text.trimEnd();
        if (!cleanText) return false;

        // 搜尋第一個非空格字元
        const char = searchForward ? cleanText[0] : cleanText[cleanText.length - 1];
        return this.PUNCTUATION_SET.has(char);
    }

    /**
     * 格式化標籤，生成四種格式
     */
    static formatTag(tagValue) {
        try {
            // 生成四種格式
            const format1 = ` ${tagValue}`;           // 空格+標籤
            const format2 = ` ${tagValue},`;          // 空格+標籤+逗號
            const format3 = `, ${tagValue}`;          // 逗號+空格+標籤
            const format4 = `, ${tagValue},`;         // 逗號+空格+標籤+逗號

            logger.debug(`標籤格式化 | 結果:成功 | 原始值:${tagValue} | 格式1:"${format1}" | 格式2:"${format2}" | 格式3:"${format3}" | 格式4:"${format4}"`);

            return {
                format1,
                format2,
                format3,
                format4,
                insertedFormat: null // 實際插入的格式，初始為null
            };
        } catch (error) {
            logger.error(`標籤格式化 | 結果:異常 | 錯誤:${error.message}`);
            return {
                format1: ` ${tagValue}`,
                format2: ` ${tagValue},`,
                format3: `, ${tagValue}`,
                format4: `, ${tagValue},`,
                insertedFormat: null
            };
        }
    }

    /**
     * 確定應該使用哪種格式
     */
    static determineFormatType(beforeText, afterText) {
        try {
            // 判斷是否為空輸入框
            if (!beforeText && !afterText) {
                // logger.debug('格式判斷 | 結果:空輸入框 | 使用格式:2');
                return 2; // 空輸入框使用格式2（空格+標籤+逗號）
            }

            // 檢查前方文字是否只包含空格
            const hasTextBefore = beforeText.trim().length > 0;

            // 跨空格查詢前後的標點符號
            const hasCommaBefore = this.findNearestPunctuation(beforeText, false);
            const hasCommaAfter = this.findNearestPunctuation(afterText, true);

            // 如果前方沒有實際文字（只有空格），使用格式2
            if (!hasTextBefore) {
                // logger.debug('格式判斷 | 結果:前方無文字 | 使用格式:2');
                return 2; // 使用格式2（空格+標籤+逗號）
            }

            // 根據前後標點符號情況決定使用哪種格式
            let formatType;
            if (hasCommaBefore && hasCommaAfter) {
                formatType = 1; // 前後都有標點，使用格式1（空格+標籤）
            } else if (hasCommaBefore && !hasCommaAfter) {
                formatType = 2; // 前有標點後無標點，使用格式2（空格+標籤+逗號）
            } else if (!hasCommaBefore && hasCommaAfter) {
                formatType = 3; // 前無標點後有標點，使用格式3（逗號+空格+標籤）
            } else {
                formatType = 4; // 前後都無標點，使用格式4（逗號+空格+標籤+逗號）
            }

            // logger.debug(`格式判斷 | 前標點:${hasCommaBefore} | 後標點:${hasCommaAfter} | 前方文字:${hasTextBefore} | 使用格式:${formatType}`);
            return formatType;

        } catch (error) {
            logger.error(`格式判斷 | 結果:異常 | 錯誤:${error.message}`);
            return 2; // 發生錯誤時預設使用格式2
        }
    }

    /**
     * 格式化提示詞用於API呼叫
     */
    static formatPromptForAPI(prompt) {
        // 暫時直接返回原始文字，不做格式化處理
        return {
            formattedText: prompt,
            extractedParts: [],
            originalText: prompt
        };
    }

    /**
     * 取得用於API呼叫的純文字
     */
    static getAPIText(formatInfo) {
        // 直接返回原始文字
        return formatInfo?.formattedText || '';
    }

    /**
     * 將API返回的結果恢復為原始格式
     */
    static restorePromptFormat(apiResult, formatInfo) {
        // 直接返回API結果
        return apiResult;
    }

    /**
     * 格式化翻譯後的文字
     * 根據使用者設定的格式化選項進行處理
     * 注意：此方法負責處理所有翻譯結果的格式（LLM 翻譯），
     * 後端不再進行任何格式預處理或後處理。
     */
    static formatTranslatedText(text) {
        try {
            if (!text) return '';

            // 記錄原始文字用於日誌
            const originalText = text;

            // 取得格式化選項（從全域性 FEATURES 物件）
            const options = {
                punctuation: window.FEATURES?.translateFormatPunctuation ?? true,
                space: window.FEATURES?.translateFormatSpace ?? true,
                dots: window.FEATURES?.translateFormatDots ?? false,
                newline: window.FEATURES?.translateFormatNewline ?? false
            };

            let formattedText = text;

            // 根據是否保留換行符選擇不同的處理方式
            if (options.newline) {
                // 保留換行符：按行處理
                const lines = text.split('\n');
                const formattedLines = lines.map(line => {
                    return this._formatLine(line, options);
                });
                formattedText = formattedLines.join('\n');
            } else {
                // 不保留換行符：整體處理（換行符會被空格替換邏輯處理）
                formattedText = this._formatLine(text, options);
            }

            // 記錄日誌
            if (originalText !== formattedText) {
                const enabledOptions = [];
                if (options.punctuation) enabledOptions.push('標點轉換');
                if (options.space) enabledOptions.push('空格處理');
                if (options.dots) enabledOptions.push('點號處理');
                if (options.newline) enabledOptions.push('保留換行');

                const logFormatted = formattedText.length > 100 ?
                    formattedText.substring(0, 100) + '...' : formattedText;
                logger.debug(`文字格式化 | 選項:[${enabledOptions.join(', ')}] | 結果:"${logFormatted}"`);
            }

            return formattedText;

        } catch (error) {
            logger.error(`文字格式化 | 結果:異常 | 錯誤:${error.message}`);
            return text; // 發生錯誤時返回原始文字
        }
    }

    /**
     * 格式化單行文字
     * 根據選項執行對應的格式化操作
     */
    static _formatLine(line, options) {
        let formattedLine = line;

        // 1. 標點符號轉換
        if (options.punctuation) {
            for (const [cnPunct, enPunct] of Object.entries(this.PUNCTUATION_MAP)) {
                formattedLine = formattedLine.split(cnPunct).join(enPunct);
            }
        }

        // 2. 處理連續點號
        if (options.dots) {
            formattedLine = formattedLine.replace(/\.{3,}/g, '...');
        }

        // 3. 處理多餘空格
        if (options.space) {
            formattedLine = formattedLine
                .replace(/\s+/g, ' ')           // 多個空格轉換為單個空格
                .replace(/\s*,\s*/g, ', ')      // 統一逗號後的空格
                .trim();                        // 去除首尾空格
        }

        return formattedLine;
    }

    /**
     * 判斷文字的語言型別
     */
    static detectLanguage(text) {
        try {
            if (!text) {
                return {
                    from: 'en',
                    to: 'zh'
                };
            }

            // 檢查是否包含中文字元
            const hasChineseChars = /[\u4e00-\u9fff]/.test(text);
            // 檢查是否包含英文字元
            const hasEnglishChars = /[a-zA-Z]/.test(text);

            let from, to, type;

            if (hasChineseChars && !hasEnglishChars) {
                // 純中文
                from = 'zh';
                to = 'en';
                type = '純中文';
            } else if (!hasChineseChars && hasEnglishChars) {
                // 純英文
                from = 'en';
                to = 'zh';
                type = '純英文';
            } else {
                // 混合語言：按中文漢字數量 vs 英文單詞數量比較以決定方向
                const cnChars = text.match(/[\u4e00-\u9fff]/g) || [];
                const enWords = text.match(/[A-Za-z]+(?:['’\-][A-Za-z]+)*/g) || [];
                const cnUnits = cnChars.length;
                const enUnits = enWords.length;

                // 取得混合語言翻譯規則
                const rule = window.FEATURES?.mixedLangTranslateRule || 'auto_minor';

                switch (rule) {
                    case 'to_zh':
                        // 固定翻譯成中文
                        from = 'en';
                        to = 'zh';
                        type = '混合語言→中文';
                        break;
                    case 'to_en':
                        // 固定翻譯成英文
                        from = 'zh';
                        to = 'en';
                        type = '混合語言→英文';
                        break;
                    case 'auto_major':
                        // 翻譯大比例語言
                        if (cnUnits > enUnits) {
                            from = 'zh';
                            to = 'en';
                            type = '混合語言-翻譯中文';
                        } else if (enUnits > cnUnits) {
                            from = 'en';
                            to = 'zh';
                            type = '混合語言-翻譯英文';
                        } else {
                            from = 'zh';
                            to = 'en';
                            type = '混合語言';
                        }
                        break;
                    case 'auto_minor':
                    default:
                        // 翻譯小比例語言（原邏輯）
                        if (cnUnits > enUnits) {
                            from = 'en';
                            to = 'zh';
                            type = '混合語言-翻譯英文';
                        } else if (enUnits > cnUnits) {
                            from = 'zh';
                            to = 'en';
                            type = '混合語言-翻譯中文';
                        } else {
                            from = 'zh';
                            to = 'en';
                            type = '混合語言';
                        }
                        break;
                }
            }

            // 記錄日誌
            logger.debug(`語言檢測 | 結果:${type} | 翻譯方向:${from}→${to}`);

            return { from, to };

        } catch (error) {
            logger.error(`語言檢測 | 結果:異常 | 錯誤:${error.message}`);
            return {
                from: 'en',
                to: 'zh'
            };
        }
    }

    /**
     * 判斷是否為中英文混合文字
     */
    static isMixedChineseEnglish(text) {
        if (!text) return false;
        const hasChinese = /[\u4e00-\u9fff]/.test(text);
        const hasEnglish = /[A-Za-z]/.test(text);
        return hasChinese && hasEnglish;
    }
}

export { PromptFormatter };