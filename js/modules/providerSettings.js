/**
 * Provider 設定（LLM / VLM 來源）
 *
 * 卡片只管理連線；模型由下方三個功能的 Provider / Model 選單決定。
 */

import { APIService } from "../services/api.js";
import { logger } from "../utils/logger.js";
import { createComfySelect } from "./comfySelect.js";

const PRESET_SERVICE_IDS = new Set(["ollama"]);
const SERVICE_TYPES = [
    { value: "ollama", label: "Ollama" },
    { value: "openai_compatible", label: "OpenAI 相容" },
];

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

async function apiJson(path, options = {}) {
    const response = await fetch(APIService.getApiUrl(path), options);
    let data = {};
    try {
        data = await response.json();
    } catch {
        data = {};
    }
    if (!response.ok || data.success === false) {
        throw new Error(data.error || `HTTP ${response.status}`);
    }
    return data;
}

function injectStyle() {
    if (document.getElementById("pa-provider-manager-style")) return;
    const style = document.createElement("style");
    style.id = "pa-provider-manager-style";
    style.textContent = `
[data-setting-id="PromptAssistant.ProviderSetup"] > div {
    display: flex;
    flex-direction: column;
    align-items: stretch;
}
[data-setting-id="PromptAssistant.ProviderSetup"] > div > div:last-child {
    justify-content: flex-start;
}
[data-setting-id="PromptAssistant.ProviderSetup"] > div > div:last-child > div {
    flex: 1 1 auto;
    min-width: 0;
}
.pa-pm-status.error { color: var(--p-red-400); }
.pa-pm-status.ok { color: var(--p-green-400); }
`;
    document.head.appendChild(style);
}

