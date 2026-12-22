import { afterAll, expect, mock, test } from "bun:test";
import type { CanvasNodeData } from "../src/types/canvas";
import type { CanvasProject } from "../src/stores/canvas/use-canvas-store";
import type { BackgroundTask } from "../src/services/api/background-tasks";
import type { GenerationResource } from "../src/stores/use-generation-resource-store";

const stores = new Map<string, Map<string, unknown>>();
const downloads: { blob: Blob; name: string }[] = [];
mock.module("file-saver", () => ({ saveAs: (blob: Blob, name: string) => downloads.push({ blob, name }) }));
const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
afterAll(() => {
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
});
mock.module("localforage", () => ({ default: { config: () => {}, createInstance: ({ storeName }: { storeName: string }) => {
    const data = stores.get(storeName) || new Map();
    stores.set(storeName, data);
    return {
        getItem: async (key: string) => structuredClone(data.get(key) ?? null),
        setItem: async (key: string, value: unknown) => { data.set(key, structuredClone(value)); },
        removeItem: async (key: string) => { data.delete(key); },
        iterate: async (callback: (value: unknown, key: string) => void) => { for (const [key, value] of data) callback(structuredClone(value), key); },
    };
} } }));

const { regenerateInPlace, resetGenerationResult } = await import("../src/lib/canvas/canvas-regeneration");
const { CanvasNodeType } = await import("../src/types/canvas");
const { collectExistingGenerationResources, preserveNodeResources } = await import("../src/services/generation-resources");
const { useGenerationResourceStore, generationResourceKeys, saveGenerationResource, removeGenerationResources } = await import("../src/stores/use-generation-resource-store");
const { backgroundTasks, backgroundFetch, supersedeNodeBackgroundTasks } = await import("../src/services/api/background-tasks");
const node = (type = CanvasNodeType.Image): CanvasNodeData => ({ id: "node", type, title: "结果", position: { x: 100, y: 200 }, width: 340, height: 200, metadata: { status: "success", model: "relay::selected", prompt: "原提示词", content: "blob:old", storageKey: "image:old" } });

test("same-type successful/failed/empty media nodes regenerate in place; config and cross-type still create outputs", () => {
    for (const type of [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text]) {
        expect(regenerateInPlace(node(type), type)).toBe(true);
        expect(regenerateInPlace({ ...node(type), metadata: { status: "error" } }, type)).toBe(true);
        expect(regenerateInPlace({ ...node(type), metadata: {} }, type)).toBe(true);
    }
    expect(regenerateInPlace(node(CanvasNodeType.Config), "image")).toBe(false);
    expect(regenerateInPlace(node(CanvasNodeType.Text), "image")).toBe(false);
    expect(regenerateInPlace({ ...node(), metadata: { status: "success", content: "blob:manual-upload" } }, "image")).toBe(false);
    expect(regenerateInPlace({ ...node(CanvasNodeType.Text), metadata: { content: "手工输入的源文本" } }, "text")).toBe(false);
});

test("clear old outputs/receipts without changing node settings or the old snapshot", () => {
    const old = { ...node().metadata!, groupId: "group", composerContent: "@node", videoTaskId: "old-task", primaryImageId: "old-image", seedanceDraftTaskId: "old-draft" };
    const next = resetGenerationResult(old);
    expect(next.storageKey).toBeUndefined();
    expect(next.content).toBeUndefined();
    expect(next.videoTaskId).toBeUndefined();
    expect(next.seedanceDraftTaskId).toBeUndefined();
    expect(next.primaryImageId).toBeUndefined();
    expect(next.groupId).toBe("group");
    expect(next.model).toBe("relay::selected");
    expect(next.composerContent).toBe("@node");
    expect(old.content).toBe("blob:old");
});

