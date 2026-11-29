import { fastActionShot, fastMoveWords, impactLine, stripSlowWords } from "./action";
import { crowdLine, environmentMotions, listOr, worldSwapMotion } from "./compilePrompt";
import { plannedTextMotion } from "./inPictureText";
import { filterTriggers } from "./realism";
import { cameraSplit, SIZE_WORDS, type CameraPreset, type Intensity, type ResolvedSpec } from "./shotSpec";
import { eraLine, extrasMotion, lifeMotion, surrealPlain } from "./world";

/**
 * Gap #7 (2026-11-26): per-model video prompts for the fal models, compiled from the same resolved shot spec as the Wan
 * (compileVideoPrompt) and Veo (compileVeoPrompt) prompts, which this file never touches. Each model gets the form its
 * own guide recommends; every rule is sourced in docs/research/PROMPTS_KLING_SEEDANCE.md. Pure: same spec, same prompt.
 *
 * Kept from the plan, on every model: the user's own camera words win verbatim; one camera move per clip (the generation
 * move; editor moves stay the editor's: cameraSplit); the impact sentence only on a real hit (contactOf via impactLine)
 * of a fast action shot; a fast action shot never gets slow / dreamy / cinematic words.
 *
 * Kling 3 image-to-video (https://kling.ai/quickstart/image-to-video-guide): "Subject + Movement, Background + Movement";
 * the image IS the scene, so no scene / wardrobe / lens lines (a description that differs from the image "may cause a
 * camera cut"); simple short sentences (2-5, https://fal.ai/learn/tools/how-to-use-kling-3-0-pro); one camera action
 * tied to its subject (https://kling.ai/blog/kling-ai-camera-control-video-guide); a real negative_prompt field.
 *
 * Seedance 2.0 (https://fal.ai/learn/tools/how-to-use-seedance-2-0): subject and action first, then the camera (one move,
 * cinematography terms), then sound; image-to-video describes only the motion; no negative-prompt field, so exclusions
 * are inline ("no music": https://fal.ai/learn/tools/seedance-2-0-prompting-guide). Reference-to-video names every image
 * by its role (@Image1 ...) and, with no first-frame lock, also writes the place, light and wardrobe.
 */

export type FalVideoFamily = "kling" | "seedance";
/** Which shaping a fal model id gets (undefined = not a shaped model). */
export function falVideoFamily(model: string): FalVideoFamily | undefined {
  if (/kling-video/i.test(model)) return "kling";
  if (/seedance/i.test(model)) return "seedance";
  return undefined;
}

const trim = (t: string) => t.trim().replace(/[.\s]+$/, "");
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const listAnd = (xs: string[]) => { const t = xs.map(trim).filter(Boolean); return t.length < 2 ? (t[0] ?? "") : `${t.slice(0, -1).join(", ")} and ${t[t.length - 1]}`; };

/** Who the shot is about, by name (the people, else the subjects); "" for a place-only shot. */
function who(spec: Pick<ResolvedSpec, "wardrobe" | "subjects">): string {
  if (spec.wardrobe.length) return listAnd(spec.wardrobe.map((w) => w.name));
  if (spec.subjects.length) return listAnd(spec.subjects.map((x) => x.name));
  return "";
}

/**
 * Kling's camera terms (push in, pull back, pan, tilt, track, orbit slowly, static camera: kling-ai-camera-control
 * guide), one move, tied to the subject ({s}). "slowly" is taken out on fast action shots (fastMoveWords).
 */
