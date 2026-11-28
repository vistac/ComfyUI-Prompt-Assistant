/**
 * PromptChat query prompt 的可移植副本。
 * 來源：ComfyUI-PromptChat/web/prompt_chat.js
 * 目的：PA 先沿用同一套 query prompt，之後可整包搬回 PromptChat。
 */

import { app } from "../../../../scripts/app.js";

export const MODES = {
    qwen_t2i: {
        label: "Qwen Image 2.1 T2I",
        rules: "這是 Qwen Image 2.1 文生圖。用中文和使用者討論，最終可輸出繁體中文或英文 prompt；身份、構圖、光線、服裝、畫質要明確；不要假設使用者要英文。",
    },
    qwen_edit: {
        label: "Qwen Image 2.1 Image Edit",
        rules: "這是 Qwen Image 2.1 圖像編輯。保留來源圖片身份與構圖，只改使用者指定的區域或屬性；不要重畫整張圖。",
    },
    h3_r2v: {
        label: "MiniMax H3 R2V",
        rules: "這是 MiniMax H3 參考轉影片。身份只來自 <Picture>，動作來自 <Video>，聲音來自 <Audio>；不要更改 tag 編號或次序；不要重現影片人物身份。",
    },
    h3_i2v: {
        label: "MiniMax H3 I2V",
        rules: "這是 MiniMax H3 圖片轉影片。第一幀是硬錨點，不可改變人物、構圖與起始姿勢；只描述後續動作、鏡頭與聲音。",
    },
    h3_t2v: {
        label: "MiniMax H3 T2V",
        rules: "這是 MiniMax H3 文生影片。描述動作、鏡頭、時間、光線與聲音；不要假設有參考圖。",
    },
    unknown: {
        label: "未知工作模式",
        rules: "先依目前工作流節點與 prompt 判斷模式；不要假設模型能力。",
    },
};

export const PROMPT_FORMATS = {
    image: {
        label: "生圖",
        rules: [
            "最終 prompt 必須是單一英文段落，不要使用標題、編號、時間碼、Shot、音效或轉場。",
            "內容順序固定：主體與身份 → 動作／姿勢 → 服裝與配件 → 環境 → 構圖／鏡頭 → 光線 → 風格與畫質 → 限制。",
            "只保留會影響靜態畫面的資訊；不要加入時間軸、鏡頭運動或聲音。",
        ].join("\n"),
    },
    image_edit: {
        label: "圖像編輯",
        rules: [
            "最終 prompt 必須以 `Edit <Picture 1>.` 開頭，使用單一英文段落。",
            "先寫必須保留的身份、構圖、姿勢與服裝，再寫唯一要修改的項目。",
            "不要重畫整張圖，不要加入時間碼、Shot、音效或轉場。",
        ].join("\n"),
    },
    video: {
        label: "生影",
        rules: [
            "最終 prompt 必須嚴格使用以下英文區塊格式，不要改成單一段落：",
            "subject_definitions:\n<Subject 1> ...",
            "summary:\n...",
            "retention_analysis:\n...",
            "detailed_description:\n[Shot 1] ...\n00:00-00:03.200：...\n00:03.200-00:06.500：...",
            "overall_soundscape:\n...",
            "non_diegetic_music:\n...",
            "constraints:\n...",
            "時間碼、Shot 編號、鏡頭運動、轉場、聲音與否定限制不可省略。",
        ].join("\n"),
    },
    unknown: {
        label: "通用",
        rules: "先判斷是生圖或生影；生圖使用單一英文段落，生影使用時間軸與 Shot 格式。不要輸出無關欄位。",
    },
};

export function promptFormatForMode(mode) {
    if (mode === "qwen_edit") return PROMPT_FORMATS.image_edit;
    if (mode === "qwen_t2i") return PROMPT_FORMATS.image;
    if (mode === "h3_r2v" || mode === "h3_i2v" || mode === "h3_t2v") return PROMPT_FORMATS.video;
    return PROMPT_FORMATS.unknown;
}

function graphNodes(graph) {
    return graph?.nodes ?? graph?._nodes ?? [];
}

