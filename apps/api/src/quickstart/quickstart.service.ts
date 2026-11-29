import { ConflictException, Injectable, NotFoundException, Optional, UnprocessableEntityException } from "@nestjs/common";
import { lockProject, type Prisma } from "@frameloop/db";
import { SHOTLIST_SYSTEM, shotlistPrompt } from "@frameloop/llm";
import { anchorLockedPairs, bridgePrompt, morphBridges, renderRouteFor, TRANSITION_BRIDGE_NEGATIVE, characterDescription, checkShotList, continuityLastFrameOn, eyeLineFor, identityIds, placeLife, altRouteParams, refMediaFor, resolveSpec, shotUserRefs, ShotListSchema, speechForShot, stableJson, usesSpec, type ShotList } from "@frameloop/shared";
import { connectIn, createNodeIn } from "../graph/graph.service";
import { defaultModel } from "../graph/defaults";
import { FAL_H3_ID, FAL_MIX_ID, mixReferenceShot, SEEDANCE_REFERENCE_MODEL } from "@frameloop/providers";
import { llmHttpError, LlmService } from "../llm/llm.service";
import { PipelineService } from "../pipeline/pipeline.service";
import { PrismaService } from "../prisma.service";

/**
 * Quickstart (SPEC §6.2): script -> shot list (not saved) -> user edits ->
 * approve -> graph. The graph is built with the same createNodeIn/connectIn
 * the manual canvas uses, so the same rules apply. Nothing is generated.
 */
@Injectable()
export class QuickstartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    @Optional() private readonly pipeline?: PipelineService,
  ) {}

  async breakDown(userId: string, projectId: string, script: string): Promise<{ shotList: ShotList; repairs: number }> {
    await this.assertProject(userId, projectId);
    if (this.pipeline) {
      await this.pipeline.startRun(projectId);
      await this.pipeline.record(projectId, "script", "succeeded", `${script.trim().split(/\s+/).length} words`);
    }
    try {
      const { value, repairs } = await this.llm.client.structured(ShotListSchema, {
        purpose: "shotlist",
        system: SHOTLIST_SYSTEM,
        prompt: shotlistPrompt(script),
        projectId,
        check: checkShotList,
      });
      await this.pipeline?.record(projectId, "shotlist", "succeeded", `${value.shots.length} shots · ${value.characters.length} characters${repairs ? ` · ${repairs} repair(s)` : ""}`);
      return { shotList: value, repairs };
    } catch (err) {
      throw llmHttpError(err);
    }
  }

  async approve(userId: string, projectId: string, shotList: ShotList) {
    await this.assertProject(userId, projectId);
    const problems = checkShotList(shotList); // the user may have edited it into an invalid state
    if (problems.length) throw new UnprocessableEntityException({ message: problems[0], errors: problems });

    return this.prisma.db.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      if ((await tx.node.count({ where: { projectId } })) > 0) {
        // a previous Approve built the graph but generating never started (e.g. too few credits):
        // nothing was generated or paid for, so rebuild from the current plan instead of refusing
        if ((await tx.job.count({ where: { projectId } })) > 0) {
          throw new ConflictException("this project already has nodes; Quickstart builds into an empty canvas");
        }
        await tx.node.deleteMany({ where: { projectId } }); // edges cascade
      }
      return buildGraph(tx, projectId, shotList);
    });
  }

  /**
   * Follow-up plan on a project that already has a graph: bring the graph in line with the
   * new plan, inside the caller's transaction (project lock held). Unchanged characters,
   * places and shots keep their nodes, params and seeds, so their content hash is the same
   * and their outputs are reused; only what the plan changed goes stale (or is new).
   * Matching: characters/places by name, shots by position.
   */
  async syncIn(tx: Prisma.TransactionClient, projectId: string, shotList: ShotList) {
    const problems = checkShotList(shotList);
    if (problems.length) throw new UnprocessableEntityException({ message: problems[0], errors: problems });
    await syncGraph(tx, projectId, shotList);
  }

  private async assertProject(userId: string, projectId: string) {
    const p = await this.prisma.db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
    if (!p) throw new NotFoundException("project not found");
  }
}

