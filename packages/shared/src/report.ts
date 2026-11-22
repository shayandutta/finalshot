/** GET /projects/:id/report (SPEC §9 run report, §11 north-star metric). */

export interface ReportAttempt {
  jobId: string;
  status: string;
  error: string | null;
  credits: number; // charged (0 if released / not finished)
  model: string; // provider / model id
  estimateUsd: number;
  costUsd: number | null; // actual (failed = 0; null while in flight)
  prompt: string | null; // the exact final prompt sent to the provider (realism audit)
  gate?: { ok: boolean; problems: string[]; warnings?: string[]; hueShare?: number; people?: number; medium?: string; model?: string }[]; // keyframe check, one entry per try
  createdAt: string;
  seconds: number | null; // run time, start -> finish
}

export interface ReportVerdict {
  score: "green" | "amber" | "red";
  model: string | null; // which model judged
  weaker: boolean; // judged by the weaker quota fallback
  sameFace: number;
  reason: string;
  checkedAt: string;
}

export interface ReportShot {
  index: number; // 1-based, film order
  videoNodeId: string;
  keyframeNodeId: string | null;
  action: string;
  durationSec: number;
  fixRounds: number;
  keyframeAttempts: ReportAttempt[];
  videoAttempts: ReportAttempt[];
  verdicts: ReportVerdict[]; // newest first
  current: ReportVerdict | null; // verdict for the current output
  accepted: boolean; // current verdict green or amber
  approved: boolean; // user choice, else accepted (Re-render final uses these)
  costUsd: number; // keyframe + video attempts, actual
}

export interface RunReport {
  projectId: string;
  title: string;
  /** finish: the A7 finishing record of the take the film node holds; null when finishing was off for it */
  film: { nodeId: string; status: string; url: string | null; finish: { applied: boolean; reason: string | null } | null } | null;
  filmTakes: { jobId: string; url: string; createdAt: string; seconds: number | null; judgeWeaker: boolean }[]; // every finished film, newest first
  shots: ReportShot[];
  totals: {
    shots: number;
    wallSeconds: number | null; // first job created -> film assembled (latest take)
    acceptedShots: number;
    videoGenerations: number; // successful shot video generations
    regenerationsPerAcceptedShot: number | null; // (videoGenerations - accepted) / accepted
    jobs: { succeeded: number; failed: number; retries: number };
    credits: { charged: number; released: number; held: number };
    usd: { total: number; byStage: { references: number; keyframes: number; videos: number; llm: number }; byTier: Record<string, number> };
    judge: { model: string | null; weaker: boolean; note: string | null }; // which model judged the shots
    llm: { calls: number; failedCalls: number; byPurpose: Record<string, number>; inputTokens: number; outputTokens: number; costUsd: number };
  };
}
