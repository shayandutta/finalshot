/**
 * WORKFLOWS_PLAN §4i (Phase 6e): step 2, "What do you have?": one drop zone. The app works out the input mode from what
 * was dropped and asks a follow-up ONLY when it truly can't decide: one question, buttons, never a form. Pure.
 */
import type { FilmInputs } from "./filmInputs";

export interface Dropped { assetId: string; kind: "video" | "audio"; durationSec?: number }
export interface FollowUp { question: string; options: { id: string; label: string }[] }
export type VideoUseChoice = "initial" | "final" | "reference" | "full";

/**
 * Dropped files + the words + the actor's photos -> FilmInputs, or the one question to ask first.
 *   one video  -> a transition film opens on it (its start = the room); long enough for both ends + no choice yet: ask
 *   audio files -> one = the whole recording (M4); several = one per shot (M3), in the order dropped
 *   nothing    -> photos + script (M5)
 */
export function inputsFromDrops(args: { drops: Dropped[]; text: string; photos: string[]; videoUse?: VideoUseChoice; transition: boolean }): { inputs: FilmInputs } | { ask: FollowUp } {
  const videos = args.drops.filter((d) => d.kind === "video"), audios = args.drops.filter((d) => d.kind === "audio");
  if (videos.length > 1) return { ask: { question: "Which video should the film use?", options: videos.map((v, i) => ({ id: v.assetId, label: `Video ${i + 1}` })) } };
  const video = videos[0];
  let use = args.videoUse;
  if (video && !use) {
    // a transition film: the video is the ordinary world before the switch (its start); only ask when it could be more
    if (args.transition && (video.durationSec ?? 0) < 20) use = "initial";
    else return { ask: { question: "Use this video as the start, the end, or just as a reference?", options: [{ id: "initial", label: "The start" }, { id: "final", label: "The end" }, { id: "reference", label: "Just a reference" }, ...(args.transition ? [] : [{ id: "full", label: "Start and end" }])] } };
  }
  const audio = audios.length === 1 ? { mode: "continuous" as const, assetId: audios[0]!.assetId, ...(audios[0]!.durationSec ? { durationSec: audios[0]!.durationSec } : {}) }
    : audios.length > 1 ? { mode: "per_shot" as const, clips: audios.map((a) => ({ assetId: a.assetId, durationSec: a.durationSec ?? 3 })) } : undefined;
  const inputs: FilmInputs = {
    photos: args.photos,
    ...(video ? { video: { assetId: video.assetId, use: use!, ...(video.durationSec ? { durationSec: video.durationSec } : {}) } } : {}),
    ...(audio ? { audio } : {}),
    ...(args.text.trim() ? { script: args.text.trim() } : {}),
  };
  return { inputs };
}
