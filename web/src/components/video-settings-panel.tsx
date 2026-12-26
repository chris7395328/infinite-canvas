import { useEffect, useState, type ReactNode } from "react";
import { Slider, Switch } from "antd";
import { useTranslation } from "react-i18next";

import i18n from "@/i18n";
import { ImageSettingsTheme } from "@/components/image-settings-panel";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { computeVideoSize, DEFAULT_VIDEO_RATIO, inferVideoRatio, parseVideoResolution, readVideoDimensions, VIDEO_SECONDS_MAX, VIDEO_SECONDS_MIN, videoRatioOptions } from "@/lib/media-size";
import { getVideoGenerationCount } from "@/lib/canvas/canvas-generation-helpers";
import { isVolcengineSeedance25, modelOptionName, resolveModelRequestConfig, resolveModelScript, seedanceModelVersion, type AiConfig } from "@/stores/use-config-store";
import { isSeedance25AssetsScript, seedanceSeriesCapabilities } from "@/lib/script-video-profile";
import { tencentVodCapabilities } from "@/lib/tencent-vod";

const resolutionOptions = [
    { value: "480", label: "480p" },
    { value: "720", label: "720p" },
    { value: "1080", label: "1080p" },
];
const videoModeOptions = [
    { value: "frames", labelKey: "frames" },
    { value: "reference", labelKey: "reference" },
];
const seedanceTaskTypeLabels = {
    reference: "全模态参考",
    auto: "自动识别",
    extend: "延长视频",
    edit: "视频编辑",
} as const;

export const videoResolutionOptions = resolutionOptions.map((item) => ({ value: item.value, label: item.label }));
export const videoSizeOptions = videoRatioOptions.map((item) => ({ value: item.value, get label() { return item.value === "auto" ? i18n.t("settingsPanels.common.auto") : item.value; } }));
export const videoSecondsRange = { min: VIDEO_SECONDS_MIN, max: VIDEO_SECONDS_MAX };

export type VideoSettingsKey = "vquality" | "size" | "videoSeconds" | "videoGenerateAudio" | "videoWatermark" | "videoMode" | "seedanceDraft" | "seedanceTaskType" | "seedanceSeed" | "seedanceCameraFixed" | "seedanceReturnLastFrame" | "seedanceOutputFormat" | "seedanceSearchEnabled" | "seedanceVideoDuration" | "seedance25Controls";

type VideoSettingsPanelProps = {
    config: AiConfig;
    onConfigChange: (key: VideoSettingsKey, value: string) => void;
    count?: number;
    onCountChange?: (count: number) => void;
    theme: CanvasTheme;
    showTitle?: boolean;
    className?: string;
};

