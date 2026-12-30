import { afterAll, expect, mock, test } from "bun:test";

const stores = new Map<string, Map<string, unknown>>();
let omitFromKeys = new Set<string>();
let getItemCalls = new Map<string, number>();
let onAppStateSet: ((key: string, value: unknown) => Promise<void> | void) | null = null;
let onImageFilesSet: ((key: string, value: unknown) => Promise<void> | void) | null = null;

function getStoreMap(name: string) {
    let map = stores.get(name);
    if (!map) {
        map = new Map();
        stores.set(name, map);
    }
    return map;
}

const createInstance = ({ storeName }: { storeName: string }) => {
    const data = getStoreMap(storeName);
    return {
        getItem: async (key: string) => {
            getItemCalls.set(`${storeName}:${key}`, (getItemCalls.get(`${storeName}:${key}`) || 0) + 1);
            return data.get(key) ?? null;
        },
        setItem: async (key: string, value: unknown) => {
            if (storeName === "app_state" && onAppStateSet) await onAppStateSet(key, value);
            if (storeName === "image_files" && onImageFilesSet) await onImageFilesSet(key, value);
            data.set(key, value);
        },
        removeItem: async (key: string) => {
            data.delete(key);
        },
        iterate: async (callback: (value: unknown, key: string) => void) => {
            for (const [key, value] of data) callback(value, key);
        },
        keys: async () => Array.from(data.keys()).filter((key) => !(storeName === "image_files" && omitFromKeys.has(key))),
    };
};

mock.module("localforage", () => ({
    default: {
        config: () => {},
        createInstance,
        getItem: async (key: string) => getStoreMap("app_state").get(key) ?? null,
        setItem: async (key: string, value: unknown) => {
            if (onAppStateSet) await onAppStateSet(key, value);
            getStoreMap("app_state").set(key, value);
        },
        removeItem: async (key: string) => {
            getStoreMap("app_state").delete(key);
        },
    },
}));

const originals = ["localStorage", "window", "document", "Image"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
const originalCreateObjectUrl = URL.createObjectURL;
const originalRevokeObjectUrl = URL.revokeObjectURL;

const storageValues = new Map<string, string>();
const localStorageMock = {
    getItem: (key: string) => storageValues.get(key) ?? null,
    setItem: (key: string, value: string) => {
        storageValues.set(key, value);
    },
    removeItem: (key: string) => {
        storageValues.delete(key);
    },
};

let visibilityState: "visible" | "hidden" = "visible";
let urlSeq = 0;
const revokedUrls: string[] = [];

Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorageMock });
Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: localStorageMock, location: { href: "https://canvas.example.com", origin: "https://canvas.example.com" }, setTimeout, clearTimeout },
});
Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
        get visibilityState() {
            return visibilityState;
        },
    },
});
Object.defineProperty(globalThis, "Image", {
    configurable: true,
    value: class {
        naturalWidth = 1024;
        naturalHeight = 768;
        onload?: () => void;
        set src(_value: string) {
            queueMicrotask(() => this.onload?.());
        }
    },
});
URL.createObjectURL = () => `blob:test-${++urlSeq}`;
URL.revokeObjectURL = (url: string) => {
    revokedUrls.push(url);
};

afterAll(() => {
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
    for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
});

