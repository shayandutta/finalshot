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
