import { useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import type { GptImageSettings } from "@/lib/gpt-image";
import { DEPLOYED_PROXY_URL } from "@/constant/runtime-config";
import { normalizeImageQualityForModel } from "@/lib/image-quality";
import { normalizeModelPrice, normalizeResolutionPrices } from "@/lib/generation-cost";
import type { ModelPrice, ResolutionPrice } from "@/types/generation-cost";
import { defaultTencentVodConfig, TENCENT_VOD_BASE_URL, type TencentVodConfig } from "@/lib/tencent-vod";
import { isSeedance25AssetsScript, isSeedanceSeriesScript, seedanceSeriesCapabilities } from "@/lib/script-video-profile";

export type ApiCallFormat = "openai" | "gemini" | "volcengine" | "tencent-vod";
export type ModelCapability = "image" | "video" | "text" | "audio";
export type ReasoningEffort = "auto" | "low" | "medium" | "high" | "xhigh";

export type ChannelModel = {
    name: string;
    capability: ModelCapability;
    script?: string;
    price?: ModelPrice;
    resolutionPrices?: ResolutionPrice[];
    seedanceVersion?: "2.0" | "2.5";
};

export type ModelChannel = {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    models: ChannelModel[];
    seedance?: SeedanceConfig;
    tencentVod?: TencentVodConfig;
};

export type SeedanceConfig = {
    bridgeUrl: string;
    usePrivateAssets: boolean;
    projectName: string;
    accessKeyId: string;
    secretAccessKey: string;
    assetGroupId: string;
    cosEnabled: boolean;
    cosBucket: string;
    cosEndpoint: string;
    cosPublicBaseUrl: string;
    cosSecretId: string;
    cosSecretKey: string;
    cosObjectPrefix: string;
    taskType: "reference" | "auto" | "extend" | "edit";
    draft: boolean;
    seed: string;
    cameraFixed: boolean;
    returnLastFrame: boolean;
    outputFormat: "mp4" | "mov";
    assetApiUrl?: string;
    assetRegion?: string;
    apiBaseUrl?: string;
    modelVersion?: "2.0" | "2.5";
    draftTaskId?: string;
    formalResolution?: string;
    searchEnabled?: boolean;
    videoDuration?: string;
    draftQuote?: string;
    draftQuoteExpiresAt?: number;
    enable25Controls?: boolean;
};

export type AiConfig = {
    tencentVod?: TencentVodConfig;
    seedanceChannelId?: string;
    geminiAudio?: import("@/lib/gemini-audio").GeminiAudioSettings;
    channelMode: "remote" | "local";
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    channels: ModelChannel[];
    seedance: SeedanceConfig;
    model: string;
    imageModel: string;
    videoModel: string;
    textModel: string;
    audioModel: string;
    audioVoice: string;
    audioFormat: string;
    audioSpeed: string;
    audioInstructions: string;
    videoSeconds: string;
    vquality: string;
    videoGenerateAudio: string;
    videoWatermark: string;
    videoMode: string;
    systemPrompt: string;
    reasoningEffort: ReasoningEffort;
    models: string[];
    quality: string;
    geminiImageSize?: string;
    gptImage?: GptImageSettings;
    geminiAspectRatio?: string;
    geminiThinkingLevel?: string;
    size: string;
    background: string;
    count: string;
    canvasImageCount: string;
    proxyEnabled: boolean;
    proxyUrl: string;
    autoFocusOnSelect: boolean;
};

export type WebdavSyncConfig = {
    url: string;
    username: string;
    password: string;
    directory: string;
    lastSyncedAt: string;
};
export type ConfigTabKey = "channels" | "seedance" | "tencent-vod" | "local-proxy" | "preferences" | "prompt-sources" | "webdav" | "local-storage" | "cost-statistics";

export type ChannelCredentialsImportResult = {
    status: "created" | "updated" | "missing-base-url" | "invalid-base-url";
    channelName?: string;
};

export const CONFIG_STORE_KEY = "infinite-canvas:ai_config_store";
const CHANNEL_MODEL_SEPARATOR = "::";
const OPENAI_BASE_URL = "https://api.openai.com";
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
export const LOCAL_PROXY_PACKAGE = "@basketikun/canvas-proxy";
export const DEFAULT_LOCAL_PROXY_URL = DEPLOYED_PROXY_URL || "http://127.0.0.1:23210";

export const defaultSeedanceConfig: SeedanceConfig = {
    bridgeUrl: DEFAULT_LOCAL_PROXY_URL,
    usePrivateAssets: true,
    projectName: "",
    accessKeyId: "",
    secretAccessKey: "",
    assetGroupId: "",
    cosEnabled: true,
    cosBucket: "",
    cosEndpoint: "https://{bucket}.cos.ap-singapore.myqcloud.com",
    cosPublicBaseUrl: "",
    cosSecretId: "",
    cosSecretKey: "",
    cosObjectPrefix: "infinite-canvas",
    taskType: "reference",
    draft: false,
    seed: "-1",
    cameraFixed: false,
    returnLastFrame: false,
    outputFormat: "mp4",
};

function normalizeSeedanceConfig(value: Partial<SeedanceConfig> | undefined): SeedanceConfig {
    const config = { ...defaultSeedanceConfig, ...value };
    return {
        ...config,
        bridgeUrl: normalizeLocalProxyUrl(config.bridgeUrl) || DEFAULT_LOCAL_PROXY_URL,
        taskType: ["reference", "auto", "extend", "edit"].includes(config.taskType) ? config.taskType : "reference",
        outputFormat: config.outputFormat === "mov" ? "mov" : "mp4",
        seed: String(config.seed || "-1"),
    };
}

export const defaultConfig: AiConfig = {
    channelMode: "local",
    baseUrl: OPENAI_BASE_URL,
    apiKey: "",
    apiFormat: "openai",
    seedance: defaultSeedanceConfig,
    channels: [
        {
            id: "default",
            name: i18n.t("config.channels.defaultName"),
            baseUrl: OPENAI_BASE_URL,
            apiKey: "",
            apiFormat: "openai",
            models: [
                { name: "gpt-image-2", capability: "image" },
                { name: "grok-imagine-video", capability: "video" },
                { name: "gpt-5.5", capability: "text" },
                { name: "gpt-4o-mini-tts", capability: "audio" },
            ],
        },
    ],
    model: "default::gpt-image-2",
    imageModel: "default::gpt-image-2",
    videoModel: "default::grok-imagine-video",
    textModel: "default::gpt-5.5",
    audioModel: "default::gpt-4o-mini-tts",
    audioVoice: "alloy",
    audioFormat: "mp3",
    audioSpeed: "1",
    audioInstructions: "",
    videoSeconds: "6",
    vquality: "720",
    videoGenerateAudio: "true",
    videoWatermark: "false",
    videoMode: "frames",
    systemPrompt: "",
    reasoningEffort: "auto",
    models: ["default::gpt-image-2", "default::grok-imagine-video", "default::gpt-5.5", "default::gpt-4o-mini-tts"],
    quality: "auto",
    size: "1:1",
    background: "",
    count: "1",
    canvasImageCount: "3",
    proxyEnabled: Boolean(DEPLOYED_PROXY_URL),
    proxyUrl: DEFAULT_LOCAL_PROXY_URL,
    autoFocusOnSelect: false,
};

export const defaultWebdavSyncConfig: WebdavSyncConfig = {
    url: "",
    username: "",
    password: "",
    directory: "infinite-canvas",
    lastSyncedAt: "",
};

type ConfigStore = {
    config: AiConfig;
    webdav: WebdavSyncConfig;
    isConfigOpen: boolean;
    configTab: ConfigTabKey;
    shouldPromptContinue: boolean;
    updateConfig: <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => void;
    importChannelCredentials: (input: { baseUrl?: string | null; apiKey?: string | null }) => ChannelCredentialsImportResult;
    updateWebdavConfig: <K extends keyof WebdavSyncConfig>(key: K, value: WebdavSyncConfig[K]) => void;
    isAiConfigReady: (config: AiConfig, model: string) => boolean;
    openConfigDialog: (shouldPromptContinue?: boolean, tab?: ConfigTabKey) => void;
    setConfigDialogOpen: (isOpen: boolean) => void;
    clearPromptContinue: () => void;
};

const VIDEO_KEYWORDS = ["video", "sora", "veo", "kling", "wan", "hailuo", "seedance"];

export function boolConfig(value: string, fallback: boolean) {
    return value ? value === "true" : fallback;
}
const AUDIO_KEYWORDS = ["audio", "tts", "speech", "voice", "music", "sound"];
const IMAGE_KEYWORDS = ["seedream", "gpt-image", "image", "dall-e", "dalle", "imagen", "flux", "sdxl", "stable-diffusion", "midjourney"];

/** Best-effort default capability for a freshly fetched model name; user can override in the channel editor. */
export function guessCapability(name: string): ModelCapability {
    const value = name.toLowerCase();
    if (VIDEO_KEYWORDS.some((keyword) => value.includes(keyword))) return "video";
    if (AUDIO_KEYWORDS.some((keyword) => value.includes(keyword))) return "audio";
    if (IMAGE_KEYWORDS.some((keyword) => value.includes(keyword))) return "image";
    return "text";
}

function findChannelModel(config: AiConfig, value: string): { channel: ModelChannel; model: ChannelModel } | null {
    const decoded = decodeChannelModel(value);
    const name = decoded?.model || value;
    const channel = decoded ? config.channels.find((item) => item.id === decoded.channelId) : config.channels.find((item) => item.models.some((model) => model.name === name));
    const model = channel?.models.find((item) => item.name === name);
    return channel && model ? { channel, model } : null;
}

export function modelCapabilityOf(config: AiConfig, value: string): ModelCapability | undefined {
    return findChannelModel(config, value)?.model.capability;
}

export function modelMatchesCapability(config: AiConfig, value: string, capability?: ModelCapability) {
    if (!capability) return true;
    return modelCapabilityOf(config, value) === capability;
}

export function resolveModelForCapability(config: AiConfig, currentModel: string | undefined, capability: ModelCapability) {
    const defaultModel = capability === "image" ? config.imageModel : capability === "video" ? config.videoModel : capability === "audio" ? config.audioModel : config.textModel;
    const fallbackModel = capability === "image" ? defaultConfig.imageModel : capability === "video" ? defaultConfig.videoModel : capability === "audio" ? defaultConfig.audioModel : defaultConfig.textModel;
    for (const model of [currentModel, defaultModel]) {
        if (!model) continue;
        const configuredCapability = modelCapabilityOf(config, model);
        if (!configuredCapability || configuredCapability === capability) return model;
    }
    return fallbackModel;
}

export function selectableModelsByCapability(config: AiConfig, capability?: ModelCapability) {
    if (!capability) return config.models;
    return config.channels.flatMap((channel) => channel.models.filter((model) => model.capability === capability).map((model) => encodeChannelModel(channel.id, model.name)));
}

/** The user script (if any) attached to a model; empty string means use the system default call. */
export function resolveModelScript(config: AiConfig, value: string) {
    return findChannelModel(config, value)?.model.script?.trim() || "";
}

function isAiConfigReady(config: AiConfig, model: string) {
    const match = findChannelModel(config, model);
    return Boolean(match && match.channel.baseUrl.trim() && (match.channel.apiFormat === "tencent-vod" ? match.channel.tencentVod?.secretId.trim() && match.channel.tencentVod?.secretKey.trim() && match.channel.tencentVod?.subAppId.trim() : match.channel.apiKey.trim()));
}

export function assertModelAvailable(config: AiConfig, model: string) {
    if (!findChannelModel(config, model)) throw new Error(i18n.t("apiErrors.modelUnavailable"));
}

export const useConfigStore = create<ConfigStore>()(
    persist(
        (set, get) => ({
            config: defaultConfig,
            webdav: defaultWebdavSyncConfig,
            isConfigOpen: false,
            configTab: "channels",
            shouldPromptContinue: false,
            updateConfig: (key, value) =>
                set((state) => {
                    const config = { ...state.config, [key]: value };
                    if (key === "imageModel") config.quality = normalizeImageQualityForModel(String(value), config.quality);
                    if (key === "quality") config.quality = normalizeImageQualityForModel(config.imageModel || config.model, String(value));
                    return { config };
                }),
            importChannelCredentials: (input) => {
                const currentConfig = get().config;
                const result = upsertChannelCredentials(currentConfig, input);
                if (result.config !== currentConfig) set({ config: result.config });
                return { status: result.status, channelName: result.channelName };
            },
            updateWebdavConfig: (key, value) =>
                set((state) => ({
                    webdav: {
                        ...state.webdav,
                        [key]: value,
                    },
                })),
            isAiConfigReady: (config, model) => isAiConfigReady(config, model),
            openConfigDialog: (shouldPromptContinue = false, configTab = "channels") => set({ isConfigOpen: true, shouldPromptContinue, configTab }),
            setConfigDialogOpen: (isConfigOpen) => set({ isConfigOpen }),
            clearPromptContinue: () => set({ shouldPromptContinue: false }),
        }),
        {
            name: CONFIG_STORE_KEY,
            partialize: (state) => ({ config: state.config, webdav: state.webdav }),
            merge: (persisted, current) => {
                const persistedState = (persisted || {}) as Partial<ConfigStore>;
                const persistedConfig = (persistedState.config || {}) as Partial<AiConfig>;
                const persistedWebdav = (persistedState.webdav || {}) as Partial<WebdavSyncConfig>;
                const config = { ...defaultConfig, ...persistedConfig, seedance: normalizeSeedanceConfig(persistedConfig.seedance) };
                if (!Array.isArray(persistedConfig.channels)) config.channels = [];
                const channels = normalizeChannels(config);
                const models = modelOptionsFromChannels(channels);
                return {
                    ...current,
                    webdav: { ...defaultWebdavSyncConfig, ...persistedWebdav },
                    config: {
                        ...config,
                        channelMode: "local",
                        apiFormat: normalizeApiFormat(config.apiFormat),
                        channels,
                        models,
                        imageModel: normalizeModelOptionValue(config.imageModel || config.model, channels),
                        videoModel: normalizeModelOptionValue(config.videoModel, channels),
                        textModel: normalizeModelOptionValue(config.textModel || config.model, channels),
                        audioModel: normalizeModelOptionValue(config.audioModel || defaultConfig.audioModel, channels),
                        audioVoice: config.audioVoice || defaultConfig.audioVoice,
                        audioFormat: config.audioFormat || defaultConfig.audioFormat,
                        audioSpeed: config.audioSpeed || defaultConfig.audioSpeed,
                        audioInstructions: config.audioInstructions || "",
                        reasoningEffort: config.reasoningEffort || "auto",
                        videoSeconds: config.videoSeconds || "6",
                        vquality: config.vquality || "720",
                        videoGenerateAudio: config.videoGenerateAudio || "true",
                        videoWatermark: config.videoWatermark || "false",
                        videoMode: config.videoMode === "reference" ? "reference" : "frames",
                        canvasImageCount: config.canvasImageCount || "3",
                        autoFocusOnSelect: Boolean(config.autoFocusOnSelect),
                        proxyEnabled: Boolean(config.proxyEnabled),
                        proxyUrl: normalizeLocalProxyUrl(config.proxyUrl) || DEFAULT_LOCAL_PROXY_URL,
                    },
                };
            },
        },
    ),
);

export function useEffectiveConfig() {
    const config = useConfigStore((state) => state.config);
    return useMemo(() => ({ ...config, channelMode: "local" as const }), [config]);
}

/** Normalize a mixed list of raw model names or model objects into deduped ChannelModel entries. */
export function normalizeChannelModels(models: Array<string | ChannelModel> | undefined): ChannelModel[] {
    const seen = new Set<string>();
    const result: ChannelModel[] = [];
    for (const item of models || []) {
        const name = (typeof item === "string" ? item : item?.name || "").trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const capability = typeof item === "string" ? guessCapability(name) : item.capability || guessCapability(name);
        const script = typeof item === "string" ? undefined : item.script?.trim() || undefined;
        const seedanceVersion = typeof item === "string" ? undefined : item.seedanceVersion;
        const price = typeof item === "string" ? undefined : normalizeModelPrice(item.price);
        const resolutionPrices = typeof item === "string" ? [] : normalizeResolutionPrices(item.resolutionPrices, capability);
        result.push({ name, capability, script, ...(price ? { price } : {}), ...(resolutionPrices.length ? { resolutionPrices } : {}), ...(seedanceVersion === "2.0" || seedanceVersion === "2.5" ? { seedanceVersion } : {}) });
    }
    return result;
}

export function createModelChannel(channel?: Partial<ModelChannel>): ModelChannel {
    const apiFormat = normalizeApiFormat(channel?.apiFormat);
    return {
        id: channel?.id?.trim() || nanoid(),
        name: channel?.name?.trim() || i18n.t("config.channels.newName"),
        baseUrl: channel?.baseUrl?.trim() || defaultBaseUrlForApiFormat(apiFormat),
        apiKey: channel?.apiKey || "",
        apiFormat,
        models: normalizeChannelModels(channel?.models),
        ...(channel?.seedance ? { seedance: normalizeSeedanceConfig(channel.seedance) } : {}),
        ...(channel?.tencentVod ? { tencentVod: { ...defaultTencentVodConfig, ...channel.tencentVod } } : {}),
    };
}

export function upsertChannelCredentials(
    config: AiConfig,
    input: { baseUrl?: string | null; apiKey?: string | null },
): ChannelCredentialsImportResult & { config: AiConfig } {
    const rawBaseUrl = input.baseUrl?.trim() || "";
    if (!rawBaseUrl) return { status: "missing-base-url", config };
    if (!isHttpBaseUrl(rawBaseUrl)) return { status: "invalid-base-url", config };

    const baseUrl = normalizeImportedBaseUrl(rawBaseUrl);
    const apiKey = input.apiKey?.trim() || "";
    const matchingIndex = config.channels.findIndex((channel) => normalizedBaseUrlKey(channel.baseUrl) === normalizedBaseUrlKey(baseUrl));

    if (matchingIndex >= 0) {
        const existing = config.channels[matchingIndex];
        if (existing.baseUrl === baseUrl && (!apiKey || existing.apiKey === apiKey)) {
            return { status: "updated", channelName: existing.name, config };
        }
        const updated = { ...existing, baseUrl, ...(apiKey ? { apiKey } : {}) };
        const channels = config.channels.map((channel, index) => (index === matchingIndex ? updated : channel));
        return { status: "updated", channelName: existing.name, config: { ...config, channels } };
    }

    const channel = createModelChannel({
        name: importedChannelName(baseUrl),
        baseUrl,
        apiKey,
        apiFormat: "openai",
        models: [],
    });
    return { status: "created", channelName: channel.name, config: { ...config, channels: [...config.channels, channel] } };
}

function isHttpBaseUrl(baseUrl: string) {
    try {
        const url = new URL(baseUrl);
        return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
    } catch {
        return false;
    }
}

function normalizedBaseUrlKey(baseUrl: string) {
    try {
        return stripTrailingApiVersion(normalizeImportedBaseUrl(baseUrl));
    } catch {
        return stripTrailingApiVersion(baseUrl.trim().replace(/\/+$/, ""));
    }
}

function normalizeImportedBaseUrl(baseUrl: string) {
    const url = new URL(baseUrl.trim());
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
}

function stripTrailingApiVersion(baseUrl: string) {
    return baseUrl.replace(/\/v1$/i, "");
}

function importedChannelName(baseUrl: string) {
    const hostname = new URL(baseUrl).hostname;
    return hostname.replace(/^(?:www|api)\./i, "") || i18n.t("config.channels.newName");
}

export function encodeChannelModel(channelId: string, model: string) {
    return `${channelId}${CHANNEL_MODEL_SEPARATOR}${model.trim()}`;
}

export function isChannelModelValue(value: string) {
    return value.includes(CHANNEL_MODEL_SEPARATOR);
}

export function decodeChannelModel(value: string) {
    const index = value.indexOf(CHANNEL_MODEL_SEPARATOR);
    if (index < 0) return null;
    return { channelId: value.slice(0, index), model: value.slice(index + CHANNEL_MODEL_SEPARATOR.length) };
}

export function modelOptionName(value: string) {
    return decodeChannelModel(value)?.model || value;
}

export function modelOptionLabel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    if (!decoded) return value;
    const channel = config.channels.find((item) => item.id === decoded.channelId);
    return channel ? `${decoded.model}（${channel.name}）` : decoded.model;
}