test("backfill all projects and each successful batch slot once, never failed slots or uploaded material", async () => {
    const image = node();
    image.metadata!.images = [
        { id: "a", status: "success", content: "blob:a", storageKey: "image:a", naturalWidth: 100, naturalHeight: 100, bytes: 12, mimeType: "image/png" },
        { id: "b", status: "success", content: "blob:b", storageKey: "image:b", naturalWidth: 100, naturalHeight: 100, bytes: 12, mimeType: "image/png" },
        { id: "c", status: "error", content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" },
    ];
    const audio = { ...node(CanvasNodeType.Audio), metadata: { ...node().metadata, storageKey: "audio:one" } };
    const projects = [{ id: "p1", title: "画布一", updatedAt: "2026-11-01T08:00:00Z", nodes: [image, { ...node(), metadata: { status: "success", content: "blob:upload" } }] }, { id: "p2", title: "画布二", updatedAt: "2026-11-02T08:00:00Z", nodes: [audio] }] as CanvasProject[];
    await collectExistingGenerationResources(projects);
    await collectExistingGenerationResources(projects);
    expect(useGenerationResourceStore.getState().resources).toHaveLength(3);
    expect((await generationResourceKeys()).sort()).toEqual(["audio:one", "image:a", "image:b"]);
    expect(useGenerationResourceStore.getState().resources.every((entry) => entry.content === "" && entry.approximateDate)).toBe(true);
    const old = structuredClone(useGenerationResourceStore.getState().resources);
    projects[0].nodes = [];
    expect(useGenerationResourceStore.getState().resources).toEqual(old);
});

test("each regenerated file persists independently and preserves its true received date on later backfill", async () => {
    await saveGenerationResource({ kind: "video", projectId: "p3", projectTitle: "新画布", nodeId: "same-node", title: "视频", prompt: "提示", model: "current-model", createdAt: "2026-11-03T12:00:00Z", content: "blob:video", storageKey: "video:new" });
    await preserveNodeResources({ id: "p3", title: "新画布", updatedAt: "2026-11-06T00:00:00Z" }, { ...node(CanvasNodeType.Video), metadata: { ...node().metadata, storageKey: "video:new" } });
    const saved = useGenerationResourceStore.getState().resources.find((entry) => entry.storageKey === "video:new")!;
    expect(saved.createdAt).toBe("2026-11-03T12:00:00Z");
    expect(saved.approximateDate).toBeUndefined();
    expect(saved.content).toBe("");
});

test("superseded receipts retain credentials but do not participate in current node recovery", async () => {
    const task = { id: "old-receipt", base: "https://fixture-proxy.example", key: "fixture-not-a-secret", projectId: "p4", nodeId: "node", kind: "openai-video", snapshot: node() } as BackgroundTask;
    stores.get("background_tasks")!.set(task.id, task);
    await supersedeNodeBackgroundTasks("p4", "node");
    stores.get("background_tasks")!.set("new-receipt", { ...task, id: "new-receipt" });
    expect((await backgroundTasks("p4")).map((entry) => entry.id)).toEqual(["new-receipt"]);
    const all = await backgroundTasks("p4", true);
    expect(all).toHaveLength(2);
    expect(all.find((entry) => entry.id === "old-receipt")?.key).toBe("fixture-not-a-secret");
    expect(all.find((entry) => entry.id === "old-receipt")?.superseded).toBe(true);
});

test("shared media/image cleanup protects historical files even after nodes were overwritten", async () => {
    const { cleanupMediaFiles } = await import("../src/services/file-storage");
    const { cleanupImageFiles } = await import("../src/services/image-storage");
    stores.get("media_files")!.set("audio:one", new Blob(["keep"]));
    stores.get("media_files")!.set("video:trash", new Blob(["delete"]));
    stores.get("image_files")!.set("image:a", new Blob(["keep"]));
    stores.get("image_files")!.set("image:trash", new Blob(["delete"]));
    await cleanupMediaFiles([]);
    await cleanupImageFiles([]);
    expect(stores.get("media_files")!.has("audio:one")).toBe(true);
    expect(stores.get("media_files")!.has("video:trash")).toBe(false);
    expect(stores.get("image_files")!.has("image:a")).toBe(true);
    expect(stores.get("image_files")!.has("image:trash")).toBe(false);
});

test("archived receipt replay only GETs its own result, never the new attempt or a paid POST", async () => {
    const previous = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        expect((init?.method || "GET").toUpperCase()).toBe("GET");
        urls.push(String(input));
        return String(input).endsWith("/result") ? new Response("old-result", { headers: { "content-type": "video/mp4" } }) : Response.json({ state: "completed" });
    }) as typeof fetch;
    try {
        const result = await backgroundFetch("https://never-submit.example/videos", { method: "POST", body: "must-not-be-sent" }, { projectId: "p4", nodeId: "node", superseded: true, replay: true, snapshot: node }, "openai-video");
        expect(await result.text()).toBe("old-result");
        expect(urls).toEqual(["https://fixture-proxy.example/_tasks/old-receipt", "https://fixture-proxy.example/_tasks/old-receipt/result"]);
    } finally { globalThis.fetch = previous; }
});

