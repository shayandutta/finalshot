import { QuotaExceededError } from "@frameloop/llm";
import { checkProducts, type ProductCheck } from "./productGate";
import { checkRealism, type RealismResult } from "./realismGate";
import { scoreIdentity, type IdentityRead } from "./identityGate";
import { ProviderQuotaError } from "@frameloop/providers";
import { asksForCameraLook, findPlacePack, PlacePackSchema, realismChecksForShot, workflowPresetFor, type PlacePack, identityLockFor, surrealInFrame, surrealText, bodyCountFields, isPropKind, isPublicPlace, judgedBy, productExpectation, type ProductReading, keyframeGateProblems, saysAlone, sameComposition, type BodyCountReply, type Composition, type KeyframeGateOpts, type Life, type ResolvedSpec, type ShotVerdict } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import type { Deps } from "../deps";
import { countBodies, judgeShotPaired as judgeShot, withGazeVote, type BodyCountInput, type JudgeInput } from "../continuity/judge";
import { dominantHueShare } from "../media/hue";
import { compositionSimilarity, DUPLICATE_COMPOSITION } from "../media/frames";
import { anchorParent } from "./anchorLock";
import { checkInPictureText, llmTextJudge, type TextGateResult } from "./textGate";
import { setContinuityFor, type SetContinuityResult } from "./setContinuityGate";
import { sceneAxisFor, type SceneAxisResult } from "./sceneAxisGate";

/**
 * Every judge model is out (flash, flash-lite, then the Claude judge's daily cap): the job PAUSES with
 * "waiting for judge quota" until the earliest reset. Never a failure, never a frame passed unjudged, and
 * never a provider fallback (it is the judge that is out, not the image model).
 */
export class JudgeQuotaError extends ProviderQuotaError {
  constructor(message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = "JudgeQuotaError";
  }
}

export interface GateResult {
  ok: boolean;
  problems: string[];
  warnings: string[]; // shown, not blocking (e.g. one-colour light)
  hueShare: number;
  planned: number;
  verdict: Pick<ShotVerdict, "score" | "medium" | "people" | "samePersonRepeated" | "reason" | "checks" | "accessories" | "objects" | "model" | "shotMatch" | "interior" | "subjectHeightPct">;
  duplicateOf?: { nodeId: string; similarity: number };
  /** E2: one reading per product reference of the shot */
  products?: { name: string; reading: ProductReading; problems: string[]; model: string }[];
  /** WORKFLOWS_PLAN Phase 6: the realism reads (crowd, traffic, signs) and their problems */
  realism?: RealismResult[];
  /** WORKFLOWS_PLAN §4g-2: the face-similarity read (only with a configured identity provider) */
  identity?: IdentityRead;
  /** ads gap #8: the in-picture text read-back (only for shots with a must-read line) */
  text?: TextGateResult;
  /** gap #8: the set-continuity check against earlier keyframes of the same set (only where one exists) */
  setContinuity?: SetContinuityResult;
  /** gap #15: the 180-degree line read on the keyframe of a blocked scene (sceneaxis-v1) */
  sceneAxis?: SceneAxisResult;
  /** a hard fail (wrong medium, people count, indoor/outdoor, duplicate): never picked */
  hard: boolean;
}

/**
 * Keyframe gate (HOTFIX, minimal QUICKSTART_MASTERPLAN §5.4): before a keyframe can feed a
 * video, the judge looks at it with the shot's references. It must be a photograph, show
 * exactly the planned number of people (no copies of one person: image models copy the
 * layout of reference images) and not be red.
 * A judge quota error is a ProviderQuotaError, so the keyframe waits (waiting_quota) instead
 * of going to video unchecked.
 */
/** Above this share of coloured pixels in one 60° hue window the light is "one colour" (Paratha: 0.996-1.0). */
export const ONE_HUE_SHARE = 0.92;

/** What a keyframe's judge call needs from the graph: the node's params, its reference parents, the previous shot. */
export interface KeyframeJudgeContext {
  image: Buffer;
  params: { action?: string; firstFrame?: string; people?: number; accessories?: string[]; emotion?: string; framingText?: string; camera?: string; others?: string[]; light?: string; spec?: ResolvedSpec };
  /** Part 2: which try this is (1 = first): subject scale and prop colour are soft on the first try, hard after */
  attempt?: number;
  /** character_sheet parents (people, and the hero objects / products / vehicles the shot plans); image when generated */
  sheets: { params: { description?: string; kind?: string }; image?: Buffer }[];
  location?: { params: { description?: string; name?: string; interior?: boolean; crowd?: boolean; light?: string; life?: Life; extras?: string[] }; image?: Buffer };
  previous?: Buffer; // the shot just before, at the same place
  /** portal film: the keyframe this one was edited from (the shot before a world swap) */
  anchor?: Buffer;
  priorState?: string;
  model?: string;
  projectId?: string;
}