export function modelOptionsFromChannels(channels: ModelChannel[]) {
    return uniqueModelOptions(channels.flatMap((channel) => channel.models.map((model) => encodeChannelModel(channel.id, model.name))));
}

export function normalizeModelOptionValue(value: string | undefined, channels: ModelChannel[]) {
    const model = (value || "").trim();
    if (!model) return "";
    const decoded = decodeChannelModel(model);
    if (decoded) {
        return model;
    }
    const channel = channels.find((item) => item.models.some((entry) => entry.name === model)) || channels[0];
    return channel && channel.models.some((item) => item.name === model) ? encodeChannelModel(channel.id, model) : model;
}

export function resolveModelChannel(config: AiConfig, value: string) {
    const decoded = decodeChannelModel(value);
    const model = decoded?.model || value;
    const matched = decoded ? config.channels.find((channel) => channel.id === decoded.channelId) : config.channels.find((channel) => channel.models.some((item) => item.name === model));
    return matched || config.channels[0] || createModelChannel({ id: "default", name: i18n.t("config.channels.defaultName"), baseUrl: config.baseUrl, apiKey: config.apiKey, apiFormat: config.apiFormat, models: config.models.map(modelOptionName).map((name) => ({ name, capability: guessCapability(name) })) });
}

export function resolveModelRequestConfig(config: AiConfig, value: string) {
    const channel = resolveModelChannel(config, value);
    const selected = channel.models.find((item) => item.name === modelOptionName(value));
    return {
        ...config,
        model: modelOptionName(value || config.model),
        baseUrl: channel.baseUrl,
        apiKey: channel.apiKey,
        apiFormat: channel.apiFormat,
        tencentVod: channel.tencentVod ? { ...defaultTencentVodConfig, ...channel.tencentVod, taskType: config.seedanceChannelId === channel.id ? config.seedance.taskType : channel.tencentVod.taskType, seed: config.seedanceChannelId === channel.id ? config.seedance.seed : channel.tencentVod.seed, returnLastFrame: config.seedanceChannelId === channel.id ? config.seedance.returnLastFrame : channel.tencentVod.returnLastFrame } : undefined,
        seedance: { ...(config.seedanceChannelId === channel.id ? config.seedance : resolveChannelSeedanceConfig(config, channel)), modelVersion: selected?.seedanceVersion || seedanceModelVersion(config, value) },
        seedanceChannelId: channel.id,
    };
}

