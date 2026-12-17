import axios from "axios";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { dataUrlToFile, readFileAsDataUrl } from "@/lib/image-utils";
import { clampVideoSeconds, computeVideoSize, inferVideoRatio } from "@/lib/media-size";
import { getMediaBlob, resolveMediaUrl, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { imageToDataUrl } from "@/services/image-storage";
import { assertModelAvailable, boolConfig, buildApiUrl, isVolcengineSeedance25, modelOptionName, resolveModelRequestConfig, resolveModelScript, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { getTencentVodScript, getVolcengineSeedanceScript, runModelPlugin } from "./model-plugin";
import { pollMoyuSeedanceTask } from "./moyu-video";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { backgroundPost, type BackgroundContext, type BackgroundKind } from "./background-tasks";
import { recordGenerationSubmitted } from "@/services/generation-cost";
import { useConfigStore } from "@/stores/use-config-store";
import { normalizeVideoResultBlob } from "@/lib/video-result-blob";
import { isSeedance25AssetsScript, isSeedanceDraftScript, isSeedanceSeriesScript, seedanceSeriesCapabilities } from "@/lib/script-video-profile";

type VideoResponse = { id: string; status?: string; error?: { message?: string }; url?: string; result_url?: string; video_url?: string; content?: { video_url?: string; url?: string } | null };
type ApiVideoResponse = VideoResponse | { code?: number | string; data?: VideoResponse | null; msg?: string; message?: string; error?: { message?: string } };
type ApiEnvelope<T> = T | { code?: number | string; data?: T | null; msg?: string; message?: string; error?: { message?: string } };
type RequestOptions = { signal?: AbortSignal; background?: BackgroundContext };
type VideoMediaOptions = RequestOptions & { videos?: ReferenceVideo[]; audios?: ReferenceAudio[] };
const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export type VideoGenerationResult = { blob?: Blob; url?: string; mimeType?: string; draftTaskId?: string };
export type VideoGenerationTask = { id: string; provider: "openai" | "gemini" | "omni" | "moyu" | "plugin"; model: string };
type GeminiInlineData = { bytesBase64Encoded: string; mimeType: string };
type GeminiVideoOperation = {
    name?: string;
    done?: boolean;
    error?: { message?: string };
    response?: { generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> } };
};
export type VideoGenerationTaskState = { status: "pending" } | { status: "completed"; result: VideoGenerationResult } | { status: "failed"; error: string };

/** Results for scripted (plugin) video models, which run their own create+poll in one shot at task creation. */
const pluginVideoResults = new Map<string, VideoGenerationResult>();

function aiApiUrl(config: AiConfig, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

function aiHeaders(config: AiConfig, contentType?: string) {
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(contentType ? { "Content-Type": contentType } : {}),
    };
}

export async function requestVideoGeneration(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: VideoMediaOptions): Promise<VideoGenerationResult> {
    return waitForVideoGenerationTask(config, await createVideoGenerationTask(config, prompt, references, options), options);
}

export async function waitForVideoGenerationTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationResult> {
    for (;;) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const state = await pollVideoGenerationTask(config, task, options);
        if (state.status === "completed") return state.result;
        if (state.status === "failed") throw videoTaskFailed(state.error);
        await delay(10000, options?.signal);
    }
}

export function isVideoTaskFailed(error: unknown) {
    return error instanceof Error && error.name === "VideoTaskFailed";
}

function videoTaskFailed(message: string) {
    const error = new Error(message);
    error.name = "VideoTaskFailed";
    return error;
}

export async function createVideoGenerationTask(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const selectedModel = (config.model || config.videoModel).trim();
    assertModelAvailable(config, selectedModel);
    const requestConfig = resolveModelRequestConfig(config, selectedModel);
    // The channel's exact selected model and user script are authoritative.
    // Never pick a third-party adapter by host or model alias.
    const script = resolveModelScript(config, selectedModel);
    if (script) return createPluginVideoTask(requestConfig, selectedModel, script, prompt, references, options);
    if (requestConfig.apiFormat === "tencent-vod") return createPluginVideoTask(requestConfig, selectedModel, getTencentVodScript(), prompt, references, options);
    assertVideoConfig(requestConfig, requestConfig.model);
    if (requestConfig.apiFormat === "volcengine" || isVolcengineSeedance25(config)) return createPluginVideoTask(requestConfig, selectedModel, getVolcengineSeedanceScript(), prompt, references, options);
    if (requestConfig.apiFormat === "gemini" && new URL(requestConfig.baseUrl).hostname === "generativelanguage.googleapis.com" && isOmniModel(selectedModel)) return createOmniVideoTask(requestConfig, selectedModel, prompt, references, options);
    if (requestConfig.apiFormat === "gemini") return createGeminiVideoTask(requestConfig, selectedModel, prompt, references, options);
    return createOpenAIVideoTask(requestConfig, selectedModel, prompt, references, options);
}