/**
 * Pure: the judge input for one keyframe (the gate and the LIVE regression suite both use it, so the suite
 * asks exactly what the product asks). Returns the input plus what the gate compares the answers with.
 */
export function keyframeJudgeInput(c: KeyframeJudgeContext): { input: JudgeInput; planned: number; crowd: boolean; interior?: boolean; gateOpts: KeyframeGateOpts; count: BodyCountInput } {
  const { params, location } = c;
  const text = (p: { description?: string }) => String(p.description ?? "");
  const characters = c.sheets.filter((s) => s.params.kind === undefined || s.params.kind === "person");
  // planned people: every person in the shot (recurring ones have a reference, one-shot ones only text)
  const planned = typeof params.people === "number" ? params.people : characters.length;
  // supervisor review item 3: the people count means the main characters; passers-by are allowed in a
  // public place (a street, a market, a bus) unless the shot or place says alone / empty
  // A2 (batch 2): a place with everyday life (its plate and prompt show passers-by and traffic) always expects them
  const life = location?.params.life?.items?.length ? location.params.life : params.spec?.place?.life;
  // batch 2: background people that pass or react to the main person (spec.crowd) are planned too
  const reacts = params.spec?.crowd === "reacts";
  // F: the place's ensemble extras (a consistent background cast) are allowed and never the main people
  const extras = location?.params.extras?.length ? location.params.extras : params.spec?.place?.extras;
  const crowd = !!life || !!extras?.length || !!params.spec?.crowd || !!location?.params.crowd || (!!location && isPublicPlace(`${String(location.params.name ?? "")} ${text(location.params)}`) && !saysAlone(`${text(location.params)} ${params.action ?? ""} ${params.firstFrame ?? ""}`));
  const planText = [params.firstFrame, params.action, params.framingText].filter(Boolean).join(" ");
  const interior = location?.params.interior;
  // judge v14 (Phase 3 review): the hero objects the shot plans are counted like people (anywhere-door: two red doors)
  const objects = c.sheets.filter((s) => isPropKind(s.params.kind)).map((s) => text(s.params)).filter(Boolean);
  // judge v16 (Desert Sunset): every animal in the frame is counted, with its heads, bodies and legs (a two-headed
  // animal in s5), and compared with the plan (an animal in s6's planned empty landscape). The counting is a
  // SEPARATE call that never sees the plan (countBodies): given the plan, the judge counted what the plan said.
  // One-shot subjects are text only (kind unknown): each may be an animal, so they widen the allowance.
  const animals = c.sheets.filter((s) => s.params.kind === "animal").map((s) => text(s.params)).filter(Boolean);
  // E: a declared surreal element may be a creature (a whale in the sky): it widens the allowance; an undeclared one fails
  // gap #17: the judge looks only for the elements in the frame from its first instant; one that appears during the
  // shot (wings sprout) is not there yet in the keyframe (its prompt leaves it out), but still widens the allowance
  const surreal = surrealInFrame(params.spec?.surreal).map(surrealText);
  const allowance = (params.others ?? []).length + (params.spec?.surreal ?? []).length;
  // Part 2 (judge v18): small in the frame (<= 20%), the START state, no production equipment, a dressed interior
  const spec = params.spec;
  const startState = spec ? startStateText(spec) : undefined;
  const dressed = interior === true && spec?.setDressing ? ` | an interior, furnished and lived-in (${spec.setDressing}): an empty, bare or derelict room is "no"` : "";
  const input: JudgeInput = {
    frames: [c.image],
    sheets: c.sheets.flatMap((s) => (s.image ? [s.image] : [])),
    location: location?.image,
    characters: c.sheets.map((s) => text(s.params)),
    locationText: location ? text(location.params) : undefined,
    composition: true, // Part A4: compared with the previous shot's
    // Part A2/A3 (Lantern Keeper): the keyframe must be in THIS shot's place and at THIS shot's time and light
    ...(location || params.firstFrame ? { placeTruth: [params.firstFrame, location ? `${String(location.params.name ?? "")}: ${text(location.params)}` : ""].filter(Boolean).join(" | ") + dressed } : {}),
    ...(spec?.subjectMaxPct ? { subjectScale: true } : {}),
    ...(startState ? { startState } : {}),
    equipment: true,
    // Shayan 2026-11-23: a held prop is held by a hand; the wardrobe lock's small states (hood, glasses, sleeves, coat)
    ...(spec?.held?.length ? { heldObjects: spec.held } : {}),
    ...(spec?.wardrobe.some((w) => w.state) ? { wardrobeState: spec.wardrobe.filter((w) => w.state).map((w) => `${w.name}: ${w.state}`) } : {}),
    ...(params.light || location?.params.light ? { lightTruth: String(params.light ?? location?.params.light) } : {}),
    action: String(params.action ?? ""),
    shotPlan: params.firstFrame, // R3: judged against its own planned first frame
    plannedPeople: planned,
    interior,
    accessories: params.accessories,
    ...(c.previous ? { previousShot: c.previous } : {}),
    // portal film (judge v25): the anchor object + person keep the anchor shot's position, size, pose and clothes
    ...(c.anchor && spec?.anchorFrom ? { anchorShot: c.anchor, anchorLock: anchorLockText(spec) } : {}),
    ...(params.emotion ? { emotion: params.emotion } : {}),
    ...(crowd ? { crowd: true } : {}),
    ...(life ? { life: life.items.join(", ") } : {}),
    ...(reacts ? { reacts: true } : {}),
    ...(extras?.length ? { extras } : {}),
    ...(surreal.length ? { surreal } : {}),
    // close/medium shots of people: no wide-angle distortion or low-angle close face (Ridge at Dawn s3)
    ...(planned > 0 && ["close", "medium", "over_shoulder"].includes(String(params.camera)) ? { lens: true } : {}),
    // A3 notes: nobody looks into the camera unless the shot asks; props keep their state
    ...(planned > 0 ? { gaze: asksForCameraLook(planText) ? "the shot asks for a look into the camera" : "nobody looks into the camera" } : {}),
    // judge v14: a WIDE keyframe shows the place, so its ground is checked like a plate's (Ridge s1: an ice slab under a rocky ridge)
    ...(params.camera === "wide" && location && text(location.params) ? { place: text(location.params) } : {}),
    ...(objects.length ? { objects } : {}),
    // B3 identity lock: each main person with a sheet image is compared with it (a different person = redo)
    ...(identityLockFor(c.sheets).length ? { identityLock: identityLockFor(c.sheets) } : {}),
    ...(c.priorState ? { priorState: c.priorState } : {}),
    ...(c.model ? { model: c.model } : {}),
    ...(c.projectId ? { projectId: c.projectId } : {}),
  };
  const gateOpts: KeyframeGateOpts = { ...(interior !== undefined ? { interior } : {}), crowd, animals: { planned: animals.length, allowance }, creatureLabel: "animal", ...(spec?.subjectMaxPct ? { subjectMaxPct: spec.subjectMaxPct } : {}), ...(c.attempt ? { attempt: c.attempt } : {}) };
  const count: BodyCountInput = { image: c.image, ...(c.model ? { model: c.model } : {}), ...(c.projectId ? { projectId: c.projectId } : {}) };
  return { input, planned, crowd, ...(interior !== undefined ? { interior } : {}), gateOpts, count };
}

