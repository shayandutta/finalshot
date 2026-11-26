import { outputKey } from "@frameloop/db";
import { ModalAudioAdapter, NetworkDownError, PermanentError, type MusicComposer, type MusicResult } from "@frameloop/providers";
import { ledgerPath } from "@frameloop/llm";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { DelayedError, type Job as BullJob } from "bullmq";
import type { Deps } from "../deps";
import { publish } from "../events";
import { completeJob, failJob } from "../generation/finalize";
import { EDITING_MESSAGE, FINISHING_MESSAGE, LAST_FRAME_DRIFT, filmFpsOf, filmSizeFor, type ShotList, type ShotSpecInput, brandSteps, TRANSITION_BRIDGE_MAX_SEC, intensityOf, contactOf, sessionUserText, titleCardFor, endsOnLogoSting } from "@frameloop/shared";
import { probeVideo } from "../media/frames";
import { pauseForNetwork } from "../network";
import { assembleFilm } from "./assemble";
import { entryFrames, FILM_FPS, formatEdl, type Edl, type EdlOptions } from "./edl";
import { buildVoiceTrack, placementRanges, voicePlacements, type ShotLine } from "./speech";
import { editFilm, editorPassEnabled, type EditShot } from "./editor";
import { appendPackshot, brandKitFor, c2paSign, joinBrandCard, joinTitleCard, kitEndLine, logoSkipRanges, overlayLogo, PACKSHOT_SEC, reframe, variantAspects, type KitPrisma, type TitleCardRecord } from "./brand";
import { conformFps } from "./format";
import { planGraphicsStep } from "./motionPlan";
import { textFallbacksForFilm } from "./textFallback";
import { checkFilmCuts, cutCheckEnabled, plainEdl, type CutCheckRecord, type CutPlanShot } from "../continuity/cuts";
import { ambienceKeyFor, type AmbienceKey } from "./ambience";
import { audioEnabled, composeAndSnap, soundMix, type SoundPlan, type SoundRecord } from "./sound";
import { LOUDNESS_TARGETS, loudnessTargetOf, normaliseLoudness, type LoudnessRecord } from "./loudness";
import { editProfileOf, roleOf, type EditProfile, type GrammarLine } from "./grammar";
import { clipTiming, edlSegments, filmSegments, finishEnabled, finishFilm, finishOptions, finisherFromEnv, rawFilmKey, shotLook, withLooks } from "./finish";

const WAIT_MS = 3_000;
const MAX_WAIT_MS = 48 * 60 * 60_000; // shots may wait for a daily quota reset
const IN_FLIGHT = new Set(["queued", "running", "waiting_quota"]);

/**
 * final_film job: wait for every connected shot video, download them in
 * order (params.shotOrder first, then any other inputs by creation time),
 * assemble, then the same completeJob as generation (MinIO + capture credits).
 */
