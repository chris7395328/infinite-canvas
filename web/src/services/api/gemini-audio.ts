import axios from "axios";
import { geminiAudioCapabilities, normalizeGeminiAudio, resolveGeminiMusicAudioInput, type GeminiAudioSettings } from "@/lib/gemini-audio";
import { dataUrlToFile, readFileAsDataUrl } from "@/lib/image-utils";
import { getMediaBlob } from "@/services/file-storage";
import { imageToDataUrl } from "@/services/image-storage";
import { resolveModelRequestConfig, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { backgroundPost, type BackgroundContext } from "./background-tasks";

export type GeminiAudioResult = { blob: Blob; audioText?: string; audioInteractionId?: string };
type AudioBlock = { type?: string; data?: string; uri?: string; mime_type?: string; text?: string; thought?: boolean };
type Interaction = { id?: string; status?: string; error?: { message?: string }; output_text?: string; output_audio?: AudioBlock; outputs?: AudioBlock[]; steps?: Array<{ type?: string; content?: AudioBlock[] }> };
export type GeminiVoice = { id: string; display_name?: string; description?: string; type?: string; language_code?: string; gender?: string; pitch?: string; accent?: string; context?: string; sample_audio?: { mime_type?: string; data?: string } };

function geminiAudioConfig(config: AiConfig) {
    const resolved = resolveModelRequestConfig(config, config.model || config.audioModel);
    if (resolved.apiFormat !== "gemini") throw new Error("此模型需要 Gemini 官方协议，请在渠道设置中选择 Gemini 格式。");
    if (!resolved.apiKey.trim() || !resolved.baseUrl.trim()) throw new Error("请先填写 Gemini 渠道地址和 API Key。");
    return { ...resolved, model: resolved.model.replace(/^models\//, "") };
}

function endpoint(config: AiConfig, path: string) {
    const base = config.baseUrl.trim().replace(/\/+$/, "");
    return withLocalProxy(`${/\/v1(?:beta)?$/i.test(base) ? base : `${base}/v1beta`}/${path}`);
}

function headers(config: AiConfig) {
    return { "x-goog-api-key": config.apiKey, "Content-Type": "application/json" };
}

function speechInput(prompt: string, settings: ReturnType<typeof normalizeGeminiAudio>) {
    const annotate = (text: string, speaker?: string, style?: string) => ({ type: "text", text, annotations: [{ type: "speech_metadata", ...(speaker ? { speaker } : {}), ...(style?.trim() ? { style: style.trim() } : {}) }] });
    if (settings.mode === "single") return [annotate(prompt, undefined, settings.style)];
    if (settings.speaker === settings.secondSpeaker) throw new Error("两位说话人的名称不能相同。");
    if ([settings.voice, settings.secondVoice].some((voice) => /^voice(?:key)?_/.test(voice))) throw new Error("官方双人单次合成仅支持预设音色；自定义音色请分别使用单人节点生成。");
    // Every non-empty line is a turn. Optional brackets override that turn's delivery style.
    return prompt.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
        const match = line.match(/^\s*([^：:\[\]]+?)(?:\[([^\]]+)\])?\s*[：:]\s*([\s\S]+)$/);
        const speaker = match?.[1].trim();
        if (!match || (speaker !== settings.speaker && speaker !== settings.secondSpeaker)) throw new Error(`双人对话请每行使用「${settings.speaker}：台词」或「${settings.secondSpeaker}：台词」，可写「${settings.speaker}[轻声]：台词」。`);
        return annotate(match[3], speaker, match[2] ?? (speaker === settings.speaker ? settings.style : settings.secondStyle));
    });
}

