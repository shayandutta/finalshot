/**
 * Round 2c (Shayan 2026-11-26, "never reject, ask instead"): the questions the session asks AFTER the code-only
 * preflight (packages/shared/src/preflight.ts), when approving or animating: an unavailable video model, real people,
 * the AI voice, a spend cap, a plan problem. Each is a plain question with one-tap answers; nothing starts until the
 * user picks, and nothing is changed silently. Pure (no DB, no Nest), so it is tested without a server.
 * Hard stops stay only for security and integrity (auth, other users' media, rate limits, signatures, idempotency).
 */
import { HttpException, HttpStatus } from "@nestjs/common";
import { DEV_USER_ID } from "@frameloop/db";
import { MIN_TALKING_SHOT_SEC, PERFORMANCE_LIMITS, VIDEO_CHOICES, type PreflightOption, type PreflightQuestion, type ShotEditPatch, type ShotList, type VideoChoiceStatus } from "@frameloop/shared";

/** A spend cap the next step would cross (FILM_BUDGET_USD / DAILY_SPEND_USD), as a 402 the chat turns into a question. */
export class SpendCapError extends HttpException {
  constructor(readonly cap: "film" | "day", readonly totalUsd: number, readonly capUsd: number, message: string) {
    super({ code: "budget", cap, totalUsd, capUsd, message }, HttpStatus.PAYMENT_REQUIRED);
  }
}

/**
 * The server's owners (the only ones who may raise a cap): the explicit `OWNER_USER_IDS` list (comma-separated user ids,
 * Shayan 2026-11-26). Unset, local dev (NODE_ENV not "production") falls back to the dev operator, DEV_USER_ID; unset
 * in production = nobody (a cap is never raised by a user the server cannot name).
 */