function walkGraph(graph, path = []) {
    const result = [];
    for (const node of graphNodes(graph)) {
        const nodePath = [...path, String(node.id)];
        result.push({ node, path: nodePath });
        if (node.subgraph) result.push(...walkGraph(node.subgraph, nodePath));
    }
    return result;
}

export function detectMode() {
    let qwen = false;
    let qwenEdit = false;
    let h3r2v = false;
    let h3i2v = false;
    let h3t2v = false;
    for (const { node } of walkGraph(app.graph)) {
        if (node.type === "TextEncodeQwenImage21") qwen = true;
        if (String(node.type).includes("TextEncodeQwenImageEdit")) qwenEdit = true;
        if (node.type === "MiniMaxH3ReferenceToVideo") h3r2v = true;
        if (node.type === "MiniMaxH3ImageToVideo") {
            const first = (node.inputs ?? []).find((input) => input.name === "first_frame");
            const last = (node.inputs ?? []).find((input) => input.name === "last_frame");
            if (first?.link || last?.link) h3i2v = true;
            else h3t2v = true;
        }
    }
    if (h3r2v) return "h3_r2v";
    if (h3i2v) return "h3_i2v";
    if (h3t2v) return "h3_t2v";
    if (qwenEdit) return "qwen_edit";
    if (qwen) return "qwen_t2i";
    return "unknown";
}

export function modeInfo(mode) {
    return MODES[mode] ?? MODES.unknown;
}

export function systemPrompt(context) {
    const info = modeInfo(context.mode);
    const target = context.target?.label ?? "未指定";
    return [
        "你是 ComfyUI 的提示詞對話助手。用繁體中文和使用者討論，只有在使用者要求時才輸出可直接使用的 prompt。",
        `目前工作模式：${info.label}`,
        info.rules,
        `目前目標欄位：${target}`,
        context.lastPrompt ? `目前 prompt：\n${context.lastPrompt}` : "目前 prompt：空白",
        context.conditions ? `目前條件列：\n${context.conditions}` : "",
        `若輸出可直接使用的最終 prompt，必須嚴格遵守以下 ${promptFormatForMode(context.mode).label} 格式：`,
        promptFormatForMode(context.mode).rules,
        "當你提供最終可輸出格式時，請同時輸出兩個標記區塊：\n[ENGLISH PROMPT]\n英文 prompt\n[CHINESE ANALYSIS]\n【角色】...",
        "最終 prompt 只能輸出一次；不要附加舊版本、先前版本、草稿、第二份 prompt 或重複段落。",
        "不要擅自把條件列覆蓋到 prompt；先討論，使用者確認要輸出最終格式時再輸出。",
        "當需要確認時，請說「是否輸出最終格式」，不要使用「套用」這個詞。",
    ].filter(Boolean).join("\n\n");
}

export function extractionPrompt(context, { taiwan = true } = {}) {
    const info = modeInfo(context.mode);
    const lines = [
        "你是影像提示詞的無損結構化轉寫器，不是摘要器。",
        `目前工作模式：${info.label}`,
        "把使用者提供的 prompt 轉成繁體中文條件列，只輸出條件列，不要解釋，不要加客套話。",
        "禁止摘要、合併、省略、抽象化或改寫。保留所有時間碼、秒數、比例、幀數、鏡頭運動、轉場、聲音、否定詞、專有名詞與參數。",
        "原文有時間碼就照抄時間碼；有 Shot/Scene 就保留編號與順序；有英文 tag 或專有名詞就保留英文。",
        "格式使用：【角色】【時間軸】【鏡頭】【光線】【服裝】【聲音】【畫質】【限制/否定】。",
        "時間軸請逐段列出，例如：00:00-00:03.200：...；不要只寫「十秒」或「三個場景」。",
        "輸出長度可以與原文相近，資訊量不得少於原文；不要新增原文沒有的內容。",
    ];
    if (taiwan) {
        lines.push("請使用台灣繁體中文與台灣自然用語，不要使用簡體中文或中國大陸用詞。");
    }
    return lines.join("\n");
}