test("history filters project/type/inclusive calendar dates and groups descending local dates", async () => {
    const { filterGenerationHistory, groupGenerationHistory } = await import("../src/lib/generation-resource-history");
    const base = { projectTitle: "项目", nodeId: "node", title: "素材", prompt: "提示", model: "model", content: "" };
    const items: GenerationResource[] = [
        { ...base, id: "a", projectId: "p1", kind: "video", createdAt: "2026-11-01T00:00:00" },
        { ...base, id: "b", projectId: "p1", kind: "image", createdAt: "2026-11-01T23:59:59" },
        { ...base, id: "c", projectId: "p2", kind: "audio", createdAt: "2026-11-02T12:00:00" },
    ];
    expect(filterGenerationHistory(items, { projectId: "p1", from: "2026-11-01", to: "2026-11-01" }).map((entry) => entry.id)).toEqual(["b", "a"]);
    expect(filterGenerationHistory(items, { kind: "video" }).map((entry) => entry.id)).toEqual(["a"]);
    expect(groupGenerationHistory(filterGenerationHistory(items, {})).map((group) => [group.date, group.items.length])).toEqual([["2026-11-02", 1], ["2026-11-01", 2]]);
    expect(filterGenerationHistory(items, { projectId: "missing" })).toEqual([]);
});

test("batch download creates one ZIP with unique valid filenames; insertion payloads preserve type and layout offsets", async () => {
    const { downloadGenerationResources, generationResourcePayload } = await import("../src/services/generation-resource-files");
    const { readZip } = await import("../src/lib/zip");
    const base = { projectId: "p1", projectTitle: "项目", nodeId: "node", title: "同名/素材", prompt: "提示", model: "model", createdAt: "2026-11-01T12:00:00", content: "" };
    const image: GenerationResource = { ...base, id: "i", kind: "image", storageKey: "image:a", mimeType: "image/jpeg" };
    const audio: GenerationResource = { ...base, id: "m", kind: "audio", storageKey: "audio:one", mimeType: "audio/mpeg" };
    downloads.length = 0;
    await downloadGenerationResources([image, audio]);
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toBe("生成历史.zip");
    const files = await readZip(downloads[0].blob);
    expect([...files.keys()]).toEqual(["001-同名_素材.jpg", "002-同名_素材.mp3"]);
    const payload = await generationResourcePayload(audio, { x: 720, y: 720 });
    expect(payload.kind).toBe("audio");
    expect(payload.offset).toEqual({ x: 720, y: 720 });
    expect("storageKey" in payload && payload.storageKey).toBe("audio:one");
    expect("url" in payload && payload.url.startsWith("blob:")).toBe(true);
    expect(await generationResourcePayload({ ...base, id: "t", kind: "text", content: "生成文字" })).toEqual({ kind: "text", title: "同名/素材", content: "生成文字", offset: undefined });
});