/** Portal film: what the anchorLock check compares with the anchor shot. Pure. */
export function anchorLockText(spec: Pick<ResolvedSpec, "anchorKeep" | "transitionIn" | "wardrobe" | "facing">): string {
  const keep = spec.anchorKeep?.length ? spec.anchorKeep : ["the main subjects"];
  if (spec.transitionIn === "turn_reveal") {
    // a turn reveal: the person has TURNED AROUND (pose differs on purpose); position, size and clothes still hold
    const people = new Set(spec.wardrobe.map((w) => w.name));
    const props = keep.filter((k) => !people.has(k)), who = keep.filter((k) => people.has(k));
    return [props.length ? `${props.join("; ")}: the same position in the frame and size as in the ANCHOR SHOT` : "", who.length ? `${who.join("; ")}: the same position in the frame, size and clothes as in the ANCHOR SHOT, but THEY TURNED AROUND (now ${spec.facing.replace("_", "-")})` : ""].filter(Boolean).join(" | ") + "; only the world around them is new";
  }
  return `${keep.join("; ")}: the same position in the frame, size, pose and clothes as in the ANCHOR SHOT; only the world around them is new`;
}

/**
 * Part 2 item 4: the start state the keyframe must show, when the shot has a change (its script's later words, an end
 * state, or a hero object in a state other than its reference's). Pure.
 */
export function startStateText(spec: ResolvedSpec): string | undefined {
  const objects = (spec.objectStates ?? []).map((o) => `the ${o.name} is ${o.start} (exactly one ${o.name})`);
  if (!spec.actionLater && !spec.actionEnd && !objects.length) return undefined;
  return [spec.actionStart.trim().replace(/[.\s]+$/, ""), ...objects].join("; ") + `. Not yet: ${(spec.actionLater ?? spec.actionEnd ?? "the change").trim().replace(/[.\s]+$/, "")}`;
}

/** The keyframe's verdict with the body count merged in (animals seen, each one's heads/bodies/legs). Pure. */
export const withBodyCount = (v: ShotVerdict, counted: BodyCountReply): ShotVerdict => ({ ...v, ...bodyCountFields(counted) });