/**
 * character / location -> keyframe -> shot video -> final film.
 * One transaction: either the whole graph appears or none of it.
 */
async function buildGraph(tx: Prisma.TransactionClient, projectId: string, list: ShotList) {
  await syncGraph(tx, projectId, list); // one code path for new and revised plans
  return { nodes: await tx.node.count({ where: { projectId } }), edges: await tx.edge.count({ where: { projectId } }) };
}

/** identity references (recurring people and subjects only), and the location plates from user photos */
function identityItems(list: ShotList) {
  const ids = identityIds(list);
  const ref = (id: string) => list.references.find((r) => r.targetId === id && (r.role === "character" || r.role === "subject"));
  // ViMax portraits: the front one for every recurring person, plus the side/back views the
  // reference selector picked for some shot (made from the front one: same face and clothes)
  const views = (id: string) => (["side", "back"] as const).filter((v) => list.shots.some((s) => s.refs?.views.some((x) => x.characterId === id && x.view === v)));
  return [
    ...list.characters.filter((c) => ids.has(c.id)).map((c) => ({ id: c.id, name: c.name, params: { description: characterDescription(c), style: "", kind: "person" as const, ...(ref(c.id) ? { referenceAssetKey: ref(c.id)!.assetKey } : {}) } })),
    ...list.characters.filter((c) => ids.has(c.id)).flatMap((c) => views(c.id).map((v) => ({ id: `${c.id}:${v}`, name: `${c.name} (${v})`, front: c.id, params: { description: characterDescription(c), style: "", kind: "person" as const, view: v } }))),
    // E1/E2: a mentioned product's printed label rides on its reference node (the gate reads every frame against it)
    ...list.subjects.filter((x) => ids.has(x.id)).map((x) => { const r = ref(x.id); return { id: x.id, name: x.name, params: { description: `${x.name}: ${x.description}`, style: "", kind: r?.labelText ? ("product" as const) : x.kind, ...(r ? { referenceAssetKey: r.assetKey } : {}), ...(r?.labelText ? { labelText: r.labelText } : {}) } }; }),
  ];
}

/** A keyframe: its planned first frame (R3), and one-shot people/subjects as text (no reference image). */
function keyframeParams(shot: ShotList["shots"][number], list: ShotList) {
  const ids = identityIds(list);
  const others = [
    ...list.characters.filter((c) => shot.characterIds.includes(c.id) && !ids.has(c.id)).map((c) => characterDescription(c)),
    ...list.subjects.filter((x) => shot.subjectIds.includes(x.id) && !ids.has(x.id)).map((x) => `${x.name}: ${x.description}`),
  ];
  const style = list.references.find((r) => r.role === "style");
  // identity drift until A5: every person shown carries their appearance lock in the prompt, and
  // each named accessory is checked by the judge
  const shown = list.characters.filter((c) => shot.characterIds.includes(c.id));
  const accessories = shown.flatMap((c) => (c.appearance.accessories ?? []).map((a) => `${c.name}: ${a}`));
  return {
    action: shot.action, camera: shot.camera, firstFrame: shot.firstFrame, angle: shot.angle, people: shot.characterIds.length,
    // Part C Script mode: the user's own words for this shot, verbatim (absent in Idea mode: node hashes unchanged)
    ...(shot.scriptText ? { scriptText: shot.scriptText } : {}),
    ...(shot.cameraMoveText ? { cameraMoveText: shot.cameraMoveText } : {}), // the user's camera words reach the keyframe too
    ...(shot.framingText ? { framingText: shot.framingText } : {}), ...(shot.emotion ? { emotion: shot.emotion } : {}),
    facing: shot.facing, ...(shown.length ? { appearances: shown.map((c) => characterDescription(c)) } : {}), ...(accessories.length ? { accessories } : {}),
    ...(others.length ? { others } : {}), ...(style ? { styleAssetKey: style.assetKey } : {}),
    // Part B: a v2 plan's keyframe prompt is compiled from this resolved spec (absent on older plans: hashes unchanged)
    ...(usesSpec(list) ? { spec: resolveSpec(list, shot) } : {}),
    // lip-sync stream: a speaking shot's first frame shows a readable mouth (undefined = removed on an update)
    // (a voice-over line, GAPS_1126 #9, has no mouth to show: no speaking frame)
    speaking: (() => { const sp = speechForShot(list, shot.id); return sp && !sp.voiceOver ? true : undefined; })(),
  };
}