test("deleting history persists tombstones, deletes local media to free space, and backfill cannot resurrect it", async () => {
    const saved = useGenerationResourceStore.getState().resources.find((entry) => entry.storageKey === "image:a")!;
    expect(saved).toBeDefined();
    await removeGenerationResources([saved.id, saved.id]);
    expect(useGenerationResourceStore.getState().resources.some((entry) => entry.id === saved.id)).toBe(false);
    expect(stores.get("generation_resource_deletions")!.has(saved.id)).toBe(true);
    expect(stores.get("generation_resources")!.has(saved.id)).toBe(false);
    expect(stores.get("image_files")!.has("image:a")).toBe(false);
    await saveGenerationResource(saved);
    expect(useGenerationResourceStore.getState().resources.some((entry) => entry.id === saved.id)).toBe(false);
    expect(useGenerationResourceStore.getState().resources.some((entry) => entry.storageKey === "image:b")).toBe(true);
});

test("Volcengine draft refresh recovery handles both Docker MP4 receipts and legacy JSON receipts without replaying JS or POSTing", async () => {
    const { recoverBackgroundResult } = await import("../src/services/background-task-recovery");
    const { getVolcengineSeedanceScript } = await import("../src/services/api/model-plugin");
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0, 105, 115, 111, 109, 109, 112, 52, 50]);
    const legacyScript = `const bridgeUrl = (seedance.bridgeUrl || "http://127.0.0.1:23210").replace(/\\/+$/, "") + "/seedance/video";\nconst response = await fetch(bridgeUrl, { method: "POST", body: "{}" });\nreturn { url: (await response.json()).video_url };`;
    const draftNode: CanvasNodeData = { id: "volc-node", type: CanvasNodeType.Video, title: "draft", position: { x: 0, y: 0 }, width: 340, height: 191, metadata: { model: "ark::doubao-seedance-2-5-260628", status: "loading", seedanceDraft: true } };
    const staleNode: CanvasNodeData = { ...draftNode, metadata: { model: "ark::doubao-seedance-2-5-260628", status: "loading" } };
    const previousFetch = globalThis.fetch;
    const bgStore = stores.get("background_tasks")!;
    try {
        const binaryTask: BackgroundTask = { id: "11111111-1111-4111-8111-111111111111", key: "22222222-2222-4222-8222-222222222222", base: "https://fixture-proxy.example", projectId: "p-volc", nodeId: "volc-node", kind: "plugin-video", snapshot: draftNode, plugin: { capability: "video", script: getVolcengineSeedanceScript(), index: 0 } };
        bgStore.set(binaryTask.id, binaryTask);
        const methods: string[] = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            methods.push((init?.method || "GET").toUpperCase());
            const url = String(input);
            if (url.endsWith("/result")) return new Response(mp4Bytes, { headers: { "content-type": "video/mp4", "x-canvas-upstream-id": "cgt-recovered-binary" } });
            if ((init?.method || "GET").toUpperCase() === "DELETE") return Response.json({ retained: true });
            return Response.json({ state: "completed" });
        }) as typeof fetch;
        const recoveredBinary = await recoverBackgroundResult(binaryTask, staleNode, new AbortController().signal);
        expect(recoveredBinary.metadata?.storageKey?.startsWith("video:")).toBe(true);
        expect(recoveredBinary.metadata?.seedanceDraft).toBe(true);
        expect(recoveredBinary.metadata?.seedanceDraftTaskId).toBe("cgt-recovered-binary");
        expect(methods.includes("POST")).toBe(false);

        bgStore.delete(binaryTask.id);
        const legacyTask: BackgroundTask = { ...binaryTask, id: "33333333-3333-4333-8333-333333333333", plugin: { capability: "video", script: legacyScript, index: 0 } };
        bgStore.set(legacyTask.id, legacyTask);
        const legacyMethods: string[] = [];
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            legacyMethods.push((init?.method || "GET").toUpperCase());
            const url = String(input);
            if (url.endsWith("/result")) return Response.json({ video_url: "https://cdn.example.com/legacy-draft.mp4", task_id: "cgt-recovered-legacy", draft_task_id: "cgt-recovered-legacy" });
            if (url.includes("legacy-draft.mp4")) return new Response(mp4Bytes, { headers: { "content-type": "video/mp4" } });
            if ((init?.method || "GET").toUpperCase() === "DELETE") return Response.json({ retained: true });
            return Response.json({ state: "completed" });
        }) as typeof fetch;
        const recoveredLegacy = await recoverBackgroundResult(legacyTask, staleNode, new AbortController().signal);
        expect(recoveredLegacy.metadata?.storageKey?.startsWith("video:")).toBe(true);
        expect(recoveredLegacy.metadata?.seedanceDraft).toBe(true);
        expect(recoveredLegacy.metadata?.seedanceDraftTaskId).toBe("cgt-recovered-legacy");
        expect(legacyMethods.includes("POST")).toBe(false);
    } finally {
        globalThis.fetch = previousFetch;
    }
});