export async function gateKeyframe(deps: Deps, args: { node: Node; parents: Node[]; image: Buffer; projectId: string; attempt?: number }): Promise<GateResult> {
  // references are checked on their own: photograph, and exactly one person (character) or none (place)
  if (args.node.type === "character_sheet" || args.node.type === "location_ref") return gateReference(deps, args);
  const sheets = args.parents.filter((p) => p.type === "character_sheet");
  const location = args.parents.find((p) => p.type === "location_ref");
  const get = (n: Node) => deps.storage.get(n.outputKey!);
  const anchorNode = anchorParent(args.node.type, args.parents);
  const project = await deps.prisma.project.findUnique({ where: { id: args.projectId }, select: { judgeModel: true } });
  const { input, planned, gateOpts, count } = keyframeJudgeInput({
    image: args.image,
    params: args.node.params as KeyframeJudgeContext["params"],
    sheets: await Promise.all(sheets.map(async (n) => ({ params: n.params as KeyframeJudgeContext["sheets"][number]["params"], ...(n.outputKey ? { image: await get(n) } : {}) }))),
    ...(location ? { location: { params: location.params as NonNullable<KeyframeJudgeContext["location"]>["params"], ...(location.outputKey ? { image: await get(location) } : {}) } } : {}),
    previous: await previousShotImage(deps, args.node),
    ...(anchorNode ? { anchor: await get(anchorNode) } : {}),
    priorState: await priorStateFor(deps, args.node),
    model: project?.judgeModel ?? undefined,
    projectId: args.projectId,
    ...(args.attempt ? { attempt: args.attempt } : {}),
  });
  let verdict: ShotVerdict;
  try {
    // the body count never sees the plan (Desert Sunset: the judge counted what the plan said)
    const [judged, counted] = await Promise.all([judgeShot(deps.llm, input).then((j) => withGazeVote(deps.llm, input, j)), countBodies(deps.llm, count)]);
    verdict = withBodyCount(judged, counted);
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`keyframe check waiting for judge quota: ${err.message}`, err.retryAfterMs);
    throw err;
  }
  const problems = keyframeGateProblems(verdict, planned, gateOpts);
  // Part A5: the weaker judge is inconsistent at temperature 0, so when it is the judge a keyframe that passed its hard
  // checks is read a SECOND time (pinned, its own cache key); a hard problem in either read fails it
  if (LITE_JUDGES.has(verdict.model ?? "") && !problems.some((p) => !isSoftProblem(p))) {
    try {
      const again = await judgeShot(deps.llm, { ...input, vote: 2, model: verdict.model });
      const second = keyframeGateProblems({ ...again, animals: verdict.animals, creatures: verdict.creatures }, planned, gateOpts).filter((p) => !isSoftProblem(p));
      problems.push(...second.map((p) => `${p} (2nd read by ${verdict.model})`));
    } catch (err) {
      if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`keyframe check waiting for judge quota: ${err.message}`, err.retryAfterMs);
      throw err;
    }
  }
  // Part A4 (Lantern Keeper): the same subject third, facing, size and camera height as the shot right before = regenerate
  const prevComp = await previousComposition(deps, args.node);
  if (sameComposition(verdict.composition, prevComp)) problems.push(`composition doesn't match the plan: it repeats the previous shot (subject ${prevComp!.subject} third, facing ${prevComp!.facing}, ${prevComp!.size}, ${prevComp!.height} camera): move the subject, change the size or the angle`);
  // R3 distinctness (programmatic): never the same picture as another shot of this film
  const duplicateOf = await duplicateOfOther(deps, args.node, args.image, anchorNode?.id);
  if (duplicateOf) problems.push(`the same picture as another shot (composition ${duplicateOf.similarity.toFixed(2)}): change size, angle or placement`);
  // E2: every product reference of the shot is read against its photo; label, shape, colour, count problems = retake
  const productSheets = sheets.filter((n) => (n.params as { kind?: string }).kind === "product" && n.outputKey);
  let products: ProductCheck[] | undefined;
  if (productSheets.length) {
    try {
      products = await checkProducts(deps.llm, args.image, await Promise.all(productSheets.map(async (n) => ({ ...productExpectation(n.params as { description: string; labelText?: string }), image: await get(n) }))), { projectId: args.projectId, ...(project?.judgeModel ? { model: project.judgeModel } : {}) });
      problems.push(...products.flatMap((c) => c.problems));
    } catch (err) {
      if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`product check waiting for judge quota: ${err.message}`, err.retryAfterMs);
      throw err;
    }
  }
  // WORKFLOWS_PLAN Phase 6: the preset's realism checks (crowd, traffic side, signs), only where they make sense for
  // this shot; the place pack's rules decide (Tokyo: left-hand traffic, Japanese generic signs)
  const spec = (args.node.params as { spec?: ResolvedSpec }).spec;
  let realism: RealismResult[] | undefined;
  if (spec) {
    const place = spec.place;
    const listed = workflowPresetFor(spec).frameChecks;
    // a hand-written pack wins; else the plan's generated one (placeResearch, Phase 6c), read only when checks are listed
    const pack = !place ? undefined : findPlacePack(`${place.name} ${place.description}`) ?? (listed.some((c) => c === "trafficSide" || c === "signageText") ? await planPlacePack(deps, args.projectId) : undefined);
    const checks = realismChecksForShot(listed, { interior: place?.interior, crowd: place?.crowd, people: planned, ...(pack ? { pack } : {}) });
    if (checks.length) {
      try {
        realism = await checkRealism(deps.llm, checks, { frame: args.image, ...(pack ? { pack } : {}), projectId: args.projectId, ...(project?.judgeModel ? { model: project.judgeModel } : {}), ...(spec.surreal?.length ? { surreal: spec.surreal } : {}) });
        problems.push(...realism.flatMap((c) => c.problems));
      } catch (err) {
        if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`realism check waiting for judge quota: ${err.message}`, err.retryAfterMs);
        throw err;
      }
    }
  }
  // WORKFLOWS_PLAN §4g-2: the face-similarity score against the actor's references (people sheets only, not products)
  let identity: IdentityRead | undefined;
  const people = sheets.filter((n) => (n.params as { kind?: string }).kind !== "product" && !isPropKind((n.params as { kind?: string }).kind) && n.outputKey);
  if (deps.identity && people.length) {
    const s = await scoreIdentity(deps.identity, { frame: args.image, references: await Promise.all(people.map(get)), attempt: args.attempt ?? 0 });
    identity = s.identity;
    problems.push(...s.problems);
  }
  // ads gap #8: planned must-read text is read back blind and compared in code; a mismatch is a soft problem (redraw)
  let text: TextGateResult | undefined;
  if (spec?.text?.some((t) => t.mustRead)) {
    try {
      const seen = {};
      text = await checkInPictureText(llmTextJudge(deps.llm, { projectId: args.projectId, ...(project?.judgeModel ? { model: project.judgeModel } : {}) }, seen), args.image, spec.text, seen);
      problems.push(...text.problems);
    } catch (err) {
      if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`text check waiting for judge quota: ${err.message}`, err.retryAfterMs);
      throw err;
    }
  }
  // gap #8: the same set's props, signs, dressing, light and wardrobe vs the earlier approved keyframes of the set
  let setContinuity: SetContinuityResult | undefined;
  try {
    setContinuity = await setContinuityFor(deps, args.node, args.image, (n) => earlierShots(deps, n), { projectId: args.projectId, ...(project?.judgeModel ? { model: project.judgeModel } : {}) });
    problems.push(...(setContinuity?.problems ?? []));
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`set continuity check waiting for judge quota: ${err.message}`, err.retryAfterMs);
    throw err;
  }
  // gap #15: the 180-degree line on the image (blocked scenes only); a crossed line is a soft problem (redraw)
  let sceneAxis: SceneAxisResult | undefined;
  try {
    sceneAxis = await sceneAxisFor(deps, args.node, args.image, { projectId: args.projectId, ...(project?.judgeModel ? { model: project.judgeModel } : {}) });
    problems.push(...(sceneAxis?.problems ?? []));
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`180-degree line check waiting for judge quota: ${err.message}`, err.retryAfterMs);
    throw err;
  }
  const hue = await hueWarnings(args.image);
  const r = result(problems, planned, verdict, { ...hue, warnings: [...hue.warnings, ...(text?.warnings ?? []), ...(setContinuity?.warnings ?? []), ...(sceneAxis?.warnings ?? [])] });
  logJudged(deps, args, "keyframe", r);
  return { ...r, hard: r.hard || !!duplicateOf, ...(text ? { text } : {}), ...(setContinuity ? { setContinuity } : {}), ...(sceneAxis ? { sceneAxis } : {}), ...(duplicateOf ? { duplicateOf } : {}), ...(products ? { products: products.map((c) => ({ name: c.name, reading: c.reading, problems: c.problems, model: c.model })) } : {}), ...(realism ? { realism } : {}), ...(identity ? { identity } : {}) };
}

