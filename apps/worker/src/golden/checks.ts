import { clipPlan, cutsSummary, verbInText, videoSizeFor } from "@frameloop/shared";
import { join } from "node:path";
import { imageSsim } from "./media";
import type { LedgerEntry, Metrics, RunRecord } from "./types";

/**
 * The lock ledger (ROADMAP §2 R1-R7, §3): one pass/fail line per rule, computed from a run folder.
 * Programmatic wherever possible; indoor/outdoor uses a cached vision answer (`settingOf`).
 * ok: true = pass, false = fail, null = not applicable / not measured in this mode.
 */
// calibrated 2026-11-20 at 32px+blur: Mountain Wanderer's 3 near-identical keyframes 0.98-0.99;
// The Paratha's 3 distinct shots of one room 0.58-0.76
export const DUPLICATE_SSIM = 0.9;

const ratio = (w: number, h: number) => w / h;
const ASPECT: Record<string, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1 };
const near = (a: number, b: number, tol = 0.03) => Math.abs(a - b) / b <= tol;
const has = (text: string, word: string) => text.toLowerCase().includes(word.toLowerCase());
/** Wan 2.2 is trained on 81 frames at 16 fps (5 s) (R7). */
const NATIVE_CLIP_SEC: Record<string, number> = { "modal:wan22": 5 };

export interface CheckOptions {
  /** "indoor" / "outdoor" for an image file (Gemini vision), cached into run.settingVerdicts */
  settingOf?: (file: string) => Promise<"indoor" | "outdoor" | "unclear">;
  /** A2.5 film-level judge (shot list + keyframes in order), cached into run.filmVerdict */
  filmOf?: (run: RunRecord, dir: string) => Promise<NonNullable<RunRecord["filmVerdict"]>>;
  /** the strong judge (GEMINI_VISION_MODEL); verdicts by any other model are flagged */
  judgeModel?: string;
  /** editor pass §8 cut check on the film (CUT_CHECK=1, full runs), when the assembly job did not record one; cached into run.cutVerdicts */
  cutsOf?: (run: RunRecord, dir: string) => Promise<RunRecord["cutVerdicts"]>;
}

/** The cut check the assembly job recorded (CUT_CHECK=1): its verdicts, from the latest final_film job that has them. */
export function recordedCuts(run: Pick<RunRecord, "jobs">): RunRecord["cutVerdicts"] {
  const job = [...run.jobs].reverse().find((j) => j.type === "final_film" && Array.isArray((j.request?.cuts as { verdicts?: unknown } | undefined)?.verdicts));
  return job ? ((job.request!.cuts as { verdicts: NonNullable<RunRecord["cutVerdicts"]> }).verdicts) : undefined;
}