export function resolveChannelSeedanceConfig(config: AiConfig, channel: ModelChannel): SeedanceConfig {
    if (channel.apiFormat === "tencent-vod") return { ...normalizeSeedanceConfig(channel.seedance), taskType: channel.tencentVod?.taskType || "reference", seed: channel.tencentVod?.seed || "-1", returnLastFrame: channel.tencentVod?.returnLastFrame || false, draft: false };
    if (channel.seedance) return normalizeSeedanceConfig(channel.seedance);
    if (/^https:\/\/ark\.cn-beijing\.volces\.com\/api\/v3\/?$/i.test(channel.baseUrl)) return normalizeSeedanceConfig(config.seedance);
    return normalizeSeedanceConfig({ bridgeUrl: config.seedance.bridgeUrl });
}

export function seedanceModelVersion(config: AiConfig, value: string): "2.0" | "2.5" | undefined {
    const selected = findChannelModel(config, value)?.model;
    if (selected?.seedanceVersion) return selected.seedanceVersion;
    const name = modelOptionName(value).toLowerCase();
    if (/seedance-2-5/.test(name)) return "2.5";
    if (/seedance-2-0/.test(name)) return "2.0";
    return undefined;
}

export function isVolcengineSeedance25(config: AiConfig) {
    const channel = resolveModelChannel(config, config.model);
    const script = findChannelModel(config, config.model)?.model.script;
    if (isSeedanceSeriesScript(script)) return seedanceSeriesCapabilities(script, config.model)?.v25 === true;
    // Channels saved before the dedicated Volcengine format was added kept the
    // OpenAI format, but already pointed at Ark's v3 endpoint. Keep those
    // existing local configurations working rather than hiding 2.5 controls.
    const isArkChannel =
        channel.apiFormat === "volcengine" ||
        /ark\.cn-beijing\.volces\.com\/api\/v3/i.test(channel.baseUrl || "");
    return isSeedance25AssetsScript(findChannelModel(config, config.model)?.model.script) || isArkChannel && seedanceModelVersion(config, config.model) === "2.5";
}

