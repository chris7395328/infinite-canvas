import localforage from "localforage";

import { nanoid } from "nanoid";
import i18n from "@/i18n";
import { withLocalProxy } from "@/stores/use-config-store";
import { createImageThumbnail } from "@/lib/image-thumbnail";
import { sanitizeSvg } from "@/lib/safe-svg";

export type UploadedImage = {
    url: string;
    storageKey?: string;
    width: number;
    height: number;
    bytes: number;
    mimeType: string;
};

const store = localforage.createInstance({ name: "infinite-canvas", storeName: "image_files" });
const previewStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_previews" });
const imageLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_generation_logs" });
const videoLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "video_generation_logs" });
const objectUrls = new Map<string, string>();
const previewUrls = new Map<string, string>();
const previewReady = new Set<string>();
const pendingPreviews = new Set<string>();
const inFlightImageKeys = new Set<string>();
const pendingResolves = new Map<string, Promise<string | null>>();
const previewListeners = new Set<() => void>();
let previewRevision = 0;
let releaseEpoch = 0;
let previewQueue: Promise<unknown> = Promise.resolve();
const IMAGE_PREVIEW_VERSION = 1;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const IMAGE_REMOTE_LOAD_TIMEOUT_MS = 10 * 60_000;
const IMAGE_DECODE_TIMEOUT_MS = 10_000;
const IMAGE_RESPONSE_ERROR = "ImageResponseError";
const IMAGE_TIMEOUT_ERROR = "ImageTimeoutError";

type StoredImagePreview = { version: number; blob?: Blob };

type ImageReadOptions = { signal?: AbortSignal };

export async function uploadImage(input: string | Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    if (typeof input !== "string") return storeImage(input, options);

    let blob: Blob;
    try {
        blob = await fetchImageBlob(input, options);
    } catch (error) {
        if (options?.signal?.aborted || isNamedError(error, IMAGE_RESPONSE_ERROR) || isNamedError(error, IMAGE_TIMEOUT_ERROR) || !/^https?:\/\//i.test(input)) throw error;
        const meta = await loadImageMeta(input, options, IMAGE_REMOTE_LOAD_TIMEOUT_MS);
        if (!meta) throw error;
        return { url: input, width: meta.width, height: meta.height, bytes: 0, mimeType: "" };
    }
    return storeImage(blob, options);
}

async function storeImage(blob: Blob, options?: ImageReadOptions): Promise<UploadedImage> {
    if (blob.type.split(";")[0] === "image/svg+xml") {
        blob = new Blob([sanitizeSvg(await blob.text())], { type: "image/svg+xml" });
    } else {
        const buffer = await blob.arrayBuffer();
        if (!buffer.byteLength) throw new Error(i18n.t("common.imageReadFailed"));
        blob = new Blob([buffer], { type: blob.type || "" });
    }
    const storageKey = `image:${nanoid()}`;
    const url = URL.createObjectURL(blob);
    inFlightImageKeys.add(storageKey);
    try {
        const meta = await loadImageMeta(url, options);
        if (!meta) throw new Error(i18n.t("common.imageReadFailed"));
        throwIfAborted(options?.signal);
        await store.setItem(storageKey, blob);
        const persisted = await store.getItem<Blob>(storageKey);
        if (!persisted || persisted.size !== blob.size) throw new Error(i18n.t("common.imageReadFailed"));
        throwIfAborted(options?.signal);
        objectUrls.set(storageKey, url);
        await storeImagePreview(storageKey, blob);
        return { url, storageKey, width: meta.width, height: meta.height, bytes: blob.size, mimeType: blob.type.startsWith("image/") ? blob.type : "" };
    } catch (error) {
        URL.revokeObjectURL(url);
        await store.removeItem(storageKey).catch(() => undefined);
        throw error;
    } finally {
        inFlightImageKeys.delete(storageKey);
    }
}

async function fetchImageBlob(url: string, options?: ImageReadOptions) {
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    if (options?.signal?.aborted) abort();
    else options?.signal?.addEventListener("abort", abort, { once: true });
    const timer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, IMAGE_DOWNLOAD_TIMEOUT_MS);
    try {
        const response = await fetch(withLocalProxy(url), { signal: controller.signal });
        if (!response.ok) throw namedError(IMAGE_RESPONSE_ERROR);
        return await response.blob();
    } catch (error) {
        if (timedOut) throw namedError(IMAGE_TIMEOUT_ERROR);
        if (options?.signal?.aborted) throw abortReason(options.signal);
        throw error;
    } finally {
        window.clearTimeout(timer);
        options?.signal?.removeEventListener("abort", abort);
    }
}