type Tx = Prisma.TransactionClient;

/** Ambient shots are rendered by the living-still renderer instead of a video model. */
const LIVING_STILL = "still:ffmpeg";
/** A location whose image is the user's own photo (role "location"): copied, not generated. */
const UPLOAD = "upload:reference";
/** WORKFLOWS_PLAN §4h: a real-footage shot's keyframe (its last frame) and clip (the segment), cut by ffmpeg at $0 */
export const REAL_FRAME = "real:frame";
export const REAL_CLIP = "real:clip";
/** GAPS_1126 #1: the only video model that takes the user's reference video / audio (Seedance i2v and Kling 3 take none). */
export const takesRefMedia = (modelId: string | null | undefined) => modelId === `fal:${SEEDANCE_REFERENCE_MODEL}`;
/**
 * The node's refMedia: on Seedance reference-to-video, the shot's media; on "best value" (fal:mix, Shayan 2026-11-26,
 * Leftovers L1) only a premium shot (hero / real hit / impossible element) that has a motion reference VIDEO: the mix then
 * routes it to reference-to-video (mixReferenceShot). Every other node: none (params and hash unchanged).
 */
export function refMediaParam(list: ShotList, shot: ShotList["shots"][number], modelId: string | null | undefined) {
  if (takesRefMedia(modelId)) return refMediaFor(list, shot.id, true);
  // H3 route (2026-11-29): the motion / structure video segment only (H3 Max r2v takes reference videos; the speaking
  // slice is lip-synced afterwards, never sent as reference audio)
  if (modelId === FAL_H3_ID) { const m = refMediaFor(list, shot.id, true); return m?.videos?.length ? { videos: m.videos } : undefined; }
  if (modelId !== FAL_MIX_ID || !usesSpec(list)) return undefined;
  const refMedia = refMediaFor(list, shot.id, true);
  return refMedia && mixReferenceShot({ spec: resolveSpec(list, shot), refMedia }) ? refMedia : undefined;
}
/** fal:h3 only: `userRefs` when the shot carries the user's references (FalH3Adapter routes on it). */
export function userRefsParam(list: ShotList, shot: ShotList["shots"][number], modelId: string | null | undefined): { userRefs?: ReturnType<typeof shotUserRefs> } {
  if (modelId !== FAL_H3_ID) return {};
  const refs = shotUserRefs(list, shot.id);
  return refs.length ? { userRefs: refs } : {};
}
const videoParams = (shot: ShotList["shots"][number], list: ShotList, modelId?: string | null) => ({
  motionPrompt: shot.action, durationSec: shot.durationSec,
  // light lock: the scene's light line, word for word as in the keyframe; and the shot size for the lens
  ...(() => { const light = list.locations.find((l) => l.id === shot.locationId)?.light; return light ? { light } : {}; })(),
  camera: shot.camera,
  // where the people look in the clip (never the camera unless the shot asks): Wan's eye line
  ...(() => { const e = shot.characterIds.length ? eyeLineFor(shot.firstFrame, shot.action) : undefined; return e ? { eyeLine: e } : {}; })(),
  ...(shot.motion === "ambient" ? { motion: "ambient" as const } : {}),
  ...(shot.cameraMove && shot.cameraMove !== "static" ? { cameraMove: shot.cameraMove } : {}),
  ...(shot.cameraMoveText ? { cameraMoveText: shot.cameraMoveText } : {}),
  ...(shot.framingText ? { framingText: shot.framingText } : {}),
  // Part B: a v2 plan's Wan prompt is compiled from this resolved spec
  ...(usesSpec(list) ? { spec: resolveSpec(list, shot) } : {}),
  // lip-sync stream: the slice of the user's recording this clip is lip-synced to after it is made (worker)
  // GAPS_1126 #9: an AI-voiced line says so (tts), and a voice-over line is placed in the mix but never lip-synced
  ...(() => { const sp = speechForShot(list, shot.id); return sp ? { speech: { assetId: sp.assetId, ...(sp.assetKey ? { assetKey: sp.assetKey } : {}), inSec: sp.inSec, outSec: sp.outSec, source: sp.source, ...(sp.tts ? { tts: true } : {}), ...(sp.voiceOver ? { voiceOver: true } : {}) } } : {}; })(),
  // GAPS_1126 #1: the user's reference video segment / recording slice, only on a Seedance reference-to-video node and
  // only for a shot that has one (every other node: no key, so its params and hash are unchanged). The files go to fal
  // at job time (worker generation/refMedia.ts), never here.
  ...(() => { const refMedia = refMediaParam(list, shot, modelId); return refMedia ? { refMedia } : {}; })(),
  // H3 route (fal:h3 only): the user's own references in this shot (shotUserRefs) -> H3 Max reference-to-video; none
  // -> H3 Max Turbo image-to-video. Every other model: no key (params and hash unchanged).
  ...userRefsParam(list, shot, modelId),
  // gaps #19 / #20 (off by default: WORLD_EDIT=1 / PERFORMANCE_TRANSFER=1): an M1 world-B shot edits the real video's
  // segment under it; a shot with the user's own performance clip drives its keyframe with it. Off, or a shot without
  // one: no key (params and hash unchanged). The worker falls back to the generated clip on any problem.
  ...altRouteParams(list, shot.id, process.env),
});
/** A place: description + its own light + indoor/outdoor (ROADMAP R2: no fixed lighting phrase). */
const locationParams = (l: ShotList["locations"][number], list?: ShotList) => ({
  description: `${l.name}: ${l.description}`,
  ...(() => {
    const plate = list?.references.find((r) => r.role === "location" && r.targetId === l.id);
    return plate ? { assetKey: plate.assetKey, ...(plate.people ? { platePeople: plate.people } : {}) } : {};
  })(),
  ...(l.interior !== undefined ? { interior: l.interior } : {}),
  ...(l.light ? { light: l.light } : {}),
  ...(l.crowd ? { crowd: true } : {}),
  // A2: the place's everyday life (default on for public places): the plate shows it, the judge expects it
  ...(() => { const life = placeLife(l); return life ? { life } : {}; })(),
  // F: the place's ensemble extras and the period (the place's own, else the film's)
  ...(l.extras?.length ? { extras: l.extras } : {}),
  ...((l.era ?? list?.era) ? { era: (l.era ?? list?.era)! } : {}),
});

