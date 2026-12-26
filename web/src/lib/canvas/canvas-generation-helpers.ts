import { defaultConfig, resolveChannelSeedanceConfig, resolveModelChannel, resolveModelForCapability, resolveModelScript, type AiConfig } from "@/stores/use-config-store";
import { isSeedance25AssetsScript, seedanceSeriesCapabilities } from "@/lib/script-video-profile";
import { tencentVodCapabilities } from "@/lib/tencent-vod";
import { imageFileExtension } from "@/lib/gpt-image";
import i18n from "@/i18n";
import { getImageBlob, resolveImageUrl, storedImageKeys, uploadImage } from "@/services/image-storage";
import { getMediaBlob, storedMediaKeys } from "@/services/file-storage";
import { DEFAULT_VIDEO_RATIO } from "@/lib/media-size";
import { imageMetadata, referenceUrl } from "@/lib/canvas/canvas-node-factory";
import type { NodeGenerationInput } from "@/components/canvas/canvas-node-generation";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import type { CanvasImageAngleParams } from "@/components/canvas/canvas-node-angle-dialog";
import type { ReferenceImage } from "@/types/image";
import { CanvasNodeType, type CanvasAssistantSession, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

export function imageExtension(dataUrl: string, mimeType?: string) {
    return imageFileExtension(mimeType || dataUrl.match(/^data:([^;]+)/)?.[1]);
}

export function audioExtension(mimeType?: string) {
    if (mimeType?.includes("mulaw")) return "ulaw";
    if (mimeType?.includes("alaw")) return "alaw";
    if (mimeType?.includes("l16")) return "pcm";
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

export function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

export async function resolveMetadataReferences(metadata: CanvasNodeMetadata) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            const dataUrl = url.startsWith("image:") ? await resolveImageUrl(url, "") : url;
            return dataUrl ? { id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: url.startsWith("image:") ? url : undefined } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

export const MISSING_LOCAL_FILE_ERROR = "本地文件已丢失（可能已在历史中删除）";

export function markNodesWithDeletedStorageKeys(nodes: CanvasNodeData[], deletedKeys: Set<string>): CanvasNodeData[] {
    if (!deletedKeys.size) return nodes;
    let changed = false;
    const next = nodes.map((node) => {
        const metadata = node.metadata;
        if (!metadata) return node;
        if (node.type === CanvasNodeType.Audio) {
            if (!metadata.storageKey || !deletedKeys.has(metadata.storageKey)) return node;
            changed = true;
            return { ...node, metadata: { ...metadata, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR } };
        }
        if (node.type === CanvasNodeType.Video) {
            let videosChanged = false;
            const videos = metadata.videos?.map((video) => {
                if (!video.storageKey || !deletedKeys.has(video.storageKey)) return video;
                videosChanged = true;
                return { ...video, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR };
            });
            const rootMissing = Boolean(metadata.storageKey && deletedKeys.has(metadata.storageKey));
            if (!rootMissing && !videosChanged) return node;
            changed = true;
            if (videos?.length) {
                const primaryId = metadata.primaryVideoId || videos[0]?.id;
                const primary = videos.find((video) => video.id === primaryId);
                return { ...node, metadata: { ...metadata, videos, content: rootMissing || primary?.status === "error" ? "" : metadata.content, ...(videos.length === 1 && primary?.status === "error" ? { status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR } : {}) } };
            }
            return { ...node, metadata: { ...metadata, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR } };
        }
        if (node.type === CanvasNodeType.Image) {
            let imagesChanged = false;
            const images = metadata.images?.map((image) => {
                if (!image.storageKey || !deletedKeys.has(image.storageKey)) return image;
                imagesChanged = true;
                return { ...image, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR };
            });
            const rootMissing = Boolean(metadata.storageKey && deletedKeys.has(metadata.storageKey));
            if (!rootMissing && !imagesChanged) return node;
            changed = true;
            if (images?.length) {
                const primaryId = metadata.primaryImageId || images[0]?.id;
                const primary = images.find((image) => image.id === primaryId);
                return { ...node, metadata: { ...metadata, images, content: rootMissing || primary?.status === "error" ? "" : metadata.content, ...(images.length === 1 && primary?.status === "error" ? { status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR } : {}) } };
            }
            return { ...node, metadata: { ...metadata, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR } };
        }
        return node;
    });
    return changed ? next : nodes;
}

export async function hydrateCanvasImages(nodes: CanvasNodeData[]) {
    const [mediaKeys, imageKeys] = await Promise.all([
        storedMediaKeys().catch(() => new Set<string>()),
        storedImageKeys().catch(() => new Set<string>()),
    ]);
    const hasImage = async (key: string) => imageKeys.has(key) || Boolean(await getImageBlob(key).catch(() => null));
    const hasMedia = async (key: string) => mediaKeys.has(key) || Boolean(await getMediaBlob(key).catch(() => null));
    const clearMissingError = <T extends { status?: string; errorDetails?: string }>(target: T): T =>
        target.status === "error" && target.errorDetails === MISSING_LOCAL_FILE_ERROR
            ? { ...target, status: "success", errorDetails: undefined }
            : target;
    return Promise.all(
        nodes.map(async (node) => {
            const metadata = node.metadata;
            const content = metadata?.content;
            if (node.type === CanvasNodeType.Audio && metadata?.storageKey) {
                if (!(await hasMedia(metadata.storageKey))) return { ...node, metadata: { ...metadata, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR } };
                return { ...node, metadata: clearMissingError({ ...metadata, content: metadata.storageKey }) };
            }
            if (node.type === CanvasNodeType.Video && metadata) {
                const videos = await Promise.all(
                    (metadata.videos || []).map(async (video) => {
                        if (!video.storageKey) return video;
                        if (!(await hasMedia(video.storageKey))) return { ...video, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR };
                        return clearMissingError({ ...video, content: video.storageKey });
                    }),
                );
                if (metadata.storageKey) {
                    if (!(await hasMedia(metadata.storageKey))) {
                        if (videos.length > 1) return { ...node, metadata: { ...metadata, content: "", videos } };
                        return { ...node, metadata: { ...metadata, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR, ...(videos.length ? { videos } : {}) } };
                    }
                    return { ...node, metadata: clearMissingError({ ...metadata, content: metadata.storageKey, ...(videos.length ? { videos } : {}) }) };
                }
                if (videos.length) return { ...node, metadata: { ...metadata, videos } };
                return node;
            }
            if (node.type !== CanvasNodeType.Image || !metadata || (!content && !metadata.storageKey && !metadata.images?.length)) return node;
            const images = await Promise.all(
                (metadata.images || []).map(async (image) => {
                    if (!image.storageKey) return image;
                    if (!(await hasImage(image.storageKey))) return { ...image, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR };
                    return clearMissingError({ ...image, content: image.storageKey });
                }),
            );
            if (metadata.storageKey) {
                if (!(await hasImage(metadata.storageKey))) {
                    if (images.length > 1) return { ...node, metadata: { ...metadata, content: "", images } };
                    return { ...node, metadata: { ...metadata, content: "", status: "error" as const, errorDetails: MISSING_LOCAL_FILE_ERROR, ...(images.length ? { images } : {}) } };
                }

                return { ...node, metadata: clearMissingError({ ...metadata, content: metadata.storageKey, ...(images.length ? { images } : {}) }) };
            }
            if (images.length) return { ...node, metadata: { ...metadata, images } };
            if (!content?.startsWith("data:image/")) return node;
            return { ...node, metadata: { ...metadata, ...imageMetadata(await uploadImage(content)) } };
        }),
    );
}

export async function hydrateAssistantImages(sessions: CanvasAssistantSession[]) {
    const hydrateItem = async <T extends { dataUrl?: string; storageKey?: string }>(item: T) => {
        if (item.storageKey) return { ...item, dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl) };
        if (item.dataUrl?.startsWith("data:image/")) {
            const image = await uploadImage(item.dataUrl);
            return { ...item, dataUrl: image.url, storageKey: image.storageKey };
        }
        return item;
    };
    return Promise.all(
        sessions.map(async (session) => ({
            ...session,
            messages: await Promise.all(
                session.messages.map(async (message) => ({
                    ...message,
                    references: await Promise.all((message.references || []).map(hydrateItem)),
                })),
            ),
        })),
    );
}

export const VIDEO_GENERATION_COUNT_MAX = 4;

export function getVideoGenerationCount(count?: string | number) {
    return Math.max(1, Math.min(VIDEO_GENERATION_COUNT_MAX, Math.floor(Math.abs(Number(count)) || 1)));
}

export function getGenerationCount(count: string) {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

export function getInputSummary(inputs: NodeGenerationInput[]) {
    const resources = [...new Map(inputs.flatMap((input) => (input.type === "group" ? input.children : [input])).map((input) => [input.nodeId, input])).values()];
    return {
        textCount: resources.filter((input) => input.type === "text").length,
        imageCount: resources.filter((input) => input.type === "image").length,
        videoCount: resources.filter((input) => input.type === "video").length,
        audioCount: resources.filter((input) => input.type === "audio").length,
    };
}

export function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasNodeGenerationMode): AiConfig {
    const model = resolveModelForCapability(config, node?.metadata?.model, mode);
    const channel = resolveModelChannel(config, model);
    const seedance = resolveChannelSeedanceConfig(config, channel);
    const series = seedanceSeriesCapabilities(resolveModelScript(config, model), model);
    const vod = channel.apiFormat === "tencent-vod" ? tencentVodCapabilities(model) : undefined;
    const draft = vod && !vod.draft || series && (!series.v25 || (node?.metadata?.seedanceTaskType || seedance.taskType) === "edit") ? false : node?.metadata?.seedanceDraft ?? seedance.draft;
    const taskType = node?.metadata?.seedanceTaskType || seedance.taskType;
    const seriesEdit = series?.v25 && taskType === "edit";
    const vodAdaptive = seriesEdit || (vod?.pro || isSeedance25AssetsScript(resolveModelScript(config, model))) && ["edit", "extend"].includes(taskType);
    return {
        ...config,
        model,
        seedanceChannelId: channel.id,
        reasoningEffort: node?.metadata?.reasoningEffort || config.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node?.metadata?.quality || config.quality || defaultConfig.quality,
        geminiImageSize: node?.metadata?.geminiImageSize ?? config.geminiImageSize,
        gptImage: node?.metadata?.gptImage ?? config.gptImage,
        geminiAspectRatio: node?.metadata?.geminiAspectRatio ?? config.geminiAspectRatio,
        geminiThinkingLevel: node?.metadata?.geminiThinkingLevel ?? config.geminiThinkingLevel,
        size: vodAdaptive ? "auto" : mode === "video" ? (node?.metadata?.size || DEFAULT_VIDEO_RATIO) : (node?.metadata?.size || config.size || defaultConfig.size),
        background: node?.metadata?.background ?? config.background ?? defaultConfig.background,
        videoSeconds: seriesEdit ? "0" : vodAdaptive && taskType === "edit" ? "-1" : node?.metadata?.seconds || config.videoSeconds || defaultConfig.videoSeconds,
        vquality: vod?.draft && draft ? "480" : node?.metadata?.vquality || config.vquality || defaultConfig.vquality,
        videoGenerateAudio: node?.metadata?.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node?.metadata?.videoMode || config.videoMode || defaultConfig.videoMode,
        seedance: {
            ...seedance,
            draft,
            taskType,
            seed: node?.metadata?.seedanceSeed ?? seedance.seed,
            cameraFixed: node?.metadata?.seedanceCameraFixed ?? seedance.cameraFixed,
            returnLastFrame: node?.metadata?.seedanceReturnLastFrame ?? seedance.returnLastFrame,
            outputFormat: node?.metadata?.seedanceOutputFormat ?? seedance.outputFormat,
            searchEnabled: node?.metadata?.seedanceSearchEnabled ?? seedance.searchEnabled,
            videoDuration: node?.metadata?.seedanceVideoDuration ?? seedance.videoDuration,
            draftTaskId: undefined,
            formalResolution: node?.metadata?.seedanceFormalResolution,
            enable25Controls: node?.metadata?.seedance25Controls ?? seedance.enable25Controls,
        },
        audioVoice: node?.metadata?.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        geminiAudio: node?.metadata?.geminiAudio ?? config.geminiAudio,
        audioFormat: node?.metadata?.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node?.metadata?.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node?.metadata?.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        count: String(node?.metadata?.count || (mode === "image" ? config.canvasImageCount || config.count : config.count) || defaultConfig.count),
    };
}

export function hasResumableVideoTask(node: CanvasNodeData) {
    return node.type === CanvasNodeType.Video && (Boolean(node.metadata?.videoTaskId && !node.metadata?.content) || Boolean(node.metadata?.videos?.some((video) => video.videoTaskId && !video.content)));
}

export function resetInterruptedGeneration(nodes: CanvasNodeData[], backgroundNodeIds = new Set<string>()) {
    return nodes.map((node) =>
        node.metadata?.status === "loading"
            ? hasResumableVideoTask(node) || backgroundNodeIds.has(node.id)
                ? node
                : {
                      ...node,
                      metadata: {
                          ...node.metadata,
                          status: "error" as const,
                          errorDetails: i18n.t("canvas.generation.interrupted"),
                          images: node.metadata.images?.map((image) => (image.status === "loading" ? { ...image, status: "error" as const, errorDetails: i18n.t("canvas.generation.interrupted") } : image)),
                          videos: node.metadata.videos?.map((video) => (video.status === "loading" ? { ...video, status: "error" as const, errorDetails: i18n.t("canvas.generation.interrupted") } : video)),
                          texts: node.metadata.texts?.map((text) => (text.status === "loading" ? { ...text, status: "error" as const, errorDetails: i18n.t("canvas.generation.interrupted") } : text)),
                      },
                  }
            : node,
    );
}

export function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === i18n.t("common.requestCanceled") || error.name === "AbortError");
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    while (queue.length) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === CanvasNodeType.Config) return node;
        connections.filter((connection) => connection.toNodeId === id).forEach((connection) => queue.push(connection.fromNodeId));
    }
    return null;
}

