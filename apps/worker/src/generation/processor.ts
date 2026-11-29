import { appendFalSpend, KlingAdapter, MODAL_IMAGE_MODEL_ID, modalAppNameFromUrl, modalBreaker, nextUtcReset, NotDeployedError, PermanentError, ProviderQuotaError, SeedanceAdapter } from "@frameloop/providers";
import { ledgerPath } from "@frameloop/llm";
import { clipFrameAt, extractFrames, probeVideo } from "../media/frames";
import { bestOfShot, CANCELLED_BY_USER, clipRetakeOn, multiShotOn, faceModelOn, compileNegative, imageSizeFor, keyframeGateReason, setContinuityRetryLine, videoSizeFor, type ResolvedSpec } from "@frameloop/shared";
import { checkClip, clipResultData, takeCheckOf, type ClipCheck } from "../continuity/processor";
import { bestOfTwo, retakeOnce, type PickOpts } from "../continuity/retake";
import { actionOf, knownProblems, pickClipTake, promptRetakeOn, retakePrompt, type ClipPick, type RetakePlan, type TakePrompt } from "../continuity/promptRetake";
import { videoJudgeMaxBytes, videoJudgeOn } from "../continuity/videoJudge";
import { DelayedError, type Job as BullJob } from "bullmq";
import type { Deps } from "../deps";
import { publish } from "../events";
import { completeJob, failJob } from "./finalize";
import { fetchOutput, pollUntilDone } from "./poll";
import { buildGenInput } from "./prompt";
import { memoryFor, memoryPromptsOn } from "../memory/retrieve";
import { gateKeyframe, gateRecord, JudgeQuotaError, keyframeGateOn, priorStateFor } from "./keyframeGate";
import { isTextProblem, keepTextFlagged, textRetryLine } from "./textGate";
import { keyframeTextFallback, keyframeTextFallbackOf, NO_TEXT_LINE, recordTextFallback, textDroppedBy, withoutPlannedText, type TextFallbackRecord } from "./textFallback";
import { compositeKeyframe } from "../assembly/textFallback";
import { gateTries, parentState, referenceRetryLine, stateConflictRefs, thirdTry, whenAllTriesFail } from "./referencePolicy";
import { BATCH_MAX_WAIT_MS, BATCH_POLL_MS, batchedOnModal, batchReleased, candidateKey, readBatch, writeBatch, type BatchState } from "./batch";
import { pickBetter } from "../continuity/judge";
import { renderPreviews } from "./preview";
import { previousShotLastFrame, type LastFrame } from "./lastFrame";
import { anchorParent } from "./anchorLock";
import { outputKey, projectHashes } from "@frameloop/db";
import { env } from "../env";
import { pauseForNetwork } from "../network";
import { wanCamRoute } from "./wanCamRoute";
import { filmHasRoom } from "./filmBudget";
import { applyFaceModel } from "./faceModel";
import { lipSyncClip } from "./lipSyncStep";
import { premiumVideoRoute, veoFallbackRecord, veoScopeForJob, veoFallsBack } from "./veoAdapter";
import { realFrame, realSegment } from "../media/realFootage";
import { needsPhoto } from "./identityGate";
import { geminiImageRoute } from "./geminiImageAdapter";
import { falImageRoute } from "./falImageRoute";
import { chainedFrame, falTarget, nextShotContinues, takesReferenceImages, type ChainRecord } from "./chainFrame";
import { uploadRefMedia } from "./refMedia";
import { identityElementsOn, klingElementsForShot } from "./identityElements";
import { callMultiShot, groupRecord, hashesOf, multiShotDecision, multiShotFor, useMultiShotPart, type MsDecision } from "./multiShot";
import { altClip, altRecordKey, keepAltClip, type AltClipRecord } from "./videoEditStep";

const PARENT_WAIT_MS = 2_000;
type Gate = Awaited<ReturnType<typeof gateKeyframe>>;
type Generated = { id: string; status: { state: "succeeded" | "failed" | "queued" | "running"; outputUrl?: string; costUsd?: number; error?: string }; bytes: Buffer };
// generous: a parent may sit in waiting_quota until the next daily reset
const MAX_PARENT_WAIT_MS = 48 * 60 * 60_000;

/**
 * Generation worker body (SPEC §5.7):
 * load node + parent outputs -> pick adapter -> submit -> poll -> download into MinIO
 * -> outputHash -> capture credits. Errors are classified by the caller (handleGeneration).
 */
