/**
 * 翻譯預覽 Dialog
 *
 * 左：原始 prompt
 * 右：台灣繁體中文翻譯
 * 下：Chat 指令 + Response（PromptChat section 格式，串流）
 */

import { APIService } from "../services/api.js";
import { logger } from "../utils/logger.js";
import { createSettingsDialog, closeModalWithAnimation } from "./uiComponents.js";
import { detectMode, systemPrompt, parseLastReply } from "./promptChatPrompt.js";

const BTN_BASE =
    "relative inline-flex cursor-pointer touch-manipulation appearance-none items-center justify-center " +
    "gap-2 border-none font-inter font-medium whitespace-nowrap transition-colors outline-none " +
    "focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 " +
    "h-8 rounded-lg p-2 text-xs";

const DIALOG_ID = "pa-translation-dialog-style";
const activeBusyListeners = new Set();
let globalQueryCount = 0;

function notifyGlobalBusy() {
    const busy = globalQueryCount > 0;
    for (const listener of [...activeBusyListeners]) {
        try {
            listener(busy);
        } catch {
            // ignore listener errors
        }
    }
}

export function subscribeGlobalBusy(listener) {
    activeBusyListeners.add(listener);
    try {
        listener(globalQueryCount > 0);
    } catch {
        // ignore listener errors
    }
    return () => activeBusyListeners.delete(listener);
}

export function beginGlobalQuery() {
    globalQueryCount += 1;
    notifyGlobalBusy();
}

export function endGlobalQuery() {
    globalQueryCount = Math.max(0, globalQueryCount - 1);
    notifyGlobalBusy();
}
const SECTION_HEADINGS = [
    "subject_definitions",
    "summary",
    "retention_analysis",
    "detailed_description",
    "overall_soundscape",
    "non_diegetic_music",
    "constraints",
];