export function sourceNodeReferenceImages(node: CanvasNodeData | null) {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
        },
    ];
}

export function isAudioFile(file: File) {
    return file.type.startsWith("audio/") || /\.(mp3|wav|wave|aac|adts|m4a|m4b|ogg|oga|opus|flac|aiff?|aifc|wma|amr|caf)$/i.test(file.name);
}

export function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal = params.horizontalAngle === 0 ? i18n.t("canvas.generation.front") : params.horizontalAngle > 0 ? i18n.t("canvas.generation.rotateRight", { angle: params.horizontalAngle }) : i18n.t("canvas.generation.rotateLeft", { angle: Math.abs(params.horizontalAngle) });
    const pitch = params.pitchAngle === 0 ? i18n.t("canvas.generation.level") : params.pitchAngle > 0 ? i18n.t("canvas.generation.topDown", { angle: params.pitchAngle }) : i18n.t("canvas.generation.lowAngle", { angle: Math.abs(params.pitchAngle) });
    return i18n.t("canvas.generation.angleLabel", { horizontal, pitch, distance: params.cameraDistance.toFixed(1), lens: i18n.t(params.wideAngle ? "canvas.editors.wide" : "canvas.editors.standard") });
}

export function buildAnglePrompt(params: CanvasImageAngleParams) {
    return i18n.t("canvas.generation.anglePrompt", { angle: buildAngleLabel(params) });
}
