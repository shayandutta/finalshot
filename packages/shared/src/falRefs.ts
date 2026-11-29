import { REF_MEDIA_LIMITS, type RefMedia, type RefVideoPlan } from "./falRefsSchema";
import { speechForShot } from "./voice/speech";
import type { ShotList } from "./shotList";

/**
 * GAPS_1126 #1: the user's own uploads as Seedance reference-to-video inputs (@Video / @Audio).
 *
 * fal reference-to-video (fal.ai/models/bytedance/seedance-2.0/reference-to-video/llms.txt, read 2026-11-26):
 * video_urls MP4/MOV, up to 3, combined 2-15 s, < 50 MB, each between ~480p (640x640) and ~720p (834x1112) in pixels;
 * audio_urls MP3/WAV, up to 3, combined <= 15 s, <= 15 MB each; 12 files in all. Seedance image-to-video and Kling 3
 * image-to-video take NO reference video / audio (their llms.txt pages, same day): those shots never get them.
 *
 * Which upload goes where (code, never the LLM):
 * - a reference video in role "motion" or "structure": the segment of the reference that matches this shot (the same
 *   mapping copyReferenceVideo used for its camera moves / pacing) -> @Video1 "follow the motion";
 * - "style" is NOT sent (the look is already a text lock; a video would invite copying its content / people);
 *   "world_a" is NOT sent (its real segment IS the opening shot; its voice is the film's voice track);
 * - a speaking shot's slice of the user's own recording (params.speech) -> @Audio1.
 * The node param `refMedia` exists only on shots that carry one: every other node's params (and hash) are unchanged.
 */
/** The segment list for a plan from the reference analysis' shots (shot i <-> reference shot at(i), >= 2 s each). */
export function refVideoSegments(shotIds: string[], refShots: { start: number; end: number }[], refSec: number): RefVideoPlan["segments"] {
  if (!refShots.length) return [];
  return shotIds.map((shotId, i) => {
    const r = refShots[Math.min(refShots.length - 1, Math.floor((i * refShots.length) / Math.max(1, shotIds.length)))]!;
    let inSec = Math.max(0, r.start);
    let outSec = Math.min(r.end, inSec + REF_MEDIA_LIMITS.maxSec);
    if (outSec - inSec < REF_MEDIA_LIMITS.minVideoSec) {
      // fal needs >= 2 s: widen the segment inside the reference (a very short reference keeps what it has)
      outSec = Math.min(Math.max(refSec, outSec), inSec + REF_MEDIA_LIMITS.minVideoSec);
      inSec = Math.max(0, outSec - REF_MEDIA_LIMITS.minVideoSec);
    }
    return { shotId, inSec: round3(inSec), outSec: round3(outSec) };
  });
}

/**
 * This shot's reference media, or undefined (then the node has no `refMedia` param at all). Only for a node on a model
 * that takes reference video/audio (`accepts`), never for a real-footage shot (it is not generated).
 */
export function refMediaFor(list: Pick<ShotList, "shots" | "refVideo" | "voiceTrack" | "dialogue">, shotId: string, accepts: boolean): RefMedia | undefined {
  if (!accepts) return undefined;
  const shot = list.shots.find((s) => s.id === shotId);
  if (!shot || shot.spec?.realFootage) return undefined;
  const seg = list.refVideo?.segments.find((s) => s.shotId === shotId);
  const sp = speechForShot(list as Parameters<typeof speechForShot>[0], shotId);
  const videos = seg && list.refVideo ? [{ assetId: list.refVideo.assetId, role: list.refVideo.role, inSec: seg.inSec, outSec: seg.outSec }] : [];
  const audios = sp && sp.outSec > sp.inSec ? [{ assetId: sp.assetId, inSec: sp.inSec, outSec: Math.min(sp.outSec, sp.inSec + REF_MEDIA_LIMITS.maxSec) }] : [];
  if (!videos.length && !audios.length) return undefined;
  return { ...(videos.length ? { videos } : {}), ...(audios.length ? { audios } : {}) };
}