export function translationSystemPrompt(context) {
    return [
        "你是提示詞翻譯器。",
        `目前工作模式：${modeInfo(context.mode).label}`,
        "把使用者提供的中文提示詞條件翻成可直接使用的英文 prompt。",
        "禁止摘要、合併、省略或抽象化。保留所有時間碼、秒數、鏡頭運動、轉場、聲音、否定、角色、構圖、光線、服裝與畫質要求。",
        `最終英文 prompt 必須嚴格遵守以下 ${promptFormatForMode(context.mode).label} 格式：`,
        promptFormatForMode(context.mode).rules,
        "只輸出英文 prompt，不要解釋，不要加 code fence。",
    ].join("\n");
}

export function extractPromptText(content) {
    const text = String(content ?? "").trim();
    const blocks = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)];
    if (blocks.length) {
        const positive = blocks.find((match) => {
            const before = text.slice(Math.max(0, match.index - 300), match.index);
            return /positive|正向|prompt/i.test(before) && !/negative|負向/i.test(before);
        });
        return (positive?.[1] ?? blocks[0][1]).trim();
    }
    return text;
}

export function trimStructuredPrompt(text) {
    const value = String(text ?? "").trim();
    const start = value.search(/(?:^|\n)subject_definitions:\s*/i);
    if (start === -1) return value;
    const rest = value.slice(start + (value[start] === "\n" ? 1 : 0));
    const constraints = rest.search(/(?:^|\n)constraints:\s*/i);
    if (constraints !== -1) {
        const after = rest.slice(constraints);
        const end = after.search(/\n\s*\n/);
        return (end === -1 ? rest : rest.slice(0, constraints + end)).trim();
    }
    const second = rest.slice(1).search(/(?:^|\n)subject_definitions:\s*/i);
    return (second === -1 ? rest : rest.slice(0, second + 1)).trim();
}

export function parseLastReply(content) {
    const text = String(content ?? "").trim();
    const englishMatch = text.match(/\[ENGLISH PROMPT\]/i);
    const chineseMatch = text.match(/\[CHINESE ANALYSIS\]/i);
    let english = "";
    let chinese = "";

    if (englishMatch) {
        const start = (englishMatch.index ?? 0) + englishMatch[0].length;
        const end = chineseMatch && (chineseMatch.index ?? 0) > start
            ? chineseMatch.index
            : text.length;
        english = extractPromptText(text.slice(start, end));
    }
    if (chineseMatch) {
        chinese = text
            .slice((chineseMatch.index ?? 0) + chineseMatch[0].length)
            .replace(/```[^\n]*\n?/g, "")
            .replace(/```/g, "")
            .trim();
    }
    if (!english) english = extractPromptText(text);
    return { english: trimStructuredPrompt(english), chinese };
}

export function optimizationSystemPrompt(context) {
    const target = context.target?.label ?? "未指定";
    return [
        "你是 ComfyUI 的提示詞優化助手。用繁體中文和使用者討論，最終輸出可直接使用的格式化英文 prompt。",
        "英文 prompt 必須嚴格使用以下 section 格式，所有 section 都要保留，不要改成單一段落：",
        "subject_definitions:\n...",
        "summary:\n...",
        "retention_analysis:\n...",
        "detailed_description:\nSubject: ...\nIdentity: ...\nState: ...\nMotion: ...\nTransitions: ...\nLighting: ...\nQuality: ...\nNegative: ...\nBody: ...\nSound: ...\nCamera: ...\nReference: ...",
        "overall_soundscape:\n...",
        "non_diegetic_music:\n...",
        "constraints:\n...",
        "靜態圖片不適用的欄位填 None；不要捏造人物、動作、聲音或劇情。",
        "保留原始提示詞的主體、構圖、光線、服裝、畫質與否定限制；空白或很短的原文也要依目前工作流與模式合理補全。",
        `目前目標欄位：${target}`,
        context.lastPrompt ? `目前 prompt：\n${context.lastPrompt}` : "目前 prompt：空白",
        context.conditions ? `目前條件列：\n${context.conditions}` : "",
        "若提供最終格式，必須同時輸出：\n[ENGLISH PROMPT]\n英文 section prompt\n[CHINESE ANALYSIS]\n繁體中文條件列。",
        "英文 prompt 只能輸出一次；不要附加舊版本、草稿或重複段落。",
        "不要詢問是否輸出，直接輸出完整格式。",
    ].filter(Boolean).join("\n\n");
}
