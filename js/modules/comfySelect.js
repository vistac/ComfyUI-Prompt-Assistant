/**
 * ComfyUI 原生風格的單選元件。
 * DOM / class 直接對齊 ComfyUI settings 的 ReKa Select。
 */

const TRIGGER_CLASS =
    "relative inline-flex cursor-pointer items-center rounded-lg border-[2.5px] border-solid " +
    "bg-secondary text-foreground transition-all duration-200 ease-in-out outline-none " +
    "select-none hover:bg-accent disabled:cursor-default disabled:opacity-30 " +
    "disabled:hover:bg-secondary h-10 border-transparent focus-visible:border-border";

const PANEL_CLASS =
    "z-3000 overflow-hidden rounded-lg p-2 bg-background text-foreground " +
    "border border-solid shadow-md";

const OPTION_CLASS =
    "flex cursor-pointer items-center px-2 outline-none hover:bg-accent relative w-full " +
    "justify-between gap-3 rounded-sm py-3 text-sm select-none focus:bg-accent " +
    "data-[state=checked]:bg-muted data-[state=checked]:hover:bg-muted";

let selectId = 0;

export function createComfySelect({ ariaLabel = "", fullWidth = false } = {}) {
    const id = `pa-comfy-select-${++selectId}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `${TRIGGER_CLASS}${fullWidth ? " w-full" : ""}`;
    button.setAttribute("role", "combobox");
    button.setAttribute("aria-label", ariaLabel || "Single-select dropdown");
    button.setAttribute("aria-controls", `${id}-content`);
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-autocomplete", "none");
    button.dataset.state = "closed";

    const labelWrap = document.createElement("div");
    labelWrap.className = "flex flex-1 items-center gap-2 overflow-hidden py-2 pl-2 text-sm";
    const label = document.createElement("span");
    label.className = "truncate";
    label.style.pointerEvents = "none";
    labelWrap.appendChild(label);

    const chevronWrap = document.createElement("div");
    chevronWrap.className = "flex shrink-0 cursor-pointer items-center justify-center pl-3";
    const chevron = document.createElement("i");
    chevron.className = "icon-[lucide--chevron-down] text-muted-foreground";
    chevronWrap.appendChild(chevron);

    button.append(labelWrap, chevronWrap);

    let options = [];
    let value = "";
    let emptyText = "尚無可用選項";
    let disabled = false;
    let panel = null;
    let changeHandler = null;

    const selectedOption = () => options.find((option) => option.value === value);

    const updateLabel = () => {
        const option = selectedOption();
        label.textContent = option ? option.text : emptyText;
    };

    const close = () => {
        if (!panel) return;
        panel.remove();
        panel = null;
        button.setAttribute("aria-expanded", "false");
        button.dataset.state = "closed";
        document.removeEventListener("pointerdown", onOutside, true);
        document.removeEventListener("keydown", onKeydown, true);
        window.removeEventListener("resize", close);
        window.removeEventListener("scroll", close, true);
    };

    const onOutside = (event) => {
        if (!panel) return;
        if (button.contains(event.target) || panel.contains(event.target)) return;
        close();
    };

    const onKeydown = (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            close();
        }
    };

    const choose = (option) => {
        value = option.value;
        updateLabel();
        close();
        changeHandler?.(value);
    };

    const open = () => {
        if (disabled || panel) return;
        if (!options.length) return;

        panel = document.createElement("div");
        panel.id = `${id}-content`;
        panel.className = PANEL_CLASS;
        panel.setAttribute("role", "listbox");
        panel.dataset.state = "open";
        panel.style.inset = "auto";
        panel.style.margin = "0";
        panel.style.zIndex = "3000";
        panel.style.pointerEvents = "auto";

        for (const option of options) {
            const item = document.createElement("div");
            item.className = OPTION_CLASS;
            item.setAttribute("role", "option");
            item.setAttribute("aria-selected", option.value === value ? "true" : "false");
            item.dataset.state = option.value === value ? "checked" : "unchecked";

            const text = document.createElement("span");
            text.className = "truncate";
            text.textContent = option.text;
            item.appendChild(text);

            if (option.value === value) {
                const checkWrap = document.createElement("span");
                checkWrap.className = "flex shrink-0 items-center justify-center";
                checkWrap.setAttribute("aria-hidden", "true");
                const check = document.createElement("i");
                check.className = "icon-[lucide--check] text-foreground";
                checkWrap.appendChild(check);
                item.appendChild(checkWrap);
            }

            item.addEventListener("click", (event) => {
                event.stopPropagation();
                choose(option);
            });
            panel.appendChild(item);
        }

        panel.style.visibility = "hidden";
        panel.style.maxHeight = `calc(100vh - 16px)`;
        panel.style.overflowY = "auto";
        const host = button.closest('[role="dialog"]') || document.body;
        const hostRect = host === document.body
            ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
            : host.getBoundingClientRect();
        panel.style.position = host === document.body ? "fixed" : "absolute";
        host.appendChild(panel);

        const positionPanel = () => {
            if (!panel) return;
            const rect = button.getBoundingClientRect();
            const margin = 8;
            const panelWidth = panel.offsetWidth;
            const panelHeight = panel.offsetHeight;

            panel.style.minWidth = `${rect.width}px`;
            const left = Math.max(
                hostRect.left + margin,
                Math.min(rect.left, hostRect.right - margin - panelWidth),
            );
            panel.style.left = `${left - hostRect.left}px`;

            const spaceBelow = hostRect.bottom - rect.bottom - margin;
            const spaceAbove = rect.top - hostRect.top - margin;
            let top = rect.bottom + 4;
            if (panelHeight > spaceBelow && spaceAbove > spaceBelow) {
                top = Math.max(hostRect.top + margin, rect.top - panelHeight - 4);
            }
            panel.style.top = `${top - hostRect.top}px`;
            panel.style.visibility = "";
        };
        requestAnimationFrame(positionPanel);

        button.setAttribute("aria-expanded", "true");
        button.dataset.state = "open";

        document.addEventListener("pointerdown", onOutside, true);
        document.addEventListener("keydown", onKeydown, true);
        window.addEventListener("resize", close);
        window.addEventListener("scroll", close, true);
    };

    button.addEventListener("click", () => {
        if (panel) close();
        else open();
    });

    return {
        element: button,
        button,
        setOptions(nextOptions, selectedValue = "", nextEmptyText = emptyText) {
            options = nextOptions.map((option) => ({ ...option }));
            emptyText = nextEmptyText;
            if (options.some((option) => option.value === selectedValue)) {
                value = selectedValue;
            } else {
                value = options[0]?.value || "";
            }
            updateLabel();
            if (panel) {
                close();
                open();
            }
        },
        setValue(nextValue) {
            if (!options.some((option) => option.value === nextValue)) return;
            value = nextValue;
            updateLabel();
        },
        getValue() {
            return value;
        },
        setDisabled(nextDisabled) {
            disabled = Boolean(nextDisabled);
            button.disabled = disabled;
            if (disabled) close();
        },
        onChange(handler) {
            changeHandler = handler;
        },
        close,
    };
}
