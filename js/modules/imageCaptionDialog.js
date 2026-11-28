import { createSettingsDialog, closeModalWithAnimation } from "./uiComponents.js";
import {
    sectionsOf, beginGlobalQuery, endGlobalQuery, subscribeGlobalBusy,
} from "./translationDialog.js";
import { savePromptToLibrary } from "../services/promptLibrary.js";
import { APIService } from "../services/api.js";
import { detectMode, systemPrompt, parseLastReply } from "./promptChatPrompt.js";
import { UIToolkit } from "../utils/UIToolkit.js";
import { logger } from "../utils/logger.js";

const DIALOG_ID = "pa-image-caption-dialog-style";
let dialogInstance = null;

function injectStyle() {
    if (document.getElementById(DIALOG_ID)) return;
    const style = document.createElement("style");
    style.id = DIALOG_ID;
    style.textContent = `
.pa-caption-dialog.settings-modal {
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
.pa-caption-dialog .p-dialog-header {
    flex: 0 0 auto;
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;
    border-bottom: 1px solid #27272a;
    background: #09090b;
}
.pa-caption-dialog .p-dialog-title {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 0.95rem;
    font-weight: 600;
}
.pa-caption-dialog .p-dialog-header-icons {
    flex: 0 0 auto;
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
}
.pa-caption-dialog .pa-caption-action,
.pa-caption-dialog .p-dialog-header-close {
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
.pa-caption-dialog .pa-caption-action:hover,
.pa-caption-dialog .p-dialog-header-close:hover {
    background: #3f3f46 !important;
}
.pa-caption-dialog .pa-caption-action:disabled,
.pa-caption-dialog .p-dialog-header-close:disabled {
    opacity: .4;
    cursor: default;
}
.pa-caption-dialog .pa-caption-action .svg-icon,
.pa-caption-dialog .p-dialog-header-close .pi {
    width: 18px;
    height: 18px;
    display: inline-flex;
}
.pa-caption-dialog .pa-caption-action .pi {
    font-size: 16px;
}
.pa-caption-dialog .p-dialog-content {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    padding: 16px;
    background: #09090b;
}
.pa-caption-dialog .pa-caption-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
}
.pa-caption-dialog .pa-caption-loading,
.pa-caption-dialog .pa-caption-error {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: #a1a1aa;
}
.pa-caption-dialog .pa-caption-loading[hidden],
.pa-caption-dialog .pa-caption-error[hidden],
.pa-caption-dialog .pa-caption-columns[hidden] {
    display: none;
}
.pa-caption-dialog .pa-caption-spinner {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 40px;
}
.pa-caption-dialog .pa-caption-spinner span {
    width: 5px;
    height: 12px;
    border-radius: 3px;
    background: #3b82f6;
    animation: pa-caption-bar 0.8s ease-in-out infinite;
}
.pa-caption-dialog .pa-caption-spinner span:nth-child(2) { animation-delay: 0.12s; }
.pa-caption-dialog .pa-caption-spinner span:nth-child(3) { animation-delay: 0.24s; }
.pa-caption-dialog .pa-caption-spinner span:nth-child(4) { animation-delay: 0.36s; }
.pa-caption-dialog .pa-caption-spinner span:nth-child(5) { animation-delay: 0.48s; }
@keyframes pa-caption-bar {
    0%, 100% { height: 10px; }
    50% { height: 30px; }
}
.pa-caption-dialog .pa-caption-columns {
    flex: 1 1 auto;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 12px;
}
.pa-caption-dialog .pa-caption-field {
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.pa-caption-dialog .pa-caption-field > div:first-child {
    flex: 0 0 auto;
    font-size: 0.85rem;
    font-weight: 600;
    color: #a1a1aa;
}
.pa-caption-dialog .pa-caption-content {
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
    overflow: auto;
    border: 1px solid #27272a;
    border-radius: 8px;
    background: #18181b;
    color: #d4d4d8;
    padding: 8px;
    box-sizing: border-box;
    font: 0.9rem/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
    outline: none;
    white-space: pre-wrap;
}
.pa-caption-dialog .pa-caption-section {
    padding: 2px 4px;
    border-radius: 4px;
    cursor: pointer;
    white-space: pre-wrap;
    word-break: break-word;
}
.pa-caption-dialog .pa-caption-section:hover {
    background: #27272a;
}
.pa-caption-dialog .pa-caption-section.is-active {
    background: #1d4ed8;
    color: #fff;
}

.pa-caption-dialog .pa-caption-chat {
    flex: 0 0 210px;
    min-height: 150px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
}
.pa-caption-dialog .pa-caption-chat-response,
.pa-caption-dialog .pa-caption-chat-input {
    width: 100%;
    resize: none;
    border: 1px solid #27272a;
    border-radius: 8px;
    background: #18181b;
    color: #d4d4d8;
    padding: 8px 10px;
    box-sizing: border-box;
    font: 0.9rem/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    outline: none;
}
.pa-caption-dialog .pa-caption-chat-response {
    flex: 1 1 0;
    min-height: 70px;
}
.pa-caption-dialog .pa-caption-chat-input-wrap {
    position: relative;
    flex: 0 0 68px;
    min-height: 68px;
}
.pa-caption-dialog .pa-caption-chat-input {
    height: 100%;
    padding-right: 44px;
}
.pa-caption-dialog .pa-caption-chat-send,
.pa-caption-dialog .pa-caption-chat-sync {
    position: absolute;
    bottom: 8px;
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
    z-index: 2;
}
.pa-caption-dialog .pa-caption-chat-send { right: 8px; background: #27272a; }
.pa-caption-dialog .pa-caption-chat-send:hover { background: #3f3f46; }
.pa-caption-dialog .pa-caption-chat-sync { right: 44px; background: #0b8ce9; }
.pa-caption-dialog .pa-caption-chat-sync:hover { background: #0a7ac9; }
.pa-caption-dialog .pa-caption-chat-send:disabled,
.pa-caption-dialog .pa-caption-chat-sync:disabled {
    opacity: .4;
    cursor: default;
}
.pa-caption-dialog .pa-caption-chat-spinner {
    position: absolute;
    left: 8px;
    bottom: 7px;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 30px;
    padding: 4px 8px;
    border-radius: 8px;
    background: rgba(24, 24, 27, .94);
    pointer-events: none;
}
.pa-caption-dialog .pa-caption-chat-spinner[hidden] { display: none; }
.pa-caption-dialog .pa-caption-chat-spinner span {
    width: 4px;
    height: 10px;
    border-radius: 2px;
    background: #3b82f6;
    animation: pa-caption-bar .8s ease-in-out infinite;
}
.pa-caption-dialog .pa-caption-chat-spinner span:nth-child(2) { animation-delay: .12s; }
.pa-caption-dialog .pa-caption-chat-spinner span:nth-child(3) { animation-delay: .24s; }
.pa-caption-dialog .pa-caption-chat-spinner span:nth-child(4) { animation-delay: .36s; }
.pa-caption-dialog .pa-caption-chat-spinner span:nth-child(5) { animation-delay: .48s; }
.pa-caption-dialog .pa-caption-progress {
    height: 3px;
    margin-top: 2px;
    border-radius: 2px;
    background: #27272a;
    overflow: hidden;
}
.pa-caption-dialog .pa-caption-progress[hidden] { display: none; }
.pa-caption-dialog .pa-caption-progress::after {
    content: "";
    display: block;
    width: 35%;
    height: 100%;
    border-radius: 2px;
    background: #3b82f6;
    animation: pa-caption-progress 1.1s ease-in-out infinite;
}
@keyframes pa-caption-progress {
    0% { transform: translateX(-120%); }
    100% { transform: translateX(340%); }
}
`;
    document.head.appendChild(style);
}

