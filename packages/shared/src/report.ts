/** GET /projects/:id/report (SPEC §9 run report, §11 north-star metric). */

export interface ReportAttempt {
  jobId: string;
  status: string;
  error: string | null;
  credits: number; // charged (0 if released / not finished)
  model: string; // provider / model id
  estimateUsd: number;
  costUsd: number | null; // actual (failed = 0; null while in flight)
  createdAt: string;
  seconds: number | null; // run time, start -> finish
}

export interface ReportVerdict {
  score: "green" | "amber" | "red";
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
  film: { nodeId: string; status: string; url: string | null } | null;
  shots: ReportShot[];
  totals: {
    shots: number;
    acceptedShots: number;
    videoGenerations: number; // successful shot video generations
    regenerationsPerAcceptedShot: number | null; // (videoGenerations - accepted) / accepted
    jobs: { succeeded: number; failed: number; retries: number };
    credits: { charged: number; released: number; held: number };
    usd: { total: number; byStage: { references: number; keyframes: number; videos: number; llm: number }; byTier: Record<string, number> };
    llm: { calls: number; failedCalls: number; byPurpose: Record<string, number>; inputTokens: number; outputTokens: number; costUsd: number };
  };
}
