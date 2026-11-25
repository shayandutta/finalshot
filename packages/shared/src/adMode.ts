/**
 * E3 Ad mode (docs/ENTERPRISE_PLAN.md §4): a brand ad from a brief. Structure from the market research (TikTok: 63% of
 * top-CTR ads show the product or message in the first 3 s; Meta: slice-of-life people; Kantar/NIQ: obvious AI hurts)
 * and from Shayan's blind ratings (M1b: phone-real UGC and clear brand light win; on-camera flash, retouched skin and
 * golden backlight lose). The planner gets the rules; code checks the plan (checkAd) and the editor keeps text in
 * the platform safe zones.
 */
import type { LookPreset } from "./shortPrompt";

export const AD_LENGTHS = [15, 30, 60] as const;
export const AD_MAX_SEC = 60;
/** The product (or the problem it solves) must be on screen this early. */
export const AD_PRODUCT_BY_SEC = 3;

/** The ad looks Shayan's ratings backed (M1b, 2026-11-24): each scored 5 in its use case. */
export const AD_LOOKS = ["ugc-phone", "brand-overcast", "brand-teal-orange", "brand-practical-dusk"] as const satisfies readonly LookPreset[];
export type AdLook = (typeof AD_LOOKS)[number];

/**
 * Where text and the product's label stay visible on each aspect (fractions of width / height). 9:16 keeps clear of the
 * TikTok / Reels / Shorts top bar, the right-hand buttons and the caption + CTA area at the bottom.
 */
export const SAFE_ZONES: Record<string, { top: number; bottom: number; left: number; right: number }> = {
  "9:16": { top: 0.12, bottom: 0.7, left: 0.06, right: 0.84 },
  "1:1": { top: 0.08, bottom: 0.85, left: 0.06, right: 0.94 },
  "16:9": { top: 0.08, bottom: 0.85, left: 0.05, right: 0.95 },
  "4:3": { top: 0.08, bottom: 0.85, left: 0.05, right: 0.95 },
  "2.39:1": { top: 0.1, bottom: 0.84, left: 0.06, right: 0.94 },
};

/** The top of an overlay line, as a fraction of the frame height: the lower third, inside the safe zone. */
export function overlayTop(W: number, H: number, linePx: number): number {
  const zone = SAFE_ZONES[H > W ? "9:16" : W === H ? "1:1" : "16:9"]!;
  return Math.min(0.74, zone.bottom - linePx / H - 0.01);
}

/** The planner's rules for an ad (the user's brief, the product from the library or a photo, the look). */
export function adBlock(look: AdLook | undefined): string {
  const feel = look === "ugc-phone"
    ? "Shot like a real person's phone video (UGC): handheld, slightly imperfect framing, a real person talking or reacting to the camera at times, an ordinary lived-in place."
    : "A cinematic brand film: motivated light with real contrast, composed frames, real people in real places (slice of life), never glossy or plastic.";
  return [
    `Ad (a brand ad, ${AD_LENGTHS.join(" / ")} s). ${feel}`,
    `STRUCTURE: shot 1 is the HOOK and shows the product (or the problem it solves) in the first ${AD_PRODUCT_BY_SEC} seconds ("spec.cutSec" of ${AD_PRODUCT_BY_SEC} or less on shot 1 unless the product is in it); then the product IN USE by a person (the benefit you can see); then proof or the payoff moment; the LAST shot is the PACKSHOT: the product alone or held, close, sharp, label to camera, uncluttered background.`,
    "THE PRODUCT is a subject of kind \"product\" (one subject, its exact name); put its id in \"subjectIds\" of every shot that shows it, at least the first shot and the last. Its label faces the camera and stays readable: hands hold it below the label, never over it.",
    "PEOPLE look real: visible skin texture, natural light; no on-camera flash, no retouched skin, no golden backlight (they read as fake).",
    "TEXT: 1 to 3 \"overlays\" (at most 48 characters each): the hook line on shot 1 and a benefit; and an \"endCard\" {\"text\": \"<the call to action, e.g. Try it today>\"} after the packshot.",
  ].join("\n");
}

type AdPlan = {
  style?: string;
  subjects?: { id: string; kind: string; name: string }[];
  shots: { id: string; order: number; durationSec: number; subjectIds?: string[]; spec?: { cutSec?: number } }[];
  endCard?: { text?: string };
  overlays?: { shotId: string; text: string }[];
};

/** Code checks for an ad plan (the planner's repair loop gets these errors). */
export function checkAd(list: AdPlan, opts: { durations?: boolean } = {}): string[] {
  if (list.style !== "ad") return [];
  const errors: string[] = [];
  const products = (list.subjects ?? []).filter((s) => s.kind === "product").map((s) => s.id);
  if (!products.length) return ['ad: the product must be a subject with "kind": "product" (the user\'s product, its exact name)'];
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const shows = (s: AdPlan["shots"][number]) => (s.subjectIds ?? []).some((id) => products.includes(id));
  const len = (s: AdPlan["shots"][number]) => s.spec?.cutSec ?? s.durationSec;
  let t = 0;
  let firstAt: number | null = null;
  for (const s of shots) { if (shows(s)) { firstAt = t; break; } t += len(s); }
  if (firstAt === null) errors.push("ad: no shot shows the product; put its id in the subjectIds of the shots that show it");
  else if (firstAt > AD_PRODUCT_BY_SEC) errors.push(`ad: the product first appears at ${firstAt} s; show it within the first ${AD_PRODUCT_BY_SEC} s (in shot 1, or cut shot 1 short)`);
  const last = shots.at(-1);
  if (last && !shows(last)) errors.push(`ad: the last shot (${last.id}) must be the packshot: the product, close and sharp, label to camera`);
  if (!list.endCard?.text?.trim()) errors.push('ad: add an "endCard" with the call to action as its "text" (e.g. "Try it today")');
  if ((list.overlays ?? []).length > 3) errors.push("ad: at most 3 overlays (the hook line, a benefit, a closing line)");
  const total = shots.reduce((n, s) => n + len(s), 0);
  if (opts.durations !== false && total > AD_MAX_SEC) errors.push(`ad: the film is ${total} s; at most ${AD_MAX_SEC} s`);
  return errors;
}
