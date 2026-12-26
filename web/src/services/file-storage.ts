import localforage from "localforage";
import { nanoid } from "nanoid";

import { getThumbnailDimensions } from "@/lib/image-thumbnail";
import { withLocalProxy } from "@/stores/use-config-store";

export type UploadedFile = { url: string; storageKey: string; bytes: number; mimeType: string; width?: number; height?: number; durationMs?: number };

const store = localforage.createInstance({ name: "infinite-canvas", storeName: "media_files" });
const posterStore = localforage.createInstance({ name: "infinite-canvas", storeName: "video_posters" });
const objectUrls = new Map<string, string>();
const posterUrls = new Map<string, string>();
const posterReady = new Set<string>();
const pendingPosters = new Set<string>();
const inFlightMediaKeys = new Set<string>();
const posterListeners = new Set<() => void>();
let posterRevision = 0;
let posterQueue: Promise<unknown> = Promise.resolve();
const VIDEO_POSTER_VERSION = 1;

type StoredVideoPoster = { version: number; blob?: Blob };

export type MediaUrlHandle = { url: string; release: () => void };

export function isMediaStorageKey(value?: string) {
    return Boolean(value && /^(video:|audio:|file:)(?!\/\/)/.test(value));
}

export async function storedMediaKeys() {
    if (typeof store.keys === "function") return new Set(await store.keys());
    const keys = new Set<string>();
    await store.iterate((_, key) => {
        keys.add(key);
    });
    return keys;
}

export function cachedMediaUrlFor(storageKey?: string) {
    return storageKey ? objectUrls.get(storageKey) : undefined;
}

export function releaseMediaUrl(storageKey?: string) {
    if (!storageKey) return;
    const url = objectUrls.get(storageKey);
    if (!url) return;
    URL.revokeObjectURL(url);
    objectUrls.delete(storageKey);
}

export function releaseAllMediaUrls(keepKeys?: ReadonlySet<string>) {
    for (const [key, url] of Array.from(objectUrls.entries())) {
        if (keepKeys?.has(key)) continue;
        URL.revokeObjectURL(url);
        objectUrls.delete(key);
    }
}

export async function openMediaUrl(storageKey?: string): Promise<MediaUrlHandle | null> {
    if (!storageKey) return null;
    const blob = await store.getItem<Blob>(storageKey);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    let released = false;
    return {
        url,
        release: () => {
            if (released) return;
            released = true;
            URL.revokeObjectURL(url);
        },
    };
}

export function videoPosterUrlFor(storageKey?: string) {
    return storageKey ? posterUrls.get(storageKey) : undefined;
}

export function subscribeVideoPosters(listener: () => void) {
    posterListeners.add(listener);
    return () => {
        posterListeners.delete(listener);
    };
}

export function getVideoPosterRevision() {
    return posterRevision;
}

function notifyPosterListeners() {
    posterRevision += 1;
    posterListeners.forEach((listener) => listener());
}

export async function ensureVideoPoster(storageKey?: string) {
    if (!storageKey) return undefined;
    const cached = posterUrls.get(storageKey);
    if (cached) return cached;
    if (posterReady.has(storageKey)) return undefined;
    const stored = await posterStore.getItem<StoredVideoPoster>(storageKey).catch(() => null);
    if (stored?.version === VIDEO_POSTER_VERSION) {
        posterReady.add(storageKey);
        return stored.blob ? cacheVideoPoster(storageKey, stored.blob) : undefined;
    }
    queueVideoPoster(storageKey);
    return undefined;
}

function queueVideoPoster(storageKey: string, initialBlob?: Blob) {
    if (pendingPosters.has(storageKey) || posterUrls.has(storageKey)) return;
    pendingPosters.add(storageKey);
    posterQueue = posterQueue
        .then(async () => {
            const blob = initialBlob || (await getMediaBlob(storageKey));
            if (blob) await storeVideoPoster(storageKey, blob);
        })
        .catch(() => undefined)
        .finally(() => {
            pendingPosters.delete(storageKey);
        });
}

async function storeVideoPoster(storageKey: string, blob: Blob) {
    const poster = await createVideoPoster(blob).catch(() => undefined);
    await posterStore.setItem<StoredVideoPoster>(storageKey, { version: VIDEO_POSTER_VERSION, blob: poster }).catch(() => undefined);
    posterReady.add(storageKey);
    return poster ? cacheVideoPoster(storageKey, poster) : undefined;
}

function cacheVideoPoster(storageKey: string, poster: Blob) {
    const previous = posterUrls.get(storageKey);
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(poster);
    posterUrls.set(storageKey, url);
    notifyPosterListeners();
    return url;
}

async function deleteVideoPoster(storageKey: string) {
    posterReady.delete(storageKey);
    const url = posterUrls.get(storageKey);
    if (url) {
        URL.revokeObjectURL(url);
        posterUrls.delete(storageKey);
        notifyPosterListeners();
    }
    await posterStore.removeItem(storageKey).catch(() => undefined);
}

export async function uploadMediaFile(input: string | Blob, prefix = "file", options?: { knownAudioDurationMs?: number; deferAudioMetadata?: boolean; onAudioMetadata?: (storageKey: string, durationMs?: number) => void }): Promise<UploadedFile> {
    const blob = typeof input === "string" ? await (await fetch(withLocalProxy(input))).blob() : input;
    const storageKey = `${prefix}:${nanoid()}`;
    inFlightMediaKeys.add(storageKey);
    try {
        await store.setItem(storageKey, blob);
    } finally {
        inFlightMediaKeys.delete(storageKey);
    }
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    if (blob.type.startsWith("audio/") && options?.knownAudioDurationMs !== undefined) {
        return { url, storageKey, bytes: blob.size, mimeType: blob.type, durationMs: options.knownAudioDurationMs };
    }
    if (blob.type.startsWith("audio/") && options?.deferAudioMetadata) {
        void readAudioMeta(url).then((meta) => options.onAudioMetadata?.(storageKey, meta.durationMs));
        return { url, storageKey, bytes: blob.size, mimeType: blob.type };
    }
    const meta = blob.type.startsWith("video/") ? await readVideoMeta(url) : blob.type.startsWith("audio/") ? await readAudioMeta(url) : {};
    if (blob.type.startsWith("video/")) queueVideoPoster(storageKey, blob);
    return { url, storageKey, bytes: blob.size, mimeType: blob.type || "application/octet-stream", ...meta };
}