/** Follow-up: update a shot video's params and (live <-> ambient) its renderer; unchanged = same hash. */
async function setVideo(tx: Tx, node: NodeRow, shot: ShotList["shots"][number], list: ShotList) {
  const next: Record<string, unknown> = { ...(node.params as Record<string, unknown>), motionPrompt: shot.action, durationSec: shot.durationSec };
  if (shot.motion === "ambient") next.motion = "ambient"; else delete next.motion;
  for (const k of ["cameraMove", "cameraMoveText", "framingText", "light", "camera", "eyeLine", "spec", "speech", "refMedia", "worldEdit", "performance", "userRefs"] as const) delete next[k];
  // every shot is a video-model clip (supervisor review P0.2: the living still jittered and moved off its
  // keyframe); a node left on the still from an older plan goes back to the live model (gap 3: asked only then, so an
  // unavailable pick refuses only when a node would really move to it)
  const want = node.modelId === LIVING_STILL ? defaultModel("shot_video", (await tx.project.findUnique({ where: { id: node.projectId }, select: { videoModelId: true } }))?.videoModelId) : null;
  Object.assign(next, videoParams(shot, list, want?.modelId ?? node.modelId));
  if (stableJson(next) !== stableJson(node.params)) await tx.node.update({ where: { id: node.id }, data: { params: next as Prisma.InputJsonValue } });
  if (want && want.modelId !== node.modelId) await tx.node.update({ where: { id: node.id }, data: want });
}
type NodeRow = Awaited<ReturnType<Tx["node"]["findMany"]>>[number];

