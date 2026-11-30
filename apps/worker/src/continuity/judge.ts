import { z } from "zod";
import { CLIP_CHECK_SYSTEM, clipCheckPrompt, CONTINUITY_PAIR_SYSTEM, CONTINUITY_SYSTEM, continuityPairPrompt, continuityPrompt, COUNT_SYSTEM, countPrompt, CUT_SYSTEM, cutPrompt, FILM_SYSTEM, filmPrompt, PICK_SYSTEM, pickPrompt, type LlmClient } from "@frameloop/llm";
import { applyClipCheck, BodyCountReplySchema, checkClipReply, checkContinuityReply, ClipReplySchema, ContinuityReplySchema, CutReplySchema, cutVerdict, filmProblems, FilmReplySchema, scoreShot, type BodyCountReply, type ClipPlan, type ClipResult, type ContinuityReply, type CutVerdict, type FilmReply, type ShotVerdict } from "@frameloop/shared";

export interface JudgeInput {
  /** gaze vote: the Nth independent read (2, 3): one prompt line, so each read has its own cache key */
  vote?: number;
  frames: Buffer[]; // four frames of the shot (JUDGE_FRAMES)
  sheets: Buffer[]; // character sheet image(s)
  location?: Buffer;
  characters: string[]; // character descriptions, same order as sheets
  locationText?: string;
  action: string;
  otherShots?: Buffer[]; // keyframes of other shots in the same film (max 2): outfit/look must match across shots
  projectId?: string; // for LLM budget + logging; evals leave it empty
  shotPlan?: string; // keyframes: the planned first frame -> camera size + action checks
  plannedPeople?: number; // peopleCount check
  interior?: boolean; // the place is planned indoors / outdoors
  accessories?: string[]; // "Name: item" to check one by one
  model?: string; // judge with this model only (golden runs pin their judge)
  previousShot?: Buffer; // keyframes: the previous shot in the same place (framing check)
  emotion?: string; // the user's emotion words the face must show
  surface?: string; // what the place/surface must be
  place?: string; // location plates: the setting it must be, as ONE coherent place and terrain
  placeTruth?: string; // Part A2: this shot's own place (hard)
  composition?: boolean; // Part A4: describe the composition
  lightTruth?: string; // Part A3: this shot's planned time and light (hard)
  lens?: boolean; // close/medium shots of people: wide-angle distortion / low-angle close face
  gaze?: string; // planned gaze (nobody looks into the camera unless asked)
  priorState?: string; // what earlier shots at this place left behind
  crowd?: boolean; // bystanders belong in the place
  surreal?: string[]; // E: declared surreal elements ("a humpback whale: floats in the sky above her (huge)"): allowed, checked present + lit
  extras?: string[]; // F: the place's ensemble extras (allowed, never the main people)
  reacts?: boolean; // batch 2: the background people react to the main person (turn heads, step aside): allowed
  life?: string; // A2: the place's everyday life ("pedestrians walking past, cars passing"): background people expected
  objects?: string[]; // hero objects the shot plans, one of each ("Red Door: ..."): the judge counts them
  animalsPlanned?: number; // v16: animals the plan has in this frame; the judge counts every animal it sees
  creatures?: string[]; // v16: people/animals planned once each: heads, bodies and legs counted
  backdrop?: boolean; // v16: reference sheets: plain background, nothing else in the frame
  clip?: ClipPlan & { fractions?: number[] }; // the frames come from ONE video clip: bodies checked over time (clipCheck)
  subjectScale?: boolean; // v18: the subject is planned small: measure its height (% of the frame)
  startState?: string; // v18: the first instant the keyframe must show (before the change)
  equipment?: boolean; // v18: no production equipment in frame (hard)
  heldObjects?: string[]; // v19: a hand visibly holds each (soft first try, hard after)
  wardrobeState?: string[]; // v19: "Name: hood up, glasses on" per person (soft first try, hard after)
  identityLock?: string[]; // v24 (B3): main people to compare with their character sheets (a different person = hard)
  anchorShot?: Buffer; // v25 (portal film): the keyframe this one was edited from (the shot before a world swap)
  anchorLock?: string; // v25: what keeps the anchor shot's position, size, pose and clothes (soft first try, hard after)
}

/**
 * v16 repair rule: a judge that was asked to count animals or bodies must answer them (a missing count would
 * pass the gate silently). Pure.
 */
