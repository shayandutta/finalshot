/**
 * GAPS_1126 #10: multi-shot grouping at job time (MULTI_SHOT=1, off by default; with it off nothing here runs: the
 * processor checks multiShotOn before calling in, so requests, hashes and estimates are unchanged).
 *
 * Shayan, 2026-11-26: "only same-location, continuous action; not one video with all the locations, that will be a mess".
 * The groups come from the plan (shared multiShotGroups: 2-3 consecutive shots, same place and script scene, each after
 * the first `continues`, no time jump / light change / non-cut transition / real footage, same fal model route, total
 * within the model's maximum). Every member computes the same groups. Per job:
 * - "call": ONE fal call for the whole group (fal/multiShot.ts), the first shot's keyframe as the start image; the clip is
 *   split back into per-shot clips (multiShotSplit.ts) stored next to the call job; this job keeps its own part. Made by
 *   the group's first shot, or by any member on a RETAKE (a retake of any shot regenerates the whole group: the other
 *   shots' new parts become takes of their own nodes, not picked; the take record says so).
 * - "use": a group call already made this shot's part for this exact version (input hash): the job keeps that part ($0;
 *   the group's cost is on the call job).
 * - "wait": the group's first shot is still being made (a soft wait: no graph edge, no hash change).
 * - "solo": made alone as before (the group call failed or was not made; or the group call would pass FILM_BUDGET_USD).
 * Every grouped job records `request.multiShot`. Per-shot clip checks run on each part (completeJob queues them).
 * Leftovers L1: CLIP_RETAKE / BEST_OF on a group = the whole group again (one more group call, within FILM_BUDGET_USD).
 */
import { appendFalSpend, describeMultiShot, FalMixAdapter, multiShotAdapter, multiShotTarget, multiShotUsd, submitMultiShot, PermanentError, type GenInput, type MultiShotAdapter } from "@frameloop/providers";
import { CANCELLED_BY_USER, groupOf, multiShotGroups, multiShotOn, type MultiShotGroup } from "@frameloop/shared";
import { outputKey, projectHashes } from "@frameloop/db";
import { ledgerPath } from "@frameloop/llm";
import type { Deps } from "../deps";
import { probeVideo } from "../media/frames";
import { planOf } from "./chainFrame";
import { fetchOutput, pollUntilDone } from "./poll";
import { buildGenInput } from "./prompt";
import { splitMultiShot } from "./multiShotSplit";
import { bestOfTwo, retakeOnce, type TakeCheck } from "../continuity/retake";

const ACTIVE_LIST = ["queued", "running", "waiting_quota"] as const;
const ACTIVE = new Set<string>(ACTIVE_LIST);

type MsDeps = Pick<Deps, "prisma" | "storage" | "registry">;
type VideoNode = { id: string; type: string; planKey: string | null; modelId: string; params: unknown; seed: number };
export type MsMember = { shotId: string; nodeId: string };
export type MsContext = { group: MultiShotGroup; index: number; members: MsMember[]; nodes: VideoNode[]; target: MultiShotAdapter };
export type MsPart = { shotId: string; nodeId: string; inputHash: string; key: string; startSec: number; endSec: number };
export type MsDecision =
  | { kind: "wait"; ctx: MsContext }
  | { kind: "use"; ctx: MsContext; callJobId: string; part: MsPart; index: number }
  | { kind: "call"; ctx: MsContext; retake: boolean }
  | { kind: "solo"; ctx: MsContext; reason: string };

/** The fal model a shot_video node's clip goes to when it may be grouped, else undefined. Pure over the registry. */
export function groupableModel(registry: Pick<Deps["registry"], "has" | "get">, node: Pick<VideoNode, "type" | "modelId" | "params">): string | undefined {
  if (node.type !== "shot_video" || !registry.has(node.modelId)) return undefined;
  // a bridge, a speaking shot (its own voice + lip sync), reference media (reference-to-video) or real footage: never
  // grouped (providers multiShotTarget: the same rule the API's job estimate uses)
  return multiShotTarget(registry.get(node.modelId), node)?.model;
}