export async function processAssembly(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  const { prisma } = deps;
  const job = await prisma.job.findUnique({ where: { id: bull.data.jobId }, include: { node: true } });
  if (!job || job.status === "succeeded" || job.status === "failed") return;
  const log = deps.logger.child({ jobId: job.id, nodeId: job.nodeId, projectId: job.projectId });

  const filmParams = job.node.params as { shotOrder?: string[]; onlyOrdered?: boolean; finish?: boolean; editorPass?: boolean; audio?: boolean };
  const inputsAll = (await prisma.edge.findMany({ where: { toNodeId: job.nodeId }, include: { from: true } })).map((e) => e.from);
  // Part 3 morph bridges are optional inputs: a failed one (Wan FLF NOT deployed) never blocks the film, the edit cuts hard
  const { bridges: bridgeNodes, shots: shotInputs } = splitBridges(inputsAll);
  const bridgesPending = bridgeNodes.filter((b) => IN_FLIGHT.has(b.status));
  const shots = shotInputs
    // Re-render final: only the approved shots (listed in shotOrder) make the film
    .filter((s) => !filmParams.onlyOrdered || (filmParams.shotOrder ?? []).includes(s.id))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  if (shots.length === 0) throw new PermanentError("the final film has no shot videos connected");

  const pending = [...shots.filter((s) => s.status !== "succeeded"), ...bridgesPending];
  if (pending.length > 0) {
    const blocked = pending.find((s) => !IN_FLIGHT.has(s.status));
    if (blocked) throw new PermanentError(`shot video ${blocked.id} is ${blocked.status}; generate it first`);
    if (Date.now() - job.createdAt.getTime() > MAX_WAIT_MS) throw new PermanentError("waited too long for the shots");
    await bull.moveToDelayed(Date.now() + WAIT_MS, token);
    throw new DelayedError();
  }

  const order = (filmParams.shotOrder ?? []).filter((id) => shots.some((s) => s.id === id));
  const ordered = [...order.map((id) => shots.find((s) => s.id === id)!), ...shots.filter((s) => !order.includes(s.id))];

  await prisma.job.update({ where: { id: job.id }, data: { status: "running", startedAt: job.startedAt ?? new Date(), attempts: { increment: 1 } } });
  await prisma.node.update({ where: { id: job.nodeId }, data: { status: "running" } });
  await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", progress: 0, message: EDITING_MESSAGE });

  const clips = await Promise.all(ordered.map((s) => deps.storage.get(s.outputKey!)));
  // gap #12: a shot whose must-read text stayed wrong after the redraws: the planned words composited (still shot) or a
  // designed caption, never garbled text in the film; recorded as request.textFallbacks
  const textFallbacks = await textFallbacksForFilm(deps, job.projectId, ordered, clips);
  if (textFallbacks.length) {
    log.warn({ textFallbacks }, "in-picture text fallbacks applied");
    const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, textFallbacks } as object } });
    job.request = { ...request, textFallbacks } as unknown as typeof job.request;
  }
  // R5: the film size comes from the plan (aspect + the live video model's resolution), never from
  // a clip (a 480p living still first made a 720p film 480p: Mountain Wanderer). Every clip is
  // scaled and cropped to it. Keep their audio.
  const probes = await Promise.all(clips.map(probeVideo));
  const project = await prisma.project.findUnique({ where: { id: job.projectId }, select: { aspect: true } });
  const live = ordered.find((s) => s.modelId !== "still:ffmpeg");
  // gap #13: the FILM size (a 2.39:1 film's clips are rendered 16:9; the editor centre-crops them to scope)
  const size = filmSizeFor(project?.aspect, live?.modelId);
  const finishOn = finishEnabled(process.env, filmParams.finish);
  // editor pass (docs/EDITOR_PASS.md): off by default (EDITOR_PASS=1 or params.editorPass); off -> the plain stitch
  let edit: { film: Buffer; edl: Edl } | { skipped: string } | null = null;
  const sound = audioEnabled(process.env, filmParams.audio) ? { plan: await soundPlanFor(deps, job.projectId), record: { applied: false } as SoundRecord, music: undefined as MusicResult | undefined } : null;
  if (editorPassEnabled(process.env, filmParams.editorPass)) {
    const made = await Promise.all(bridgeNodes.filter((b) => b.status === "succeeded" && b.outputKey).map(async (b) => ({ from: (b.params as { bridge: { from: string } }).bridge.from, clip: await deps.storage.get(b.outputKey!) })));
    const shotsIn = withBridges(await editShots(deps, job.projectId, ordered, clips, probes.map((p) => p.audio)), made);
    // the A7 finisher grades with the same v2 LUT: grade once only. Part 2: the plan's cold open and end card
    // Part 5 (AUDIO_ENABLED): the music bed is made on the EDL before the cut, so the cuts can snap to its beats
    const beforeCut = sound ? async (e: Edl, limits: Parameters<typeof composeAndSnap>[1]) => {
      const r = await composeAndSnap(e, limits, { composer: composerFromEnv(process.env), plan: sound.plan, logger: log });
      sound.music = r.music;
      sound.record.music = r.record;
      sound.record.snapped = r.snapped;
      return r.edl;
    } : undefined;
    edit = "skipped" in shotsIn ? shotsIn : await editFilm(shotsIn.shots, { size, grade: !finishOn, structure: shotsIn.structure, ...(shotsIn.grammar ? { grammar: shotsIn.grammar } : {}), ...(beforeCut ? { beforeCut } : {}) }).catch((err: Error) => {
      if (err instanceof NetworkDownError) throw err; // the music call never reached Modal: pause, redo the film later
      return { skipped: `editor pass failed: ${err.message.slice(0, 300)}` };
    });
    if ("cardTextSkipped" in edit && edit.cardTextSkipped) log.warn({ reason: edit.cardTextSkipped }, "end card without its line");
    const overlaySkipped = (edit as { overlaySkipped?: string[] }).overlaySkipped;
    if (overlaySkipped?.length) log.warn({ reasons: overlaySkipped }, "text overlays not drawn");
    if ("skipped" in edit) log.warn({ reason: edit.skipped }, "editor pass skipped; plain stitch");
    else log.info({ edl: formatEdl(edit.edl) }, "film cut from the EDL");
    // action motion item 6 (stream C): soundMix reads edit.edl.contacts (FilmContact[], film seconds) itself and places
    // the hit layers; its hits / dips are recorded on sound.record below
  }
  let film = edit && "film" in edit ? edit.film : await assembleFilm(clips, size, probes.map((p) => p.audio));
  log.info({ shots: ordered.length, bytes: film.length }, "film assembled");
  if (sound) {
    // Part 5: music bed + ambience per place (J-cuts) + ducks + -14 LUFS, on the cut film; a failure keeps the film's own sound
    if (sound.music) {
      await appendSpend({ app: "frameloop-audio", item: `music bed ${job.id}`, jobUsd: sound.music.usd, source: "job-reported (frameloop-audio /result usd_total); guard meter: GET /usage" }).catch((err: Error) => log.warn({ err: err.message }, "spend ledger line not written"));
      const musicKey = outputKey(job.projectId, job.nodeId, job.id, "mp4").replace(/\.mp4$/, "") + ".music.flac";
      await deps.storage.put(musicKey, sound.music.bytes, "audio/flac");
    }
    if (edit && "edl" in edit) {
      const keyOf = ambienceKeys(sound.plan);
      try {
        // WORKFLOWS_PLAN §4e-2: the plan's ONE voice track (the world-A clip's audio or the user's recording), unbroken
        // lip-sync stream: without one track, the per-shot recordings are laid under their (lip-synced) shots
        const own = await voiceTrackFor(deps, job.projectId);
        const perShot = own ? undefined : await shotVoiceTrack(deps, ordered, edit.edl).catch((err: Error) => { log.warn({ err: err.message }, "per-shot voice track not built: the clips keep their own sound"); return undefined; });
        const voice = own ?? (perShot ? { audio: perShot.audio, source: "per_shot" } : undefined);
        const m = await soundMix(film, edit.edl, { music: sound.music, plan: sound.plan, keyOf, env: process.env, ...(voice ? { voice } : {}), ...(perShot ? { speechLines: perShot.lines } : {}) });
        film = m.film;
        Object.assign(sound.record, { applied: true, lufs: m.lufs, truePeak: m.truePeak, ...(m.limitDb ? { limitDb: m.limitDb } : {}), ...(m.trimDb ? { trimDb: m.trimDb } : {}), ...(m.musicLoops ? { musicLoops: m.musicLoops } : {}), ambience: m.ambience, sfx: m.sfx, silence: m.silence, hits: m.hits, dips: m.dips, ...(m.ducking ? { ducking: m.ducking } : {}), ...(m.sfxLibrary ? { sfxLibrary: m.sfxLibrary } : {}), ...(voice ? { voice: { source: voice.source, offsetSec: voice.offsetSec ?? 0 } } : {}) });
        log.info({ lufs: m.lufs, truePeak: m.truePeak, music: !!sound.music, cues: m.ambience.length, sfx: m.sfx.length, silence: m.silence }, "sound mixed");
      } catch (err) {
        sound.record.reason = `sound mix failed: ${(err as Error).message.slice(0, 300)}`;
        log.warn({ reason: sound.record.reason }, "film keeps its own sound");
      }
    } else sound.record.reason = "no editor cut (EDITOR_PASS off or the editor pass was skipped): the sound mix needs the EDL";
    const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
    const next = { ...request, sound: sound.record };
    await prisma.job.update({ where: { id: job.id }, data: { request: next as object } });
    job.request = next as unknown as typeof job.request;
  }
  if (edit) {
    const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
    const rec = "edl" in edit ? { edl: edit.edl } : { edlSkipped: edit.skipped };
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, ...rec } as object } });
    job.request = { ...request, ...rec } as typeof job.request;
  }
  // editor pass §8, the cut check (PHASE 4): off by default (CUT_CHECK=1); judged on the cut film, before
  // finishing (same frames), and recorded on the job; a failed check never fails the film
  const cuts = await cutCheckRecord(deps, process.env, { projectId: job.projectId, film, edl: edit && "edl" in edit ? edit.edl : undefined, shots: ordered.map((s, i) => ({ id: s.planKey ?? s.id, durationSec: probes[i]!.duration })) });
  if (cuts) {
    if ("cutsSkipped" in cuts) log.warn({ reason: cuts.cutsSkipped }, "cut check skipped");
    else log.info({ cuts: cuts.cuts.summary }, "cut check");
    const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
    const next = { ...request, ...cuts };
    await prisma.job.update({ where: { id: job.id }, data: { request: next as object } });
    job.request = next as typeof job.request;
  }
  // A7 finishing: off by default (FINISH_ENABLED=1 or params.finish); off -> the film above, untouched
  let output = film;
  if (finishOn) {
    const timings = await Promise.all(clips.map(clipTiming));
    // the editor's cut when there is one (trimmed shots), else the whole clips (plain stitch)
    // GRADE_V3: each shot carries its place's look (light / time of day) to the finisher
    const looks = finishOptions(process.env).gradeV3 ? ordered.map((s) => shotLook(s.params)) : null;
    const fromEdl = edit && "edl" in edit ? edlSegments(edit.edl, new Map(ordered.map((s, i) => [s.planKey ?? s.id, timings[i]!.fps])), looks ? new Map(ordered.map((s, i) => [s.planKey ?? s.id, looks[i]!])) : undefined) : null;
    const segments = fromEdl ?? (looks ? withLooks(filmSegments(timings), looks) : filmSegments(timings));
    // the result page shows "Finishing" from here (filmProgress in @frameloop/shared)
    await publish(deps.redis, { projectId: job.projectId, nodeId: job.nodeId, jobId: job.id, status: "running", progress: 0.8, message: FINISHING_MESSAGE });
    const finished = await finishFilm(film, segments, { enabled: true, finisher: finisherFromEnv(process.env), logger: log, options: finishOptions(process.env) });
    output = finished.film;
    // keep BOTH files: the raw film next to the finished one, so the first video runs can compare them
    if (finished.record?.applied) {
      const rawKey = rawFilmKey(outputKey(job.projectId, job.nodeId, job.id, "mp4"));
      await deps.storage.put(rawKey, film, "video/mp4");
      finished.record.rawKey = rawKey;
    }
    const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, finish: finished.record } as object } });
    job.request = { ...request, finish: finished.record } as typeof job.request; // later records (loudness, brand) keep it
  }
  // loudness targets (ads gap #5 / #13): the final mix normalised to the platform's LUFS / true peak; OFF unless
  // LOUDNESS_TARGET (or params.loudness / the plan's loudness) is set. Before brand finishing: C2PA signs the final audio.
  const platform = loudnessTargetOf(process.env, (filmParams as { loudness?: unknown }).loudness, (await soundPlanFor(deps, job.projectId)) as { loudness?: unknown } | null);
  if (platform) {
    let rec: LoudnessRecord;
    try {
      const r = await normaliseLoudness(output, platform);
      output = r.film;
      rec = r.record;
      log.info({ loudness: rec }, rec.applied ? "loudness normalised" : "loudness pass skipped");
    } catch (err) {
      rec = { platform, target: { ...LOUDNESS_TARGETS[platform] }, applied: false, reason: `loudness pass failed: ${(err as Error).message.slice(0, 300)}` };
      log.warn({ reason: rec.reason }, "film keeps its loudness");
    }
    const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
    await prisma.job.update({ where: { id: job.id }, data: { request: { ...request, loudness: rec } as object } });
    job.request = { ...request, loudness: rec } as unknown as typeof job.request;
  }
  // gap #13: a 25 / 30 fps film is conformed after the edit and the finish (the editor cuts at 24); 24 -> untouched.
  // Before brand finishing, so the packshot card and the aspect versions are made at the film's own rate.
  const fps = filmFpsOf((await prisma.quickstartSession.findFirst({ where: { projectId: job.projectId }, orderBy: { createdAt: "desc" }, select: { messages: true } }))?.messages);
  if (fps !== 24) output = await conformFps(output, fps).catch((err: Error) => { log.warn({ fps, err: err.message.slice(0, 200) }, "fps conform failed: the film stays at 24 fps"); return output; });
  // ads gap #9: plan.graphics (motion-graphics segments) into the cut; a plan without graphics -> the film untouched
  // the music bed (when the film has one) carries on under the graphics, else the film's own sound before each insert
  output = await planGraphicsStep(deps, job, output, edit && "edl" in edit ? edit.edl : undefined, log, sound?.record.applied ? sound.music?.bytes : undefined);
  // ads gap #14: the opening title card (only when the user's text asks for a title); before brand finishing, so the
  // aspect versions and the C2PA signature include it; never fails the film
  output = await titleCardFinishing(deps, job, output, log);
  // E5 brand finishing (ads with a brand kit): real packshot, logo, aspect versions, C2PA; never fails the film
  output = await brandFinishing(deps, job, output, log);
  await completeJob(deps, job.id, { bytes: output, ext: "mp4", contentType: "video/mp4" });
}

