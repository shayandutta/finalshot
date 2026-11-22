import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { EVALS } from "../evals/common";

/** ROADMAP.md §3: one golden idea (evals/golden/ideas.json). */
export interface GoldenIdea {
  id: string;
  title: string;
  kind: "golden" | "gallery";
  text: string;
  aspect: "16:9" | "9:16" | "1:1";
  durationSec: number;
  reference?: { file: string; role: "character" | "location-composition" | "style" };
  /** "compare with gallery": the private gallery upload this idea mirrors */
  galleryId?: string;
  gallerySlug?: string; // its folder under evals/golden/gallery/ (analysis.json, shot thumbnails)
  draftText?: boolean; // the idea text is a draft written from the video's shot list
  /** A2.5: a reference video (path under evals/golden/) and its role */
  referenceVideo?: { file: string; role: "structure" | "style" | "motion" };
  locks: {
    camera?: string[]; // camera moves, sizes, lenses, speeds: must reach the plan and the video prompts verbatim
    setting?: "indoor" | "outdoor"; // only when the text says so (no lock = either)
    actions?: string[];
    emotions?: string[]; // what a face shows ("tears up"): verbatim in the plan, judged on the keyframe
    wardrobe?: string[];
    mainSubjectLive?: boolean; // R6: the main subject is never a still
  };
}

export const GOLDEN_DIR = join(EVALS, "golden");

export async function loadIdeas(): Promise<GoldenIdea[]> {
  const golden = JSON.parse(await readFile(join(GOLDEN_DIR, "ideas.json"), "utf8")) as GoldenIdea[];
  // A2.5: the private gallery ideas (evals/golden/gallery/ideas.json, written by --import-gallery, git-ignored)
  const gallery = join(GOLDEN_DIR, "gallery", "ideas.json");
  return existsSync(gallery) ? [...golden, ...(JSON.parse(await readFile(gallery, "utf8")) as GoldenIdea[])] : golden;
}

/** What one idea's run folder holds (run.json); files sit next to it. */
export interface RunRecord {
  idea: GoldenIdea;
  mode: "keyframes" | "full";
  projectId: string | null;
  sessionId: string | null;
  status: "done" | "failed" | "blocked";
  error?: string;
  startedAt: string;
  finishedAt: string;
  plan: PlanLite | null;
  referenceAssetIds: string[];
  nodes: { id: string; type: string; modelId: string; status: string; planKey: string | null; params: Record<string, unknown>; file?: string }[];
  jobs: { id: string; nodeId: string; type: string; provider: string; status: string; costUsd: number | null; estimateUsd: number; request: Record<string, unknown> | null; error: string | null; createdAt: string; finishedAt: string | null }[];
  keyframes: { shotId: string; file: string; width: number; height: number }[];
  refs: { planKey: string; type: string; file: string }[];
  clips: { shotId: string; file: string; modelId: string; width: number; height: number; duration: number; fps: number }[];
  /** raw: the un-finished film when A7 finishing ran (both kept for comparison) */
  film: { file: string; width: number; height: number; duration: number; raw?: string } | null;
  /** cached "indoor/outdoor" answers per image file (Gemini vision), so re-checks are free */
  settingVerdicts?: Record<string, "indoor" | "outdoor" | "unclear">;
  /** A2.5 gallery ideas: the gallery video's shot list (from its analysis), thumbnails under gallery/ */
  galleryShots?: { index: number; durationSec: number; size?: string; cameraMove: string; action?: string; file: string }[];
  /** A2.5 film-level judge on the shot list + the keyframes in order (cached) */
  /** editor pass §8: one verdict per cut of the edited film ("cuts continuous: k/n") */
  cutVerdicts?: { from: string; to: string; continuous: boolean; problems: string[]; reason: string; model?: string }[];
  filmVerdict?: { story: FilmAnswer; follows: FilmAnswer; removable: FilmAnswer & { shot?: string }; payoff: FilmAnswer; model: string; problems: string[] };
}
export interface FilmAnswer { answer: "yes" | "no" | "n/a"; reason: string }

export interface PlanLite {
  title: string;
  beats?: { id: string; kind: string; text: string; importance?: number }[];
  characters: { id: string; name: string }[];
  locations: { id: string; name: string; description: string }[];
  shots: { id: string; action: string; firstFrame?: string; camera: string; durationSec: number; characterIds: string[]; locationId: string | null; motion?: string; cameraMove?: string; cameraMoveText?: string; framingText?: string; emotion?: string; beatId?: string; change?: { kind: string; text: string }; refs?: { views: { characterId: string; view: string }[]; location: boolean; reason: string } }[];
}

export interface LedgerEntry { id: string; label: string; ok: boolean | null; detail: string }
export interface Metrics {
  locksPassed: number;
  locksTotal: number;
  duplicateKeyframes: number;
  mainSubjectStills: number;
  resolutionOk: boolean | null;
  aspectOk: boolean | null;
  cameraLocksCarried: number;
  cameraLocksTotal: number;
  judgeAmberOrRed: number;
  judgeFallbacks: number; // verdicts not by the strong judge (flash-lite quota fallback)
  filmPassed?: number; // A2.5 film-level checks (own column, not counted in locksPassed)
  filmTotal?: number;
  costUsd: number;
  minutes: number;
}