/** Update params only when they really changed (same params -> same hash -> output reused). */
async function setParams(tx: Tx, node: NodeRow, params: Record<string, unknown>) {
  const next = { ...(node.params as Record<string, unknown>), ...params }; // keeps extras like tier: "final"
  if (stableJson(next) !== stableJson(node.params)) await tx.node.update({ where: { id: node.id }, data: { params: next as Prisma.InputJsonValue } });
}

/**
 * PHASE 4 free continuity option (docs/EDITOR_PASS.md §7, behind CONTINUITY_LAST_FRAME=1): a shot that
 * continues the previous one gets the edge previous shot_video -> its shot_keyframe, so the DAG makes the
 * previous clip first and the keyframe is drawn from its trimmed last frame. The plan field itself never
 * enters node params (they are hashed): only the continuing shot's keyframe (and what follows from it)
 * gets a new hash, never every shot. Stale edges go first, so a reordered plan can never form a cycle.
 */
async function syncContinuityEdges(tx: Tx, projectId: string, shots: ShotList["shots"], keyframes: { id: string; type: string }[], videos: { id: string; type: string }[], on: boolean) {
  const want = on ? shots.flatMap((sh, i) => (i > 0 && sh.continues && shots[i - 1]!.locationId === sh.locationId ? [{ from: videos[i - 1]!, to: keyframes[i]! }] : [])) : [];
  const existing = await tx.edge.findMany({ where: { projectId, from: { type: "shot_video" }, to: { type: "shot_keyframe" } } });
  const stale = existing.filter((e) => !want.some((w) => w.from.id === e.fromNodeId && w.to.id === e.toNodeId));
  if (stale.length) await tx.edge.deleteMany({ where: { id: { in: stale.map((e) => e.id) } } });
  for (const w of want) if (!existing.some((e) => e.fromNodeId === w.from.id && e.toNodeId === w.to.id)) await connectIn(tx, projectId, w.from, w.to);
}

/**
 * Portal film (world_swap): the shot after a world swap gets the edge previous shot_keyframe -> its shot_keyframe, so
 * its keyframe is made after that one and EDITS it (the anchor object + person stay exactly in place; worker
 * generation/anchorLock.ts). Plan-derived, never a param: only that shot's keyframe (and what follows from it) gets a
 * new hash. Stale edges go first, so a reordered plan can never form a cycle.
 */
async function syncAnchorEdges(tx: Tx, projectId: string, shots: ShotList["shots"], keyframes: { id: string; type: string }[]) {
  const at = new Map(shots.map((s, i) => [s.id, i]));
  const want = anchorLockedPairs(shots).map((p) => ({ from: keyframes[at.get(p.from)!]!, to: keyframes[at.get(p.to)!]! }));
  const existing = await tx.edge.findMany({ where: { projectId, from: { type: "shot_keyframe" }, to: { type: "shot_keyframe" } } });
  const stale = existing.filter((e) => !want.some((w) => w.from.id === e.fromNodeId && w.to.id === e.toNodeId));
  if (stale.length) await tx.edge.deleteMany({ where: { id: { in: stale.map((e) => e.id) } } });
  for (const w of want) if (!existing.some((e) => e.fromNodeId === w.from.id && e.toNodeId === w.to.id)) await connectIn(tx, projectId, w.from, w.to);
}

