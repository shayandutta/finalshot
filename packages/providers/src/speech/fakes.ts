/**
 * Fakes for the speech interfaces (tests and $0 development): deterministic, no network, no cost. They record every
 * call so tests can assert what a real vendor would have been sent.
 */
import type { LipSyncCapabilities, LipSyncInput, LipSyncProvider, SpeechToTextProvider, SttWord, TextToSpeechProvider } from "./types";

/** Returns the words it was built with (or words spread evenly over `script`, like forced alignment). */
export class FakeSpeechToText implements SpeechToTextProvider {
  readonly id = "fake:stt";
  readonly calls: { bytes: number; script?: string }[] = [];
  constructor(private readonly words: SttWord[] = [], private readonly durationSec = 0) {}
  async transcribe(input: { audio: Buffer; mimeType: string; script?: string }) {
    this.calls.push({ bytes: input.audio.length, ...(input.script ? { script: input.script } : {}) });
    if (this.words.length) return { text: this.words.map((w) => w.text).join(" "), words: this.words, durationSec: this.durationSec || this.words.at(-1)!.endSec, costUsd: 0 };
    const tokens = (input.script ?? "").split(/\s+/).filter(Boolean);
    const dur = this.durationSec || tokens.length * 0.4;
    const step = tokens.length ? dur / tokens.length : 0;
    const words = tokens.map((t, i) => ({ text: t, startSec: +(i * step).toFixed(3), endSec: +((i + 1) * step - 0.05).toFixed(3) }));
    return { text: tokens.join(" "), words, durationSec: dur, costUsd: 0 };
  }
}

/** Returns the source clip unchanged (the "synced" video), recording what it was sent. */
export class FakeLipSync implements LipSyncProvider {
  readonly id = "fake:lipsync";
  readonly calls: LipSyncInput[] = [];
  constructor(readonly capabilities: LipSyncCapabilities = { input: "video", maxSourceSec: 10, maxAudioSec: 60, requiresSpeakingMotion: true, billing: { unit: "second", usd: 0 }, mismatch: ["cut_off", "loop", "silence"] }) {}
  async sync(input: LipSyncInput) {
    this.calls.push(input);
    const out = input.video ?? input.image;
    if (!out) throw new Error("fake lip sync: no source");
    return { video: out, costUsd: 0, providerJobId: `fake-lipsync-${this.calls.length}` };
  }
}

/** Speaks nothing: returns silence-sized bytes and evenly spaced word timings. */
export class FakeTextToSpeech implements TextToSpeechProvider {
  readonly id = "fake:tts";
  readonly calls: { text: string; voiceId: string }[] = [];
  async speak(input: { text: string; voiceId: string }) {
    this.calls.push({ text: input.text, voiceId: input.voiceId });
    const tokens = input.text.split(/\s+/).filter(Boolean);
    const words = tokens.map((t, i) => ({ text: t, startSec: +(i * 0.4).toFixed(3), endSec: +(i * 0.4 + 0.35).toFixed(3) }));
    return { audio: Buffer.alloc(16), mimeType: "audio/wav", words, durationSec: tokens.length * 0.4, costUsd: 0 };
  }
}