export async function processGeneration(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  const { prisma } = deps;
  const job = await prisma.job.findUnique({ where: { id: bull.data.jobId }, include: { node: true } });
  if (!job || job.status === "succeeded" || job.status === "failed") return; // already handled

  const log = deps.logger.child({ jobId: job.id, nodeId: job.nodeId, projectId: job.projectId });
  const allParents = (await prisma.edge.findMany({ where: { toNodeId: job.nodeId }, include: { from: true } })).map((e) => e.from);
  // a keyframe whose location image failed its checks goes on without it (the prompt still describes
  // the place); the job records it, so the ledger says what happened. A failed REFERENCE (character sheet)
  // blocks it: a reference that failed its check is never used (parentState, Desert Sunset item 1)
  const ps = parentState(job.node.type, allParents);
  const droppedLocation = ps.dropped;
  const parents = ps.use;

  // Parents first. A parent that is still generating: wait (re-check in 2s).
  // A parent that is not generating and has no valid output: this job cannot run.
  if (ps.blocked || ps.waiting.length > 0) {
    const blocked = ps.blocked;
    if (blocked) throw new PermanentError(`input ${blocked.type} ${blocked.id} is ${blocked.status}, not generated${blocked.type === "character_sheet" && blocked.status === "failed" ? " (a reference that failed its check is never used)" : ""}`);
    if (Date.now() - job.createdAt.getTime() > MAX_PARENT_WAIT_MS) throw new PermanentError("waited too long for inputs");
    await bull.moveToDelayed(Date.now() + PARENT_WAIT_MS, token);
    throw new DelayedError(); // tells BullMQ "moved to delayed", not a failure
  }

  // Part D storyboard gate (the API never queues this; a job from before the gate is refused here too)
  const gate = keyframeGateReason(job.node.type, allParents);
  if (gate) throw new StoryboardGateError(gate);

  // WORKFLOWS_PLAN §4h (Phase 6d): a segment of the user's real video: the keyframe is its last frame, the clip the
  // segment itself (ffmpeg, $0, no model, no judge: it is real footage)
  if (job.node.modelId === "real:frame" || job.node.modelId === "real:clip") {
    const rf = (job.node.params as { realFootage?: { assetKey: string; inSec: number; outSec: number } }).realFootage;
    if (!rf) throw new PermanentError("real footage shot without its segment (params.realFootage)");
    await prisma.job.update({ where: { id: job.id }, data: { status: "running", startedAt: new Date(), attempts: { increment: 1 }, request: { modelId: job.node.modelId, realFootage: rf } } });
    const source = await deps.storage.get(rf.assetKey);
    if (job.node.modelId === "real:frame") await completeJob(deps, job.id, { bytes: await realFrame(source, rf.outSec), ext: "png", contentType: "image/png", costUsd: 0 });
    else await completeJob(deps, job.id, { bytes: await realSegment(source, rf.inSec, rf.outSec), ext: "mp4", contentType: "video/mp4", costUsd: 0 });
    return;
  }
  // the user's own photo as the location plate (role "location"): copied as it is, $0, no judge
  if (job.node.modelId === "upload:reference") {
    const key = String((job.node.params as { assetKey?: string }).assetKey ?? "");
    await prisma.job.update({ where: { id: job.id }, data: { status: "running", startedAt: new Date(), attempts: { increment: 1 }, request: { modelId: job.node.modelId, referenceAssetKeys: [key] } } });
    const bytes = await deps.storage.get(key);
    const png = await toPng(bytes);
    await completeJob(deps, job.id, { bytes: png, ext: "png", contentType: "image/png", costUsd: 0 });
    return;
  }

  // Veo first (A1 / Part 6): PREMIUM_VIDEO=all -> every shot video on Veo 3.1 Fast, =hero (or PREMIUM_HERO=1) -> the
  // film's ONE hero close-up; after one non-quota Veo failure the shot falls back to Wan once (recorded). Otherwise 4b in
  // films: a WAN_CAM move with a pose file goes to the camera-control model (WAN_CAM_ENABLED=1; never with
  // PREMIUM_VIDEO=all); else today's Wan. Chosen once per job, so CLIP_RETAKE and "Retake clip" route the same.
  const wanAdapter = deps.registry.get(job.node.modelId);
  // WORKFLOWS_PLAN Phase 2: the scope comes from this shot's workflow preset + the env overrides (veoScopeForJob)
  // a film where the user picked Seedance (fal:) keeps its clips on Seedance: no Veo clip route (bridges still may use Veo)
  const scoped = veoScopeForJob(job.node, allParents, !!deps.veo, process.env);
  const { veoBridges } = scoped;
  const veoScope = job.node.modelId.startsWith("fal:") ? undefined : scoped.scope;
  const heroRoute = premiumVideoRoute(job, veoScope, { veoBridges });
  const camRoute = wanCamRoute(job.node, process.env, {
    has: (id) => deps.registry.has(id),
    stopped: () => modalBreaker(modalAppNameFromUrl(process.env.MODAL_WANCAM_URL ?? "") ?? "frameloop-wancam").isTripped,
  });
  const useCam = heroRoute.route !== "veo" && veoScope !== "all" && camRoute.route === "wancam";
  // parity P1 (KEYFRAME_ENGINE=gemini + Vertex): portraits, plates and keyframes from Gemini's image model
  // cheap setup (2026-11-29): a film whose clips are on fal H3 / mix makes its stills on the fal image model (FAL_KEY
  // set; FAL_IMAGE_MODEL, default Seedream 5 Lite), before the Gemini route
  const filmVideoModelId = deps.falImage && job.node.type !== "shot_video" ? (await prisma.project.findUnique({ where: { id: job.projectId }, select: { videoModelId: true } }))?.videoModelId : undefined;
  const onFalImage = falImageRoute(job, filmVideoModelId, !!deps.falImage);
  const onGemini = !onFalImage && geminiImageRoute(job, !!deps.gimage);
  // both take whole portraits, the multi-reference prompt compiler and no Modal batching
  const richImage = onGemini || onFalImage;
  let adapter = onFalImage ? deps.falImage! : onGemini ? deps.gimage! : heroRoute.route === "veo" ? deps.veo! : useCam && camRoute.route === "wancam" ? deps.registry.get(camRoute.modelId) : wanAdapter;
  let veoFallback = (job.request as { veoFallback?: { reason: string; at: string } } | null)?.veoFallback;
  if (heroRoute.route === "veo") log.info({ modelId: adapter.id, wan: job.node.modelId, scope: veoScope }, veoScope === "all" ? "clip: Veo route (PREMIUM_VIDEO=all)" : "hero close-up: premium route (Veo)");
  else if (useCam && camRoute.route === "wancam") log.info({ move: camRoute.move, pose: camRoute.code }, "clip routed to camera control (modal:wancam)");
  // GAPS_1126 #2: a shot that continues the previous one in the same place, on a fal model, waits for the previous clip
  // (a soft dependency: no graph edge, no hash change) and then uses its last frame (chainFrame.ts). Waited too long:
  // it goes on without it (recorded).
  const falClip = job.node.type === "shot_video" && !onGemini ? falTarget(adapter, job.node.params as Record<string, unknown>) : undefined;
  let chain = falClip ? await chainedFrame(deps, job.node, falClip) : undefined;
  if (chain?.kind === "wait") {
    if (Date.now() - job.createdAt.getTime() <= MAX_PARENT_WAIT_MS) {
      await bull.moveToDelayed(Date.now() + PARENT_WAIT_MS, token);
      throw new DelayedError();
    }
    chain = { kind: "skip", record: { fromShotId: "previous", fromNodeId: chain.prevNodeId, notUsed: "waited too long for the previous clip" } };
  }
  const chainRecord: ChainRecord | undefined = chain?.kind === "use" || chain?.kind === "skip" ? chain.record : undefined;
  // Seedance image-to-video: ask for the last frame only when the next shot continues from this one (other requests unchanged)
  const returnLastFrame = falClip instanceof SeedanceAdapter && !falClip.reference ? await nextShotContinues(deps, job.node) : false;
  // GAPS_1126 #1: the user's reference video / audio, uploaded to fal storage once per job (retakes reuse the links)
  // (MiniMax H3 Max reference-to-video too: fal:h3's referenced shots, 2026-11-29)
  const takesRefs = takesReferenceImages(falClip);
  const hasRefMedia = !!(job.node.params as { refMedia?: unknown }).refMedia;
  let refMemo: ReturnType<typeof uploadRefMedia> | undefined;
  const refsOf = () => (refMemo ??= takesRefs && hasRefMedia ? uploadRefMedia(deps, job.node, (b, t, n) => falClip.upload(b, t, n)) : Promise.resolve(undefined));
  let refJobParams: Record<string, unknown> = {};
  // gap #14: Kling Elements for the shot's Library actors (consented photos; once per job, retakes reuse them; never a bridge)
  const onKling = falClip instanceof KlingAdapter && !(job.node.params as { bridge?: unknown }).bridge;
  const elementsOn = onKling && !!deps.identityElement && identityElementsOn(process.env);
  let elementsMemo: ReturnType<typeof klingElementsForShot> | undefined;
  const elementsOf = () => (elementsMemo ??= klingElementsForShot(deps, deps.identityElement!, { projectId: job.projectId, parents, spec: (job.node.params as { spec?: ResolvedSpec }).spec, model: (falClip as KlingAdapter).model }));
  // gap #10 (MULTI_SHOT=1, off by default; multiShot.ts): 2-3 continuing shots in one place made in ONE fal call
  let ms: MsDecision | undefined = falClip && multiShotOn(process.env) ? await multiShotFor(deps, job.node).then((c) => (c ? multiShotDecision(deps, job, c) : undefined)) : undefined;
  if (ms?.kind === "wait") {
    if (Date.now() - job.createdAt.getTime() <= MAX_PARENT_WAIT_MS) {
      await bull.moveToDelayed(Date.now() + PARENT_WAIT_MS, token);
      throw new DelayedError();
    }
    ms = { kind: "solo", ctx: ms.ctx, reason: "waited too long for the group's first shot" };
  }

  // only an open job starts: "Cancel film" may have closed it since it was read above
  const started = await prisma.job.updateMany({ where: { id: job.id, status: { in: ["queued", "running", "waiting_quota"] } }, data: { status: "running", startedAt: job.startedAt ?? new Date(), attempts: { increment: 1 } } });
  if (started.count === 0) return;
  await prisma.node.update({ where: { id: job.nodeId }, data: { status: "running" } });
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", progress: 0 });
  const cancelled = () => isCancelled(deps, job.id);
  // gaps #19 / #20 (WORLD_EDIT=1 / PERFORMANCE_TRANSFER=1): a world-B shot of an M1 film is the real segment edited into
  // the planned place; a shot with the user's performance clip drives its keyframe. Any problem = generated below
  // (recorded). Never on a re-entry that already submitted a generated clip, never a bridge.
  let altRecord: AltClipRecord | undefined;
  if (job.node.type === "shot_video" && !job.providerJobId && !(job.node.params as { bridge?: unknown }).bridge) {
    const falLine = (item: string, usd: number, source?: string) => appendFalSpend(ledgerPath(), { item, costUsd: usd, ...(source ? { source } : {}) });
    const alt = await altClip(deps, { id: job.id, projectId: job.projectId, nodeId: job.nodeId, planKey: job.node.planKey, params: job.node.params }, parents, {
      ledger: falLine,
      room: async (usd) => (await filmHasRoom(deps, job.projectId, job.id, { takeUsd: usd, spentThisJobUsd: 0, capUsd: env.FILM_BUDGET_USD })).ok,
    });
    if (alt?.bytes) {
      log.info({ altClip: alt.record }, `clip made from the user's own video (${alt.record.route})`);
      await keepAltClip(deps, { id: job.id, projectId: job.projectId, nodeId: job.nodeId, planKey: job.node.planKey, modelId: job.node.modelId, params: job.node.params }, { bytes: alt.bytes, costUsd: alt.costUsd, record: alt.record }, falLine);
      return;
    }
    if (alt) {
      altRecord = alt.record;
      log.warn({ altClip: alt.record }, `${alt.record.route} not used: ${alt.record.reason}`);
    }
  }

  // reference images: character references first, then location, then keyframe (adapters may cap the count)
  const rank = { character_sheet: 0, location_ref: 1, shot_keyframe: 2 } as Record<string, number>;
  // portal film: a keyframe's own shot_keyframe parent is the anchor it edits (Image 1), never a plain reference
  const anchorNode = anchorParent(job.node.type, parents);
  const refNodes = parents.filter((p) => p.outputKey?.endsWith(".png") && !(job.node.type === "shot_keyframe" && p.type === "shot_keyframe")).sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9));
  const project = await prisma.project.findUnique({ where: { id: job.projectId }, select: { aspect: true } });
  // stills at >= 1024px (imageSizeFor), clips at the film size (sizeFor)
  const size = adapter.capabilities.kind === "video" ? videoSizeFor(project?.aspect, job.node.modelId) : imageSizeFor(project?.aspect, job.node.type);
  // the user's photos as real input images (R1): identity photo for a reference, style photo for keyframes
  const np = job.node.params as { referenceAssetKey?: string; styleAssetKey?: string };
  const assetKeys = [np.referenceAssetKey, np.styleAssetKey].filter((k): k is string => !!k);
  const uploadedParents = parents.filter((p) => p.modelId === "upload:reference").map((p) => String((p.params as { assetKey?: string }).assetKey ?? ""));
  // pose leak fix: a keyframe never gets a person's full-body reference (its front-facing stand gets
  // copied). Facing away -> no face reference at all (appearance text only); otherwise a face crop.
  const kp = job.node.params as { facing?: string };
  const isPerson = (p: { type: string; params: unknown }) => p.type === "character_sheet" && ((p.params as { kind?: string }).kind ?? "person") === "person";
  const keyframe = job.node.type === "shot_keyframe";
  // ViMax portraits: a back view (chosen for a shot seen from behind) goes in whole for hair and
  // clothes; a front/side view only as a face crop; facing away never gets a face
  const viewOf = (p: { params: unknown }) => String((p.params as { view?: string }).view ?? "front");
  const facingRefs = keyframe && kp.facing === "away" ? refNodes.filter((p) => !isPerson(p) || viewOf(p) === "back") : refNodes;
  // Part 2 item 4 (Red Umbrella): a hero object whose start state differs from its reference (open reference, closed
  // shot) is NOT sent as an image (the model drew both); the compiled prompt describes it in its start state
  const stateDropped = keyframe ? stateConflictRefs((job.node.params as { spec?: ResolvedSpec }).spec, facingRefs) : [];
  const usedRefs = facingRefs.filter((p) => !stateDropped.includes(p));
  // PHASE 4 (CONTINUITY_LAST_FRAME=1): a continuing shot's keyframe starts from the previous shot's trimmed
  // last frame (made once per job, reused by the retries)
  let lastFrameMemo: Promise<LastFrame | undefined> | undefined;
  const lastFrameOf = () => (lastFrameMemo ??= previousShotLastFrame(deps, job.node, allParents));
  // gap #12: no planned text in the prompts for the no-writing redraw, and for the video of a shot redrawn that way
  let textOff = false;
  const videoTextOff = job.node.type === "shot_video" ? keyframeTextFallbackOf(prisma, job.nodeId).then(textDroppedBy, () => false) : Promise.resolve(false);
  /** `params`: PROMPT_RETAKE's rewritten node params for one retake (the same builders compile them); none = the node's own */
  const buildInput = async (params?: Record<string, unknown>) => {
    const node = params ? { ...job.node, params: params as typeof job.node.params } : job.node;
    const lastFrame = keyframe ? await lastFrameOf() : undefined;
    const parentImages = await Promise.all(usedRefs.map(async (p) => {
      const img = await deps.storage.get(p.outputKey!);
      return keyframe && isPerson(p) && viewOf(p) !== "back" && !richImage ? cropFace(img) : img; // Gemini / fal image get the whole portrait (clothes too)
    }));
    const extra = await Promise.all(assetKeys.map(async (k) => toPng(await deps.storage.get(k))));
    // order matters: the prompt's "Image N" lines follow it (identity photo first, style photo last)
    const own = np.referenceAssetKey ? [extra[0]!, ...parentImages, ...extra.slice(1)] : [...parentImages, ...extra];
    // the previous shot's last frame goes first (Image 1), so an adapter's reference cap never drops it; the same for
    // the anchor keyframe this one edits (portal film)
    const anchorPng = !lastFrame && anchorNode ? await deps.storage.get(anchorNode.outputKey!) : undefined;
    const images = lastFrame ? [lastFrame.png, ...own] : anchorPng ? [anchorPng, ...own] : own;
    // a failed location image still gives its description (text only, no "Image N" line)
    const priorState = keyframe ? await priorStateFor(deps, job.node).catch(() => undefined) : undefined;
    // M2/M3: memory lines (Gemini keyframes only, MEMORY_PROMPTS=1); never blocks the shot
    const memory = keyframe && onGemini && memoryPromptsOn() ? await memoryFor(deps, job.node) : undefined;
    const built = await buildGenInput(textOff || (await videoTextOff) ? withoutPlannedText(node) : node, [...usedRefs, ...droppedLocation.map((d) => ({ ...d, textOnly: true })), ...stateDropped.map((d) => ({ ...d, textOnly: true }))], images, size, { ...(priorState ? { priorState } : {}), ...(memory ? { memory } : {}), ...(lastFrame ? { lastFrame: true } : {}), ...(anchorPng ? { anchor: true } : {}), ...(richImage ? { engine: "gemini" as const } : {}) });
    // the camera-control adapter reads the move from the input (the prompt keeps its camera words too)
    // Seedance reference-to-video: the shot's people/places/products go in as @Image1..N before the keyframe (last)
    const seeded = (adapter instanceof SeedanceAdapter && adapter.reference) || takesRefs;
    // gap #7: with their roles (refLabels), so the prompt names each @Image ("@Image1 is Mira")
    const named = seeded && job.node.type === "shot_video" ? await seedanceReferences(deps, parents) : undefined;
    let withRefs = named ? { ...built, refImages: [...named.images, ...built.refImages], refLabels: named.labels } : built;
    if (falClip) {
      // GAPS #1: the uploaded reference files' links (job time only: not node params, not hashed)
      const refs = await refsOf();
      if (refs) refJobParams = { ...refs.params };
      // GAPS #2: the previous shot's last frame: an extra reference just before the keyframe, or (same set-up) the start image
      let refImages = withRefs.refImages;
      if (chain?.kind === "use" && chain.use === "reference image") refImages = [...refImages.slice(0, -1), chain.png, ...refImages.slice(-1)];
      if (chain?.kind === "use" && chain.use === "start image") refImages = [chain.png];
      const els = elementsOn ? await elementsOf() : undefined;
      const extra = { ...refJobParams, ...(chain?.kind === "use" && chain.use === "reference image" ? { chainedFrame: true } : {}), ...(returnLastFrame ? { returnLastFrame: true } : {}), ...(els?.elements.length ? { klingElements: els.elements } : {}) };
      withRefs = { ...withRefs, refImages, params: { ...withRefs.params, ...extra } };
    }
    return useCam && camRoute.route === "wancam" ? { ...withRefs, params: { ...withRefs.params, wanCamMove: camRoute.move } } : withRefs;
  };

  /** submit (with the exact request stored) -> poll -> download. */
  const generateOn = async (input: Awaited<ReturnType<typeof buildInput>>, extra: Record<string, unknown> = {}) => {
    const referenceAssetKeys = [...assetKeys, ...uploadedParents];
    const prior = (await prisma.job.findUnique({ where: { id: job.id }, select: { request: true } }))?.request as { batch?: unknown; rechain?: unknown } | null;
    const kept = prior?.batch;
    const lf = lastFrameMemo ? await lastFrameMemo : undefined;
    // GAPS #1/#2 records: the reference files by asset id + seconds (never their links), and the chained frame (or why not)
    const rm = refMemo ? await refMemo : undefined;
    // gap #14: which identity path this clip used (elements by actor + photo ids, never links)
    const identity = elementsMemo ? (await elementsMemo).record : onKling ? { path: "references_only", elements: [], notUsed: [], note: "Kling Elements off (FAL_KEY unset or KLING_ELEMENTS=0)" } : undefined;
    const refRecord = { ...(altRecord ? { [altRecordKey(altRecord)]: altRecord } : {}), ...(identity ? { identity } : {}), ...(rm ? { refMedia: rm.record } : hasRefMedia ? { refMedia: { notSent: takesRefs ? "nothing to send" : `${falClip?.model ?? adapter.id} takes no reference video or audio (fal llms.txt, 2026-11-26): not sent` } } : {}) };
    const request = { ...(kept ? { batch: kept } : {}), ...(prior?.rechain ? { rechain: prior.rechain } : {}), ...refRecord, ...(chainRecord ? { chainedFrame: chainRecord } : {}), ...(lf ? { lastFrame: { shotId: lf.shotId, frame: lf.frame, ...(lf.atSec !== undefined ? { atSec: lf.atSec } : {}), source: lf.source, reason: lf.reason } } : {}), ...(anchorNode && !lf ? { anchorLock: { fromNodeId: anchorNode.id, shotId: anchorNode.planKey ?? anchorNode.id } } : {}), modelId: adapter.id, ...(adapter.id !== job.node.modelId ? { routedFrom: job.node.modelId, cameraControl: useCam && camRoute.route === "wancam" ? { move: camRoute.move, pose: camRoute.code } : undefined } : {}), ...(adapter.id === deps.veo?.id ? { wanModelId: job.node.modelId } : {}), ...(veoFallback ? { veoFallback } : {}), prompt: input.prompt, seed: input.seed, ...(typeof input.params?.retakeNote === "string" && input.params.retakeNote ? { retakeNote: input.params.retakeNote } : {}), width: input.width, height: input.height, durationSec: input.durationSec, refImages: input.refImages.length, ...(referenceAssetKeys.length ? { referenceAssetKeys } : {}), ...(droppedLocation.length ? { madeWithoutLocationImage: droppedLocation.map((d) => d.id) } : {}), ...(stateDropped.length ? { objectRefsNotSent: stateDropped.map((d) => ({ nodeId: d.id, reason: "start state differs from the reference" })) } : {}), ...(bridge && adapter.describeFirstLastFrame ? { bridge: { ...bridge, ...adapter.describeFirstLastFrame({ ...input, first: Buffer.alloc(0), last: Buffer.alloc(0) }) } } : adapter.describeRequest?.(input)), ...extra };
    // Part B: a prompt compiled from the shot's spec says so on the request (with the spec's negatives, kept for
    // inspection: no provider takes a negative prompt), and the compiled prompt goes to the log
    const spec = (input.params as { spec?: ResolvedSpec } | undefined)?.spec;
    if (spec) {
      Object.assign(request, { compiled: { from: "shot-spec-v2", shotId: spec.shotId, negative: compileNegative(spec), sources: spec.sources } });
      log.info({ shotId: spec.shotId, nodeType: job.node.type, prompt: input.prompt, negative: compileNegative(spec) }, "compiled prompt (shot spec v2)");
    }
    await prisma.job.update({ where: { id: job.id }, data: { request } });
    if (await cancelled()) throw new PermanentError(CANCELLED_BY_USER); // never submit (and pay for) a cancelled job
    // cheap setup: a fal still (first try or gate redraw) only while the film is under FILM_BUDGET_USD
    if (onFalImage && adapter === deps.falImage) {
      const spent = [...attemptCost.values()].reduce((a, b) => a + b, 0);
      const room = await filmHasRoom(deps, job.projectId, job.id, { takeUsd: adapter.estimateUsd?.(input) ?? 0, spentThisJobUsd: spent, capUsd: env.FILM_BUDGET_USD });
      if (!room.ok) throw new PermanentError(`film budget: this image would take the film to $${room.filmUsd.toFixed(2)} > FILM_BUDGET_USD $${env.FILM_BUDGET_USD} (not made; raise the cap)`);
    }
    // Part 3 morph bridge: first-last-frame from the previous shot's last frame to the next shot's keyframe
    const { providerJobId: id } = bridge ? await submitBridge(input) : await adapter.submit(input);
    await prisma.job.update({ where: { id: job.id }, data: { providerJobId: id } });
    log.info({ providerJobId: id, adapter: adapter.id }, "submitted to provider");
    return fetchFinished(id);
  };
  /** Veo failed (not a pause, quota wait, network drop or cancel): the shot goes to Wan ONCE, and the job says why. */
  // item 0 (ACTION_MOTION_PLAN): a Veo model that is not found / retired / closed (free probe or the submit's 404) lands
  // here too, with `unavailable: true` on the record: the shot is made on Wan, never a failed film
  const fallBackToWan = async (err: unknown) => {
    const rec = veoFallbackRecord(err);
    const reason = rec.reason;
    veoFallback = rec;
    adapter = wanAdapter;
    log.warn({ reason, wan: job.node.modelId, unavailable: !!rec.unavailable }, rec.unavailable ? "Veo model unavailable: making this clip on Wan" : "Veo failed on this clip: falling back to Wan once");
    await prisma.job.update({ where: { id: job.id }, data: { providerJobId: null } });
    await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `${rec.unavailable ? "Veo model unavailable" : "Veo clip failed"} (${reason.slice(0, 120)}) · making it on Wan instead` });
  };
  const onVeo = () => !!deps.veo && adapter === deps.veo;
  const generate = async (input: Awaited<ReturnType<typeof buildInput>>, extra: Record<string, unknown> = {}) => {
    if (!onVeo()) return generateOn(input, extra);
    try {
      return await generateOn(input, extra);
    } catch (err) {
      if (!veoFallsBack(err)) throw err;
      await fallBackToWan(err);
      return generateOn(input, extra);
    }
  };
  const bridge = job.node.type === "shot_video" ? (job.node.params as { bridge?: { from: string; to: string; kind?: string } }).bridge : undefined;
  const submitBridge = async (input: Awaited<ReturnType<typeof buildInput>>) => {
    if (!adapter.submitFirstLastFrame) throw new PermanentError(`morph bridge ${bridge!.from} -> ${bridge!.to}: ${adapter.id} has no first-last-frame (the edit cuts hard instead)`);
    const fromVideo = allParents.find((p) => p.type === "shot_video" && p.outputKey);
    const toKeyframe = allParents.find((p) => p.type === "shot_keyframe" && p.outputKey);
    if (!fromVideo || !toKeyframe) throw new PermanentError(`morph bridge ${bridge!.from} -> ${bridge!.to}: needs the previous shot's video and the next shot's keyframe`);
    const first = await clipFrameAt(await deps.storage.get(fromVideo.outputKey!), "last");
    const last = await deps.storage.get(toKeyframe.outputKey!);
    try {
      // a transition film's bridge: Veo's negative prompt and tier ride on the node params (set by the API's syncBridges)
      const bp = job.node.params as { bridgeNegative?: string; bridgeTier?: "fast" | "full" | "full1080" };
      return await adapter.submitFirstLastFrame({ ...input, first, last, ...(bp.bridgeNegative ? { negativePrompt: bp.bridgeNegative } : {}), ...(bp.bridgeTier ? { tier: bp.bridgeTier } : {}) });
    } catch (err) {
      if (err instanceof NotDeployedError) throw new PermanentError(err.message); // never retried: nothing to pay for
      throw err;
    }
  };
  // every attempt's provider cost (retries and rejected candidates are paid too), by provider job id
  const attemptCost = new Map<string, number>();
  // GAPS #2: each take's returned last frame (Seedance return_last_frame), by provider job id; the kept take's is stored
  const lastFrames = new Map<string, Buffer>();
  const fetchFinished = async (id: string) => {
    const status = await pollUntilDone(adapter, id, undefined, { cancelled });
    if (status.costUsd != null) attemptCost.set(id, status.costUsd);
    if (status.state === "failed") throw new PermanentError(status.error ?? "provider reported failure");
    if (!status.outputUrl) throw new PermanentError("provider succeeded without an output URL");
    const bytes = await fetchOutput(status.outputUrl);
    if (status.lastFrameUrl) {
      // a missing last frame never fails the clip (the next shot then uses the clip's own last frame)
      try { lastFrames.set(id, await fetchOutput(status.lastFrameUrl)); } catch (err) { log.warn({ err: (err as Error).message }, "returned last frame not downloaded"); }
    }
    // fal returns no price: every take (retakes and rejected best-of candidates too) is costed from the real clip and
    // gets its own ledger line, so the FAL_MAX_USD cap and the film's spend never under-count
    if (status.costUsd == null && adapter.actualUsd && adapter.capabilities.kind === "video") {
      const p = await probeVideo(bytes);
      // the uploaded reference seconds (GAPS #1) when this job sent any, else the planned ones on the node
      const usd = adapter.actualUsd(id, { width: p.width, height: p.height, seconds: p.duration }, { ...(job.node.params as Record<string, unknown>), ...refJobParams });
      attemptCost.set(id, usd);
      if (adapter.spendApp === "fal") {
        try { appendFalSpend(ledgerPath(), { item: `${id.slice(id.indexOf("@") + 1)} ${p.duration.toFixed(1)}s ${p.width}x${p.height} shot ${job.node.planKey ?? job.nodeId} (${job.id})`, costUsd: usd, ...(adapter.ledgerSource ? { source: adapter.ledgerSource() } : {}) }); } catch (err) { log.warn({ err: (err as Error).message }, "fal ledger line not written"); }
      }
    }
    return { id, status, bytes };
  };

  // Location plates (supervisor review): up to 3 attempts, the retries saying "empty, one terrain". Only
  // after 3 failed checks is the best attempt kept (last resort, never the default), flagged as a problem:
  // a scene's place image is never skipped.
  // Reference images (Desert Sunset item 1, 2026-11-22: a two-headed animal reference was copied into the shots):
  // the same 3 attempts, but a reference that fails all 3 FAILS (whenAllTriesFail): its keyframes never use it.
  const PLATE_TRIES = gateTries("location_ref");
  const refLastTry = async (cands: Generated[], tries: Gate[]): Promise<{ out: Generated; gate: Gate }> => {
    const plate = job.node.type === "location_ref";
    await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `${plate ? "Place image" : "Reference"} check: ${tries[tries.length - 1]?.problems[0] ?? ""}. Trying a third time.` });
    const third = await generate(await retryInput(plate ? 0 : (tries[tries.length - 1]?.planned ?? 0), 2), { gateRetry: true, ...(plate ? { plateTry: PLATE_TRIES } : { refTry: gateTries(job.node.type) }) });
    const gate = await gateKeyframe(deps, { node: job.node, parents, image: third.bytes, projectId: job.projectId, attempt: tries.length + 1 });
    tries.push(gate);
    if (gate.ok || whenAllTriesFail(job.node.type) === "fail") return { out: third, gate };
    const all = [...cands.slice(0, PLATE_TRIES - 1), third];
    const score = (t: Gate) => (t.hard ? 100 : 0) + t.problems.length;
    let best = 0;
    for (let i = 1; i < all.length; i++) if (score(tries[i]!) < score(tries[best]!)) best = i;
    const kept = tries[best]!;
    log.warn({ problems: kept.problems }, `place image has problems: kept the best of ${PLATE_TRIES} attempts (never skipped)`);
    await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `Place image has problems after ${PLATE_TRIES} tries: kept the best one (${kept.problems[0] ?? ""})` });
    return { out: all[best]!, gate: { ...kept, warnings: [...kept.warnings, `place image has problems: best of ${PLATE_TRIES} kept: ${kept.problems.join("; ")}`] } };
  };
  /** The kept keyframe still looks into the lens: one more attempt with the eye line spelled out; kept only if its gaze passes. */
  const gazeLastTry = async (picked: { out: Generated; gate: Gate }, tries: Gate[]): Promise<{ out: Generated; gate: Gate }> => {
    lastGazeFail = true;
    const third = await generate(await retryInput(picked.gate.planned, 2), { gateRetry: true, gazeTry: 3 });
    const gate = await gateKeyframe(deps, { node: job.node, parents, image: third.bytes, projectId: job.projectId, attempt: tries.length + 1 });
    tries.push(gate);
    return gate.ok || (!gate.hard && !gazeFailed(gate)) ? { out: third, gate: { ...gate, ok: true } } : picked;
  };
  const gated = (job.node.type === "shot_keyframe" || job.node.type === "character_sheet" || job.node.type === "location_ref") && keyframeGateOn(deps);
  const what = job.node.type === "shot_keyframe" ? "keyframe" : "reference";
  /** The retry prompt after a failed check: another seed + the planned head count spelled out. */
  let lastGazeFail = false;
  let lastTextFail = false;
  let lastSetFail: Gate["setContinuity"]; // Leftovers L1: the failed set-continuity check, named in the redraw
  const textFailed = (g?: Gate) => !!g?.problems.some(isTextProblem);
  const gazeFailed = (g?: Gate) => !!g?.problems.some((p) => /^gaze /.test(p));
  const retryInput = async (planned: number, attempt = 1) => {
    const base = await buildInput();
    const people = planned === 0 ? "Nobody in the frame" : planned === 1 ? "Exactly one person in the frame, shown once" : `Exactly ${planned} different people in the frame, each shown once`;
    // a place image: empty, and ONE terrain (Ridge at Dawn's plate stitched a rocky slope onto a paved foreground)
    // a gaze failure (someone looked into the lens): the retry names the eye line explicitly
    const gaze = job.node.type === "shot_keyframe" && lastGazeFail ? " The person's eyes look past the camera at the place or the action, never into the lens; the face is seen from the side of the lens." : "";
    const place = job.node.type === "location_ref" ? ` An empty place with nobody in it. One single coherent place and one terrain throughout, exactly as described: ${String((job.node.params as { description?: string }).description ?? "")}.` : "";
    // a reference: one whole subject with its natural anatomy (an animal in side profile)
    const sheet = job.node.type === "character_sheet" ? referenceRetryLine(job.node.params as { kind?: string }) : "";
    // Part 2: a keyframe planned small says the size in numbers on its retry
    const small = job.node.type === "shot_keyframe" && (job.node.params as { spec?: ResolvedSpec }).spec?.subjectMaxPct ? " The subject is small in the frame: at most one fifth of the frame's height, the place filling the rest." : "";
    // ads gap #8: the planned must-read words failed the read-back: the redraw spells them out again
    const words = job.node.type === "shot_keyframe" && lastTextFail ? textRetryLine((job.node.params as { spec?: ResolvedSpec }).spec?.text) : "";
    const setLine = job.node.type === "shot_keyframe" ? setContinuityRetryLine(lastSetFail) : "";
    return { ...base, seed: (base.seed + 7919 * attempt) % 2_147_483_647, prompt: `${base.prompt} ${people}.${place}${sheet}${gaze}${small}${words}${setLine} A real photograph taken with a camera, one single image, not several views.` };
  };
  /** best-of-2, pairwise (ViMax): neither passed, but neither is a hard fail -> the judge picks the closer one (amber). */
  const pickOfTwo = async (first: Generated, second: Generated, tries: Gate[]): Promise<{ out: Generated; gate: Gate }> => {
    let out = second;
    let gate = tries[tries.length - 1]!;
    const firstFrame = String((job.node.params as { firstFrame?: string }).firstFrame ?? "");
    if (!gate.ok && !gate.hard && !tries[0]!.hard && firstFrame && job.node.type === "shot_keyframe") {
      const project = await prisma.project.findUnique({ where: { id: job.projectId }, select: { judgeModel: true } });
      const refs = await Promise.all(refNodes.map((p) => deps.storage.get(p.outputKey!)));
      const p = await pickBetter(deps.llm, { shotPlan: firstFrame, references: refs, a: first.bytes, b: second.bytes, projectId: job.projectId, model: project?.judgeModel ?? undefined }).catch(() => null);
      if (p) {
        if (p.pick === 0) { out = first; gate = tries[0]!; }
        gate = { ...gate, ok: true, warnings: [...gate.warnings, `picked best of 2 (${p.reason}); ${gate.problems.join("; ")}`] };
        tries.push({ ...gate, verdict: { ...gate.verdict, reason: `pairwise pick ${p.pick === 0 ? "A" : "B"}: ${p.reason}`, model: p.model } });
      }
    }
    return { out, gate };
  };
  /**
   * PROMPT_RETAKE=1 (harness 1129): the rewritten prompt for a retake after a failed check (never throws: a failed
   * rewriter = the seed-only retake), and the pairwise judge between two checked takes. Off = undefined (as before).
   */
  const vista = promptRetakeOn();
  const vistaClips = new Map<Generated, ClipCheck>();
  let vistaPick: ClipPick | undefined;
  const vistaRewrite = async (firstTake: Generated, why: { reason: string }) => {
    const rw = await retakePrompt(deps.llm, { params: job.node.params as Record<string, unknown>, clip: vistaClips.get(firstTake), fallbackReason: why.reason, modelId: adapter.id, projectId: job.projectId });
    log.info({ rewrite: rw.record }, rw.params ? "retake prompt rewritten from the judge's faults" : "retake prompt not rewritten (seed-only retake)");
    return { params: rw.params, prompts: [{ take: 1, source: "plan", motionPrompt: actionOf(job.node.params as RetakePlan) }, rw.record] as TakePrompt[] };
  };
  const vistaPickOpts: PickOpts<Generated> | undefined = !vista ? undefined : {
    pick: async (a, b) => {
      if (a.take === b.take) return null; // the retake was not made (the provider failed): nothing to compare
      vistaPick = await pickClipTake(deps.llm, {
        a: a.take.bytes, b: b.take.bytes, action: actionOf(job.node.params as RetakePlan), known: { a: knownProblems(vistaClips.get(a.take)), b: knownProblems(vistaClips.get(b.take)) },
        projectId: job.projectId, video: videoJudgeOn(), maxBytes: videoJudgeMaxBytes(), frames: extractFrames,
      });
      log.info({ pick: vistaPick }, `pairwise judge kept take ${vistaPick.take}`);
      return { take: vistaPick.take, reason: vistaPick.reason };
    },
  };
  const vistaRecord = (prompts: TakePrompt[] | undefined, keptTake: 1 | 2, picked: unknown) => (!vista ? {} : {
    promptRetake: { prompts: prompts ?? [{ take: 1, source: "plan", motionPrompt: actionOf(job.node.params as RetakePlan) }], keptPrompt: prompts?.[keptTake - 1]?.source ?? "plan", ...(picked ? { picked } : {}), ...(vistaPick ? { pick: vistaPick } : {}) },
  });
  /** Check a finished clip; failed -> one retake (another seed); failed twice -> the better take, flagged. */
  const clipRetake = async (first: Generated): Promise<Generated> => {
    let prompts: TakePrompt[] | undefined;
    const check = async (take: Generated, n: 1 | 2) => {
      try {
        const c = await checkClip(deps, { projectId: job.projectId, videoNodeId: job.nodeId, video: take.bytes, jobId: `${job.id}-take${n}` });
        if (vista) vistaClips.set(take, c);
        // stored, so the continuity job on the kept take is a cache hit (no second judge call)
        await prisma.continuityResult.create({ data: clipResultData(job.nodeId, job.id, c) });
        log.info({ take: n, providerJobId: take.id, score: c.verdict.score, judgedBy: c.judgedBy, clipProblems: c.verdict.clip?.hard ?? [] }, `clip take ${n} checked (judged by ${c.judgedBy})`);
        return takeCheckOf(c);
      } catch (err) {
        // the judge is out (quota) or failed: never fail a paid clip for it; no retake decision from this take
        log.warn({ take: n, err: (err as Error).message }, "clip check before keeping the take failed: kept without a retake decision");
        return null;
      }
    };
    const r = await retakeOnce(first, check, async (why) => {
      log.warn({ reason: why.reason, judgedBy: why.judgedBy }, "clip failed its check, retaking once");
      await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `Clip check: ${why.reason}. Making it again once.` });
      const rw = vista ? await vistaRewrite(first, why) : undefined;
      prompts = rw?.prompts;
      const base = await buildInput(rw?.params);
      // a retake the provider could not make keeps the first take (never a living still instead of a real clip)
      return generate({ ...base, seed: (base.seed + 7919) % 2_147_483_647 }, { clipRetake: true, ...(rw?.params ? { promptRetake: true } : {}) }).catch((err: Error) => {
        log.warn({ err: err.message }, "clip retake failed at the provider: keeping the first take");
        return first;
      });
    }, vistaPickOpts);
    const request = (await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).request as Record<string, unknown>;
    const takes = r.checks.map((c, i) => (c ? { take: i + 1, ...c } : { take: i + 1, unchecked: true }));
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, clipTakes: takes, clipKept: { take: r.keptTake, retook: r.retook, flagged: r.flagged }, ...vistaRecord(prompts, r.keptTake, r.picked) } as never } });
    if (r.flagged) {
      const kept = r.checks[r.keptTake - 1];
      log.warn({ keptTake: r.keptTake, takes }, "clip failed its check twice: kept the better take (flagged)");
      await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `Clip still has problems after one retake: kept the better take (${kept?.reason ?? ""})` });
    }
    return r.kept;
  };
  /**
   * B4 best-of-2 (BEST_OF=2, the hero + big-move shots): a second take with another seed on the same route (Veo or
   * Wan, same guard and spend accounting: both takes' cost lands in attemptCost), both checked by the clip judge, the
   * better kept. The other take is stored as its own succeeded job of this node ($0 on it: the cost is on this job), so
   * Retake clip's side-by-side lists it and "pick" can switch to it.
   */
  const bestOfClips = async (first: Generated): Promise<Generated> => {
    const check = async (take: Generated, n: 1 | 2) => {
      try {
        const c = await checkClip(deps, { projectId: job.projectId, videoNodeId: job.nodeId, video: take.bytes, jobId: `${job.id}-take${n}` });
        if (vista) vistaClips.set(take, c);
        await prisma.continuityResult.create({ data: clipResultData(job.nodeId, job.id, c) });
        log.info({ take: n, providerJobId: take.id, score: c.verdict.score, judgedBy: c.judgedBy }, `best-of-2: take ${n} checked (judged by ${c.judgedBy})`);
        return takeCheckOf(c);
      } catch (err) {
        log.warn({ take: n, err: (err as Error).message }, "best-of-2: clip check failed, this take is not compared");
        return null;
      }
    };
    await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: "Best of 2: making a second take of this shot" });
    let seeds: number[] = [];
    let prompts: TakePrompt[] | undefined;
    const r = await bestOfTwo(first, check, async (c1) => {
      // PROMPT_RETAKE: a failed first take -> the second take is made from the rewritten prompt (still one second take)
      const rw = vista && c1?.failed ? await vistaRewrite(first, c1) : undefined;
      prompts = rw?.prompts;
      const base = await buildInput(rw?.params);
      seeds = [base.seed, (base.seed + 104_729) % 2_147_483_647];
      return generate({ ...base, seed: seeds[1]! }, { bestOfTake: 2, ...(rw?.params ? { promptRetake: true } : {}) }).catch((err: Error) => {
        log.warn({ err: err.message }, "best-of-2: the second take failed at the provider, keeping the first");
        return first;
      });
    }, vistaPickOpts);
    const request = (await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).request as Record<string, unknown>;
    const takes = r.checks.map((c, i) => (c ? { take: i + 1, ...c } : { take: i + 1, unchecked: true }));
    let otherJobId: string | undefined;
    if (r.other && r.otherTake) {
      const alt = await prisma.job.create({ data: {
        projectId: job.projectId, nodeId: job.nodeId, kind: job.kind, status: "succeeded", provider: job.provider, providerJobId: r.other.id,
        costEstimate: 0, costActual: 0, costUsd: 0, inputHash: job.inputHash, idempotencyKey: `${job.idempotencyKey}:bestof-take${r.otherTake}`,
        startedAt: job.startedAt ?? new Date(), finishedAt: new Date(Date.now() - 1000),
        request: { modelId: request.modelId ?? adapter.id, seed: seeds[r.otherTake - 1], bestOf: { of: job.id, take: r.otherTake, kept: false, check: takes[r.otherTake - 1] ?? null } } as never,
      } });
      const key = outputKey(job.projectId, job.nodeId, alt.id, "mp4");
      await deps.storage.put(key, r.other.bytes, "video/mp4");
      await prisma.job.update({ where: { id: alt.id }, data: { outputKey: key } });
      otherJobId = alt.id;
    }
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, ...(seeds.length ? { seed: seeds[r.keptTake - 1] } : {}), clipTakes: takes, bestOf: { kept: r.keptTake, made: r.checks.length, flagged: r.flagged, ...(otherJobId ? { otherJobId } : {}) }, ...vistaRecord(prompts, r.keptTake, r.picked) } as never } });
    log.info({ keptTake: r.keptTake, takes, otherJobId }, `best-of-2: kept take ${r.keptTake}`);
    if (r.flagged) await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `Both takes have problems: kept the better one (${r.checks[r.keptTake - 1]?.reason ?? ""})` });
    return r.kept;
  };
  /** gap #12: the must-read text still wrong after the last try -> composite (still shot) or a no-writing redraw (caption). */
  let textFallback: TextFallbackRecord | undefined;
  const textFallbackStep = async (picked: { out: Generated; gate: Gate }, tries: Gate[]) => {
    const r = await keyframeTextFallback({
      spec: (job.node.params as { spec?: ResolvedSpec }).spec, picked, tries: tries.length,
      composite: (frame, regions) => compositeKeyframe(frame, regions),
      redrawWithoutText: async () => {
        textOff = true;
        lastTextFail = false;
        try {
          const input = await retryInput(picked.gate.planned, 3);
          const out = await generate({ ...input, prompt: `${input.prompt}${NO_TEXT_LINE}` }, { gateRetry: true, textTry: "no_text" });
          const gate = await gateKeyframe(deps, { node: job.node, parents, image: out.bytes, projectId: job.projectId, attempt: tries.length + 1 });
          tries.push(gate);
          return { out, gate };
        } finally { textOff = false; }
      },
    });
    if (r.record) {
      textFallback = r.record;
      log.warn({ textFallback: r.record }, `in-picture text fallback: ${r.record.kind}`);
      await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `In-picture text still wrong: ${r.record.kind === "composite" ? "the planned words are composited in place" : "redrawn without writing, the words go in a caption"}` });
    }
    return { out: r.out, gate: r.gate };
  };
  const saveGates = async (tries: Gate[]) => {
    const request = (await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).request as Record<string, unknown>;
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, gate: tries.map(gateRecord) } } }); // item 8: each try says who judged it
  };

  // gap #10: a grouped shot keeps its part of the group's clip ("use") or makes the group call ("call"); else alone, recorded
  let msExtra: Record<string, unknown> = {};
  if (ms && ms.kind !== "solo") {
    const io = { complete: (id: string, o: Parameters<typeof completeJob>[2]) => completeJob(deps, id, o), hashes: hashesOf(deps), cancelled, log: (m: string, d?: Record<string, unknown>) => log.info(d ?? {}, m),
      room: (takeUsd: number, spent = 0) => filmHasRoom(deps, job.projectId, job.id, { takeUsd, spentThisJobUsd: spent, capUsd: env.FILM_BUDGET_USD }),
      // Leftovers L1: each part checked like a single clip (CLIP_RETAKE / BEST_OF on the group); a judge error = unchecked
      check: async (part: Buffer, m: { shotId: string; nodeId: string }, n: 1 | 2) => {
        try { return takeCheckOf(await checkClip(deps, { projectId: job.projectId, videoNodeId: m.nodeId, video: part, jobId: `${job.id}-${m.shotId}-group${n}` })); } catch { return null; }
      } };
    if (ms.kind === "use") return useMultiShotPart(deps, job, ms, io);
    // BEST_OF when it applies to any shot of the group (two group calls), else CLIP_RETAKE (a failed part = one more call)
    const groupPolicy = ms.ctx.nodes.some((n) => bestOfShot(process.env, (n.params as { spec?: ResolvedSpec }).spec)) ? "best_of" as const : clipRetakeOn(process.env) ? "retake" as const : undefined;
    const r = await callMultiShot(deps, job, ms, io, { size, ...(ms.ctx.index === 0 ? { ownInput: await buildInput() } : {}), ...(groupPolicy ? { policy: groupPolicy } : {}) });
    if (r.done) return;
    ms = { kind: "solo", ctx: ms.ctx, reason: r.reason };
  }
  if (ms?.kind === "solo") msExtra = { multiShot: { role: "solo", ...groupRecord(ms.ctx), reason: ms.reason } };

  let out: Generated;
  if (gated && !richImage && batchedOnModal(job.node.modelId)) {
    // Batched (Modal keyframes): generate every candidate first, let the GPU scale down, judge them,
    // then regenerate only the failures in one more batch. The job re-enters here after each wait.
    const b = await readBatch(prisma, job.id);
    const wait = async (state: BatchState, message?: string) => {
      await writeBatch(prisma, job.id, state);
      if (message) await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message });
      await bull.moveToDelayed(Date.now() + BATCH_POLL_MS, token);
      throw new DelayedError();
    };
    const keep = async (n: number, o: Generated) => {
      const key = candidateKey(job.projectId, job.nodeId, job.id, n);
      await deps.storage.put(key, o.bytes, "image/png");
      return { key, id: o.id, costUsd: o.status.costUsd ?? null, outputUrl: o.status.outputUrl ?? "" };
    };
    if (!b) {
      const first = job.providerJobId ? await fetchFinished(job.providerJobId) : await generate(await buildInput());
      await wait({ round: 1, phase: "wait", since: Date.now(), candidates: [await keep(0, first)], gates: [] }, "Image made · judging once the other images are done");
    }
    let state = b!;
    if (state.phase === "gen") {
      // crashed while generating the retry: the provider job (if any) is polled again, not paid twice
      const second = job.providerJobId && job.providerJobId !== state.candidates[0]?.id ? await fetchFinished(job.providerJobId) : await generate(await ((lastGazeFail = gazeFailed(state.gates[0])), (lastTextFail = textFailed(state.gates[0])), (lastSetFail = state.gates[0]?.setContinuity), retryInput(state.gates[0]?.planned ?? 1)), { gateRetry: true });
      await wait({ ...state, phase: "wait", since: Date.now(), candidates: [...state.candidates, await keep(1, second)] });
    }
    if (state.phase === "wait") {
      if (!(await batchReleased(prisma, job, state.round)) && Date.now() - state.since < BATCH_MAX_WAIT_MS) await wait(state);
      state = { ...state, phase: "judge" };
      await writeBatch(prisma, job.id, state);
    }
    for (const c of state.candidates) if (c.costUsd != null) attemptCost.set(c.id, c.costUsd);
    const cands: Generated[] = await Promise.all(state.candidates.map(async (c) => ({ id: c.id, status: { state: "succeeded" as const, outputUrl: c.outputUrl, ...(c.costUsd == null ? {} : { costUsd: c.costUsd }) }, bytes: await deps.storage.get(c.key) })));
    if (state.round === 1) {
      const gate = await gateKeyframe(deps, { node: job.node, parents, image: cands[0]!.bytes, projectId: job.projectId, attempt: 1 });
      if (!gate.ok) {
        log.warn({ problems: gate.problems, verdict: gate.verdict }, `${what} rejected, regenerating in the retry batch`);
        const next: BatchState = { ...state, round: 2, phase: "gen", gates: [gate] };
        await writeBatch(prisma, job.id, next);
        await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `${what[0]!.toUpperCase()}${what.slice(1)} check: ${gate.problems[0]}. Trying again.` });
        lastGazeFail = gazeFailed(gate);
        lastTextFail = textFailed(gate);
        lastSetFail = gate.setContinuity;
        const second = await generate(await retryInput(gate.planned), { gateRetry: true });
        await wait({ ...next, phase: "wait", since: Date.now(), candidates: [...state.candidates, await keep(1, second)] });
      }
      await saveGates([gate]);
      out = cands[0]!;
    } else {
      const tries = [...state.gates, await gateKeyframe(deps, { node: job.node, parents, image: cands[1]!.bytes, projectId: job.projectId, attempt: state.gates.length + 1 })];
      let picked = await pickOfTwo(cands[0]!, cands[1]!, tries);
      if (thirdTry(job.node.type, picked.gate.ok)) picked = await refLastTry(cands, tries);
      else if (job.node.type === "shot_keyframe" && gazeFailed(picked.gate)) picked = await gazeLastTry(picked, tries);
      if (job.node.type === "shot_keyframe") picked = await textFallbackStep({ ...picked, gate: keepTextFlagged(picked.gate, tries.length) }, tries);
      await saveGates(tries);
      if (textFallback) await recordTextFallback(prisma, job.id, textFallback);
      if (!picked.gate.ok && whenAllTriesFail(job.node.type) === "fail") throw new PermanentError(`${what[0]!.toUpperCase()}${what.slice(1)} rejected after ${tries.length} tries: ${picked.gate.problems.join("; ")}`);
      out = picked.out;
    }
  } else {
  // On a retry the provider job may already exist: poll it again instead of paying twice.
  // (a Veo job polled after a restart falls back to Wan like a fresh one)
  out = job.providerJobId
    ? await fetchFinished(job.providerJobId).catch(async (err: unknown) => {
      if (!onVeo() || !veoFallsBack(err)) throw err;
      await fallBackToWan(err);
      return generateOn(await buildInput());
    })
    : await generate(await buildInput(), msExtra);

  // HOTFIX keyframe gate: no keyframe goes to video unless it is a photograph with exactly the
  // planned people (no copies of one person) and not red. Fails -> regenerate once with another
  // seed; fails again -> this shot stops here (its video job fails: never sent to Kaggle).
  if (gated) {
    let gate = await gateKeyframe(deps, { node: job.node, parents, image: out.bytes, projectId: job.projectId, attempt: 1 });
    const tries = [gate];
    if (!gate.ok) {
      log.warn({ problems: gate.problems, verdict: gate.verdict }, `${what} rejected, regenerating once`);
      await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `${what[0]!.toUpperCase()}${what.slice(1)} check: ${gate.problems[0]}. Trying again.` });
      const first = out;
      lastGazeFail = gazeFailed(gate);
      lastTextFail = textFailed(gate);
      lastSetFail = gate.setContinuity;
      out = await generate(await retryInput(gate.planned), { gateRetry: true });
      tries.push(await gateKeyframe(deps, { node: job.node, parents, image: out.bytes, projectId: job.projectId, attempt: 2 }));
      const second = out;
      ({ out, gate } = await pickOfTwo(first, out, tries));
      if (thirdTry(job.node.type, gate.ok)) ({ out, gate } = await refLastTry([first, second], tries));
      else if (job.node.type === "shot_keyframe" && gazeFailed(gate)) ({ out, gate } = await gazeLastTry({ out, gate }, tries));
    }
    // ads gap #8: only the in-picture text is still wrong after the last try: keep the frame, flagged (never a failed film)
    if (job.node.type === "shot_keyframe") ({ out, gate } = await textFallbackStep({ out, gate: keepTextFlagged(gate, tries.length) }, tries));
    await saveGates(tries);
    if (textFallback) await recordTextFallback(prisma, job.id, textFallback);
    // WORKFLOWS_PLAN §4i: the face still drifts after the redraws: stop this shot (no more spend) and ask for the photo
    if (!gate.ok && job.node.type === "shot_keyframe") {
      const spec = (job.node.params as { spec?: ResolvedSpec }).spec;
      const ask = needsPhoto(gate.identity, { label: `Shot ${job.node.planKey ?? job.nodeId}`, facing: spec?.facing ?? "toward" });
      if (ask) throw ask;
    }
    if (!gate.ok && whenAllTriesFail(job.node.type) === "fail") throw new PermanentError(`${what[0]!.toUpperCase()}${what.slice(1)} rejected after ${tries.length} tries: ${gate.problems.join("; ")}`);
  }
  // CLIP_RETAKE=1 (item 4, off by default): a clip that fails its check is made again ONCE on this same path
  // (generate: same adapter, same guard, both takes' cost in attemptCost). Never on a re-entry after the retake was
  // sent (request.clipRetake): a crashed job polls that retake again instead of paying for a third clip.
  // B4 BEST_OF=2: the hero + big-move shots get two takes and keep the better (instead of CLIP_RETAKE's retake-on-fail).
  // Never on a re-entry after the second take was sent (request.bestOfTake / clipRetake): no third paid clip.
  const reentry = job.request as { clipRetake?: unknown; bestOfTake?: unknown } | null;
  const clipPath = job.node.type === "shot_video" && adapter.capabilities.kind === "video" && job.node.modelId !== STILL_MODEL_ID && !reentry?.clipRetake && !reentry?.bestOfTake;
  // a second paid take only while the film is under FILM_BUDGET_USD (the cap covers retakes, not just first takes)
  const takeUsd = clipPath ? Number(job.estimateUsd ?? 0) : 0;
  const room = clipPath && !bridge ? await filmHasRoom(deps, job.projectId, job.id, { takeUsd, spentThisJobUsd: [...attemptCost.values()].reduce((a, b) => a + b, 0), capUsd: env.FILM_BUDGET_USD }) : { ok: false, filmUsd: 0 };
  if (clipPath && !bridge && !room.ok) log.warn({ filmUsd: room.filmUsd, cap: env.FILM_BUDGET_USD }, "no retake / second take: the film would pass FILM_BUDGET_USD");
  if (clipPath && !bridge && room.ok && bestOfShot(process.env, (job.node.params as { spec?: ResolvedSpec }).spec)) out = await bestOfClips(out);
  else if (clipPath && !bridge && room.ok && clipRetakeOn(process.env)) out = await clipRetake(out); // a bridge has no plan to check against
  }

  // trained face model (FACE_MODEL=1, off by default): the person's face repainted with their own LoRA (face box only),
  // checked against their photos; the original keyframe is kept in storage and named in the job record. A judge or
  // refine error never fails the shot: the Gemini keyframe is kept as it is.
  if (job.node.type === "shot_keyframe" && faceModelOn(process.env) && deps.faceRefine) {
    try {
      // the keyframe's own cost stays counted when refine passes are added to the attempts
      if (!attemptCost.size) attemptCost.set(out.id, out.status.costUsd ?? Number(job.estimateUsd ?? 0));
      const project = await prisma.project.findUnique({ where: { id: job.projectId }, select: { judgeModel: true } });
      const fm = await applyFaceModel(deps, { jobId: job.id, projectId: job.projectId, planKey: job.node.planKey, sheets: parents.filter((p) => p.type === "character_sheet"), frame: out.bytes, seed: job.node.seed, ...(project?.judgeModel ? { judgeModel: project.judgeModel } : {}), onCost: (id, usd) => attemptCost.set(id, usd) });
      if (fm.record) {
        out = { ...out, bytes: fm.frame };
        const cur = (await prisma.job.findUnique({ where: { id: job.id }, select: { request: true } }))?.request as Record<string, unknown> | null;
        await prisma.job.update({ where: { id: job.id }, data: { request: { ...(cur ?? {}), faceRefine: fm.record, identityPath: "face_model" } as never } });
        log.info({ kept: fm.record.kept, similarity: fm.record.similarity, flagged: fm.record.flagged }, `face model: ${fm.record.why}`);
        if (fm.record.flagged) await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", message: `Face check: ${fm.record.why}` });
      }
    } catch (err) {
      if (err instanceof JudgeQuotaError) throw err; // Leftovers L1: the face judge is out of quota: the keyframe waits
      log.warn({ err: (err as Error).message }, "face model pass skipped: the keyframe is kept as made");
    }
  }

  const { status } = out;
  let { bytes } = out;
  const providerJobId = out.id;
  const video = adapter.capabilities.kind === "video";
  // actual cost: provider-reported (OpenAI usage) > computed from the real clip (fal) > estimate
  // all attempts, not just the kept one (the guard meter is still the authority on GPU spend)
  if (status.costUsd != null) attemptCost.set(providerJobId, status.costUsd);
  let costUsd = attemptCost.size ? [...attemptCost.values()].reduce((a, b) => a + b, 0) : status.costUsd;
  costUsd ??= Number(job.estimateUsd);
  // lip-sync stream: a speaking shot's mouth is synced to the user's own recording (a failure keeps this clip)
  if (job.node.type === "shot_video" && video && !bridge) {
    const ls = await lipSyncClip(deps, { id: job.id, projectId: job.projectId, nodeId: job.nodeId, planKey: job.node.planKey, params: job.node.params }, bytes, (item, usd) => appendFalSpend(ledgerPath(), { item, costUsd: usd }));
    if (ls.record) {
      bytes = ls.bytes;
      costUsd += ls.costUsd;
      const req = (await prisma.job.findUnique({ where: { id: job.id }, select: { request: true } }))?.request;
      const base = req && typeof req === "object" && !Array.isArray(req) ? (req as Record<string, unknown>) : {};
      await prisma.job.update({ where: { id: job.id }, data: { request: { ...base, lipSync: ls.record } as object } });
      if (ls.record.synced) log.info({ lipSync: ls.record }, "clip lip-synced to the user's voice");
      else log.warn({ lipSync: ls.record }, "clip kept unsynced");
    }
  }
  // GAPS #2: the kept take's returned last frame is stored with the take (the next continuing shot reads it from here)
  const lastPng = video ? lastFrames.get(providerJobId) : undefined;
  if (lastPng) {
    const key = outputKey(job.projectId, job.nodeId, job.id, "mp4").replace(/\.mp4$/, ".last.png");
    await deps.storage.put(key, lastPng, "image/png");
    const req = (await prisma.job.findUnique({ where: { id: job.id }, select: { request: true } }))?.request;
    const base = req && typeof req === "object" && !Array.isArray(req) ? (req as Record<string, unknown>) : {};
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...base, returnedLastFrame: { key, providerJobId } } as object } });
  }
  await completeJob(deps, job.id, { bytes, ext: video ? "mp4" : "png", contentType: video ? "video/mp4" : "image/png", costUsd });
  if (job.node.type === "shot_keyframe") {
    await renderPreviews(deps, job.nodeId, bytes); // watch the film as stills right away
  }
}