/** WORKFLOWS_PLAN §4e-2: the plan's voice track as audio bytes (the asset's file; ffmpeg reads the audio of a video). */
export async function voiceTrackFor(deps: Pick<Deps, "prisma" | "storage">, projectId: string): Promise<{ audio: Buffer; offsetSec?: number; source: string } | undefined> {
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const vt = (session?.plan as { voiceTrack?: { assetId: string; source: string; offsetSec?: number } } | null)?.voiceTrack;
  if (!vt) return undefined;
  const asset = await deps.prisma.userAsset.findUnique({ where: { id: vt.assetId }, select: { storageKey: true } });
  if (!asset) return undefined;
  return { audio: await deps.storage.get(asset.storageKey), source: vt.source, ...(vt.offsetSec ? { offsetSec: vt.offsetSec } : {}) };
}

/**
 * Ads gap #14: the title card before the first shot, when the session's user text asks for a title (titleCardFor), in
 * the brand kit's font + colours (fallback: Instrument Serif on the first frame's edge colour). Recorded on
 * request.titleCard; a failure is recorded and the film goes on without the card.
 */
async function titleCardFinishing(deps: Deps, job: { id: string; projectId: string; request: unknown }, film: Buffer, log: Deps["logger"]): Promise<Buffer> {
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId: job.projectId }, orderBy: { createdAt: "desc" }, select: { plan: true, messages: true } });
  const card = titleCardFor(sessionUserText(session?.messages), (session?.plan ?? null) as Pick<ShotList, "title" | "titleCard"> | null);
  if (!card) return film;
  let rec: TitleCardRecord | { text: string; problem: string };
  try {
    const brand = await brandKitFor(deps.prisma as unknown as KitPrisma, job.projectId);
    const r = await joinTitleCard(film, card, brand?.kit);
    film = r.film;
    rec = r.record;
    log.info({ titleCard: rec }, "title card joined at the start");
  } catch (err) {
    rec = { text: card.text, problem: `title card: ${(err as Error).message.slice(0, 200)}` };
    log.warn(rec, "title card skipped");
  }
  const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
  await deps.prisma.job.update({ where: { id: job.id }, data: { request: { ...request, titleCard: rec } as object } });
  job.request = { ...request, titleCard: rec };
  return film;
}

