import { createPrisma, createStorage, loadEnv, type PrismaClient } from "@frameloop/db";
import { judgeFilm } from "../continuity/judge";
import { checkFilmCuts, cutCheckEnabled, plainEdl, type CutPlanShot } from "../continuity/cuts";
import type { Edl } from "../assembly/edl";
import { GALLERY_DIR, galleryIdeas, importGallery } from "./gallery";
import type { ReferenceVideoAnalysis } from "@frameloop/shared";
import { findUp } from "@frameloop/providers";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { evalLlm } from "../evals/common";
import { gateKeyframe } from "../generation/keyframeGate";
import { createWorkerLlm } from "../llm";
import { logger } from "../logger";
import { ledger } from "./checks";
import { collectRun, ideaStub } from "./collect";
import { sheets, writeIndex, writeLedger, type IdeaResult } from "./report";
import { GOLDEN_DIR, loadIdeas, type GoldenIdea, type Metrics, type RunRecord } from "./types";
import { HttpError, RETRY_DELAYS_MS, isTransient, keepAwake, statusWriter, withRetry } from "./net";

/**
 * pnpm golden (ROADMAP.md §3): run the golden ideas through the real pipeline (the running API +
 * worker), collect every keyframe/clip/prompt, check the locks, write contact sheets + a report,
 * and diff against the stored baseline.
 *
 *   pnpm golden                       keyframes only (default, $0: Cloudflare + Gemini free tiers)
 *   pnpm golden --only paratha,candle
 *   pnpm golden --plan-only           plan every idea ($0, no images): story, beats, shots, references
 *   pnpm golden --from-plans <dirs>   approve the sessions those plan-only runs made (no planning calls)
 *   pnpm golden --full                prints the estimate + remaining Modal credit; needs --yes
 *   pnpm golden --analyze <projectId> --idea <id> [--fixture <name>]   check an existing film ($0)
 *   pnpm golden --save-baseline       store this run's metrics as the baseline for its mode
 *   pnpm golden --rejudge <runDir>    re-run the checks on a saved run folder ($0)
 */
