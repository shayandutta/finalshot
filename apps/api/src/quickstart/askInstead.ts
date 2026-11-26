/**
 * Round 2c (Shayan 2026-11-26, "never reject, ask instead"): the questions the session asks AFTER the code-only
 * preflight (packages/shared/src/preflight.ts), when approving or animating: an unavailable video model, real people,
 * the AI voice, a spend cap, a plan problem. Each is a plain question with one-tap answers; nothing starts until the
 * user picks, and nothing is changed silently. Pure (no DB, no Nest), so it is tested without a server.
 * Hard stops stay only for security and integrity (auth, other users' media, rate limits, signatures, idempotency).
 */
import { HttpException, HttpStatus } from "@nestjs/common";
import { DEV_USER_ID } from "@frameloop/db";
import { VIDEO_CHOICES, type PreflightOption, type PreflightQuestion, type ShotList, type VideoChoiceStatus } from "@frameloop/shared";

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