export function VideoSettingsPanel({ config, onConfigChange, count, onCountChange, theme, showTitle = true, className = "w-[320px] space-y-4 rounded-2xl px-1 py-0.5" }: VideoSettingsPanelProps) {
    const { t } = useTranslation();
    const autoSeedance25 = isVolcengineSeedance25(config);
    const isAssetsProfile = isSeedance25AssetsScript(resolveModelScript(config, config.model));
    const series = seedanceSeriesCapabilities(resolveModelScript(config, config.model), config.model);
    const modelName = modelOptionName(config.model).replace(/^models\//, "").toLowerCase();
    const channel = resolveModelRequestConfig(config, config.model);
    const isVod = channel.apiFormat === "tencent-vod";
    const isVod15 = isVod && modelName === "1.5-pro";
    const vod = isVod ? tencentVodCapabilities(modelName) : undefined;
    const seedance = channel.seedance;
    const isOfficialArk = channel.apiFormat === "volcengine" || /ark\.cn-beijing\.volces\.com\/api\/v3/i.test(channel.baseUrl);
    const isSeedance20 = isOfficialArk && seedanceModelVersion(config, config.model) === "2.0";
    const isSeedance20Fast = isSeedance20 && /fast|mini/.test(modelName);
    const isOmni = channel.apiFormat === "gemini" && /^https:\/\/generativelanguage\.googleapis\.com(?:\/|$)/i.test(channel.baseUrl) && /^gemini-omni-/.test(modelName);
    const canToggleSeedance25 = !autoSeedance25 && !isVod && !series && !isOmni;
    const manualSeedance25 = canToggleSeedance25 && Boolean(seedance.enable25Controls);
    const isSeedance25 = autoSeedance25 || manualSeedance25;
    const seriesEdit = Boolean(series?.v25 && seedance.taskType === "edit");
    const inputVideoSeconds = String(seedance.videoDuration ?? "").trim() ? Number(seedance.videoDuration) : undefined;
    const isDraft = (isVod ? vod?.draft : isSeedance25) && !seriesEdit && seedance.draft;
    const minSeconds = vod?.minSeconds ?? (isOmni ? 3 : VIDEO_SECONDS_MIN);
    const maxSeconds = vod?.maxSeconds ?? series?.maxSeconds ?? (isOmni ? 10 : isSeedance20 ? 15 : VIDEO_SECONDS_MAX);
    const seconds = Math.max(minSeconds, Math.round(Number(config.videoSeconds) || 6));
    const videoMode = normalizeVideoModeValue(config.videoMode);
    const omniResolutionOptions = [{ value: "360", label: "360p" }, { value: "720", label: "720p" }, { value: "1080", label: "1080p" }, { value: "2160", label: "4K" }];
    const manual25ResolutionOptions = [...resolutionOptions, { value: "2160", label: "4K" }];
    const allowedResolutions = series ? resolutionOptions.filter((item) => series.resolutions.includes(item.value)) : vod ? vod.resolutions.map((value) => ({ value, label: value === "1440" ? "2K" : value === "2160" ? "4K" : value + "P" })) : isOmni ? omniResolutionOptions : manualSeedance25 ? manual25ResolutionOptions : isSeedance20Fast ? resolutionOptions.filter((item) => item.value !== "1080") : resolutionOptions;
    const requestedResolution = parseVideoResolution(config.vquality);
    const resolution = isDraft ? "480" : allowedResolutions.some((item) => item.value === requestedResolution) ? requestedResolution : vod?.resolutions[1] || "720";
    const selectedRatio = inferVideoRatio(config.size || DEFAULT_VIDEO_RATIO);
    const fixedDimensions = Boolean(series) || isVod || isOmni || isSeedance20 || isSeedance25;
    const dimensions = readVideoDimensions(fixedDimensions ? computeVideoSize(resolution, selectedRatio === "auto" ? DEFAULT_VIDEO_RATIO : selectedRatio) : config.size || DEFAULT_VIDEO_RATIO, resolution, selectedRatio);
    const applySize = (nextResolution: string, ratio: string) => {
        onConfigChange("vquality", nextResolution);
        onConfigChange("size", computeVideoSize(nextResolution, ratio));
    };
    const selectResolution = (nextResolution: string) => {
        if (selectedRatio === "auto") onConfigChange("vquality", nextResolution);
        else applySize(nextResolution, selectedRatio);
    };
    useEffect(() => {
        const smartEdit = (vod?.autoDuration || isAssetsProfile || series || manualSeedance25 || isSeedance25 && seedance.taskType === "edit") && config.videoSeconds === "-1";
        if (!seriesEdit && !smartEdit && String(seconds) !== String(config.videoSeconds)) onConfigChange("videoSeconds", String(seconds));
        if (series) {
            if (seedance.taskType === "extend" || !series.v25 && seedance.taskType === "edit") onConfigChange("seedanceTaskType", "reference");
            if ((!series.v25 || seriesEdit) && seedance.draft) onConfigChange("seedanceDraft", "false");
            if (seriesEdit && config.videoSeconds !== "0") onConfigChange("videoSeconds", "0");
            if (seriesEdit && config.size !== "auto") onConfigChange("size", "auto");
        }
        if (resolution !== requestedResolution) onConfigChange("vquality", resolution);
        // MOV is 2.5-only. Clear a persisted 2.5 choice when switching to Seedance 2.0.
        if (isSeedance20 && seedance.outputFormat !== "mp4") onConfigChange("seedanceOutputFormat", "mp4");
        if (isVod && !vod?.draft && seedance.draft) onConfigChange("seedanceDraft", "false");
        if (isVod && !vod?.pro && ["edit", "extend"].includes(seedance.taskType)) onConfigChange("seedanceTaskType", "reference");
        if (vod?.pro && ["edit", "extend"].includes(seedance.taskType) && config.size !== "auto") onConfigChange("size", "auto");
        if (vod?.pro && seedance.taskType === "edit" && config.videoSeconds !== "-1") onConfigChange("videoSeconds", "-1");
        const adaptive = (isSeedance25 || vod?.pro) && ["extend", "edit"].includes(seedance.taskType);
        if (!isDraft && !adaptive && selectedRatio !== "auto" && (fixedDimensions || resolution !== requestedResolution)) {
            const nextSize = computeVideoSize(resolution, selectedRatio);
            if (config.size !== nextSize) onConfigChange("size", nextSize);
        }
    }, [config.model, config.size, config.videoSeconds, config.vquality, seedance.taskType, seedance.outputFormat, seconds, isDraft, isSeedance25, manualSeedance25, isAssetsProfile, isVod, isVod15, fixedDimensions, resolution, requestedResolution, selectedRatio, onConfigChange, Boolean(series), seriesEdit, seedance.draft]);

    return (
        <ImageSettingsTheme theme={theme}>
            <div className={className} style={{ color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()}>
                {showTitle ? <div className="text-lg font-semibold">{t("settingsPanels.video.title")}</div> : null}
                {isVod ? <SettingGroup title={`WAND-Vega ${modelName}`} color={theme.node.muted}>
                    {vod?.pro ? <div className="grid grid-cols-4 gap-2">{(Object.keys(seedanceTaskTypeLabels) as Array<keyof typeof seedanceTaskTypeLabels>).map((taskType) => <OptionPill key={taskType} selected={seedance.taskType === taskType} theme={theme} onClick={() => { onConfigChange("seedanceTaskType", taskType); if (["extend", "edit"].includes(taskType)) onConfigChange("size", "auto"); if (taskType === "edit") onConfigChange("videoSeconds", "-1"); }}>{seedanceTaskTypeLabels[taskType]}</OptionPill>)}</div> : null}
                    {isVod15 ? <label className="flex items-center justify-between text-sm">草稿模式（480P）<Switch size="small" checked={Boolean(isDraft)} onChange={(value) => onConfigChange("seedanceDraft", String(value))} /></label> : null}
                    <div className="flex flex-wrap gap-3 text-xs">
                        <label className="flex items-center gap-2">生成音轨<Switch size="small" checked={config.videoGenerateAudio !== "false"} onChange={(value) => onConfigChange("videoGenerateAudio", String(value))} /></label>
                        {vod?.pro ? <><label className="flex items-center gap-2">水印<Switch size="small" checked={config.videoWatermark === "true"} onChange={(value) => onConfigChange("videoWatermark", String(value))} /></label>
                        <label className="flex items-center gap-2">返回尾帧<Switch size="small" checked={seedance.returnLastFrame} onChange={(value) => onConfigChange("seedanceReturnLastFrame", String(value))} /></label></> : null}
                    </div>
                    {vod?.pro ? <label className="flex items-center gap-2 text-xs">Seed<input type="number" className="min-w-0 flex-1 rounded border bg-transparent p-2" value={seedance.seed} onMouseDown={(event) => event.stopPropagation()} onChange={(event) => onConfigChange("seedanceSeed", event.target.value)} /></label> : null}
                    <div className="text-xs" style={{ color: theme.node.muted }}>{isVod15 ? "1.5 Pro 对应2.5：草稿固定480P；成功后按原样片任务ID转正，正式输出720P～4K。" : vod?.pro ? "1.0 Pro 系列对应2.0：480P～4K，4～15秒；支持参考／编辑／延长。" : modelName === "1.5-lite" ? "1.5 Lite：480P～4K，2～30秒或自动时长；最多10图／5视频／5音频。素材使用COS公网URL。" : "1.0 Lite：480P／768P／1080P／2K／4K，4～15秒。素材使用COS公网URL，不支持草稿、私域素材ID或自动时长。"} 返回尾帧目前不自动另建图片节点。</div>
                </SettingGroup> : null}
                {series ? <SettingGroup title={`${modelName} · 平台协议`} color={theme.node.muted}>
                    {series.v25 ? <div className="grid grid-cols-3 gap-2">{(["reference", "auto", "edit"] as const).map((taskType) => <OptionPill key={taskType} selected={seedance.taskType === taskType} theme={theme} onClick={() => {
                        onConfigChange("seedanceTaskType", taskType);
                        if (taskType === "edit") { onConfigChange("seedanceDraft", "false"); onConfigChange("videoSeconds", "0"); onConfigChange("size", "auto"); }
                        else if (config.videoSeconds === "0") onConfigChange("videoSeconds", "6");
                    }}>{seedanceTaskTypeLabels[taskType]}</OptionPill>)}</div> : null}
                    {series.v25 && !seriesEdit ? <label className="flex items-center justify-between text-sm">样片模式（480p）<Switch size="small" checked={isDraft} onChange={(checked) => { onConfigChange("seedanceDraft", String(checked)); if (checked) onConfigChange("vquality", "480"); }} /></label> : null}
                    <div className="flex flex-wrap gap-3 text-xs">
                        <label className="flex items-center gap-2">生成音轨<Switch size="small" checked={config.videoGenerateAudio !== "false"} onChange={(value) => onConfigChange("videoGenerateAudio", String(value))} /></label>
                        <label className="flex items-center gap-2">启用搜索<Switch size="small" checked={seedance.searchEnabled !== false} onChange={(value) => onConfigChange("seedanceSearchEnabled", String(value))} /></label>
                    </div>
                    <div className="text-xs" style={{ color: theme.node.muted }}>{seriesEdit ? "编辑需恰好一段4～30秒视频，可加最多30图，不接受参考音频。输出时长和画幅跟随输入；不支持样片、延长、Seed、水印或MOV等未公布字段。" : series.v25 ? "4～30秒或智能时长；最多30图／10视频／10音频，合计50份。参考素材走已有COS公网URL；样片完成后先确认平台报价再转正片。" : "4～15秒或智能时长；最多9图／3视频／3音频，合计15份。参考素材走已有COS公网URL；不支持编辑或样片。"}</div>
                </SettingGroup> : null}
                {canToggleSeedance25 ? (
                    <label className="flex h-9 items-center justify-between rounded-full border px-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                        Seedance 2.5 专属控件
                        <Switch size="small" checked={manualSeedance25} onChange={(checked) => onConfigChange("seedance25Controls", String(checked))} />
                    </label>
                ) : null}
                {isSeedance25 && !series ? (
                    <SettingGroup title="Seedance 2.5" color={theme.node.muted}>
                        <div className="space-y-2.5">
                            <div className="text-xs" style={{ color: theme.node.muted }}>任务类型</div>
                            <div className="grid grid-cols-4 gap-2">
                                {(Object.keys(seedanceTaskTypeLabels) as Array<keyof typeof seedanceTaskTypeLabels>).map((taskType) => (
                                    <OptionPill key={taskType} selected={seedance.taskType === taskType} theme={theme} onClick={() => { onConfigChange("seedanceTaskType", taskType); if (taskType === "extend" || taskType === "edit") onConfigChange("size", "auto"); if (taskType === "edit") onConfigChange("videoSeconds", "-1"); }}><span className="block whitespace-nowrap text-[11px] leading-none">{seedanceTaskTypeLabels[taskType]}</span></OptionPill>
                                ))}
                            </div>
                        </div>
                        <label className="flex h-9 items-center justify-between rounded-full border px-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                            草稿模式
                            <Switch size="small" checked={isDraft} onChange={(checked) => { onConfigChange("seedanceDraft", String(checked)); if (checked) onConfigChange("vquality", "480"); }} />
                        </label>
                        <div className={isAssetsProfile ? "space-y-2.5" : "grid grid-cols-2 gap-2.5"}>
                            {!isAssetsProfile ? <label className="flex h-9 items-center justify-between rounded-full border px-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                                固定镜头
                                <Switch size="small" checked={seedance.cameraFixed} onChange={(checked) => onConfigChange("seedanceCameraFixed", String(checked))} />
                            </label> : null}
                            {!isAssetsProfile || !isDraft ? <label className="flex h-9 items-center justify-between rounded-full border px-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                                返回尾帧
                                <Switch size="small" checked={seedance.returnLastFrame} onChange={(checked) => onConfigChange("seedanceReturnLastFrame", String(checked))} />
                            </label> : null}
                        </div>
                        <div className={isAssetsProfile ? "space-y-2.5" : "grid grid-cols-[1fr_104px] items-center gap-2.5"}>
                            <div className="grid grid-cols-2 gap-2">
                                {(["mp4", "mov"] as const).map((format) => <OptionPill key={format} selected={seedance.outputFormat === format} theme={theme} onClick={() => onConfigChange("seedanceOutputFormat", format)}>{format.toUpperCase()}</OptionPill>)}
                            </div>
                            {!isAssetsProfile ? <label className="flex h-9 overflow-hidden rounded-full border text-sm" style={{ borderColor: theme.node.stroke }}>
                                <span className="grid shrink-0 place-items-center px-2 text-xs" style={{ color: theme.node.muted }}>Seed</span>
                                <input type="number" className="min-w-0 flex-1 bg-transparent pr-2 text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" value={seedance.seed} onChange={(event) => onConfigChange("seedanceSeed", event.target.value)} onMouseDown={(event) => event.stopPropagation()} />
                            </label> : null}
                        </div>
                        {manualSeedance25 ? (
                            <div className="grid grid-cols-2 gap-2.5">
                                <label className="flex h-9 items-center justify-between rounded-full border px-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                                    生成音轨
                                    <Switch size="small" checked={config.videoGenerateAudio !== "false"} onChange={(checked) => onConfigChange("videoGenerateAudio", String(checked))} />
                                </label>
                                <label className="flex h-9 items-center justify-between rounded-full border px-3 text-sm" style={{ borderColor: theme.node.stroke }}>
                                    水印
                                    <Switch size="small" checked={config.videoWatermark === "true"} onChange={(checked) => onConfigChange("videoWatermark", String(checked))} />
                                </label>
                            </div>
                        ) : null}
                        {isDraft ? <div className="text-xs" style={{ color: theme.node.muted }}>草稿固定为 480p；生成成功后可在视频节点中发起正式生成。</div> : null}
                        {isAssetsProfile ? <div className="text-xs" style={{ color: theme.node.muted }}>素材先经已有COS及当前平台素材库；真人须先在平台认证。首帧／首尾帧使用自适应比例。此渠道未公布固定镜头及Seed参数，不发送；尾帧不会自动另建图片节点。</div> : null}
                    </SettingGroup>
                ) : null}
                <SettingGroup title={t("settingsPanels.video.quality")} color={theme.node.muted}>
                    {isDraft ? <div className="flex h-9 items-center justify-center rounded-full border text-sm" style={{ borderColor: theme.node.stroke }}>480p（草稿模式锁定）</div> : <div className="grid grid-cols-4 gap-2.5">{allowedResolutions.map((item) => (<OptionPill key={item.value} selected={resolution === item.value} theme={theme} onClick={() => selectResolution(item.value)}>{item.label}</OptionPill>))}</div>}
                </SettingGroup>
                {!seriesEdit ? <SettingGroup title={t("settingsPanels.video.size")} color={theme.node.muted}>
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5">
                        <DimensionInput prefix="W" value={dimensions.width} disabled={fixedDimensions || selectedRatio === "auto"} theme={theme} onChange={(value) => updateDimension("width", value, dimensions, onConfigChange)} />
                        <span className="text-lg opacity-45">↔</span>
                        <DimensionInput prefix="H" value={dimensions.height} disabled={fixedDimensions || selectedRatio === "auto"} theme={theme} onChange={(value) => updateDimension("height", value, dimensions, onConfigChange)} />
                    </div>
                </SettingGroup> : null}
                <SettingGroup title={t("settingsPanels.video.ratio")} color={theme.node.muted}>
                    {seriesEdit ? <div className="text-xs">自适应：跟随输入视频画幅，不发送固定比例。</div> : <div className={isOmni ? "grid grid-cols-2 gap-2.5" : "grid grid-cols-4 gap-2.5"}>
                        {(isOmni ? videoRatioOptions.filter((item) => item.value === "16:9" || item.value === "9:16") : videoRatioOptions).map((item) => (
                            <button
                                key={item.value}
                                type="button"
                                className="flex h-[72px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border bg-transparent text-sm transition hover:opacity-80"
                                style={{ borderColor: selectedRatio === item.value ? theme.node.text : theme.node.stroke, color: theme.node.text }}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={() => applySize(resolution, item.value)}
                            >
                                <SizePreview width={item.width} height={item.height} color={theme.node.text} />
                                <span>{item.value === "auto" ? t("settingsPanels.common.auto") : item.value}</span>
                            </button>
                        ))}
                    </div>}
                </SettingGroup>
                <SettingGroup title={seriesEdit ? "输入视频实际时长（秒）" : t("settingsPanels.video.seconds")} color={theme.node.muted}>
                    {!seriesEdit && (vod?.autoDuration || isAssetsProfile || series || manualSeedance25) ? <label className="mb-2 flex items-center gap-2 text-xs">自动时长<Switch size="small" disabled={Boolean((vod?.pro || manualSeedance25) && seedance.taskType === "edit")} checked={config.videoSeconds === "-1"} onChange={(value) => onConfigChange("videoSeconds", value ? "-1" : "6")} /></label> : null}
                    {seriesEdit ? <>
                        <div className="flex items-center gap-3" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                            <Slider aria-label="输入视频实际时长（秒）" className="min-w-0 flex-1" min={4} max={30} step={0.001} value={Number.isFinite(inputVideoSeconds) ? inputVideoSeconds : null} onChange={(value) => onConfigChange("seedanceVideoDuration", String(Array.isArray(value) ? value[0] : value))} />
                            <SecondsInput value={inputVideoSeconds} theme={theme} min={4} max={30} allowEmpty onCommit={(value) => onConfigChange("seedanceVideoDuration", value === undefined ? "" : String(value))} />
                            <span className="shrink-0 text-sm" style={{ color: theme.node.muted }}>s</span>
                        </div>
                        <button type="button" className="cursor-pointer text-xs hover:opacity-70" style={{ color: theme.node.muted }} onMouseDown={(event) => event.stopPropagation()} onClick={() => onConfigChange("seedanceVideoDuration", "")}>{inputVideoSeconds === undefined ? "当前自动读取输入视频时长" : "恢复自动读取输入视频时长"}</button>
                        <div className="text-xs">留空时从连接的输入视频节点读取；无法识别时请手动填写实际秒数，支持小数，不是期望的输出时长。提交 video_duration；编辑标记 duration 仍为 0，输出跟随输入。按秒计价暂不能估算。</div>
                    </> :
                    (isVod || isAssetsProfile || series || manualSeedance25) && config.videoSeconds === "-1" ? <div className="text-xs">由模型决定；按秒计价暂不能估算费用。</div> :
                    <div className="flex items-center gap-3" onMouseDown={(event) => event.stopPropagation()}>
                        <Slider className="min-w-0 flex-1" min={minSeconds} max={maxSeconds} step={1} value={Math.min(maxSeconds, seconds)} onChange={(value) => onConfigChange("videoSeconds", String(Array.isArray(value) ? value[0] : value))} />
                        <SecondsInput value={seconds} theme={theme} min={minSeconds} onCommit={(value) => onConfigChange("videoSeconds", String(value ?? 6))} />
                        <span className="shrink-0 text-sm" style={{ color: theme.node.muted }}>s</span>
                    </div>
                    }
                </SettingGroup>
                {!seriesEdit && !(vod?.pro && ["edit", "extend"].includes(seedance.taskType)) ? <SettingGroup title={t("settingsPanels.video.mode")} color={theme.node.muted}>
                    <div className="grid grid-cols-2 gap-2.5">
                        {videoModeOptions.map((item) => (
                            <OptionPill key={item.value} selected={videoMode === item.value} theme={theme} onClick={() => onConfigChange("videoMode", item.value)}>
                                {t(`settingsPanels.video.modes.${item.labelKey}`)}
                            </OptionPill>
                        ))}
                    </div>
                </SettingGroup> : null}
                {isOmni ? <div className="text-xs" style={{ color: theme.node.muted }}>首尾帧：前两张图依次作为首帧、尾帧；全参考：所有图片按顺序作为素材参考。Omni 支持 3–10s · 16:9 / 9:16，1080p/4K 为放大输出。</div> : null}
                {onCountChange ? <SettingGroup title={t("settingsPanels.video.count")} color={theme.node.muted}>
                    <div className="grid grid-cols-4 gap-2.5">
                        {[1, 2, 3, 4].map((value) => (
                            <OptionPill key={value} selected={getVideoGenerationCount(count) === value} theme={theme} onClick={() => onCountChange(value)}>
                                {t("settingsPanels.video.videos", { count: value })}
                            </OptionPill>
                        ))}
                    </div>
                </SettingGroup> : null}
            </div>
        </ImageSettingsTheme>
    );
}

export function videoResolutionLabel(value: string) {
    return `${parseVideoResolution(value)}p`;
}

export function videoSizeLabel(value: string) {
    const ratio = inferVideoRatio(value || DEFAULT_VIDEO_RATIO);
    return ratio === "auto" ? i18n.t("settingsPanels.video.adaptive") : ratio;
}

export function videoSecondsLabel(value: string) {
    if (String(value).trim() === "0") return "跟随输入";
    if (String(value).trim() === "-1") return i18n.t("settingsPanels.video.smart");
    return `${value || "6"}s`;
}

export function videoModeLabel(value: string) {
    return i18n.t(`settingsPanels.video.modes.${normalizeVideoModeValue(value)}`);
}

export function normalizeVideoModeValue(value: string | undefined) {
    return value === "reference" ? "reference" : "frames";
}

export function normalizeVideoSizeValue(value: string, resolution = "720") {
    if (value === "auto") return "auto";
    if (/^\d+x\d+$/.test(value || "")) return value;
    const ratio = inferVideoRatio(value || DEFAULT_VIDEO_RATIO);
    return ratio === "auto" ? "auto" : computeVideoSize(resolution, ratio);
}

export function normalizeVideoResolutionValue(value: string) {
    return parseVideoResolution(value);
}

function updateDimension(key: "width" | "height", value: number | null, dimensions: { width: number; height: number }, onConfigChange: VideoSettingsPanelProps["onConfigChange"]) {
    const next = Math.max(1, Math.floor(value || dimensions[key] || 720));
    onConfigChange("size", `${key === "width" ? next : dimensions.width}x${key === "height" ? next : dimensions.height}`);
}

function OptionPill({ selected, disabled = false, theme, onClick, children }: { selected: boolean; disabled?: boolean; theme: CanvasTheme; onClick: () => void; children: ReactNode }) {
    return (
        <button type="button" disabled={disabled} className="h-9 min-w-0 cursor-pointer overflow-hidden rounded-full border px-2 text-sm transition hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-35" style={{ background: "transparent", borderColor: selected ? theme.node.text : theme.node.stroke, color: theme.node.text }} onMouseDown={(event) => event.stopPropagation()} onClick={onClick}>
            {children}
        </button>
    );
}

function SettingGroup({ title, color, children }: { title: string; color: string; children: ReactNode }) {
    return (
        <div className="space-y-2.5">
            <div className="text-xs font-medium" style={{ color }}>
                {title}
            </div>
            {children}
        </div>
    );
}

function SecondsInput({ value, theme, onCommit, min = VIDEO_SECONDS_MIN, max, allowEmpty = false }: { value: number | undefined; theme: CanvasTheme; onCommit: (value: number | undefined) => void; min?: number; max?: number; allowEmpty?: boolean }) {
    const [text, setText] = useState(() => (value === undefined ? "" : String(value)));
    useEffect(() => {
        setText((current) => (value === undefined ? "" : current.trim() !== "" && Number(current) === value ? current : String(value)));
    }, [value]);
    const commit = (raw: string) => {
        if (allowEmpty) { onCommit(raw.trim() ? Number(raw) : undefined); return; }
        const parsed = Math.round(Number(raw) || 6);
        const next = Math.max(min, max === undefined ? parsed : Math.min(max, parsed));
        setText(String(next));
        onCommit(next);
    };

    return (
        <label className="flex h-9 w-[68px] shrink-0 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text }}>
            <input
                type="number"
                min={min}
                max={max}
                step={allowEmpty ? "any" : 1}
                placeholder={allowEmpty ? "自动" : undefined}
                aria-label={allowEmpty ? "输入视频实际时长（秒）" : undefined}
                className="min-w-0 flex-1 bg-transparent px-2 text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                value={text}
                onChange={(event) => {
                    const raw = event.currentTarget.value;
                    setText(raw);
                    if (allowEmpty) return;
                    const parsed = Number(raw);
                    if (raw.trim() && Number.isInteger(parsed) && parsed >= min && (max === undefined || parsed <= max)) onCommit(parsed);
                }}
                onBlur={(event) => commit(event.currentTarget.value)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                }}
                onMouseDown={(event) => event.stopPropagation()}
            />
        </label>
    );
}

function DimensionInput({ prefix, value, disabled, theme, onChange }: { prefix: string; value: number; disabled: boolean; theme: CanvasTheme; onChange: (value: number | null) => void }) {
    return (
        <label className="flex h-9 overflow-hidden rounded-xl text-sm" style={{ background: theme.node.fill, color: theme.node.text, opacity: disabled ? 0.55 : 1 }}>
            <span className="grid w-9 place-items-center" style={{ color: theme.node.muted }}>
                {prefix}
            </span>
            <input type="number" min={1} disabled={disabled} className="min-w-0 flex-1 bg-transparent px-2 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none" value={value || ""} onChange={(event) => onChange(Number(event.target.value) || null)} onMouseDown={(event) => event.stopPropagation()} />
        </label>
    );
}

function SizePreview({ width, height, color }: { width: number; height: number; color: string }) {
    if (!width || !height) return null;
    const longSide = Math.max(width, height);
    const previewWidth = Math.max(10, Math.round((width / longSide) * 26));
    const previewHeight = Math.max(10, Math.round((height / longSide) * 26));
    return <span className="rounded-[3px] border-2" style={{ width: previewWidth, height: previewHeight, borderColor: color }} />;
}