/** This shot's group, or undefined (MULTI_SHOT off, not grouped, or the plan is gone). */
export async function multiShotFor(deps: MsDeps, node: VideoNode & { projectId: string }, env: Record<string, string | undefined> = process.env): Promise<MsContext | undefined> {
  if (!multiShotOn(env) || node.type !== "shot_video" || !node.planKey || (node.params as { bridge?: unknown } | null)?.bridge) return undefined;
  const plan = await planOf(deps, node.projectId);
  if (!plan) return undefined;
  const nodes = (await deps.prisma.node.findMany({ where: { projectId: node.projectId, type: "shot_video" }, select: { id: true, type: true, planKey: true, modelId: true, params: true, seed: true } })) as VideoNode[];
  const byShot = new Map(nodes.filter((n) => n.planKey && !(n.params as { bridge?: unknown } | null)?.bridge).map((n) => [n.planKey!, n]));
  const groups = multiShotGroups(plan as Parameters<typeof multiShotGroups>[0], (s) => { const n = byShot.get(s.id); return n ? groupableModel(deps.registry, n) : undefined; });
  const g = groupOf(groups, node.planKey);
  if (!g) return undefined;
  const self = byShot.get(node.planKey)!;
  const a = deps.registry.get(self.modelId);
  const target = a instanceof FalMixAdapter ? a.pick({ params: self.params as Record<string, unknown> }) : a;
  if (!multiShotAdapter(target)) return undefined;
  const members = g.group.shotIds.map((shotId) => ({ shotId, nodeId: byShot.get(shotId)!.id }));
  return { group: g.group, index: g.index, members, nodes: members.map((m) => byShot.get(m.shotId)!), target };
}

type MsRequest = { multiShot?: { role?: string; parts?: MsPart[] } } | null;

/** What this job does (see the file comment). Reads the member nodes' jobs; never writes. */
export async function multiShotDecision(deps: Pick<Deps, "prisma">, job: { id: string; nodeId: string; inputHash: string }, ctx: MsContext): Promise<MsDecision> {
  const ids = ctx.members.map((m) => m.nodeId);
  const jobs = await deps.prisma.job.findMany({ where: { nodeId: { in: ids }, kind: "generation" }, select: { id: true, nodeId: true, status: true, request: true }, orderBy: { createdAt: "desc" }, take: 60 });
  for (const j of jobs) {
    if (j.id === job.id || j.status !== "succeeded") continue;
    const ms = (j.request as MsRequest)?.multiShot;
    if (ms?.role !== "call") continue;
    const index = ms.parts?.findIndex((p) => p.nodeId === job.nodeId && p.inputHash === job.inputHash && !!p.key) ?? -1;
    if (index >= 0) return { kind: "use", ctx, callJobId: j.id, part: ms.parts![index]!, index };
  }
  const retake = jobs.some((j) => j.nodeId === job.nodeId && j.id !== job.id && j.status === "succeeded");
  if (ctx.index === 0) return { kind: "call", ctx, retake };
  if (jobs.some((j) => j.nodeId === ctx.members[0]!.nodeId && ACTIVE.has(j.status))) return { kind: "wait", ctx };
  if (retake) return { kind: "call", ctx, retake: true };
  return { kind: "solo", ctx, reason: "the group's first shot made no group clip for this version of the shot (not queued, failed or made alone)" };
}

/** The record every grouped job carries (request.multiShot). */
export function groupRecord(ctx: MsContext) {
  return { groupId: ctx.group.id, shots: ctx.group.shotIds, model: ctx.target.model, durations: ctx.group.durations, index: ctx.index };
}

export interface MsJob { id: string; projectId: string; nodeId: string; inputHash: string; idempotencyKey: string; kind: string; provider: string; startedAt: Date | null; request: unknown }
export interface MsIo {
  complete: (jobId: string, out: { bytes: Buffer; ext: string; contentType: string; costUsd?: number }) => Promise<void>;
  hashes: (projectId: string) => Promise<Map<string, string>>;
  /** FILM_BUDGET_USD: may this job spend `takeUsd` more (after `spentThisJobUsd` already spent by it)? */
  room: (takeUsd: number, spentThisJobUsd?: number) => Promise<{ ok: boolean; filmUsd: number }>;
  cancelled: () => Promise<boolean>;
  log: (msg: string, data?: Record<string, unknown>) => void;
  /** Leftovers L1: the clip check of one member's part (null = the judge could not answer); needed for a group policy */
  check?: (part: Buffer, member: MsMember, take: 1 | 2) => Promise<TakeCheck | null>;
}