const { uploadImage, getImageBlob, storedImageKeys, imageToDataUrl, resolveImageUrl, invalidateImageUrl, releaseAllImageUrls, cachedImageUrlFor, cleanupImageFiles, flushPendingImageWrites, subscribeImageKey, getImageKeyRevision, notifyImageSources } = await import("../src/services/image-storage");
const { buildGenerationConfig, hydrateCanvasImages, MISSING_LOCAL_FILE_ERROR } = await import("../src/lib/canvas/canvas-generation-helpers");
const { createCanvasNode } = await import("../src/lib/canvas/canvas-node-factory");
const { videoSizeLabel, normalizeVideoSizeValue } = await import("../src/components/video-settings-panel");
const { defaultConfig, createModelChannel } = await import("../src/stores/use-config-store");
const { useCanvasStore, flushCanvasStore, flushPendingCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
const { acknowledgeSavedBackgroundTasks } = await import("../src/services/api/background-tasks");
const { CanvasNodeType } = await import("../src/types/canvas");

test("uploadImage materializes independent Blob bytes, verifies persistence, and rejects empty files", async () => {
    await expect(uploadImage(new File([], "empty.png", { type: "image/png" }))).rejects.toThrow();

    const file = new File([new Uint8Array([137, 80, 78, 71])], "pasted.png", { type: "image/png" });
    const uploaded = await uploadImage(file);
    expect(uploaded.storageKey).toBeDefined();
    expect(uploaded.bytes).toBe(4);
    const persisted = await getImageBlob(uploaded.storageKey!);
    expect(persisted).toBeInstanceOf(Blob);
    expect(persisted).not.toBe(file);
    expect(persisted!.size).toBe(4);
});

test("resolveImageUrl deduplicates concurrent loads, respects hidden release, and invalidateImageUrl heals broken blob URLs", async () => {
    const key = "image:heal-test";
    getStoreMap("image_files").set(key, new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
    getItemCalls.clear();
    revokedUrls.length = 0;

    const [urlA, urlB] = await Promise.all([resolveImageUrl(key), resolveImageUrl(key)]);
    expect(urlA).toBe(urlB);
    expect(getItemCalls.get(`image_files:${key}`)).toBe(1);

    invalidateImageUrl(key, urlA);
    expect(revokedUrls).toContain(urlA);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const refreshed = cachedImageUrlFor(key);
    expect(refreshed).toBeDefined();
    expect(refreshed).not.toBe(urlA);

    visibilityState = "hidden";
    releaseAllImageUrls();
    const hiddenKey = "image:hidden-race";
    getStoreMap("image_files").set(hiddenKey, new Blob([new Uint8Array([4, 5])], { type: "image/png" }));
    const pendingHidden = resolveImageUrl(hiddenKey, "fallback");
    releaseAllImageUrls();
    expect(await pendingHidden).toBe("fallback");
    expect(cachedImageUrlFor(hiddenKey)).toBeUndefined();
    visibilityState = "visible";
});

test("cleanupImageFiles preserves keys in persisted canvas_store from other tabs while purging deleted projects and orphans", async () => {
    const imageFiles = getStoreMap("image_files");
    imageFiles.clear();
    imageFiles.set("image:tab2-pasted", new Blob(["tab2"]));
    imageFiles.set("image:deleted-project", new Blob(["deleted"]));
    imageFiles.set("image:orphan", new Blob(["orphan"]));

    useCanvasStore.setState({
        projects: [],
        deletedProjects: [{ id: "deleted-proj", deletedAt: "2026-12-27T00:00:00Z" }],
    });

    getStoreMap("app_state").set(
        "infinite-canvas:canvas_store",
        JSON.stringify({
            state: {
                projects: [
                    { id: "tab2-proj", nodes: [{ id: "n1", type: "image", metadata: { storageKey: "image:tab2-pasted" } }] },
                    { id: "deleted-proj", nodes: [{ id: "n2", type: "image", metadata: { storageKey: "image:deleted-project" } }] },
                ],
                deletedProjects: [],
            },
            version: 0,
        }),
    );

    await cleanupImageFiles([]);
    expect(imageFiles.has("image:tab2-pasted")).toBe(true);
    expect(imageFiles.has("image:deleted-project")).toBe(false);
    expect(imageFiles.has("image:orphan")).toBe(false);
});

test("hydrateCanvasImages falls back to direct getItem and clears transient missing-file errors when blob exists", async () => {
    const recoveredKey = "image:transient-keys-miss";
    getStoreMap("image_files").set(recoveredKey, new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" }));
    omitFromKeys = new Set([recoveredKey]);

    const nodes = await hydrateCanvasImages([
        {
            id: "node-recover",
            type: CanvasNodeType.Image,
            title: "pasted",
            position: { x: 0, y: 0 },
            width: 340,
            height: 240,
            metadata: { storageKey: recoveredKey, content: "", status: "error", errorDetails: MISSING_LOCAL_FILE_ERROR },
        },
        {
            id: "node-missing",
            type: CanvasNodeType.Image,
            title: "deleted",
            position: { x: 0, y: 0 },
            width: 340,
            height: 240,
            metadata: { storageKey: "image:really-gone", content: "image:really-gone", status: "success" },
        },
    ]);

    omitFromKeys.clear();
    expect(nodes[0].metadata).toMatchObject({ content: recoveredKey, status: "success", errorDetails: undefined });
    expect(nodes[1].metadata).toMatchObject({ content: "", status: "error", errorDetails: MISSING_LOCAL_FILE_ERROR });
});

test("canvas-node source subscribes useCanvasImageSource per key and self-heals on img error", async () => {
    const source = await Bun.file(new URL("../src/components/canvas/canvas-node.tsx", import.meta.url)).text();
    expect(source).toContain("subscribeImageKey(storageKey, listener)");
    expect(source).toContain("getImageKeyRevision(storageKey)");
    expect(source).toContain("const sourceRevision = useSyncExternalStore(subscribeKey, getKeySnapshot);");
    expect(source).toContain("wantOriginal, cachedOriginal, sourceRevision]);");
    expect(source).toContain("invalidateImageUrl(primaryStorageKey, primarySource)");
    expect(source).toContain("invalidateImageUrl(image.storageKey, source)");
});

test("uploadImage skips synchronous thumbnail blocking and subscribeImageKey isolates notifications", async () => {
    let callsUndefined = 0;
    const unsubUndefined = subscribeImageKey(undefined, () => { callsUndefined += 1; });
    expect(getImageKeyRevision(undefined)).toBe(0);

    const keyA = "image:sub-a";
    const keyB = "image:sub-b";
    getStoreMap("image_files").set(keyA, new Blob([new Uint8Array([1, 2])], { type: "image/png" }));
    getStoreMap("image_files").set(keyB, new Blob([new Uint8Array([3, 4])], { type: "image/png" }));

    let callsA = 0;
    let callsB = 0;
    const unsubA = subscribeImageKey(keyA, () => { callsA += 1; });
    const unsubB = subscribeImageKey(keyB, () => { callsB += 1; });
    const startA = getImageKeyRevision(keyA);
    const startB = getImageKeyRevision(keyB);

    await resolveImageUrl(keyA);
    expect(callsA).toBe(1);
    expect(callsB).toBe(0);
    expect(getImageKeyRevision(keyA)).toBeGreaterThan(startA);
    expect(getImageKeyRevision(keyB)).toBe(startB);

    const uploaded = await uploadImage(new File([new Uint8Array([5, 6, 7, 8])], "fast.png", { type: "image/png" }));
    expect(getStoreMap("image_previews").has(uploaded.storageKey!)).toBe(false);
    expect(callsB).toBe(0);

    notifyImageSources();
    expect(callsA).toBe(2);
    expect(callsB).toBe(1);
    expect(getImageKeyRevision(keyB)).toBeGreaterThan(startB);
    expect(callsUndefined).toBe(0);

    unsubUndefined();
    unsubA();
    unsubB();
});

test("useCanvasStore coalesces in-flight writes to latest state and skips idle flushPendingCanvasStore", async () => {
    useCanvasStore.setState({ projects: [], deletedProjects: [] });
    await flushPendingCanvasStore();

    const writes: string[] = [];
    let releaseFirst: (() => void) | null = null;
    const firstEntered = new Promise<void>((resolve) => {
        onAppStateSet = async (_key, value) => {
            writes.push(String(value));
            if (writes.length === 1) {
                resolve();
                await new Promise<void>((done) => {
                    releaseFirst = done;
                });
            }
        };
    });

    try {
        await flushPendingCanvasStore();
        expect(writes).toHaveLength(0);

        const first = flushCanvasStore();
        await firstEntered;
        useCanvasStore.setState({
            projects: [{
                id: "latest-proj",
                title: "最新",
                createdAt: "2026-12-30T00:00:00Z",
                updatedAt: "2026-12-30T00:00:00Z",
                nodes: [],
                connections: [],
                chatSessions: [],
                activeChatId: null,
                backgroundMode: "lines",
                showImageInfo: false,
                viewport: { x: 0, y: 0, k: 1 },
            }],
            deletedProjects: [],
        });
        const second = flushCanvasStore();
        releaseFirst?.();
        await Promise.all([first, second]);

        expect(writes).toHaveLength(2);
        const persisted = JSON.parse(String(getStoreMap("app_state").get("infinite-canvas:canvas_store")));
        expect(persisted.state.projects[0]?.id).toBe("latest-proj");
    } finally {
        onAppStateSet = null;
    }
});

test("acknowledgeSavedBackgroundTasks returns 0 when no pending tasks remain", async () => {
    getStoreMap("background_tasks").clear();
    expect(await acknowledgeSavedBackgroundTasks("empty-project", [])).toBe(0);
});

test("uploadImage with backgroundPersist returns immediately, serves memory bytes to readers, and handles write failure", async () => {
    const originalFileReader = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
    Object.defineProperty(globalThis, "FileReader", {
        configurable: true,
        value: class {
            result = "";
            onload?: () => void;
            onerror?: () => void;
            readAsDataURL(blob: Blob) {
                void blob.arrayBuffer().then((bytes) => {
                    this.result = `data:${blob.type || "application/octet-stream"};base64,${Buffer.from(bytes).toString("base64")}`;
                    this.onload?.();
                });
            }
        },
    });
    let releaseWrite: (() => void) | null = null;
    const writeEntered = new Promise<void>((resolve) => {
        onImageFilesSet = async () => {
            resolve();
            await new Promise<void>((done) => {
                releaseWrite = done;
            });
        };
    });

    try {
        const file = new File([new Uint8Array([10, 20, 30, 40])], "instant.png", { type: "image/png" });
        const uploaded = await uploadImage(file, { backgroundPersist: true });
        const key = uploaded.storageKey!;
        expect(uploaded.width).toBe(1024);
        expect(uploaded.height).toBe(768);
        expect(getStoreMap("image_files").has(key)).toBe(false);

        await writeEntered;
        expect(getStoreMap("image_files").has(key)).toBe(false);
        expect((await getImageBlob(key))?.size).toBe(4);
        expect((await storedImageKeys()).has(key)).toBe(true);
        expect(await resolveImageUrl(key)).toBe(uploaded.url);
        expect(await imageToDataUrl({ storageKey: key })).toBe(`data:image/png;base64,${Buffer.from([10, 20, 30, 40]).toString("base64")}`);
        await cleanupImageFiles([]);
        expect((await getImageBlob(key))?.size).toBe(4);

        releaseWrite?.();
        await flushPendingImageWrites();
        expect(getStoreMap("image_files").has(key)).toBe(true);
        expect((getStoreMap("image_files").get(key) as Blob).size).toBe(4);

        let failedKey = "";
        onImageFilesSet = async () => {
            throw new Error("QuotaExceededError");
        };
        const failed = await uploadImage(new File([new Uint8Array([1, 2])], "fail.png", { type: "image/png" }), {
            backgroundPersist: true,
            onPersistError: (storageKey) => {
                failedKey = storageKey;
            },
        });
        await flushPendingImageWrites();
        expect(failedKey).toBe(failed.storageKey!);
        expect(cachedImageUrlFor(failed.storageKey)).toBeUndefined();
    } finally {
        releaseWrite?.();
        onImageFilesSet = null;
        if (originalFileReader) Object.defineProperty(globalThis, "FileReader", originalFileReader);
        else Reflect.deleteProperty(globalThis, "FileReader");
    }
});

test("video nodes and video generation default to 16:9 while keeping image defaults and adaptive edit modes intact", () => {
    const blankVideo = createCanvasNode(CanvasNodeType.Video, { x: 100, y: 100 });
    expect(blankVideo.metadata?.size).toBe("16:9");

    const imageConfig = { ...defaultConfig, size: "1:1" };
    expect(buildGenerationConfig(imageConfig, undefined, "image").size).toBe("1:1");
    expect(buildGenerationConfig(imageConfig, undefined, "video").size).toBe("16:9");
    expect(buildGenerationConfig(imageConfig, { ...blankVideo, metadata: {} }, "video").size).toBe("16:9");
    expect(buildGenerationConfig(imageConfig, { ...blankVideo, metadata: { size: "9:16" } }, "video").size).toBe("9:16");
    expect(buildGenerationConfig(imageConfig, { ...blankVideo, metadata: { size: "auto" } }, "video").size).toBe("auto");

    const vodChannel = createModelChannel({ id: "vod", apiFormat: "tencent-vod", models: [{ name: "1.5-pro", capability: "video" }] });
    const vodConfig = { ...imageConfig, model: "vod::1.5-pro", videoModel: "vod::1.5-pro", channels: [vodChannel] };
    expect(buildGenerationConfig(vodConfig, { ...blankVideo, metadata: { model: "vod::1.5-pro", seedanceTaskType: "edit" } }, "video").size).toBe("auto");

    expect(videoSizeLabel("")).toBe("16:9");
    expect(videoSizeLabel("auto")).not.toBe("16:9");
    expect(normalizeVideoSizeValue("")).toBe("1280x720");
    expect(normalizeVideoSizeValue("auto")).toBe("auto");
});