/** A bridge clip node (params.bridge): a shot_video made from A's video + B's keyframe, never a shot of its own. */
const isBridgeNode = (n: { params: unknown }) => !!(n.params as { bridge?: unknown } | null)?.bridge;

/**
 * Part 3 morph + portal film item 3: every morph / world swap gets a bridge clip node when bridges are on
 * (renderRouteFor(plan).bridges: PREMIUM_VIDEO=all or the preset's veo-flf -> Veo first + last frame, MORPH_BRIDGES=1 -> Wan FLF): a shot_video with
 * params.bridge {from, to, kind}, its parents A's shot_video (last frame) + B's shot_keyframe (first frame), an optional
 * input of the film (a failed bridge never blocks it: the edit cuts hard). planKey "<from>><to>". Bridges no longer
 * planned (or bridges off) are removed.
 */
async function syncBridges(tx: Tx, projectId: string, list: ShotList, keyframes: Map<string, { id: string; type: string }>, videos: Map<string, { id: string; type: string }>, film: { id: string; type: string }, on: boolean) {
  const want = on ? morphBridges(list) : [];
  const existing = (await tx.node.findMany({ where: { projectId, type: "shot_video" } })).filter(isBridgeNode);
  const keyOf = (b: { from: string; to: string }) => `${b.from}>${b.to}`;
  await tx.node.deleteMany({ where: { id: { in: existing.filter((n) => !want.some((w) => keyOf(w) === n.planKey)).map((n) => n.id) } } });
  for (const w of want) {
    const from = videos.get(w.from), to = keyframes.get(w.to);
    if (!from || !to) continue;
    // WORKFLOWS_PLAN §4c: a transition film's world switch: Veo's negative prompt + the preset's bridge tier (only these
    // plans get the new params, so every other film's bridge nodes keep their hashes)
    const switchParams = list.style === "transition" ? { bridgeNegative: TRANSITION_BRIDGE_NEGATIVE, ...(() => { const t = renderRouteFor(list, process.env).bridgeTier; return t !== "fast" ? { bridgeTier: t } : {}; })() } : {};
    const params = { motionPrompt: bridgePrompt(list, w.from, w.to, w.kind), bridgePrompt: bridgePrompt(list, w.from, w.to, w.kind), bridge: { from: w.from, to: w.to, kind: w.kind }, durationSec: Math.max(1, Math.round(w.sec)), ...switchParams };
    let node: { id: string; type: string } | undefined = existing.find((n) => n.planKey === keyOf(w));
    if (node) await setParams(tx, node as NodeRow, params);
    else node = await createNodeIn(tx, projectId, "shot_video", params, undefined, keyOf(w));
    const into = await tx.edge.findMany({ where: { toNodeId: node.id } });
    const stale = into.filter((e) => e.fromNodeId !== from.id && e.fromNodeId !== to.id);
    if (stale.length) await tx.edge.deleteMany({ where: { id: { in: stale.map((e) => e.id) } } });
    for (const p of [to, from]) if (!into.some((e) => e.fromNodeId === p.id)) await connectIn(tx, projectId, p, node);
    if (!(await tx.edge.findFirst({ where: { fromNodeId: node.id, toNodeId: film.id } }))) await connectIn(tx, projectId, node, film);
  }
}

