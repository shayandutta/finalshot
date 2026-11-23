import { FACES_CAMERA, MAX_SHOTS, placeKinds, type Shot, type ShotList } from "./shotList";
import { isAnchorLocked, scriptedMove, TURN_AROUND, type CameraPreset } from "./shotSpec";

/**
 * Part C (script fidelity, Shayan 2026-11-22): Script mode PARSES the user's script and never rewrites it.
 * The Lantern film lost its script twice: the screenwriter stage folded 5 scenes into 1 (its requirement said
 * "1 scene" for a 20 s film), then the planner merged 4 places into one location, added a filler shot and replaced
 * the user's paragraphs (views, sizes, poses, light) with its own short prompts.
 *
 * Here code, not the LLM, reads the script: its scenes (place, order, duration if given, verbatim text, the views
 * and shot sizes the user chose). The planner only maps shots onto those scenes ("scene" on every shot);
 * checkScriptFidelity fails a plan that merges places, reorders, drops a scene, adds an unscripted shot or
 * contradicts a scripted view/size, and applyScript copies the script's own words and choices onto the shots.
 */

type Facing = Shot["facing"];
type Camera = Shot["camera"];
type Angle = Shot["angle"];

/**
 * What the script fixes for one shot: its verbatim text and the view, size and angle it names (if any); D9: the camera
 * move(s) it names (Part 8 presets) and a speed change ("speed ramp", "slow motion").
 */
export interface ScriptPart { text: string; facing?: Facing; camera?: Camera; angle?: Angle; move?: CameraPreset; move2?: CameraPreset; speed?: number; transition?: ScriptedTransition }

/**
 * Portal film (item 5): a scripted world swap / turn reveal. at "start" = the part OPENS on the change ("Suddenly, the
 * background changes to ..."): the previous shot hands over with it; at "end" = this shot hands over to the next one.
 */
export interface ScriptedTransition { kind: "world_swap" | "turn_reveal"; at: "start" | "end" }
/** "the background suddenly changes", "the world transforms around her", "everything around them changes" ... */
const WORLD_CHANGE = new RegExp([
  // the background / world / surroundings (around her) suddenly changes, transforms, becomes ...
  String.raw`\b(?:the\s+)?(?:background|world|surroundings|setting)(?:\s+(?:around|behind)\s+(?:her|him|them|us|it))?\s+(?:suddenly\s+|slowly\s+|smoothly\s+|instantly\s+|gradually\s+|seamlessly\s+)?(?:changes?|changed|transforms?|transformed|shifts?|morphs?|melts?|dissolves?|becomes?|turns?\s+into)\b`,
  // everything (around them) / the scene changes, transforms ...
  String.raw`\b(?:everything(?:\s+(?:around|behind)\s+(?:her|him|them|us|it))?|the\s+scene)\s+(?:suddenly\s+|slowly\s+|smoothly\s+|instantly\s+|gradually\s+|seamlessly\s+)?(?:changes?|changed|transforms?|transformed|shifts?|morphs?|dissolves?)\b`,
  // around her, the world changes
  String.raw`\b(?:around|behind)\s+(?:her|him|them),?\s+the\s+(?:world|background|scene)\s+(?:suddenly\s+)?(?:changes?|transforms?|shifts?|morphs?)\b`,
].join("|"), "i");
/** The first sentence of a text (a "start" phrase sits there). */
const firstSentence = (t: string) => (t.split(/(?<=[.!?])\s/)[0] ?? t);
/**
 * The portal-film transition a script part names. A turn around ("she turns around and ...") = this shot ends on the
 * turn (turn_reveal at "end"); a world change in the part's first sentence = it opens on the change (world_swap at
 * "start", the previous shot hands over); a world change later in the part = this shot hands over (at "end"). Pure.
 */
export function scriptedTransition(text: string): ScriptedTransition | undefined {
  if (TURN_AROUND.test(text)) return { kind: "turn_reveal", at: "end" };
  if (!WORLD_CHANGE.test(text)) return undefined;
  return { kind: "world_swap", at: WORLD_CHANGE.test(firstSentence(text)) ? "start" : "end" };
}

export interface ScriptScene {
  index: number; // 1-based, the script's order
  heading: string; // "EXT. SALT FLAT - BLUE DUSK" ("" when the scene has none)
  place: string; // "salt flat" (lower case; "" when the script names none)
  time?: string; // "blue dusk"
  durationSec?: number; // only when the script gives one ("(4s)", "4 seconds")
  text: string; // the scene's own words after its heading, verbatim
  // the scene split at its own cut markers ("Suddenly, ..."): a scene may get one shot per part, never more
  parts: ScriptPart[];
}

