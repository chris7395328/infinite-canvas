import { afterAll, expect, test } from "bun:test";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
afterAll(() => { if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage); else Reflect.deleteProperty(globalThis, "localStorage"); });
const { createModelChannel, defaultConfig, defaultSeedanceConfig, resolveModelRequestConfig, useConfigStore } = await import("../src/stores/use-config-store");
const { defaultTencentVodConfig, TENCENT_VOD_VERSIONS, tencentVodCapabilities } = await import("../src/lib/tencent-vod");
const { buildGenerationConfig } = await import("../src/lib/canvas/canvas-generation-helpers");
const { CanvasNodeType } = await import("../src/types/canvas");
const { getTencentVodScript, runModelPlugin } = await import("../src/services/api/model-plugin");
const { isReplayablePluginScript } = await import("../src/services/api/model-plugin");
const { isSeedanceDraftScript } = await import("../src/lib/script-video-profile");
const channel = createModelChannel({ id: "vod", apiFormat: "tencent-vod", models: [{ name: "1.5-pro", capability: "video", script: getTencentVodScript() }], tencentVod: { ...defaultTencentVodConfig, secretId: "vod-id", secretKey: "vod-secret", subAppId: "123456" }, seedance: { ...defaultSeedanceConfig, bridgeUrl: "https://canvas.example.com/canvas-proxy", cosBucket: "fixture-bucket" } });
const config = { ...defaultConfig, model: "vod::1.5-pro", videoModel: "vod::1.5-pro", channels: [channel] };

test("VOD channel config round trips without Bearer key and isolates per-channel secrets and COS", () => {
    const restored = createModelChannel(JSON.parse(JSON.stringify(channel)));
    expect(restored.apiFormat).toBe("tencent-vod"); expect(restored.tencentVod).toEqual(channel.tencentVod);
    expect(restored.seedance?.cosBucket).toBe("fixture-bucket"); expect(restored.models[0].script).toBe(getTencentVodScript());
    expect(useConfigStore.getState().isAiConfigReady(config, config.model)).toBe(true);
    const empty = { ...config, channels: [{ ...channel, tencentVod: { ...defaultTencentVodConfig } }] };
    expect(useConfigStore.getState().isAiConfigReady(empty, empty.model)).toBe(false);
    const resolved = resolveModelRequestConfig({ ...config, seedance: { ...defaultSeedanceConfig, cosBucket: "wrong-provider" } }, config.model);
    expect(resolved.model).toBe("1.5-pro"); expect(resolved.seedance.cosBucket).toBe("fixture-bucket"); expect(resolved.tencentVod?.secretKey).toBe("vod-secret");
});

test("VOD node task type, duration, seed and last-frame settings survive generation config resolution", () => {
    const node = { id: "vod-node", type: CanvasNodeType.Video, title: "VOD", width: 340, height: 191, position: { x: 0, y: 0 }, metadata: { model: "vod::1.5-pro", seconds: "10", vquality: "2160", seedanceTaskType: "edit" as const, seedanceSeed: "42", seedanceReturnLastFrame: true } };
    const prepared = buildGenerationConfig(config, node, "video");
    const resolved = resolveModelRequestConfig(prepared, prepared.model);
    expect(resolved.tencentVod).toMatchObject({ taskType: "edit", seed: "42", returnLastFrame: true });
    expect(resolved.videoSeconds).toBe("-1"); expect(resolved.vquality).toBe("2160");
});