/** E5: what the brand finish did, on the job record (request.brand). */
export interface BrandRecord { packshot?: boolean; logo?: boolean; kit?: string; endCard?: boolean; variants?: Record<string, string>; c2pa?: "production" | "test" | null; problems: string[] }

async function brandFinishing(deps: Deps, job: { id: string; projectId: string; nodeId: string; request: unknown }, film: Buffer, log: Deps["logger"]): Promise<Buffer> {
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId: job.projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = (session?.plan ?? null) as Pick<ShotList, "style" | "adLook" | "workflow" | "brand" | "shots" | "endCard" | "graphics"> | null;
  // WORKFLOWS_PLAN Phase 2: the plan's preset lists its finishing steps (today: the two ad presets list all four)
  const steps = brandSteps(plan);
  if (!plan || !steps.any) return film;
  const rec: BrandRecord = { problems: [] };
  // gap #14: the user's brand kit (none -> exactly as before)
  const brand = await brandKitFor(deps.prisma as unknown as KitPrisma, job.projectId);
  if (brand) rec.kit = brand.kit.name;
  const logoKey = plan.brand?.logoKey ?? brand?.logoKey;
  const step = async (name: string, fn: () => Promise<Buffer>) => {
    try { film = await fn(); return true; } catch (err) { rec.problems.push(`${name}: ${(err as Error).message.slice(0, 200)}`); return false; }
  };
  if (steps.packshot && plan.brand?.productKey) rec.packshot = await step("packshot", async () => appendPackshot(film, await deps.storage.get(plan.brand!.productKey!), plan.brand!.cta ?? (brand?.kit.tagline || undefined), brand?.kit));
  // the logo stays off the title card, the motion-graphics segments and the packshot card (they carry the brand)
  if (steps.logo && logoKey) rec.logo = await step("logo", async () => overlayLogo(film, await deps.storage.get(logoKey), { skip: logoSkipRanges(job.request), ...(rec.packshot ? { tailSec: PACKSHOT_SEC } : {}) }));
  // gap #14: an ad without a product photo ends on the kit's brand card (the editor left out the farsight end card)
  if (kitEndCardOn(plan, !!brand) && brand) rec.endCard = await step("brand end card", async () => joinBrandCard(film, brand.kit, "end", { line: kitEndLine(brand.kit, plan.endCard?.text), ...(logoKey ? { logo: await deps.storage.get(logoKey) } : {}) }));
  // provenance last on the main film; each aspect version is signed too
  const signed = !steps.c2pa ? null : await c2paSign(film, "finalshot ad").catch((err: Error) => { rec.problems.push(`c2pa: ${err.message.slice(0, 200)}`); return null; });
  rec.c2pa = signed?.signer ?? null;
  const main = signed?.film ?? film;
  if (steps.variants) try {
    const { width, height } = await videoDims(main);
    rec.variants = {};
    for (const a of variantAspects(width, height)) {
      const v = await reframe(film, a);
      const s = steps.c2pa ? await c2paSign(v, `finalshot ad ${a}`).catch(() => null) : null;
      const key = outputKey(job.projectId, job.nodeId, job.id, "mp4").replace(/\.mp4$/, `.${a.replace(":", "x")}.mp4`);
      await deps.storage.put(key, s?.film ?? v, "video/mp4");
      rec.variants[a] = key;
    }
  } catch (err) { rec.problems.push(`aspects: ${(err as Error).message.slice(0, 200)}`); }
  if (rec.problems.length) log.warn({ problems: rec.problems }, "brand finishing: some steps skipped");
  const request = (job.request && typeof job.request === "object" && !Array.isArray(job.request) ? job.request : {}) as Record<string, unknown>;
  await deps.prisma.job.update({ where: { id: job.id }, data: { request: { ...request, brand: rec } as object } });
  return main;
}