/** WORKFLOWS_PLAN Phase 6c: the plan's generated place pack (ShotList.placePack), if it has one. */
async function planPlacePack(deps: Pick<Deps, "prisma">, projectId: string): Promise<PlacePack | undefined> {
  const s = await deps.prisma.quickstartSession.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const p = PlacePackSchema.safeParse((s?.plan as { placePack?: unknown } | null)?.placePack);
  return p.success ? p.data : undefined;
}

/** One gate try as the job record keeps it (request.gate[]): the verdict, its problems and who judged it (item 8). */
export function gateRecord(t: GateResult) {
  return { ok: t.ok, hard: t.hard, problems: t.problems, warnings: t.warnings, hueShare: t.hueShare, ...t.verdict, judgedBy: judgedBy(t.verdict.model), ...(t.products ? { products: t.products } : {}), ...(t.realism ? { realism: t.realism } : {}), ...(t.text ? { text: t.text } : {}), ...(t.setContinuity ? { setContinuity: t.setContinuity } : {}), ...(t.sceneAxis ? { sceneAxis: t.sceneAxis } : {}) };
}

/** Item 8: one log line per judged image saying which model judged it (the job record keeps it in request.gate). */
export function logJudged(deps: Pick<Deps, "logger">, args: { node: Pick<Node, "id" | "type">; projectId: string }, what: "keyframe" | "reference", r: GateResult): void {
  const by = judgedBy(r.verdict.model);
  deps.logger.info({ nodeId: args.node.id, projectId: args.projectId, nodeType: args.node.type, judgedBy: by, judgeModel: r.verdict.model, ok: r.ok, problems: r.problems }, `${what} judged (judged by ${by})`);
}