export function buildGeminiAudioBody(model: string, prompt: string, value?: GeminiAudioSettings, options?: { previousInteractionId?: string }) {
    const caps = geminiAudioCapabilities(model);
    const settings = normalizeGeminiAudio(model, value);
    if (!caps) throw new Error("当前 Gemini 音频模型尚未适配，请选择已支持的 3.8 TTS 或 Lyria 模型。");
    if (caps.kind === "tts") {
        const sampleRate = Number(settings.sampleRate);
        if (!Number.isInteger(sampleRate) || sampleRate <= 0) throw new Error("采样率必须为正整数（Hz）。");
        const voice = (speaker: string, voice: string) => ({ speaker, voice, ...(settings.language?.trim() ? { language: settings.language.trim() } : {}) });
        return {
            model, store: false,
            input: [{ type: "user_input", content: speechInput(prompt, settings) }],
            response_format: { type: "audio", mime_type: `audio/${settings.encoding}`, sample_rate: sampleRate },
            generation_config: { speech_config: settings.mode === "dialogue" ? { speakers: [voice(settings.speaker, settings.voice), voice(settings.secondSpeaker, settings.secondVoice)] } : [{ voice: settings.voice, ...(settings.language?.trim() ? { language: settings.language.trim() } : {}) }] },
        };
    }
    const responseFormat = settings.musicFormat === "wav" ? { response_format: { type: "audio", mime_type: "audio/wav" } } : {};
    if (caps.multiTurnEdit && options?.previousInteractionId?.trim()) {
        return { model, store: true, previous_interaction_id: options.previousInteractionId.trim(), input: prompt, ...responseFormat };
    }
    const directions = [
        settings.musicMode === "instrumental" ? "纯器乐，不要人声或歌词。" : settings.musicMode === "vocals" ? "生成人声歌曲。" : "",
        settings.musicStyle && `曲风：${settings.musicStyle}`, settings.musicMood && `情绪：${settings.musicMood}`,
        settings.musicInstruments && `乐器：${settings.musicInstruments}`, settings.musicTempo && `速度（BPM）：${settings.musicTempo}`,
        settings.musicKey && `调性：${settings.musicKey}`, !caps.clip && settings.musicDuration && `期望时长：${settings.musicDuration}`,
    ].filter(Boolean).join("\n");
    const lyrics = settings.musicMode !== "instrumental" && settings.musicLyrics?.trim() ? `\n\n以下为指定歌词（与音乐指令分开）：\n${settings.musicLyrics}` : "";
    return { model, store: Boolean(caps.multiTurnEdit), input: `${prompt}${directions ? `\n\n音乐指令：\n${directions}` : ""}${lyrics}`, ...responseFormat };
}

function normalizeGeminiInputAudioMime(raw?: string) {
    const mime = (raw || "").split(";", 1)[0].trim().toLowerCase();
    if (mime === "audio/wave" || mime === "audio/x-wav") return "audio/wav";
    if (mime === "audio/mp3") return "audio/mpeg";
    return mime.startsWith("audio/") ? mime : "";
}

async function referenceAudioToGeminiPart(audio: ReferenceAudio, signal?: AbortSignal) {
    let blob = audio.storageKey ? await getMediaBlob(audio.storageKey) : null;
    if (!blob) {
        if (!audio.url) throw new Error(`参考音频「${audio.name || audio.id}」读取失败，尚未提交生成。`);
        const response = await fetch(withLocalProxy(audio.url), { signal });
        if (!response.ok) throw new Error(`参考音频「${audio.name || audio.id}」读取失败（HTTP ${response.status}），尚未提交生成。`);
        blob = await response.blob();
    }
    if (!blob.size) throw new Error(`参考音频「${audio.name || audio.id}」内容为空，尚未提交生成。`);
    const mime = normalizeGeminiInputAudioMime(blob.type) || normalizeGeminiInputAudioMime(audio.type);
    if (!mime) throw new Error(`参考音频「${audio.name || audio.id}」不是有效音频格式，尚未提交生成。`);
    const dataUrl = await readFileAsDataUrl(blob);
    const base64 = dataUrl.split(",")[1] || "";
    if (!base64) throw new Error(`参考音频「${audio.name || audio.id}」编码失败，尚未提交生成。`);
    return { type: "audio" as const, mime_type: mime, data: base64 };
}

export async function requestGeminiAudio(config: AiConfig, prompt: string, options?: { signal?: AbortSignal; images?: ReferenceImage[]; audios?: ReferenceAudio[]; videos?: ReferenceVideo[]; background?: BackgroundContext }): Promise<GeminiAudioResult> {
    const resolved = geminiAudioConfig(config);
    const caps = geminiAudioCapabilities(resolved.model);
    if (caps?.kind === "music") {
        if (options?.videos?.length) throw new Error("Lyria 音乐模型不支持视频参考输入，请断开视频节点。尚未提交生成。");
        if (options?.images?.length && !caps.imageInput) throw new Error("Lyria 4 不支持图片参考输入（仅支持文本或纯器乐音频参考）；请断开图片节点或改用 Lyria 3.5。尚未提交生成。");
    }
    const musicAudioInput = caps?.kind === "music" ? resolveGeminiMusicAudioInput(resolved.model, config.geminiAudio, options?.audios || []) : { mode: "scratch" as const };
    if ("error" in musicAudioInput) throw new Error(musicAudioInput.error);
    if (musicAudioInput.mode === "edit" && options?.images?.length) throw new Error("Lyria 4 多轮局部编辑不支持同时传入图片，请断开图片节点。尚未提交生成。");
    const body: Record<string, unknown> = buildGeminiAudioBody(resolved.model, prompt, config.geminiAudio, musicAudioInput.mode === "edit" ? { previousInteractionId: musicAudioInput.interactionId } : undefined);
    if (caps?.kind === "music" && musicAudioInput.mode === "reference") {
        const audioPart = await referenceAudioToGeminiPart(musicAudioInput.selected.audio, options?.signal);
        body.input = [{ type: "text", text: body.input }, audioPart];
    } else if (caps?.kind === "music" && caps.imageInput && options?.images?.length) {
        body.input = [{ type: "text", text: body.input }, ...await Promise.all(options.images.map(async (image) => {
            const dataUrl = await imageToDataUrl(image, { signal: options.signal });
            const match = dataUrl.match(/^data:([^;,]+);base64,([\s\S]+)$/);
            if (!match) throw new Error("参考图片读取失败，请重新连接图片素材。");
            return { type: "image", mime_type: match[1], data: match[2] };
        }))];
    }
    const fallbackMime = caps?.kind === "tts" ? `audio/${normalizeGeminiAudio(resolved.model, config.geminiAudio).encoding}` : normalizeGeminiAudio(resolved.model, config.geminiAudio).musicFormat === "wav" ? "audio/wav" : "audio/mpeg";
    const { data } = await backgroundPost<Interaction>(endpoint(resolved, "interactions"), body, { headers: headers(resolved), signal: options?.signal }, options?.background, "gemini-audio", fallbackMime);
    return parseGeminiAudioResponse(data, fallbackMime, { signal: options?.signal, baseUrl: resolved.baseUrl, apiKey: resolved.apiKey });
}