async function videoDims(film: Buffer): Promise<{ width: number; height: number }> {
  const p = await probeVideo(film);
  if (p.width && p.height) return { width: p.width, height: p.height };
  throw new Error("could not read the film's size");
}

/** Same retry rules as generation: permanent or last attempt -> failed + credits released. */
export async function handleAssembly(deps: Deps, bull: BullJob<{ jobId: string }>, token?: string): Promise<void> {
  try {
    await processAssembly(deps, bull, token);
  } catch (err) {
    if (err instanceof DelayedError) throw err;
    // finishing could not reach Modal (our network): pause and redo the film when it is back, never ship it unfinished
    if (await pauseForNetwork(deps, bull, err, token)) throw new DelayedError();
    const last = bull.attemptsMade + 1 >= (bull.opts.attempts ?? 1);
    if (err instanceof PermanentError || last) {
      await failJob(deps, bull.data.jobId, (err as Error).message);
      return;
    }
    throw err;
  }
}

/**
 * What the editor needs per shot: its keyframe, planned length, whether it is the payoff (the hero),
 * whether time passes before it (plan field, step 4: read if present) and whether the clip check flagged
 * drift. Any shot without a keyframe -> { skipped } and the plain stitch.
 */
export async function editShots(deps: Pick<Deps, "prisma" | "storage">, projectId: string, ordered: { id: string; planKey: string | null; params: unknown }[], clips: Buffer[], audio: boolean[], env: NodeJS.ProcessEnv = process.env): Promise<{ shots: EditShot[]; structure: Pick<EdlOptions, "coldOpen" | "endCard" | "overlays" | "switchFallback" | "bridgeMaxSec">; grammar?: { profile?: EditProfile; dialogue?: GrammarLine[] } } | { skipped: string }> {
  const { prisma, storage } = deps;
  const session = await prisma.quickstartSession.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = (session?.plan ?? null) as (Pick<ShotList, "coldOpen" | "endCard" | "overlays" | "brand" | "style"> & { beats?: { id: string; kind?: string; importance?: number }[]; shots?: { id: string; beatId?: string; action?: string; timePasses?: boolean; continues?: boolean; spec?: ShotSpecInput; role?: unknown }[]; dialogue?: GrammarLine[]; voiceTrack?: unknown; editProfile?: unknown }) | null;
  const out: EditShot[] = [];
  for (const [i, v] of ordered.entries()) {
    const kf = (await prisma.edge.findFirst({ where: { toNodeId: v.id, from: { type: "shot_keyframe" } }, include: { from: true } }))?.from;
    if (!kf?.outputKey) return { skipped: `shot ${v.planKey ?? v.id} has no keyframe to measure against` };
    const shot = plan?.shots?.find((s) => s.id === v.planKey);
    const beat = plan?.beats?.find((b) => b.id === shot?.beatId);
    const check = await prisma.continuityResult.findFirst({ where: { nodeId: v.id }, orderBy: { createdAt: "desc" }, select: { criteria: true } });
    const last = (check?.criteria as { lastFrame?: number } | null)?.lastFrame;
    out.push({
      ...((v as { modelId?: string }).modelId === "real:clip" ? { real: true } : {}),
      id: v.planKey ?? v.id,
      plannedSec: Number((v.params as { durationSec?: number }).durationSec ?? 5),
      payoff: beat ? beat.kind === "payoff" || beat.importance === 3 : false,
      timePasses: shot?.timePasses === true,
      continues: shot?.continues === true, // the shot before it is cut on action (§2)
      // Part 2 rhythm + Part 3 transitions, from the plan's spec
      ...editFields(shot?.spec, shot?.action),
      // commercial edit grammar: a reaction / insert shot (shot.role or spec.beat, read defensively: no schema field)
      ...(roleOf(shot as Parameters<typeof roleOf>[0]) ? { role: roleOf(shot as Parameters<typeof roleOf>[0])! } : {}),
      clip: clips[i]!,
      keyframe: await storage.get(kf.outputKey),
      clipFlaggedDrift: typeof last === "number" && last < LAST_FRAME_DRIFT,
      hasAudio: audio[i],
      // lip-sync stream: the shot's spoken line (its window starts on the clip's first frame)
      ...(() => { const sp = (v.params as { speech?: { inSec: number; outSec: number } } | null)?.speech; return sp && sp.outSec > sp.inSec ? { speechSec: sp.outSec - sp.inSec } : {}; })(),
    });
  }
  // one hero only: the first payoff shot (else buildEdl takes the last shot)
  const hero = out.findIndex((s) => s.payoff);
  // commercial edit grammar: the profile (EDIT_PROFILE, else plan.editProfile) and, with the voice lane, its timed lines
  const profile = editProfileOf(env, plan);
  const dialogue = plan?.voiceTrack && Array.isArray(plan.dialogue) && plan.dialogue.length ? plan.dialogue : undefined;
  const grammar = profile || dialogue ? { ...(profile ? { profile } : {}), ...(dialogue ? { dialogue } : {}) } : undefined;
  // gap #14: an ad whose owner has a brand kit ends on the kit's card (brand finishing), not the farsight end card
  const adPlan = plan as Parameters<typeof kitEndCardOn>[0];
  const kitCard = kitEndCardOn(adPlan, true) && !!(await brandKitFor(prisma as unknown as KitPrisma, projectId)); // the DB read only for ads
  return { shots: out.map((s, i) => ({ ...s, payoff: i === hero })), structure: structureOf(plan, out.map((s) => s.id), { brandEndCard: kitCard }), ...(grammar ? { grammar } : {}) };
}