function loadImageMeta(url: string, options?: ImageReadOptions, timeoutMs = IMAGE_DECODE_TIMEOUT_MS) {
    return new Promise<{ width: number; height: number } | null>((resolve, reject) => {
        if (options?.signal?.aborted) return reject(abortReason(options.signal));
        const image = new Image();
        let settled = false;
        const finish = (value: { width: number; height: number } | null) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            options?.signal?.removeEventListener("abort", abort);
            image.onload = null;
            image.onerror = null;
            resolve(value);
        };
        const abort = () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            image.onload = null;
            image.onerror = null;
            reject(abortReason(options!.signal!));
        };
        const timer = window.setTimeout(() => finish(null), timeoutMs);
        options?.signal?.addEventListener("abort", abort, { once: true });
        image.onload = () => finish(image.naturalWidth && image.naturalHeight ? { width: image.naturalWidth, height: image.naturalHeight } : null);
        image.onerror = () => finish(null);
        image.src = url;
    });
}

function namedError(name: string) {
    const error = new Error(i18n.t("common.imageReadFailed"));
    error.name = name;
    return error;
}

function isNamedError(error: unknown, name: string) {
    return error instanceof Error && error.name === name;
}

function abortReason(signal: AbortSignal) {
    return signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw abortReason(signal);
}

export function isImageStorageKey(value?: string) {
    return Boolean(value && value.startsWith("image:"));
}

export async function storedImageKeys() {
    if (typeof store.keys === "function") return new Set(await store.keys());
    const keys = new Set<string>();
    await store.iterate((_, key) => {
        keys.add(key);
    });
    return keys;
}

export function cachedImageUrlFor(storageKey?: string) {
    return storageKey ? objectUrls.get(storageKey) : undefined;
}

export function releaseAllImageUrls(keepKeys?: ReadonlySet<string>) {
    releaseEpoch += 1;
    let changed = false;
    for (const [key, url] of Array.from(objectUrls.entries())) {
        if (keepKeys?.has(key)) continue;
        URL.revokeObjectURL(url);
        objectUrls.delete(key);
        changed = true;
    }
    if (changed) notifyPreviewListeners();
}

export async function resolveImageUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    let task = pendingResolves.get(storageKey);
    if (!task) {
        const epoch = releaseEpoch;
        task = (async () => {
            const blob = await store.getItem<Blob>(storageKey);
            const already = objectUrls.get(storageKey);
            if (already) return already;
            if (!blob) return null;
            if (epoch !== releaseEpoch && typeof document !== "undefined" && document.visibilityState === "hidden") return null;
            const url = URL.createObjectURL(blob);
            objectUrls.set(storageKey, url);
            notifyPreviewListeners();
            return url;
        })().finally(() => {
            if (pendingResolves.get(storageKey) === task) pendingResolves.delete(storageKey);
        });
        pendingResolves.set(storageKey, task);
    }
    return (await task) ?? fallback;
}