export async function parseGeminiAudioResponse(data: Interaction, fallbackMime: string, options?: { signal?: AbortSignal; baseUrl?: string; apiKey?: string }): Promise<GeminiAudioResult> {
    if (data.error || (data.status && data.status !== "completed")) throw new Error(data.error?.message || `音频任务未完成：${data.status}。`);
    const stepBlocks = (data.steps || []).filter((step) => step.type === "model_output").flatMap((step) => step.content || []);
    const blocks = stepBlocks.length ? stepBlocks : [...(data.outputs || []), ...(data.output_text ? [{ type: "text", text: data.output_text }] : []), ...(data.output_audio ? [{ type: "audio", ...data.output_audio }] : [])];
    const audio = blocks.filter((block) => block.type === "audio").at(-1);
    if (!audio?.data && !audio?.uri) throw new Error("Google 未返回音频，可能被安全策略拦截。请查看提示词或更换后重试。");
    let blob: Blob;
    if (audio.data) {
        options?.signal?.throwIfAborted();
        blob = dataUrlToFile({ dataUrl: `data:${audio.mime_type || fallbackMime};base64,${audio.data}` });
    }
    else {
        const authenticated = options?.baseUrl && new URL(audio.uri!).origin === new URL(options.baseUrl).origin;
        const response = await fetch(withLocalProxy(audio.uri!), { ...(authenticated && options?.apiKey ? { headers: { "x-goog-api-key": options.apiKey } } : {}), signal: options?.signal });
        if (!response.ok) throw new Error(`音频下载失败（${response.status}）。`);
        blob = await response.blob();
    }
    if (!blob.size || !blob.type.startsWith("audio/")) throw new Error("Google返回的文件不是有效音频，请查看模型响应后重试。");
    return { blob, audioText: blocks.filter((block) => block.type === "text" && !block.thought).map((block) => block.text || "").filter(Boolean).join("\n"), audioInteractionId: data.id };
}

export async function listGeminiVoices(config: AiConfig, filters: { search?: string; language_code?: string; type?: string; gender?: string; pitch?: string; accent?: string; context?: string; page_token?: string } = {}, signal?: AbortSignal) {
    const resolved = geminiAudioConfig(config);
    const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value).map(([key, value]) => [key, key === "search" || key === "page_token" ? value : [value]]));
    const { data } = await axios.get<{ voices?: GeminiVoice[]; next_page_token?: string }>(endpoint(resolved, "voices"), { headers: headers(resolved), params, paramsSerializer: { indexes: null }, signal });
    return data;
}

export async function createGeminiVoice(config: AiConfig, options: { name: string; description?: string; language?: string; source?: Blob; consent?: Blob }, signal?: AbortSignal) {
    const resolved = geminiAudioConfig(config);
    const audioData = async (file: Blob) => ({ mime_type: file.type || "audio/wav", data: (await readFileAsDataUrl(file)).split(",")[1] });
    const replicated = Boolean(options.source);
    if (!options.name.trim() || (!replicated && !options.description?.trim()) || (replicated && !options.consent)) throw new Error("请填写音色名称及描述，复刻还需参考音频和本人授权录音。");
    const { data } = await axios.post<GeminiVoice>(endpoint(resolved, "voices"), {
        store: true,
        voice: { model: resolved.model, type: replicated ? "replicated" : "prompted", display_name: options.name.trim(), ...(options.language?.trim() ? { language_code: options.language.trim() } : {}), ...(replicated ? { replicated: { source_audio: await audioData(options.source!), consent_audio: await audioData(options.consent!) } } : { prompted: { input: options.description!.trim() } }) },
    }, { headers: headers(resolved), signal });
    if (!data.id) throw new Error("Google 未返回音色 ID，请检查音色创建结果。");
    return data;
}
