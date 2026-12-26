import { useContext, useEffect, useState } from "react";
import { ArrowUp, LoaderCircle, Maximize2, Square } from "lucide-react";
import { Button, Modal, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { ModelPicker } from "@/components/model-picker";
import { defaultConfig, isVolcengineSeedance25, modelOptionName, resolveChannelSeedanceConfig, resolveModelChannel, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@/stores/use-config-store";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasPromptLibrary } from "./canvas-prompt-library";
import { CanvasAudioInputsContext } from "./canvas-audio-inputs";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasPromptChipInput } from "./canvas-prompt-chip-input";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import type { VideoSettingsKey } from "@/components/video-settings-panel";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import { CanvasNodeType, type CanvasGenerationMode, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { CanvasNodeReferenceBar } from "./canvas-node-reference-bar";
import { normalizeImageQualityForModel } from "@/lib/image-quality";
import { resolveGeminiMusicAudioInput } from "@/lib/gemini-audio";
import { DEFAULT_VIDEO_RATIO } from "@/lib/media-size";
import { getVideoGenerationCount } from "@/lib/canvas/canvas-generation-helpers";

export type CanvasNodeGenerationMode = CanvasGenerationMode;

type CanvasNodePromptPanelProps = {
    node: CanvasNodeData;
    isRunning: boolean;
    isPreparing?: boolean;
    onPromptChange: (nodeId: string, prompt: string) => void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => void;
    onGenerate: (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => void;
    onStop: (nodeId: string) => void;
    onGenerateFormal?: (nodeId: string) => void;
    mentionReferences?: CanvasResourceReference[];
    nodes: CanvasNodeData[];
    connectedNodes?: CanvasNodeData[];
    onDisconnectReference?: (fromNodeId: string, toNodeId: string) => void;
    onStartReferenceSelection?: (nodeId: string) => void;
    onImageSettingsOpenChange?: (open: boolean) => void;
    modeOverride?: CanvasNodeGenerationMode; // Plugin nodes set their generation type through useBuiltinPanel.mode.
};

export function CanvasNodePromptPanel({ node, nodes, isRunning, isPreparing, onPromptChange, onConfigChange, onGenerate, onStop, onGenerateFormal, mentionReferences = [], connectedNodes = [], onDisconnectReference, onStartReferenceSelection, onImageSettingsOpenChange, modeOverride }: CanvasNodePromptPanelProps) {
    const { t } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const audioInputs = useContext(CanvasAudioInputsContext);
    const mode = modeOverride ?? defaultMode(node.type);
    const config = buildNodeConfig(globalConfig, node, mode);
    const isLyriaMultiTurnEdit = mode === "audio" && resolveGeminiMusicAudioInput(config.model, config.geminiAudio, audioInputs).mode === "edit";
    const hasTextContent = node.type === CanvasNodeType.Text && Boolean(node.metadata?.content?.trim());
    const hasImageContent = node.type === CanvasNodeType.Image && Boolean(node.metadata?.content);
    const isEditingExistingContent = hasTextContent || hasImageContent;
    const canGenerateFormal = mode === "video" && node.metadata?.seedanceDraft !== false && Boolean(node.metadata?.seedanceDraftTaskId) && (isVolcengineSeedance25(config) || Boolean(config.seedance.enable25Controls) || resolveModelChannel(config, config.model).apiFormat === "tencent-vod" && modelOptionName(config.model) === "1.5-pro");
    const [prompt, setPrompt] = useState(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
    const [expanded, setExpanded] = useState(false);
    const preparing = Boolean(isPreparing) && !isRunning;

    // Restore prompts only when switching nodes; preserve the current input after generation on the same node.
    useEffect(() => {
        setPrompt(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id]);

    const updatePrompt = (value: string) => {
        setPrompt(value);
        if (isEditingExistingContent) onConfigChange(node.id, { composerContent: value });
        else onPromptChange(node.id, value);
    };

    const submit = () => {
        const text = prompt.trim();
        if (!text || isRunning || isPreparing) return;
        onGenerate(node.id, mode, text);
    };

    const openExpandedEditor = () => {
        setExpanded(true);
    };

    const changeVideoConfig = (key: VideoSettingsKey, value: string) => onConfigChange(node.id, {
        ...videoConfigPatch(key, value),
        ...(key === "seedanceDraft" && value === "true" ? { seedanceFormalResolution: config.vquality } : key === "seedanceDraft" ? { vquality: node.metadata?.seedanceFormalResolution || "720" } : {}),
    });

    return (
        <div
            data-canvas-no-zoom
            className="rounded-2xl border p-3 shadow-2xl backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} />
            <CanvasPromptChipInput
                value={prompt}
                references={mentionReferences}
                onChange={updatePrompt}
                className="thin-scrollbar h-40 w-full cursor-text resize-none rounded-xl px-3 py-2 text-sm leading-5 outline-none"
                style={{ background: "transparent", color: theme.node.text }}
                placeholder={isLyriaMultiTurnEdit ? "输入局部修改指令，如：0:30-0:45 把主音合成器换成电吉他独奏；或：把副歌歌词翻译为中文并保留原旋律" : t(`canvas.promptPanel.${mode === "image" && hasImageContent ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode}`)}
            />

            {mode === "audio" && node.metadata?.audioText ? <details className="mt-2 text-xs" style={{ color: theme.node.muted }}><summary className="cursor-pointer">查看编曲大纲／生成歌词</summary><textarea readOnly value={node.metadata.audioText} className="thin-scrollbar mt-2 h-32 w-full select-text resize-y rounded-lg bg-transparent p-2 text-sm leading-5" style={{ color: theme.node.text, border: `1px solid ${theme.node.stroke}` }} onMouseDown={(event) => event.stopPropagation()} /></details> : null}

            <div className="mt-2 flex min-w-0 items-end justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <Tooltip title={t("canvas.promptPanel.expandEditor")}>
                        <Button type="text" className="!h-8 !w-8 !min-w-8 shrink-0 !rounded-full !bg-transparent !p-0" style={{ color: theme.node.text }} icon={<Maximize2 className="size-3.5" />} onClick={openExpandedEditor} aria-label={t("canvas.promptPanel.expandEditor")} />
                    </Tooltip>
                    <CanvasPromptLibrary onSelect={updatePrompt} />
                    {mode === "image" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model, quality: normalizeImageQualityForModel(model, config.quality) })} capability="image" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasImageSettingsPopover
                                config={config}
                                placement="topLeft"
                                buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3"
                                onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })}
                                onMissingConfig={() => openConfigDialog(true)}
                                onOpenChange={onImageSettingsOpenChange}
                            />
                        </>
                    ) : mode === "video" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="video" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasVideoSettingsPopover config={config} count={getVideoGenerationCount(node.metadata?.videoCount)} onCountChange={(videoCount) => onConfigChange(node.id, { videoCount })} buttonClassName="!h-10 !max-w-[220px] !justify-start !rounded-full !px-3" onConfigChange={changeVideoConfig} />
                        </>
                    ) : mode === "audio" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="audio" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasAudioSettingsPopover config={config} buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                        </>
                    ) : (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="text" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} onConfigChange={(_, value) => onConfigChange(node.id, { reasoningEffort: value })} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                        </>
                    )}
                </div>
                <div className="flex shrink-0 flex-col gap-1.5">
                    {canGenerateFormal ? <Button type="default" className="!h-8 !min-w-16 !rounded-full !px-2 !text-xs" disabled={isRunning} onClick={() => onGenerateFormal?.(node.id)}>正式生成</Button> : null}
                    <Button
                        type="primary"
                        className="!h-10 !min-w-16 shrink-0 !rounded-full !px-3"
                        danger={isRunning}
                        disabled={preparing || (!isRunning && !prompt.trim())}
                        onClick={() => (isRunning ? onStop(node.id) : submit())}
                        aria-label={t(isRunning ? "canvas.promptPanel.stopGeneration" : "canvas.promptPanel.generate")}
                    >
                        <span className="flex items-center gap-1.5">
                            {isRunning ? (
                                <>
                                    <LoaderCircle className="size-4 animate-spin" />
                                    <Square className="size-3.5 fill-current" />
                                    <span className="text-xs font-medium">{t("canvas.promptPanel.stop")}</span>
                                </>
                            ) : preparing ? (
                                <LoaderCircle className="size-4 animate-spin" />
                            ) : (
                                <ArrowUp className="size-4" />
                            )}
                        </span>
                    </Button>
                </div>
            </div>
            <Modal title={t("canvas.promptPanel.editorTitle")} open={expanded} centered width={760} footer={null} onCancel={() => setExpanded(false)} destroyOnHidden>
                <div data-canvas-no-zoom className="pt-2" onWheelCapture={(event) => event.stopPropagation()}>
                    <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={(nodeId) => { setExpanded(false); onStartReferenceSelection?.(nodeId); }} />
                    <CanvasPromptChipInput
                        value={prompt}
                        references={mentionReferences}
                        onChange={updatePrompt}
                        className="thin-scrollbar h-[52dvh] min-h-80 w-full cursor-text overflow-y-auto rounded-xl border p-4 text-[15px] leading-6 outline-none"
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text }}
                        placeholder={isLyriaMultiTurnEdit ? "输入局部修改指令，如：0:30-0:45 把主音合成器换成电吉他独奏；或：把副歌歌词翻译为中文并保留原旋律" : t(`canvas.promptPanel.${mode === "image" && hasImageContent ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode}`)}
                    />
                </div>
            </Modal>
        </div>
    );
}