/**
 * Shot variety: the keyframe of the shot just before this one in the same place (its finished
 * output, or its batched candidate while the batch is being judged). undefined = none to compare.
 */
/**
 * The keyframes shot before this one, nearest first, with whether each is at the same place. The film's
 * shot order lives in the graph (final_film.shotOrder, else creation time), not in params: params are
 * part of the content hash, so an inserted shot must not change every later keyframe.
 */
async function earlierShots(deps: Deps, node: Node): Promise<{ node: Node; samePlace: boolean }[]> {
  const { prisma } = deps;
  const film = await prisma.node.findFirst({ where: { projectId: node.projectId, type: "final_film" } });
  if (!film) return [];
  const videoEdges = await prisma.edge.findMany({ where: { toNodeId: film.id }, orderBy: { from: { createdAt: "asc" } }, select: { fromNodeId: true } }); // as assembly: shotOrder, else creation time
  const listed = ((film.params as { shotOrder?: string[] }).shotOrder ?? []).filter(Boolean);
  const videos = listed.length ? listed : videoEdges.map((e) => e.fromNodeId);
  const kfOf = async (videoId: string) => (await prisma.edge.findFirst({ where: { toNodeId: videoId, from: { type: "shot_keyframe" } }, include: { from: true } }))?.from;
  const mine = await prisma.edge.findFirst({ where: { fromNodeId: node.id, to: { type: "shot_video" } }, select: { toNodeId: true } });
  const i = mine ? videos.indexOf(mine.toNodeId) : -1;
  if (i <= 0) return [];
  const locOf = async (id: string) => (await prisma.edge.findFirst({ where: { toNodeId: id, from: { type: "location_ref" } }, select: { fromNodeId: true } }))?.fromNodeId ?? null;
  const here = await locOf(node.id);
  const out: { node: Node; samePlace: boolean }[] = [];
  for (let j = i - 1; j >= 0; j--) {
    const kf = await kfOf(videos[j]!);
    if (kf) out.push({ node: kf, samePlace: (await locOf(kf.id)) === here });
  }
  return out;
}

/**
 * Props keep their state across ALL shots at a place (A3 notes, 2026-11-21): the end state of the latest
 * earlier shot at this place, from the session's current plan, e.g. "the paratha is half eaten".
 * Graph + plan derived, never a param, so it can't change any content hash.
 */
export async function priorStateFor(deps: Deps, node: Node): Promise<string | undefined> {
  const prev = (await earlierShots(deps, node)).find((s) => s.samePlace);
  if (!prev?.node.planKey) return undefined;
  // the shot's endState lives in the session's current plan (matched by planKey), not in node params
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId: node.projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const shots = ((session?.plan ?? null) as { shots?: { id: string; endState?: string }[] } | null)?.shots ?? [];
  const endState = shots.find((s) => s.id === prev.node.planKey)?.endState;
  return endState ? String(endState) : undefined;
}

/** Part A4: the composition the judge described for the shot right before this one (any place), from its gate record. */
async function previousComposition(deps: Deps, node: Node): Promise<Composition | undefined> {
  const [first] = await earlierShots(deps, node);
  // only within one place: the same framing across a cut to a new place is a deliberate match cut (Shayan 2026-11-23)
  if (!first || !first.samePlace) return undefined;
  const job = await deps.prisma.job.findFirst({ where: { nodeId: first.node.id, kind: "generation" }, orderBy: { createdAt: "desc" }, select: { request: true } });
  const gate = (job?.request as { gate?: { composition?: Composition }[] } | null)?.gate;
  return gate?.filter((g) => g.composition).at(-1)?.composition;
}

async function previousShotImage(deps: Deps, node: Node): Promise<Buffer | undefined> {
  const [first] = await earlierShots(deps, node);
  // only the shot right before this one, and only within one place (a cut to a new place may repeat a size)
  if (!first || !first.samePlace) return undefined;
  const { prisma } = deps;
  const prev = first.node;
  if (prev.status === "succeeded" && prev.outputKey) return deps.storage.get(prev.outputKey).catch(() => undefined);
  const job = await prisma.job.findFirst({ where: { nodeId: prev.id, kind: "generation" }, orderBy: { createdAt: "desc" }, select: { request: true } });
  const cands = (job?.request as { batch?: { candidates?: { key: string }[] } } | null)?.batch?.candidates;
  const key = cands?.[cands.length - 1]?.key;
  return key ? deps.storage.get(key).catch(() => undefined) : undefined;
}