/** Reference video seconds a shot's params bring (billed by fal): the uploaded length if known, else the planned one. */
export function refVideoSecOf(params: Record<string, unknown>): number {
  const p = params as { refVideoUrls?: string[]; refVideoSec?: number; refMedia?: RefMedia };
  // set at job time (even empty: nothing was sent, e.g. no consent): what was really uploaded
  if (Array.isArray(p.refVideoUrls)) return p.refVideoUrls.length ? Math.min(REF_MEDIA_LIMITS.maxSec, p.refVideoSec ?? REF_MEDIA_LIMITS.maxSec) : 0;
  const planned = (p.refMedia?.videos ?? []).reduce((t, v) => t + Math.max(0, v.outSec - v.inSec), 0);
  return planned > 0 ? Math.min(REF_MEDIA_LIMITS.maxSec, Math.max(REF_MEDIA_LIMITS.minVideoSec, planned)) : 0;
}

/**
 * fal's pixel window for a reference video (~480p..~720p by area): the size to transcode to, even numbers, keeping the
 * aspect. Pure.
 */
export function refVideoSize(width: number, height: number): { width: number; height: number } {
  const minArea = 640 * 640, maxArea = 1280 * 720;
  const area = width * height;
  const s = area > maxArea ? Math.sqrt(maxArea / area) : area < minArea ? Math.sqrt(minArea / area) : 1;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  let w = even(width * s), h = even(height * s);
  if (w * h < minArea) { w += 2; h += 2; } // rounding down can fall just under the floor
  return { width: w, height: h };
}

/**
 * GAPS_1126 #2: may shot `shotId` start from the previous shot's last frame? Only when it picks up the previous shot's
 * action in the same place: `continues`, the same (non-empty) location, no time jump, no planned transition out of the
 * previous shot other than a plain cut (a morph / world swap / match cut is a deliberate change), no light change, no
 * real footage on either side. Pure; `reason` says why not.
 */
export function chainDecision(list: Pick<ShotList, "shots">, shotId: string): { prevId: string; sameSetup: boolean } | { prevId?: string; reason: string } {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const i = shots.findIndex((s) => s.id === shotId);
  if (i < 0) return { reason: "shot not in the plan" };
  const b = shots[i]!, a = shots[i - 1];
  if (!a) return { reason: "first shot" };
  if (!b.continues) return { prevId: a.id, reason: "the plan does not say this shot continues the previous one" };
  if (!b.locationId || a.locationId !== b.locationId) return { prevId: a.id, reason: "another place" };
  if (b.timePasses) return { prevId: a.id, reason: "time passes before this shot" };
  const t = a.spec?.transitionOut;
  if (t && t !== "cut") return { prevId: a.id, reason: `planned transition "${t}" (a deliberate change)` };
  if (b.spec?.lightChange) return { prevId: a.id, reason: "the light changes" };
  if (a.spec?.realFootage || b.spec?.realFootage) return { prevId: a.id, reason: "real footage" };
  // the same camera set-up: the previous last frame IS this shot's opening view (else it is only a reference)
  const sameSetup = a.camera === b.camera && a.angle === b.angle;
  return { prevId: a.id, sameSetup };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** One user reference a shot carries (H3 route: decides reference-to-video). */
export type UserRefKind = "person" | "subject" | "place" | "video";

/**
 * The user's own references in this shot (Shayan 2026-11-29, H3 route): the plan's references (uploaded photos and
 * Library @mentions: actors as "character", products/things as "subject", place plates as "location") bound to someone
 * or something IN this shot, plus the motion / structure reference video segment refMediaFor gives it. A style photo
 * is not counted (it only shapes the keyframe's look, which the start frame already carries). Generated portraits and
 * plates are not references: they are our own pictures, already in the keyframe. Empty = a prompt-only shot. Pure.
 */
export function shotUserRefs(list: Pick<ShotList, "shots" | "references" | "refVideo" | "voiceTrack" | "dialogue">, shotId: string): UserRefKind[] {
  const shot = list.shots.find((s) => s.id === shotId);
  if (!shot || shot.spec?.realFootage) return [];
  const out: UserRefKind[] = [];
  for (const r of list.references ?? []) {
    if (!r.targetId) continue;
    if (r.role === "character" && shot.characterIds.includes(r.targetId)) out.push("person");
    else if (r.role === "subject" && (shot.subjectIds ?? []).includes(r.targetId)) out.push("subject");
    else if (r.role === "location" && shot.locationId === r.targetId) out.push("place");
  }
  if (refMediaFor(list, shotId, true)?.videos?.length) out.push("video");
  return out;
}