export const KLING_MOVE: Record<CameraPreset, string> = {
  static: "Static camera, the frame stays still",
  push_in: "The camera slowly pushes in on {s}",
  pull_out: "The camera slowly pulls back from {s}, revealing more of the place",
  pan_left: "The camera pans left slowly and steadily across the scene",
  pan_right: "The camera pans right slowly and steadily across the scene",
  tilt_up: "The camera slowly tilts up",
  tilt_down: "The camera slowly tilts down",
  tracking: "The camera tracks alongside {s} at the same speed",
  orbit: "The camera orbits slowly around {s}",
  handheld: "Handheld camera with a slight natural sway, following {s}",
  crane_up: "The camera slowly rises on a crane",
  drone: "Aerial drone shot, flying slowly and steadily over the scene",
  crane_down: "The camera slowly lowers on a crane",
  fpv: "First-person drone flight, the camera flies fast and low through the scene",
  crash_zoom_in: "Static camera, the frame stays still",
  crash_zoom_out: "Static camera, the frame stays still",
  dolly_zoom: "The camera slowly pushes in on {s}",
  whip_pan: "Static camera, the frame stays still",
  hyperlapse: "Time-lapse: the camera tracks forward steadily while clouds, light and people move fast",
  head_tracking: "The camera follows {s}'s head closely, keeping the face steady in the frame",
  bullet_time: "The moment almost freezes while the camera orbits slowly around {s}",
  track_behind: "The camera tracks forward close behind {s}, keeping pace with them",
  track_beside: "The camera tracks beside {s} at the same speed",
  track_front: "The camera moves backward in front of {s}, leading them at the same speed",
};

/** Seedance's cinematography terms (dolly, pan, tilt, crane, push-in, locked-off, arc, tracking, handheld, aerial). */
export const SEEDANCE_MOVE: Record<CameraPreset, string> = {
  static: "Locked-off camera, the frame does not move",
  push_in: "Slow dolly push-in on {s}",
  pull_out: "Slow dolly pull-back from {s}, revealing the place",
  pan_left: "Slow pan left",
  pan_right: "Slow pan right",
  tilt_up: "Slow tilt up",
  tilt_down: "Slow tilt down",
  tracking: "Tracking shot alongside {s}, matching their speed",
  orbit: "Slow arc shot around {s}",
  handheld: "Handheld camera, slight natural sway, following {s}",
  crane_up: "Slow crane up",
  drone: "Aerial shot, flying slowly and steadily",
  crane_down: "Slow crane down",
  fpv: "FPV drone shot flying fast and low through the scene",
  crash_zoom_in: "Locked-off camera, the frame does not move",
  crash_zoom_out: "Locked-off camera, the frame does not move",
  dolly_zoom: "Slow dolly push-in on {s}",
  whip_pan: "Locked-off camera, the frame does not move",
  hyperlapse: "Hyperlapse: the camera glides forward while clouds, light and people move fast",
  head_tracking: "Close tracking shot on {s}'s face, keeping it steady in the frame",
  bullet_time: "Bullet-time arc around {s} as the moment almost freezes",
  track_behind: "Tracking shot from close behind {s}, keeping pace with them",
  track_beside: "Tracking shot beside {s}, keeping pace with them",
  track_front: "Leading tracking shot: the camera moves backward in front of {s}, keeping pace with them",
};

/** Kling pace words: "slow, smooth, stable", "natural speed", "quick" (kling-ai-prompt-guide, camera-control guide). */
export const KLING_PACE: Record<Intensity, string> = {
  calm: "Slow, smooth, natural movement",
  brisk: "Purposeful movement at a natural everyday speed",
  fast: "Quick, committed movement at full real-world speed, natural motion blur",
};
/** Seedance pace words: intensity in the verbs and a named speed (fal Seedance guides: "unhurried", "steadily"). */
export const SEEDANCE_PACE: Record<Intensity, string> = {
  calm: "Unhurried, steady, natural movement",
  brisk: "Brisk, purposeful movement at an everyday pace",
  fast: "Fast, sharp, committed movement at full real-world speed, never slowed down",
};