const SLUG = /^\s*(?:\d+[.)]\s*)?((?:INT\.?\s*\/\s*EXT|EXT\.?\s*\/\s*INT|I\/E|INT|EXT)\.?)\s+([^\n]*?)(?:\s+[-–—]\s+([^\n.]*?))?\s*(?:\.(?=\s|$)|$)/im;
const SCENE_LABEL = /^\s*(?:scene|shot)\s*(\d+)\s*[:.)-]\s*/i;
const DURATION = /\(\s*(\d{1,2})\s*(?:s|sec|secs|seconds?)\s*\)|\b(\d{1,2})\s*(?:-\s*)?(?:seconds?|secs?)\b/i;
/** Where a scene's text marks a new moment the script wants cut to (a scene may get one more shot per marker). */
const CUT_MARKER = /(?:^|(?<=[.!?]\s))(?:Suddenly\b|Then\b|CUT TO\b|INSERT\b|CLOSE ON\b|ANGLE ON\b|Moments later\b|Later\b|Meanwhile\b)/g;

/** Splits on scene headings (INT./EXT.) when the script has them, else "Scene 1:" labels, else blank lines. */
function blocks(script: string): string[] {
  const lines = script.replace(/\r\n?/g, "\n").split("\n");
  const isHead = (l: string) => SLUG.test(l) && /^\s*(?:\d+[.)]\s*)?(?:INT|EXT|I\/E)\b/i.test(l);
  const isLabel = (l: string) => SCENE_LABEL.test(l);
  const split = (starts: (l: string) => boolean) => {
    const out: string[] = [];
    for (const l of lines) {
      if (starts(l) || !out.length) out.push(l);
      else out[out.length - 1] += `\n${l}`;
    }
    return out.map((b) => b.trim()).filter(Boolean);
  };
  if (lines.filter(isHead).length >= 1) return split(isHead);
  if (lines.filter(isLabel).length >= 2) return split(isLabel);
  return script.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
}