export async function pollVideoGenerationTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    if (task.provider === "plugin") {
        const result = pluginVideoResults.get(task.id);
        return result ? { status: "completed", result } : { status: "failed", error: apiText("pluginVideoExpired") };
    }
    assertModelAvailable(config, task.model);
    const requestConfig = resolveModelRequestConfig(config, task.model);
    assertVideoConfig(requestConfig, requestConfig.model);
    if (task.provider === "moyu") {
        const state = await pollMoyuSeedanceTask(requestConfig, task.id, options?.signal);
        if (state.status === "completed") return { status: "completed", result: await videoResultFromUrl(state.url, options) };
        return state;
    }
    if (task.provider === "omni") return pollOmniVideoTask(requestConfig, task, options);
    if (task.provider === "gemini") return pollGeminiVideoTask(requestConfig, task, options);
    return pollOpenAIVideoTask(requestConfig, task, options);
}

async function createPluginVideoTask(config: AiConfig, model: string, script: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (config.apiFormat !== "tencent-vod" && !config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    const assetsProfile = config.apiFormat === "tencent-vod" || isSeedanceDraftScript(script);
    const strictReferenceMode = config.apiFormat === "tencent-vod" || isSeedance25AssetsScript(script) || isSeedanceSeriesScript(script);
    const formal = assetsProfile && config.seedance.draft === false && Boolean(config.seedance.draftTaskId);
    const seriesEdit = !formal && seedanceSeriesCapabilities(script, model)?.v25 && config.seedance.taskType === "edit";
    // Input length is independent of duration=0 (the edit marker) and of the previous output node.
    const inputDuration = seriesEdit ? String(config.seedance.videoDuration ?? "").trim() : "";
    const videoDuration = seriesEdit ? inputDuration ? Number(inputDuration) : options?.videos?.length === 1 ? Number(options.videos[0].durationMs) / 1000 : NaN : undefined;
    if (seriesEdit && (!Number.isFinite(videoDuration) || videoDuration! <= 0)) throw new Error("无法读取输入视频实际时长，请在视频编辑参数中填写正确的实际秒数（支持小数）；尚未上传素材或提交生成。");
    const refs = formal ? [] : await Promise.all(references.map((image) => imageToDataUrl(image)));
    const videos = formal ? [] : await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = formal ? [] : await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    const result = videoPluginResult(
        await runModelPlugin({
            capability: "video",
            script,
            config,
            prompt,
            images: refs,
            videos,
            audios,
            params: {
                ...(seriesEdit ? { video_duration: videoDuration } : {}),
                seconds: config.apiFormat === "tencent-vod" || assetsProfile || String(config.videoSeconds).trim() === "-1" ? Number(config.videoSeconds) : normalizeVideoSeconds(config.videoSeconds),
                size: normalizeVideoSize(config.size, config.vquality),
                resolution: normalizeVideoResolution(config.vquality),
                ratio: (config.apiFormat === "tencent-vod" || isSeedanceSeriesScript(script)) && inferVideoRatio(config.size) === "auto" ? "adaptive" : videoAspectRatio(config.size),
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                watermark: boolConfig(config.videoWatermark, false),
                mode: strictReferenceMode ? config.videoMode === "frames" ? "frames" : "reference" : resolveVideoMode(config.videoMode, refs.length),
            },
            signal: options?.signal,
            background: options?.background,
        }),
    );
    const id = nanoid();
    pluginVideoResults.set(id, result);
    return { id, provider: "plugin", model };
}

export function videoPluginResult(result: unknown): VideoGenerationResult {
    if (result instanceof Blob) return { blob: result };
    if (typeof result === "string") return { url: result, mimeType: videoMimeType(result) };
    if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        if (record.blob instanceof Blob) return { blob: record.blob, draftTaskId: typeof record.draftTaskId === "string" ? record.draftTaskId : undefined };
        const url = [record.url, record.video_url, record.result_url].find((value) => typeof value === "string" && value) as string | undefined;
        if (url) return { url, mimeType: typeof record.mimeType === "string" ? record.mimeType : videoMimeType(url), draftTaskId: typeof record.draftTaskId === "string" ? record.draftTaskId : typeof record.draft_task_id === "string" ? record.draft_task_id : undefined };
    }
    throw new Error(apiText("scriptNoVideo"));
}

