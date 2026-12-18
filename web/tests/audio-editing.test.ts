import { expect, mock, test } from "bun:test";
import { audioFrameAt, audioWaveform, encodeAudioClip } from "../src/lib/audio-editing";

mock.module("@/i18n", () => ({ default: { t: (key: string) => key } }));
const { pastedFiles } = await import("../src/services/clipboard");

function testBuffer(left: number[], right?: number[]): AudioBuffer {
    const channels = [left, ...(right ? [right] : [])].map((samples) => Float32Array.from(samples));
    return { length: left.length, sampleRate: 48000, numberOfChannels: channels.length, getChannelData: (index: number) => channels[index] } as AudioBuffer;
}

test("stored audio is real PCM16 WAV, not a renamed compressed file", async () => {
    const { blob, durationMs } = await encodeAudioClip(testBuffer(Array(480).fill(0.25)));
    const data = await blob.arrayBuffer();
    const view = new DataView(data);
    expect(blob.type).toBe("audio/wav");
    expect(new TextDecoder().decode(data.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(data.slice(8, 12))).toBe("WAVE");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(480 * 2);
    expect(durationMs).toBe(10);
});

test("crop writes only [start, end) samples in both channels and does not mutate the original", async () => {
    const source = testBuffer([0, 1, 0, 1], [0, -1, 1, 0]);
    const { blob, audioPeaks } = await encodeAudioClip(source, 1, 3);
    const view = new DataView(await blob.arrayBuffer());
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(40, true)).toBe(8);
    expect([44, 46, 48, 50].map((offset) => view.getInt16(offset, true))).toEqual([32767, -32768, 0, 32767]);
    expect(audioPeaks).toEqual([255, 255]);
    expect(Array.from(source.getChannelData(0))).toEqual([0, 1, 0, 1]);
});

test("waveform captures quiet, silent and right-channel peaks; invalid crops are not exported", async () => {
    const source = testBuffer([0, 0.5, 0], [0, 0, -0.25]);
    expect(audioWaveform(source)).toEqual([0, 128, 64]);
    expect(audioFrameAt(-0.1, 100)).toBe(0);
    expect(audioFrameAt(0.25, 100)).toBe(25);
    expect(audioFrameAt(1.1, 100)).toBe(100);
    for (const [start, end] of [[1,1], [2,1], [-1,2], [0,4], [0.5,2]]) await expect(encodeAudioClip(source, start, end)).rejects.toThrow(RangeError);
});

test("native paste reads both direct file lists and file items, not text or paths", () => {
    const audio = new File(["sample"], "source.m4a", { type: "audio/mp4" });
    expect(pastedFiles({ files: [audio] } as unknown as DataTransfer)).toEqual([audio]);
    expect(pastedFiles({ files: [], items: [{ kind: "file", getAsFile: () => audio }, { kind: "string" }] } as unknown as DataTransfer)).toEqual([audio]);
    expect(pastedFiles(null)).toEqual([]);
});

