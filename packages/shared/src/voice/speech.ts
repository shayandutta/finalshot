/**
 * Lip-sync stream (Shayan 2026-11-26: "lip-sync is so fucking important"): a person in a generated shot speaks the
 * user's OWN recorded voice with matching mouth movement. Pure helpers: which shots speak and which slice of which
 * recording, the lip-sync vendor pick (fal Kling lipsync, else Sync lipsync-2) and its price, and the plan setters.
 * Prices: fal llms.txt pages read 2026-11-26 (NOT MEASURED on our clips).
 */
import { lipSyncSegments } from "./dialogue";
import type { ShotSpeech } from "./speechSchema";
import type { ShotList } from "../shotList";

/** Shot length = the line + this much air (the mouth settles; the cut never clips the last word). */
export const SPEECH_TAIL_SEC = 0.3;
/** fal Kling lipsync: $ per input video second, billed in 5 s blocks rounded up. */
export const KLING_LIPSYNC_USD_PER_SEC = 0.014;
export const KLING_LIPSYNC_BLOCK_SEC = 5;
/** fal Kling lipsync limits: video 2-10 s, 720p/1080p (each side 720-1920 px), <= 100 MB; audio 2-60 s, <= 5 MB. */
export const KLING_LIPSYNC_LIMITS = { minSec: 2, maxSec: 10, minSide: 720, maxSide: 1920, maxVideoBytes: 100 * 1024 * 1024, minAudioSec: 2, maxAudioSec: 60, maxAudioBytes: 5 * 1024 * 1024 } as const;
/** fal sync-lipsync v2: $3 per minute of video; lipsync-2-pro x 5/3 ($5 per minute on its own endpoint). */
export const SYNC_LIPSYNC_USD_PER_MIN = { "lipsync-2": 3, "lipsync-2-pro": 5 } as const;

export type LipSyncVendor = "kling" | "sync";

export function klingLipSyncUsd(videoSec: number): number {
  const blocks = Math.max(1, Math.ceil(Math.max(videoSec, KLING_LIPSYNC_LIMITS.minSec) / KLING_LIPSYNC_BLOCK_SEC - 1e-9));
  return Math.round(blocks * KLING_LIPSYNC_BLOCK_SEC * KLING_LIPSYNC_USD_PER_SEC * 10_000) / 10_000;
}
export function syncLipSyncUsd(videoSec: number, model: keyof typeof SYNC_LIPSYNC_USD_PER_MIN = "lipsync-2"): number {
  return Math.round((Math.max(0, videoSec) / 60) * SYNC_LIPSYNC_USD_PER_MIN[model] * 10_000) / 10_000;
}
export function lipSyncUsd(vendor: LipSyncVendor, videoSec: number): number {
  return vendor === "kling" ? klingLipSyncUsd(videoSec) : syncLipSyncUsd(videoSec);
}
/** The estimate before the clip exists: the vendor pickLipSync would choose for a clip of `clipSec` (size is met by scaling). */
export function lipSyncEstimateUsd(clipSec: number): number {
  return lipSyncUsd(clipSec >= KLING_LIPSYNC_LIMITS.minSec && clipSec <= KLING_LIPSYNC_LIMITS.maxSec ? "kling" : "sync", clipSec);
}

/**
 * The vendor for one clip: Kling lipsync (cheapest: a 5 s shot is $0.07) when the clip is 2-10 s; its size rule (each
 * side 720-1920 px) is met by scaling the clip first ($0, ffmpeg) when a side is under 720 or over 1920. Anything
 * outside Kling's length window goes to Sync lipsync-2.
 */
export function pickLipSync(clip: { width: number; height: number; seconds: number }): { vendor: LipSyncVendor; scaleTo?: { width: number; height: number }; reason: string } {
  const L = KLING_LIPSYNC_LIMITS;
  if (clip.seconds < L.minSec || clip.seconds > L.maxSec) return { vendor: "sync", reason: `${clip.seconds.toFixed(1)} s is outside Kling lipsync's ${L.minSec}-${L.maxSec} s` };
  const scaleTo = klingScale(clip.width, clip.height);
  return scaleTo ? { vendor: "kling", scaleTo, reason: `Kling lipsync after scaling ${clip.width}x${clip.height} to ${scaleTo.width}x${scaleTo.height}` } : { vendor: "kling", reason: "Kling lipsync" };
}

/** The size Kling lipsync accepts (even numbers, aspect kept), or undefined when the clip already fits. */
export function klingScale(width: number, height: number): { width: number; height: number } | undefined {
  const L = KLING_LIPSYNC_LIMITS;
  const lo = Math.min(width, height), hi = Math.max(width, height);
  if (lo >= L.minSide && hi <= L.maxSide) return undefined;
  let k = lo < L.minSide ? L.minSide / lo : 1;
  if (hi * k > L.maxSide) k = L.maxSide / hi; // a very wide clip: the long side wins (the short side may stay < 720)
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return { width: even(width * k), height: even(height * k) };
}

/** The audio to send for a slice: Kling needs >= 2 s, so a shorter line is padded with silence at the end. */
export function paddedAudioSec(lineSec: number, vendor: LipSyncVendor): number {
  return vendor === "kling" ? Math.max(lineSec, KLING_LIPSYNC_LIMITS.minAudioSec) : lineSec;
}

type PlanForSpeech = Pick<ShotList, "shots"> & Partial<Pick<ShotList, "dialogue" | "voiceTrack">>;