/**
 * Leftovers L1: CLIP_RETAKE / BEST_OF on a group. "retake": a group take with a failed part is made again ONCE (one more
 * group call); "best_of": two group calls, the better group kept. The second call only within FILM_BUDGET_USD. Never a
 * third call.
 */
export type GroupTakePolicy = "retake" | "best_of";

/**
 * Pure: one group take's check from its parts' checks (plan order). Failed when any checked part failed; problems add
 * up; the worst score; an axis holds only when it holds on every checked part. null when no part could be checked.
 */
export function groupCheck(checks: (TakeCheck | null)[], shotIds: string[]): TakeCheck | null {
  const got = checks.map((c, i) => (c ? { c, shot: shotIds[i] ?? `#${i + 1}` } : undefined)).filter((x): x is { c: TakeCheck; shot: string } => !!x);
  if (!got.length) return null;
  const rank = { green: 0, amber: 1, red: 2 } as const;
  const worst = got.reduce<TakeCheck["score"]>((w, x) => (rank[x.c.score] > rank[w] ? x.c.score : w), "green");
  const failed = got.filter((x) => x.c.failed);
  const unchecked = shotIds.filter((_, i) => !checks[i]);
  const named = (failed.length ? failed : got.slice(0, 1)).map((x) => `${x.shot}: ${x.c.reason}`);
  const reason = [...named, ...(unchecked.length ? [`not checked: ${unchecked.join(", ")}`] : [])].join("; ");
  const withAxes = got.filter((x) => x.c.axes);
  const axisKeys = ["motion", "artifacts", "identity", "startState", "action"] as const;
  const axes = withAxes.length ? (Object.fromEntries(axisKeys.map((k) => [k, withAxes.every((x) => x.c.axes![k])])) as NonNullable<TakeCheck["axes"]>) : undefined;
  return { failed: failed.length > 0, score: worst, hard: got.reduce((t, x) => t + x.c.hard, 0), soft: got.reduce((t, x) => t + x.c.soft, 0), reason, judgedBy: got[0]!.c.judgedBy, ...(axes ? { axes } : {}) };
}

/** "use": keep the part a group call already made for this version of the shot ($0 here: the cost is on the call job). */
export async function useMultiShotPart(deps: Pick<Deps, "prisma" | "storage">, job: MsJob, d: Extract<MsDecision, { kind: "use" }>, io: Pick<MsIo, "complete">): Promise<void> {
  const bytes = await deps.storage.get(d.part.key);
  const request = { modelId: d.ctx.target.id, multiShot: { role: "member", ...groupRecord(d.ctx), callJobId: d.callJobId, part: { startSec: d.part.startSec, endSec: d.part.endSec }, costOn: d.callJobId } };
  await deps.prisma.job.update({ where: { id: job.id }, data: { request: request as never } });
  await io.complete(job.id, { bytes, ext: "mp4", contentType: "video/mp4", costUsd: 0 });
}

type GroupTake = { providerJobId: string; bytes: Buffer; actual: number; split: Awaited<ReturnType<typeof splitMultiShot>> };

/**
 * "call": one fal call for the group, split into per-shot parts. `ownInput` is this job's own built input when it is the
 * group's first shot (its keyframe, or the previous shot's last frame per GAPS #2, plus its retake note); every other
 * member's input is built from its node (spec, motion prompt, retake note, planned seconds) and, when this job is not the
 * first shot, the first shot's keyframe is read from its graph parent. Returns "solo" (with why) when the group call
 * would pass FILM_BUDGET_USD: the shot is then made alone as before. With `policy` (Leftovers L1) every part is checked
 * and the group is made again once (CLIP_RETAKE) or twice in all (BEST_OF), within FILM_BUDGET_USD; the group take not
 * kept becomes unpicked takes of every member (Retake clip lists them).
 */