export function invalidateImageUrl(storageKey?: string, failedUrl?: string) {
    if (!storageKey || !failedUrl) return;
    const visible = typeof document === "undefined" || document.visibilityState !== "hidden";
    if (objectUrls.get(storageKey) === failedUrl) {
        URL.revokeObjectURL(failedUrl);
        objectUrls.delete(storageKey);
        notifyPreviewListeners();
        if (visible) void resolveImageUrl(storageKey);
    } else if (previewUrls.get(storageKey) === failedUrl) {
        URL.revokeObjectURL(failedUrl);
        previewUrls.delete(storageKey);
        previewReady.delete(storageKey);
        notifyPreviewListeners();
        if (visible) void resolveImageUrl(storageKey);
    }
}

export async function getImageBlob(storageKey: string) {
    return store.getItem<Blob>(storageKey);
}

// 缩略图按图片的 storageKey 另存一份 WebP，只放在本地 IndexedDB 里，不写进节点数据，也不参与导出和 WebDAV 同步。
export function previewUrlFor(storageKey?: string) {
    return storageKey ? previewUrls.get(storageKey) : undefined;
}

export function isImagePreviewChecked(storageKey?: string) {
    return Boolean(storageKey && previewReady.has(storageKey));
}

// 缩略图在后台补，生成完成后再让用到它的界面重渲染一次。
export function subscribeImagePreviews(listener: () => void) {
    previewListeners.add(listener);
    return () => {
        previewListeners.delete(listener);
    };
}

export function getImagePreviewRevision() {
    return previewRevision;
}

export function notifyImageSources() {
    notifyPreviewListeners();
}

function notifyPreviewListeners() {
    previewRevision += 1;
    previewListeners.forEach((listener) => listener());
}

export async function ensureImagePreview(storageKey?: string) {
    if (!storageKey) return undefined;
    const cached = previewUrls.get(storageKey);
    if (cached) return cached;
    if (previewReady.has(storageKey)) return undefined;
    const stored = await previewStore.getItem<StoredImagePreview>(storageKey).catch(() => null);
    if (stored?.version === IMAGE_PREVIEW_VERSION) {
        previewReady.add(storageKey);
        if (stored.blob) return cacheImagePreview(storageKey, stored.blob);
        notifyPreviewListeners();
        return undefined;
    }
    queueImagePreview(storageKey);
    return undefined;
}

// 缩略图生成排成一队，避免一次打开大量图片时同时解码。
function queueImagePreview(storageKey: string) {
    if (pendingPreviews.has(storageKey) || previewUrls.has(storageKey)) return;
    pendingPreviews.add(storageKey);
    previewQueue = previewQueue
        .then(async () => {
            const original = await getImageBlob(storageKey);
            if (original) await storeImagePreview(storageKey, original);
        })
        .catch(() => undefined)
        .finally(() => {
            pendingPreviews.delete(storageKey);
        });
}

async function storeImagePreview(storageKey: string, original: Blob) {
    let preview: Blob | undefined;
    try {
        preview = await createImageThumbnail(original);
    } catch {
        previewReady.add(storageKey);
        notifyPreviewListeners();
        return undefined;
    }
    await previewStore.setItem<StoredImagePreview>(storageKey, { version: IMAGE_PREVIEW_VERSION, blob: preview }).catch(() => undefined);
    previewReady.add(storageKey);
    if (preview) return cacheImagePreview(storageKey, preview);
    notifyPreviewListeners();
    return undefined;
}

function cacheImagePreview(storageKey: string, preview: Blob) {
    const previous = previewUrls.get(storageKey);
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(preview);
    previewUrls.set(storageKey, url);
    notifyPreviewListeners();
    return url;
}

async function deleteImagePreview(storageKey: string) {
    previewReady.delete(storageKey);
    const url = previewUrls.get(storageKey);
    if (url) {
        URL.revokeObjectURL(url);
        previewUrls.delete(storageKey);
        notifyPreviewListeners();
    }
    await previewStore.removeItem(storageKey).catch(() => undefined);
}

export async function setImageBlob(storageKey: string, blob: Blob) {
    await store.setItem(storageKey, blob);
    await deleteImagePreview(storageKey);
    await storeImagePreview(storageKey, blob);
    const previous = objectUrls.get(storageKey);
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    notifyPreviewListeners();
    return url;
}