/**
 * Part 2 / Part 3: what the editor takes from a shot's spec (rhythm, speed, silence, transition). Action motion: the
 * planned contact and beat, and the intensity (the spec's, else from the shot's action words as resolveSpec does, so
 * older plans re-cut with their fast shots treated as action). Pure.
 */
export function editFields(spec: ShotSpecInput | undefined, action?: string): Pick<EditShot, "cutSec" | "speed" | "silence" | "transitionOut" | "wipe" | "camera" | "contact" | "beat" | "intensity"> {
  const intensity = spec?.intensity ?? (action ? intensityOf(action) : undefined);
  const contact = contactOf(spec, action); // only a planned contact or named hit words: never speed alone (Shayan 2026-11-25)
  if (!spec) return { ...(intensity ? { intensity } : {}), ...(contact ? { contact } : {}) };
  // Part 8: the shot's camera moves; the editor makes the POST ones (crash zoom, dolly zoom, handheld, whip pan, hyperlapse)
  const camera = [spec.move, spec.move2].filter((m): m is NonNullable<typeof m> => !!m && m !== "static");
  return {
    ...(intensity ? { intensity } : {}),
    ...(contact ? { contact } : {}),
    ...(spec.beat ? { beat: spec.beat } : {}),
    ...(camera.length ? { camera } : {}),
    ...(spec.cutSec !== undefined ? { cutSec: spec.cutSec } : {}),
    ...(spec.speed !== undefined && spec.speed !== 1 ? { speed: spec.speed } : {}),
    ...(spec.silence ? { silence: true } : {}),
    ...(spec.transitionOut && spec.transitionOut !== "cut" ? { transitionOut: spec.transitionOut } : {}),
    ...(spec.wipe ? { wipe: spec.wipe } : {}),
  };
}