function buildButton(title) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pa-caption-action";
    button.title = title;
    return button;
}

function renderCaptionSections(container, text) {
    container.innerHTML = "";
    const value = String(text || "");
    const sections = sectionsOf(value);
    const parts = sections.length
        ? sections.map((section) => ({
            name: section.name,
            text: value.slice(section.start, section.end).replace(/\s+$/, ""),
        }))
        : [{ name: "", text: value }];
    parts.forEach((part, index) => {
        const block = document.createElement("div");
        block.className = "pa-caption-section";
        block.dataset.sectionName = part.name;
        block.dataset.sectionIndex = String(index);
        block.textContent = part.text;
        container.appendChild(block);
    });
}

function selectSyncedSection(source, target, clicked) {
    const index = Number(clicked.dataset.sectionIndex || 0);
    const name = clicked.dataset.sectionName || "";
    for (const column of [source, target]) {
        const blocks = [...column.querySelectorAll(".pa-caption-section")];
        blocks.forEach((block) => block.classList.remove("is-active"));
        const match = blocks.find((block) => name && block.dataset.sectionName === name)
            || blocks[index];
        if (match) match.classList.add("is-active");
    }
    const targetBlocks = [...target.querySelectorAll(".pa-caption-section")];
    const targetBlock = targetBlocks.find((block) => name && block.dataset.sectionName === name)
        || targetBlocks[index];
    targetBlock?.scrollIntoView({ block: "center", behavior: "smooth" });
}

