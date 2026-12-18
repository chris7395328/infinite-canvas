import type { ReferenceAudio } from "@/types/media";

// https://ai.google.dev/gemini-api/docs/speech-generation
// https://ai.google.dev/gemini-api/docs/music-generation
export type GeminiAudioSettings = {
    mode?: "single" | "dialogue";
    voice?: string;
    secondVoice?: string;
    speaker?: string;
    secondSpeaker?: string;
    style?: string;
    secondStyle?: string;
    language?: string;
    encoding?: "wav" | "l16" | "mulaw" | "alaw";
    sampleRate?: string;
    musicFormat?: "mp3" | "wav";
    musicMode?: "auto" | "instrumental" | "vocals";
    musicStyle?: string;
    musicMood?: string;
    musicInstruments?: string;
    musicTempo?: string;
    musicKey?: string;
    musicDuration?: string;
    musicLyrics?: string;
    musicInputMode?: "auto" | "edit" | "reference";
    musicSourceNodeId?: string;
    replicationSourceNodeId?: string;
    replicationConsentNodeId?: string;
    replication?: { voiceId: string; channelId: string; sourceNodeId: string; consentNodeId: string; sourceKey: string; consentKey: string };
};

export type GeminiAudioReference = { nodeId: string; title: string; audio: ReferenceAudio };

export function geminiAudioReferenceKey(reference: GeminiAudioReference) {
    return reference.audio.storageKey || reference.audio.url;
}

export function resolveGeminiReferenceVoice(settings: GeminiAudioSettings, references: GeminiAudioReference[], channelId: string): GeminiAudioSettings {
    if (!references.length) return settings;
    const replication = settings.replication;
    const source = references.find((item) => item.nodeId === (settings.replicationSourceNodeId || (references.length === 1 ? references[0].nodeId : "")));
    const consent = references.find((item) => item.nodeId === settings.replicationConsentNodeId);
    if (!replication || !source || !consent || source.nodeId === consent.nodeId || replication.channelId !== channelId || replication.sourceNodeId !== source.nodeId || replication.consentNodeId !== consent.nodeId || replication.sourceKey !== geminiAudioReferenceKey(source) || replication.consentKey !== geminiAudioReferenceKey(consent)) {
        throw new Error("已连接音频参考：请在音频参数中指定参考录音和本人授权录音，完成授权音色创建后再生成台词。更换录音或渠道后需重新创建。");
    }
    return { ...settings, mode: "single", voice: replication.voiceId };
}