function normalizeChannels(config: AiConfig) {
    const persistedChannels = Array.isArray(config.channels) ? config.channels : [];
    const channels = persistedChannels.map((channel, index) =>
        createModelChannel({
            ...channel,
            id: channel.id || (index === 0 ? "default" : `channel-${index + 1}`),
            name: channel.name || (index === 0 ? i18n.t("config.channels.defaultName") : i18n.t("config.channels.indexedName", { index: index + 1 })),
            models: normalizeChannelModels(channel.models),
        }),
    );
    if (!channels.length) {
        channels.push(
            createModelChannel({
                id: "default",
                name: i18n.t("config.channels.defaultName"),
                baseUrl: config.baseUrl || defaultConfig.baseUrl,
                apiKey: config.apiKey || "",
                apiFormat: config.apiFormat || defaultConfig.apiFormat,
                models: normalizeChannelModels([config.model, config.imageModel, config.videoModel, config.textModel, config.audioModel].map(modelOptionName)),
            }),
        );
    }
    return channels;
}

export function defaultBaseUrlForApiFormat(apiFormat: ApiCallFormat) {
    if (apiFormat === "tencent-vod") return TENCENT_VOD_BASE_URL;
    if (apiFormat === "gemini") return GEMINI_BASE_URL;
    if (apiFormat === "volcengine") return "https://ark.cn-beijing.volces.com/api/v3";
    return OPENAI_BASE_URL;
}