function injectStyle() {
    if (document.getElementById(DIALOG_ID)) return;
    const style = document.createElement("style");
    style.id = DIALOG_ID;
    style.textContent = `
.pa-translation-dialog.settings-modal {
    width: min(96vw, 1180px);
    max-width: 96vw;
    height: 90vh;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    padding: 0;
    overflow: hidden;
    background: #09090b;
    color: #d4d4d8;
    border: 1px solid #3f3f46;
    border-radius: 10px;
}
.pa-translation-dialog .p-dialog-header {
    flex: 0 0 auto;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 16px;
    border-bottom: 1px solid #27272a;
    background: #09090b;
}
.pa-translation-dialog .p-dialog-title {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 0.95rem;
    font-weight: 600;
}
.pa-translation-dialog .p-dialog-header-icons {
    flex: 0 0 auto;
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
}
.pa-translation-dialog .p-dialog-header-close {
    width: 32px !important;
    height: 32px !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 8px !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    background: #27272a !important;
    color: #e4e4e7 !important;
    cursor: pointer;
}
.pa-translation-dialog .p-dialog-header-close:hover {
    background: #3f3f46 !important;
}
.pa-translation-dialog .p-dialog-header-close .pi {
    font-size: 14px;
}
.pa-translation-dialog .p-dialog-content {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    padding: 16px;
    background: #09090b;
}
.pa-translation-dialog .pa-translation-prompts {
    flex: 1 1 0;
    min-height: 7rem;
    display: flex;
    flex-direction: column;
}
.pa-translation-dialog .pa-translation-grid {
    flex: 1 1 auto;
    min-height: 0;
}
.pa-translation-dialog .pa-translation-field {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    min-height: 0;
}
.pa-translation-dialog .pa-translation-field > div:first-child {
    flex: 0 0 auto;
}
.pa-translation-dialog .pa-translation-field textarea,
.pa-translation-dialog .pa-translation-chat textarea {
    flex: 1 1 auto;
    width: 100%;
    min-height: 5.5rem;
    resize: none;
    overflow: auto;
    border: 1px solid #27272a;
    border-radius: 8px;
    background: #18181b;
    color: #d4d4d8;
    padding: 8px 2.8rem 2.4rem 10px;
    box-sizing: border-box;
    font: 0.95rem/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
    outline: none;
}
.pa-translation-dialog .pa-translation-chat {
    flex: 1 1 0;
    min-height: 13rem;
    display: flex;
    flex-direction: column;
    gap: 4px;
}
.pa-translation-dialog .pa-translation-chat-input {
    flex: 0 0 5.5rem;
    min-height: 5.5rem;
}
.pa-translation-dialog .pa-translation-response {
    flex: 1 1 0;
    min-height: 5.5rem;
}
.pa-translation-dialog .pa-translation-splitter,
.pa-translation-dialog .pa-translation-chat-splitter {
    flex: 0 0 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: ns-resize;
    touch-action: none;
    margin: 4px 0;
}
.pa-translation-dialog .pa-translation-splitter::before,
.pa-translation-dialog .pa-translation-chat-splitter::before {
    content: "";
    width: 100%;
    height: 1px;
    background: #3f3f46;
}
.pa-translation-dialog .pa-translation-splitter:hover::before,
.pa-translation-dialog .pa-translation-chat-splitter:hover::before {
    background: #14b8a6;
}
.pa-translation-dialog .pa-translation-apply,
.pa-translation-dialog .pa-translation-send {
    position: absolute;
    bottom: 10px;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    cursor: pointer;
    z-index: 1;
    box-shadow: 0 2px 8px rgba(0,0,0,.4);
}
.pa-translation-dialog .pa-translation-apply { right: 22px; background: #0b8ce9; }
.pa-translation-dialog .pa-translation-apply:hover { background: #0a7ac9; }
.pa-translation-dialog .pa-translation-apply:disabled { opacity: .4; cursor: default; }
.pa-translation-dialog .pa-translation-send { right: 10px; background: #27272a; }
.pa-translation-dialog .pa-translation-send:hover { background: #3f3f46; }
.pa-translation-dialog .pa-translation-spinner {
    position: absolute;
    bottom: 8px;
    left: 8px;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 4px 10px;
    border-radius: 10px;
    background: rgba(24, 24, 27, 0.92);
    pointer-events: none;
}
.pa-translation-dialog .pa-translation-spinner[hidden] { display: none; }
.pa-translation-dialog .pa-translation-spinner span {
    width: 4px;
    height: 12px;
    border-radius: 2px;
    background: #3b82f6;
    animation: pa-translation-bar 0.8s ease-in-out infinite;
}
.pa-translation-dialog .pa-translation-spinner span:nth-child(2) { animation-delay: 0.12s; }
.pa-translation-dialog .pa-translation-spinner span:nth-child(3) { animation-delay: 0.24s; }
.pa-translation-dialog .pa-translation-spinner span:nth-child(4) { animation-delay: 0.36s; }
.pa-translation-dialog .pa-translation-spinner span:nth-child(5) { animation-delay: 0.48s; }
@keyframes pa-translation-bar {
    0%, 100% { height: 10px; }
    50% { height: 30px; }
}
`;
    document.head.appendChild(style);
}

export function sectionsOf(text) {
    const lines = text.split("\n");
    const sections = [];
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const match = line.match(/^\s*([a-z_]+)\s*:/i);
        if (match && SECTION_HEADINGS.includes(match[1].toLowerCase())) {
            if (sections.length) sections[sections.length - 1].end = offset;
            sections.push({
                name: match[1].toLowerCase(),
                start: offset,
                startLine: i,
                end: text.length,
            });
        }
        offset += line.length + 1;
    }
    return sections;
}

function sectionAt(text, position) {
    let clickedLine = 0;
    let offset = 0;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
        if (offset + lines[i].length >= position) {
            clickedLine = i;
            break;
        }
        offset += lines[i].length + 1;
    }

    const sections = sectionsOf(text);
    let found = -1;
    for (let i = 0; i < sections.length; i++) {
        if (sections[i].startLine <= clickedLine) found = i;
        else break;
    }
    return found >= 0 ? { ...sections[found], index: found } : null;
}