export async function resolveMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await store.getItem<Blob>(storageKey);
    if (!blob) return fallback;
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function getMediaBlob(storageKey: string) {
    return store.getItem<Blob>(storageKey);
}

export async function setMediaBlob(storageKey: string, blob: Blob) {
    await store.setItem(storageKey, blob);
    await deleteVideoPoster(storageKey);
    if (blob.type.startsWith("video/")) queueVideoPoster(storageKey, blob);
    const previous = objectUrls.get(storageKey);
    if (previous) URL.revokeObjectURL(previous);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function deleteStoredMedia(keys: Iterable<string>) {
    const { generationResourceKeys } = await import("@/stores/use-generation-resource-store");
    const protectedKeys = new Set(await generationResourceKeys());
    await Promise.all(
        Array.from(new Set(keys)).filter((key) => !protectedKeys.has(key)).map(async (key) => {
            releaseMediaUrl(key);
            await deleteVideoPoster(key);
            await store.removeItem(key);
        }),
    );
}

export async function cleanupUnusedMedia(usedData: unknown) {
    const usedKeys = collectMediaStorageKeys(usedData);
    await cleanupMediaFiles(usedKeys);
}

/** Remove audio/video files and video posters that are not referenced by the supplied live data. */
export async function cleanupMediaFiles(usedKeys: Iterable<string>) {
    const used = new Set(usedKeys);
    for (const key of inFlightMediaKeys) used.add(key);
    const { generationResourceKeys } = await import("@/stores/use-generation-resource-store");
    for (const key of await generationResourceKeys()) used.add(key);
    const { backgroundTasks } = await import("@/services/api/background-tasks");
    collectMediaStorageKeys(await backgroundTasks(undefined, true), used);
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
                collectMediaStorageKeys(project, used);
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
    const orphanPosters: string[] = [];
    await posterStore.iterate((value, key) => {
        if (used.has(key)) return;
        orphanPosters.push(key);
        const poster = value && typeof value === "object" && "blob" in value ? value.blob : undefined;
        if (poster instanceof Blob) bytes += poster.size;
    });
    const orphanPosterOnly = orphanPosters.filter((key) => !unused.includes(key));
    await Promise.all([deleteStoredMedia(unused), ...orphanPosterOnly.map(deleteVideoPoster)]);
    return { files: unused.length, bytes };
}

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()) {
    if (typeof value === "string" && isMediaStorageKey(value)) { keys.add(value); return keys; }
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectMediaStorageKeys(child, keys)) : collectMediaStorageKeys(item, keys)));
    return keys;
}

function createVideoPoster(blob: Blob) {
    if (typeof document === "undefined") return Promise.resolve(undefined);
    return new Promise<Blob | undefined>((resolve) => {
        const url = URL.createObjectURL(blob);
        const video = document.createElement("video");
        let settled = false;
        const finish = (result: Blob | undefined) => {
            if (settled) return;
            settled = true;
            video.onloadedmetadata = video.onloadeddata = video.onerror = null;
            video.pause();
            video.removeAttribute("src");
            video.load();
            URL.revokeObjectURL(url);
            resolve(result);
        };
        const capture = () => {
            if (!video.videoWidth || !video.videoHeight) return finish(undefined);
            const { width, height } = getThumbnailDimensions(video.videoWidth, video.videoHeight);
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const context = canvas.getContext("2d");
            if (!context) return finish(undefined);
            try {
                context.drawImage(video, 0, 0, width, height);
                canvas.toBlob((result) => finish(result || undefined), "image/webp", 0.86);
            } catch {
                finish(undefined);
            }
        };
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        video.onloadedmetadata = () => {
            if (!video.videoWidth || !video.videoHeight) return finish(undefined);
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) capture();
        };
        video.onloadeddata = capture;
        video.onerror = () => finish(undefined);
        video.src = url;
        video.load();
    });
}

function readVideoMeta(url: string) {
    if (typeof document === "undefined") return Promise.resolve({ width: 1280, height: 720 });
    return new Promise<{ width: number; height: number; durationMs?: number }>((resolve) => {
        const video = document.createElement("video");
        const done = () => {
            const meta = { width: video.videoWidth || 1280, height: video.videoHeight || 720, durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : undefined };
            video.onloadedmetadata = video.onerror = null;
            video.pause();
            video.removeAttribute("src");
            video.load();
            resolve(meta);
        };
        video.muted = true;
        video.preload = "metadata";
        video.onloadedmetadata = done;
        video.onerror = done;
        video.src = url;
        video.load();
    });
}

function readAudioMeta(url: string) {
    return new Promise<{ durationMs?: number }>((resolve) => {
        const audio = document.createElement("audio");
        const done = () => {
            const durationMs = Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : undefined;
            audio.onloadedmetadata = audio.onerror = null;
            audio.removeAttribute("src");
            audio.load();
            resolve({ durationMs });
        };
        audio.preload = "metadata";
        audio.onloadedmetadata = done;
        audio.onerror = done;
        audio.src = url;
        audio.load();
    });
}
