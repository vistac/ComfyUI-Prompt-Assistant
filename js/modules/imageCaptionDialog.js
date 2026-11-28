import { createSettingsDialog, closeModalWithAnimation } from "./uiComponents.js";
import { sectionsOf } from "./translationDialog.js";
import { savePromptToLibrary } from "../services/promptLibrary.js";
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
    let loading = null;
    let errorBox = null;
    let columns = null;
    let englishContent = null;
    let chineseContent = null;
    let titleElement = null;
    let handlers = {};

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

    const render = (job) => {
        currentJob = job;
        if (!job) return;
        const active = job.status === "queued" || job.status === "running";
        const done = job.status === "done";
        loading.hidden = !active;
        columns.hidden = !done;
        errorBox.hidden = active || done;
        if (done) {
            renderCaptionSections(englishContent, job.english);
            renderCaptionSections(chineseContent, job.chinese);
            englishContent.scrollTop = 0;
            chineseContent.scrollTop = 0;
        }
        if (!active && !done) {
            errorBox.textContent = job.error || (job.status === "cancelled" ? "已取消" : "生成失敗");
        }
        if (libraryButton) {
            libraryButton.disabled = !done || !job.english;
        }
        updateActionButton();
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

            loading = document.createElement("div");
            loading.className = "pa-caption-loading";
            const spinner = document.createElement("div");
            spinner.className = "pa-caption-spinner";
            for (let i = 0; i < 5; i++) spinner.appendChild(document.createElement("span"));
            const loadingText = document.createElement("div");
            loadingText.textContent = "生成中…";
            loading.append(spinner, loadingText);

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

            body.append(loading, errorBox, columns);
            content.appendChild(body);
        },
    });

    if (!modal) return null;
    overlay = modal.previousElementSibling?.classList.contains("settings-modal-overlay")
        ? modal.previousElementSibling
        : null;
    titleElement = modal.querySelector(".p-dialog-title");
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