export function missingCounts(input: Pick<JudgeInput, "animalsPlanned" | "creatures" | "subjectScale">, reply: Pick<ContinuityReply, "animals" | "creatures" | "subjectHeightPct">): string[] {
  const out: string[] = [];
  if (input.subjectScale && reply.subjectHeightPct === undefined) out.push(`"subjectHeightPct" is missing: the main subject's height as a % of the frame's height`);
  if (input.animalsPlanned !== undefined && reply.animals === undefined) out.push(`"animals" is missing: count every animal in the shot frame`);
  const want = input.creatures?.length ?? 0;
  if (want > 0 && (reply.creatures?.length ?? 0) < want) out.push(`"creatures" needs ${want} ${want === 1 ? "entry" : "entries"}, one per item in BODIES TO COUNT`);
  return out;
}

/** Frames sampled per shot: start, one third, two thirds, end. */
export const JUDGE_FRAMES = [0.02, 0.33, 0.66, 0.98];

/**
 * The continuity judge v2 (QUICKSTART_MASTERPLAN D6), shared by the worker and the evals:
 * one vision call per shot, all images in a fixed order the prompt explains
 * (references, keyframes of OTHER shots of the same film, then this shot's frames),
 * one strict verdict (medium + 0-10 per criterion) -> green / amber / red.
 */
/** The images of one judge request, in prompt order, and its prompt input. */
function judgeParts(input: JudgeInput) {
  const others = (input.otherShots ?? []).slice(0, 2);
  const images = [...input.sheets, ...(input.location ? [input.location] : []), ...others, ...(input.previousShot ? [input.previousShot] : []), ...(input.anchorShot ? [input.anchorShot] : []), ...input.frames];
  const prompt = {
    characters: input.characters.map((description) => ({ description })),
    location: input.location ? { description: input.locationText ?? "" } : undefined,
    action: input.action,
    frames: input.frames.length,
    otherShots: others.length,
    shotPlan: input.shotPlan,
    plannedPeople: input.plannedPeople,
    interior: input.interior,
    accessories: input.accessories,
    previousShot: !!input.previousShot,
    emotion: input.emotion,
    surface: input.surface,
    place: input.place,
    placeTruth: input.placeTruth,
    composition: input.composition,
    lightTruth: input.lightTruth,
    lens: input.lens,
    gaze: input.gaze,
    priorState: input.priorState,
    crowd: input.crowd,
    life: input.life,
    reacts: input.reacts,
    extras: input.extras,
    surreal: input.surreal,
    objects: input.objects,
    animalsPlanned: input.animalsPlanned,
    creatures: input.creatures,
    backdrop: input.backdrop,
    subjectScale: input.subjectScale,
    startState: input.startState,
    equipment: input.equipment,
    heldObjects: input.heldObjects,
    wardrobeState: input.wardrobeState,
    identityLock: input.identityLock,
    anchorShot: !!input.anchorShot,
    anchorLock: input.anchorLock,
  };
  return { images, prompt };
}

export async function judgeShot(llm: LlmClient, input: JudgeInput): Promise<ShotVerdict & { clip?: ClipResult }> {
  const { images, prompt } = judgeParts(input);
  const { value, model } = await llm.structured(ContinuityReplySchema, {
    purpose: "continuity",
    system: CONTINUITY_SYSTEM,
    prompt: continuityPrompt(prompt) + (input.vote ? `\n\nIndependent read ${input.vote} of ${GAZE_VOTES}: judge the image afresh.` : ""),
    images: images.map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
    check: (v) => [...checkContinuityReply(v), ...missingCounts(input, v)],
  });
  const verdict = { ...scoreShot(value, { photographic: true }), model }; // Q4 adds the look lock; photographic is the default
  return input.clip ? judgeClipOverTime(llm, input, input.clip, verdict) : verdict;
}

/**
 * A clip (item 4): a second call with ONLY its frames, no references and no plan names (flash-lite copied the
 * planned animal's name into every frame when the check rode in the continuity call). Code compares the frames.
 */
export async function judgeClipOverTime(llm: LlmClient, input: Pick<JudgeInput, "frames" | "projectId" | "model">, clip: NonNullable<JudgeInput["clip"]>, verdict: ShotVerdict): Promise<ShotVerdict & { clip: ClipResult }> {
  const frames = input.frames.length;
  const { value, model } = await llm.structured(ClipReplySchema, {
    purpose: "continuity",
    system: CLIP_CHECK_SYSTEM,
    prompt: clipCheckPrompt({ frames, ...(clip.fractions ? { fractions: clip.fractions } : {}) }),
    images: input.frames.map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
    check: (v) => checkClipReply(v, frames),
  });
  return applyClipCheck(verdict, value, { ...clip, frames }, model);
}