test("Lyria 4 capabilities, store=true song plan body, multi-turn previous_interaction_id and audio input rules", async () => {
    const { geminiAudioCapabilities, geminiAudioSummary, resolveGeminiMusicAudioInput } = await import("../src/lib/gemini-audio");
    const { buildGeminiAudioBody, parseGeminiAudioResponse, requestGeminiAudio } = await import("../src/services/api/gemini-audio");
    const { resetGenerationResult } = await import("../src/lib/canvas/canvas-regeneration");
    const { createModelChannel, defaultConfig } = await import("../src/stores/use-config-store");

    expect(geminiAudioCapabilities("gemini::lyria-4")).toEqual({ kind: "music", lite: false, clip: false, wav: true, imageInput: false, audioInput: true, multiTurnEdit: true });
    expect(geminiAudioCapabilities("models/lyria-4")?.multiTurnEdit).toBe(true);
    expect(geminiAudioCapabilities("lyria-3.5")).toEqual({ kind: "music", lite: false, clip: false, wav: true, imageInput: true, audioInput: false, multiTurnEdit: false });
    expect(geminiAudioCapabilities("lyria-4-custom-alias")).toBeNull();

    // Scratch Turn 1 keeps store=true for Lyria 4, store=false for Lyria 3.5
    const scratchMp3 = buildGeminiAudioBody("lyria-4", "Cyberpunk chase", { musicStyle: "Synthwave", musicTempo: "128", musicLyrics: "[Verse]\nNeon rain" });
    expect(scratchMp3.store).toBe(true);
    expect("response_format" in scratchMp3).toBe(false);
    expect(String(scratchMp3.input)).toContain("曲风：Synthwave");
    expect(String(scratchMp3.input)).toContain("[Verse]\nNeon rain");
    expect(buildGeminiAudioBody("lyria-3.5", "Acoustic", {}).store).toBe(false);

    // Multi-turn Turn 2 sends only previous_interaction_id + raw edit prompt (never re-appends old style/lyrics)
    const editWav = buildGeminiAudioBody("lyria-4", "From 0:30 to 0:45 swap synth lead to electric guitar solo", { musicFormat: "wav", musicStyle: "OLD_STYLE", musicLyrics: "OLD_LYRICS" }, { previousInteractionId: "inter_turn1" });
    expect(editWav).toEqual({
        model: "lyria-4",
        store: true,
        previous_interaction_id: "inter_turn1",
        input: "From 0:30 to 0:45 swap synth lead to electric guitar solo",
        response_format: { type: "audio", mime_type: "audio/wav" },
    });

    // Audio input resolution: auto-edit when upstream has interactionId, reference fallback, ambiguity & >=3s checks
    const lyriaSongRef = { nodeId: "n1", title: "Turn 1 Song", audio: { id: "n1", name: "t1.mp3", type: "audio/mpeg", url: "https://example.com/t1.mp3", durationMs: 90000, interactionId: "inter_turn1" } };
    const plainInstrumental = { nodeId: "n2", title: " cropped.wav", audio: { id: "n2", name: "cropped.wav", type: "audio/wav", url: "https://example.com/c.wav", durationMs: 12000 } };
    const tooShortAudio = { nodeId: "n3", title: "short.wav", audio: { id: "n3", name: "short.wav", type: "audio/wav", url: "https://example.com/s.wav", durationMs: 2500 } };

    expect(resolveGeminiMusicAudioInput("lyria-4", { musicFormat: "wav" }, [lyriaSongRef])).toMatchObject({ mode: "edit", interactionId: "inter_turn1" });
    expect(geminiAudioSummary("lyria-4", { musicFormat: "wav" }, [lyriaSongRef])).toBe("多轮编辑 · WAV");
    expect(resolveGeminiMusicAudioInput("lyria-4", { musicInputMode: "reference", musicFormat: "mp3" }, [lyriaSongRef])).toMatchObject({ mode: "reference" });
    expect(geminiAudioSummary("lyria-4", { musicInputMode: "reference", musicFormat: "mp3" }, [lyriaSongRef])).toBe("器乐参考 · MP3");
    expect(resolveGeminiMusicAudioInput("lyria-4", {}, [plainInstrumental])).toMatchObject({ mode: "reference" });
    expect(resolveGeminiMusicAudioInput("lyria-4", { musicInputMode: "edit" }, [plainInstrumental])).toMatchObject({ mode: "invalid-edit" });
    expect(resolveGeminiMusicAudioInput("lyria-4", {}, [tooShortAudio])).toMatchObject({ mode: "too-short" });
    expect(resolveGeminiMusicAudioInput("lyria-4", {}, [lyriaSongRef, plainInstrumental])).toMatchObject({ mode: "ambiguous" });
    expect(resolveGeminiMusicAudioInput("lyria-4", { musicSourceNodeId: "n2" }, [lyriaSongRef, plainInstrumental])).toMatchObject({ mode: "reference" });
    expect(resolveGeminiMusicAudioInput("lyria-3.5", {}, [plainInstrumental])).toMatchObject({ mode: "unsupported" });

    // Pre-flight guards reject image/video inputs on Lyria 4 before any HTTP call
    const geminiChannel = createModelChannel({ id: "g", apiFormat: "gemini", baseUrl: "https://generativelanguage.googleapis.com", apiKey: "fixture-gemini-key", models: [{ name: "lyria-4", capability: "audio" }] });
    const config = { ...defaultConfig, proxyEnabled: false, model: "g::lyria-4", audioModel: "g::lyria-4", channels: [geminiChannel] };
    await expect(requestGeminiAudio(config, "test", { images: [{ id: "img1", name: "a.png", type: "image/png", dataUrl: "data:image/png;base64,AQ==" }] })).rejects.toThrow("不支持图片参考输入");
    await expect(requestGeminiAudio(config, "test", { videos: [{ id: "vid1", name: "a.mp4", type: "video/mp4", url: "https://example.com/a.mp4" }] })).rejects.toThrow("不支持视频参考输入");

    // Response parser extracts Song Plan text & interactionId while ignoring internal thought blocks
    const { blob } = await encodeAudioClip(testBuffer(Array(240).fill(0.1)));
    const wavB64 = Buffer.from(await blob.arrayBuffer()).toString("base64");
    const parsed = await parseGeminiAudioResponse({
        id: "inter_new_song",
        status: "completed",
        steps: [
            { type: "model_output", content: [{ type: "text", text: "internal thinking", thought: true }, { type: "text", text: "[Intro] 0:00-0:15\n[Verse] Sunrise" }, { type: "audio", mime_type: "audio/wav", data: wavB64 }] },
        ],
    }, "audio/wav");
    expect(parsed.audioInteractionId).toBe("inter_new_song");
    expect(parsed.audioText).toBe("[Intro] 0:00-0:15\n[Verse] Sunrise");
    expect(parsed.blob.type).toBe("audio/wav");

    // In-place regeneration resets old Song Plan & interactionId
    const cleared = resetGenerationResult({ content: "audio:old", storageKey: "audio:old", audioText: "old plan", audioInteractionId: "inter_old", model: "g::lyria-4" });
    expect(cleared.audioText).toBeUndefined();
    expect(cleared.audioInteractionId).toBeUndefined();
    expect(cleared.model).toBe("g::lyria-4");
});