const run = promisify(execFile);
const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const has = (n: string) => argv.includes(`--${n}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const OUT = join(findUp("out") ?? resolve(process.cwd(), "../../out"), "golden");

/** Option 1 (2026-11-21): flash-lite judges keyframes-only runs (flash's free tier is 20 calls a day); flash judges phase-gate full runs. */
const goldenJudge = (mode: "keyframes" | "full") => (mode === "full" ? process.env.GEMINI_VISION_MODEL : process.env.GEMINI_JUDGE_FALLBACK_MODEL) || undefined; // what the session API accepts today (a lock the product can't honour yet)

function api() {
  const base = process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? `http://localhost:${process.env.API_PORT ?? 4000}`;
  const token = process.env.DEV_API_TOKEN ?? "";
  // network blips and 5xx: 3 tries with backoff (outage-proofing, 2026-11-21)
  return <T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> => withRetry(`${method} ${path}`, async () => {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (!res.ok) throw new HttpError(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`, res.status, text);
    return (text ? JSON.parse(text) : null) as T;
  });
}

/** Shayan pre-approved up to $1.50 for the A2.5 storyboard run (keyframes only, 2026-11-21); above it, ask. */
const KEYFRAMES_PREAPPROVED_USD = Number(process.env.GOLDEN_KEYFRAMES_MAX_USD ?? 1.5);
/** Measured all-in cost of one generated image on Modal (L4), 2026-11-21. */
const USD_PER_IMAGE = 0.0056;
/** Images one idea makes: ~1 keyframe per 4 s (or the reference's shot count), ~3 references, +20% regenerated. */
const keyframeImages = (i: GoldenIdea) => Math.ceil(((i.referenceVideo ? Math.min(20, Math.round(i.durationSec / 3)) : Math.max(1, Math.round(i.durationSec / 4))) + 3) * 1.2);

/** Modal: what this month cost so far (billing report), so a paid run shows the credit left. */
async function modalSpentThisMonth(): Promise<number | null> {
  const cli = findUp(".venv-modal/bin/modal");
  if (!cli || !process.env.MODAL_TOKEN_ID) return null;
  try {
    const { stdout } = await run(cli, ["billing", "report", "--for", "this month", "--json"], { env: { ...process.env }, maxBuffer: 10 << 20 });
    const rows = JSON.parse(stdout) as { cost?: string | number }[];
    return Math.round(rows.reduce((s, r) => s + Number(r.cost ?? 0), 0) * 100) / 100;
  } catch {
    return null;
  }
}

/** The newest --plan-only run (of --from-plans dirs) that planned this idea from the SAME text and length: its session, ready to approve. */
async function plannedSession(idea: GoldenIdea): Promise<{ sessionId: string; projectId: string; referenceAssetIds: string[]; from: string } | null> {
  const dirs = (flag("from-plans") ?? "").split(",").filter(Boolean).map((d) => resolve(process.env.INIT_CWD ?? process.cwd(), d.trim())).reverse();
  for (const d of dirs) {
    const f = join(d, idea.id, "run.json");
    if (!existsSync(f)) continue;
    const r = JSON.parse(await readFile(f, "utf8")) as RunRecord;
    // an idea text edited after planning makes the saved plan stale: plan it again instead
    if (r.idea?.text !== idea.text || r.idea?.durationSec !== idea.durationSec) continue;
    if (r.status === "done" && r.plan && r.sessionId && r.projectId) return { sessionId: r.sessionId, projectId: r.projectId, referenceAssetIds: r.referenceAssetIds, from: basename(d) };
  }
  return null;
}

/** A2.5: upload a reference video through the API (it analyzes it in the background). */
async function uploadReferenceVideo(call: ReturnType<typeof api>, rel: string): Promise<string> {
  return withRetry(`upload ${rel}`, () => uploadReferenceVideoOnce(call, rel));
}

async function uploadReferenceVideoOnce(call: ReturnType<typeof api>, rel: string): Promise<string> {
  const file = join(GOLDEN_DIR, rel);
  const bytes = await readFile(file);
  const mimeType = extname(file) === ".mov" ? "video/quicktime" : "video/mp4";
  const up = await call<{ id: string; uploadUrl: string; contentType: string }>("POST", "/assets/uploads", { filename: basename(file), mimeType, sizeBytes: bytes.length });
  const put = await fetch(up.uploadUrl, { method: "PUT", headers: { "Content-Type": up.contentType }, body: bytes });
  if (!put.ok) throw new HttpError(`reference video upload failed (${put.status})`, put.status, await put.text().catch(() => ""));
  await call("POST", `/assets/${up.id}/complete`);
  return up.id;
}

async function uploadReference(call: ReturnType<typeof api>, idea: GoldenIdea): Promise<string[]> {
  if (!idea.reference) return [];
  return withRetry(`upload ${idea.reference.file}`, () => uploadReferenceOnce(call, idea));
}

async function uploadReferenceOnce(call: ReturnType<typeof api>, idea: GoldenIdea): Promise<string[]> {
  if (!idea.reference) return [];
  const file = join(GOLDEN_DIR, idea.reference.file);
  const bytes = await readFile(file);
  const mimeType = extname(file) === ".png" ? "image/png" : "image/jpeg";
  const up = await call<{ id: string; uploadUrl: string; contentType: string }>("POST", "/assets/uploads", { filename: idea.reference.file, mimeType, sizeBytes: bytes.length });
  const put = await fetch(up.uploadUrl, { method: "PUT", headers: { "Content-Type": up.contentType }, body: bytes });
  if (!put.ok) throw new HttpError(`reference upload failed (${put.status})`, put.status, await put.text().catch(() => ""));
  const done = await call<{ id: string; hasFace: boolean }>("POST", `/assets/${up.id}/complete`);
  if (done.hasFace) await call("PATCH", `/assets/${up.id}/consent`); // golden references are stock photos of fictional/unnamed people
  return [up.id];
}

/** One idea through the pipeline. Never throws: a failure is recorded in the run. */
async function runIdea(prisma: PrismaClient, storage: ReturnType<typeof createStorage>, idea: GoldenIdea, dir: string, mode: "keyframes" | "full"): Promise<RunRecord> {
  const call = api();
  const startedAt = new Date().toISOString();
  let projectId: string | null = null, sessionId: string | null = null, referenceAssetIds: string[] = [];
  const base = () => ({ idea, mode, projectId, sessionId, startedAt, referenceAssetIds });
  try {
    // --from-plans <runDir,...>: approve a session a --plan-only run already planned (no planning calls)
    const planned = await plannedSession(idea);
    if (planned) {
      ({ sessionId, projectId, referenceAssetIds } = planned);
      console.log(`  ${idea.id}: reusing the plan from ${planned.from}`);
    } else {
      referenceAssetIds = await uploadReference(call, idea);
      const referenceVideo = idea.referenceVideo ? { assetId: await uploadReferenceVideo(call, idea.referenceVideo.file), role: idea.referenceVideo.role } : undefined;
      const durationSec = idea.durationSec; // the session takes any 4-60 s length (code splits it into clips)
      // --planner claude: this session plans on Claude (the A/B); everything else stays on the default planner
      const planner = flag("planner");
      const s = await call<{ id: string; projectId: string }>("POST", "/quickstart/sessions", { text: idea.text, aspect: idea.aspect, durationSec, attachmentIds: referenceAssetIds, fictional: true, ...(referenceVideo ? { referenceVideo } : {}), ...(planner ? { planner } : {}), ...((idea as { inputKind?: string }).inputKind === "script" ? { inputKind: "script" } : {}) });
      sessionId = s.id; projectId = s.projectId;
    }
    // out of Recent projects and Films; the judge pinned per mode so runs compare like with like
    await prisma.project.update({ where: { id: projectId }, data: { golden: true, judgeModel: goldenJudge(mode) } });
    console.log(`  ${idea.id}: planning (project ${projectId})`);
    for (const t0 = Date.now(); ;) {
      const cur = await call<{ status: string }>("GET", `/quickstart/sessions/${sessionId}`);
      if (cur.status === "ready") break;
      // Round 2c: the session asks instead of refusing; a golden run has nobody to answer, so it stops with the questions
      if (cur.status === "needs_answer") throw new Error(`the session asks first: ${((cur as { needsAnswer?: { text: string }[] }).needsAnswer ?? []).map((q) => q.text).join(" | ") || "see the session in the app"}`);
      if (cur.status === "failed") {
        // the step's own error note (a quota stop is "blocked": resumed after the reset, not a failure)
        const note = ((cur as { messages?: { steps?: { status: string; note?: string }[] }[] }).messages ?? []).flatMap((m) => m.steps ?? []).find((x) => x.status === "error")?.note;
        throw new Error(`planning failed: ${note ?? "see the session in the app"}`);
      }
      if (Date.now() - t0 > 10 * 60_000) throw new Error("planning took over 10 min");
      await sleep(4000);
    }
    // --plan-only: check the planner (story, beats, shots, references) for $0, no images
    if (has("plan-only")) return await collectRun(prisma, storage, dir, { ...base(), status: "done" });
    // Part D: approve makes references + keyframes only (the storyboard); videos only via "Animate approved shots"
    const approved = await call<{ status: string; needsAnswer?: { text: string }[] }>("POST", `/quickstart/sessions/${sessionId}/approve`);
    if (approved.status === "needs_answer") throw new Error(`approve asks first: ${(approved.needsAnswer ?? []).map((q) => q.text).join(" | ")}`);
    console.log(`  ${idea.id}: approved, generating references + keyframes${mode === "full" ? " (then every keyframe is approved and animated)" : ""}`);
    /** until nothing is in flight; a quota stop longer than 3 min -> the blocked message */
    const waitIdle = async (minutes: number): Promise<string | null> => {
      let quotaSince: number | null = null;
      for (const t0 = Date.now(); ;) {
        const active = await prisma.job.findMany({ where: { projectId: projectId!, status: { in: ["queued", "running", "waiting_quota"] } }, select: { status: true, error: true } });
        if (active.length === 0) return null;
        if (active.some((j) => j.status === "waiting_quota")) {
          quotaSince ??= Date.now();
          if (Date.now() - quotaSince > 3 * 60_000) return `waiting for a free quota reset: ${active.find((j) => j.status === "waiting_quota")?.error ?? "free daily limit reached"}`;
        } else quotaSince = null;
        if (Date.now() - t0 > minutes * 60_000) throw new Error("generation took too long");
        await sleep(5000);
      }
    };
    let blocked = await waitIdle(30);
    if (!blocked && mode === "full") {
      // an unattended full run stands in for the director: every keyframe with a current image is approved
      await prisma.node.updateMany({ where: { projectId: projectId!, type: "shot_keyframe", status: "succeeded", outputKey: { not: null } }, data: { approved: true } });
      await call("POST", `/quickstart/sessions/${sessionId}/animate`, undefined, { "Idempotency-Key": `golden-animate-${sessionId}` });
      blocked = await waitIdle(90);
    }
    if (blocked) return { ...(await collectRun(prisma, storage, dir, { ...base(), status: "blocked", error: blocked })) };
    return await collectRun(prisma, storage, dir, { ...base(), status: "done" });
  } catch (err) {
    const error = (err as Error).message;
    console.log(`  ${idea.id}: FAILED ${error}`);
    const status = /quota/i.test(error) ? "blocked" : "failed"; // quota stops resume with --resume after the reset
    if (projectId) return collectRun(prisma, storage, dir, { ...base(), status, error });
    return { ...base(), status, error, finishedAt: new Date().toISOString(), plan: null, nodes: [], jobs: [], keyframes: [], refs: [], clips: [], film: null };
  }
}

/** Gemini vision: is this place indoors or outdoors? (free tier; answers are cached in run.json) */
function settingJudge() {
  if (process.env.LLM_PROVIDER !== "gemini" || has("no-judge")) return undefined;
  const { llm } = evalLlm();
  return async (file: string) => {
    const { value } = await llm.structured(z.object({ setting: z.enum(["indoor", "outdoor", "unclear"]) }), {
      purpose: "golden-setting",
      system: "You classify photographs. Answer only from what is visible.",
      prompt: "Is this scene indoors (inside a room, building or vehicle, even if a window shows the outside) or outdoors (open air)? Answer indoor, outdoor or unclear.",
      images: [{ mimeType: "image/png", data: await readFile(file) }],
    });
    return value.setting;
  };
}

/** A2.5 film-level judge: the plan's beats and shots + every keyframe in film order (pinned judge model). */
function filmJudge(mode: "keyframes" | "full") {
  if (process.env.LLM_PROVIDER !== "gemini" || has("no-judge")) return undefined;
  const { llm } = evalLlm();
  return async (r: RunRecord, dir: string) => {
    const plan = r.plan!;
    const shots = plan.shots.filter((s) => r.keyframes.some((k) => k.shotId === s.id));
    const keyframes = await Promise.all(shots.map((s) => readFile(join(dir, r.keyframes.find((k) => k.shotId === s.id)!.file))));
    const v = await judgeFilm(llm, { title: plan.title, beats: plan.beats ?? [], shots: shots.map((s) => ({ id: s.id, beatId: s.beatId, action: s.action, camera: s.camera })), keyframes, model: goldenJudge(mode) });
    return { story: v.story, follows: v.follows, removable: v.removable, payoff: v.payoff, model: v.model, problems: v.problems };
  };
}

/**
 * Editor pass §8 cut check for a full run whose assembly job did not record one (CUT_CHECK=1, Gemini, pinned
 * judge): frames from the saved film (the raw cut when A7 finishing ran), at the cuts of the job's EDL, else
 * of the plain stitch. undefined = off.
 */
function cutJudge(mode: "keyframes" | "full") {
  if (mode !== "full" || !cutCheckEnabled(process.env) || process.env.LLM_PROVIDER !== "gemini" || has("no-judge")) return undefined;
  const { llm } = evalLlm();
  return async (r: RunRecord, dir: string) => {
    const filmJob = [...r.jobs].reverse().find((j) => j.type === "final_film" && j.status === "succeeded");
    const edl = filmJob?.request?.edl as Edl | undefined;
    const film = await readFile(join(dir, r.film!.raw ?? r.film!.file));
    const plan = (r.plan?.shots ?? []) as CutPlanShot[];
    const cut = edl ? { edl, cutFrom: "editor" as const } : { edl: plainEdl(r.clips.map((c) => ({ id: c.shotId, durationSec: c.duration }))), cutFrom: "plain" as const };
    return (await checkFilmCuts(llm, { film, plan, ...cut, model: goldenJudge(mode) })).verdicts;
  };
}

type Baseline = Record<string, { date: string; ideas: Record<string, Metrics> }>;
const BASELINE = join(GOLDEN_DIR, "baseline.json");
async function loadBaseline(): Promise<Baseline> {
  return existsSync(BASELINE) ? (JSON.parse(await readFile(BASELINE, "utf8")) as Baseline) : {};
}
function diff(now: Metrics, before: Metrics | undefined): string[] {
  if (!before) return [];
  const out: string[] = [];
  const cmp = (label: string, a: number, b: number, higherIsBetter: boolean) => {
    if (a === b) return;
    const better = higherIsBetter ? a > b : a < b;
    out.push(`${better ? "better" : "WORSE"}: ${label} ${b} → ${a}`);
  };
  cmp("checks passed", now.locksPassed, before.locksPassed, true);
  cmp("duplicate keyframes", now.duplicateKeyframes, before.duplicateKeyframes, false);
  cmp("main-subject stills", now.mainSubjectStills, before.mainSubjectStills, false);
  cmp("camera locks carried", now.cameraLocksCarried, before.cameraLocksCarried, true);
  cmp("judge amber/red", now.judgeAmberOrRed, before.judgeAmberOrRed, false);
  return out;
}

/** Gallery ideas: copy the gallery video's shot list and thumbnails into the run (side-by-side storyboard). */
async function attachGallery(r: RunRecord, dir: string): Promise<void> {
  const slug = r.idea.gallerySlug;
  if (!slug || r.galleryShots) return;
  const src = join(GALLERY_DIR, slug);
  if (!existsSync(join(src, "analysis.json"))) return;
  const a = JSON.parse(await readFile(join(src, "analysis.json"), "utf8")) as ReferenceVideoAnalysis;
  await mkdir(join(dir, "gallery"), { recursive: true });
  r.galleryShots = [];
  for (const s of a.shots) {
    const thumb = join(src, `shot-${s.index}.jpg`);
    if (existsSync(thumb)) await cp(thumb, join(dir, "gallery", `${s.index}.jpg`));
    r.galleryShots.push({ index: s.index, durationSec: s.durationSec, ...(s.size ? { size: s.size } : {}), cameraMove: s.cameraMove, ...(s.action ? { action: s.action } : {}), file: `gallery/${s.index}.jpg` });
  }
}

async function check(r: RunRecord, dir: string, baseline: Baseline): Promise<IdeaResult> {
  await attachGallery(r, dir);
  const { entries, metrics, ssim } = await ledger(r, dir, { settingOf: settingJudge(), filmOf: filmJudge(r.mode), cutsOf: cutJudge(r.mode), judgeModel: goldenJudge(r.mode) });
  await writeFile(join(dir, "run.json"), JSON.stringify(r, null, 2)); // includes cached setting verdicts
  await sheets(r, dir);
  const result: IdeaResult = { run: r, entries, metrics, ssim, diff: diff(metrics, baseline[r.mode]?.ideas[r.idea.id]) };
  await writeLedger(result, dir);
  return result;
}

/**
 * Re-judge keyframes/references whose verdict came from the fallback judge, with the strong judge
 * only (JUDGE_ON_QUOTA=wait: never falls back). The new verdict is appended to the job's gate list
 * in run.json (marked rejudged); the DB is not changed.
 */
async function rejudgeFallbacks(prisma: PrismaClient, storage: ReturnType<typeof createStorage>, runDir: string, ideas: GoldenIdea[], baseline: Baseline) {
  const strong = flag("judge") ?? process.env.GEMINI_VISION_MODEL; // --judge <model>: re-judge with this model
  if (!strong || process.env.LLM_PROVIDER !== "gemini") throw new Error("needs LLM_PROVIDER=gemini and GEMINI_VISION_MODEL");
  const llm = createWorkerLlm(prisma, { ...(process.env as Record<string, string>), LLM_PROVIDER: "gemini", JUDGE_ON_QUOTA: "wait", MAX_LLM_SPEND_USD: 100 } as never, logger);
  const deps = { prisma, storage, llm, logger } as never;
  const results: IdeaResult[] = [];
  for (const idea of ideas) {
    const dir = join(runDir, idea.id);
    if (!existsSync(join(dir, "run.json"))) continue;
    const r = JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as RunRecord;
    let changed = 0;
    for (const j of r.jobs) {
      const gate = (j.request?.gate as { model?: string }[] | undefined) ?? [];
      if (!gate.length || gate[gate.length - 1]!.model === strong) continue;
      const node = await prisma.node.findUnique({ where: { id: j.nodeId } });
      if (!node?.outputKey) continue;
      const parents = (await prisma.edge.findMany({ where: { toNodeId: node.id }, include: { from: true } })).map((e) => e.from);
      const v = await gateKeyframe(deps, { node, parents, image: await storage.get(node.outputKey), projectId: node.projectId });
      gate.push({ ...(v.verdict as object), ok: v.ok, problems: v.problems, warnings: v.warnings, rejudged: true } as never);
      j.request = { ...j.request, gate };
      changed++;
    }
    if (changed) console.log(`  ${idea.id}: re-judged ${changed} images with ${strong}`);
    results.push(await check(r, dir, baseline));
  }
  await writeIndex(results, runDir, "golden (re-judged)");
  console.log(`re-judged: ${join(runDir, "index.html")}. Save into the baseline with: pnpm golden --resume ${runDir} --save-baseline`);
}

async function main() {
  loadEnv();
  keepAwake(); // the Mac can't sleep mid-run (caffeinate -dimsu, tied to this process)
  const ideas = await loadIdeas();
  const baseline = await loadBaseline();
  const prisma = createPrisma();
  const storage = createStorage(process.env as never);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");

  // A2.5: import the private gallery videos: analysis (shot list) + a draft idea text each
  const gallery = flag("import-gallery");
  if (gallery) {
    const { llm } = evalLlm();
    const entries = await importGallery({ prisma, storage, llm }, gallery.split(",").map((f) => resolve(process.env.INIT_CWD ?? process.cwd(), f.trim())));
    await writeFile(join(GALLERY_DIR, "ideas.json"), JSON.stringify(galleryIdeas(entries), null, 2) + "\n");
    for (const e of entries) console.log(`  ${e.slug}: ${e.analysis.shots.length} shots in ${e.analysis.durationSec.toFixed(1)} s · DRAFT idea: ${e.text}`);
    await prisma.$disconnect();
    return;
  }

  // check an existing film ($0), optionally saving it as a regression fixture
  const analyze = flag("analyze");
  if (analyze) {
    const idea = ideaStub(flag("idea") ?? "", ideas);
    const session = await prisma.quickstartSession.findFirst({ where: { projectId: analyze }, orderBy: { createdAt: "desc" } });
    const fixture = flag("fixture");
    const dir = fixture ? join(GOLDEN_DIR, "fixtures", fixture) : join(OUT, `analyze-${stamp}`, idea.id);
    const assets = (session?.messages as { attachments?: { id: string }[] }[] | undefined)?.flatMap((m) => m.attachments?.map((a) => a.id) ?? []) ?? [];
    const first = await prisma.job.findFirst({ where: { projectId: analyze }, orderBy: { createdAt: "asc" } });
    const r = await collectRun(prisma, storage, dir, { idea, mode: "full", projectId: analyze, sessionId: session?.id ?? null, status: "done", startedAt: (first?.createdAt ?? new Date()).toISOString(), referenceAssetIds: assets });
    const last = await prisma.job.findFirst({ where: { projectId: analyze }, orderBy: { finishedAt: "desc" } });
    r.finishedAt = (last?.finishedAt ?? new Date()).toISOString();
    const res = await check(r, dir, baseline);
    await writeIndex([res], fixture ? dir : join(dir, ".."), `${idea.title} (analysis)`);
    console.log(await readFile(join(dir, "ledger.md"), "utf8"));
    await prisma.$disconnect();
    return;
  }

  // re-judge images whose verdict came from the quota fallback, with the strong judge only ($0, free tier)
  const rejudgeImages = flag("rejudge-images");
  if (rejudgeImages) {
    const runDir = resolve(process.env.INIT_CWD ?? process.cwd(), rejudgeImages);
    await rejudgeFallbacks(prisma, storage, runDir, ideas, baseline);
    await prisma.$disconnect();
    return;
  }

  // re-check a saved run folder ($0)
  const rejudge = flag("rejudge");
  if (rejudge) {
    const runDir = resolve(process.env.INIT_CWD ?? process.cwd(), rejudge); // pnpm runs us inside apps/worker
    const results: IdeaResult[] = [];
    for (const idea of ideas) {
      const dir = join(runDir, idea.id);
      if (!existsSync(join(dir, "run.json"))) continue;
      results.push(await check(JSON.parse(await readFile(join(dir, "run.json"), "utf8")) as RunRecord, dir, baseline));
    }
    await writeIndex(results, runDir, `golden (re-checked)`);
    console.log(`re-checked ${results.length} ideas: ${join(runDir, "index.html")}`);
    await prisma.$disconnect();
    return;
  }

  // --resume <runDir>: finish ideas that were blocked (free quota) or missing, with the same settings, into the same run
  const resume = flag("resume");
  const resumeDir = resume ? resolve(process.env.INIT_CWD ?? process.cwd(), resume) : null;
  const resumeMode = resumeDir ? (resumeDir.endsWith("-full") ? "full" : "keyframes") : null;
  const mode = resumeMode ?? (has("full") ? "full" : "keyframes");
  const only = flag("only")?.split(",");
  const done = async (id: string) => {
    if (!resumeDir || !existsSync(join(resumeDir, id, "run.json"))) return false;
    return (JSON.parse(await readFile(join(resumeDir, id, "run.json"), "utf8")) as RunRecord).status === "done";
  };
  const chosen: GoldenIdea[] = [];
  for (const i of ideas) if ((!only || only.includes(i.id)) && !(await done(i.id))) chosen.push(i);
  if (mode === "full") {
    const spent = await modalSpentThisMonth();
    const seconds = chosen.reduce((s, i) => s + i.durationSec, 0);
    // Wan2.2 720p: ~25 s of H100 per second of video + per film ~3 min of cold start and idle (bake-off billing)
    const estimate = Math.round((seconds * 25 + chosen.length * 180) * 0.00123 * 100) / 100;
    console.log(`Full golden run: ${chosen.length} films, ${seconds}s of video. Estimated Modal cost ~$${estimate}.`);
    console.log(spent === null ? "Modal credit left: unknown (billing report unavailable)" : `Modal this month: $${spent} spent of the $30 free credit → ~$${Math.max(0, 30 - spent).toFixed(2)} left.`);
    if (!has("yes")) { console.log("Paid run: re-run with --yes after Shayan says yes (ROADMAP §3)."); await prisma.$disconnect(); return; }
  }
  if (mode === "keyframes" && !has("plan-only") && (process.env.KEYFRAME_PROVIDER ?? "modal") === "modal" && process.env.MODAL_VIDEO_URL) {
    // Measured 2026-11-21: $0.0056 per generated image on the L4, idle and cold starts included
    // (12 ideas, 54 images, $0.30). Images per idea: ~1 keyframe per 4 s (or the reference's shot
    // count), ~3 references (portraits, places), +20% regenerated after the checks.
    const count = chosen.reduce((t, i) => t + keyframeImages(i), 0);
    const estimate = Math.round(count * USD_PER_IMAGE * 100) / 100;
    const spent = await modalSpentThisMonth();
    console.log(`Keyframes on Modal: ${chosen.length} ideas, ~${count} images, estimated ~$${estimate} (pre-approved up to $${KEYFRAMES_PREAPPROVED_USD}).`);
    console.log(spent === null ? "Modal credit left: unknown (billing report unavailable)" : `Modal this month: $${spent} spent of the $30 free credit → ~$${Math.max(0, 30 - spent).toFixed(2)} left.`);
    if (estimate > KEYFRAMES_PREAPPROVED_USD && !has("yes")) { console.log("Above the pre-approved amount: ask Shayan, then re-run with --yes."); await prisma.$disconnect(); return; }
  }
  const runDir = resumeDir ?? join(OUT, `${stamp}-${has("plan-only") ? "plan" : mode}`);
  await mkdir(runDir, { recursive: true });
  console.log(`golden ${mode}${resumeDir ? " (resume)" : ""}: ${chosen.length} ideas → ${runDir}`);
  const results: IdeaResult[] = [];
  const keyframesRun = mode === "keyframes" && !has("plan-only");
  const status = statusWriter(runDir, { mode: has("plan-only") ? "plan" : mode, total: chosen.length, modalCapUsd: keyframesRun ? KEYFRAMES_PREAPPROVED_USD : null });
  await status.update({ step: "starting" });
  if (resumeDir) {
    // keep the ideas that already finished; they're part of the same baseline
    for (const i of ideas) {
      if (chosen.some((c) => c.id === i.id) || !existsSync(join(runDir, i.id, "run.json"))) continue;
      results.push(await check(JSON.parse(await readFile(join(runDir, i.id, "run.json"), "utf8")) as RunRecord, join(runDir, i.id), baseline));
    }
  }
  // hard stop on Modal spend (keyframes runs): before each idea, what was spent so far (the billing
  // report, or the images made x the measured cost per image, whichever is higher) plus this idea's
  // estimate must stay within the approved amount; otherwise stop and report
  const modalStart = mode === "keyframes" && !has("plan-only") ? await modalSpentThisMonth() : null;
  const generations = () => results.flatMap((r) => r.run.jobs).filter((j) => j.provider.startsWith("modal:")).reduce((t, j) => t + Math.max(1, ((j.request?.gate as unknown[] | undefined) ?? []).length), 0);
  let stopped: string | null = null;
  for (const idea of chosen) {
    const dir = join(runDir, idea.id);
    if (mode === "keyframes" && !has("plan-only")) {
      const billed = modalStart === null ? 0 : Math.max(0, ((await modalSpentThisMonth()) ?? modalStart) - modalStart);
      const spent = Math.max(billed, generations() * USD_PER_IMAGE);
      const next = keyframeImages(idea) * USD_PER_IMAGE;
      await status.update({ modalSpentUsd: Math.round(spent * 1000) / 1000 });
      if (spent + next > KEYFRAMES_PREAPPROVED_USD) {
        stopped = `Modal hard stop: ~$${spent.toFixed(2)} spent, ${idea.id} would need ~$${next.toFixed(2)} more (cap $${KEYFRAMES_PREAPPROVED_USD})`;
        console.log(`\n${stopped}. Remaining ideas not started.`);
        break;
      }
    }
    await mkdir(dir, { recursive: true });
    if (idea.reference) await cp(join(GOLDEN_DIR, idea.reference.file), join(dir, `reference${extname(idea.reference.file)}`));
    await status.update({ step: has("plan-only") ? "planning" : mode === "keyframes" ? "planning + keyframes" : "planning + film", idea: idea.id });
    // a failure caused by the network (planning "fetch failed", a 5xx, a clock-skew 403) gets 2 more
    // tries with backoff; finished steps are cached, so a retry only redoes what failed
    let r = await runIdea(prisma, storage, idea, dir, mode);
    for (let attempt = 1; attempt < 3 && r.status === "failed" && isTransient(new Error(r.error ?? "")); attempt++) {
      const wait = RETRY_DELAYS_MS[attempt]!;
      console.log(`  ${idea.id}: network failure (${(r.error ?? "").slice(0, 80)}) — retry ${attempt + 1}/3 in ${wait / 1000}s`);
      await status.update({ step: `retrying after a network failure (${attempt + 1}/3)` });
      await sleep(wait);
      r = await runIdea(prisma, storage, idea, dir, mode);
    }
    const res = await check(r, dir, baseline);
    results.push(res);
    await status.update({ done: chosen.filter((c) => results.some((x) => x.run.idea.id === c.id)).length, modalSpentUsd: keyframesRun ? Math.round(generations() * USD_PER_IMAGE * 1000) / 1000 : null });
    await writeIndex(results, runDir, `golden ${mode} ${stamp}`);
    console.log(`  ${idea.id}: ${res.metrics.locksPassed}/${res.metrics.locksTotal} checks · dupes ${res.metrics.duplicateKeyframes} · stills ${res.metrics.mainSubjectStills}${res.diff.length ? ` · ${res.diff.join(" · ")}` : ""}`);
  }
  if (stopped) console.log(stopped);
  await status.update({ step: stopped ? "stopped" : "finished", idea: null, stopped, finished: true });
  const modalUsd = results.flatMap((r) => r.run.jobs).filter((j) => j.provider.startsWith("modal:")).reduce((sum, j) => sum + (j.costUsd ?? 0), 0);
  if (modalUsd) console.log(`Modal cost reported by the jobs: ~$${modalUsd.toFixed(3)} (warm gaps between images are billed too: check pnpm modal:spent)`);
  const blocked = results.filter((r) => r.run.status === "blocked").map((r) => r.run.idea.id);
  if (blocked.length) console.log(`\nblocked by a free quota: ${blocked.join(", ")}. After the reset: pnpm golden --resume ${runDir}${has("save-baseline") ? " --save-baseline" : ""}`);
  const fallbacks = results.filter((r) => r.metrics.judgeFallbacks > 0).map((r) => r.run.idea.id);
  if (fallbacks.length) console.log(`judged by the fallback model: ${fallbacks.join(", ")}. After the quota resets: pnpm golden --rejudge-images ${runDir}`);
  if (has("save-baseline")) {
    // keep metrics of ideas not in this run (a partial run never erases the rest of the baseline)
    baseline[mode] = { date: baseline[mode]?.date && resumeDir ? baseline[mode]!.date : stamp, ideas: { ...(resumeDir ? baseline[mode]?.ideas : {}), ...Object.fromEntries(results.map((r) => [r.run.idea.id, r.metrics])) } };
    await writeFile(BASELINE, JSON.stringify(baseline, null, 2) + "\n");
    console.log(`baseline (${mode}) saved: ${BASELINE}`);
  }
  console.log(`\nreport: ${join(runDir, "index.html")}`);
  await prisma.$disconnect();
}

main().catch((err) => { console.error((err as Error).message); process.exitCode = 1; });