export function geminiAudioCapabilities(model: string) {
    const name = model.toLowerCase().split("::").pop()!.replace(/^models\//, "");
    if (/^gemini-3\.8-flash(?:-lite)?-tts$/.test(name)) return { kind: "tts" as const, lite: name.includes("-lite-"), clip: false, wav: true, imageInput: false, audioInput: false, multiTurnEdit: false };
    if (["lyria-3-clip-preview", "lyria-3-pro-preview", "lyria-3.5"].includes(name)) return { kind: "music" as const, lite: false, clip: name === "lyria-3-clip-preview", wav: name === "lyria-3.5", imageInput: true, audioInput: false, multiTurnEdit: false };
    if (name === "lyria-4") return { kind: "music" as const, lite: false, clip: false, wav: true, imageInput: false, audioInput: true, multiTurnEdit: true };
    return null;
}

export function normalizeGeminiAudio(model: string, value: GeminiAudioSettings = {}) {
    const capabilities = geminiAudioCapabilities(model);
    return {
        ...value,
        mode: value.mode === "dialogue" ? "dialogue" as const : "single" as const,
        voice: value.voice?.trim() || "Kore",
        secondVoice: value.secondVoice?.trim() || "Puck",
        speaker: value.speaker?.trim() || "甲",
        secondSpeaker: value.secondSpeaker?.trim() || "乙",
        encoding: (["wav", "l16", "mulaw", "alaw"] as const).includes(value.encoding!) ? value.encoding! : "wav" as const,
        sampleRate: value.sampleRate ?? "24000",
        musicFormat: capabilities?.wav && value.musicFormat === "wav" ? "wav" as const : "mp3" as const,
        musicMode: value.musicMode || "auto" as const,
        musicInputMode: (["auto", "edit", "reference"] as const).includes(value.musicInputMode!) ? value.musicInputMode! : "auto" as const,
    };
}

export type ResolvedGeminiMusicAudioInput =
    | { mode: "scratch" }
    | { mode: "edit"; selected: GeminiAudioReference; interactionId: string }
    | { mode: "reference"; selected: GeminiAudioReference }
    | { mode: "unsupported" | "ambiguous" | "invalid-edit" | "too-short"; selected?: GeminiAudioReference; error: string };

export function resolveGeminiMusicAudioInput(model: string, value: GeminiAudioSettings | undefined, references: Array<GeminiAudioReference | ReferenceAudio> = []): ResolvedGeminiMusicAudioInput {
    if (!references.length) return { mode: "scratch" };
    const caps = geminiAudioCapabilities(model);
    if (!caps?.audioInput) {
        return { mode: "unsupported", error: "当前音乐模型不支持音频参考输入（仅 Lyria 4 支持纯器乐参考音频与多轮局部编辑）；请断开音频节点或切换为 lyria-4。尚未提交生成。" };
    }
    const items: GeminiAudioReference[] = references.map((item) => ("audio" in item ? item : { nodeId: item.id, title: item.name || item.id, audio: item }));
    const settings = normalizeGeminiAudio(model, value);
    const targetId = settings.musicSourceNodeId && items.some((item) => item.nodeId === settings.musicSourceNodeId) ? settings.musicSourceNodeId : items.length === 1 ? items[0].nodeId : "";
    const selected = items.find((item) => item.nodeId === targetId);
    if (!selected) {
        return { mode: "ambiguous", error: "已连接多个音频节点：请在音乐生成设置中明确选择用于多轮编辑或纯器乐参考的来源音频节点。尚未提交生成。" };
    }
    const interactionId = caps.multiTurnEdit ? selected.audio.interactionId?.trim() || "" : "";
    if (settings.musicInputMode === "edit") {
        if (!interactionId) {
            return { mode: "invalid-edit", selected, error: `所选音频节点「${selected.title}」缺少 Lyria 4 会话 ID（仅 Lyria 4 生成的曲目支持多轮局部编辑）；请在音乐生成设置中改选「纯器乐风格参考」，或连接 Lyria 4 生成的音频节点。尚未提交生成。` };
        }
        return { mode: "edit", selected, interactionId };
    }
    if (settings.musicInputMode === "auto" && interactionId) {
        return { mode: "edit", selected, interactionId };
    }
    if (selected.audio.durationMs !== undefined && selected.audio.durationMs < 3000) {
        return { mode: "too-short", selected, error: `Lyria 4 纯器乐参考音频「${selected.title}」时长不足 3 秒；请延长裁切选区或更换至少 3 秒的纯器乐音频。尚未提交生成。` };
    }
    return { mode: "reference", selected };
}

export const geminiVoiceOptions = [
    ["Zephyr", "明亮"], ["Puck", "欢快"], ["Charon", "讲解"], ["Kore", "坚定"], ["Fenrir", "激昂"], ["Leda", "年轻"],
    ["Orus", "坚定"], ["Aoede", "轻快"], ["Callirrhoe", "随和"], ["Autonoe", "明亮"], ["Enceladus", "气声"], ["Iapetus", "清晰"],
    ["Umbriel", "随和"], ["Algieba", "顺滑"], ["Despina", "顺滑"], ["Erinome", "清晰"], ["Algenib", "沙哑"], ["Rasalgethi", "讲解"],
    ["Laomedeia", "欢快"], ["Achernar", "柔和"], ["Alnilam", "坚定"], ["Schedar", "平稳"], ["Gacrux", "成熟"], ["Pulcherrima", "直接"],
    ["Achird", "友好"], ["Zubenelgenubi", "随性"], ["Vindemiatrix", "温柔"], ["Sadachbia", "活泼"], ["Sadaltager", "博学"], ["Sulafat", "温暖"],
].map(([value, description]) => ({ value, label: `${value} · ${description}` }));

export function geminiAudioSummary(model: string, value?: GeminiAudioSettings, references: GeminiAudioReference[] = []) {
    const caps = geminiAudioCapabilities(model);
    const settings = normalizeGeminiAudio(model, value);
    if (!caps) return "";
    if (caps.kind === "music") {
        if (caps.audioInput && references.length) {
            const resolved = resolveGeminiMusicAudioInput(model, value, references);
            const prefix = resolved.mode === "edit" ? "多轮编辑" : resolved.mode === "ambiguous" ? "待选来源音频" : "器乐参考";
            return `${prefix} · ${settings.musicFormat.toUpperCase()}`;
        }
        return `${caps.clip ? "30秒片段" : "完整歌曲"} · ${settings.musicFormat.toUpperCase()}`;
    }
    return `${settings.mode === "dialogue" ? "双人对话" : settings.voice} · ${settings.encoding.toUpperCase()}`;
}
