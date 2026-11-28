/**
 * 影片抽幀工具節點擴充套件
 * 提供影片手動抽幀、預覽和幀索引生成功能
 */

import { app } from "../../../../scripts/app.js";
import { api } from "../../../../scripts/api.js";
import { createSettingsDialog, createInputGroup, createTooltip, createConfirmPopup } from "../modules/uiComponents.js";
import { APIService } from "../services/api.js";
import { findConnectedVideo, videoSourceKey } from "../services/videoSource.js";

// 引入專用樣式檔案（保留用於影片播放器特定的佈局樣式）
const link = document.createElement("link");
link.rel = "stylesheet";
link.type = "text/css";
link.href = new URL("../css/captionFrame.css", import.meta.url).href;
document.head.appendChild(link);

// 彈窗狀態跟蹤（防止重複開啟）
let isDialogOpen = false;

function manualSelectionStorageKey(videoInfo, fps) {
    return "pa.video.manualSegments:" + videoSourceKey(videoInfo) + ":" + Number(fps || 0);
}

function loadManualSelection(key) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveManualSelection(key, selectedFrames) {
    try {
        const values = Array.from(selectedFrames || []);
        if (!values.length) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(values));
    } catch {
        // localStorage may be unavailable
    }
}

function collectManualSegments(selectedFrames) {
    const ranges = [];
    const singles = [];
    for (const item of selectedFrames || []) {
        if (typeof item === "string" && item.includes("-")) {
            const [start, end] = item.split("-").map(Number);
            if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
                ranges.push({ start, end });
            }
        } else {
            const frame = Number(item);
            if (Number.isFinite(frame)) singles.push(Math.round(frame));
        }
    }
    const filteredSingles = singles.filter(
        (frame) => !ranges.some((range) => frame >= range.start && frame <= range.end)
    );
    const segments = [
        ...ranges,
        ...filteredSingles.map((frame) => ({ start: frame, end: frame })),
    ].sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < segments.length; i++) {
        if (segments[i].start <= segments[i - 1].end) {
            throw new Error("片段不能重疊");
        }
    }
    return segments;
}

app.registerExtension({
    name: "ComfyUI.PromptAssistant.CaptionFrame",

    /**
     * 節點定義註冊前的鉤子
     * @param {Object} nodeType 節點型別定義
     * @param {Object} nodeData 節點資料
     */
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === "VideoCaptionNode") {
            const onNodeCreated = nodeType.prototype.onNodeCreated;

            // --- 重寫節點建立邏輯 ---
            nodeType.prototype.onNodeCreated = function () {
                if (onNodeCreated) {
                    onNodeCreated.apply(this, arguments);
                }

                const node = this;

                // 新增"選取反推幀"按鈕
                // 初始狀態下按鈕可能隱藏，取決於"抽幀策略"
                const btnWidget = this.addWidget("button", "🎬選取反推幀", null, () => {
                    showFrameExtractionModal(node);
                });

                // 儲存原始 computeSize 函式，用於動態隱藏/顯示時的尺寸計算
                const origComputeSize = btnWidget.computeSize?.bind(btnWidget);

                // 確保按鈕始終顯示
                btnWidget.type = "button";
                btnWidget.computeSize = origComputeSize || (() => [0, 26]);
                btnWidget.hidden = false;

                // 僅重繪畫布，不改變節點大小
                app.graph.setDirtyCanvas(true, false);
            };
        }
    }
});

/**
 * 顯示影片抽幀工具彈窗
 * @param {Object} node 目前節點例項
 * @param {Object} options { mode: 'floating', videoInfo, onConfirm }
 */