/**
 * Wraps processGeneration with the retry rules:
 * permanent error, or transient error on the last attempt -> failed + credits released.
 * transient error with attempts left -> rethrow so BullMQ retries with backoff.
 */
export async function handleGeneration(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  try {
    await processGeneration(deps, bull, token);
  } catch (err) {
    if (err instanceof DelayedError) throw err;
    // "Cancel film" already closed the job: no retry, no fallback (a living still), no quota wait
    if (await isCancelled(deps, bull.data.jobId).catch(() => false)) return;
    const message = (err as Error).message;
    // the judge is out of quota (not the image/video model): pause until the earliest reset, no provider switch
    if (err instanceof JudgeQuotaError) {
      await waitForQuota(deps, bull, message, token, err.retryAfterMs ? new Date(Date.now() + err.retryAfterMs) : undefined);
      throw new DelayedError();
    }
    // Veo (premium hero): Vertex paused (VERTEX_MAX_USD cap or a billing error) or Veo's request quota: the shot waits
    // (never a Kaggle / Cloudflare / still hand-over; Shayan resumes a paused Vertex)
    const name = (err as Error)?.name;
    if (name === "VertexPausedError" || name === "VeoQuotaError") {
      const ms = (err as { retryAfterMs?: number }).retryAfterMs ?? 30 * 60_000;
      await waitForQuota(deps, bull, message, token, new Date(Date.now() + ms));
      throw new DelayedError();
    }
    if (err instanceof ProviderQuotaError) {
      // Modal credit used up: a shot video becomes a living still of its keyframe (Kaggle removed 2026-11-26)
      if (await fallBackToStill(deps, bull, message, token)) throw new DelayedError();
      if (await fallBackToCloudflare(deps, bull, message, token)) throw new DelayedError();
      await waitForQuota(deps, bull, message, token);
      throw new DelayedError();
    }
    // our network is down (nothing reached the provider): pause and resume, never fail or fall back for it
    if (await pauseForNetwork(deps, bull, err, token)) throw new DelayedError();
    const lastAttempt = bull.attemptsMade + 1 >= (bull.opts.attempts ?? 1);
    if (err instanceof PermanentError || lastAttempt) {
      // a video clip the GPU could not make becomes a living still of its keyframe (never a missing shot).
      // Only when the provider reported the job FAILED: a network outage on our side is not a GPU failure
      // (Ridge at Dawn 2026-11-22: s3 fell back during Shayan's internet drop)
      if (err instanceof PermanentError && !(err instanceof StoryboardGateError) && (await fallBackToStill(deps, bull, message, token))) throw new DelayedError();
      await failJob(deps, bull.data.jobId, message);
      return;
    }
    deps.logger.warn({ jobId: bull.data.jobId, err: message, attempt: bull.attemptsMade + 1 }, "transient error, will retry");
    throw err;
  }
}