/** Judges whose eye-contact answer is a vote: flash-lite gave opposite gaze answers on the same image at
 *  temperature 0 (2026-11-22: Red Door sh7 caught 1/2 runs). MediaPipe iris landmarks did not separate the
 *  regression cases either (paratha 0.35-0.43 vs fails 0.40-0.44, overlapping), so: 2 of 3 reads decide. */
export const GAZE_VOTE_MODELS = new Set(["gemini-3.5-flash-lite"]);
export const GAZE_VOTES = 3;

/**
 * The owner (2026-11-22): a 2-of-3 majority of flash-lite on gaze. Only when that judge answered a gaze check;
 * more reads (pinned to the same model) until one answer has 2 votes. Other checks keep the first read.
 */
export async function withGazeVote(llm: LlmClient, input: JudgeInput, first: ShotVerdict, judge: typeof judgeShot = judgeShot): Promise<ShotVerdict> {
  const g = first.checks?.gaze;
  if (!g || !GAZE_VOTE_MODELS.has(first.model ?? "")) return first;
  const votes = [g];
  const majority = () => (["yes", "no"] as const).find((a) => votes.filter((v) => v.answer === a).length >= 2);
  for (let n = 2; n <= GAZE_VOTES && !majority(); n++) {
    const v = await judge(llm, { ...input, vote: n, model: first.model });
    if (v.checks?.gaze) votes.push(v.checks.gaze);
  }
  const answer = majority() ?? g.answer;
  const pick = votes.find((v) => v.answer === answer) ?? g;
  const tally = `gaze vote ${votes.filter((v) => v.answer === answer).length}/${votes.length} (${first.model})`;
  const checks = { ...first.checks!, gaze: { ...pick, reason: `${pick.reason} [${tally}]` } };
  return { ...first, checks, gazeVote: votes.map((v) => v.answer) } as ShotVerdict;
}

export interface BodyCountInput { image: Buffer; model?: string; projectId?: string }

/**
 * Judge v16 body count (Desert Sunset item 3): the keyframe alone, no plan, no references. Every animal seen
 * with its heads, bodies and legs, and the people. The gate compares it with the plan.
 */
export async function countBodies(llm: LlmClient, input: BodyCountInput): Promise<BodyCountReply> {
  const { value } = await llm.structured(BodyCountReplySchema, {
    purpose: "continuity",
    system: COUNT_SYSTEM,
    prompt: countPrompt(),
    images: [{ mimeType: "image/png", data: input.image }],
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
  });
  return value;
}

const OVERLOADED = /\b503\b|UNAVAILABLE|high demand|overloaded/i;

/**
 * Scripts and live suites (not the product path, which parks work on quota): one judge call; a 503 that
 * outlived the transport's own retries is tried once more after 30 s instead of being recorded as an error.
 */
export async function judgeWithRetry<T>(judge: () => Promise<T>, wait: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  try {
    return await judge();
  } catch (err) {
    if (!OVERLOADED.test(String((err as Error)?.message ?? err))) throw err;
    await wait(30_000);
    return judge();
  }
}

const PairReplySchema = z.object({ a: ContinuityReplySchema, b: ContinuityReplySchema });

/** Two shots in one call (quota): each judged on its own. Same model and judge rules as judgeShot. */
export async function judgeShotPair(llm: LlmClient, a: JudgeInput, b: JudgeInput): Promise<[ShotVerdict, ShotVerdict]> {
  const pa = judgeParts(a), pb = judgeParts(b);
  const { value, model } = await llm.structured(PairReplySchema, {
    purpose: "continuity",
    system: CONTINUITY_PAIR_SYSTEM,
    prompt: continuityPairPrompt(pa.prompt, pb.prompt, pa.images.length),
    images: [...pa.images, ...pb.images].map((data) => ({ mimeType: "image/png", data })),
    projectId: a.projectId,
    ...(a.model ? { model: a.model } : {}),
    check: (v) => [...checkContinuityReply(v.a), ...missingCounts(a, v.a), ...checkContinuityReply(v.b), ...missingCounts(b, v.b)],
  });
  return [{ ...scoreShot(value.a, { photographic: true }), model }, { ...scoreShot(value.b, { photographic: true }), model }];
}

/**
 * Judge pairing (quota): when JUDGE_PAIRS is on (evals/judge/pairs.json, written by the calibration
 * only if pairs agree with single judging within 5 points), keyframe/reference checks that arrive
 * within PAIR_WINDOW_MS of each other (the batched flow judges many at once) go out two per call.
 * A lone request goes alone after the window. Same judge model for both (they are pinned per run).
 */