/** Kling's own default negative prompt on fal (llms.txt: "blur, distort, and low quality"). */
export const KLING_BASE_NEGATIVE = ["blur", "distort", "low quality"] as const;
/** Seedance makes its own sound (generate_audio): our film has its own music and voice, so none from the model. */
export const SEEDANCE_SOUND_LINE = "Sound: only the natural sounds of the scene; no music, no voiceover";
/** Our own budgets (not vendor limits): past these, the optional lines (mood, background life) are dropped first. */
export const KLING_PROMPT_SOFT_MAX = 900;
export const SEEDANCE_PROMPT_SOFT_MAX = 1200;

const TEXT_NEGATIVE = /\b(?:text|signs?|lettering|letters|writing|words|captions?)\b/i;
/** The spec's negatives (a "no text" negative is dropped when the shot plans in-picture text, as compileNegative). */
const negativesOf = (spec: ResolvedSpec) => (spec.text?.length ? spec.negatives.filter((n) => !TEXT_NEGATIVE.test(n)) : spec.negatives);

type Line = { text: string; optional?: boolean; verbatim?: boolean };

/** The camera line: the user's words verbatim, else the model's wording for the generation move. */
function cameraWords(spec: ResolvedSpec, table: Record<CameraPreset, string>, fast: boolean): Line {
  if (spec.moveText?.trim()) return { text: `Camera: ${trim(spec.moveText.trim())}`, verbatim: true };
  const subject = who(spec) || (spec.people ? "the person" : "the scene");
  const words = table[cameraSplit(spec).generate].replace(/\{s\}/g, subject);
  return { text: fast ? fastMoveWords(words) : words };
}

/**
 * The motion story: the action, its later change, its end, and the impact (real hit + fast action shot only). Gap #17:
 * the planned impossible elements are stated plainly right after the action, as subjects with their movement (Kling:
 * "Subject + Movement"; Seedance: subject and action first), never as a trailing "surreal element" note: one there from
 * the first frame as what it does, one that appears during the shot as the shot's event ("Then, impossibly, ...").
 */
function actionLines(spec: ResolvedSpec, action: string, fast: boolean): Line[] {
  const impact = fast ? impactLine(spec) : undefined;
  return [
    { text: action },
    ...(spec.actionLater && !action.toLowerCase().includes(trim(spec.actionLater).toLowerCase()) ? [{ text: `Then ${trim(spec.actionLater).replace(/^then\s+/i, "")}` }] : []),
    ...(spec.surreal ?? []).map((s) => ({ text: surrealPlain(s) })),
    ...(spec.actionEnd ? [{ text: `It ends with ${trim(spec.actionEnd).replace(/^./, (c) => c.toLowerCase())}` }] : []),
    ...(impact ? [{ text: impact }] : []),
  ];
}

/** Background movement: one environment motion plus what the plan says the place's people do. */
function backgroundLines(spec: ResolvedSpec): Line[] {
  const crowd = crowdLine(spec, true);
  return [
    { text: `${spec.people || spec.subjects.length ? "Behind them" : "In the scene"}, ${environmentMotions(spec)[0]!}`, optional: true },
    ...(crowd ? [{ text: crowd }] : spec.place?.life ? [{ text: cap(lifeMotion(spec.place.life)), optional: true }] : []),
    ...(spec.place?.extras?.length ? [{ text: extrasMotion(spec.place.extras), optional: true }] : []),
  ];
}

/** What the plan holds steady: held props, eye line, in-picture writing, the light's change. */
function holdLines(spec: ResolvedSpec): Line[] {
  const text = plannedTextMotion(spec.text);
  return [
    ...(spec.held ?? []).map((o) => ({ text: `The ${o} stays in the hand that holds it` })),
    ...(spec.people && !spec.cameraLook ? [{ text: `Their eyes stay on ${trim(spec.eyeLine ?? "the action in front of them")}, never on the camera` }] : []),
    ...(text ? [{ text }] : []),
    ...(spec.lightChange ? [{ text: `The light changes only gently: ${trim(spec.lightChange)}` }] : []),
  ];
}