function createDialog() {
    injectStyle();
    let modal = null;
    let overlay = null;
    let visible = false;
    let currentJob = null;
    let actionBusy = false;
    let actionButton = null;
    let libraryButton = null;
    let errorBox = null;
    let columns = null;
    let englishContent = null;
    let chineseContent = null;
    let titleElement = null;
    let handlers = {};
    let currentEnglish = "";
    let currentChinese = "";
    let jobBusy = false;
    let chatBusy = false;
    let globalBusy = false;
    let chatReady = false;
    let chatRequestId = null;
    let chatResponse = null;
    let chatInput = null;
    let chatSendButton = null;
    let chatSyncButton = null;
    let chatSpinner = null;
    let chatProgress = null;
    let unsubscribeGlobalBusy = null;

    const hide = () => {
        if (!modal) return;
        visible = false;
        modal.style.display = "none";
        modal.classList.remove("modal-show");
        if (overlay) overlay.style.display = "none";
    };

    const show = () => {
        if (!modal) return;
        visible = true;
        modal.style.display = "";
        modal.classList.add("modal-show");
        if (overlay) overlay.style.display = "";
    };

    const updateActionButton = () => {
        if (!actionButton || !currentJob) return;
        const active = currentJob.status === "queued" || currentJob.status === "running";
        actionButton.dataset.mode = active ? "cancel" : "regenerate";
        actionButton.title = active ? "取消生成" : "重新生成";
        UIToolkit.addIconToButton(actionButton, active ? "pi-stop-circle" : "icon-redo.svg", actionButton.title);
    };

    const updateChatState = () => {
        const busy = jobBusy || chatBusy || globalBusy;
        if (chatSpinner) chatSpinner.hidden = !busy;
        if (chatProgress) chatProgress.hidden = !busy;
        const canChat = chatReady && !busy;
        if (chatResponse) chatResponse.disabled = !chatReady;
        if (chatInput) chatInput.disabled = !canChat;
        if (chatSendButton) chatSendButton.disabled = !canChat;
        if (chatSyncButton) {
            const text = chatResponse?.value || "";
            const strict = /\[ENGLISH PROMPT\]/i.test(text)
                && /\[CHINESE ANALYSIS\]/i.test(text)
                && Boolean(parseLastReply(text).english);
            chatSyncButton.disabled = !chatReady || !strict;
        }
    };

    const sendChat = async (instruction) => {
        if (!chatReady || jobBusy || chatBusy || globalBusy) return;
        const text = String(instruction || "").trim();
        if (!text) return;
        chatBusy = true;
        beginGlobalQuery();
        updateChatState();
        const requestId = APIService.generateRequestId("capchat");
        chatRequestId = requestId;
        chatResponse.value = "";
        try {
            const mode = detectMode();
            const context = {
                mode,
                target: { label: "影生文" },
                lastPrompt: currentEnglish,
                conditions: currentChinese,
            };
            const result = await APIService.formatPromptStream({
                source: currentEnglish,
                translation: currentChinese,
                instruction: text,
                system_prompt: systemPrompt(context),
                user_prompt: `${text}\n\n請直接輸出完整格式，包含 [ENGLISH PROMPT] 與 [CHINESE ANALYSIS]，不要詢問是否輸出。`,
                request_id: requestId,
            }, (chunk) => {
                if (chatRequestId !== requestId) return;
                chatResponse.value += chunk;
                chatResponse.scrollTop = chatResponse.scrollHeight;
            });
            if (!result?.success) throw new Error(result?.error || "生成失敗");
            if (!chatResponse.value.trim()) {
                chatResponse.value = result.data?.expanded || result.data?.content || "";
            }
        } catch (error) {
            if (error.name !== "AbortError") {
                chatResponse.value = `錯誤：${error.message}`;
            }
        } finally {
            if (chatRequestId === requestId) chatRequestId = null;
            chatBusy = false;
            endGlobalQuery();
            updateChatState();
        }
    };

    const syncChatResponse = () => {
        if (!chatResponse?.value) return;
        if (!/\[ENGLISH PROMPT\]/i.test(chatResponse.value)
            || !/\[CHINESE ANALYSIS\]/i.test(chatResponse.value)) return;
        const parsed = parseLastReply(chatResponse.value);
        const english = parsed.english?.trim() || "";
        if (!english) return;
        currentEnglish = english;
        if (parsed.chinese?.trim()) currentChinese = parsed.chinese.trim();
        renderCaptionSections(englishContent, currentEnglish);
        renderCaptionSections(chineseContent, currentChinese);
        updateChatState();
    };

    const render = (job) => {
        currentJob = job;
        if (!job) return;
        const active = job.status === "queued" || job.status === "running";
        const done = job.status === "done";
        jobBusy = active;
        chatReady = done && Boolean(job.english);
        columns.hidden = !done;
        errorBox.hidden = active || done;
        if (done) {
            currentEnglish = job.english || "";
            currentChinese = job.chinese || "";
            renderCaptionSections(englishContent, currentEnglish);
            renderCaptionSections(chineseContent, currentChinese);
            englishContent.scrollTop = 0;
            chineseContent.scrollTop = 0;
            if (chatResponse) chatResponse.value = "";
        } else if (active) {
            currentEnglish = "";
            currentChinese = "";
            englishContent.innerHTML = "";
            chineseContent.innerHTML = "";
            if (chatResponse) chatResponse.value = "";
        }
        if (!active && !done) {
            errorBox.textContent = job.error || (job.status === "cancelled" ? "已取消" : "生成失敗");
        }
        if (libraryButton) {
            libraryButton.disabled = !done || !job.english;
        }
        updateActionButton();
        updateChatState();
    };

    modal = createSettingsDialog({
        title: "圖生文",
        dialogClassName: "pa-caption-dialog",
        hideFooter: true,
        disableBackdropAndCloseOnClickOutside: false,
        onBackdropClick: hide,
        renderContent: (content, header) => {
            const headerIcons = header?.querySelector(".p-dialog-header-icons");
            actionButton = buildButton("重新生成");
            libraryButton = buildButton("加入 Prompt Library");
            UIToolkit.addIconToButton(libraryButton, "icon-library.svg", "加入 Prompt Library");
            actionButton.addEventListener("click", async () => {
                if (!currentJob || actionBusy) return;
                actionBusy = true;
                actionButton.disabled = true;
                try {
                    if (currentJob.status === "queued" || currentJob.status === "running") {
                        await handlers.onCancel?.(currentJob);
                    } else {
                        await handlers.onRegenerate?.(currentJob);
                    }
                } finally {
                    actionBusy = false;
                    actionButton.disabled = false;
                }
            });
            libraryButton.addEventListener("click", async () => {
                if (!currentJob || currentJob.status !== "done" || !currentJob.english) return;
                libraryButton.disabled = true;
                try {
                    await savePromptToLibrary({
                        prompt: currentJob.english,
                        chinese: currentJob.chinese || "",
                        type: "image",
                        analysisMode: "title_summary",
                    });
                    UIToolkit.showStatusTip(libraryButton, "success", "已加入 Prompt Library");
                } catch (error) {
                    logger.error(`圖生文加入 Prompt Library 失敗: ${error.message}`);
                    UIToolkit.showStatusTip(libraryButton, "error", `加入失敗: ${error.message}`);
                } finally {
                    libraryButton.disabled = !currentJob || currentJob.status !== "done";
                }
            });

            if (headerIcons) {
                headerIcons.insertBefore(libraryButton, headerIcons.firstChild);
                headerIcons.insertBefore(actionButton, libraryButton);
            }

            const body = document.createElement("div");
            body.className = "pa-caption-body";

            errorBox = document.createElement("div");
            errorBox.className = "pa-caption-error";
            errorBox.hidden = true;

            columns = document.createElement("div");
            columns.className = "pa-caption-columns";
            const englishField = document.createElement("div");
            englishField.className = "pa-caption-field";
            const englishLabel = document.createElement("div");
            englishLabel.textContent = "English Prompt";
            englishContent = document.createElement("div");
            englishContent.className = "pa-caption-content";
            englishField.append(englishLabel, englishContent);

            const chineseField = document.createElement("div");
            chineseField.className = "pa-caption-field";
            const chineseLabel = document.createElement("div");
            chineseLabel.textContent = "台灣繁體中文";
            chineseContent = document.createElement("div");
            chineseContent.className = "pa-caption-content";
            chineseField.append(chineseLabel, chineseContent);
            columns.append(englishField, chineseField);
            englishContent.addEventListener("click", (event) => {
                const block = event.target.closest(".pa-caption-section");
                if (block) selectSyncedSection(englishContent, chineseContent, block);
            });
            chineseContent.addEventListener("click", (event) => {
                const block = event.target.closest(".pa-caption-section");
                if (block) selectSyncedSection(chineseContent, englishContent, block);
            });

            const chat = document.createElement("div");
            chat.className = "pa-caption-chat";

            chatResponse = document.createElement("textarea");
            chatResponse.className = "pa-caption-chat-response";
            chatResponse.readOnly = true;
            chatResponse.spellcheck = false;
            chatResponse.placeholder = "";
            chatResponse.disabled = true;

            const inputWrap = document.createElement("div");
            inputWrap.className = "pa-caption-chat-input-wrap";
            chatInput = document.createElement("textarea");
            chatInput.className = "pa-caption-chat-input";
            chatInput.spellcheck = false;
            chatInput.placeholder = "請提示詞助手修改目前的影生文…";
            chatInput.disabled = true;

            chatSpinner = document.createElement("div");
            chatSpinner.className = "pa-caption-chat-spinner";
            chatSpinner.hidden = true;
            for (let i = 0; i < 5; i++) chatSpinner.appendChild(document.createElement("span"));

            chatSendButton = document.createElement("button");
            chatSendButton.type = "button";
            chatSendButton.className = "pa-caption-chat-send";
            chatSendButton.title = "送出";
            chatSendButton.innerHTML = '<i class="pi pi-send"></i>';
            chatSendButton.disabled = true;
            chatSendButton.addEventListener("click", () => {
                const instruction = chatInput.value.trim();
                if (!instruction) return;
                chatInput.value = "";
                sendChat(instruction);
            });

            chatSyncButton = document.createElement("button");
            chatSyncButton.type = "button";
            chatSyncButton.className = "pa-caption-chat-sync";
            chatSyncButton.title = "同步到左右欄";
            chatSyncButton.innerHTML = '<i class="pi pi-check"></i>';
            chatSyncButton.disabled = true;
            chatSyncButton.addEventListener("click", syncChatResponse);

            chatInput.addEventListener("keydown", (event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    const instruction = chatInput.value.trim();
                    if (!instruction) return;
                    chatInput.value = "";
                    sendChat(instruction);
                }
            });

            inputWrap.append(chatInput, chatSpinner, chatSyncButton, chatSendButton);
            chatProgress = document.createElement("div");
            chatProgress.className = "pa-caption-progress";
            chatProgress.hidden = true;
            chat.append(chatResponse, inputWrap, chatProgress);

            body.append(errorBox, columns, chat);
            content.appendChild(body);
        },
    });

    if (!modal) return null;
    overlay = modal.previousElementSibling?.classList.contains("settings-modal-overlay")
        ? modal.previousElementSibling
        : null;
    titleElement = modal.querySelector(".p-dialog-title");
    unsubscribeGlobalBusy = subscribeGlobalBusy((busy) => {
        globalBusy = Boolean(busy);
        updateChatState();
    });
    const headerClose = modal.querySelector(".p-dialog-header-close");
    if (headerClose) {
        headerClose.onclick = (event) => {
            event.preventDefault();
            event.stopPropagation();
            hide();
        };
    }

    return {
        show,
        hide,
        render,
        isVisible: () => visible,
        setHandlers: (nextHandlers) => {
            handlers = nextHandlers || {};
        },
        setTitle: (title) => {
            if (titleElement) titleElement.textContent = title || "圖生文";
        },
        getJobId: () => currentJob?.job_id || null,
        dispose: () => {
            if (chatRequestId) {
                APIService.cancelRequest(chatRequestId);
                chatRequestId = null;
            }
            if (unsubscribeGlobalBusy) {
                unsubscribeGlobalBusy();
                unsubscribeGlobalBusy = null;
            }
            if (!modal) return;
            const modalToRemove = modal;
            modal = null;
            closeModalWithAnimation(modalToRemove, overlay);
        },
    };
}

export function showImageCaptionDialog({ job, onCancel, onRegenerate, title = "圖生文" } = {}) {
    if (!dialogInstance) dialogInstance = createDialog();
    if (!dialogInstance) return null;
    dialogInstance.setHandlers({ onCancel, onRegenerate });
    dialogInstance.setTitle(title);
    dialogInstance.render(job);
    dialogInstance.show();
    return dialogInstance;
}