export async function showFrameExtractionModal(node, options = {}) {
    // 防止重複開啟
    if (isDialogOpen) {
        return;
    }
    isDialogOpen = true;

    const floating = options.mode === "floating";
    // 1. 取得連線的影片資訊
    const videoInfo = options.videoInfo || await findConnectedVideo(node);

    if (!videoInfo) {
        isDialogOpen = false;
        alert("未檢測到有效的影片輸入連線。請確保節點已連線到 Load Video 節點。");
        return;
    }

    if (videoInfo.error) {
        isDialogOpen = false;
        alert(videoInfo.error);
        return;
    }

    // 2. 取得影片後設資料（FPS、時長、總幀數）
    let initialFps = 30;
    let originalDuration = 0;
    let originalTotalFrames = 0;
    try {
        const response = await api.fetchApi(APIService.getDynamicApiBase() + '/video/info', {
            method: "POST",
            body: JSON.stringify({
                filename: videoInfo.filename,
                type: videoInfo.type
            })
        });
        const data = await response.json();
        if (data.success) {
            initialFps = data.fps || 30;
            originalDuration = data.duration || 0;
            originalTotalFrames = data.total_frames || 0;

            // 如果 total_frames 為 0（某些影片格式無法直接讀取幀數），使用 fps * duration 計算
            if (originalTotalFrames === 0 && originalDuration > 0 && initialFps > 0) {
                originalTotalFrames = Math.floor(initialFps * originalDuration);
            }
        }
    } catch (e) {
        console.warn("[PromptAssistant] 取得影片資訊失敗, 將使用預設值:", e);
    }

    // 3. 計算實際使用的FPS（考慮force_rate引數）
    // force_rate > 0 時使用強制FPS，否則使用原始FPS
    const actualFps = (videoInfo.forceRate && videoInfo.forceRate > 0) ? videoInfo.forceRate : initialFps;

    // 4. 計算抽幀後的實際總幀數和持續時間
    // 如果使用了 force_rate，實際幀數 = 原始總幀數 * (force_rate / original_fps)
    let actualTotalFrames = originalTotalFrames;
    let actualDuration = originalDuration;

    // 有效性檢查：確保幀數是有效的正整數
    if (!Number.isFinite(originalTotalFrames) || originalTotalFrames <= 0 || originalTotalFrames > 1e9) {
        // 如果幀數無效，嘗試使用 duration * fps 計算
        if (originalDuration > 0 && initialFps > 0) {
            originalTotalFrames = Math.floor(originalDuration * initialFps);
            actualTotalFrames = originalTotalFrames;
        } else {
            // 最後的兜底值
            originalTotalFrames = 100;
            actualTotalFrames = 100;
        }
        console.warn('[PromptAssistant-CaptionFrame] 幀數無效，使用計算值:', originalTotalFrames);
    }

    if (videoInfo.forceRate && videoInfo.forceRate > 0 && initialFps > 0) {
        actualTotalFrames = Math.floor(originalTotalFrames * (videoInfo.forceRate / initialFps));
        actualDuration = actualTotalFrames / actualFps;
    }

    // 確保至少有1幀
    if (actualTotalFrames <= 0) {
        actualTotalFrames = 1;
    }

    /*
    console.log('[PromptAssistant-CaptionFrame] 影片後設資料:', {
        originalFps: initialFps,
        originalDuration,
        originalTotalFrames,
        forceRate: videoInfo.forceRate,
        actualFps,
        actualTotalFrames,
        actualDuration
    });
    */

    // 狀態容器，用於在 renderContent 和 onSave 之間共享資料
    const state = {
        fps: actualFps,
        originalFps: initialFps,  // 儲存原始FPS用於計算
        forceRate: videoInfo.forceRate || 0,  // 儲存 force_rate 用於幀提取
        totalFrames: actualTotalFrames,  // 實際總幀數
        duration: actualDuration,  // 實際持續時間
        selectedFrames: new Set(),
        activeRange: null,
        rangeStart: null,
        // 幀索引驅動相關狀態
        currentFrameIndex: 0,  // 目前幀索引
        isLoading: false,  // 幀載入中標誌
        frameCache: new Map(),  // 幀快取 (frameIndex -> base64)
        filename: videoInfo.filename,  // 影片檔名
        widgets: {
            // 使用後端定義的英文 widget 名稱
            manualIndex: node.widgets.find(w => w.name === "manual_indices"),
            strategy: node.widgets.find(w => w.name === "sampling_mode")
        }
    };

    if (floating) {
        state.manualStorageKey = manualSelectionStorageKey(videoInfo, state.fps);
        for (const item of loadManualSelection(state.manualStorageKey)) {
            if (typeof item === "string" && item.includes("-")) {
                const [start, end] = item.split("-").map(Number);
                if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
                    state.selectedFrames.add(`${start}-${end}`);
                }
            } else {
                const frame = Number(item);
                if (Number.isFinite(frame)) state.selectedFrames.add(Math.round(frame));
            }
        }
    } else if (state.widgets.manualIndex?.value) {
        state.widgets.manualIndex.value.split(',').forEach(p => {
            p = p.trim();
            if (!p) return;
            if (p.includes('-')) state.selectedFrames.add(p);
            else {
                const n = parseInt(p);
                if (!isNaN(n)) state.selectedFrames.add(n);
            }
        });
    }

    // 3. 建立通用設定彈窗
    createSettingsDialog({
        title: floating ? '🎬 選取影生文片段' : '🎬 影片手動抽幀工具',
        saveButtonText: floating ? '確認片段' : '確認應用',
        cancelButtonText: '取消',
        saveButtonIcon: 'pi-check',
        saveButtonClassName: 'caption-frame-confirm-btn',
        hideCancelButton: true,
        disableBackdropAndCloseOnClickOutside: true, // 不需要模態遮罩層，允許互動
        dialogClassName: 'caption-frame-dialog', // 自訂類名

        // 取消回撥（跳過二次確認，直接關閉）
        onCancel: () => { },

        // 渲染彈窗內容
        renderContent: (contentContainer, header) => {
            // 注意：具體的 flex 佈局和高度控制現在主要由 CSS 處理 (.caption-frame-dialog .p-dialog-content)

            // 構建介面
            renderVideoInterface(contentContainer, state, videoInfo, header);
        },

        // 儲存回撥
        onSave: async () => {
            if (floating) {
                const segments = collectManualSegments(state.selectedFrames);
                if (!segments.length) throw new Error("請先標記片段");
                if (options.onConfirm) {
                    await options.onConfirm({
                        segments,
                        fps: state.fps,
                        videoInfo,
                    });
                }
                return;
            }
            const sorted = Array.from(state.selectedFrames).sort((a, b) => {
                const getStart = v => typeof v === 'string' ? parseInt(v.split('-')[0]) : v;
                return getStart(a) - getStart(b);
            });

            if (state.widgets.manualIndex) {
                const newValue = sorted.join(",");
                state.widgets.manualIndex.value = newValue;

                // 觸發 widget callback 確保值同步到節點
                if (state.widgets.manualIndex.callback) {
                    state.widgets.manualIndex.callback(newValue, app.graph, node, state.widgets.manualIndex);
                }

                // [Debug] 輸出儲存的值
                // console.log('[PromptAssistant-CaptionFrame] 儲存幀索引:', newValue);

                // 自動切換策略為手動
                if (state.widgets.strategy) {
                    state.widgets.strategy.value = "Manual (Indices)";

                    // 同樣觸發策略 widget 的 callback
                    if (state.widgets.strategy.callback) {
                        state.widgets.strategy.callback("Manual (Indices)", app.graph, node, state.widgets.strategy);
                    }
                }

                // 標記節點需要重新執行
                node.setDirtyCanvas(true, true);
                app.graph.setDirtyCanvas(true, true);
            }
        },

        // 關閉回撥：清理資源
        onClose: () => {
            isDialogOpen = false;
            if (state.frameCache) {
                state.frameCache.clear();
            }
        }
    });
}

/**
 * 渲染影片操作介面
 * @param {HTMLElement} container 容器元素
 * @param {Object} state 狀態物件
 * @param {Object} videoInfo 影片資訊物件
 */
/**
 * 渲染影片操作介面
 * @param {HTMLElement} container 容器元素
 * @param {Object} state 狀態物件
 * @param {Object} videoInfo 影片資訊物件
 * @param {HTMLElement} [headerElement] 彈窗頭部元素（可選）
 */