function findMatchingSection(text, current) {
    const sections = sectionsOf(text);
    return sections.find((section) => section.name === current.name)
        || sections[current.index]
        || null;
}

export function syncTextareaSections(source, target) {
    source.addEventListener("click", () => {
        if (!source.value || !target.value) return;
        const current = sectionAt(source.value, source.selectionStart);
        if (!current) return;
        const targetSection = findMatchingSection(target.value, current);
        if (!targetSection) return;
        target.focus();
        target.setSelectionRange(targetSection.start, targetSection.end);
        const lineHeight = parseFloat(getComputedStyle(target).lineHeight) || 22;
        target.scrollTop = Math.max(
            0,
            targetSection.startLine * lineHeight - target.clientHeight / 3,
        );
    });
}

export function showPromptTranslationDialog({ original, translated = "", targetLabel = "", getCurrentTargetValue = null, onApply, onRequestStart, allowEmptySource = false, systemPromptOverride = null }) {
    injectStyle();

    let modal;
    let originalInput;
    let translationInput;
    let translationStatus;
    let promptInput;
    let chatInput;
    let chatSendButton = null;
    let regenerateButton;
    let applyPromptButton;
    let originalApplyButton;
    let originalApplyTimer = null;
    let responseSpinner = null;
    let chatRequestId = null;
    let chatBusy = false;
    let chatReady = false;
    let stickToBottom = true;
    let disposed = false;
    let refreshOriginalApply = () => {};
    let applyBusyUi = () => {};
    let syncResponseToPanels = () => false;

    const hide = () => {
        if (!modal || disposed) return;
        modal.style.display = "none";
    };

    const show = () => {
        if (!modal || disposed) return;
        modal.style.display = "";
        modal.classList.add("modal-show");
        refreshOriginalApply();
    };

    const cancelChat = () => {
        if (chatRequestId) {
            APIService.cancelRequest(chatRequestId);
            chatRequestId = null;
        }
    };

    const dispose = () => {
        if (!modal || disposed) return;
        disposed = true;
        activeBusyListeners.delete(applyBusyUi);
        if (originalApplyTimer) clearInterval(originalApplyTimer);
        cancelChat();
        const modalToRemove = modal;
        modal = null;
        closeModalWithAnimation(modalToRemove, null);
    };

    const strictResponseReady = () => {
        const text = promptInput?.value || "";
        const hasEnglish = /\[ENGLISH PROMPT\]/i.test(text);
        const hasChinese = /\[CHINESE ANALYSIS\]/i.test(text);
        return hasEnglish && hasChinese && Boolean(parseLastReply(text).english);
    };

    const AFFIRMATIVE_RE = /^(?:yes|y|ok|okay|sure|apply|go|好|好的|可以|是|是的|確認|要|輸出|產生|請輸出)(?:[\s,，。.!！?？]|$)/i;
    const OUTPUT_QUESTION_RE = /(?:輸出|產生|最終|final\s*prompt|prompt|要我|要不要|是否)/i;

    const shouldAutoSyncAfterReply = (instruction) => {
        const previous = promptInput?.value || "";
        return AFFIRMATIVE_RE.test(String(instruction).trim()) && OUTPUT_QUESTION_RE.test(previous);
    };

    const createApplyButton = (label, onClick) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pa-translation-apply";
        button.title = label;
        button.innerHTML = '<i class="pi pi-check"></i>';
        button.addEventListener("click", onClick);
        return button;
    };

    const createField = (labelText, value, readOnly = false, options = {}) => {
        const field = document.createElement("div");
        field.className = "pa-translation-field";
        const label = labelText ? document.createElement("div") : null;
        if (label) {
            label.className = "flex items-center justify-between gap-2 text-sm font-medium";
            label.textContent = labelText;
        }
        const textarea = document.createElement("textarea");
        textarea.rows = 3;
        textarea.spellcheck = false;
        textarea.value = value || "";
        textarea.readOnly = readOnly;
        if (label) field.append(label, textarea);
        else field.append(textarea);
        let sendButton = null;
        if (options.send) {
            sendButton = document.createElement("button");
            sendButton.type = "button";
            sendButton.className = "pa-translation-send";
            sendButton.title = "送出 Chat";
            sendButton.innerHTML = '<i class="pi pi-send"></i>';
            sendButton.addEventListener("click", options.send);
            field.appendChild(sendButton);
        }
        return { field, label, textarea, sendButton };
    };

    const startChat = async (instruction = "", { autoSync = false } = {}) => {
        if (disposed) return null;
        const source = originalInput?.value?.trim() || original || "";
        const translation = translationInput?.value?.trim() || "";
        if (!source && !translation && !allowEmptySource) return null;

        cancelChat();
        promptInput.value = "";
        promptInput.scrollTop = 0;
        stickToBottom = true;
        promptInput.readOnly = true;
        promptInput.disabled = true;
        chatBusy = true;
        beginGlobalQuery();
        regenerateButton.disabled = true;
        applyPromptButton.disabled = true;

        try {
            const requestId = APIService.generateRequestId("fmt");
            chatRequestId = requestId;
            onRequestStart?.(requestId);

            const mode = detectMode();
            const context = {
                mode,
                target: { label: targetLabel || "未指定" },
                lastPrompt: source || getCurrentTargetValue?.() || "",
                conditions: translation,
            };
            const system = systemPromptOverride
                ? (typeof systemPromptOverride === "function" ? systemPromptOverride(context) : systemPromptOverride)
                : systemPrompt(context);
            const user = instruction || "請依照目前 prompt 與條件列輸出最終英文 prompt。請直接輸出完整格式，不要詢問是否輸出。";

            const result = await APIService.formatPromptStream({
                source,
                translation,
                instruction,
                system_prompt: system,
                user_prompt: user,
                request_id: requestId,
            }, (chunk) => {
                if (disposed || requestId !== chatRequestId) return;
                promptInput.value += chunk;
                if (stickToBottom) {
                    promptInput.scrollTop = promptInput.scrollHeight;
                }
            });

            if (disposed) return result;
            if (!result?.success) {
                throw new Error(result?.error || "生成失敗");
            }
            if (!promptInput.value.trim()) {
                promptInput.value = result.data?.expanded || result.data?.content || "";
            }
            return result;
        } catch (error) {
            if (error.name === "AbortError" || error.message?.includes("取消")) {
                return { success: false, cancelled: true, error: "已取消" };
            }
            logger.error(`產生 Chat Prompt 失敗: ${error.message}`);
            return { success: false, error: error.message };
        } finally {
            if (chatRequestId) chatRequestId = null;
            chatBusy = false;
            endGlobalQuery();
            if (!disposed) {
                promptInput.readOnly = false;
                promptInput.disabled = false;
                applyPromptButton.disabled = !strictResponseReady();
                if (autoSync) syncResponseToPanels();
            }
        }
    };

    const setTranslation = (value) => {
        if (disposed) return;
        translationInput.value = value || "";
        translationInput.disabled = false;
        translationStatus.textContent = value ? "已完成" : "沒有內容";
        translationStatus.className = "text-xs opacity-70";
        chatReady = Boolean(value);
        applyBusyUi(globalQueryCount > 0);
    };

    modal = createSettingsDialog({
        title: "提示詞助手",
        dialogClassName: "pa-translation-dialog",
        hideFooter: true,
        disableBackdropAndCloseOnClickOutside: true,
        renderContent: (content, header) => {
            const headerIcons = header?.querySelector(".p-dialog-header-icons");
            regenerateButton = document.createElement("button");
            regenerateButton.type = "button";
            regenerateButton.className = `${BTN_BASE} bg-secondary text-foreground hover:bg-accent`;
            regenerateButton.textContent = "重新生成";
            regenerateButton.disabled = true;
            regenerateButton.addEventListener("click", () => startChat(chatInput?.value?.trim() || "", { autoSync: false }));
            if (headerIcons) headerIcons.insertBefore(regenerateButton, headerIcons.firstChild);

            const prompts = document.createElement("div");
            prompts.className = "pa-translation-prompts";
            const grid = document.createElement("div");
            grid.className = "pa-translation-grid grid grid-cols-2 gap-3";

            const originalField = createField("原始 Prompt", original, true);
            originalInput = originalField.textarea;
            originalApplyButton = createApplyButton("寫入目前左欄到目標", () => {
                onApply?.(originalField.textarea.value, "original");
                dispose();
            });
            originalApplyButton.style.display = "none";
            originalField.field.appendChild(originalApplyButton);
            const translatedField = createField("台灣繁體中文翻譯", translated, false);
            translationInput = translatedField.textarea;
            translationInput.placeholder = "翻譯中…";
            translationInput.disabled = !translated;
            translationStatus = document.createElement("span");
            translationStatus.className = "text-xs opacity-70";
            translationStatus.textContent = translated ? "已完成" : "翻譯中…";
            translatedField.label.appendChild(translationStatus);
            grid.append(originalField.field, translatedField.field);
            prompts.appendChild(grid);

            const splitter = document.createElement("div");
            splitter.className = "pa-translation-splitter";
            splitter.setAttribute("role", "separator");
            splitter.setAttribute("aria-orientation", "horizontal");
            splitter.title = "拖曳調整 Prompt / Chat 高度";

            const chat = document.createElement("div");
            chat.className = "pa-translation-chat";

            const responseField = createField("", "", true);
            responseField.field.classList.add("pa-translation-response");
            promptInput = responseField.textarea;
            promptInput.placeholder = "";
            promptInput.disabled = true;
            promptInput.readOnly = true;
            promptInput.addEventListener("scroll", () => {
                const distance = promptInput.scrollHeight - promptInput.scrollTop - promptInput.clientHeight;
                stickToBottom = distance < 8;
            });
            syncResponseToPanels = () => {
                if (!strictResponseReady()) return false;
                const parsed = parseLastReply(promptInput.value);
                const english = parsed.english?.trim() || "";
                if (!english) return false;
                originalField.textarea.value = english;
                originalField.textarea.scrollTop = 0;
                translationInput.disabled = false;
                translationInput.value = parsed.chinese || "";
                translationInput.scrollTop = 0;
                translationStatus.className = "text-xs opacity-70";
                translationStatus.textContent = parsed.chinese ? "Response 已同步" : "Response 無中文分析";
                chatReady = Boolean(english);
                applyBusyUi(globalQueryCount > 0);
                refreshOriginalApply();
                return true;
            };
            applyPromptButton = createApplyButton("同步到左右欄（英文→左、中文分析→右）", () => {
                syncResponseToPanels();
            });
            applyPromptButton.title = "同步到左右欄（英文→左、中文分析→右）";
            applyPromptButton.disabled = true;
            responseField.field.appendChild(applyPromptButton);

            const chatSplitter = document.createElement("div");
            chatSplitter.className = "pa-translation-chat-splitter";
            chatSplitter.setAttribute("role", "separator");
            chatSplitter.setAttribute("aria-orientation", "horizontal");
            chatSplitter.title = "拖曳調整 Response / Chat 高度";

            const chatInputField = createField("", "", false, {
                send: () => {
                    const instruction = chatInput.value.trim();
                    if (!instruction) return;
                    const autoSync = shouldAutoSyncAfterReply(instruction);
                    chatInput.value = "";
                    startChat(instruction, { autoSync });
                },
            });
            chatInputField.field.classList.add("pa-translation-chat-input");
            chatInput = chatInputField.textarea;
            chatSendButton = chatInputField.sendButton;
            chatInput.placeholder = "問問提示詞助手…";
            chatInput.disabled = true;
            if (chatSendButton) chatSendButton.disabled = true;

            responseSpinner = document.createElement("div");
            responseSpinner.className = "pa-translation-spinner";
            responseSpinner.hidden = true;
            for (let i = 0; i < 5; i++) responseSpinner.appendChild(document.createElement("span"));
            chatInputField.field.appendChild(responseSpinner);
            chatInput.addEventListener("keydown", (event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    const instruction = chatInput.value.trim();
                    if (!instruction) return;
                    const autoSync = shouldAutoSyncAfterReply(instruction);
                    chatInput.value = "";
                    startChat(instruction, { autoSync });
                }
            });

            chat.append(responseField.field, chatSplitter, chatInputField.field);
            content.append(prompts, splitter, chat);

            refreshOriginalApply = () => {
                if (disposed) return;
                let changed = false;
                try {
                    const current = getCurrentTargetValue?.();
                    changed = current != null && originalField.textarea.value !== current;
                } catch {
                    changed = false;
                }
                originalApplyButton.style.display = changed ? "" : "none";
            };
            refreshOriginalApply();
            originalApplyTimer = setInterval(refreshOriginalApply, 400);

            applyBusyUi = (busy) => {
                if (disposed) return;
                if (responseSpinner) responseSpinner.hidden = !busy;
                const canChat = chatReady && !busy;
                chatInput.disabled = !canChat;
                if (chatSendButton) chatSendButton.disabled = !canChat;
                if (regenerateButton) regenerateButton.disabled = !canChat;
            };
            activeBusyListeners.add(applyBusyUi);
            applyBusyUi(globalQueryCount > 0);

            syncTextareaSections(originalField.textarea, translatedField.textarea);
            syncTextareaSections(translatedField.textarea, originalField.textarea);

            let dragStartY = 0;
            let startPromptsHeight = 0;
            let totalHeight = 0;
            splitter.addEventListener("pointerdown", (event) => {
                event.preventDefault();
                dragStartY = event.clientY;
                startPromptsHeight = prompts.offsetHeight;
                totalHeight = prompts.offsetHeight + chat.offsetHeight;
                splitter.setPointerCapture(event.pointerId);
            });
            splitter.addEventListener("pointermove", (event) => {
                if (!splitter.hasPointerCapture(event.pointerId) || !dragStartY) return;
                const minPrompts = parseFloat(getComputedStyle(prompts).minHeight) || 112;
                const minChat = parseFloat(getComputedStyle(chat).minHeight) || 208;
                const next = Math.min(
                    totalHeight - minChat,
                    Math.max(minPrompts, startPromptsHeight + event.clientY - dragStartY),
                );
                prompts.style.flex = `0 0 ${next}px`;
                chat.style.flex = "1 1 0";
            });
            splitter.addEventListener("pointerup", (event) => {
                if (splitter.hasPointerCapture(event.pointerId)) splitter.releasePointerCapture(event.pointerId);
                dragStartY = 0;
            });

            let chatDragStartY = 0;
            let startChatHeight = 0;
            let chatAreaHeight = 0;
            chatSplitter.addEventListener("pointerdown", (event) => {
                event.preventDefault();
                chatDragStartY = event.clientY;
                startChatHeight = chatInputField.field.offsetHeight;
                chatAreaHeight = responseField.field.offsetHeight + chatInputField.field.offsetHeight;
                chatSplitter.setPointerCapture(event.pointerId);
            });
            chatSplitter.addEventListener("pointermove", (event) => {
                if (!chatSplitter.hasPointerCapture(event.pointerId) || !chatDragStartY) return;
                const minChat = parseFloat(getComputedStyle(chatInputField.field).minHeight) || 88;
                const minResponse = parseFloat(getComputedStyle(responseField.field).minHeight) || 88;
                const next = Math.min(
                    chatAreaHeight - minResponse,
                    Math.max(minChat, startChatHeight - (event.clientY - chatDragStartY)),
                );
                chatInputField.field.style.flex = `0 0 ${next}px`;
                responseField.field.style.flex = "1 1 0";
            });
            chatSplitter.addEventListener("pointerup", (event) => {
                if (chatSplitter.hasPointerCapture(event.pointerId)) chatSplitter.releasePointerCapture(event.pointerId);
                chatDragStartY = 0;
            });
        },
    });

    if (!modal) return null;

    const headerClose = modal.querySelector(".p-dialog-header-close");
    if (headerClose) {
        headerClose.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            hide();
        };
    }

    return {
        modal,
        setTranslation,
        startChat,
        hide,
        show,
        dispose,
    };
}
