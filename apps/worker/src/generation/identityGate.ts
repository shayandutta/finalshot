/**
 * WORKFLOWS_PLAN §4g-2 + §4i (Phases 6c/6e): the face-similarity score in the keyframe gate, and pause-and-ask on drift.
 * Runs only when an IdentityScoreProvider is configured (today: tests with the fake; a real one needs a commercial-OK
 * licence + the owner's yes). A frame below the threshold is a HARD problem (redrawn); when the redraws run out without a
 * consented face-refine, the shot STOPS with a coaching message (no more spend on it) asking for the photo it needs.
 */
import { PermanentError, type IdentityScoreProvider } from "@frameloop/providers";
import { driftCoaching, identityDecision, type IdentityDecision } from "@frameloop/shared";

export interface IdentityRead { similarity: number; faceFound: boolean; decision: IdentityDecision["verdict"]; reason?: string }

/** The shot is paused for the user: add the photo it needs, then redo it. Never retried on its own (no spend). */
export class NeedsPhotoError extends PermanentError {
  constructor(message: string, readonly angle: string) {
    super(message);
    this.name = "NeedsPhotoError";
  }
}

/** One score against the actor's references -> the gate's problems (hard) and the read the job records. */
export async function scoreIdentity(provider: IdentityScoreProvider, args: { frame: Buffer; references: Buffer[]; attempt: number; refineConsented?: boolean }): Promise<{ problems: string[]; identity: IdentityRead }> {
  const s = await provider.score({ frame: args.frame, references: args.references });
  const d = identityDecision(s, args.attempt, { ...(args.refineConsented ? { refineConsented: true } : {}) });
  const identity: IdentityRead = { similarity: s.similarity, faceFound: s.faceFound, decision: d.verdict, ...("reason" in d ? { reason: d.reason } : {}) };
  return { problems: d.verdict === "pass" ? [] : [`identity score: ${"reason" in d ? d.reason : "face does not match"}: the hero's face must match the actor's photos`], identity };
}

/** After the last try: a drift that redraws could not fix stops the shot and asks for the right photo. */
export function needsPhoto(identity: IdentityRead | undefined, shot: { label: string; facing: string }, photos: { angle: string }[] = []): NeedsPhotoError | undefined {
  if (!identity || identity.decision === "pass" || identity.decision === "refine") return undefined;
  const c = driftCoaching(shot.label, shot.facing, photos as { angle: never }[]);
  return new NeedsPhotoError(c.message, c.angle);
}