export function isOwner(userId: string, owners = process.env.OWNER_USER_IDS, nodeEnv = process.env.NODE_ENV): boolean {
  const list = (owners ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (list.length) return list.includes(userId);
  return nodeEnv !== "production" && userId === DEV_USER_ID;
}

/** Dollars with cents, as a cap is written ("$12.00"). */
const usd = (x: number) => `$${x.toFixed(2)}`;

/** +30% headroom on any proposed cap (CLAUDE.md, estimates). */
export const headroom = (x: number) => Math.ceil(x * 1.3 * 100) / 100;

/** The shorter length that fits a cap (a multiple of 5 s, at least 5 s), or undefined when it would not be shorter. */
export function shorterToFit(durationSec: number, estimateUsd: number, capUsd: number): number | undefined {
  if (!(estimateUsd > 0)) return undefined;
  const n = Math.max(5, Math.floor((durationSec * capUsd) / estimateUsd / 5) * 5);
  return n < durationSec ? n : undefined;
}

/** Premium shots: hero shots on the "best value" route go to the dearer model; a performance clip adds Motion Control. */
export function premiumCount(plan: Pick<ShotList, "shots">): number {
  return plan.shots.filter((s) => { const spec = s.spec as { hero?: boolean; performance?: unknown } | undefined; return !!spec?.hero || !!spec?.performance; }).length;
}
/** Fewer premium shots: one hero shot stays (the first), performance clips are dropped. Never silent: the user picked it. */
export function withFewerPremium<T extends Pick<ShotList, "shots">>(plan: T): T {
  let heroKept = false;
  return { ...plan, shots: [...plan.shots].sort((a, b) => a.order - b.order).map((s) => {
    const { performance: _p, ...spec } = (s.spec ?? {}) as Record<string, unknown>;
    if (spec.hero) { if (heroKept) delete spec.hero; else heroKept = true; }
    return { ...s, spec: spec as typeof s.spec };
  }) };
}

export interface MoneyContext {
  /** which cap: the preset's, the film's (FILM_BUDGET_USD), today's (DAILY_SPEND_USD), the AI voice's (ELEVENLABS_MAX_USD) */
  cap: "preset" | "film" | "day" | "elevenlabs";
  estimateUsd: number;
  capUsd: number;
  durationSec: number;
  stage: "approve" | "animate";
  presetLabel?: string;
  premium?: number;
  /** a cheaper video model that can run here (draft quality), when there is one */
  draft?: { id: string | null; label: string };
}

/** Over a cap: the estimate vs the cap and the ways in. Nothing starts until the user picks. */
export function moneyQuestion(m: MoneyContext): PreflightQuestion {
  const what = m.cap === "preset" ? `the ${usd(m.capUsd)} cap for a ${m.durationSec} s ${m.presetLabel?.toLowerCase() ?? "film"}`
    : m.cap === "film" ? `this film's ${usd(m.capUsd)} budget (FILM_BUDGET_USD)`
    : m.cap === "day" ? `today's ${usd(m.capUsd)} limit (DAILY_SPEND_USD)`
    : `the AI voice's ${usd(m.capUsd)} cap (ELEVENLABS_MAX_USD)`;
  const text = m.cap === "elevenlabs" ? `The AI voice is paused: it reached ${what}.` : `This comes to ~${usd(m.estimateUsd)}, above ${what}.`;
  const options: PreflightOption[] = [];
  if (m.cap === "elevenlabs") options.push({ label: "Go without the voice", patch: { approve: "noAiVoice" } });
  const shorter = m.cap !== "elevenlabs" && m.stage === "approve" ? shorterToFit(m.durationSec, m.estimateUsd, m.capUsd) : undefined;
  if (shorter) options.push({ label: `Shorter film (${shorter} s)`, patch: { replan: `Make the film ${shorter} s long: keep the strongest moments, drop the rest.` } });
  if (m.stage === "approve" && (m.premium ?? 0) > 1) options.push({ label: "Fewer premium shots", patch: { approve: "noPremium" } });
  if (m.stage === "approve" && m.draft) options.push({ label: `Draft quality (${m.draft.label})`, patch: { videoModel: m.draft.id ?? "default" } });
  if (m.cap === "preset") options.push({ label: "Raise the cap", patch: { approve: "cap" }, owner: true });
  else {
    const line = m.cap === "film" ? `FILM_BUDGET_USD=${headroom(m.estimateUsd)}` : m.cap === "day" ? `DAILY_SPEND_USD=${headroom(m.estimateUsd)}` : `ELEVENLABS_MAX_USD=${headroom(m.capUsd * 2)}`;
    options.push({ label: "Raise the cap", patch: { info: `Add this line to .env and restart the API: ${line}` }, owner: true });
  }
  return { id: `money:${m.cap}`, text, options, ...(options[0]?.patch.replan || options[0]?.patch.approve === "noAiVoice" ? { default: 0 } : {}) };
}

/** A 402 from a spend cap (or the ElevenLabs pause) -> the money context; anything else -> undefined (rethrow). */
export function capFromError(err: unknown): { cap: "film" | "day"; totalUsd: number; capUsd: number } | undefined {
  if (err instanceof SpendCapError) return { cap: err.cap, totalUsd: err.totalUsd, capUsd: err.capUsd };
  return undefined;
}

/** The video model the film picked cannot run here: switch to one that can (the film goes on). */
export function modelQuestion(picked: string, reason: string, choices: VideoChoiceStatus[]): PreflightQuestion | undefined {
  const ok = choices.filter((c) => c.available);
  if (!ok.length) return undefined;
  const label = VIDEO_CHOICES.find((c) => c.id === picked)?.label ?? picked;
  return { id: "model:unavailable", text: `${label} can't run here (${reason}). Use another video model?`, default: 0, options: ok.slice(0, 3).map((c) => ({ label: `Use ${c.label}`, patch: { videoModel: c.id } })) };
}

/** A real person named: their face only with their permission (Shayan: real faces are allowed with consent). */
export function realPeopleQuestion(names: string[], hasConsentedFace: boolean): PreflightQuestion {
  const who = names.join(", ");
  return { id: "people:real", text: `Your film names real people (${who}). Real faces need that person's permission.`, default: 1,
    options: [
      hasConsentedFace ? { label: "Use my own photo of them, with their permission", patch: { approve: "realPeople" } } : { label: "Use my own photo of them, with their permission", patch: { client: "attach" } },
      { label: "Make an invented character instead", patch: { replan: `Replace ${who} with fictional people who look clearly different; keep everything else the same.` } },
    ] };
}

/** The plan has lines in an AI voice that cannot be spoken here (no key, or a TTS error). */
export function aiVoiceQuestion(reason: string, retry: boolean): PreflightQuestion {
  return { id: "voice:ai_off", text: `Your lines can't be voiced here (${reason}).`, default: 0,
    options: [{ label: "Go without the voice", patch: { approve: "noAiVoice" } }, retry ? { label: "Try again", patch: { ack: "retry" } } : { label: "Add a recording", patch: { client: "attach" } }] };
}

/** A plan problem that still blocks building the film after the repairs: fix it (a re-plan) or edit it yourself. */
export function fixPlanQuestion(problem: string): PreflightQuestion {
  return { id: "plan:problem", text: `The plan still has a problem: ${problem.slice(0, 240)}`, default: 0,
    options: [{ label: "Fix it", patch: { replan: `Fix this in the plan, keep everything else: ${problem.slice(0, 300)}` } }, { label: "I'll edit it", patch: { client: "focus" } }] };
}

/** Planning stopped with an error (not an outage): try again or change the idea; never a dead end. */
export function planFailedQuestion(reason: string, text: string): PreflightQuestion {
  return { id: "plan:failed", text: `I couldn't finish the plan: ${reason.slice(0, 240)}`, default: 0,
    options: [{ label: "Try again", patch: { replan: text.slice(0, 2000) } }, { label: "Change my idea", patch: { client: "focus" } }] };
}

/** The planner's own questions (ShotList.questions) as plan-card questions: each answer re-plans; "Keep the plan" = as is. */
export function plannerQuestions(qs: ShotList["questions"]): PreflightQuestion[] {
  return (qs ?? []).map((q, i) => ({ id: `planner:${i}`, text: q.text, default: q.options.length,
    options: [...q.options.map((o) => ({ label: o, patch: { replan: `${q.text} ${o}.` } })), { label: "Keep the plan", patch: { ack: `planner:${i}` } }] }));
}

/*
 * Leftovers L3 (never reject): the card edits (an edited plan, "Add your voice", "Use my performance") answer a
 * creative mismatch with the same question shape and one-tap fixes instead of a 422. The question goes on the plan card
 * (POST answer applies the option the server stored); nothing is saved until the user picks.
 */

/** The longest line one shot speaks (Seedance / Kling 3 clips run to 15 s). */
export const MAX_SHOT_LINE_SEC = 14;
const sec1 = (x: number) => Math.round(x * 10) / 10;
const ms = (x: number) => Math.round(x * 1000) / 1000;

/** An edited plan that breaks a rule: fix it, save it as it is (before approval only), or undo the edit. */
export function planEditQuestion(problems: string[], edited: ShotList, canSaveAsIs: boolean): PreflightQuestion {
  const list = problems.slice(0, 3).join("; ");
  const options: PreflightOption[] = [{ label: "Fix it for me", patch: { planEdit: edited, replan: `Keep my edits and fix this: ${list.slice(0, 600)}` } }];
  if (canSaveAsIs) options.push({ label: "Save it as it is", patch: { planEdit: edited, ack: "edit:plan" } });
  options.push({ label: "Undo my edit", patch: { ack: "edit:plan" } });
  return { id: "edit:plan", text: `Your edit breaks a rule: ${problems[0]!.slice(0, 240)}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}`, default: 0, options };
}

/** An edit that is not a plan at all (a field the plan cannot hold): undo it; nothing was saved. */
export function planSchemaQuestion(issue: string): PreflightQuestion {
  return { id: "edit:plan", text: `I couldn't save that edit: ${issue.slice(0, 240)}`, default: 0, options: [{ label: "Undo my edit", patch: { ack: "edit:plan" } }, { label: "Keep editing", patch: { client: "focus" } }] };
}

/** What a card edit needs to know about the user's file (looked up on the server; `durationSec` NaN = unreadable). */
export interface EditAsset { id: string; kind: string; status: string; consent?: boolean; durationSec: number }
type EditPlan = Pick<ShotList, "shots">;
type SpeechEditBody = { assetId: string; inSec?: number; outSec?: number; text?: string; splitAtSec?: number };
type PerformanceEditBody = { assetId: string; inSec?: number; outSec?: number; part?: "face" | "body"; consent?: true };

const pickAnother = (what: string): PreflightOption => ({ label: `Pick another ${what}`, patch: { client: "attach" } });
const setInOut: PreflightOption = { label: "Set in / out", patch: { client: "focus" } };
const retry = (e: ShotEditPatch): PreflightOption => ({ label: "Try again", patch: { shotEdit: e } });
const ask = (kind: "speech" | "performance", shotId: string, text: string, options: PreflightOption[]): { question: PreflightQuestion } =>
  ({ question: { id: `edit:${kind}:${shotId}`, text, options, default: 0 } });

/** The shot after this one in the film's order, if any. */
function nextShot(plan: EditPlan, shotId: string) {
  const order = [...plan.shots].sort((a, b) => a.order - b.order);
  const i = order.findIndex((s) => s.id === shotId);
  return i < 0 ? undefined : order[i + 1];
}

/**
 * "Add your voice": the range of the user's recording this shot speaks (and where it runs on into the next shot), or a
 * question with fixes (a range too short or too long, a file that is not a recording, still being prepared, unreadable). Pure.
 */
export function speechFix(plan: EditPlan, shotId: string, body: SpeechEditBody, a: EditAsset): { inSec: number; outSec: number; splitAtSec?: number; nextShotId?: string } | { question: PreflightQuestion } {
  const base: ShotEditPatch = { kind: "speech", shotId, assetId: a.id, ...(body.inSec !== undefined ? { inSec: body.inSec } : {}), ...(body.outSec !== undefined ? { outSec: body.outSec } : {}), ...(body.text ? { text: body.text } : {}) };
  if (a.kind !== "audio" && a.kind !== "video") return ask("speech", shotId, "That file is not a recording: a shot speaks from an audio file or a video with your voice.", [pickAnother("recording")]);
  if (a.status !== "ready") return ask("speech", shotId, "Your recording is still being prepared.", [retry(base), pickAnother("recording")]);
  const sec = a.durationSec;
  if (!Number.isFinite(sec) || sec <= 0) return ask("speech", shotId, "I couldn't read the recording's length.", [pickAnother("recording")]);
  const inSec = Math.max(0, Math.min(body.inSec ?? 0, sec));
  const outSec = Math.min(body.outSec ?? sec, sec);
  const len = outSec - inSec;
  const firstPart: PreflightOption = { label: `Use the first ${MAX_SHOT_LINE_SEC} s`, patch: { shotEdit: { ...base, inSec: ms(inSec), outSec: ms(Math.min(outSec, inSec + MAX_SHOT_LINE_SEC)) } } };
  if (len < MIN_TALKING_SHOT_SEC) {
    if (sec < MIN_TALKING_SHOT_SEC) return ask("speech", shotId, `The recording is ${sec1(sec)} s; a spoken line needs at least ${MIN_TALKING_SHOT_SEC} s.`, [pickAnother("recording")]);
    const from = Math.min(inSec, sec - MIN_TALKING_SHOT_SEC);
    const options: PreflightOption[] = [{ label: `Use ${MIN_TALKING_SHOT_SEC} s from ${sec1(from)} s`, patch: { shotEdit: { ...base, inSec: ms(from), outSec: ms(from + MIN_TALKING_SHOT_SEC) } } }];
    if (sec <= MAX_SHOT_LINE_SEC) options.push({ label: `Use the whole recording (${sec1(sec)} s)`, patch: { shotEdit: { ...base, inSec: 0, outSec: ms(sec) } } });
    return ask("speech", shotId, `That part is ${sec1(Math.max(0, len))} s; a spoken line needs at least ${MIN_TALKING_SHOT_SEC} s.`, [...options, setInOut]);
  }
  const next = nextShot(plan, shotId);
  if (body.splitAtSec !== undefined) {
    const at = body.splitAtSec;
    const fits = (x: number) => x >= MIN_TALKING_SHOT_SEC && x <= MAX_SHOT_LINE_SEC;
    if (!next || !fits(at - inSec) || !fits(outSec - at)) return ask("speech", shotId, "That line can't be split over the next shot any more (the plan changed).", [firstPart, setInOut]);
    return { inSec: ms(inSec), outSec: ms(outSec), splitAtSec: ms(at), nextShotId: next.id };
  }
  if (len > MAX_SHOT_LINE_SEC) {
    const options: PreflightOption[] = [firstPart];
    const nextFree = !!next && !(next.spec as { speech?: unknown } | undefined)?.speech;
    if (nextFree && len <= 2 * MAX_SHOT_LINE_SEC) options.push({ label: "Split it over this shot and the next", patch: { shotEdit: { ...base, inSec: ms(inSec), outSec: ms(outSec), splitAtSec: ms(inSec + len / 2) } } });
    return ask("speech", shotId, `That line is ${sec1(len)} s; one shot speaks at most ${MAX_SHOT_LINE_SEC} s.`, [...options, setInOut]);
  }
  return { inSec: ms(inSec), outSec: ms(outSec) };
}

/**
 * "Use my performance": the range of the user's video that drives the shot, or a question with fixes (consent, a range
 * too short or too long, not a video, still being prepared, unreadable, a real-footage shot). Pure.
 */
export function performanceFix(plan: EditPlan, shotId: string, body: PerformanceEditBody, a: EditAsset): { inSec: number; outSec: number } | { question: PreflightQuestion } {
  const base: ShotEditPatch = { kind: "performance", shotId, assetId: a.id, ...(body.inSec !== undefined ? { inSec: body.inSec } : {}), ...(body.outSec !== undefined ? { outSec: body.outSec } : {}), ...(body.part ? { part: body.part } : {}) };
  const { minSec, maxSec } = PERFORMANCE_LIMITS;
  if ((plan.shots.find((s) => s.id === shotId)?.spec as { realFootage?: unknown } | undefined)?.realFootage) return ask("performance", shotId, "This shot is your real footage already, so it needs no performance.", [{ label: "Keep the footage", patch: { ack: `edit:performance:${shotId}` } }]);
  if (a.kind !== "video") return ask("performance", shotId, "A performance comes from a video of you acting the shot.", [pickAnother("video")]);
  if (a.status !== "ready") return ask("performance", shotId, "Your video is still being prepared.", [retry(base), pickAnother("video")]);
  if (!a.consent && !body.consent) return ask("performance", shotId, "This video shows a person: only your own clip, or one you have the person's permission for, is sent to the video model.", [{ label: "It's me, or I have their permission", patch: { shotEdit: { ...base, consent: true } } }, pickAnother("video")]);
  const consent = body.consent ? { consent: true as const } : {};
  const sec = a.durationSec;
  if (!Number.isFinite(sec) || sec <= 0) return ask("performance", shotId, "I couldn't read the video's length.", [pickAnother("video")]);
  const inSec = Math.max(0, Math.min(body.inSec ?? 0, sec));
  const outSec = Math.min(body.outSec ?? inSec + maxSec, sec);
  const len = outSec - inSec;
  if (len < minSec) {
    if (sec < minSec) return ask("performance", shotId, `The video is ${sec1(sec)} s; a performance needs at least ${minSec} s.`, [pickAnother("video")]);
    const from = Math.min(inSec, sec - minSec);
    const to = Math.min(sec, from + maxSec);
    return ask("performance", shotId, `That part is ${sec1(Math.max(0, len))} s; a performance needs at least ${minSec} s.`, [{ label: `Use ${sec1(to - from)} s from ${sec1(from)} s`, patch: { shotEdit: { ...base, ...consent, inSec: ms(from), outSec: ms(to) } } }, setInOut]);
  }
  if (len > maxSec) return ask("performance", shotId, `That part is ${sec1(len)} s; a performance is at most ${maxSec} s.`, [{ label: `Use the first ${maxSec} s`, patch: { shotEdit: { ...base, ...consent, inSec: ms(inSec), outSec: ms(inSec + maxSec) } } }, setInOut]);
  return { inSec: ms(inSec), outSec: ms(outSec) };
}