/** Sentences out: fast shots lose the slow words (never the user's camera words), optional lines go past the budget. */
function finish(lines: Line[], fast: boolean, max: number): string {
  const render = (ls: Line[]) => filterTriggers(ls
    .map((l) => (fast && !l.verbatim ? stripSlowWords(trim(l.text)) : trim(l.text)))
    .filter(Boolean).map((t) => `${cap(t)}.`).join(" "));
  let kept = lines;
  let out = render(kept);
  // drop the optional lines from the end until the prompt fits (the action, camera and locks always stay)
  for (let i = kept.length - 1; out.length > max && i >= 0; i--) {
    if (!kept[i]!.optional) continue;
    kept = kept.filter((_, j) => j !== i);
    out = render(kept);
  }
  return out;
}

export interface ShapeExtras {
  /** the node's editable motion prompt (it wins over the spec's action, as on Wan / Veo) */
  action?: string;
}

/**
 * Kling 3 image-to-video: subject + movement, background + movement, one camera move, the pace; plus the negative
 * prompt (Kling's default terms + the spec's negatives + eye contact + "slow motion" on fast action shots).
 */
export function compileKlingPrompt(spec: ResolvedSpec, x: ShapeExtras = {}): { prompt: string; negative: string } {
  const fast = fastActionShot(spec);
  const action = trim(x.action ?? spec.action);
  const lines: Line[] = [
    ...worldSwapMotion(spec).map((t) => ({ text: t })),
    ...actionLines(spec, action, fast),
    ...backgroundLines(spec),
    cameraWords(spec, KLING_MOVE, fast),
    ...holdLines(spec),
    ...(spec.mood ? [{ text: `Mood: ${trim(spec.mood)}`, optional: true }] : []),
    { text: KLING_PACE[fast ? "fast" : spec.intensity ?? "calm"] },
  ];
  const negative = [...KLING_BASE_NEGATIVE, ...negativesOf(spec).map(trim), ...(spec.people && !spec.cameraLook ? ["eye contact with the camera"] : []), ...(fast ? ["slow motion"] : [])];
  return { prompt: finish(lines, fast, KLING_PROMPT_SOFT_MAX), negative: [...new Set(negative.filter(Boolean))].join(", ") };
}

/** A reference image's role for the Seedance legend (the keyframe, sent last, is the planned first frame). */
export interface SeedanceRef { kind: string; name: string }

/** The @ImageN role sentences ("@Image1 is the hero product." style, fal Seedance guide); generic when roles are unknown. */
export function seedanceReferenceLegend(images: number, refs?: SeedanceRef[], counts: { videos?: number; audios?: number; chained?: boolean; speech?: boolean } = {}): string {
  const lines: string[] = [];
  // GAPS #2: with a chained frame, the previous shot's last instant sits just before the keyframe (both made the cap)
  const chained = !!counts.chained && images >= 2;
  const own = chained ? images - 2 : images - 1; // the people / products / places images before them
  if (refs && refs.length === own && own >= 0) {
    refs.forEach((r, i) => {
      const n = `@Image${i + 1}`;
      const name = trim(r.name);
      lines.push(r.kind === "person" ? `${n} is ${name}: keep this person's face, hair, build and clothes exactly.`
        : r.kind === "product" ? `${n} is the product (${name}): keep its exact shape, colours and printed label.`
        : r.kind === "place" ? `${n} is the place (${name}): set the scene there, with its layout and light.`
        : `${n} is the ${r.kind} (${name}): keep its exact look.`);
    });
  } else if (own === 1) lines.push("@Image1 shows the people, products and places in this shot: keep faces, clothes and products exactly as shown.");
  else if (own > 1) lines.push(`@Image1 to @Image${own} show the people, products and places in this shot: keep faces, clothes and products exactly as shown.`);
  if (chained) lines.push(`@Image${images - 1} is the last instant of the previous shot: this shot continues that moment in the same place, with the same people, clothes and light.`);
  const labelled = !!refs && refs.length === own;
  if (images === 1) lines.push(labelled ? "@Image1 is this shot's planned first frame: start from its framing, positions and light." : "@Image1 is this shot's planned first frame: match its people, clothes, products, place and framing.");
  else if (images > 1) lines.push(`@Image${images} is this shot's planned first frame: ${labelled ? "start from its framing, positions and light" : "match its framing and light"}.`);
  const v = counts.videos ?? 0, a = counts.audios ?? 0;
  if (v) lines.push(`@Video1${v > 1 ? ` to @Video${v}` : ""}: follow the motion and performance shown.`);
  if (a) lines.push(counts.speech ? `@Audio1${a > 1 ? ` to @Audio${a}` : ""}: the line the person speaks in this shot; time the mouth and gestures to it.` : `@Audio1${a > 1 ? ` to @Audio${a}` : ""}: use this voice and sound.`);
  return lines.join(" ");
}