function normalizeApiFormat(apiFormat: unknown): ApiCallFormat {
    return apiFormat === "gemini" || apiFormat === "volcengine" || apiFormat === "tencent-vod" ? apiFormat : "openai";
}

function uniqueModelOptions(models: string[]) {
    return Array.from(new Set((models || []).map((model) => model.trim()).filter(Boolean)));
}

export function buildApiUrl(baseUrl: string, path: string) {
    const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    if (lowerBaseUrl.endsWith("/api/v3")) return withLocalProxy(`${normalizedBaseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    const apiBaseUrl = lowerBaseUrl.endsWith("/v1") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1`;
    return withLocalProxy(`${apiBaseUrl}${path}`);
}

export function normalizeLocalProxyUrl(value: string) {
    const trimmed = value.trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    if (DEPLOYED_PROXY_URL && /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost):23210$/i.test(trimmed)) return DEPLOYED_PROXY_URL;
    if (trimmed.startsWith("/") && !trimmed.startsWith("//") && typeof window !== "undefined") return new URL(trimmed, window.location.origin).href.replace(/\/+$/, "");
    return /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** Prefix an outgoing request with the local forwarding proxy so the browser is not blocked by CORS. */
export function withLocalProxy(url: string) {
    const { proxyEnabled, proxyUrl } = useConfigStore.getState().config;
    if (!proxyEnabled || !/^https?:\/\//i.test(url)) return url;
    const base = normalizeLocalProxyUrl(proxyUrl);
    if (!base || url.startsWith(`${base}/`)) return url;
    return `${base}/${url}`;
}