export async function ledger(run: RunRecord, dir: string, opts: CheckOptions = {}): Promise<{ entries: LedgerEntry[]; metrics: Metrics; ssim: { a: string; b: string; ssim: number }[] }> {
  const e: LedgerEntry[] = [];
  const { idea, plan } = run;
  const add = (id: string, label: string, ok: boolean | null, detail: string) => e.push({ id, label, ok, detail });

  if (run.status !== "done") add("run", "Run finished", false, run.error ?? run.status);

  // every planned shot accounted for: never silently dropped (what happened to each one)
  if (plan) {
    const fate = plan.shots.map((s) => {
      const kf = run.nodes.find((n) => n.type === "shot_keyframe" && n.planKey === s.id);
      const clip = run.nodes.find((n) => n.type === "shot_video" && n.planKey === s.id);
      const node = run.mode === "full" ? clip : kf;
      const job = node ? [...run.jobs].reverse().find((j) => j.nodeId === node.id) : undefined;
      const noPlate = (job?.request?.madeWithoutLocationImage as string[] | undefined)?.length ? " (without its location image: it failed its checks)" : "";
      const state = !node ? "no node in the graph" : node.status === "succeeded" ? `made${noPlate}` : `${node.status}${job?.error ? `: ${job.error.slice(0, 160)}` : ""}`;
      return { id: s.id, ok: node?.status === "succeeded", state };
    });
    const planOnly = !run.nodes.some((n) => n.type === "shot_keyframe"); // --plan-only: nothing generated yet
    add("shots.accounted", `Every planned shot made (${fate.filter((f) => f.ok).length}/${fate.length})`, run.status === "blocked" || planOnly ? null : fate.every((f) => f.ok), planOnly ? "plan only" : fate.map((f) => `${f.id} ${f.state}`).join(" | "));
  }

  // ViMax reference selector: which portrait view and place each shot uses, and why (information)
  if (plan?.shots.some((s) => s.refs)) {
    add("refs.chosen", "References chosen per shot (ViMax selector)", null, plan.shots.map((s) => `${s.id}: ${s.refs ? `${s.refs.views.map((v) => `${v.characterId} ${v.view}`).join(", ") || "no person"}${s.refs.location ? " + place" : ""} (${s.refs.reason})` : "-"}`).join(" | "));
  }

  // aspect (locks + R5): keyframes and film in the requested aspect
  const want = ASPECT[idea.aspect]!;
  const kfBad = run.keyframes.filter((k) => !near(ratio(k.width, k.height), want));
  const aspectKf = run.keyframes.length ? kfBad.length === 0 : null;
  add("aspect.keyframes", `Keyframes are ${idea.aspect}`, aspectKf, run.keyframes.length ? (kfBad.length ? `${kfBad.map((k) => `${k.shotId} ${k.width}x${k.height}`).join(", ")}` : `${run.keyframes.length} keyframes ok`) : "no keyframes");
  const aspectFilm = run.film ? near(ratio(run.film.width, run.film.height), want) : null;
  add("aspect.film", `Film is ${idea.aspect}`, aspectFilm, run.film ? `${run.film.width}x${run.film.height}` : "keyframes-only run");

  // R5 resolution: the film at the size the plan's video model makes, never a clip's size
  const liveModel = run.clips.find((c) => c.modelId !== "still:ffmpeg")?.modelId ?? null;
  const filmSize = videoSizeFor(idea.aspect, liveModel);
  const resolutionOk = run.film ? run.film.width === filmSize.width && run.film.height === filmSize.height : null;
  add("resolution.film", `Film at ${filmSize.width}x${filmSize.height} (${liveModel ?? "plan"})`, resolutionOk,
    run.film ? `film ${run.film.width}x${run.film.height}; clips ${run.clips.map((c) => `${c.shotId} ${c.width}x${c.height}`).join(", ")}` : "keyframes-only run");

  // duration lock
  const planned = plan ? plan.shots.reduce((s, x) => s + x.durationSec, 0) : 0;
  add("duration.plan", `Plan is ${idea.durationSec}s`, plan ? Math.abs(planned - idea.durationSec) <= 1 : false, plan ? `${planned}s planned` : "no plan");
  if (run.film) add("duration.film", `Film is ${idea.durationSec}s`, Math.abs(run.film.duration - idea.durationSec) <= 0.6, `${run.film.duration.toFixed(2)}s`);

  // R3 distinctness: no two keyframes the same picture
  const ssim: { a: string; b: string; ssim: number }[] = [];
  for (let i = 0; i < run.keyframes.length; i++) {
    for (let j = i + 1; j < run.keyframes.length; j++) {
      const a = run.keyframes[i]!, b = run.keyframes[j]!;
      ssim.push({ a: a.shotId, b: b.shotId, ssim: Math.round((await imageSsim(join(dir, a.file), join(dir, b.file))) * 1000) / 1000 });
    }
  }
  const dupes = ssim.filter((s) => s.ssim >= DUPLICATE_SSIM);
  add("distinct.keyframes", "No duplicate keyframes", run.keyframes.length > 1 ? dupes.length === 0 : null,
    ssim.length ? ssim.map((s) => `${s.a}~${s.b} ${s.ssim.toFixed(2)}${s.ssim >= DUPLICATE_SSIM ? " DUPLICATE" : ""}`).join(", ") : "fewer than 2 keyframes");

  // R6 the main subject is never a still
  const stillNodes = new Set(run.nodes.filter((n) => n.type === "shot_video" && n.modelId === "still:ffmpeg").map((n) => n.planKey));
  const subjectStills = plan ? plan.shots.filter((s) => s.characterIds.length > 0 && (stillNodes.has(s.id) || s.motion === "ambient")) : [];
  add("live.mainSubject", "Main subject never a still", plan ? subjectStills.length === 0 : null,
    subjectStills.length ? `still: ${subjectStills.map((s) => `${s.id} (${s.characterIds.join(",")})`).join(", ")}` : "every character shot is live");

  // R7 model-native shot lengths: full 5 s clips, at most one shorter clip for the remainder (clipPlan)
  const wantLens = clipPlan(idea.durationSec, 5).sort().join(",");
  const gotLens = plan ? plan.shots.map((s) => s.durationSec).sort().join(",") : "";
  const short = run.clips.filter((c) => NATIVE_CLIP_SEC[c.modelId] && c.duration > NATIVE_CLIP_SEC[c.modelId]! + 0.2);
  // A2.5: each shot 1-5 s (one Wan clip at most), summing to the film length; lengths from beat importance
  const lensOk = !!plan && plan.shots.every((s) => s.durationSec >= 1 && s.durationSec <= 5) && plan.shots.reduce((a, s) => a + s.durationSec, 0) === idea.durationSec;
  void wantLens; void gotLens;
  add("native.length", `Shot lengths within one Wan clip (≤ 5 s), summing to ${idea.durationSec} s`, run.clips.length ? short.length === 0 && lensOk : plan ? lensOk : null,
    run.clips.length ? run.clips.map((c) => `${c.shotId} ${c.duration.toFixed(1)}s@${c.fps}fps`).join(", ") : `planned ${plan?.shots.map((s) => `${s.id} ${s.durationSec}s`).join(", ") ?? "-"}`);

  // camera locks: verbatim in the plan, and (full runs) in the video prompts
  const planText = plan ? plan.shots.map((s) => `${s.camera} ${s.cameraMove ?? ""} ${s.cameraMoveText ?? ""} ${s.framingText ?? ""} ${s.action}`).join(" ") : "";
  const videoPrompts = run.jobs.filter((j) => j.type === "shot_video").map((j) => String(j.request?.prompt ?? "")).join(" ");
  const keyframePrompts = run.jobs.filter((j) => j.type === "shot_keyframe").map((j) => String(j.request?.prompt ?? "")).join(" ");
  let cameraCarried = 0;
  for (const word of idea.locks.camera ?? []) {
    const inPlan = has(planText, word);
    // the keyframe is the first instant of the move: the user's camera words reach its prompt too
    const inKeyframe = keyframePrompts ? has(keyframePrompts, word) : null;
    const inVideo = run.mode === "full" ? has(videoPrompts, word) : null;
    const ok = inPlan && inKeyframe !== false && inVideo !== false;
    if (ok) cameraCarried++;
    add(`camera.${word}`, `Camera "${word}" carried verbatim`, ok, `plan: ${inPlan ? "yes" : "no"}${inKeyframe === null ? "" : `; keyframe prompt: ${inKeyframe ? "yes" : "no"}`}${inVideo === null ? "" : `; video prompt: ${inVideo ? "yes" : "no"}`}`);
  }

  // action locks: kept as a lock in the user's words (or the verb in the plan), and the judge said
  // yes to "is the pose the first moment of the planned action?" on every keyframe
  const finalGate = (j: RunRecord["jobs"][number]) => {
    const g = j.request?.gate as { checks?: Record<string, { answer: string; reason: string }> }[] | undefined;
    return g?.[g.length - 1]?.checks;
  };
  const kfJobs = run.jobs.filter((j) => j.type === "shot_keyframe" && j.status === "succeeded");
  const planLocks = (plan as { locks?: { kind: string; text: string }[] } | null)?.locks ?? [];
  for (const a of idea.locks.actions ?? []) {
    // the verb by word stem over every shot's action and first frame ("walks" = "walking"), not a substring
    const inPlan = !!plan && (planLocks.some((l) => has(l.text, a)) || verbInText(a, plan.shots.map((x) => `${x.action} ${x.firstFrame ?? ""}`).join(" ")));
    const noes = kfJobs.map((j) => finalGate(j)?.action).filter((c) => c?.answer === "no");
    add(`action.${a}`, `Action "${a}" planned and posed`, plan ? inPlan && noes.length === 0 : false,
      plan ? `plan: ${inPlan ? "yes" : "no"}; judge: ${kfJobs.length ? (noes.length ? `no (${noes.map((c) => c!.reason).join("; ").slice(0, 160)})` : "yes") : "no keyframes"}` : "no plan");
  }
  // emotion locks: verbatim in a shot's "emotion", and the judge saw it on that shot's face
  for (const e of idea.locks.emotions ?? []) {
    const shots = plan?.shots.filter((s) => has(s.emotion ?? "", e)) ?? [];
    const answers = shots.map((s) => {
      const node = run.nodes.find((n) => n.type === "shot_keyframe" && n.planKey === s.id);
      const job = node ? [...kfJobs].reverse().find((j) => j.nodeId === node.id) : undefined;
      return job ? finalGate(job)?.emotion : undefined;
    });
    const seen = answers.some((a) => a?.answer === "yes");
    add(`emotion.${e}`, `Emotion "${e}" planned and on the face`, plan ? shots.length > 0 && seen : false,
      `plan: ${shots.length ? shots.map((s) => s.id).join(", ") : "no"}; judge: ${answers.map((a) => (a ? `${a.answer} (${a.reason})` : "not judged")).join("; ") || "-"}`);
  }
  const kfPrompts = run.jobs.filter((j) => j.type === "shot_keyframe" || j.type === "character_sheet").map((j) => String(j.request?.prompt ?? "")).join(" ");
  for (const w of idea.locks.wardrobe ?? []) add(`wardrobe.${w}`, `Wardrobe "${w}" in the image prompts`, kfPrompts ? has(kfPrompts, w) : null, "");

  // reference photo used as an image (R1), not just text
  if (idea.reference) {
    const keys = (j: RunRecord["jobs"][number]) => [...((j.request?.referenceAssetIds as string[] | undefined) ?? []), ...((j.request?.referenceAssetKeys as string[] | undefined) ?? [])];
    const used = run.jobs.some((j) => keys(j).some((k) => run.referenceAssetIds.some((id) => k.includes(id))));
    add("reference.asImage", `Reference photo used as an image (${idea.reference.role})`, used, used ? "" : "reference reached the pipeline as text only");
  }

  // setting lock: locations and keyframes indoor/outdoor as asked
  if (idea.locks.setting && (opts.settingOf || run.jobs.length)) {
    run.settingVerdicts ??= {};
    const files = [...run.refs.filter((r) => r.type === "location_ref").map((r) => ({ file: r.file, planKey: r.planKey, type: "location_ref" })), ...run.keyframes.map((k) => ({ file: k.file, planKey: k.shotId, type: "shot_keyframe" }))];
    // the keyframe judge already answered "indoor?" for every image it checked: reuse that answer
    // (one vision call per image saved; quota); ask separately only for images it didn't judge
    const gateInterior = (planKey: string, type: string): boolean | undefined => {
      const node = run.nodes.find((n) => n.type === type && n.planKey === planKey);
      const job = node ? [...run.jobs].reverse().find((j) => j.nodeId === node.id && j.status === "succeeded") : undefined;
      const g = job?.request?.gate as { interior?: boolean }[] | undefined;
      return g?.[g.length - 1]?.interior;
    };
    const wrong: string[] = [];
    for (const { file: f, planKey, type } of files) {
      const fromGate = gateInterior(planKey, type);
      if (fromGate !== undefined) run.settingVerdicts[f] ??= fromGate ? "indoor" : "outdoor";
      if (!run.settingVerdicts[f] && !opts.settingOf) continue;
      const v = (run.settingVerdicts[f] ??= await opts.settingOf!(join(dir, f)));
      if (v !== "unclear" && v !== idea.locks.setting) wrong.push(`${f}: ${v}`);
    }
    add("setting", `Every location/keyframe ${idea.locks.setting}`, files.length ? wrong.length === 0 : null, wrong.join(", ") || `${files.length} images ok`);
  }

  // judge (gate verdicts on images; a later --rejudge-images verdict replaces the original)
  const verdicts = run.jobs.flatMap((j) => ((j.request?.gate as { score?: string; reason?: string; model?: string }[] | undefined) ?? []).slice(-1).map((g) => ({ type: j.type, score: g.score ?? "?", reason: g.reason ?? "", model: g.model ?? "?" })));
  const weak = verdicts.filter((v) => v.score === "amber" || v.score === "red");
  add("judge.images", "Image judge green", verdicts.length ? weak.length === 0 : null, weak.map((w) => `${w.type} ${w.score}: ${w.reason}`).join(" | ") || `${verdicts.length} green`);
  // like with like: every verdict must come from the strong judge, not the quota fallback
  const fallback = verdicts.filter((v) => opts.judgeModel && v.model !== opts.judgeModel);
  const models = [...new Set(verdicts.map((v) => v.model))].join(", ");
  add("judge.model", `Judged by ${opts.judgeModel ?? "the vision model"}`, verdicts.length > 0 && opts.judgeModel ? fallback.length === 0 : null,
    fallback.length ? `${fallback.length} verdicts by ${[...new Set(fallback.map((f) => f.model))].join(", ")}: re-judge with pnpm golden --rejudge-images after the quota resets` : `models: ${models || "-"}`);

  // A2.5 film-level checks: their own column (never mixed into the lock count)
  if (opts.filmOf && run.plan && run.keyframes.length >= 1) run.filmVerdict ??= await opts.filmOf(run, dir).catch(() => undefined);
  const f = run.filmVerdict;
  const film: LedgerEntry[] = f ? [
    { id: "film.story", label: "Film: can you tell what happens, start to end?", ok: f.story.answer !== "no", detail: f.story.reason },
    { id: "film.follows", label: "Film: does each shot follow the one before?", ok: f.follows.answer !== "no", detail: f.follows.reason },
    { id: "film.removable", label: "Film: no shot could be removed without losing anything", ok: f.removable.answer !== "yes", detail: `${f.removable.shot ? `${f.removable.shot}: ` : ""}${f.removable.reason}` },
    { id: "film.payoff", label: "Film: does the ending pay off the opening?", ok: f.payoff.answer !== "no", detail: f.payoff.reason },
  ] : [];
  // editor pass §8: the cut check, its own film-level line (cached on the run, never mixed into the locks):
  // the assembly job's own record first (no extra call), else the golden judge when CUT_CHECK=1
  if (run.mode === "full" && run.film && !run.cutVerdicts) run.cutVerdicts = recordedCuts(run) ?? (opts.cutsOf ? await opts.cutsOf(run, dir).catch(() => undefined) : undefined);
  if (run.cutVerdicts?.length) {
    const c = cutsSummary(run.cutVerdicts);
    const bad = run.cutVerdicts.filter((v) => !v.continuous);
    film.push({ id: "film.cuts", label: "Film: do the cuts feel continuous?", ok: bad.length === 0, detail: `${c.label}${bad.length ? ` · ${bad.map((v) => `${v.from}->${v.to} ${v.problems.join("; ")}`).join(" · ")}` : ""}`.slice(0, 400) });
  }
  e.push(...film);
  const locks = e.filter((x) => x.ok !== null && !x.id.startsWith("film."));
  const cost = run.jobs.reduce((s, j) => s + (j.costUsd ?? 0), 0);
  const minutes = (new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 60_000;
  return {
    entries: e,
    ssim,
    metrics: {
      locksPassed: locks.filter((x) => x.ok).length, locksTotal: locks.length,
      duplicateKeyframes: dupes.length, mainSubjectStills: subjectStills.length,
      resolutionOk, aspectOk: aspectFilm ?? aspectKf,
      cameraLocksCarried: cameraCarried, cameraLocksTotal: (idea.locks.camera ?? []).length,
      judgeAmberOrRed: weak.length,
      judgeFallbacks: fallback.length,
      ...(film.length ? { filmPassed: film.filter((x) => x.ok).length, filmTotal: film.length } : {}),
      costUsd: Math.round(cost * 10000) / 10000, minutes: Math.round(minutes * 10) / 10,
    },
  };
}