export async function imageToDataUrl(image: { url?: string; dataUrl?: string; storageKey?: string }, options?: ImageReadOptions) {
    if (image.dataUrl?.startsWith("data:")) return image.dataUrl;
    if (image.storageKey) {
        const blob = await getImageBlob(image.storageKey);
        if (blob) return blobToDataUrl(blob);
    }
    const fallback = isImageStorageKey(image.dataUrl) ? "" : image.dataUrl || (isImageStorageKey(image.url) ? "" : image.url || "");
    const url = fallback || (await resolveImageUrl(image.storageKey, ""));
    if (!url || url.startsWith("data:")) return url;
    return blobToDataUrl(await fetchImageBlob(url, options));
}

export async function deleteStoredImages(keys: Iterable<string>) {
    const { generationResourceKeys } = await import("@/stores/use-generation-resource-store");
    const protectedKeys = new Set(await generationResourceKeys());
    await Promise.all(
        Array.from(new Set(keys)).filter((key) => !protectedKeys.has(key)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await deleteImagePreview(key);
            await store.removeItem(key);
        }),
    );
}

export async function cleanupUnusedImages(usedData: unknown) {
    const usedKeys = collectImageStorageKeys(usedData);
    await Promise.all([
        imageLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
        }),
        videoLogStore.iterate((value) => {
            collectImageStorageKeys(value, usedKeys);
        }),
    ]);
    await cleanupImageFiles(usedKeys);
}

/** Remove image files and previews that are not referenced by the supplied live data. */
export async function cleanupImageFiles(usedKeys: Iterable<string>) {
    const used = new Set(usedKeys);
    for (const key of inFlightImageKeys) used.add(key);
    const { generationResourceKeys } = await import("@/stores/use-generation-resource-store");
    for (const key of await generationResourceKeys()) used.add(key);
    const { backgroundTasks } = await import("@/services/api/background-tasks");
    collectImageStorageKeys(await backgroundTasks(undefined, true), used);
    try {
        const [{ localForageStorage }, { useCanvasStore }] = await Promise.all([
            import("@/lib/localforage-storage"),
            import("@/stores/canvas/use-canvas-store"),
        ]);
        const raw = await Promise.resolve(localForageStorage.getItem("infinite-canvas:canvas_store")).catch(() => null);
        if (raw) {
            const parsed = JSON.parse(raw) as { state?: { projects?: Array<{ id?: string }> } };
            const deletedIds = new Set(useCanvasStore.getState().deletedProjects.map((project) => project.id));
            for (const project of parsed?.state?.projects || []) {
                if (project?.id && deletedIds.has(project.id)) continue;
                collectImageStorageKeys(project, used);
            }
        }
    } catch {
        // Ignore malformed persisted canvas state during cleanup.
    }
    const unused: string[] = [];
    let bytes = 0;
    await store.iterate((value, key) => {
        if (used.has(key)) return;
        unused.push(key);
        if (value instanceof Blob) bytes += value.size;
    });
    const orphanPreviews: string[] = [];
    await previewStore.iterate((value, key) => {
        if (used.has(key)) return;
        orphanPreviews.push(key);
        const preview = value && typeof value === "object" && "blob" in value ? value.blob : undefined;
        if (preview instanceof Blob) bytes += preview.size;
    });
    const orphanPreviewOnly = orphanPreviews.filter((key) => !unused.includes(key));
    await Promise.all([deleteStoredImages(unused), ...orphanPreviewOnly.map(deleteImagePreview)]);
    return { files: unused.length, bytes };
}

export function collectImageStorageKeys(value: unknown, keys = new Set<string>()) {
    if (typeof value === "string" && value.startsWith("image:")) { keys.add(value); return keys; }
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.startsWith("image:")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectImageStorageKeys(child, keys)) : collectImageStorageKeys(item, keys)));
    return keys;
}

function blobToDataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error(i18n.t("common.imageReadFailed")));
        reader.readAsDataURL(blob);
    });
}
