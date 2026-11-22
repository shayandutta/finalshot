/**
 * Quickstart result page (PHASE 2a): what the movie card shows, as pure data so it can be tested
 * without a browser. The page shows the FILM, never clips: one player with the final film (the
 * finished one when finishing ran, else the assembled one), the same file for Download, and one
 * progress line while it is being made. Per-shot clips and keyframes only appear inside
 * "Show how it was made".
 */

export interface FilmViewNode {
  id: string;
  type: string;
  status: string;
  outputKey?: string | null;
  outputUrl: string | null;
}

/** The A7 finishing record of the take the film node holds (null: finishing was off for it). */
export interface FilmFinish {
  applied: boolean;
  reason: string | null;
}

export const PROGRESS_STEPS = ["Planning", "Frames", "Shots", "Editing", "Finishing"] as const;
export type ProgressStep = (typeof PROGRESS_STEPS)[number];

export interface FilmProgress {
  /** null once the film is ready */
  step: ProgressStep | null;
  /** 0-based position in PROGRESS_STEPS (PROGRESS_STEPS.length when ready) */
  index: number;
  /** what the header says: "Shots 2/5", "Editing", "Movie ready", ... */
  label: string;
  done: boolean;
  /** nothing is running and something failed: the run stopped */
  stopped: boolean;
  shots: { done: number; total: number };
}

export interface MovieView {
  progress: FilmProgress;
  /** the ONE player: the final film node's file, or null while the first take is being made. During a Remake
   *  it keeps the previous take (previous: true) under the progress line (Shayan, 2026-11-22). */
  player: { nodeId: string; url: string; previous?: boolean } | null;
  /** Download serves the final film node's file (the API presigns the same node's outputKey) */
  download: { nodeId: string } | null;
  /** "Shown without finishing: <reason>" when finishing ran and failed */
  note: string | null;
  /** only for "Show how it was made" (collapsed by default) */
  howItWasMade: { keyframes: FilmViewNode[]; clips: FilmViewNode[] };
}

const BUSY = new Set(["queued", "running", "waiting_quota"]);
const STARTED = new Set(["running", "waiting_quota", "succeeded"]);
export const isBusy = (n?: { status: string }) => !!n && BUSY.has(n.status);

/** The worker's message on the final film node while it runs the A7 finisher. */
export const FINISHING_MESSAGE = "finishing";
/** The worker's message on the final film node when the assembly (editing) starts. */
export const EDITING_MESSAGE = "editing";

/**
 * Planning -> Frames -> Shots x/N -> Editing -> Finishing, from the node statuses the page has.
 * `filmMessage` is the last live message on the final film node (the worker says "editing" when the
 * assembly starts and "finishing" when the finisher starts); without it a running film is "Editing".
 */
export function filmProgress(nodes: FilmViewNode[], filmMessage?: string | null): FilmProgress {
  const film = nodes.find((n) => n.type === "final_film");
  const videos = nodes.filter((n) => n.type === "shot_video");
  const images = nodes.filter((n) => n.type === "shot_keyframe" || n.type === "character_sheet" || n.type === "location_ref");
  const shots = { done: videos.filter((v) => v.status === "succeeded").length, total: videos.length };
  const anyBusy = nodes.some(isBusy);
  const at = (step: ProgressStep, label: string = step): FilmProgress => ({ step, index: PROGRESS_STEPS.indexOf(step), label, done: false, stopped: false, shots });

  if (film?.status === "succeeded" && film.outputUrl && !anyBusy) {
    return { step: null, index: PROGRESS_STEPS.length, label: "Movie ready", done: true, stopped: false, shots };
  }
  let p: FilmProgress;
  if (film && isBusy(film) && !videos.some(isBusy)) p = at(filmMessage === FINISHING_MESSAGE && film.status === "running" ? "Finishing" : "Editing");
  // a clip has started (or landed), or the frames are done and clips wait in the queue
  else if (videos.some((v) => STARTED.has(v.status)) || (videos.some(isBusy) && !images.some(isBusy))) p = at("Shots", `Shots ${shots.done}/${shots.total}`);
  else if (images.some((n) => isBusy(n) || n.status === "succeeded")) p = at("Frames");
  else p = at("Planning");
  if (!anyBusy && nodes.some((n) => n.status === "failed")) return { ...p, label: `Stopped at ${p.label}`, stopped: true };
  return p;
}

/** Everything the movie card shows, from the project's nodes and the film's finishing record. */
export function movieView(nodes: FilmViewNode[], opts: { finish?: FilmFinish | null; filmMessage?: string | null } = {}): MovieView {
  const progress = filmProgress(nodes, opts.filmMessage);
  const film = nodes.find((n) => n.type === "final_film");
  const ready = progress.done && !!film?.outputUrl;
  // a Remake in flight: the previous take stays on the player (and Download serves that same file)
  const previous = !ready && !progress.stopped && !!film?.outputUrl;
  const failedFinish = opts.finish && !opts.finish.applied;
  return {
    progress,
    player: ready ? { nodeId: film!.id, url: film!.outputUrl! } : previous ? { nodeId: film!.id, url: film!.outputUrl!, previous: true } : null,
    download: ready || previous ? { nodeId: film!.id } : null,
    note: ready && failedFinish ? `Shown without finishing: ${opts.finish!.reason ?? "unknown reason"}` : null,
    howItWasMade: {
      keyframes: nodes.filter((n) => n.type === "shot_keyframe" && n.outputUrl),
      clips: nodes.filter((n) => n.type === "shot_video" && n.status === "succeeded" && n.outputUrl),
    },
  };
}