async function upsertProvider(service, { name, baseUrl, apiKey, type }) {
    if (!name) throw new Error("名稱不可空白");
    if (!service.id) {
        const created = await apiJson("/services", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                type,
                name,
                base_url: baseUrl,
                api_key: apiKey,
                description: "",
            }),
        });
        service.id = created.service_id;
        return { serviceId: service.id, created: true };
    }
    const payload = {
        name,
        base_url: baseUrl,
        description: service.description || "",
    };
    if (apiKey) payload.api_key = apiKey;
    await apiJson(`/services/${encodeURIComponent(service.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    return { serviceId: service.id, created: false };
}

export function createProviderSettingsWidget() {
    injectStyle();
    const root = el("div", "flex flex-col gap-3 w-full");
    const state = { services: [], draft: null, loading: true };

    async function load() {
        state.loading = true;
        try {
            const data = await apiJson("/services");
            state.services = (data.services || []).filter(
                (service) => service && ["ollama", "openai_compatible"].includes(service.type),
            );
        } catch (error) {
            state.services = [];
            logger.error(`[PromptAssistant] Provider 設定載入失敗: ${error.message}`);
        } finally {
            state.loading = false;
            render();
        }
    }

    function notify() {
        window.dispatchEvent(new CustomEvent("pa-config-updated"));
    }

    function renderCard(service, index) {
        const card = el("div", "rounded-lg border border-border p-3 flex flex-col gap-2");
        const isPreset = PRESET_SERVICE_IDS.has(service.id);
        const head = el("div", "flex items-center gap-2");
        const headName = el("span", null, service.name || service.id || "新 Provider");
        head.appendChild(headName);
        if (service.id) {
            head.appendChild(el("span", "text-xs opacity-60", isPreset ? "預設" : "自訂"));
        }
        card.appendChild(head);

        const grid = el("div", "grid grid-cols-2 gap-2");
        const field = (labelText, input) => {
            const wrap = el("div", "flex flex-col gap-1 min-w-0");
            wrap.appendChild(el("span", "text-xs opacity-60", labelText));
            wrap.appendChild(input);
            return wrap;
        };

        const nameInput = document.createElement("input");
        nameInput.className = "rounded-lg bg-secondary text-foreground h-8 w-full border-none px-2 text-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none";
        nameInput.type = "text";
        nameInput.value = service.name || "";
        nameInput.placeholder = "顯示名稱";

        const typeSelect = createComfySelect({ ariaLabel: "Provider 型別", fullWidth: true });
        typeSelect.setOptions(
            SERVICE_TYPES.map((type) => ({ value: type.value, text: type.label })),
            service.type || "openai_compatible",
        );
        typeSelect.setDisabled(Boolean(service.id));

        const urlInput = document.createElement("input");
        urlInput.className = "rounded-lg bg-secondary text-foreground h-8 w-full border-none px-2 text-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none";
        urlInput.type = "url";
        urlInput.value = service.base_url || "";
        urlInput.placeholder = service.type === "ollama" ? "http://172.17.0.1:11434/" : "https://api.example.com/v1";

        const keyInput = document.createElement("input");
        keyInput.className = "rounded-lg bg-secondary text-foreground h-8 w-full border-none px-2 text-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none";
        keyInput.type = "password";
        keyInput.value = service.id ? "" : service.api_key || "";
        keyInput.placeholder = service.has_api_key ? "已設定（留空不變）" : "API Key";
        keyInput.autocomplete = "off";

        grid.append(
            field("名稱", nameInput),
            field("型別", typeSelect.element),
            field("Base URL", urlInput),
            field("API Key", keyInput),
        );
        card.appendChild(grid);

        const status = el("div", "pa-pm-status text-xs opacity-80");
        const actions = el("div", "flex items-center gap-2 flex-wrap");
        const saveButton = el("button", "relative inline-flex cursor-pointer touch-manipulation appearance-none items-center justify-center gap-2 border-none font-inter font-medium whitespace-nowrap transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 h-8 rounded-lg p-2 text-xs bg-primary text-foreground hover:bg-primary/90", "儲存");
        saveButton.type = "button";
        const deleteButton = el("button", "relative inline-flex cursor-pointer touch-manipulation appearance-none items-center justify-center gap-2 border-none font-inter font-medium whitespace-nowrap transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 h-8 rounded-lg p-2 text-xs bg-destructive text-foreground hover:bg-destructive/90", "刪除");
        deleteButton.type = "button";
        deleteButton.disabled = !service.id || isPreset;
        if (isPreset) deleteButton.title = "預設服務不可刪除";
        actions.append(saveButton, deleteButton, status);
        card.appendChild(actions);

        saveButton.addEventListener("click", async () => {
            if (saveButton.disabled) return;
            saveButton.disabled = true;
            status.className = "pa-pm-status text-xs opacity-80";
            status.textContent = "儲存中…";
            try {
                const { created } = await upsertProvider(service, {
                    name: nameInput.value.trim(),
                    baseUrl: urlInput.value.trim(),
                    apiKey: keyInput.value,
                    type: typeSelect.getValue(),
                });
                state.draft = null;
                status.className = "pa-pm-status text-xs opacity-80 ok";
                status.textContent = created ? "已建立" : "已儲存";
                notify();
                await load();
            } catch (error) {
                status.className = "pa-pm-status text-xs opacity-80 error";
                status.textContent = `儲存失敗：${error.message}`;
                saveButton.disabled = false;
            }
        });

        deleteButton.addEventListener("click", async () => {
            if (!service.id || isPreset) return;
            if (!window.confirm(`刪除 Provider「${service.name || service.id}」？`)) return;
            deleteButton.disabled = true;
            status.textContent = "刪除中…";
            try {
                await apiJson(`/services/${encodeURIComponent(service.id)}`, { method: "DELETE" });
                notify();
                await load();
            } catch (error) {
                status.className = "pa-pm-status text-xs opacity-80 error";
                status.textContent = `刪除失敗：${error.message}`;
                deleteButton.disabled = false;
            }
        });

        return card;
    }

    function render() {
        root.innerHTML = "";
        if (state.loading) {
            root.appendChild(el("div", "text-xs opacity-80", "載入 Provider…"));
            return;
        }
        root.appendChild(el("div", "text-xs opacity-70", "卡片只管理連線；實際使用的 Provider / Model 請選下方各功能。"));
        for (const [index, service] of state.services.entries()) {
            root.appendChild(renderCard(service, index));
        }
        if (state.draft) {
            root.appendChild(
                renderCard(
                    {
                        id: "",
                        type: state.draft.type,
                        name: state.draft.name,
                        base_url: "",
                        api_key: "",
                        llm_models: [],
                        vlm_models: [],
                    },
                    state.services.length,
                ),
            );
        }
        const actions = el("div", "flex items-center gap-2 flex-wrap");
        const add = el("button", "relative inline-flex cursor-pointer touch-manipulation appearance-none items-center justify-center gap-2 border-none font-inter font-medium whitespace-nowrap transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 h-8 rounded-lg p-2 text-xs bg-primary text-foreground hover:bg-primary/90", "新增 Provider");
        add.type = "button";
        add.addEventListener("click", () => {
            state.draft = { type: "openai_compatible", name: "新 Provider" };
            render();
        });
        actions.appendChild(add);
        root.appendChild(actions);
    }

    load();
    return root;
}
