/**
 * Leftovers L2 (gap #9): an AI-voiced film's lines arrive as ONE continuous "tts" voice track with timed lines
 * (plan.dialogue). The assembly then treats it exactly like a transcribed real voice track: the track is the voice lane
 * (voiceTrackFor), the timed lines drive the speech duck, and the J / L cuts (grammar.ts) read the speaker changes.
 * Pure + a fake prisma / storage ($0, no ffmpeg, no network).
 */
import { describe, expect, it } from "vitest";
import { aiVoiceTimeline, type AiVoice, type ShotList } from "@frameloop/shared";
import { buildEdl, entryStarts, FILM_FPS, type ClipMeasure, type ShotPlan } from "./edl";
import { cutGrammar, type GrammarShot } from "./grammar";
import { voiceTrackFor } from "./processor";
import { speechDuckRanges } from "./sound";

const clip = (): ClipMeasure => ({ fps: 16, ssim: Array.from({ length: 81 }, (_, i) => 0.98 + ((0.6 - 0.98) * i) / 80), motion: Array.from({ length: 81 }, (_, i) => (i === 0 ? 0 : 1)) });
/** Two medium shots facing the camera: Arun (c1) talks on a, Mira (c2) answers on b, c is a silent wide. */
const plan = () => ({
  characters: [{ id: "c1", name: "Arun", description: "a man" }, { id: "c2", name: "Mira", description: "a woman" }],
  locations: [],
  shots: ["a", "b", "c"].map((id, i) => ({ id, order: i, durationSec: 3, characterIds: i < 2 ? [i ? "c2" : "c1"] : [], size: i < 2 ? "medium" : "wide", facing: "camera", action: "talks", firstFrame: "", prompt: "", beatId: "b1" })),
}) as unknown as ShotList;
const lines: AiVoice["lines"] = [{ shotId: "a", speakerId: "c1", text: "Okay, watch this." }, { shotId: "b", speakerId: "c2", text: "No way." }];

describe("Leftovers L2: the AI voice track in the edit and the mix", () => {
  it("timed lines with speakers -> a J-cut into the answer (the voice leads the picture), as for a transcribed track", () => {
    const t = aiVoiceTimeline(plan(), lines, [2.2, 1.0]);
    expect(t.dialogue.map((d) => [d.shotId, d.speaker, d.startSec])).toEqual([["a", "c1", 0.2], ["b", "c2", 3.2]]);
    const shots = t.plan.shots.map((s) => ({ id: s.id, plannedSec: s.durationSec, clipSec: 81 / 16, measure: clip() })) as (ShotPlan & { measure: ClipMeasure; clipSec: number })[];
    const edl = buildEdl(shots);
    const gs: GrammarShot[] = shots.map((s) => ({ id: s.id, plannedSec: s.plannedSec, clipSec: s.clipSec }));
    const g = cutGrammar(edl, gs, t.dialogue);
    expect(g.grammar?.rolls?.[0]).toMatchObject({ from: "a", to: "b", kind: "j_cut" });
    const cut = entryStarts(g)[g.entries.findIndex((e) => e.shotId === "b")]! / FILM_FPS;
    expect(cut).toBeGreaterThan(3.2); // the picture cuts after Mira's voice starts
    expect(g.filmSec).toBe(edl.filmSec);
  });
  it("the timed lines drive the speech duck (music down under each line)", () => {
    const t = aiVoiceTimeline(plan(), lines, [2.2, 1.0]);
    const r = speechDuckRanges(t.dialogue);
    expect(r.map((x) => [x.startSec, x.endSec])).toEqual([[0.2, 2.4], [3.2, 4.2]]);
  });
  it("voiceTrackFor: the plan's tts track is the film's voice lane (source tts, from 0)", async () => {
    const prisma = {
      quickstartSession: { findFirst: async () => ({ plan: { voiceTrack: { assetId: "trk", source: "tts", offsetSec: 0 } } }) },
      userAsset: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "trk" ? { storageKey: "tts/u1/track-x.wav" } : null) },
    };
    const storage = { get: async (k: string) => Buffer.from(`wav:${k}`) };
    const v = await voiceTrackFor({ prisma, storage } as unknown as Parameters<typeof voiceTrackFor>[0], "p1");
    expect(v).toEqual({ audio: Buffer.from("wav:tts/u1/track-x.wav"), source: "tts" });
  });
});