async function syncGraph(tx: Tx, projectId: string, list: ShotList) {
  const nodes = await tx.node.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } });
  const edges = await tx.edge.findMany({ where: { projectId } });
  const of = (type: string) => nodes.filter((n) => n.type === type);
  const nameOf = (n: NodeRow) => String((n.params as { description?: string }).description ?? "").split(":")[0]!.trim().toLowerCase();
  const remove = async (ids: string[]) => { if (ids.length) await tx.node.deleteMany({ where: { id: { in: ids } } }); };

  // characters + places: match by name
  const refs = async (type: "character_sheet" | "location_ref", items: { id: string; name: string; params: Record<string, unknown> }[]) => {
    const existing = of(type);
    const used = new Set<string>();
    const map = new Map<string, { id: string; type: string }>();
    for (const it of items) {
      const hit = existing.find((n) => !used.has(n.id) && n.planKey === it.id)
        ?? existing.find((n) => !used.has(n.id) && !n.planKey && nameOf(n) === it.name.trim().toLowerCase());
      if (hit) { used.add(hit.id); await setParams(tx, hit, it.params); if (hit.planKey !== it.id) await tx.node.update({ where: { id: hit.id }, data: { planKey: it.id } }); map.set(it.id, hit); }
      else map.set(it.id, await createNodeIn(tx, projectId, type, it.params, undefined, it.id));
    }
    await remove(existing.filter((n) => !used.has(n.id)).map((n) => n.id));
    return map;
  };
  const items = identityItems(list);
  const chars = await refs("character_sheet", items);
  // side/back portraits are made from the front one
  for (const it of items) {
    const front = (it as { front?: string }).front;
    if (!front || !chars.has(front)) continue;
    const from = chars.get(front)!, to = chars.get(it.id)!;
    if (!edges.some((e) => e.fromNodeId === from.id && e.toNodeId === to.id)) await connectIn(tx, projectId, from, to);
  }
  const locs = await refs("location_ref", list.locations.map((l) => ({ id: l.id, name: l.name, params: locationParams(l, list) })));
  // a user's photo as the location plate is used as it is: no generation ($0)
  for (const l of list.locations) {
    const n = locs.get(l.id)!;
    const uploaded = !!list.references.find((r) => r.role === "location" && r.targetId === l.id);
    await tx.node.update({ where: { id: n.id }, data: uploaded ? { modelId: UPLOAD, provider: "upload" } : {} });
  }

  // shots: by plan id first (stable across edits: inserting a shot 1 moves nobody), then by
  // position among the shots that have no id match
  let film: { id: string; type: string } | undefined = of("final_film")[0];
  const order = ((film && (nodes.find((n) => n.id === film!.id)!.params as { shotOrder?: string[] }).shotOrder) ?? []).filter((id) => nodes.some((n) => n.id === id));
  const videosInOrder = [...order.map((id) => nodes.find((n) => n.id === id)!), ...of("shot_video").filter((v) => !order.includes(v.id) && !isBridgeNode(v))];
  const pairs = videosInOrder.map((video) => ({ video, keyframe: nodes.find((n) => n.type === "shot_keyframe" && edges.some((e) => e.fromNodeId === n.id && e.toNodeId === video.id)) }));
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const claimed = new Set<string>();
  const byId = new Map(shots.map((sh) => {
    const p = pairs.find((x) => x.video.planKey === sh.id && !claimed.has(x.video.id));
    if (p) claimed.add(p.video.id);
    return [sh.id, p] as const;
  }));
  const free = pairs.filter((p) => !claimed.has(p.video.id) && !p.video.planKey); // legacy nodes without ids: by position
  for (const sh of shots) if (!byId.get(sh.id) && free.length) { const p = free.shift()!; claimed.add(p.video.id); byId.set(sh.id, p); }
  const videos: { id: string; type: string }[] = [];
  const keyframes: { id: string; type: string }[] = [];
  const projectVideoModel = (await tx.project.findUnique({ where: { id: projectId }, select: { videoModelId: true } }))?.videoModelId;
  for (const shot of shots) {
    const old = byId.get(shot.id);
    let kf: { id: string; type: string }, video: { id: string; type: string };
    if (old?.keyframe) {
      await setParams(tx, old.keyframe, keyframeParams(shot, list));
      await setVideo(tx, old.video, shot, list);
      if (old.video.planKey !== shot.id) await tx.node.updateMany({ where: { id: { in: [old.video.id, old.keyframe.id] } }, data: { planKey: shot.id } });
      kf = old.keyframe; video = old.video;
    } else {
      if (old) await remove([old.video.id]);
      kf = await createNodeIn(tx, projectId, "shot_keyframe", keyframeParams(shot, list), undefined, shot.id);
      video = await createNodeIn(tx, projectId, "shot_video", videoParams(shot, list, defaultModel("shot_video", projectVideoModel).modelId), undefined, shot.id);
      await connectIn(tx, projectId, kf, video);
    }
    // the keyframe's inputs: exactly this shot's characters + place
    // the selector's portrait view per person (front when it chose none)
    const viewOf = (c: string) => shot.refs?.views.find((v) => v.characterId === c)?.view ?? "front";
    const sheetOf = (c: string) => (viewOf(c) !== "front" && chars.get(`${c}:${viewOf(c)}`)) || chars.get(c)!;
    const want = [...[...shot.characterIds, ...shot.subjectIds].filter((c) => chars.has(c)).map(sheetOf), ...(shot.locationId ? [locs.get(shot.locationId)!] : [])];
    const into = await tx.edge.findMany({ where: { toNodeId: kf.id }, include: { from: { select: { type: true } } } });
    const stale = into.filter((e) => (e.from.type === "character_sheet" || e.from.type === "location_ref") && !want.some((w) => w.id === e.fromNodeId));
    if (stale.length) await tx.edge.deleteMany({ where: { id: { in: stale.map((e) => e.id) } } });
    for (const w of want) if (!into.some((e) => e.fromNodeId === w.id)) await connectIn(tx, projectId, w, kf);
    // WORKFLOWS_PLAN §4h (Phase 6d): a real-footage shot is cut from the user's own video ($0): never generated
    const real = shot.spec?.realFootage;
    if (real) {
      for (const [n, model] of [[kf, REAL_FRAME], [video, REAL_CLIP]] as const) {
        const row = await tx.node.findUniqueOrThrow({ where: { id: n.id } });
        await setParams(tx, row, { realFootage: real });
        if (row.modelId !== model) await tx.node.update({ where: { id: n.id }, data: { modelId: model, provider: "real" } });
      }
    }
    videos.push(video);
    keyframes.push(kf);
  }
  await syncContinuityEdges(tx, projectId, shots, keyframes, videos, continuityLastFrameOn(process.env));
  await syncAnchorEdges(tx, projectId, shots, keyframes);
  // shots the new plan dropped
  await remove(pairs.filter((p) => !claimed.has(p.video.id)).flatMap((p) => [p.video.id, ...(p.keyframe ? [p.keyframe.id] : [])]));

  if (!film) film = await createNodeIn(tx, projectId, "final_film", { shotOrder: videos.map((v) => v.id) });
  else await setParams(tx, nodes.find((n) => n.id === film!.id)!, { shotOrder: videos.map((v) => v.id), onlyOrdered: false });
  const intoFilm = await tx.edge.findMany({ where: { toNodeId: film.id } });
  for (const v of videos) if (!intoFilm.some((e) => e.fromNodeId === v.id)) await connectIn(tx, projectId, v, film);
  await syncBridges(tx, projectId, list, new Map(shots.map((s, i) => [s.id, keyframes[i]!])), new Map(shots.map((s, i) => [s.id, videos[i]!])), film, !!renderRouteFor(list, process.env).bridges); // the plan's preset + env overrides (WORKFLOWS_PLAN Phase 2), as the estimate
  await tx.project.update({ where: { id: projectId }, data: { title: list.title } });
}