/** Part 2: the plan's cold open (only a shot that is in the film, never shot 1) and end card. Pure. */
/** Gap #14: the film ends on the brand kit's card: an ad preset (packshot step), no product photo, and a kit. Pure. */
/** The kit's end card: ads without a product photo, with a kit, unless the plan ends on a logo sting (gap #9: it replaces it). */
export function kitEndCardOn(plan: (Partial<Pick<ShotList, "brand" | "style" | "adLook" | "workflow" | "graphics">>) | null | undefined, hasKit: boolean): boolean {
  return !!plan && hasKit && brandSteps(plan as Parameters<typeof brandSteps>[0]).packshot && !plan.brand?.productKey && !endsOnLogoSting(plan);
}

export function structureOf(plan: Partial<Pick<ShotList, "coldOpen" | "endCard" | "overlays" | "brand" | "style" | "graphics">> | null | undefined, ids: string[], opts: { brandEndCard?: boolean } = {}): Pick<EdlOptions, "coldOpen" | "endCard" | "overlays" | "switchFallback" | "bridgeMaxSec"> {
  const overlays = (plan?.overlays ?? []).filter((o) => ids.includes(o.shotId));
  return {
    // WORKFLOWS_PLAN §4c: a transition film's world_swap without its bridge cuts with the snap flash
    ...(plan?.style === "transition" ? { switchFallback: "flash" as const, bridgeMaxSec: TRANSITION_BRIDGE_MAX_SEC } : {}),
    ...(overlays.length ? { overlays } : {}),
    ...(plan?.coldOpen && ids.indexOf(plan.coldOpen.shotId) > 0 ? { coldOpen: { shotId: plan.coldOpen.shotId } } : {}),
    // E5: an ad with the real product photo ends on its packshot card (brand.ts), not the farsight end card
    // gap #9: a plan that ends on a logo sting has no other end card
    ...(plan?.endCard && !plan.brand?.productKey && !opts.brandEndCard && !endsOnLogoSting(plan) ? { endCard: { ...(plan.endCard.text ? { text: plan.endCard.text } : {}) } } : {}),
  };
}

/**
 * What the assembly job records for the cut check: null when CUT_CHECK is off; { cuts } with one verdict per
 * cut of the film as cut (the editor's EDL, else the plain stitch of whole clips); { cutsSkipped } when the
 * check failed (the film is never failed by it).
 */
export async function cutCheckRecord(deps: Pick<Deps, "prisma" | "llm">, env: Record<string, string | undefined>, args: { projectId: string; film: Buffer; edl?: Edl; shots: { id: string; durationSec: number }[] }): Promise<{ cuts: CutCheckRecord } | { cutsSkipped: string } | null> {
  if (!cutCheckEnabled(env)) return null;
  const cut = args.edl ? { edl: args.edl, cutFrom: "editor" as const } : { edl: plainEdl(args.shots), cutFrom: "plain" as const };
  return cutCheck(deps, args.projectId, args.film, cut).then((cuts) => ({ cuts }), (err: Error) => ({ cutsSkipped: `cut check failed: ${err.message.slice(0, 300)}` }));
}

