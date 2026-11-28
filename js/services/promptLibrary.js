import { APIService } from "./api.js";

export async function savePromptToLibrary({
    prompt,
    chinese = "",
    title = "",
    summary = "",
    type = "image",
    analysisMode = "full",
} = {}) {
    let llmConfig = {};
    try {
        const response = await fetch(APIService.getApiUrl('/config/llm'));
        if (response.ok) llmConfig = await response.json();
    } catch {
        llmConfig = {};
    }

    const provider = llmConfig.provider === 'ollama' ? 'ollama' : 'openai';
    const response = await fetch('/prompt-chat/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            type,
            title,
            english_prompt: prompt,
            chinese_translation: chinese,
            summary,
            analysis_mode: analysisMode,
            tags: [],
            vector: true,
            workflow_id: '',
            workflow_hash_input: '',
            workflow_json: '',
            asset: null,
            llm: {
                provider,
                base_url: llmConfig.base_url || '',
                api_key: llmConfig.api_key || '',
                model: llmConfig.model || '',
            },
            embedding_base_url: provider === 'ollama' ? (llmConfig.base_url || '') : '',
            embedding_model: 'bge-m3:latest',
        }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) {
        throw new Error(data.error || `HTTP ${response.status}`);
    }
    return data;
}