function renderVideoInterface(container, state, videoInfo, headerElement) {
    // --- 顯示區域（混合模式：img 用於精確定位，video 用於流暢播放）---
    const frameContainer = document.createElement("div");
    frameContainer.className = "video-container frame-display-container";

    // 建立幀圖片元素（用於精確定位模式）
    const frameImg = document.createElement("img");
    frameImg.id = "caption-frame-display";
    frameImg.className = "frame-display-img";
    frameImg.alt = "影片幀預覽";

    // 建立影片元素（用於流暢播放模式，預設隱藏）
    const videoElement = document.createElement("video");
    videoElement.className = "frame-video-player";
    // 優化緩衝設定
    videoElement.preload = "auto";  // 儘可能多地預載入影片

    // 設定影片源
    if (videoInfo.fromLoadNode && state.fps !== state.originalFps) {
        const params = {
            filename: videoInfo.filename,
            type: videoInfo.type || "input",
            force_rate: state.fps,
            skip_first_frames: 0,
            select_every_nth: 1,
            frame_load_cap: 0,
            timestamp: Date.now()
        };
        videoElement.src = api.apiURL('/vhs/viewvideo?' + new URLSearchParams(params));
    } else {
        videoElement.src = videoInfo.url;
    }

    // 建立載入指示器
    const loadingIndicator = document.createElement("div");
    loadingIndicator.className = "frame-loading-indicator";
    loadingIndicator.innerHTML = '<span class="pi pi-spin pi-spinner"></span>';
    loadingIndicator.style.display = "none";

    // 緩衝狀態事件監聽 - 拖動到未緩衝位置時顯示載入指示器
    videoElement.addEventListener("waiting", () => {
        loadingIndicator.style.display = "flex";
    });
    videoElement.addEventListener("canplay", () => {
        loadingIndicator.style.display = "none";
    });
    videoElement.addEventListener("canplaythrough", () => {
        loadingIndicator.style.display = "none";
    });

    frameContainer.appendChild(frameImg);
    frameContainer.appendChild(videoElement);
    frameContainer.appendChild(loadingIndicator);

    // 初始狀態：顯示影片，隱藏圖片（video 預覽模式）
    frameImg.style.display = "none";
    videoElement.style.display = "block";

    // 切換到圖片模式
    const switchToImageMode = async (frameIndex) => {
        videoElement.style.display = "none";
        frameImg.style.display = "block";
        await loadFrame(frameIndex);
    };

    // 切換到影片播放模式
    const switchToVideoMode = (startFromFrame) => {
        // 同步影片進度到目前幀位置
        const targetTime = startFromFrame / state.fps;
        videoElement.currentTime = targetTime;
        frameImg.style.display = "none";
        videoElement.style.display = "block";
        videoElement.play();
    };

    // --- 幀載入函式 ---
    const loadFrame = async (frameIndex) => {
        if (state.isLoading) return;

        // 邊界檢查
        frameIndex = Math.max(0, Math.min(state.totalFrames - 1, frameIndex));
        state.currentFrameIndex = frameIndex;

        // 檢查快取
        if (state.frameCache.has(frameIndex)) {
            frameImg.src = `data:image/jpeg;base64,${state.frameCache.get(frameIndex)}`;
            updateDisplay();
            return;
        }

        // 顯示載入指示器
        state.isLoading = true;
        loadingIndicator.style.display = "flex";

        try {
            const response = await api.fetchApi(APIService.getDynamicApiBase() + '/video/frame', {
                method: "POST",
                body: JSON.stringify({
                    filename: state.filename,
                    frame_index: frameIndex,
                    force_rate: state.forceRate
                })
            });
            const data = await response.json();

            if (data.success && data.data) {
                // 快取幀資料
                state.frameCache.set(frameIndex, data.data);
                frameImg.src = `data:image/jpeg;base64,${data.data}`;

                // 預載入相鄰幀（提升體驗）
                preloadAdjacentFrames(frameIndex);
            } else {
                console.error("[PromptAssistant-CaptionFrame] 幀載入失敗:", data.error);
            }
        } catch (e) {
            console.error("[PromptAssistant-CaptionFrame] 幀載入異常:", e);
        } finally {
            state.isLoading = false;
            loadingIndicator.style.display = "none";
            updateDisplay();
        }
    };

    // --- 預載入相鄰幀（提升體驗）---
    const preloadAdjacentFrames = async (centerIndex) => {
        const preloadRange = 2; // 預載入前後2幀
        for (let offset = 1; offset <= preloadRange; offset++) {
            const indices = [centerIndex - offset, centerIndex + offset];
            for (const idx of indices) {
                if (idx >= 0 && idx < state.totalFrames && !state.frameCache.has(idx)) {
                    // 非同步預載入，不阻塞
                    api.fetchApi(APIService.getDynamicApiBase() + '/video/frame', {
                        method: "POST",
                        body: JSON.stringify({
                            filename: state.filename,
                            frame_index: idx,
                            force_rate: state.forceRate
                        })
                    }).then(res => res.json()).then(data => {
                        if (data.success && data.data) {
                            state.frameCache.set(idx, data.data);
                        }
                    }).catch(() => { }); // 靜默忽略預載入失敗
                }
            }
        }
    };

    container.appendChild(frameContainer);

    // --- 統一時間軸元件（合併進度條滑塊和標記軌道）---
    const timelineContainer = document.createElement("div");
    timelineContainer.className = "unified-timeline-container";

    // 標記軌道層（底層，用於顯示幀標記）
    const markerTrack = document.createElement("div");
    markerTrack.className = "frame-marker-track";
    timelineContainer.appendChild(markerTrack);

    // 自訂滑塊層（頂層）
    const sliderThumb = document.createElement("div");
    sliderThumb.className = "timeline-slider-thumb";
    timelineContainer.appendChild(sliderThumb);

    container.appendChild(timelineContainer);

    // 拖動時切換到 video 預覽模式（流暢），鬆開後精確載入幀
    let isDraggingSlider = false;

    // 統一的幀索引到百分比轉換函式（確保滑塊和標記使用相同的計算方式）
    const frameToPercent = (frameIndex) => {
        const maxFrame = state.totalFrames - 1;
        if (maxFrame <= 0) return 0;
        return (frameIndex / maxFrame) * 100;
    };

    // 更新滑塊位置的輔助函式
    const updateSliderPosition = (frameIndex) => {
        sliderThumb.style.left = `${frameToPercent(frameIndex)}%`;
    };

    // 根據滑鼠位置計算幀索引
    const getFrameFromMousePosition = (clientX) => {
        const rect = timelineContainer.getBoundingClientRect();
        const offsetX = clientX - rect.left;
        const percent = Math.max(0, Math.min(1, offsetX / rect.width));
        return Math.round(percent * (state.totalFrames - 1));
    };

    // 滑塊拖動事件
    sliderThumb.addEventListener("mousedown", (e) => {
        e.preventDefault();
        isDraggingSlider = true;
        sliderThumb.classList.add("dragging");
        // 切換到 video 預覽模式
        frameImg.style.display = "none";
        videoElement.style.display = "block";
        loadingIndicator.style.display = "none";

        const onMouseMove = (moveEvent) => {
            if (!isDraggingSlider) return;
            const targetFrame = getFrameFromMousePosition(moveEvent.clientX);
            state.currentFrameIndex = targetFrame;
            videoElement.currentTime = targetFrame / state.fps;
            updateSliderPosition(targetFrame);
            updateDisplay();
        };

        const onMouseUp = () => {
            isDraggingSlider = false;
            sliderThumb.classList.remove("dragging");
            document.removeEventListener("mousemove", onMouseMove);
            document.removeEventListener("mouseup", onMouseUp);
        };

        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("mouseup", onMouseUp);
    });

    // 時間軸點選跳轉
    timelineContainer.addEventListener("click", (e) => {
        // 如果點選的是滑塊本身或標記元素，不處理
        if (e.target === sliderThumb || e.target.closest('.frame-marker, .frame-marker-range, .frame-marker-temp')) {
            return;
        }
        const targetFrame = getFrameFromMousePosition(e.clientX);
        state.currentFrameIndex = targetFrame;
        videoElement.currentTime = targetFrame / state.fps;
        updateSliderPosition(targetFrame);
        updateDisplay();
    });

    // --- 控制區域 ---
    const controlsContainer = document.createElement("div");
    controlsContainer.className = "controls-container";
    container.appendChild(controlsContainer);

    const videoTimeDisplay = document.createElement("div");
    videoTimeDisplay.className = "video-time-display";
    videoTimeDisplay.textContent = "00:00.00 / 00:00.00";
    controlsContainer.appendChild(videoTimeDisplay);

    const createComfyIconBtn = (iconClass, title, onClick) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "caption-frame-comfy-icon-btn inline-flex cursor-pointer touch-manipulation appearance-none items-center justify-center gap-2 rounded-md border-none font-inter text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 bg-secondary text-foreground hover:bg-accent";
        btn.title = title;
        btn.setAttribute("aria-label", title);
        const icon = document.createElement("span");
        icon.className = `pi ${iconClass}`;
        btn.appendChild(icon);
        btn.onclick = onClick;
        return { btn, iconSpan: icon };
    };

    const createPlayButton = (onClick) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "caption-frame-play-button";
        btn.title = "播放";
        btn.setAttribute("aria-label", "播放");
        const icon = document.createElement("span");
        icon.className = "pi pi-play";
        btn.appendChild(icon);
        btn.onclick = onClick;
        return { btn, iconSpan: icon };
    };

    // 2. 播放控制按鈕組 (左側)
    const playbackControls = document.createElement("div");
    playbackControls.className = "playback-controls";
    playbackControls.style.marginTop = "0";

    // --- 播放/暫停功能（使用 video 元素流暢播放）---
    let isPlaying = false;
    let animationFrameId = null;

    const backBtn = createComfyIconBtn("pi-angle-double-left", "後退 10 秒", () => seekBy(-10)).btn;
    playbackControls.appendChild(backBtn);

    const playBtnObj = createPlayButton(() => {
        if (isPlaying) {
            stopPlayback();
        } else {
            startPlayback();
        }
    });
    playbackControls.appendChild(playBtnObj.btn);

    const updatePlaybackProgress = () => {
        if (!isPlaying) return;

        const currentTime = videoElement.currentTime;
        const duration = state.duration;

        if (duration > 0) {
            const percent = Math.min(100, (currentTime / duration) * 100);
            sliderThumb.style.left = `${percent}%`;
        }

        const currentFrame = Math.floor(currentTime * state.fps);
        state.currentFrameIndex = Math.max(0, Math.min(state.totalFrames - 1, currentFrame));

        const formatTime = (s) => {
            const m = Math.floor(s / 60);
            const sec = Math.floor(s % 60);
            const ms = Math.floor((s % 1) * 100);
            return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
        };
        if (videoTimeDisplay) videoTimeDisplay.textContent = `${formatTime(currentTime)} / ${formatTime(duration)}`;

        animationFrameId = requestAnimationFrame(updatePlaybackProgress);
    };

    const startPlayback = () => {
        if (isPlaying) return;
        isPlaying = true;
        switchToVideoMode(state.currentFrameIndex);
        animationFrameId = requestAnimationFrame(updatePlaybackProgress);
        if (playBtnObj.iconSpan) {
            playBtnObj.iconSpan.classList.remove("pi-play");
            playBtnObj.iconSpan.classList.add("pi-pause");
        }
        playBtnObj.btn.title = "暫停";
        playBtnObj.btn.setAttribute("aria-label", "暫停");
    };

    const stopPlayback = () => {
        if (!isPlaying) return;
        isPlaying = false;

        if (animationFrameId) {
            cancelAnimationFrame(animationFrameId);
            animationFrameId = null;
        }

        videoElement.pause();

        const currentFrameFromVideo = Math.floor(videoElement.currentTime * state.fps);
        state.currentFrameIndex = Math.max(0, Math.min(state.totalFrames - 1, currentFrameFromVideo));
        updateDisplay();

        if (playBtnObj.iconSpan) {
            playBtnObj.iconSpan.classList.remove("pi-pause");
            playBtnObj.iconSpan.classList.add("pi-play");
        }
        playBtnObj.btn.title = "播放";
        playBtnObj.btn.setAttribute("aria-label", "播放");
    };

    videoElement.addEventListener("ended", () => {
        isPlaying = false;
        if (animationFrameId) {
            cancelAnimationFrame(animationFrameId);
            animationFrameId = null;
        }
        state.currentFrameIndex = state.totalFrames - 1;
        updateDisplay();
        if (playBtnObj.iconSpan) {
            playBtnObj.iconSpan.classList.remove("pi-pause");
            playBtnObj.iconSpan.classList.add("pi-play");
        }
        playBtnObj.btn.title = "播放";
        playBtnObj.btn.setAttribute("aria-label", "播放");
    });

    const forwardBtn = createComfyIconBtn("pi-angle-double-right", "前進 10 秒", () => seekBy(10)).btn;
    playbackControls.appendChild(forwardBtn);

    // 靜音切換按鈕
    const muteBtnObj = createComfyIconBtn("pi-volume-up", "關閉聲音", () => {
        videoElement.muted = !videoElement.muted;
        if (muteBtnObj.iconSpan) {
            if (videoElement.muted) {
                muteBtnObj.iconSpan.classList.remove("pi-volume-up");
                muteBtnObj.iconSpan.classList.add("pi-volume-off");
            } else {
                muteBtnObj.iconSpan.classList.remove("pi-volume-off");
                muteBtnObj.iconSpan.classList.add("pi-volume-up");
            }
        }
        const title = videoElement.muted ? "開啟聲音" : "關閉聲音";
        muteBtnObj.btn.title = title;
        muteBtnObj.btn.setAttribute("aria-label", title);
    });
    playbackControls.appendChild(muteBtnObj.btn);


    const getRangesExcept = (excludeItem = null) => {
        const ranges = [];
        state.selectedFrames.forEach((item) => {
            if (item === excludeItem) return;
            if (typeof item === 'string' && item.includes('-')) {
                const [start, end] = item.split('-').map(Number);
                if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
                    ranges.push({ start, end });
                }
            }
        });
        return ranges;
    };

    const rangeOverlaps = (start, end, excludeItem = null) => {
        return getRangesExcept(excludeItem).some(
            (range) => start <= range.end && end >= range.start
        );
    };

    const neighborBounds = (start, end, excludeItem = null) => {
        let prevEnd = -1;
        let nextStart = state.totalFrames;
        for (const range of getRangesExcept(excludeItem)) {
            if (range.end < start) prevEnd = Math.max(prevEnd, range.end);
            if (range.start > end) nextStart = Math.min(nextStart, range.start);
        }
        return { prevEnd, nextStart };
    };

    const rangeStartBtn = createComfyIconBtn("pi-flag", "設定片段起點", () => {
        state.rangeStart = state.currentFrameIndex;
        // 在軌道上顯示臨時閃爍標記
        renderRangeStartMarker();
    }).btn;
    playbackControls.insertBefore(rangeStartBtn, playBtnObj.btn);

    const rangeEndBtn = createComfyIconBtn("pi-flag-fill", "設定片段終點", (e) => {
        if (state.rangeStart === null) {
            const button = e.target.closest('button');
            createConfirmPopup({
                target: button,
                message: '請先設定起點',
                icon: 'pi-info-circle',
                singleButton: true,
                confirmLabel: '確定',
                position: 'top',
                onConfirm: () => { }
            });
            return;
        }
        const rangeEnd = state.currentFrameIndex;
        if (rangeEnd < state.rangeStart) {
            const button = e.target.closest('button');
            createConfirmPopup({
                target: button,
                message: '終點必須大於起點',
                icon: 'pi-exclamation-triangle',
                singleButton: true,
                confirmLabel: '確定',
                position: 'top',
                onConfirm: () => { }
            });
            return;
        }
        if (rangeOverlaps(state.rangeStart, rangeEnd)) {
            const button = e.target.closest('button');
            createConfirmPopup({
                target: button,
                message: '片段不能重疊',
                icon: 'pi-exclamation-triangle',
                singleButton: true,
                confirmLabel: '確定',
                position: 'top',
                onConfirm: () => { }
            });
            return;
        }
        state.selectedFrames.add(`${state.rangeStart}-${rangeEnd}`);
        state.rangeStart = null;
        // 移除臨時標記並渲染範圍標記
        removeRangeStartMarker();
        renderTags();
    }).btn;
    playbackControls.insertBefore(rangeEndBtn, forwardBtn);

    controlsContainer.appendChild(playbackControls);

    // --- 已選幀列表區域 ---
    const listContainer = document.createElement("div");
    listContainer.className = "frame-list-container";
    listContainer.style.marginTop = "0";

    const listHeader = document.createElement("div");
    listHeader.className = "frame-list-header";

    // 標籤列表容器（左側）
    const tagsList = document.createElement("div");
    tagsList.className = "frame-tags";
    listHeader.appendChild(tagsList);

    // 清空按鈕（右側）
    const clearBtnObj = createComfyIconBtn("pi-eraser", "清空已選幀", () => {
        if (confirm("確定清空所有已選幀嗎？")) {
            state.selectedFrames.clear();
            state.activeRange = null;
            renderTags();
        }
    });
    listHeader.appendChild(clearBtnObj.btn);

    listContainer.appendChild(listHeader);
    container.appendChild(listContainer);

    // 新增 tooltip（需要在元素新增到 DOM 後）
    createTooltip({
        target: clearBtnObj.btn,
        content: "清空已選幀",
        position: "top"
    });

    // --- 事件繫結與邏輯 ---
    // --- 事件繫結與邏輯 ---
    // 取得引用以便更新 (優先使用 header 中的引用)


    // 更新顯示函式（基於幀索引）
    const updateDisplay = () => {
        const currentFrame = state.currentFrameIndex;
        const totalFrames = state.totalFrames;
        // 根據幀索引計算目前時間
        const t = currentFrame / state.fps;
        const d = state.duration;

        // 格式化時間 MM:SS.ms
        const formatTime = (s) => {
            const m = Math.floor(s / 60);
            const sec = Math.floor(s % 60);
            const ms = Math.floor((s % 1) * 100);
            return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
        };

        if (videoTimeDisplay) videoTimeDisplay.textContent = `${formatTime(t)} / ${formatTime(d)}`;


        // 同步自訂滑塊位置
        updateSliderPosition(currentFrame);
    };

    const seekBy = (seconds) => {
        const duration = Number(state.duration || videoElement.duration || 0);
        if (!duration) return;
        const nextTime = Math.max(
            0,
            Math.min(duration, (videoElement.currentTime || 0) + seconds)
        );
        videoElement.currentTime = nextTime;
        state.currentFrameIndex = Math.max(
            0,
            Math.min(state.totalFrames - 1, Math.floor(nextTime * state.fps))
        );
        frameImg.style.display = "none";
        videoElement.style.display = "block";
        updateDisplay();
    };

    let lastWheelSeekAt = 0;
    const onWheelSeek = (event) => {
        event.preventDefault();
        const now = performance.now();
        if (now - lastWheelSeekAt < 100) return;
        lastWheelSeekAt = now;
        if (event.deltaY === 0) return;
        seekBy(event.deltaY < 0 ? 10 : -10);
    };
    frameContainer.addEventListener("wheel", onWheelSeek, { passive: false });
    timelineContainer.addEventListener("wheel", onWheelSeek, { passive: false });

    // --- 渲染範圍起點臨時標記 ---
    const renderRangeStartMarker = () => {
        // 先移除已有的臨時標記
        removeRangeStartMarker();

        const totalFrames = state.totalFrames;
        if (totalFrames <= 0 || state.rangeStart === null) return;

        // 使用統一的幀到百分比轉換函式
        const leftPercent = frameToPercent(state.rangeStart);
        const tempMarker = document.createElement("div");
        tempMarker.className = "frame-marker-temp";
        tempMarker.style.left = `${leftPercent}%`;
        tempMarker.dataset.frame = state.rangeStart;
        markerTrack.appendChild(tempMarker);

        // 新增 tooltip
        createTooltip({
            target: tempMarker,
            content: `範圍起點: ${state.rangeStart}`,
            position: 'top'
        });
    };

    // --- 移除範圍起點臨時標記 ---
    const removeRangeStartMarker = () => {
        const tempMarker = markerTrack.querySelector(".frame-marker-temp");
        if (tempMarker) {
            tempMarker.remove();
        }
    };

    // --- 清理殘留的 tooltip ---
    const clearTooltips = () => {
        document.querySelectorAll('.pa-tooltip').forEach(t => t.remove());
    };


    const SEGMENT_COLORS = [
        "#3b82f6", "#22c55e", "#f59e0b", "#ef4444",
        "#a855f7", "#06b6d4", "#ec4899", "#84cc16",
    ];

    const hexToRgba = (hex, alpha) => {
        const value = String(hex || "").replace("#", "");
        if (value.length !== 6) return `rgba(34, 197, 94, ${alpha})`;
        const r = parseInt(value.slice(0, 2), 16);
        const g = parseInt(value.slice(2, 4), 16);
        const b = parseInt(value.slice(4, 6), 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    };

    const getSegmentColorMap = () => {
        const ranges = Array.from(state.selectedFrames)
            .filter((item) => typeof item === "string" && item.includes("-"))
            .sort((a, b) => parseInt(a.split("-")[0], 10) - parseInt(b.split("-")[0], 10));
        return new Map(ranges.map((item, index) => [
            item,
            SEGMENT_COLORS[index % SEGMENT_COLORS.length],
        ]));
    };

    // --- 渲染幀標記軌道 ---
    const renderMarkers = () => {
        // 清理可能殘留的 tooltip（拖動時元素被刪除但 tooltip 未銷燬）
        clearTooltips();
        markerTrack.innerHTML = "";
        const totalFrames = state.totalFrames;
        if (totalFrames <= 0) return;
        const colorMap = getSegmentColorMap();

        state.selectedFrames.forEach(item => {
            if (typeof item === 'string' && item.includes('-')) {
                // 範圍標記（使用統一的幀到百分比轉換）
                const [start, end] = item.split('-').map(Number);
                const leftPercent = frameToPercent(start);
                const rightPercent = frameToPercent(end);
                const widthPercent = rightPercent - leftPercent;

                const rangeEl = document.createElement("div");
                rangeEl.className = "frame-marker-range";
                const rangeColor = colorMap.get(item) || "#22c55e";
                rangeEl.style.left = `${leftPercent}%`;
                rangeEl.style.width = `${Math.max(widthPercent, 0.5)}%`;
                rangeEl.style.setProperty("--range-color", rangeColor);
                rangeEl.style.setProperty("--range-bg", hexToRgba(rangeColor, 0.25));
                rangeEl.style.setProperty("--range-bg-hover", hexToRgba(rangeColor, 0.35));
                if (state.activeRange === item) rangeEl.classList.add("is-active");
                rangeEl.dataset.range = item;
                rangeEl.dataset.originalItem = item;

                // 建立左邊緣手柄
                const leftHandle = document.createElement("div");
                leftHandle.className = "range-handle range-handle-left";
                rangeEl.appendChild(leftHandle);

                // 建立右邊緣手柄
                const rightHandle = document.createElement("div");
                rightHandle.className = "range-handle range-handle-right";
                rangeEl.appendChild(rightHandle);

                // 左邊緣拖動
                leftHandle.addEventListener('mousedown', (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    clearTooltips(); // 拖動時立即清理 tooltip

                    let isDragging = false;
                    let dragLabel = null;
                    const originalStart = start;
                    const originalEnd = end;
                    const { prevEnd } = neighborBounds(originalStart, originalEnd, item);

                    const onMouseMove = (moveEvent) => {
                        if (!isDragging) {
                            isDragging = true;
                            // 建立跟隨標籤
                            dragLabel = document.createElement("div");
                            dragLabel.className = "drag-label";
                            markerTrack.appendChild(dragLabel);
                        }

                        const trackRect = markerTrack.getBoundingClientRect();
                        const offsetX = moveEvent.clientX - trackRect.left;
                        const newPercent = Math.max(0, Math.min(1, offsetX / trackRect.width));
                        const newStart = Math.round(newPercent * (totalFrames - 1));

                        // 限制不能超過結束幀，也不能覆蓋前一個片段
                        const minStart = prevEnd + 1;
                        const clampedStart = Math.max(minStart, Math.min(originalEnd - 1, newStart));

                        // 更新位置和寬度（使用統一的百分比轉換）
                        const newLeftPercent = frameToPercent(clampedStart);
                        const newRightPercent = frameToPercent(originalEnd);
                        rangeEl.style.left = `${newLeftPercent}%`;
                        rangeEl.style.width = `${newRightPercent - newLeftPercent}%`;
                        rangeEl.dataset.range = `${clampedStart}-${originalEnd}`;

                        // 更新跟隨標籤
                        if (dragLabel) {
                            dragLabel.textContent = `幀 ${clampedStart}-${originalEnd}`;
                            // 標籤位置定位在左邊緣
                            dragLabel.style.left = `${newLeftPercent}%`;
                        }

                        // 同步 video 預覽到新的起始幀
                        state.currentFrameIndex = clampedStart;
                        videoElement.currentTime = clampedStart / state.fps;
                        updateDisplay();
                    };

                    const onMouseUp = () => {
                        // 移除跟隨標籤
                        if (dragLabel) {
                            dragLabel.remove();
                            dragLabel = null;
                        }

                        if (isDragging) {
                            const newRange = rangeEl.dataset.range;
                            state.selectedFrames.delete(item);
                            state.selectedFrames.add(newRange);
                            renderTags();
                        }
                        document.removeEventListener('mousemove', onMouseMove);
                        document.removeEventListener('mouseup', onMouseUp);
                    };

                    document.addEventListener('mousemove', onMouseMove);
                    document.addEventListener('mouseup', onMouseUp);
                });

                // 右邊緣拖動
                rightHandle.addEventListener('mousedown', (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    clearTooltips(); // 拖動時立即清理 tooltip

                    let isDragging = false;
                    let dragLabel = null;
                    const originalStart = start;
                    const originalEnd = end;
                    const { nextStart } = neighborBounds(originalStart, originalEnd, item);

                    const onMouseMove = (moveEvent) => {
                        if (!isDragging) {
                            isDragging = true;
                            // 建立跟隨標籤
                            dragLabel = document.createElement("div");
                            dragLabel.className = "drag-label";
                            markerTrack.appendChild(dragLabel);
                        }

                        const trackRect = markerTrack.getBoundingClientRect();
                        const offsetX = moveEvent.clientX - trackRect.left;
                        const newPercent = Math.max(0, Math.min(1, offsetX / trackRect.width));
                        const newEnd = Math.round(newPercent * (totalFrames - 1));

                        // 限制不能小於起始幀，也不能覆蓋下一個片段
                        const maxEnd = Math.min(totalFrames - 1, nextStart - 1);
                        const clampedEnd = Math.max(originalStart + 1, Math.min(maxEnd, newEnd));

                        // 更新寬度（使用統一的百分比轉換）
                        const leftPercent = frameToPercent(originalStart);
                        const rightPercent = frameToPercent(clampedEnd);
                        rangeEl.style.width = `${rightPercent - leftPercent}%`;
                        rangeEl.dataset.range = `${originalStart}-${clampedEnd}`;

                        // 更新跟隨標籤
                        if (dragLabel) {
                            dragLabel.textContent = `幀 ${originalStart}-${clampedEnd}`;
                            // 標籤位置定位在右邊緣
                            dragLabel.style.left = `${rightPercent}%`;
                        }

                        // 同步 video 預覽到新的結束幀
                        state.currentFrameIndex = clampedEnd;
                        videoElement.currentTime = clampedEnd / state.fps;
                        updateDisplay();
                    };

                    const onMouseUp = () => {
                        // 移除跟隨標籤
                        if (dragLabel) {
                            dragLabel.remove();
                            dragLabel = null;
                        }

                        if (isDragging) {
                            const newRange = rangeEl.dataset.range;
                            state.selectedFrames.delete(item);
                            state.selectedFrames.add(newRange);
                            renderTags();
                        }
                        document.removeEventListener('mousemove', onMouseMove);
                        document.removeEventListener('mouseup', onMouseUp);
                    };

                    document.addEventListener('mousemove', onMouseMove);
                    document.addEventListener('mouseup', onMouseUp);
                });

                // 中間區域拖動（整體平移）
                rangeEl.addEventListener('mousedown', (e) => {
                    // 檢查是否點選在手柄上，如果是則不處理
                    if (e.target.classList.contains('range-handle')) {
                        return;
                    }

                    e.stopPropagation();
                    e.preventDefault();
                    clearTooltips(); // 拖動時立即清理 tooltip

                    let isDragging = false;
                    let dragLabel = null;
                    const startX = e.clientX;
                    const originalStart = start;
                    const originalEnd = end;
                    const rangeWidth = originalEnd - originalStart;
                    const { prevEnd, nextStart } = neighborBounds(originalStart, originalEnd, item);

                    const onMouseMove = (moveEvent) => {
                        if (!isDragging) {
                            isDragging = true;
                            // 建立跟隨標籤
                            dragLabel = document.createElement("div");
                            dragLabel.className = "drag-label";
                            markerTrack.appendChild(dragLabel);
                        }

                        const deltaX = moveEvent.clientX - startX;
                        const trackRect = markerTrack.getBoundingClientRect();
                        const deltaPercent = deltaX / trackRect.width;
                        const deltaFrames = Math.round(deltaPercent * (totalFrames - 1));

                        let newStart = originalStart + deltaFrames;
                        let newEnd = originalEnd + deltaFrames;

                        // 限制範圍不能超出邊界，也不能覆蓋其他片段
                        const minStart = prevEnd + 1;
                        const maxEnd = Math.min(totalFrames - 1, nextStart - 1);
                        if (maxEnd - minStart >= rangeWidth) {
                            newStart = Math.max(minStart, Math.min(maxEnd - rangeWidth, newStart));
                            newEnd = newStart + rangeWidth;
                        } else {
                            newStart = originalStart;
                            newEnd = originalEnd;
                        }

                        // 更新位置（使用統一的百分比轉換）
                        const newLeftPercent = frameToPercent(newStart);
                        rangeEl.style.left = `${newLeftPercent}%`;
                        rangeEl.dataset.range = `${newStart}-${newEnd}`;

                        // 更新跟隨標籤
                        if (dragLabel) {
                            dragLabel.textContent = `幀 ${newStart}-${newEnd}`;
                            // 標籤位置定位在範圍中心
                            const centerFrame = (newStart + newEnd) / 2;
                            dragLabel.style.left = `${frameToPercent(centerFrame)}%`;
                        }

                        // 同步 video 預覽到新的起始幀
                        state.currentFrameIndex = newStart;
                        videoElement.currentTime = newStart / state.fps;
                        updateDisplay();
                    };

                    const onMouseUp = () => {
                        // 移除跟隨標籤
                        if (dragLabel) {
                            dragLabel.remove();
                            dragLabel = null;
                        }

                        if (isDragging) {
                            const newRange = rangeEl.dataset.range;
                            state.selectedFrames.delete(item);
                            state.selectedFrames.add(newRange);
                            renderTags();
                        }
                        document.removeEventListener('mousemove', onMouseMove);
                        document.removeEventListener('mouseup', onMouseUp);
                    };

                    document.addEventListener('mousemove', onMouseMove);
                    document.addEventListener('mouseup', onMouseUp);
                });

                // 雙擊範圍幀跳轉到起始幀
                rangeEl.addEventListener('dblclick', (e) => {
                    e.stopPropagation();
                    const range = rangeEl.dataset.range;
                    const startFrame = parseInt(range.split('-')[0]);
                    state.currentFrameIndex = startFrame;
                    videoElement.currentTime = startFrame / state.fps;
                    updateDisplay();
                });

                markerTrack.appendChild(rangeEl);

                // 使用 createTooltip 顯示幀範圍
                createTooltip({
                    target: rangeEl,
                    content: `幀 ${item}`,
                    position: 'top'
                });
            } else {
                // 單幀標記（使用統一的幀到百分比轉換）
                const frame = typeof item === 'number' ? item : parseInt(item);
                const leftPercent = frameToPercent(frame);

                const markerEl = document.createElement("div");
                markerEl.className = "frame-marker";
                markerEl.style.left = `${leftPercent}%`;
                markerEl.dataset.frame = frame;
                markerEl.dataset.originalItem = item;

                // 新增拖動功能
                markerEl.addEventListener('mousedown', (e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    clearTooltips(); // 拖動時立即清理 tooltip

                    const originalFrame = parseInt(markerEl.dataset.frame);
                    const originalItem = markerEl.dataset.originalItem;
                    let isDragging = false;
                    let dragLabel = null;

                    const onMouseMove = (moveEvent) => {
                        if (!isDragging) {
                            isDragging = true;
                            // 建立跟隨標籤
                            dragLabel = document.createElement("div");
                            dragLabel.className = "drag-label";
                            markerTrack.appendChild(dragLabel);
                        }

                        const trackRect = markerTrack.getBoundingClientRect();
                        const offsetX = moveEvent.clientX - trackRect.left;
                        const newPercent = Math.max(0, Math.min(1, offsetX / trackRect.width));
                        const newFrame = Math.round(newPercent * (totalFrames - 1));

                        // 限制範圍
                        const clampedFrame = Math.max(0, Math.min(totalFrames - 1, newFrame));

                        // 實時更新位置（使用統一的百分比轉換）
                        markerEl.style.left = `${frameToPercent(clampedFrame)}%`;
                        markerEl.dataset.frame = clampedFrame;

                        // 更新跟隨標籤
                        if (dragLabel) {
                            dragLabel.textContent = `幀 ${clampedFrame}`;
                            dragLabel.style.left = `${frameToPercent(clampedFrame)}%`;
                        }

                        // 同步 video 預覽
                        state.currentFrameIndex = clampedFrame;
                        videoElement.currentTime = clampedFrame / state.fps;
                        updateDisplay();
                    };

                    const onMouseUp = () => {
                        // 移除跟隨標籤
                        if (dragLabel) {
                            dragLabel.remove();
                            dragLabel = null;
                        }

                        if (isDragging) {
                            const newFrame = parseInt(markerEl.dataset.frame);

                            // 更新 selectedFrames
                            if (typeof originalItem === 'number') {
                                state.selectedFrames.delete(originalItem);
                            } else {
                                state.selectedFrames.delete(parseInt(originalItem));
                            }
                            state.selectedFrames.add(newFrame);

                            // 重新渲染
                            renderTags();
                        }

                        document.removeEventListener('mousemove', onMouseMove);
                        document.removeEventListener('mouseup', onMouseUp);
                    };

                    document.addEventListener('mousemove', onMouseMove);
                    document.addEventListener('mouseup', onMouseUp);
                });

                // 雙擊跳轉到對應幀
                markerEl.addEventListener('dblclick', (e) => {
                    e.stopPropagation();
                    const targetFrame = parseInt(markerEl.dataset.frame);
                    state.currentFrameIndex = targetFrame;
                    videoElement.currentTime = targetFrame / state.fps;
                    updateDisplay();
                });

                markerTrack.appendChild(markerEl);

                // 使用 createTooltip 顯示幀號
                createTooltip({
                    target: markerEl,
                    content: `幀 ${frame}`,
                    position: 'top'
                });
            }
        });
    };

    // --- 渲染底部幀標籤 ---
    const renderTags = () => {
        tagsList.innerHTML = "";
        const colorMap = getSegmentColorMap();
        const sorted = Array.from(state.selectedFrames).sort((a, b) => {
            const getStart = v => typeof v === 'string' ? parseInt(v.split('-')[0]) : v;
            return getStart(a) - getStart(b);
        });

        sorted.forEach(item => {
            const tag = document.createElement("div");
            // 根據型別新增對應的樣式類
            const isRange = typeof item === 'string' && item.includes('-');
            tag.className = `frame-tag ${isRange ? 'frame-tag-range' : 'frame-tag-single'}`;
            if (isRange) {
                const color = colorMap.get(item) || "#16a34a";
                tag.style.background = color;
                tag.style.borderColor = color;
                tag.style.cursor = "pointer";
                if (state.activeRange === item) tag.classList.add("is-active");
                tag.addEventListener("click", (event) => {
                    if (event.target.closest(".remove-frame")) return;
                    const start = parseInt(item.split("-")[0], 10);
                    if (!Number.isFinite(start)) return;
                    if (isPlaying) stopPlayback();
                    state.activeRange = item;
                    state.currentFrameIndex = start;
                    videoElement.currentTime = start / state.fps;
                    frameImg.style.display = "none";
                    videoElement.style.display = "block";
                    updateDisplay();
                    renderTags();
                });
            }
            tag.innerHTML = `<span>${item}</span>`;

            const removeIcon = document.createElement("span");
            removeIcon.className = "remove-frame";
            removeIcon.innerHTML = "×";
            removeIcon.onclick = () => {
                if (state.activeRange === item) state.activeRange = null;
                state.selectedFrames.delete(item);
                renderTags();
            };

            tag.appendChild(removeIcon);
            tagsList.appendChild(tag);
        });

        // 同步更新標記軌道
        renderMarkers();
        if (state.manualStorageKey) {
            saveManualSelection(state.manualStorageKey, state.selectedFrames);
        }
    };

    // --- 幀滑塊點選支援（在標記軌道上點選跳轉到指定幀）---
    markerTrack.addEventListener('click', (e) => {
        if (e.target === markerTrack) {
            const rect = markerTrack.getBoundingClientRect();
            const clickPercent = (e.clientX - rect.left) / rect.width;
            const targetFrame = Math.round(clickPercent * state.totalFrames);
            loadFrame(Math.max(0, Math.min(state.totalFrames - 1, targetFrame)));
        }
    });

    // --- 初始化：載入第一幀 ---
    loadFrame(0);
    renderTags();
}