export async function callMultiShot(deps: MsDeps, job: MsJob, d: Extract<MsDecision, { kind: "call" }>, io: MsIo, opts: { size: { width: number; height: number }; ownInput?: GenInput; policy?: GroupTakePolicy }): Promise<{ done: true } | { done: false; reason: string }> {
  const { ctx } = d;
  const a = ctx.target;
  const inputs: GenInput[] = [];
  for (let i = 0; i < ctx.nodes.length; i++) {
    const n = ctx.nodes[i]!;
    if (i === 0 && ctx.index === 0 && opts.ownInput) { inputs.push(opts.ownInput); continue; }
    const refImages = i === 0 ? [await firstKeyframe(deps, n.id)] : [];
    inputs.push(buildGenInput(n, [], refImages, opts.size));
  }
  const usd = multiShotUsd(a, inputs);
  // FILM_BUDGET_USD on the group call: the other members' in-flight estimates are covered by this one call
  const others = await deps.prisma.job.findMany({ where: { nodeId: { in: ctx.members.map((m) => m.nodeId).filter((id) => id !== job.nodeId) }, status: { in: [...ACTIVE_LIST] } }, select: { estimateUsd: true } });
  const covered = others.reduce((t, o) => t + Number(o.estimateUsd ?? 0), 0);
  const room = await io.room(Math.max(0, usd - covered));
  if (!room.ok) return { done: false, reason: `the group call (~$${usd.toFixed(2)}) would pass FILM_BUDGET_USD (film ~$${room.filmUsd.toFixed(2)})` };

  const base = { modelId: a.id, multiShot: { role: "call", ...groupRecord(ctx), retake: d.retake, request: describeMultiShot(a, inputs), estimateUsd: usd } };
  // re-entry after a crash: a group call already sent is polled again, never paid twice (the second one too)
  const sentBefore = (job.request as { multiShot?: { role?: string; providerJobId?: string; secondProviderJobId?: string; groupId?: string } } | null)?.multiShot;
  const before = sentBefore?.role === "call" && sentBefore.groupId === ctx.group.id ? sentBefore : undefined;
  let sent: Record<string, unknown> = { ...base.multiShot, ...(before?.providerJobId ? { providerJobId: before.providerJobId } : {}), ...(before?.secondProviderJobId ? { secondProviderJobId: before.secondProviderJobId } : {}) };
  const groupTake = async (field: "providerJobId" | "secondProviderJobId"): Promise<GroupTake> => {
    let providerJobId = sent[field] as string | undefined;
    if (!providerJobId) {
      await deps.prisma.job.update({ where: { id: job.id }, data: { request: { ...base, multiShot: sent } as never } });
      if (await io.cancelled()) throw new PermanentError(CANCELLED_BY_USER);
      providerJobId = (await submitMultiShot(a, inputs)).providerJobId;
      sent = { ...sent, [field]: providerJobId };
      await deps.prisma.job.update({ where: { id: job.id }, data: { providerJobId, request: { ...base, multiShot: sent } as never } });
      io.log(field === "providerJobId" ? "multi-shot group submitted" : "multi-shot group: second group call submitted", { groupId: ctx.group.id, providerJobId, usd });
    }
    const status = await pollUntilDone(a, providerJobId, undefined, { cancelled: io.cancelled });
    if (status.state === "failed") throw new PermanentError(status.error ?? "provider reported failure");
    if (!status.outputUrl) throw new PermanentError("provider succeeded without an output URL");
    const bytes = await fetchOutput(status.outputUrl);
    const probe = await probeVideo(bytes);
    // the real cost, ONE ledger line per group call (Kling bills the requested total seconds; Seedance the real clip)
    const actual = a.actualUsd(providerJobId, { width: probe.width, height: probe.height, seconds: probe.duration }, { durationSec: ctx.group.totalSec });
    const which = field === "secondProviderJobId" ? ", second group take" : "";
    appendFalSpend(ledgerPath(), { item: `${a.model} ${probe.duration.toFixed(1)}s ${probe.width}x${probe.height} multi-shot group ${ctx.group.id} (${ctx.group.shotIds.length} shots, job ${job.id}${which})`, costUsd: actual });
    return { providerJobId, bytes, actual, split: await splitMultiShot(bytes, ctx.group.durations) };
  };
  const first = await groupTake("providerJobId");

  // Leftovers L1: CLIP_RETAKE / BEST_OF on the group (every part checked; the decision is retake.ts's, on the group)
  let kept = first;
  let second: GroupTake | undefined;
  let groupTakes: Record<string, unknown> | undefined;
  if (opts.policy && io.check) {
    const memo = new Map<GroupTake, TakeCheck | null>();
    const check = async (t: GroupTake, n: 1 | 2) => {
      if (memo.has(t)) return memo.get(t)!;
      const partChecks = await Promise.all(ctx.members.map((m, i) => io.check!(t.split.parts[i]!, m, n).catch(() => null)));
      const c = groupCheck(partChecks, ctx.group.shotIds);
      memo.set(t, c);
      return c;
    };
    let notMade: string | undefined;
    const makeSecond = async (): Promise<GroupTake> => {
      const r = await io.room(usd, first.actual);
      if (!r.ok) { notMade = `a second group call (~$${usd.toFixed(2)}) would pass FILM_BUDGET_USD (film ~$${r.filmUsd.toFixed(2)})`; return first; }
      try {
        second = await groupTake("secondProviderJobId");
        return second;
      } catch (err) {
        if (err instanceof PermanentError && err.message === CANCELLED_BY_USER) throw err;
        notMade = `the second group call failed at the provider: ${(err as Error).message.slice(0, 200)}`;
        return first;
      }
    };
    const r = opts.policy === "best_of" ? await bestOfTwo(first, check, makeSecond) : await retakeOnce(first, check, () => makeSecond());
    kept = r.kept;
    groupTakes = {
      policy: opts.policy, made: second ? 2 : 1, kept: kept === first ? 1 : 2, flagged: r.flagged,
      checks: r.checks.slice(0, second ? 2 : 1).map((c, i) => (c ? { take: i + 1, ...c } : { take: i + 1, unchecked: true })),
      ...(notMade ? { secondNotMade: notMade } : {}),
      note: opts.policy === "best_of" ? "best of 2 on a group = two group calls" : "a failed part makes the whole group again once (one more group call)",
    };
    io.log(`multi-shot group: ${opts.policy}, kept group take ${kept === first ? 1 : 2}`, { groupId: ctx.group.id, groupTakes });
  }
  const notKept = second ? (kept === first ? second : first) : undefined;

  const { split, bytes } = kept;
  const hashes = await io.hashes(job.projectId);
  const ownKey = outputKey(job.projectId, job.nodeId, job.id, "mp4");
  await deps.storage.put(ownKey.replace(/\.mp4$/, ".group.mp4"), bytes, "video/mp4");
  const bounds = [0, ...split.cuts.map((c) => c.at), split.clipSec];
  const parts: MsPart[] = [];
  for (let i = 0; i < ctx.members.length; i++) {
    const m = ctx.members[i]!;
    const key = ownKey.replace(/\.mp4$/, `.part${i + 1}.mp4`);
    await deps.storage.put(key, split.parts[i]!, "video/mp4");
    parts.push({ shotId: m.shotId, nodeId: m.nodeId, inputHash: m.nodeId === job.nodeId ? job.inputHash : hashes.get(m.nodeId) ?? "", key, startSec: bounds[i]!, endSec: bounds[i + 1]! });
  }
  /** A part stored as a succeeded, unpicked take of its member's node ($0: the cost is on this job). */
  const takeOfPart = async (i: number, t: GroupTake, multiShot: Record<string, unknown>, keySuffix: string) => {
    const m = ctx.members[i]!;
    const alt = await deps.prisma.job.create({ data: {
      projectId: job.projectId, nodeId: m.nodeId, kind: job.kind as never, status: "succeeded", provider: job.provider, providerJobId: t.providerJobId,
      costEstimate: 0, costActual: 0, costUsd: 0, inputHash: parts[i]!.inputHash, idempotencyKey: `${job.idempotencyKey}:${keySuffix}-${m.shotId}`,
      startedAt: job.startedAt ?? new Date(), finishedAt: new Date(Date.now() - 1000),
      request: { modelId: a.id, seed: ctx.nodes[i]!.seed, multiShot: { ...groupRecord({ ...ctx, index: i }), of: job.id, kept: false, costOn: job.id, ...multiShot } } as never,
    } });
    const key = outputKey(job.projectId, m.nodeId, alt.id, "mp4");
    await deps.storage.put(key, t.split.parts[i]!, "video/mp4");
    await deps.prisma.job.update({ where: { id: alt.id }, data: { outputKey: key } });
    return { shotId: m.shotId, nodeId: m.nodeId, jobId: alt.id };
  };
  // a retake regenerates the whole group: the other shots' new parts become takes of their own nodes (not picked; the
  // user picks them in Retake clip). A member with its own job in flight picks its part up itself ("use").
  const siblingTakes: { shotId: string; nodeId: string; jobId: string }[] = [];
  if (d.retake) {
    const busy = new Set((await deps.prisma.job.findMany({ where: { nodeId: { in: ctx.members.map((m) => m.nodeId) }, status: { in: [...ACTIVE_LIST] } }, select: { nodeId: true } })).map((j) => j.nodeId));
    for (let i = 0; i < ctx.members.length; i++) {
      const m = ctx.members[i]!;
      if (m.nodeId === job.nodeId || busy.has(m.nodeId) || !parts[i]!.inputHash) continue;
      siblingTakes.push(await takeOfPart(i, kept, { role: "sibling take", regeneratedBy: ctx.members[ctx.index]!.shotId, part: { startSec: parts[i]!.startSec, endSec: parts[i]!.endSec } }, "multishot"));
    }
  }
  // Leftovers L1: the group take not kept: an unpicked take of every member (this shot included), selectable later
  if (notKept && groupTakes) {
    const otherTakes: { shotId: string; nodeId: string; jobId: string }[] = [];
    for (let i = 0; i < ctx.members.length; i++) {
      if (!parts[i]!.inputHash) continue;
      otherTakes.push(await takeOfPart(i, notKept, { role: "group take not kept", take: notKept === first ? 1 : 2, policy: opts.policy }, "grouptake"));
    }
    groupTakes.otherTakes = otherTakes;
  }
  const costUsd = first.actual + (second?.actual ?? 0);
  const record = { ...sent, providerJobId: first.providerJobId, actualUsd: costUsd, clipSec: split.clipSec, cuts: split.cuts, detectedCuts: split.detected, plannedCuts: split.planned, parts, ...(d.retake ? { retakeNote: "a retake of any shot in a group regenerates the whole group", siblingTakes } : {}), ...(groupTakes ? { groupTakes } : {}) };
  await deps.prisma.job.update({ where: { id: job.id }, data: { request: { ...base, multiShot: record } as never } });
  await io.complete(job.id, { bytes: split.parts[ctx.index]!, ext: "mp4", contentType: "video/mp4", costUsd });
  return { done: true };
}

/** The group's first shot's approved keyframe (its shot_keyframe parent's output). */
async function firstKeyframe(deps: MsDeps, videoNodeId: string): Promise<Buffer> {
  const edges = await deps.prisma.edge.findMany({ where: { toNodeId: videoNodeId }, include: { from: true } });
  const kf = edges.map((e) => e.from).find((n) => n.type === "shot_keyframe" && n.outputKey);
  if (!kf?.outputKey) throw new PermanentError("multi-shot group: the first shot's keyframe has no image");
  return deps.storage.get(kf.outputKey);
}

/** The default io for the processor (real DB helpers). */
export function hashesOf(deps: Pick<Deps, "prisma">) {
  return async (projectId: string) => (await projectHashes(deps.prisma as never, projectId)).hashes;
}

