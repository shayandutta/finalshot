/**
 * WORKFLOWS_PLAN Phase 6b DoD ($0, ffmpeg on test tones, fake providers): the continuous voice track in the mix (clip
 * audio muted, the voice unbroken), and the lip-sync pass sending each talking shot exactly its slice of the voice.
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { FakeLipSync, FakeSpeechToText } from "@frameloop/providers";
import { lipSyncShots, voiceSlice } from "./lipSync";
import { mixSound } from "./sound";

const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const gen = (args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args, "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 26 });
const wav = (lavfi: string, sec: number) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", lavfi, "-t", String(sec), "-ac", "1", "-ar", "48000", "-f", "wav", "pipe:1"], { maxBuffer: 1 << 24 });
/** Seconds of a 48 kHz mono 16-bit WAV (what voiceSlice writes): the data chunk size / (48000 x 2). */
const durOf = (b: Buffer) => { const i = b.indexOf("data"); return b.readUInt32LE(i + 4) / 96000; };

describe("the voice lane in the mix (ffmpeg, test tones)", () => {
  it.skipIf(!ff)("with a voice track the clips' own sound is muted: a loud clip under a silent voice mixes to silence; a voice comes through", async () => {
    // a 3 s film whose own audio is a loud 1 kHz tone
    const film = gen(["-f", "lavfi", "-i", "color=c=gray:s=160x90:r=24:d=3", "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=48000:duration=3", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"]);
    const base = { cues: [], gains: [], sources: new Map() };
    const silentVoice = await mixSound(film, { ...base, voice: { audio: wav("anullsrc=r=48000:cl=mono", 3) } });
    expect(silentVoice.lufs).toBeLessThan(-60); // the clip's tone is gone: only the (silent) voice is the dialogue
    const voiced = await mixSound(film, { ...base, voice: { audio: wav("sine=frequency=440:sample_rate=48000", 3) } });
    expect(voiced.lufs).toBeGreaterThan(-20); // the voice is there, normalised toward -14 LUFS
    const without = await mixSound(film, base);
    expect(without.lufs).toBeGreaterThan(-20); // no voice track: the clip sound stays (old films unchanged)
  }, 60_000);
});

describe("the lip-sync pass (fake provider)", () => {
  const plan = {
    shots: [
      { id: "sh1", order: 1, durationSec: 4 },
      { id: "sh2", order: 2, durationSec: 3 },
      { id: "sh3", order: 3, durationSec: 5 },
    ],
    dialogue: [
      { shotId: "sh1", text: "Hey.", startSec: 0.5, endSec: 1.5 },
      { shotId: "sh3", text: "Wow.", startSec: 8, endSec: 9, voiceOver: true },
    ],
  };
  it.skipIf(!ff)("each talking shot gets its own slice of the voice; voice-over shots are left alone", async () => {
    const lip = new FakeLipSync();
    const clips = new Map([["sh1", Buffer.from("clip1")], ["sh2", Buffer.from("clip2")], ["sh3", Buffer.from("clip3")]]);
    const r = await lipSyncShots(lip, plan, clips, wav("sine=frequency=300:sample_rate=48000", 12));
    expect(lip.calls).toHaveLength(1);
    expect(lip.calls[0]!.video!.toString()).toBe("clip1");
    expect(durOf(lip.calls[0]!.audio)).toBeCloseTo(4, 1); // sh1's span on the film timeline: 0-4 s
    expect(r.record).toEqual([{ shotId: "sh1", synced: true, reason: "synced 1 line(s), 4.0 s", costUsd: 0 }]);
    expect(r.clips.get("sh3")!.toString()).toBe("clip3");
  }, 60_000);
  it("a shot longer than the vendor's max source stays voice-over (never fails the film)", async () => {
    const lip = new FakeLipSync({ input: "video", maxSourceSec: 2, maxAudioSec: 60, requiresSpeakingMotion: true, billing: { unit: "second", usd: 0 }, mismatch: ["loop"] });
    const r = await lipSyncShots(lip, plan, new Map([["sh1", Buffer.from("clip1")]]), Buffer.alloc(0));
    expect(lip.calls).toHaveLength(0);
    expect(r.record[0]).toMatchObject({ shotId: "sh1", synced: false });
    expect(r.record[0]!.reason).toMatch(/longer than fake:lipsync's 2 s: kept as voice-over/);
  });
  it.skipIf(!ff)("voiceSlice cuts exactly the asked range", async () => {
    expect(durOf(await voiceSlice(wav("sine=frequency=300:sample_rate=48000", 6), 1.5, 4))).toBeCloseTo(2.5, 1);
  }, 30_000);
});

describe("speech-to-text fake (forced alignment shape)", () => {
  it("returns its words; with only a script it spreads the words evenly (as forced alignment would time them)", async () => {
    const stt = new FakeSpeechToText([], 2);
    const r = await stt.transcribe({ audio: Buffer.alloc(4), mimeType: "audio/wav", script: "watch this now" });
    expect(r.words.map((w) => w.text)).toEqual(["watch", "this", "now"]);
    expect(r.words[2]!.endSec).toBeLessThanOrEqual(2);
    expect(stt.calls[0]).toEqual({ bytes: 4, script: "watch this now" });
  });
});
