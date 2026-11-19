/** GET /projects/:id/report (SPEC §9 run report, §11 north-star metric). */

export interface ReportAttempt {
  jobId: string;
  status: string;
  error: string | null;
  credits: number; // charged (0 if released / not finished)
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
    llm: { calls: number; failedCalls: number; byPurpose: Record<string, number>; inputTokens: number; outputTokens: number; costUsd: number };
  };
}