test("video batch helpers clamp count 1-4, reset batch fields, preserve all successful slots, and handle per-slot deletion and parallel recovery", async () => {
    const { getVideoGenerationCount, VIDEO_GENERATION_COUNT_MAX, markNodesWithDeletedStorageKeys } = await import("../src/lib/canvas/canvas-generation-helpers");
    const { applyBackgroundResult } = await import("../src/services/background-task-recovery");
    const { cancelFailedGenerationCosts } = await import("../src/services/generation-cost");
    const { useGenerationCostStore } = await import("../src/stores/use-generation-cost-store");
    expect(VIDEO_GENERATION_COUNT_MAX).toBe(4);
    expect(getVideoGenerationCount(undefined)).toBe(1);
    expect(getVideoGenerationCount(0)).toBe(1);
    expect(getVideoGenerationCount(3)).toBe(3);
    expect(getVideoGenerationCount(8)).toBe(4);

    const reset = resetGenerationResult({
        model: "m",
        videoCount: 3,
        primaryVideoId: "v1",
        videos: [{ id: "v1", status: "success", content: "video:1", storageKey: "video:1", naturalWidth: 1280, naturalHeight: 720, bytes: 100, mimeType: "video/mp4" }],
    });
    expect(reset.videos).toBeUndefined();
    expect(reset.primaryVideoId).toBeUndefined();
    expect(reset.videoCount).toBe(3);

    const batchNode: CanvasNodeData = {
        id: "batch-video-node",
        type: CanvasNodeType.Video,
        title: "批量视频",
        position: { x: 0, y: 0 },
        width: 420,
        height: 236,
        metadata: {
            status: "success",
            model: "relay::video-model",
            prompt: "生成多条",
            videoCount: 3,
            primaryVideoId: "v1",
            content: "video:v1",
            storageKey: "video:v1",
            videos: [
                { id: "v1", status: "success", content: "video:v1", storageKey: "video:v1", naturalWidth: 1280, naturalHeight: 720, bytes: 2048, mimeType: "video/mp4", durationMs: 5000 },
                { id: "v2", status: "success", content: "video:v2", storageKey: "video:v2", naturalWidth: 1280, naturalHeight: 720, bytes: 4096, mimeType: "video/mp4", durationMs: 6000 },
                { id: "v3", status: "error", content: "", errorDetails: "failed", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" },
            ],
        },
    };
    const countBefore = useGenerationResourceStore.getState().resources.length;
    await preserveNodeResources({ id: "p-batch-v", title: "画布视频", updatedAt: "2026-12-22T00:00:00Z" }, batchNode);
    const savedResources = useGenerationResourceStore.getState().resources;
    expect(savedResources.length - countBefore).toBe(2);
    expect(savedResources.some((entry) => entry.storageKey === "video:v1" && entry.durationMs === 5000)).toBe(true);
    expect(savedResources.some((entry) => entry.storageKey === "video:v2" && entry.durationMs === 6000)).toBe(true);

    const [afterDeleteSecond] = markNodesWithDeletedStorageKeys([batchNode], new Set(["video:v2"]));
    expect(afterDeleteSecond.metadata?.content).toBe("video:v1");
    expect(afterDeleteSecond.metadata?.videos?.find((v) => v.id === "v2")?.status).toBe("error");
    expect(afterDeleteSecond.metadata?.videos?.find((v) => v.id === "v1")?.status).toBe("success");

    const loadingBatch: CanvasNodeData = {
        id: "batch-rec",
        type: CanvasNodeType.Video,
        title: "恢复视频",
        position: { x: 0, y: 0 },
        width: 420,
        height: 236,
        metadata: {
            status: "loading",
            videoCount: 2,
            videos: [
                { id: "slotA", status: "loading", content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" },
                { id: "slotB", status: "loading", content: "", naturalWidth: 0, naturalHeight: 0, bytes: 0, mimeType: "" },
            ],
        },
    };
    const taskA = { id: "ta", key: "ka", base: "https://fixture.example", projectId: "p-rec", nodeId: "batch-rec", itemId: "slotA", kind: "plugin-video", snapshot: loadingBatch } as BackgroundTask;
    const taskB = { ...taskA, id: "tb", itemId: "slotB" } as BackgroundTask;
    const afterA = applyBackgroundResult(loadingBatch, taskA, {
        ...loadingBatch,
        metadata: {
            ...loadingBatch.metadata,
            videos: [{ id: "slotA", status: "success", content: "video:a", storageKey: "video:a", naturalWidth: 1280, naturalHeight: 720, bytes: 100, mimeType: "video/mp4", durationMs: 5000, seedanceDraftTaskId: "draftA" }],
        },
    });
    expect(afterA.metadata?.primaryVideoId).toBe("slotA");
    expect(afterA.metadata?.content).toBe("video:a");
    expect(afterA.metadata?.seedanceDraftTaskId).toBe("draftA");
    expect(afterA.metadata?.status).toBe("loading");

    const afterB = applyBackgroundResult(afterA, taskB, {
        ...loadingBatch,
        metadata: {
            ...loadingBatch.metadata,
            videos: [{ id: "slotB", status: "success", content: "video:b", storageKey: "video:b", naturalWidth: 1280, naturalHeight: 720, bytes: 200, mimeType: "video/mp4", durationMs: 5000, seedanceDraftTaskId: "draftB" }],
        },
    });
    expect(afterB.metadata?.primaryVideoId).toBe("slotA");
    expect(afterB.metadata?.content).toBe("video:a");
    expect(afterB.metadata?.videos?.find((v) => v.id === "slotB")?.content).toBe("video:b");
    expect(afterB.metadata?.status).toBe("success");

    await useGenerationCostStore.getState().write({ id: "cost-a", projectId: "p-cost-v", nodeId: "n-v", itemId: "slotA", channelId: "c", channelName: "c", modelName: "m", capability: "video" }, "pending");
    await useGenerationCostStore.getState().write({ id: "cost-b", projectId: "p-cost-v", nodeId: "n-v", itemId: "slotB", channelId: "c", channelName: "c", modelName: "m", capability: "video" }, "pending");
    const prevCostNode: CanvasNodeData = { ...loadingBatch, id: "n-v" };
    const nextCostNode: CanvasNodeData = { ...prevCostNode, metadata: { ...prevCostNode.metadata, status: "success", videos: [{ ...prevCostNode.metadata!.videos![0], status: "success", content: "video:a" }, { ...prevCostNode.metadata!.videos![1], status: "error", errorDetails: "boom" }] } };
    await cancelFailedGenerationCosts("p-cost-v", [nextCostNode], [prevCostNode]);
    const records = useGenerationCostStore.getState().records.filter((r) => r.projectId === "p-cost-v");
    expect(records.find((r) => r.id === "cost-a")?.status).toBe("pending");
    expect(records.find((r) => r.id === "cost-b")?.status).toBe("cancelled");
});