async function duplicateOfOther(deps: Deps, node: Node, image: Buffer, anchorId?: string): Promise<{ nodeId: string; similarity: number } | undefined> {
  // portal film: the anchor keyframe this one was edited from shares its layout on purpose (anchorLock checks it)
  const others = await deps.prisma.node.findMany({ where: { projectId: node.projectId, type: "shot_keyframe", status: "succeeded", outputKey: { not: null }, id: { notIn: [node.id, ...(anchorId ? [anchorId] : [])] } } });
  for (const o of others) {
    const similarity = await compositionSimilarity(image, await deps.storage.get(o.outputKey!)).catch(() => 0);
    if (similarity >= DUPLICATE_COMPOSITION) return { nodeId: o.id, similarity: Math.round(similarity * 1000) / 1000 };
  }
  return undefined;
}

/**
 * Reference images (QUICKSTART_MASTERPLAN §5.10 item 1): FLUX.2 copies the STYLE of its reference
 * images too, so a drawn reference makes every keyframe drawn. A reference must be a photograph
 * with exactly one person (character) or nobody (place) before any keyframe may use it.
 */
async function gateReference(deps: Deps, args: { node: Node; image: Buffer; projectId: string }): Promise<GateResult> {
  // the location image must be the surface/setting its shots need ("on the water" = water, not a pier).
  // The shots come from the graph (its keyframes), not params: params are hashed, a new shot must
  // not remake the place.
  const here = args.node.type === "location_ref"
    ? (await deps.prisma.edge.findMany({ where: { fromNodeId: args.node.id, to: { type: "shot_keyframe" } }, include: { to: true } })).map((e) => String((e.to.params as { firstFrame?: string; action?: string }).firstFrame ?? (e.to.params as { action?: string }).action ?? "")).filter(Boolean)
    : [];
  const project = await deps.prisma.project.findUnique({ where: { id: args.projectId }, select: { judgeModel: true } });
  const ref = referenceJudgeInput({ type: args.node.type as ReferenceJudgeContext["type"], params: args.node.params as ReferenceJudgeContext["params"], image: args.image, shotsHere: here, model: project?.judgeModel ?? undefined, projectId: args.projectId });
  let verdict: ShotVerdict;
  try {
    verdict = await judgeShot(deps.llm, ref.input);
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new JudgeQuotaError(`reference check waiting for judge quota: ${err.message}`, err.retryAfterMs);
    throw err;
  }
  const problems = referenceGateProblems(verdict, ref);
  const r = result(problems, ref.planned, verdict, await hueWarnings(args.image));
  logJudged(deps, { node: args.node, projectId: args.projectId }, "reference", r);
  return ref.crowd && verdict.people > 0 ? { ...r, warnings: [...r.warnings, `${verdict.people} bystanders (a crowded place)`] } : r;
}

/** What a reference's judge call needs: its node type, params and image (and, for a place, the shots planned there). */
export interface ReferenceJudgeContext {
  type: "character_sheet" | "location_ref";
  params: { description?: string; kind?: string; view?: string; crowd?: boolean; life?: Life; extras?: string[] };
  image: Buffer;
  /** location plates: the planned first frame (or action) of every shot at this place */
  shotsHere?: string[];
  model?: string;
  projectId?: string;
}

/**
 * Pure: the judge input for one reference image (the gate and the LIVE regression suite both use it, so the
 * suite asks exactly what the product asks), plus what the gate compares the answers with.
 */