/** The view, shot size and angle the script's own words name (first named wins). */
export function scriptedView(text: string): Omit<ScriptPart, "text"> {
  const first = <T>(table: [RegExp, T][]): T | undefined => {
    let best: { at: number; v: T } | undefined;
    for (const [re, v] of table) { const m = re.exec(text); if (m && (!best || m.index < best.at)) best = { at: m.index, v }; }
    return best?.v;
  };
  const facing = first<Facing>([
    [/\b(?:seen )?from behind\b|\bback to (?:the )?camera\b|\bfacing away\b|\brear view\b|\bback view\b/i, "away"],
    [/\b(?:seen )?from the side\b|\bside(?:-on)? view\b|\bin profile\b|\bprofile view\b|\bside profile\b|\bthree-quarter view\b/i, "side"],
    [/\b(?:faces|facing|looks? (?:into|at)|towards?) (?:the )?(?:camera|lens)\b/i, "camera"],
  ]);
  const camera = first<Camera>([
    [/\bover[- ]the[- ]shoulder\b|\bover[- ]shoulder\b/i, "over_shoulder"],
    [/\b(?:extreme )?close[- ]?ups?\b|\bclose shot\b|\bclose on\b/i, "close"],
    [/\bmedium(?:[- ](?:wide|close|side|front|back|long))?[- ](?:shot|view|frame)\b|\bmid[- ]shot\b/i, "medium"],
    [/\b(?:extreme )?wide[- ](?:shot|view|angle|frame)\b|\blong shot\b|\bestablishing shot\b|\bsmall in the frame\b/i, "wide"],
  ]);
  const angle = first<Angle>([
    [/\blow[- ]angle\b|\bfrom below\b|\bworm'?s[- ]eye\b/i, "low"],
    [/\bhigh[- ]angle\b|\bfrom above\b/i, "high"],
    [/\boverhead\b|\btop[- ]down\b|\bbird'?s[- ]eye\b/i, "overhead"],
    [/\beye[- ]level\b/i, "eye_level"],
  ]);
  const transition = scriptedTransition(text);
  return { ...(facing ? { facing } : {}), ...(camera ? { camera } : {}), ...(angle ? { angle } : {}), ...scriptedMove(text), ...(transition ? { transition } : {}) };
}

function partsOf(text: string): ScriptPart[] {
  const cuts = [...text.matchAll(CUT_MARKER)].map((m) => m.index!).filter((i) => i > 0);
  const bounds = [0, ...cuts, text.length];
  const pieces = bounds.slice(0, -1).map((b, i) => text.slice(b, bounds[i + 1]).trim()).filter(Boolean);
  return pieces.map((p) => ({ text: p, ...scriptedView(p) }));
}

/** The user's script, read by code: scenes in order, each with its place, duration and verbatim text. */
export function parseScript(script: string): ScriptScene[] {
  return blocks(script).slice(0, MAX_SHOTS).map((block, i) => {
    let body = block.replace(SCENE_LABEL, "");
    const slug = SLUG.exec(body);
    let heading = "", place = "", time: string | undefined;
    if (slug && slug.index === 0 && /^\s*(?:\d+[.)]\s*)?(?:INT|EXT|I\/E)\b/i.test(body)) {
      heading = slug[0].trim().replace(/\.$/, "");
      place = slug[2]!.replace(DURATION, "").trim().toLowerCase();
      time = slug[3]?.replace(DURATION, "").trim().toLowerCase() || undefined;
      body = body.slice(slug[0].length).trim();
    }
    const d = DURATION.exec(heading) ?? DURATION.exec(body.split(/(?<=[.!?])\s/)[0] ?? "");
    const durationSec = d ? Number(d[1] ?? d[2]) : undefined;
    return { index: i + 1, heading, place, ...(time ? { time } : {}), ...(durationSec ? { durationSec } : {}), text: body, parts: partsOf(body) };
  });
}

/** Shot count a script allows: one per scene, plus one per cut marker the script itself wrote. */
export function scriptShotRange(scenes: ScriptScene[]): { min: number; max: number } {
  return { min: scenes.length, max: Math.min(MAX_SHOTS, scenes.reduce((n, s) => n + s.parts.length, 0)) };
}

const ordered = (list: Pick<ShotList, "shots">) => [...list.shots].sort((a, b) => a.order - b.order);
const words = (t: string) => new Set(t.toLowerCase().match(/[a-z]{3,}/g) ?? []);
const STOP = new Set(["the", "and", "exterior", "interior", "ext", "int", "outside", "inside", "small", "old", "high", "vast"]);
/** Does a location describe this scene's place? Same kind of place (placeKinds), or the place's own words in its name. */
function locationFits(loc: { name: string; description: string }, place: string): boolean {
  if (!place) return true;
  const kinds = placeKinds(place);
  const here = new Set(placeKinds(`${loc.name} ${loc.description}`));
  if (kinds.length) return kinds.some((k) => here.has(k));
  const want = [...words(place)].filter((w) => !STOP.has(w));
  const have = words(`${loc.name} ${loc.description}`);
  return !want.length || want.some((w) => have.has(w));
}

/**
 * Repair-loop check for Script mode (planner fills "scene" on every shot). durations: true after code assigned
 * lengths, when a scripted scene duration must be met exactly.
 */
export function checkScriptFidelity(scenes: ScriptScene[], list: Pick<ShotList, "shots" | "locations">, opts: { durations?: boolean } = {}): string[] {
  if (!scenes.length) return [];
  const errors: string[] = [];
  const shots = ordered(list);
  const n = scenes.length;
  for (const s of shots) {
    if (s.scene === undefined) errors.push(`shot ${s.id} has no "scene": set it to the number (1 to ${n}) of the script scene it films`);
    else if (s.scene < 1 || s.scene > n) errors.push(`shot ${s.id} has "scene": ${s.scene} but the script has scenes 1 to ${n}: every shot films one of the script's scenes, never anything the script does not have`);
  }
  if (errors.length) return errors;
  // order: the script's order, never reordered
  for (let i = 1; i < shots.length; i++) {
    if (shots[i]!.scene! < shots[i - 1]!.scene!) errors.push(`shot ${shots[i]!.id} (scene ${shots[i]!.scene}) comes after shot ${shots[i - 1]!.id} (scene ${shots[i - 1]!.scene}); keep the script's order: shots follow scenes 1 to ${n} in order`);
  }
  const byScene = new Map(scenes.map((sc) => [sc.index, shots.filter((s) => s.scene === sc.index)]));
  for (const sc of scenes) {
    const mine = byScene.get(sc.index)!;
    const label = `scene ${sc.index}${sc.heading ? ` (${sc.heading})` : ""}`;
    if (!mine.length) { errors.push(`${label} has no shot: every scene of the script gets its own shot; never drop or merge a scene`); continue; }
    if (mine.length > sc.parts.length) errors.push(`${label} has ${mine.length} shots but the script gives it ${sc.parts.length === 1 ? "one moment" : `${sc.parts.length} moments`}: plan ${sc.parts.length} shot${sc.parts.length > 1 ? "s" : ""} for it, never a filler shot the script does not write`);
    // place: each scene's place is its own location (portal film: the shot after a world swap / turn reveal is in
    // the NEW world the script names, so it may have another location)
    for (const s of mine) {
      const loc = list.locations.find((l) => l.id === s.locationId);
      if (!loc) { errors.push(`shot ${s.id} films ${label} but has no location: give it the location of "${sc.place || "this scene's place"}"`); continue; }
      const swapped = isAnchorLocked(shots[shots.indexOf(s) - 1]?.spec?.transitionOut);
      if (!swapped && !locationFits(loc, sc.place)) errors.push(`shot ${s.id} films ${label} but its location ${loc.id} "${loc.name}" is not ${sc.place}: give that scene its own location for ${sc.place}`);
    }
    // the user's own views and sizes: a scripted choice is never overridden
    partsFor(sc, mine.length).forEach((p, k) => {
      const s = mine[k]!;
      if (p.facing && s.facing !== p.facing) errors.push(`shot ${s.id}: the script says "${quote(p.text, p.facing)}" so "facing" is "${p.facing}" (got "${s.facing}"); keep the script's view`);
      if (p.camera && s.camera !== p.camera) errors.push(`shot ${s.id}: the script's shot size is ${p.camera} so "camera" is "${p.camera}" (got "${s.camera}"); keep the script's size`);
      if (p.angle && s.angle !== p.angle) errors.push(`shot ${s.id}: the script's angle is ${p.angle} so "angle" is "${p.angle}" (got "${s.angle}"); keep the script's angle`);
    });
    if (opts.durations && sc.durationSec) {
      const got = mine.reduce((t, s) => t + s.durationSec, 0);
      if (got !== sc.durationSec) errors.push(`${label} runs ${got}s but the script gives it ${sc.durationSec}s`);
    }
  }
  // places: two different places of the script never share a location (one location per place)
  const placeOf = new Map<string, string>();
  for (const s of shots) {
    const sc = scenes[s.scene! - 1]!;
    if (!s.locationId || !sc.place) continue;
    const other = placeOf.get(s.locationId);
    if (other !== undefined && other !== sc.place) errors.push(`location ${s.locationId} is used for both "${other}" and "${sc.place}": these are different places in the script; give each place its own location`);
    else placeOf.set(s.locationId, sc.place);
  }
  return [...new Set(errors)];
}

function quote(text: string, facing: Facing): string {
  const re = facing === "away" ? /[^.,;]*(?:from behind|back to (?:the )?camera|facing away|rear view|back view)[^.,;]*/i
    : facing === "side" ? /[^.,;]*(?:from the side|side(?:-on)? view|in profile|profile view|side profile|three-quarter view)[^.,;]*/i
    : /[^.,;]*(?:camera|lens)[^.,;]*/i;
  return (re.exec(text)?.[0] ?? text).trim().slice(0, 80);
}

/** The script's parts for a scene filmed in k shots: one part per shot; fewer shots than parts = the rest join the last. */
export function partsFor(sc: ScriptScene, k: number): ScriptPart[] {
  if (k >= sc.parts.length) return sc.parts;
  const head = sc.parts.slice(0, k - 1);
  const rest = sc.parts.slice(k - 1);
  const text = rest.map((p) => p.text).join(" ");
  return [...head, { text, ...scriptedView(text) }];
}

/**
 * Code applies the script to the plan (after the repair loop): every shot carries its scene's own words verbatim
 * ("scriptText", the keyframe prompt's source), the views/sizes/angles the script names, and the scene's
 * scripted duration (split over its shots) when it has one. Shots without a scene are left as they are.
 */
/**
 * Script mode: the user's script decides framing and camera, so the planner's variety rules (composition, pose,
 * background "follow each other in the same place") and the world-swap locked-camera rule never send a scripted plan
 * back for repair (2026-11-23 THE DOOR: these contradicted the script and each other, the plan could not converge).
 */
export function scriptModeWaivers(errors: string[]): string[] {
  return errors.filter((e) => !/follow each other in the same place|so the anchor stays in place|name the object the camera pushes into|describes ongoing action/.test(e));
}

/** The planner sometimes drops "scene" on a repair: with one shot per scene, code fills it from the order (no repair round). */
export function fillMissingScenes<T extends Pick<ShotList, "shots">>(list: T, scenes: ScriptScene[]): T {
  if (!scenes.length || list.shots.every((s) => s.scene)) return list;
  if (list.shots.length !== scenes.length) return list;
  const ordered = [...list.shots].sort((a, b) => a.order - b.order);
  const byId = new Map(ordered.map((s, i) => [s.id, scenes[i]!.index]));
  return { ...list, shots: list.shots.map((s) => (s.scene ? s : { ...s, scene: byId.get(s.id) })) };
}

export function applyScript<T extends Pick<ShotList, "shots">>(list: T, scenes: ScriptScene[]): T {
  if (!scenes.length) return list;
  list = fillMissingScenes(list, scenes);
  // a medium/close shot facing the lens that the script didn't set: three-quarter by code (no repair round)
  list = { ...list, shots: list.shots.map((s) => {
    const near = s.camera === "medium" || s.camera === "close";
    const scripted = scenes.find((sc) => sc.index === s.scene)?.parts.some((p) => p.facing);
    if (!near || scripted || !s.characterIds?.length || !(s.facing === "camera" || FACES_CAMERA.test(s.firstFrame ?? ""))) return s;
    const g = new RegExp(FACES_CAMERA.source, "gi");
    return { ...s, facing: "side" as Shot["facing"], firstFrame: (s.firstFrame ?? "").replace(g, "in three-quarter view") };
  }) };
  const shots = ordered(list);
  const next = new Map<string, Shot>();
  for (const sc of scenes) {
    const mine = shots.filter((s) => s.scene === sc.index);
    const parts = partsFor(sc, mine.length);
    const split = sc.durationSec ? spread(sc.durationSec, mine.length) : [];
    mine.forEach((s, k) => {
      // more shots on a scene than it has parts: the extra shots keep the scene's last part (the fidelity check reports
      // the extra shot; this must never throw inside the planner's check: 2026-11-23 crash)
      const p = parts[k] ?? parts[parts.length - 1] ?? { text: sc.text };
      next.set(s.id, { ...s, scriptText: p.text, ...(p.facing ? { facing: p.facing } : {}), ...(p.camera ? { camera: p.camera } : {}), ...(p.angle ? { angle: p.angle } : {}), ...(split.length ? { durationSec: split[k]! } : {}), ...scriptedSpec(s, p) });
    });
  }
  return withScriptedTransitions({ ...list, shots: list.shots.map((s) => next.get(s.id) ?? s) }, scenes);
}

/**
 * Portal film (item 5): the scripted world swaps / turn reveals go onto the right shot's spec.transitionOut: a part that
 * opens on the change -> the shot before it; a part that ends on it (or turns around) -> this shot. Only when there is
 * a next shot, and never over a transition the user set on the card. Pure.
 */
function withScriptedTransitions<T extends Pick<ShotList, "shots">>(list: T, scenes: ScriptScene[]): T {
  const shots = ordered(list);
  const set = new Map<string, ScriptedTransition["kind"]>();
  for (const sc of scenes) {
    const mine = shots.filter((s) => s.scene === sc.index);
    partsFor(sc, mine.length).forEach((p, k) => {
      const s = mine[k];
      if (!s || !p.transition) return;
      const i = shots.indexOf(s);
      const target = p.transition.at === "start" ? shots[i - 1] : shots[i + 1] ? s : undefined;
      if (target) set.set(target.id, p.transition.kind);
    });
  }
  if (!set.size) return list;
  return {
    ...list,
    shots: list.shots.map((s) => {
      const kind = set.get(s.id);
      if (!kind || s.spec?.userFields?.includes("transitionOut")) return s;
      return { ...s, spec: { ...(s.spec ?? {}), transitionOut: kind } };
    }),
  };
}

/**
 * D9: the scripted camera move(s) and speed go onto the shot's spec (a field the user edited on the card keeps the
 * user's value). A named move replaces the planner's move and move2; nothing named leaves the spec as it is.
 */
function scriptedSpec(s: Shot, p: ScriptPart): Partial<Shot> {
  if (!p.move && p.speed === undefined) return {};
  const spec = { ...(s.spec ?? {}) };
  const user = new Set(spec.userFields ?? []);
  if (p.move && !user.has("move")) {
    spec.move = p.move;
    if (!user.has("move2")) { if (p.move2) spec.move2 = p.move2; else delete spec.move2; }
  }
  if (p.speed !== undefined && !user.has("speed")) spec.speed = p.speed;
  return { spec };
}

const spread = (total: number, k: number) => Array.from({ length: k }, (_, i) => Math.floor(total / k) + (i < total % k ? 1 : 0));

/** True when the script gives every scene a length: the film's length is then the script's, not the picker's. */
export function scriptedSeconds(scenes: ScriptScene[]): number | undefined {
  return scenes.length && scenes.every((s) => s.durationSec) ? scenes.reduce((t, s) => t + s.durationSec!, 0) : undefined;
}