/**
 * Free daily limit reached (SPEC_ADDENDUM A3/A4): never crash, never drop.
 * Job + node -> waiting_quota, tell the UI, try again after the next UTC reset.
 * The credit hold stays until the job really finishes.
 */
async function waitForQuota(deps: Deps, bull: BullJob<{ jobId: string }>, message: string, token?: string, at?: Date): Promise<void> {
  const job = await deps.prisma.job.update({ where: { id: bull.data.jobId }, data: { status: "waiting_quota", error: message } });
  await deps.prisma.node.update({ where: { id: job.nodeId }, data: { status: "waiting_quota" } });
  const resumeAt = at ?? nextUtcReset();
  deps.logger.warn({ jobId: job.id, nodeId: job.nodeId, projectId: job.projectId, resumeAt }, "quota reached, job waiting");
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "waiting_quota", message: `${message} · resumes ${resumeAt.toISOString().slice(0, 16).replace("T", " ")} UTC` });
  await bull.moveToDelayed(resumeAt.getTime(), token);
}

/**
 * Keyframes on Modal (A3 step 1) fall back to the same model on Cloudflare's free tier when the
 * Modal credit runs out: the node switches model and the job runs again right away.
 */
async function fallBackToCloudflare(deps: Deps, bull: BullJob<{ jobId: string }>, reason: string, token?: string): Promise<boolean> {
  const cf = `cf:${env.CF_IMAGE_MODEL}`;
  const job = await deps.prisma.job.findUnique({ where: { id: bull.data.jobId }, include: { node: true } });
  if (!job || job.node.modelId !== MODAL_IMAGE_MODEL_ID || !deps.registry.has(cf)) return false;
  await deps.prisma.$transaction([
    deps.prisma.node.update({ where: { id: job.nodeId }, data: { modelId: cf, provider: "cloudflare", status: "queued" } }),
    deps.prisma.job.update({ where: { id: job.id }, data: { provider: cf, providerJobId: null, status: "queued", error: `fell back to Cloudflare: ${reason.slice(0, 200)}` } }),
  ]);
  deps.logger.warn({ jobId: job.id, reason }, "Modal credit used up: keyframes fall back to Cloudflare");
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "queued", message: "Modal credit used up · continuing on Cloudflare's free tier" });
  await bull.moveToDelayed(Date.now() + 1000, token);
  return true;
}

