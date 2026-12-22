import { acknowledgeBackgroundTask, backgroundTasks, waitBackgroundTask, type BackgroundTask } from "./api/background-tasks";
import { parseGeminiAudioResponse } from "./api/gemini-audio";
import { assertAudioBlob, audioPluginBlob, storeGeneratedAudio } from "./api/audio";
import { assertVideoBlob, storeGeneratedVideo, videoPluginResult } from "./api/video";
import { isReplayablePluginScript, normalizePluginImages, runModelPlugin } from "./api/model-plugin";
import { resolveModelRequestConfig, useConfigStore } from "@/stores/use-config-store";
import { parseBackgroundText, parseGeminiImagePayload, parseImagePayload } from "./api/image";
import { uploadImage } from "./image-storage";
import { audioMetadata, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import type { CanvasNodeData, CanvasNodeImage, CanvasNodeText, CanvasNodeVideo } from "@/types/canvas";
import { normalizeVideoResultBlob } from "@/lib/video-result-blob";
import { recordReceivedGeneration } from "./generation-cost";
import { isSeedanceDraftScript, isVolcengineSeedanceScript } from "@/lib/script-video-profile";

async function recordRecoveredCost(task: BackgroundTask, saved: CanvasNodeData) {
    const result = task.itemId ? saved.metadata?.images?.find((item) => item.id === task.itemId) || saved.metadata?.videos?.find((item) => item.id === task.itemId) || saved.metadata?.texts?.find((item) => item.id === task.itemId) : saved.metadata;
    if (result?.status === "success") await recordReceivedGeneration(task.billing, result);
}

// Merge only this task's slot: parallel image/text tasks must not overwrite each other.
export function applyBackgroundResult(node: CanvasNodeData, task: BackgroundTask, saved: CanvasNodeData): CanvasNodeData {
    if (task.itemId && task.kind.endsWith("image")) {
        const image = saved.metadata?.images?.find((item) => item.id === task.itemId);
        if (!image) return node;
        const images = (node.metadata?.images || task.snapshot.metadata?.images || []).map((item) => item.id === image.id ? image : item);
        const primary = !node.metadata?.primaryImageId || node.metadata.primaryImageId === image.id;
        return { ...node, metadata: { ...node.metadata, ...(primary ? { ...imageMetadata({ url: image.content, storageKey: image.storageKey!, width: image.naturalWidth, height: image.naturalHeight, bytes: image.bytes, mimeType: image.mimeType }), primaryImageId: image.id } : {}), images, status: images.some((item) => item.status === "loading") ? "loading" : "success", errorDetails: undefined } };
    }
    if (task.itemId && task.kind.endsWith("video")) {
        const video = saved.metadata?.videos?.find((item) => item.id === task.itemId);
        if (!video) return node;
        const existing = node.metadata?.videos || task.snapshot.metadata?.videos || [];
        const videos = existing.some((item) => item.id === video.id) ? existing.map((item) => item.id === video.id ? video : item) : [...existing, video];
        const primary = !node.metadata?.primaryVideoId || node.metadata.primaryVideoId === video.id || !node.metadata?.content;
        return {
            ...node,
            metadata: {
                ...node.metadata,
                ...(primary ? {
                    ...videoMetadata({ url: video.content, storageKey: video.storageKey!, width: video.naturalWidth, height: video.naturalHeight, bytes: video.bytes, mimeType: video.mimeType, durationMs: video.durationMs }),
                    ...(video.seedanceDraftTaskId ? { seedanceDraft: true, seedanceDraftTaskId: video.seedanceDraftTaskId } : {}),
                    primaryVideoId: video.id,
                } : {}),
                videos,
                status: videos.some((item) => item.status === "loading") ? "loading" : "success",
                errorDetails: undefined,
            },
        };
    }
    if (task.itemId && task.kind.endsWith("text")) {
        const text = saved.metadata?.texts?.find((item) => item.id === task.itemId);
        if (!text) return node;
        const texts = (node.metadata?.texts || task.snapshot.metadata?.texts || []).map((item) => item.id === text.id ? text : item);
        const primaryId = node.metadata?.primaryTextId || text.id;
        return { ...node, metadata: { ...node.metadata, texts, primaryTextId: primaryId, content: texts.find((item) => item.id === primaryId)?.content || text.content, status: texts.some((item) => item.status === "loading") ? "loading" : "success", errorDetails: undefined } };
    }
    return { ...node, metadata: { ...node.metadata, ...saved.metadata, status: "success", errorDetails: undefined } };
}

export async function recoverBackgroundResult(task: BackgroundTask, node: CanvasNodeData, signal: AbortSignal) {
    if (task.saved) {
        await recordRecoveredCost(task, task.saved);
        return applyBackgroundResult(node, task, task.saved);
    }
    let pluginResult: unknown;
    if (task.plugin) {
        const plugin = task.plugin;
        const known = isReplayablePluginScript(plugin.capability, plugin.script);
        if (!known) {
            // Explicit video-protocol scripts leave the final downloaded video in RAM.
            // Read that receipt only: never replay uploads, user JS or generation POSTs.
            const receipts = (await backgroundTasks(task.projectId, true)).filter((entry) => entry.nodeId === task.nodeId && entry.itemId === task.itemId && Boolean(entry.superseded) === Boolean(task.superseded) && (!task.billing || entry.billing?.id === task.billing.id));
            if (task.kind !== "plugin-video" || plugin.capability !== "video" || receipts.length !== 1) throw new Error("此脚本需专用结果解析（非单步视频任务）；后台结果仍保留，未运行脚本或重新生成。");
            const response = await waitBackgroundTask(task, signal);
            const contentType = (response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
            if (isVolcengineSeedanceScript(plugin.script) && contentType === "application/json") {
                const legacy = await response.json() as { video_url?: string; draft_task_id?: string; error?: string };
                if (!legacy?.video_url) throw new Error(legacy?.error || "后台响应未包含视频地址；暂存结果未释放，未重新生成。");
                pluginResult = { url: legacy.video_url, draftTaskId: legacy.draft_task_id, mimeType: /\.mov(?:\?|$)/i.test(legacy.video_url) ? "video/quicktime" : "video/mp4" };
            } else {
                const blob = await normalizeVideoResultBlob(await response.blob());
                const draftTaskId = isSeedanceDraftScript(plugin.script) && task.snapshot.metadata?.seedanceDraft ? response.headers.get("x-canvas-upstream-id") : null;
                if (isSeedanceDraftScript(plugin.script) && task.snapshot.metadata?.seedanceDraft && !draftTaskId) throw new Error("草稿文件已暂存，但后台未返回平台任务ID；请更新代理后再领取，未重新生成。");
                pluginResult = draftTaskId ? { blob, draftTaskId } : blob;
            }
        } else {
            const config = useConfigStore.getState().config;
            pluginResult = await runModelPlugin({ ...plugin, config: resolveModelRequestConfig(config, task.snapshot.metadata?.model || config.model), signal, background: { projectId: task.projectId, nodeId: task.nodeId, itemId: task.itemId, billing: task.billing, superseded: task.superseded, snapshot: () => node, replay: true } });
        }
    }
    const response = task.plugin ? undefined : await waitBackgroundTask(task, signal);
    let saved: CanvasNodeData;
    if (task.kind.endsWith("audio")) {
        const config = useConfigStore.getState().config;
        const resolved = resolveModelRequestConfig(config, task.snapshot.metadata?.model || config.model);
        let result = task.plugin ? await audioPluginBlob(pluginResult, node.metadata?.audioFormat || "mp3") : task.kind === "gemini-audio" ? await parseGeminiAudioResponse(await response!.json(), task.format || "audio/wav", { signal, baseUrl: resolved.baseUrl, apiKey: resolved.apiKey }) : await response!.blob();
        if (result instanceof Blob) {
            await assertAudioBlob(result);
            if (!result.type.startsWith("audio/")) result = new Blob([result], { type: task.format || "audio/mpeg" });
        }
        const audio = await storeGeneratedAudio(result);
        saved = { ...node, metadata: { ...node.metadata, ...audioMetadata(audio), errorDetails: undefined } };
    } else if (task.kind.endsWith("image")) {
        const payload = task.plugin ? undefined : await response!.json();
        const image = task.plugin ? { id: task.itemId || node.id, dataUrl: normalizePluginImages(pluginResult)[0] } : (task.kind === "gemini-image" ? parseGeminiImagePayload(payload) : parseImagePayload(payload, task.snapshot.metadata?.gptImage?.format))[0];
        if (!image?.dataUrl) throw new Error("后台结果未包含可识别的图片，未重新生成。");
        const uploaded = await uploadImage(image.dataUrl, { signal });
        const item: CanvasNodeImage = { id: task.itemId || image.id, status: "success", content: uploaded.url, storageKey: uploaded.storageKey, naturalWidth: uploaded.width, naturalHeight: uploaded.height, bytes: uploaded.bytes, mimeType: uploaded.mimeType };
        saved = { ...node, metadata: { ...node.metadata, ...imageMetadata(uploaded), ...(task.itemId ? { images: [item], primaryImageId: item.id } : {}), errorDetails: undefined } };
    } else if (task.kind.endsWith("video")) {
        const result = task.plugin ? videoPluginResult(pluginResult) : { blob: await response!.blob() };
        if (result.blob) await assertVideoBlob(result.blob);
        const video = await storeGeneratedVideo(result);
        if (!video.storageKey) throw new Error("视频已生成，但文件尚未成功保存到浏览器。后台结果仍保留，未重新生成。");
        const isDraft = Boolean(task.snapshot.metadata?.seedanceDraft ?? node.metadata?.seedanceDraft);
        const item: CanvasNodeVideo | undefined = task.itemId ? {
            id: task.itemId,
            status: "success",
            content: video.url,
            storageKey: video.storageKey,
            naturalWidth: video.width || 0,
            naturalHeight: video.height || 0,
            bytes: video.bytes,
            mimeType: video.mimeType || "video/mp4",
            durationMs: video.durationMs,
            ...(result.draftTaskId && isDraft ? { seedanceDraftTaskId: result.draftTaskId } : {}),
        } : undefined;
        saved = { ...node, metadata: { ...node.metadata, ...videoMetadata(video), ...(result.draftTaskId && isDraft ? { seedanceDraft: true, seedanceDraftTaskId: result.draftTaskId } : {}), ...(item ? { videos: [item], primaryVideoId: item.id } : {}), errorDetails: undefined } };
    } else {
        const content = task.plugin ? String(pluginResult ?? "").trim() : await parseBackgroundText(response!, task.kind);
        if (!content) throw new Error("后台任务未返回文字内容，未重新生成。");
        const text: CanvasNodeText = { id: task.itemId || node.id, content, status: "success" };
        saved = { ...node, metadata: { ...node.metadata, content, status: "success", ...(task.itemId ? { texts: [text], primaryTextId: text.id } : {}), errorDetails: undefined } };
    }
    signal.throwIfAborted();
    await recordRecoveredCost(task, saved);
    await acknowledgeBackgroundTask(task, saved);
    return applyBackgroundResult(node, task, saved);
}