/**
 * The line a shot speaks, if any: the shot's own recording (spec.speech) first; else, with the film's ONE voice track
 * and timed dialogue, the slice of that track under the shot (only lip-synced lines, never voice-over).
 */
export function speechForShot(plan: PlanForSpeech, shotId: string): (ShotSpeech & { source: "shot" | "track" }) | undefined {
  const shot = plan.shots.find((s) => s.id === shotId);
  const own = (shot?.spec as { speech?: ShotSpeech } | undefined)?.speech;
  if (own) return { ...own, source: "shot" };
  const vt = plan.voiceTrack;
  if (!vt || !plan.dialogue?.length) return undefined;
  const seg = lipSyncSegments(plan).find((s) => s.shotId === shotId);
  if (!seg) return undefined;
  const off = vt.offsetSec ?? 0;
  return { assetId: vt.assetId, inSec: seg.startSec + off, outSec: seg.endSec + off, text: seg.lines.join(" "), source: "track" };
}

/** Every speaking shot of a plan with its line length (seconds of voice under it). */
export function speakingShots(plan: PlanForSpeech): { shotId: string; sec: number; source: "shot" | "track" }[] {
  return plan.shots.flatMap((s) => { const sp = speechForShot(plan, s.id); return sp ? [{ shotId: s.id, sec: sp.outSec - sp.inSec, source: sp.source }] : []; });
}

/** The shortest length a speaking shot may have (whole seconds: shot lengths are integers). */
export function speakingShotSec(lineSec: number): number {
  return Math.ceil(lineSec + SPEECH_TAIL_SEC - 1e-9);
}

/**
 * Put the user's recording on a shot (the card's "Add your voice"): the shot is at least the line + 0.3 s long, and a
 * shot seen from behind turns to face the camera side (the mouth must be readable). `speech: null` removes it. Pure.
 */
export function setShotSpeech<T extends Pick<ShotList, "shots">>(plan: T, shotId: string, speech: ShotSpeech | null): T {
  if (!plan.shots.some((s) => s.id === shotId)) throw new Error(`no shot "${shotId}" in this plan`);
  if (speech && speech.outSec <= speech.inSec) throw new Error("the line ends before it starts");
  return {
    ...plan,
    shots: plan.shots.map((s) => {
      if (s.id !== shotId) return s;
      const { speech: _old, ...spec } = (s.spec ?? {}) as Record<string, unknown> & { speech?: ShotSpeech };
      if (!speech) return { ...s, spec: spec as typeof s.spec };
      const need = speakingShotSec(speech.outSec - speech.inSec);
      // a voice-over line keeps the shot's view (no mouth to read); a lip-synced one turns a back view to the camera side
      return { ...s, durationSec: Math.max(s.durationSec, need), ...(s.facing === "away" && !speech.voiceOver ? { facing: "camera" as const } : {}), spec: { ...spec, speech } as typeof s.spec };
    }),
  };
}

/**
 * Input mode M3 (one recording per shot, perShotDurations): each shot gets its recording; a recording that became two
 * shots (two angles) is split at the cut, the voice running on. `clips[k]` pairs with `parts` from perShotDurations, in
 * shot order. Pure.
 */
export function attachPerShotSpeech<T extends Pick<ShotList, "shots">>(plan: T, clips: { assetId: string; durationSec: number }[], parts: { clip: number; part: 1 | 2; durationSec: number }[]): T {
  const order = [...plan.shots].sort((a, b) => a.order - b.order);
  if (order.length !== parts.length) return plan;
  let out = plan;
  for (const [i, shot] of order.entries()) {
    const p = parts[i]!, c = clips[p.clip];
    if (!c) continue;
    const first = parts.find((x) => x.clip === p.clip && x.part === 1)!;
    const inSec = p.part === 1 ? 0 : Math.min(c.durationSec, first.durationSec);
    const outSec = p.part === 1 && parts.some((x) => x.clip === p.clip && x.part === 2) ? Math.min(c.durationSec, first.durationSec) : c.durationSec;
    if (outSec <= inSec) continue;
    out = { ...out, shots: out.shots.map((s) => (s.id === shot.id ? { ...s, spec: { ...(s.spec ?? {}), speech: { assetId: c.assetId, inSec, outSec } } as typeof s.spec } : s)) };
  }
  return out;
}

/** The voice line every speaking shot's clip prompt carries (the mouth must be there for lip sync to move it). */
export const SPEAKING_LINE = "The person is talking: mouth clearly visible and moving naturally as in conversation, face toward the camera side (front or three-quarter), relaxed talking gestures; never a closed-mouth pose, never facing away.";
/** The keyframe's version: the first instant of a sentence (lip sync needs a readable mouth from frame one). */
export const SPEAKING_KEYFRAME_LINE = "The person is mid-sentence: lips slightly parted, the mouth clearly visible and unobstructed (no hand, cup or hair over it), face in front or three-quarter view.";

/** The prompt with the speaking line added (keyframe: params.speaking; clip: params.speech). Pure. */
export function withSpeakingLine(prompt: string, nodeType: string, params: Record<string, unknown>): string {
  if (nodeType === "shot_video" && params.speech && !(params.speech as { voiceOver?: boolean }).voiceOver) return `${prompt.replace(/\s+$/, "")} ${SPEAKING_LINE}`;
  if (nodeType === "shot_keyframe" && params.speaking) return `${prompt.replace(/\s+$/, "")} ${SPEAKING_KEYFRAME_LINE}`;
  return prompt;
}
