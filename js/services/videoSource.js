import { app } from "../../../../scripts/app.js";
import { api } from "../../../../scripts/api.js";

function extractVideoFile(node) {
    if (!node) return null;
    let filename = null;
    let subfolder = "";
    let type = "input";
    let forceRate = 0;

    const isLoadVideoNode = node.type?.includes("VHS_LoadVideo");

    if (node.serialize) {
        const serialized = node.serialize();
        if (serialized?.widgets_values?.length > 0) {
            filename = serialized.widgets_values[0];
        }
    }

    if (!filename && node.widgets?.length > 0) {
        for (const widget of node.widgets) {
            if (widget.value && typeof widget.value === "string" && widget.value.length > 0) {
                filename = widget.value;
                break;
            }
        }
    }

    if (!filename && node.properties) {
        filename = node.properties.video || node.properties.filename || node.properties.upload;
    }

    if (node.widgets) {
        const forceRateWidget = node.widgets.find((widget) => widget.name === "force_rate");
        if (forceRateWidget && forceRateWidget.value != null) {
            forceRate = parseFloat(forceRateWidget.value);
        }
    }

    if (filename) {
        return { filename, subfolder, type, forceRate, fromLoadNode: isLoadVideoNode };
    }
    return null;
}

function findVideoSource(currentNode, visited = new Set()) {
    if (!currentNode || visited.has(currentNode.id)) return null;
    visited.add(currentNode.id);

    const videoFile = extractVideoFile(currentNode);
    if (videoFile) return videoFile;

    if (currentNode.inputs) {
        for (const input of currentNode.inputs) {
            if (input.link) {
                const link = app.graph.links[input.link];
                if (link) {
                    const sourceNode = app.graph.getNodeById(link.origin_id);
                    const result = findVideoSource(sourceNode, visited);
                    if (result) return result;
                }
            }
        }
    }
    return null;
}

function isVideoFileNode(node) {
    const typeName = String(node?.type || "");
    return /load.*video|video.*load|vhs/i.test(typeName) && !/caption/i.test(typeName);
}

export async function findConnectedVideo(node) {
    const ownFile = isVideoFileNode(node) ? extractVideoFile(node) : null;
    if (ownFile) {
        const params = new URLSearchParams(ownFile);
        return {
            ...ownFile,
            url: api.apiURL("/view?" + params.toString()),
        };
    }

    const videoInput = node.inputs?.find((input) => input.name === "影片" || input.type === "VIDEO");
    if (videoInput?.link) {
        const link = app.graph.links[videoInput.link];
        if (link) {
            const originNode = app.graph.getNodeById(link.origin_id);
            const videoFile = findVideoSource(originNode);
            if (videoFile) {
                const params = new URLSearchParams(videoFile);
                return {
                    ...videoFile,
                    url: api.apiURL("/view?" + params.toString()),
                };
            }
        }
    }

    const imageInput = node.inputs?.find((input) => input.name === "影像序列" || input.type === "IMAGE");
    if (imageInput?.link) {
        const link = app.graph.links[imageInput.link];
        if (link) {
            const originNode = app.graph.getNodeById(link.origin_id);
            const videoFile = findVideoSource(originNode);
            if (videoFile) {
                const params = new URLSearchParams(videoFile);
                return {
                    ...videoFile,
                    url: api.apiURL("/view?" + params.toString()),
                };
            }
            return {
                type: "image_sequence",
                error: "檢測到影像序列輸入，但無法追溯到原始影片檔案。請確保影像序列來自影片載入節點（如 VHS Load Video）。"
            };
        }
    }

    return null;
}

export function videoSourceKey(video) {
    if (!video || video.error) return "";
    return [
        "video",
        video.type || "input",
        video.subfolder || "",
        video.filename || "",
        Number(video.forceRate || 0),
    ].join(":");
}