const ANGLE: Record<ResolvedSpec["angle"], string> = { eye_level: "at eye level", low: "from a low angle looking up", high: "from a high angle looking down", overhead: "from overhead" };

/**
 * Seedance 2.0: image-to-video = the motion only (subject + action, camera, background, pace, sound); reference-to-video
 * (`reference: true`) also writes the frame, the people's clothes, the place and its light, and the spec's negatives as
 * one inline constraint (there is no negative field). `audio`: Seedance makes the clip's sound (no music asked for).
 */
export function compileSeedancePrompt(spec: ResolvedSpec, x: ShapeExtras & { reference?: boolean; audio?: boolean } = {}): string {
  const fast = fastActionShot(spec);
  const action = trim(x.action ?? spec.action);
  const subject = who(spec);
  const neg = negativesOf(spec).map((n) => trim(n).replace(/^(a|an|the|any)\s+/i, "")).filter(Boolean);
  const scene: Line[] = x.reference ? [
    { text: `${cap(SIZE_WORDS[spec.size].replace(/ \(.*\)$/, ""))} ${ANGLE[spec.angle]}${subject ? `, on ${subject}` : ""}` },
    ...(spec.framingText ? [{ text: `Framing: ${trim(spec.framingText)}` }] : []),
    ...spec.wardrobe.map((w) => ({ text: `${w.name} wears ${trim(w.outfit)}${w.state ? `, ${trim(w.state)}` : ""}` })),
    ...(spec.place ? [{ text: `The place: ${spec.place.name}, ${trim(spec.place.description)}` }] : []),
    ...(spec.light ? [{ text: `Light: ${trim(spec.light)}` }] : []),
    ...(spec.era ? [{ text: eraLine(spec.era), optional: true }] : []),
  ] : [];
  const lines: Line[] = [
    ...worldSwapMotion(spec).map((t) => ({ text: t })),
    ...actionLines(spec, action, fast),
    cameraWords(spec, SEEDANCE_MOVE, fast),
    ...scene,
    ...backgroundLines(spec),
    ...holdLines(spec),
    ...(spec.mood ? [{ text: `Mood: ${trim(spec.mood)}`, optional: true }] : []),
    { text: SEEDANCE_PACE[fast ? "fast" : spec.intensity ?? "calm"] },
    ...(x.reference && neg.length ? [{ text: `No ${listOr(neg)} in the frame` }] : []),
    ...(x.audio ? [{ text: SEEDANCE_SOUND_LINE }] : []),
  ];
  return finish(lines, fast, SEEDANCE_PROMPT_SOFT_MAX);
}

/**
 * MiniMax H3 Max / Turbo (docs/H3_ROUTE.md; fal guide https://fal.ai/learn/tools/how-to-use-minimax-h3-max, read
 * 2026-11-29; UNVERIFIED against a real render). The guide's pattern: subject and action first ("a specific noun and a
 * specific verb survive to the render"), then camera, then light / look, then a "Sound:" line (H3 always makes sound:
 * there is no audio switch, so the line asks for scene sound only). Image-to-video: describe the motion, then name what
 * stays unchanged "exactly as in the still". Reference-to-video: each file named by modality and position ("Image 1 is
 * ...") and kept "consistent with their reference images"; the keyframe is sent as the first frame (image_url), so the
 * look is locked there too. No negative field: exclusions inline, as on Seedance.
 */