test("VOD script sends one backend submission with node references and settings, not a Bearer or an upstream create", async () => {
    const previousFetch = globalThis.fetch;
    useConfigStore.setState({ config: { ...config, proxyEnabled: false } });
    const requests: Array<{ url: string; body?: Record<string, unknown>; headers: Headers }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        requests.push({ url: req.url, body: req.method === "POST" ? JSON.parse(await req.text()) : undefined, headers: req.headers });
        return req.method === "GET" ? Response.json({ tencentVod: 1, tencentVodDraft: 1 }) : new Response(new Blob(["fixture-video"], { type: "video/mp4" }));
    }) as typeof fetch;
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { href: "https://canvas.example.com/" } } });
    try {
        const result = await runModelPlugin({ capability: "video", script: getTencentVodScript(), config: resolveModelRequestConfig(config, config.model), prompt: "图片1到图片2", images: ["data:image/png;base64,AQ==", "data:image/png;base64,Ag=="], params: { seconds: -1, resolution: "2160p", mode: "reference" } });
        expect(result).toBeInstanceOf(Blob);
        expect(requests.filter((item) => item.body)).toHaveLength(1);
        expect(requests[1].url).toBe("https://canvas.example.com/canvas-proxy/tencent-vod/video");
        expect(requests[1].headers.has("authorization")).toBe(false);
        expect(requests[1].body).toMatchObject({ model: "1.5-pro", params: { seconds: -1, resolution: "2160p" }, references: [{ kind: "image", source: "data:image/png;base64,AQ==" }, { kind: "image", source: "data:image/png;base64,Ag==" }], cos: { cosBucket: "fixture-bucket" } });
    } finally { globalThis.fetch = previousFetch; if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else Reflect.deleteProperty(globalThis, "window"); }
});

test("six VOD versions expose separate node capabilities and preserve the 1.5 Pro draft configuration", () => {
    expect(TENCENT_VOD_VERSIONS).toHaveLength(6);
    expect(tencentVodCapabilities("vod::1.0-pro")?.resolutions).toContain("480");
    expect(tencentVodCapabilities("1.5-pro")).toMatchObject({ draft: true, maxSeconds: 30, minSeconds: 4 });
    expect(tencentVodCapabilities("1.5-pro")?.resolutions).not.toContain("480");
    expect(tencentVodCapabilities("1.0-lite")).toMatchObject({ autoDuration: false });
    expect(tencentVodCapabilities("1.0-lite")?.resolutions).toContain("768");
    expect(tencentVodCapabilities("1.5-lite")).toMatchObject({ minSeconds: 2, maxSeconds: 30, pro: false });
    const node = { id: "draft", type: CanvasNodeType.Video, title: "Draft", width: 340, height: 191, position: { x: 0, y: 0 }, metadata: { model: "vod::1.5-pro", seedanceDraft: true, vquality: "480", seconds: "15" } };
    const prepared = buildGenerationConfig(config, node, "video");
    expect(prepared.seedance.draft).toBe(true);
    expect(resolveModelRequestConfig(prepared, prepared.model).seedance.draft).toBe(true);
    expect(buildGenerationConfig(config, { ...node, metadata: { ...node.metadata, vquality: "1080" } }, "video").vquality).toBe("480");
    expect(isSeedanceDraftScript(getTencentVodScript())).toBe(true);
    expect(isReplayablePluginScript("video", getTencentVodScript())).toBe(false);
});

test("VOD draft template returns its receipt ID and formal template sends no prompt or references", async () => {
    const previousFetch = globalThis.fetch;
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { href: "https://canvas.example.com/" } } });
    useConfigStore.setState({ config: { ...config, proxyEnabled: false } });
    const received: any[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        if (req.method === "GET") return Response.json({ tencentVod: 1, tencentVodDraft: 1 });
        received.push(JSON.parse(await req.text()));
        return new Response(new Blob(["fixture-video"], { type: "video/mp4" }), { headers: { "x-canvas-upstream-id": "original-draft" } });
    }) as typeof fetch;
    try {
        const resolved = resolveModelRequestConfig(config, config.model);
        const draft = await runModelPlugin({ capability: "video", script: getTencentVodScript(), config: { ...resolved, seedance: { ...resolved.seedance, draft: true } }, prompt: "draft prompt", images: [], params: { resolution: "480p", seconds: 15 } }) as { draftTaskId: string };
        expect(draft.draftTaskId).toBe("original-draft"); expect(received[0].tencentVod.draft).toBe(true);
        await runModelPlugin({ capability: "video", script: getTencentVodScript(), config: { ...resolved, seedance: { ...resolved.seedance, draft: false, draftTaskId: "original-draft" } }, prompt: "must not be resent", images: ["data:image/png;base64,AQ=="], params: { resolution: "1080p", seconds: 15 } });
        expect(received[1].prompt).toBeUndefined(); expect(received[1].references).toEqual([]); expect(received[1].tencentVod.draftTaskId).toBe("original-draft");
    } finally { globalThis.fetch = previousFetch; if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else Reflect.deleteProperty(globalThis, "window"); }
});