/**
 * The living still is only a fallback now (supervisor review P0.2): a shot video whose GPU job failed
 * for good is rendered from its keyframe by ffmpeg instead, so the film keeps every shot.
 */
async function fallBackToStill(deps: Deps, bull: BullJob<{ jobId: string }>, reason: string, token?: string): Promise<boolean> {
  const job = await deps.prisma.job.findUnique({ where: { id: bull.data.jobId }, include: { node: true } });
  if (!job || job.node.type !== "shot_video" || !job.node.modelId.startsWith("modal:") || !deps.registry.has(STILL_MODEL_ID)) return false;
  await deps.prisma.$transaction(async (tx) => {
    await tx.node.update({ where: { id: job.nodeId }, data: { modelId: STILL_MODEL_ID, provider: "still", status: "queued" } });
    await tx.job.update({ where: { id: job.id }, data: { provider: STILL_MODEL_ID, providerJobId: null, status: "queued", error: `fell back to a living still: ${reason.slice(0, 300)}` } });
    // the model is part of the content hash: every open job in the project (this one, the film's assembly)
    // must expect the NEW hashes, or the still and the film come out "stale" and assembly refuses them
    const { hashes } = await projectHashes(tx, job.projectId);
    const open = await tx.job.findMany({ where: { projectId: job.projectId, status: { in: ["queued", "running", "waiting_quota"] } }, select: { id: true, nodeId: true, inputHash: true } });
    for (const o of open) {
      const h = hashes.get(o.nodeId);
      if (h && h !== o.inputHash) await tx.job.update({ where: { id: o.id }, data: { inputHash: h } });
    }
  });
  deps.logger.warn({ jobId: job.id, reason }, "video model failed: falling back to a living still");
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "queued", message: "The video model failed on this shot · using a still of its keyframe instead" });
  await bull.moveToDelayed(Date.now() + 1000, token);
  return true;
}
const STILL_MODEL_ID = "still:ffmpeg";

