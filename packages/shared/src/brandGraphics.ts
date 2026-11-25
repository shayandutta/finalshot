/**
 * Ads gap #9: who sets plan.graphics. Code, not the LLM: for a brand film (workflow "ad-brand", or the creative step
 * chose the visual-metaphor formula) whose user text names product features / benefits, the plan gets
 *   1. a kinetic headline right after the hook shot: the creative's tagline (else its premise, shortened);
 *   2. one glass card with up to 3 feature lines, after the middle shot. The lines are the user's own words (the
 *      creative object has no feature field; nothing is paraphrased, so the copy on screen is what the user wrote);
 *   3. a logo sting at the end when the user has a brand kit (it replaces the end card: the worker then skips the
 *      editor's end card and the kit's end card; its tagline is the plan's CTA, else the creative's, else the kit's).
 * Any other film: [] (the plan is left without `graphics`, so films without it are untouched). Pure.
 */
import type { BrandKit } from "./brandKit";
import type { Creative } from "./creative";
import type { PlanGraphic } from "./motionGraphics";
import { PlanGraphics } from "./motionGraphics";

const MAX_FEATURES = 3;
const ROW_MAX = 40;
const LINE_MAX = 48;

/** "features: a, b and c" / "benefits include ..." / "key points - ..." (the list runs to the end of the sentence). */
const LIST = /\b(?:key\s+)?(?:features?|benefits?|highlights?|selling\s+points?|usps?)\b\s*(?:include|includes|are|is|like|such as|:|-|–|—)\s*([^\n.!?]+)/i;
/** a bulleted or numbered line */
const BULLET = /^\s*(?:[-*•▪‣]|\d{1,2}[.)])\s+(.+?)\s*$/;

const clean = (s: string) => s.replace(/["“”'‘’]/g, "").replace(/\s+/g, " ").replace(/^(?:and|or|plus)\s+/i, "").replace(/[\s,;:–—-]+$/, "").trim();
const fits = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max + 1).replace(/\s+\S*$/, "").replace(/[\s,;:–—-]+$/, ""));

/**
 * The product features / benefits the user's text names (their words, trimmed to a card row), at most 3. Bullets
 * (2 or more) first, else a "features: ..." / "benefits include ..." list split on commas / "and". Pure.
 */
export function featuresFromText(text: string): string[] {
  const bullets = text.split(/\r?\n/).map((l) => BULLET.exec(l)?.[1]).filter((x): x is string => !!x).map(clean).filter(Boolean);
  const items = bullets.length >= 2 ? bullets : (() => {
    const m = LIST.exec(text);
    return m ? m[1]!.split(/\s*(?:,|;|\band\b|\bplus\b|&)\s*/i).map(clean).filter((x) => x.length >= 2) : [];
  })();
  const out: string[] = [];
  for (const it of items) {
    const row = fits(it.charAt(0).toUpperCase() + it.slice(1), ROW_MAX);
    if (row && !out.some((o) => o.toLowerCase() === row.toLowerCase())) out.push(row);
    if (out.length === MAX_FEATURES) break;
  }
  return out;
}

/** A tagline as 1-2 headline lines (<= 48 chars each), split at the word gap nearest the middle when long. */
export function headlineLines(text: string): string[] {
  const t = clean(text).replace(/[.]+$/, "");
  if (!t) return [];
  if (t.length <= 20) return [t];
  const words = t.split(" ");
  let best = 1, bestD = Infinity, acc = 0;
  for (let i = 1; i < words.length; i++) {
    acc += words[i - 1]!.length + 1;
    const d = Math.abs(acc - t.length / 2);
    if (d < bestD) { bestD = d; best = i; }
  }
  const lines = words.length > 1 ? [words.slice(0, best).join(" "), words.slice(best).join(" ")] : [t];
  return lines.map((l) => fits(l, LINE_MAX)).filter(Boolean);
}

/** The premise's first clause, short enough for a headline. */
const premiseLine = (p: string) => fits(clean(p.split(/[.:;!?]/)[0] ?? ""), 60);

export interface GraphicsPlanInput {
  workflow?: string | null;
  shots: { id: string; order: number }[];
  brand?: { productName?: string } | null;
  endCard?: { text?: string } | null;
}

/**
 * plan.graphics for a brand film (see the file comment), or [] when the film is not one / names no feature / has
 * fewer than 2 shots. `userText` = every user message of the session.
 */
export function graphicsFor(plan: GraphicsPlanInput, creative: Pick<Creative, "formula" | "premise" | "tagline" | "cta"> | null | undefined, brandKit: Pick<BrandKit, "name" | "tagline"> | null | undefined, userText: string): PlanGraphic[] {
  const brandFilm = plan.workflow === "ad-brand" || creative?.formula === "visual_metaphor";
  if (!brandFilm) return [];
  const features = featuresFromText(userText);
  if (!features.length) return [];
  const shots = [...plan.shots].sort((a, b) => a.order - b.order);
  if (shots.length < 2) return [];
  const hook = shots[0]!;
  // the card after the middle shot (never after the last; with 2 shots it follows the headline after the hook)
  const mid = shots[shots.length >= 3 ? Math.min(shots.length - 2, Math.floor(shots.length / 2)) : 0]!;
  const out: unknown[] = [];
  const head = headlineLines(creative?.tagline?.trim() || (creative?.premise ? premiseLine(creative.premise) : "") || brandKit?.tagline || "");
  if (head.length) out.push({ afterShotId: hook.id, scene: { kind: "headline", lines: head, ...(head.length === 2 ? { accent: 1 } : {}) }, transition: "dissolve" });
  const title = fits(clean(plan.brand?.productName || brandKit?.name || "Why it works"), 40) || "Why it works";
  out.push({ afterShotId: mid.id, scene: { kind: "card", title, rows: features.map((text) => ({ text, icon: "check" })), from: "bottom" }, transition: "push" });
  if (brandKit) {
    const tagline = fits(clean(plan.endCard?.text || creative?.cta || brandKit.tagline || ""), 60);
    out.push({ atEnd: true, scene: { kind: "logo_sting", name: fits(brandKit.name, 40), ...(tagline ? { tagline } : {}) }, transition: "dissolve" });
  }
  const parsed = PlanGraphics.safeParse(out);
  return parsed.success ? parsed.data : [];
}

/** The plan ends on a logo sting (it replaces the editor's end card and the kit's end card). */
export function endsOnLogoSting(plan: { graphics?: unknown } | null | undefined): boolean {
  const g = plan && Array.isArray(plan.graphics) ? (plan.graphics as { atEnd?: boolean; scene?: { kind?: string } }[]) : [];
  return g.some((x) => x?.atEnd === true && x.scene?.kind === "logo_sting");
}