function defaultMode(type: CanvasNodeData["type"]): CanvasNodeGenerationMode {
    return type === CanvasNodeType.Text ? "text" : type === CanvasNodeType.Video ? "video" : type === CanvasNodeType.Audio ? "audio" : "image";
}

function buildNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasNodeGenerationMode): AiConfig {
    const model = resolveModelForCapability(globalConfig, node.metadata?.model, mode);
    const channel = resolveModelChannel(globalConfig, model);
    const seedance = resolveChannelSeedanceConfig(globalConfig, channel);
    const draft = node.metadata?.seedanceDraft ?? seedance.draft;
    return {
        ...globalConfig,
        model,
        seedanceChannelId: channel.id,
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        geminiImageSize: node.metadata?.geminiImageSize ?? globalConfig.geminiImageSize,
        gptImage: node.metadata?.gptImage ?? globalConfig.gptImage,
        geminiAspectRatio: node.metadata?.geminiAspectRatio ?? globalConfig.geminiAspectRatio,
        geminiThinkingLevel: node.metadata?.geminiThinkingLevel ?? globalConfig.geminiThinkingLevel,
        size: mode === "video" ? (node.metadata?.size || DEFAULT_VIDEO_RATIO) : (node.metadata?.size || globalConfig.size || defaultConfig.size),
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        seedance: {
            ...seedance,
            draft,
            taskType: node.metadata?.seedanceTaskType || seedance.taskType,
            seed: node.metadata?.seedanceSeed ?? seedance.seed,
            cameraFixed: node.metadata?.seedanceCameraFixed ?? seedance.cameraFixed,
            returnLastFrame: node.metadata?.seedanceReturnLastFrame ?? seedance.returnLastFrame,
            outputFormat: node.metadata?.seedanceOutputFormat ?? seedance.outputFormat,
            searchEnabled: node.metadata?.seedanceSearchEnabled ?? seedance.searchEnabled,
            videoDuration: node.metadata?.seedanceVideoDuration ?? seedance.videoDuration,
            draftTaskId: draft ? node.metadata?.seedanceDraftTaskId : undefined,
            formalResolution: node.metadata?.seedanceFormalResolution,
            enable25Controls: node.metadata?.seedance25Controls ?? seedance.enable25Controls,
        },
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        geminiAudio: node.metadata?.geminiAudio ?? globalConfig.geminiAudio,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

function videoConfigPatch(key: VideoSettingsKey, value: string): Partial<CanvasNodeMetadata> {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    if (key === "seedanceDraft") return { seedanceDraft: value === "true" };
    if (key === "seedanceTaskType") return { seedanceTaskType: value as "reference" | "auto" | "extend" | "edit" };
    if (key === "seedanceSeed") return { seedanceSeed: value };
    if (key === "seedanceCameraFixed") return { seedanceCameraFixed: value === "true" };
    if (key === "seedanceReturnLastFrame") return { seedanceReturnLastFrame: value === "true" };
    if (key === "seedanceOutputFormat") return { seedanceOutputFormat: value === "mov" ? "mov" : "mp4" };
    if (key === "seedanceSearchEnabled") return { seedanceSearchEnabled: value === "true" };
    if (key === "seedanceVideoDuration") return { seedanceVideoDuration: value };
    if (key === "seedance25Controls") return { seedance25Controls: value === "true" };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string | import("@/lib/gemini-audio").GeminiAudioSettings): Partial<CanvasNodeMetadata> {
    return key === "geminiAudio" ? { geminiAudio: value as import("@/lib/gemini-audio").GeminiAudioSettings } : { [key]: value as string };
}