function videoMimeType(url: string) {
    return /\.mov(?:[?#]|$)/i.test(url) ? "video/quicktime" : "video/mp4";
}

export async function storeGeneratedVideo(result: VideoGenerationResult): Promise<UploadedFile> {
    if (result.blob) return uploadMediaFile(await normalizeVideoResultBlob(result.blob), "video");
    if (result.url) {
        try {
            const response = await fetch(withLocalProxy(result.url));
            const blob = await response.blob();
            return await uploadMediaFile(blob.type ? blob : new Blob([blob], { type: result.mimeType || "video/mp4" }), "video");
        } catch {
            return { url: result.url, storageKey: "", bytes: 0, mimeType: result.mimeType || "video/mp4" };
        }
    }
    throw new Error(apiText("noPlayableVideo"));
}

async function createOpenAIVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const images = await Promise.all(references.map(async (image) => dataUrlToFile({ ...image, dataUrl: await imageToDataUrl(image) })));
    const videos = await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    const mode = resolveVideoMode(config.videoMode, images.length);
    const body = new FormData();
    body.append("model", modelOptionName(model));
    body.append("prompt", prompt);
    body.append("seconds", normalizeVideoSeconds(config.videoSeconds));
    body.append("size", normalizeVideoSize(config.size, config.vquality) || "1280x720");
    body.append("resolution_name", normalizeVideoResolution(config.vquality));
    body.append("generate_audio", String(boolConfig(config.videoGenerateAudio, true)));
    body.append("watermark", String(boolConfig(config.videoWatermark, false)));
    body.append("mode", mode);
    if (mode === "frames") {
        if (images[0]) body.append("first_frame", images[0], "first.png");
        if (images[1]) body.append("last_frame", images[1], "last.png");
    } else {
        images.forEach((file) => body.append("image[]", file, "ref.png"));
    }
    videos.forEach((file) => body.append("video[]", file));
    audios.forEach((file) => body.append("audio[]", file));
    try {
        const cached = await backgroundVideo(model, aiApiUrl(config, "/videos"), body, aiHeaders(config), options, "openai-video");
        if (cached) return cached;
        await recordGenerationSubmitted(options?.background?.billing);
        const created = unwrapVideoResponse((await axios.post<ApiVideoResponse>(aiApiUrl(config, "/videos"), body, { headers: aiHeaders(config), signal: options?.signal })).data);
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        return { id: created.id, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
    }
}

async function completedVideoTask(model: string, blob: Blob): Promise<VideoGenerationTask> {
    await assertVideoBlob(blob);
    const id = nanoid();
    pluginVideoResults.set(id, { blob });
    return { id, provider: "plugin", model };
}

async function backgroundVideo(model: string, url: string, body: unknown, headers: Record<string, string>, options: RequestOptions | undefined, kind: BackgroundKind) {
    if (!options?.background || !useConfigStore.getState().config.proxyEnabled) return undefined;
    const response = await backgroundPost<Blob>(url, body, { headers, responseType: "blob", signal: options.signal }, options.background, kind);
    return completedVideoTask(model, response.data);
}

async function pollOpenAIVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const video = unwrapVideoResponse((await axios.get<ApiVideoResponse>(aiApiUrl(config, `/videos/${task.id}`), { headers: aiHeaders(config), signal: options?.signal })).data);
        const url = videoResultUrl(video);
        if (url) return { status: "completed", result: await videoResultFromUrl(url, options) };
        if (video.status === "completed") {
            const content = await axios.get<Blob>(aiApiUrl(config, `/videos/${task.id}/content`), { headers: aiHeaders(config), responseType: "blob", signal: options?.signal });
            await assertVideoBlob(content.data);
            return { status: "completed", result: { blob: content.data } };
        }
        if (["failed", "cancelled", "canceled", "error", "expired"].includes(video.status || "")) return { status: "failed", error: readApiErrorMessage(video.error?.message) || apiText("videoGenerationFailed") };
        return { status: "pending" };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

async function videoResultFromUrl(url: string, options?: RequestOptions): Promise<VideoGenerationResult> {
    try {
        const response = await axios.get<Blob>(withLocalProxy(url), { responseType: "blob", signal: options?.signal });
        await assertVideoBlob(response.data);
        return { blob: response.data };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        return { url, mimeType: "video/mp4" };
    }
}

type OmniContent = { type: "text"; text: string } | { type: "image" | "video"; data: string; mime_type: string };
type OmniVideoOutput = { type?: string; data?: string; uri?: string; mime_type?: string };
type OmniInteraction = { id?: string; status?: string; error?: { message?: string }; output_video?: OmniVideoOutput; steps?: Array<{ type?: string; content?: OmniVideoOutput[] }> };
function isOmniModel(model: string) { return /^gemini-omni-/i.test(modelOptionName(model).replace(/^models\//, "")); }
function omniVideoUrl(config: AiConfig, id = "") {
    // Omni requires the Google Gemini API, not an OpenAI-compatible channel URL.
    // Never forward the user's official Google key to a differently configured host.
    const base = geminiVideoBaseUrl(config);
    const host = new URL(base).hostname.toLowerCase();
    if (host !== "generativelanguage.googleapis.com") {
        throw new Error("Omni 模型必须绑定 Google 官方 Gemini 渠道。请将此模型所在渠道的 API 地址设置为 https://generativelanguage.googleapis.com，协议设置为 Gemini，并填写官方 Gemini API Key。");
    }
    return withLocalProxy(`${base}/interactions${id ? "/" + encodeURIComponent(id) : ""}`);
}
function omniVideoOutput(interaction: OmniInteraction): OmniVideoOutput | undefined {
    // The public Omni response uses output_video; older interactions may return steps.
    if (interaction.output_video?.data || interaction.output_video?.uri) return interaction.output_video;
    return interaction.steps?.filter((step) => step.type === "model_output").flatMap((step) => step.content || []).find((item) => item.type === "video");
}
async function omniResult(output: NonNullable<ReturnType<typeof omniVideoOutput>>, config: AiConfig, options?: RequestOptions): Promise<VideoGenerationResult> {
    if (output.data) {
        const raw = atob(output.data);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return { blob: new Blob([bytes], { type: output.mime_type || "video/mp4" }) };
    }
    if (!output.uri) throw new Error(apiText("noPlayableVideo"));
    const uri = new URL(output.uri);
    const fileId = uri.pathname.match(/\/files\/([^/:?]+)/)?.[1];
    if (uri.hostname !== "generativelanguage.googleapis.com" || !fileId) throw new Error("Omni 返回了无法识别的 Google Files URI。");
    const base = geminiVideoBaseUrl(config);
    const headers = geminiVideoHeaders(config);
    for (;;) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const file = (await axios.get<{ state?: string }>(withLocalProxy(`${base}/files/${fileId}`), { headers, signal: options?.signal })).data;
        const state = String(file.state || "").toUpperCase();
        if (state === "FAILED") throw new Error("Omni 文件处理失败（Google Files 状态 FAILED）。");
        if (state === "ACTIVE") {
            const response = await axios.get<Blob>(withLocalProxy(`${base}/files/${fileId}:download?alt=media`), { headers: { "x-goog-api-key": config.apiKey }, responseType: "blob", signal: options?.signal });
            await assertVideoBlob(response.data);
            if (!response.data.size || response.data.type.includes("json")) throw new Error("Omni 文件下载没有返回可播放的视频。");
            return { blob: response.data.type ? response.data : new Blob([response.data], { type: output.mime_type || "video/mp4" }) };
        }
        await delay(10000, options?.signal);
    }
}
async function createOmniVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    if (options?.audios?.length) throw new Error("Gemini Omni does not support uploaded audio references.");
    const images = await Promise.all(references.map((image) => imageToDataUrl(image)));
    const input: OmniContent[] = images.map((dataUrl) => {
        const image = parseDataUrlInline(dataUrl);
        return { type: "image" as const, data: image.bytesBase64Encoded, mime_type: image.mimeType };
    });
    for (const reference of options?.videos || []) {
        const file = await referenceMediaToFile(reference, "ref.mp4", "invalidReferenceVideo", options);
        const video = await fileToGeminiInline(file);
        input.push({ type: "video", data: video.bytesBase64Encoded, mime_type: video.mimeType });
    }
    // Omni distinguishes source roles through official prompt tags. The image
    // order in input must match the zero-based reference tags in this text.
    const mode = resolveVideoMode(config.videoMode, images.length);
    if (mode === "frames" && images.length > 2) throw new Error("首尾帧模式最多允许两张图片，请切换为全参考模式。");
    if (mode === "frames" && options?.videos?.length) throw new Error("首尾帧模式不支持同时添加参考视频，请切换为全参考模式。");
    const imageTags = mode === "frames"
        ? (images.length > 1 ? "<FIRST_FRAME> <LAST_FRAME>" : images.length ? "<FIRST_FRAME>" : "")
        : images.map((_, index) => `<IMAGE_REF_${index}>`).join(" ");
    const videoTags = mode === "reference" ? (options?.videos || []).map((_, index) => `<VIDEO_REF_${index}>`).join(" ") : "";
    input.push({ type: "text", text: [imageTags, videoTags, prompt].filter(Boolean).join(" ") });
    const resolution = normalizeVideoResolution(config.vquality).toLowerCase();
    const seconds = Math.max(3, Math.min(10, Number(config.videoSeconds) || 6));
    const ratio = videoAspectRatio(config.size);
    try {
        const body = {
            model: modelOptionName(model).replace(/^models\//, ""),
            input,
            response_format: { type: "video", aspect_ratio: ratio === "9:16" ? ratio : "16:9",
                resolution: resolution === "360p" || resolution === "1080p" ? resolution : resolution === "4kp" || resolution === "2160p" ? "4k" : "720p",
                duration: `${seconds}s`, delivery: "uri" },
            // Official synchronous unary mode avoids a separate Interactions GET;
            // Google's retrieval endpoint has reports of rejecting otherwise valid keys.
            background: false,
            // URI video delivery requires storage even for a synchronous interaction.
            store: true,
            stream: false,
        };
        const cached = await backgroundVideo(model, omniVideoUrl(config), body, geminiVideoHeaders(config), options, "omni-video");
        if (cached) return cached;
        await recordGenerationSubmitted(options?.background?.billing);
        const interaction = (await axios.post<OmniInteraction>(omniVideoUrl(config), body, { headers: geminiVideoHeaders(config), signal: options?.signal })).data;
        if (interaction.error) throw new Error(interaction.error.message || "Omni generation failed");
        const output = omniVideoOutput(interaction);
        if (output) {
            const id = nanoid();
            pluginVideoResults.set(id, await omniResult(output, config, options));
            return { id, provider: "plugin", model };
        }
        // Synchronous Omni creation must return the video in this response.
        // An interaction ID alone does not justify switching to the broken GET endpoint.
        throw new Error(`Omni 同步请求未返回视频：status=${interaction.status || "unknown"}，interactionId=${interaction.id || "none"}。已停止，未再次提交生成任务；请检查原始 POST 响应。`);
    } catch (error) { throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed"))); }
}
async function pollOmniVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const interaction = (await axios.get<OmniInteraction>(omniVideoUrl(config, task.id), { headers: geminiVideoHeaders(config), signal: options?.signal })).data;
        if (interaction.error || interaction.status === "failed" || interaction.status === "cancelled" || interaction.status === "incomplete") return { status: "failed", error: interaction.error?.message || "Omni generation failed" };
        if (interaction.status !== "completed") return { status: "pending" };
        const output = omniVideoOutput(interaction);
        return output ? { status: "completed", result: await omniResult(output, config, options) } : { status: "failed", error: apiText("noPlayableVideo") };
    } catch (error) {
        const detail = readAxiosError(error, apiText("videoTaskQueryFailed"));
        if (/API key not valid/i.test(detail)) {
            throw new Error(`Omni 任务已创建，但 Google Interactions 查询接口返回认证错误（目前有同类官方社区报告）。这不代表你的 Key 一定无效。详情：${detail}`);
        }
        throw new Error(`Omni 任务查询失败：${detail}`);
    }
}
async function createGeminiVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const images = await Promise.all(references.map((image) => imageToDataUrl(image)));
    const videos = await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    const mode = resolveVideoMode(config.videoMode, images.length);
    const instance: Record<string, unknown> = { prompt };
    if (mode === "frames") {
        if (images[0]) instance.image = parseDataUrlInline(images[0]);
        if (images[1]) instance.lastFrame = parseDataUrlInline(images[1]);
    } else {
        instance.referenceImages = images.map((dataUrl) => ({ image: parseDataUrlInline(dataUrl), referenceType: "asset" }));
    }
    if (videos[0]) instance.video = await fileToGeminiInline(videos[0]);
    if (audios[0]) instance.audio = await fileToGeminiInline(audios[0]);
    try {
        const body = {
            instances: [instance],
            parameters: {
                aspectRatio: videoAspectRatio(config.size),
                durationSeconds: Number(normalizeVideoSeconds(config.videoSeconds)) || 8,
                resolution: normalizeVideoResolution(config.vquality),
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                addWatermark: boolConfig(config.videoWatermark, false),
            },
        };
        const cached = await backgroundVideo(model, geminiVideoUrl(config, model, "predictLongRunning"), body, geminiVideoHeaders(config), options, "gemini-video");
        if (cached) return cached;
        await recordGenerationSubmitted(options?.background?.billing);
        const created = unwrapEnvelope((await axios.post<ApiEnvelope<GeminiVideoOperation>>(geminiVideoUrl(config, model, "predictLongRunning"), body, { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("noVideoTask"));
        if (!created.name) throw new Error(apiText("noVideoTaskId"));
        return { id: created.name, provider: "gemini", model };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
    }
}

async function pollGeminiVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const state = unwrapEnvelope((await axios.get<ApiEnvelope<GeminiVideoOperation>>(geminiOperationUrl(config, task.id), { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("videoTaskQueryFailed"));
        if (state.error) return { status: "failed", error: readApiErrorMessage(state.error.message) || apiText("videoGenerationFailed") };
        if (!state.done) return { status: "pending" };
        const uri = state.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
        if (!uri) return { status: "failed", error: apiText("noPlayableVideo") };
        const url = uri.includes("key=") ? uri : `${uri}${uri.includes("?") ? "&" : "?"}key=${config.apiKey}`;
        return { status: "completed", result: await videoResultFromUrl(url, options) };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

function assertVideoConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("videoModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
}

function geminiVideoBaseUrl(config: Pick<AiConfig, "baseUrl">) {
    const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    return lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/v1beta") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1beta`;
}

function geminiVideoUrl(config: Pick<AiConfig, "baseUrl">, model: string, action: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/models/${encodeURIComponent(modelOptionName(model).replace(/^models\//, ""))}:${action}`);
}

function geminiOperationUrl(config: Pick<AiConfig, "baseUrl">, name: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/${name.replace(/^\//, "")}`);
}

function geminiVideoHeaders(config: Pick<AiConfig, "apiKey">) {
    return { "x-goog-api-key": config.apiKey, "Content-Type": "application/json" };
}

function videoAspectRatio(size: string) {
    const ratio = inferVideoRatio(size);
    return ratio === "auto" ? "16:9" : ratio;
}

function parseDataUrlInline(dataUrl: string, fallbackType = "image/png"): GeminiInlineData {
    const match = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    return { bytesBase64Encoded: match?.[2] || "", mimeType: match?.[1] || fallbackType };
}

async function fileToGeminiInline(file: File): Promise<GeminiInlineData> {
    return parseDataUrlInline(await readFileAsDataUrl(file), file.type || "application/octet-stream");
}

async function referenceMediaToFile(item: { name: string; type?: string; url?: string; storageKey?: string }, fallbackName: string, errorKey: "invalidReferenceVideo" | "invalidReferenceAudio", options?: RequestOptions) {
    let blob = item.storageKey ? await getMediaBlob(item.storageKey) : null;
    if (!blob) {
        const url = item.storageKey ? await resolveMediaUrl(item.storageKey, item.url || "") : item.url || "";
        if (!url) throw new Error(apiText(errorKey));
        try {
            blob = await (await fetch(url, { signal: options?.signal })).blob();
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            throw new Error(apiText(errorKey));
        }
    }
    if (!blob.size) throw new Error(apiText(errorKey));
    return new File([blob], item.name || fallbackName, { type: item.type || blob.type || "application/octet-stream" });
}

function normalizeVideoSeconds(value: string) {
    return clampVideoSeconds(value);
}

function resolveVideoMode(mode: string | undefined, imageCount: number) {
    if (mode === "reference" || imageCount > 2) return "reference";
    return "frames";
}

function normalizeVideoSize(value: string, resolution?: string) {
    if (value === "auto") return null;
    if (/^\d+x\d+$/.test(value || "")) return value;
    const ratio = inferVideoRatio(value || "16:9");
    if (ratio === "auto") return null;
    return computeVideoSize(resolution || "720", ratio);
}

function normalizeVideoResolution(value: string) {
    if (value === "low") return "480p";
    if (value === "auto" || value === "high" || value === "medium") return "720p";
    const resolution = value.replace(/p$/i, "") || "720";
    return `${resolution}p`;
}

function unwrapVideoResponse(payload: ApiVideoResponse) {
    if (payload && "data" in payload && payload.data && !("code" in payload)) return payload.data;
    return unwrapEnvelope(payload, apiText("noVideoTask"));
}

function unwrapEnvelope<T>(payload: ApiEnvelope<T>, emptyMessage: string): T {
    if (!payload) throw new Error(emptyMessage);
    if (typeof payload === "object" && "code" in payload && payload.code !== undefined) {
        if (payload.code !== 0 && payload.code !== "0") throw new Error(readApiErrorMessage(payload) || apiText("requestFailed"));
        if (!payload.data) throw new Error(emptyMessage);
        return payload.data;
    }
    return payload as T;
}

function videoResultUrl(payload: VideoResponse) {
    return [payload.video_url, payload.result_url, payload.url, payload.content?.video_url, payload.content?.url].find((url) => typeof url === "string" && (isPublicMediaUrl(url) || /\.mp4(\?|#|$)/i.test(url)));
}

function readApiErrorMessage(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            const inner = readApiErrorMessage(parsed) || value;
            if (inner === value && typeof parsed === "object" && Object.keys(parsed).length === 0) return "";
            return inner;
        } catch {
            if (/<[a-z][\s\S]*>/i.test(value)) return apiText("htmlError", { preview: `${value.slice(0, 80)}...` });
            return value;
        }
    }
    if (typeof value !== "object") return "";
    const payload = value as { msg?: unknown; message?: unknown; error?: unknown; detail?: unknown };
    // error may be a string or an object containing a message.
    const errorMsg =
        typeof payload.error === "string"
            ? payload.error
            : (payload.error as { message?: unknown })?.message;
    return (
        readApiErrorMessage(payload.msg) ||
        readApiErrorMessage(payload.message) ||
        readApiErrorMessage(errorMsg) ||
        readApiErrorMessage(payload.detail) ||
        ""
    );
}

function readAxiosError(error: unknown, fallback: string) {
    if (axios.isCancel(error)) return apiText("requestCanceled");
    if (axios.isAxiosError<{ error?: { message?: string }; msg?: string; message?: string; code?: number | string }>(error)) {
        if (!error.response && error.code === "ERR_NETWORK") return apiText("requestFailed");
        const responseData = error.response?.data;
        return readApiErrorMessage(responseData) || statusMessage(error.response?.status, fallback);
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? readApiErrorMessage(error.message) || error.message : fallback;
}

function statusMessage(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 429) return apiText("rateLimited");
    return status ? `${fallback}（${status}）` : fallback;
}

export async function assertVideoBlob(blob: Blob) {
    if (!blob.size || /text\/html/i.test(blob.type)) throw new Error("视频结果为空或返回 HTML 错误页，未重新生成。");
    if (!blob.type.includes("json")) return;
    let payload: { code?: number; msg?: string; error?: { message?: string } };
    try {
        payload = JSON.parse(await blob.text()) as { code?: number; msg?: string; error?: { message?: string } };
    } catch {
        return;
    }
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(readApiErrorMessage(payload) || apiText("videoDownloadFailed"));
    if (payload.error?.message) throw new Error(readApiErrorMessage(payload.error.message) || payload.error.message);
}

function isPublicMediaUrl(value: string) {
    return /^https?:\/\//i.test(value || "");
}

function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
        );
    });
}