/** Any uploaded image (jpg/webp/png) -> png bytes (image adapters and the gate expect png). */
async function toPng(bytes: Buffer): Promise<Buffer> {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return bytes;
  const { execFile } = await import("node:child_process");
  return new Promise((resolve, reject) => {
    const p = execFile("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-frames:v", "1", "-f", "image2", "-c:v", "png", "pipe:1"], { encoding: "buffer", maxBuffer: 64 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout as Buffer)));
    p.stdin?.end(bytes);
  });
}

/** The head-and-shoulders top of a full-body identity photo (person centred, facing the camera). */
/** The head of a centred full-body portrait as a square, upscaled (more face pixels for identity). */
const FACE_CROP = "crop=iw*0.34:iw*0.34:iw*0.33:ih*0.015,scale=640:640:flags=lanczos";
async function cropFace(png: Buffer): Promise<Buffer> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    const p = execFile("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", FACE_CROP, "-frames:v", "1", "-f", "image2", "-c:v", "png", "pipe:1"], { encoding: "buffer", maxBuffer: 64 << 20 }, (err, stdout) => resolve(err ? png : (stdout as Buffer)));
    p.stdin?.end(png);
  });
}

/** A shot video whose keyframe is not approved: failed as it is (never a living-still fallback). */
export class StoryboardGateError extends PermanentError {}