export function referenceJudgeInput(c: ReferenceJudgeContext): { input: JudgeInput; planned: number; reference: NonNullable<KeyframeGateOpts["reference"]>; crowd: boolean; gateOpts: KeyframeGateOpts } {
  const { kind, view } = c.params;
  const description = String(c.params.description ?? "");
  const here = c.shotsHere ?? [];
  const surface = here.length ? `The shots planned here: ${here.map((t, i) => `(${i + 1}) ${t}`).join(" ")} Does this place give them the surface and setting they need?` : undefined;
  const sheet = c.type === "character_sheet";
  const person = sheet && (!kind || kind === "person");
  const animal = sheet && kind === "animal";
  const planned = person ? 1 : 0;
  // v16 (Desert Sunset item 1): a sheet shows exactly ONE subject, whole, on a plain backdrop; a person's or an
  // animal's heads, bodies and legs are counted, and any animal beyond the sheet's own one fails it
  const input: JudgeInput = {
    frames: [c.image], sheets: [], characters: [],
    action: person
      ? `Reference photo of one person, full body, ${view === "side" ? "in profile" : view === "back" ? "seen from behind" : "facing the camera"}, plain backdrop: ${description}`
      : animal ? `Reference photo of one animal alone, standing, its whole body in side profile, plain backdrop, no people: ${description}`
      : kind ? `Reference photo of the ${kind} alone on a plain backdrop, no people: ${description}`
      : c.params.crowd || c.params.life?.items?.length ? `Reference photo of a place where bystanders belong${c.params.life?.items?.length ? ` (its everyday life: ${c.params.life.items.join(", ")})` : ""}: ${description}`
      : `Reference photo of an empty place, no people: ${description}`,
    ...(surface ? { surface } : {}),
    // supervisor review: a plate is ONE coherent place and terrain (Ridge's had a slope over a paved foreground)
    ...(c.type === "location_ref" ? { place: description } : {}),
    ...(sheet ? { animalsPlanned: animal ? 1 : 0, backdrop: true } : {}),
    ...(person || animal ? { creatures: [description] } : {}),
    ...(sheet && isPropKind(kind) ? { objects: [description] } : {}),
    ...(c.model ? { model: c.model } : {}),
    ...(c.projectId ? { projectId: c.projectId } : {}),
  };
  const crowd = c.type === "location_ref" && (!!c.params.crowd || !!c.params.life?.items?.length || !!c.params.extras?.length);
  const reference = c.type === "location_ref" ? "place" as const : person ? "character" as const : animal ? "animal" as const : "object" as const;
  const gateOpts: KeyframeGateOpts = { reference, ...(sheet ? { animals: { planned: animal ? 1 : 0 }, creatureLabel: person ? "person" as const : "animal" as const } : {}) };
  return { input, planned, reference, crowd, gateOpts };
}

/** Pure: a reference's problems from its verdict; empty = keyframes may use it. */
export function referenceGateProblems(verdict: ShotVerdict, r: Pick<ReturnType<typeof referenceJudgeInput>, "planned" | "crowd" | "gateOpts">): string[] {
  // identity/outfit scores mean nothing without references: only medium + people count
  // a crowded place (a busy market) may show bystanders: that's a warning, not a failure
  const all = keyframeGateProblems({ ...verdict, score: "green" }, r.planned, r.gateOpts);
  // a reference has no plan to miss: a missing hero object is still a failed reference (nothing else to copy)
  const props = (verdict.objects ?? []).filter((o) => o.count === 0).map((o) => `object missing: ${o.item} not in the reference (${o.reason})`);
  return [...(r.crowd ? all.filter((p) => !/people in frame|person in frame/.test(p)) : all), ...props];
}

async function hueWarnings(image: Buffer): Promise<{ warnings: string[]; hueShare: number }> {
  const { share, saturated } = await dominantHueShare(image).catch(() => ({ share: 0, saturated: 0 }));
  const flat = saturated > 0.5 && share > ONE_HUE_SHARE;
  return { warnings: flat ? [`one-colour light (${Math.round(share * 100)}% of the colour in one hue band)`] : [], hueShare: Math.round(share * 1000) / 1000 };
}

/** Part A5: judges whose hard checks are read twice (flash-lite: opposite answers on the same image, 2026-11-22). */
export const LITE_JUDGES = new Set(["gemini-3.5-flash-lite"]);

/** A soft problem regenerates but may still be picked as the last resort; anything else is hard (never picked). */
export const isSoftProblem = (p: string) => /^(camera size|pose|action|framing|emotion|surface|identity|outfit|anatomy|gaze|props|samePerson|sameLight|onePlace|lens|backdrop|composition|startState|subject scale|prop colour|handHold|wardrobeState|surreal|anchorLock|signage|crowd check|traffic check|in-picture text|screen direction) doesn't match the plan|^accessory missing|^prop missing|^set continuity drift: /.test(p);

function result(problems: string[], planned: number, v: ShotVerdict, hue: { warnings: string[]; hueShare: number }): GateResult {
  const { score, medium, people, samePersonRepeated, reason, checks, accessories, objects, model, shotMatch, interior, composition, subjectHeightPct, identityDrift } = v;
  return { ok: problems.length === 0, problems, hard: problems.some((p) => !isSoftProblem(p)), ...hue, planned, verdict: { score, medium, people, samePersonRepeated, reason, checks, accessories, ...(objects ? { objects } : {}), ...(identityDrift ? { identityDrift } : {}), ...(composition ? { composition } : {}), ...(subjectHeightPct !== undefined ? { subjectHeightPct } : {}), model, shotMatch, interior } };
}

/** On with a real judge. Canned fixture replies cannot count people, so mock runs skip it unless KEYFRAME_GATE=1 (tests). */
export function keyframeGateOn(deps: Pick<Deps, "llm">): boolean {
  if (process.env.KEYFRAME_GATE === "0") return false;
  return deps.llm.provider !== "fixture" || process.env.KEYFRAME_GATE === "1";
}