/** The cut check on a cut film: the plan's words per shot (session plan, by plan id) and the project's pinned judge. */
async function cutCheck(deps: Pick<Deps, "prisma" | "llm">, projectId: string, film: Buffer, cut: { edl: Edl; cutFrom: "editor" | "plain" }): Promise<CutCheckRecord> {
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = ((session?.plan ?? null) as { shots?: CutPlanShot[] } | null)?.shots ?? [];
  const project = await deps.prisma.project.findUnique({ where: { id: projectId }, select: { judgeModel: true } });
  return checkFilmCuts(deps.llm, { film, edl: cut.edl, plan, cutFrom: cut.cutFrom, projectId, ...(project?.judgeModel ? { model: project.judgeModel } : {}) });
}

/** Part 3: the film's inputs split into shot videos and morph bridge clips (params.bridge). Pure. */
export function splitBridges<N extends { params: unknown }>(inputs: N[]): { shots: N[]; bridges: N[] } {
  const isBridge = (n: N) => !!(n.params as { bridge?: unknown } | null)?.bridge;
  return { shots: inputs.filter((n) => !isBridge(n)), bridges: inputs.filter(isBridge) };
}

/** Part 3: each made bridge goes after the shot it starts from (by plan id). Pure. */
export function withBridges<T extends { shots: EditShot[] } | { skipped: string }>(edit: T, bridges: { from: string; clip: Buffer }[]): T {
  if ("skipped" in edit || !bridges.length) return edit;
  return { ...edit, shots: edit.shots.map((s) => { const b = bridges.find((x) => x.from === s.id); return b ? { ...s, bridgeAfter: b.clip } : s; }) };
}

/** Part 5: the composer from env (Modal), or null when the endpoint isn't configured. */
export function composerFromEnv(env: NodeJS.ProcessEnv): MusicComposer | null {
  if (!env.MODAL_AUDIO_URL || !env.MODAL_PROXY_KEY || !env.MODAL_PROXY_SECRET) return null;
  return new ModalAudioAdapter({ url: env.MODAL_AUDIO_URL, proxyKey: env.MODAL_PROXY_KEY, proxySecret: env.MODAL_PROXY_SECRET });
}

/** Part 5: what the sound step reads from the latest plan (concept, shot moods and places). */
async function soundPlanFor(deps: Pick<Deps, "prisma">, projectId: string): Promise<SoundPlan | null> {
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  return (session?.plan ?? null) as SoundPlan | null;
}

/** Part 5: each plan shot's ambience bed, from its place's words (a shot with no place = room tone). Pure. */
export function ambienceKeys(plan: SoundPlan | null): (shotId: string) => AmbienceKey | null {
  const locs = new Map((plan?.locations ?? []).map((l) => [l.id, l]));
  return (shotId) => {
    const shot = plan?.shots?.find((s) => s.id === shotId);
    return ambienceKeyFor(shot?.locationId ? locs.get(shot.locationId) : null);
  };
}

/** One spend ledger line (CLAUDE.md): out/spend/ledger.jsonl at the repo root. */
async function appendSpend(e: { app: string; item: string; guardUsd?: number | null; jobUsd?: number | null; source: string }): Promise<void> {
  const file = ledgerPath();
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify({ time: new Date().toISOString(), app: e.app, item: e.item, guardUsd: e.guardUsd ?? null, jobUsd: e.jobUsd ?? null, source: e.source }) + "\n");
}

/**
 * Lip-sync stream: the voice track built from the per-shot recordings (video params.speech, source "shot") placed under
 * their entries of the cut (assembly/speech.ts), with the ducking ranges. Undefined when no shot speaks its own line
 * or the recordings are not this film owner's.
 */
export async function shotVoiceTrack(deps: Pick<Deps, "prisma" | "storage">, ordered: { planKey: string | null; id: string; params: unknown; projectId?: string }[], edl: Edl): Promise<{ audio: Buffer; lines: { startSec: number; endSec: number }[] } | undefined> {
  const lines = new Map<string, ShotLine>();
  for (const v of ordered) {
    const sp = (v.params as { speech?: ShotLine & { source?: string } } | null)?.speech;
    if (sp && sp.source !== "track" && sp.outSec > sp.inSec) lines.set(v.planKey ?? v.id, { assetId: sp.assetId, inSec: sp.inSec, outSec: sp.outSec });
  }
  if (!lines.size) return undefined;
  const placements = voicePlacements(edl, lines);
  if (!placements.length) return undefined;
  const ids = [...new Set(placements.map((p) => p.assetId))];
  const assets = await deps.prisma.userAsset.findMany({ where: { id: { in: ids } }, select: { id: true, storageKey: true, userId: true } });
  const projectId = ordered.find((o) => o.projectId)?.projectId;
  const owner = projectId ? (await deps.prisma.project.findUnique({ where: { id: projectId }, select: { userId: true } }))?.userId : undefined;
  const audio = new Map<string, Buffer>();
  for (const a of assets) if (owner && a.userId === owner) audio.set(a.id, await deps.storage.get(a.storageKey));
  const usable = placements.filter((p) => audio.has(p.assetId));
  if (!usable.length) return undefined;
  const total = entryFrames(edl).total / FILM_FPS;
  return { audio: await buildVoiceTrack(usable, audio, total), lines: placementRanges(usable) };
}