/** The job was closed by "Cancel film" (or anything else) while the worker held it. */
export async function isCancelled(deps: Pick<Deps, "prisma">, jobId: string): Promise<boolean> {
  const row = await deps.prisma.job.findUnique({ where: { id: jobId }, select: { status: true, error: true } });
  return !row || (row.status === "failed" && row.error === CANCELLED_BY_USER);
}

/**
 * Seedance reference-to-video: the images of the people, places and products in this shot (the keyframe's own
 * reference parents: character sheets (people, products) then the location), in that order. The keyframe itself is added
 * after them by buildGenInput, so it is the last @Image (the planned first frame). Missing outputs are skipped.
 */
export async function seedanceReferenceImages(deps: Pick<Deps, "prisma" | "storage">, parents: { id: string; type: string }[]): Promise<Buffer[]> {
  return (await seedanceReferences(deps, parents)).images;
}

/**
 * The same images with their roles (gap #7): person / product / other kind (character sheets) or place (location), named
 * by the node's description ("Mira: ..."), so the Seedance prompt says "@Image1 is Mira", "@Image3 is the place (Kitchen)".
 */
export async function seedanceReferences(deps: Pick<Deps, "prisma" | "storage">, parents: { id: string; type: string }[]): Promise<{ images: Buffer[]; labels: { kind: string; name: string }[] }> {
  const keyframes = parents.filter((p) => p.type === "shot_keyframe");
  if (!keyframes.length) return { images: [], labels: [] };
  const edges = await deps.prisma.edge.findMany({ where: { toNodeId: { in: keyframes.map((k) => k.id) } }, include: { from: true } });
  const rank = { character_sheet: 0, location_ref: 1 } as Record<string, number>; // products are character_sheet (kind "product")
  const refs = edges.map((e) => e.from).filter((n) => n.type in rank && n.status === "succeeded" && n.outputKey?.endsWith(".png"));
  const seen = new Set<string>();
  const unique = refs.filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true))).sort((a, b) => rank[a.type]! - rank[b.type]!);
  const labels = unique.map((n) => {
    const params = (n.params ?? {}) as { kind?: unknown; description?: unknown };
    const name = String(params.description ?? "").split(":")[0]!.trim() || (n.type === "location_ref" ? "this shot's place" : "this shot's subject");
    return { kind: n.type === "location_ref" ? "place" : String(params.kind ?? "person"), name };
  });
  return { images: await Promise.all(unique.map((n) => deps.storage.get(n.outputKey!))), labels };
}