export const PAIR_WINDOW_MS = 1500;
let waiting: { llm: LlmClient; input: JudgeInput; resolve: (v: ShotVerdict) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout } | null = null;
export async function judgeShotPaired(llm: LlmClient, input: JudgeInput): Promise<ShotVerdict> {
  if (!(await pairsOn())) return judgeShot(llm, input);
  if (waiting && waiting.llm === llm && waiting.input.model === input.model) {
    const first = waiting;
    waiting = null;
    clearTimeout(first.timer);
    try {
      const [va, vb] = await judgeShotPair(llm, first.input, input);
      first.resolve(va);
      return vb;
    } catch (err) {
      // a pair that fails (bad reply) falls back to one call each
      void judgeShot(llm, first.input).then(first.resolve, first.reject);
      return judgeShot(llm, input);
    }
  }
  return new Promise<ShotVerdict>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (waiting?.timer !== timer) return;
      const lone = waiting;
      waiting = null;
      judgeShot(llm, lone.input).then(lone.resolve, lone.reject);
    }, PAIR_WINDOW_MS);
    waiting = { llm, input, resolve, reject, timer };
  });
}

let pairsCache: { at: number; on: boolean } | null = null;
async function pairsOn(): Promise<boolean> {
  if (process.env.JUDGE_PAIRS === "0") return false;
  if (process.env.JUDGE_PAIRS === "1") return true;
  if (pairsCache && Date.now() - pairsCache.at < 60_000) return pairsCache.on;
  const { findUp } = await import("@frameloop/providers");
  const { readFile } = await import("node:fs/promises");
  const evals = findUp("evals");
  let on = false;
  try { on = evals ? (JSON.parse(await readFile(`${evals}/judge/pairs.json`, "utf8")) as { enabled?: boolean }).enabled === true : false; } catch { on = false; }
  pairsCache = { at: Date.now(), on };
  return on;
}

/**
 * Best-of-N, pairwise (ViMax BestImageSelector, adapted): two candidate keyframes for one shot;
 * returns 0 (A) or 1 (B), the one that matches the plan better.
 */
export async function pickBetter(llm: LlmClient, input: { shotPlan: string; references: Buffer[]; a: Buffer; b: Buffer; projectId?: string; model?: string }): Promise<{ pick: 0 | 1; reason: string; model: string }> {
  const { value, model } = await llm.structured(z.object({ pick: z.enum(["A", "B"]), reason: z.string().min(1).max(200) }), {
    purpose: "continuity",
    system: PICK_SYSTEM,
    prompt: pickPrompt({ shotPlan: input.shotPlan, references: input.references.length }),
    images: [...input.references, input.a, input.b].map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
  });
  return { pick: value.pick === "A" ? 0 : 1, reason: value.reason, model };
}

/** A2.5 film-level judge: the shot list + every keyframe in film order -> four yes/no answers. */
export async function judgeFilm(llm: LlmClient, input: { title: string; beats: { id: string; kind: string; text: string }[]; shots: { id: string; beatId?: string; action: string; camera: string }[]; keyframes: Buffer[]; projectId?: string; model?: string }): Promise<FilmReply & { model: string; problems: string[] }> {
  const { value, model } = await llm.structured(FilmReplySchema, {
    purpose: "continuity",
    system: FILM_SYSTEM,
    prompt: filmPrompt(input),
    images: input.keyframes.map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
  });
  return { ...value, model, problems: filmProblems(value) };
}

export interface CutInput {
  from: { id: string; action: string; camera?: string; endState?: string };
  to: { id: string; action: string; camera?: string };
  timePasses?: boolean;
  last: Buffer; // the last frame of `from` after trimming (cutFrames)
  first: Buffer; // the first frame of `to` after trimming
  projectId?: string;
  model?: string;
}

/**
 * Editor pass §8: "does this cut feel continuous?" One vision call per cut, two images.
 * Wired in behind CUT_CHECK=1 (off by default): the assembly job record and the golden full-mode ledger (continuity/cuts.ts).
 */
export async function judgeCut(llm: LlmClient, input: CutInput): Promise<CutVerdict> {
  const { value, model } = await llm.structured(CutReplySchema, {
    purpose: "continuity",
    system: CUT_SYSTEM,
    prompt: cutPrompt(input),
    images: [input.last, input.first].map((data) => ({ mimeType: "image/png", data })),
    projectId: input.projectId,
    ...(input.model ? { model: input.model } : {}),
  });
  return cutVerdict(input.from.id, input.to.id, value, model);
}

/** Every cut of a film, in order (n shots -> n-1 verdicts). */
export async function judgeCuts(llm: LlmClient, cuts: CutInput[]): Promise<CutVerdict[]> {
  const out: CutVerdict[] = [];
  for (const c of cuts) out.push(await judgeCut(llm, c));
  return out;
}
