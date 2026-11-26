/**
 * Round 2c (Shayan 2026-11-26, "never reject, ask instead"): the shape of a "Before we start" question. A creative
 * mismatch is never a refusal: it is a short plain question with one-tap fixes, each a patch on what the user gave.
 * Pure types only (no imports), so every module can use them without import cycles.
 */
export interface PreflightPatch {
  /** composer / session settings */
  durationSec?: number;
  aspect?: string;
  videoModel?: string;
  workflow?: string;
  /** the user's text: replace one exact piece, or add a sentence at the end */
  textReplace?: { from: string; to: string };
  textAppend?: string;
  /** FilmInputs fields; null removes the field */
  inputs?: Record<string, unknown>;
  /** "go anyway": this question's id is accepted as it is (never asked again for this film) */
  ack?: string;
  /** face photos the user confirmed (it is them, or they have the person's permission) */
  consent?: string[];
  removeAttachment?: string;
  /** a script longer than the length picked: tighten it, or keep the length and use the best parts */
  scriptFit?: "tighten" | "best_parts";
  /** after planning (the server applies these): re-plan with this follow-up message */
  replan?: string;
  /** after planning: approve with this accepted (the cap, real people with consent, no AI voice, no premium shots) */
  approve?: "cap" | "realPeople" | "noAiVoice" | "noPremium";
  /** nothing to patch: the client opens something (a file picker, the Library, the composer) */
  client?: "attach" | "library" | "focus";
  /** nothing to patch: a line to show (e.g. the .env line only the owner can add) */
  info?: string;
  /**
   * Leftovers L3: a card edit the server stored with its question (never sent by the client): the edited plan the user
   * saved (applied by the answer; with `replan` it is saved first, then re-planned from it)
   */
  planEdit?: unknown;
  /** Leftovers L3: a shot's voice / performance edit, fixed (in / out, consent, split over the next shot), applied by the answer */
  shotEdit?: ShotEditPatch;
}

/** Leftovers L3: what a one-tap fix re-applies on a shot ("Use the first 14 s", "It's me", "Split it over the next shot"). */
export interface ShotEditPatch {
  kind: "speech" | "performance";
  shotId: string;
  assetId: string;
  inSec?: number;
  outSec?: number;
  text?: string;
  part?: "face" | "body";
  /** speech: the line runs on over the next shot from `splitAtSec` (each part its own shot) */
  splitAtSec?: number;
  /** performance: the user confirmed the video is them, or they have the person's permission */
  consent?: true;
}

export interface PreflightOption {
  label: string;
  patch: PreflightPatch;
  /** only the server's owner may pick it (e.g. raising a spend cap) */
  owner?: true;
}

export interface PreflightQuestion {
  /** stable per issue (e.g. "voice:two_sources", "mention:@maya"), so an accepted one is never asked again */
  id: string;
  /** plain and short; names what does not fit */
  text: string;
  options: PreflightOption[];
  /** the index of the sensible default ("Go anyway"), when there is one */
  default?: number;
}