export const H3_SOUND_LINE = "Sound: only the natural sounds of the scene; no music, no voiceover, no on-screen text";
export const H3_PROMPT_SOFT_MAX = 1200;
export function compileH3Prompt(spec: ResolvedSpec, x: ShapeExtras & { reference?: boolean } = {}): string {
  const fast = fastActionShot(spec);
  const action = trim(x.action ?? spec.action);
  const subject = who(spec);
  const neg = negativesOf(spec).map((n) => trim(n).replace(/^(a|an|the|any)\s+/i, "")).filter(Boolean);
  const keep = x.reference
    ? `Keep ${subject || "every person and product"} consistent with their reference images, and the framing and light as in the first frame`
    : `Keep the framing, the light${subject ? `, ${subject}'s look` : ""} and the place exactly as they are in the still`;
  const lines: Line[] = [
    ...worldSwapMotion(spec).map((t) => ({ text: t })),
    ...actionLines(spec, action, fast),
    cameraWords(spec, SEEDANCE_MOVE, fast),
    ...(x.reference && spec.light ? [{ text: `Light: ${trim(spec.light)}`, optional: true }] : []),
    ...backgroundLines(spec),
    ...holdLines(spec),
    { text: keep },
    ...(spec.mood ? [{ text: `Mood: ${trim(spec.mood)}`, optional: true }] : []),
    { text: SEEDANCE_PACE[fast ? "fast" : spec.intensity ?? "calm"] },
    ...(neg.length ? [{ text: `No ${listOr(neg)} in the frame` }] : []),
    { text: H3_SOUND_LINE },
  ];
  return finish(lines, fast, H3_PROMPT_SOFT_MAX);
}

/** The H3 reference legend ("Image 1 is Mira: ..."), for reference_image_urls in send order; the keyframe is the first frame. */
export function h3ReferenceLegend(images: number, refs?: SeedanceRef[], counts: { videos?: number; chained?: boolean } = {}): string {
  const lines: string[] = [];
  const chained = !!counts.chained && images >= 1;
  const own = chained ? images - 1 : images;
  if (refs && refs.length === own) {
    refs.forEach((r, i) => {
      const n = `Image ${i + 1}`;
      const name = trim(r.name);
      lines.push(r.kind === "person" ? `${n} is ${name}: keep this person's face, hair, build and clothes exactly.`
        : r.kind === "product" ? `${n} is the product (${name}): keep its exact shape, colours and printed label.`
        : r.kind === "place" ? `${n} is the place (${name}): keep its layout and light.`
        : `${n} is the ${r.kind} (${name}): keep its exact look.`);
    });
  } else if (own === 1) lines.push("Image 1 shows the people, products and places in this shot: keep them exactly as shown.");
  else if (own > 1) lines.push(`Image 1 to Image ${own} show the people, products and places in this shot: keep them exactly as shown.`);
  if (chained) lines.push(`Image ${images} is the last instant of the previous shot: this shot continues that moment in the same place.`);
  const v = counts.videos ?? 0;
  if (v) lines.push(`Video 1${v > 1 ? ` to Video ${v}` : ""}: follow the motion and performance shown.`);
  lines.push("The first frame is this shot's planned opening view: start exactly from it.");
  return lines.join(" ");
}

/** A full v2 resolved spec (stored on the node by the planner); partial or older objects keep the worker's prompt. */
export function shapeableSpec(spec: unknown): spec is ResolvedSpec {
  const s = spec as Partial<ResolvedSpec> | undefined;
  return !!s && s.v === 2 && typeof s.action === "string" && Array.isArray(s.wardrobe) && Array.isArray(s.subjects) && Array.isArray(s.negatives) && typeof s.move === "string";
}
