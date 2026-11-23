/**
 * Memory M1 (docs/ENTERPRISE_PLAN.md §7; Shayan 2026-11-24 "add it and start building"): one record per finished
 * keyframe / clip take: what was asked (spec, prompt, model) and how it turned out (judges, approval, pick, the
 * complaint on the next take, a human rating) -> a label good / bad / unknown with the reason and its strength.
 * Pure: the collector (worker) feeds plain rows in; nothing here touches the DB.
 */

export type MemoryKind = "keyframe" | "clip";
export type MemoryLabel = "good" | "bad" | "unknown";
export type LabelStrength = "strong" | "weak" | "none";

export interface TakeRow {
  jobId: string;
  status: string; // JobStatus
  createdAt: Date;
  outputKey: string | null;
  request: Record<string, unknown> | null;
}

export interface NodeRow {
  id: string;
  projectId: string;
  userId: string;
  type: string; // NodeType
  planKey: string | null;
  params: Record<string, unknown>;
  modelId: string;
  outputKey: string | null;
  approved: boolean | null;
  takes: TakeRow[]; // any order
}

export interface HumanRating {
  rating: number; // 1-5 "would I post this?"
  note: string;
  by: string; // who rated (role, never a name in logs)
}

export interface ShotMemoryRecord {
  jobId: string;
  nodeId: string;
  projectId: string;
  userId: string;
  kind: MemoryKind;
  planKey: string | null;
  createdAt: Date;
  // what was asked
  spec: Record<string, unknown>;
  prompt: string;
  model: string;
  refCount: number;
  look: ShotLook;
  // how it turned out
  judge: { ok: boolean | null; score: string | null; failed: string[] };
  isCurrent: boolean;
  approved: boolean | null;
  superseded: boolean;
  complaint: string | null; // retake note written on the NEXT take of this node = what was wrong with this one
  rating: HumanRating | null;
  label: MemoryLabel;
  strength: LabelStrength;
  why: string;
  outputKey: string | null;
}

/** The searchable craft fields of a shot (what M2 retrieves on). */
export interface ShotLook {
  size: string | null;
  lensMm: number | null;
  angle: string | null;
  move: string | null;
  time: string | null;
  interior: boolean | null;
  place: string | null;
  light: string | null;
  mood: string | null;
  intensity: string | null;
  people: number | null;
  style: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function shotLook(params: Record<string, unknown>): ShotLook {
  const spec = obj(params.spec);
  const place = obj(spec.place);
  return {
    size: str(spec.size),
    lensMm: num(spec.lensMm),
    angle: str(spec.angle) ?? str(params.angle),
    move: str(spec.move),
    time: str(spec.time),
    interior: typeof place.interior === "boolean" ? place.interior : null,
    place: [str(place.name), str(place.description)].filter(Boolean).join(": ") || null,
    light: str(spec.light) ?? str(params.light),
    mood: str(spec.mood),
    intensity: str(spec.intensity),
    people: num(spec.people),
    style: str(spec.style),
  };
}

/** The judge outcome stored on a take's request (keyframe gate: `gate[]`; clip judge: `score`). */
export function judgeOf(request: Record<string, unknown> | null): ShotMemoryRecord["judge"] {
  const r = obj(request);
  const gate = Array.isArray(r.gate) ? (r.gate as unknown[]).map(obj) : [];
  const last = gate.at(-1);
  if (last) {
    const checks = obj(last.checks);
    const failed = Object.entries(checks).filter(([, c]) => obj(c).answer === "no").map(([k]) => k);
    return { ok: typeof last.ok === "boolean" ? last.ok : null, score: str(last.score), failed };
  }
  const score = str(r.score);
  const problems = Array.isArray(r.clipProblems) ? (r.clipProblems as unknown[]).map((p) => (typeof p === "string" ? p : str(obj(p).kind) ?? "problem")) : [];
  return { ok: score ? score !== "red" : null, score, failed: problems };
}

/**
 * The label, strongest evidence first:
 *  1. a human rating (4-5 good, 1-2 bad, 3 unknown)                      strong
 *  2. the next take carries a retake note (a complaint about this one)    bad, strong
 *  3. the shot was approved and this take is the one in use               good, strong
 *  4. replaced by a later take (plan edit, regenerate, lost best-of)      bad, weak
 *  5. the judge failed it                                                 bad, weak
 *  6. in use and the judge passed it (or never judged it)                 good, weak
 */
export function labelTake(t: Pick<ShotMemoryRecord, "rating" | "complaint" | "approved" | "isCurrent" | "superseded" | "judge">): Pick<ShotMemoryRecord, "label" | "strength" | "why"> {
  if (t.rating) {
    if (t.rating.rating >= 4) return { label: "good", strength: "strong", why: `rated ${t.rating.rating}/5${t.rating.note ? `: ${t.rating.note}` : ""}` };
    if (t.rating.rating <= 2) return { label: "bad", strength: "strong", why: `rated ${t.rating.rating}/5${t.rating.note ? `: ${t.rating.note}` : ""}` };
  }
  if (t.complaint) return { label: "bad", strength: "strong", why: `retaken: ${t.complaint}` };
  if (t.isCurrent && t.approved === true) return { label: "good", strength: "strong", why: "approved and in use" };
  if (t.superseded) return { label: "bad", strength: "weak", why: "replaced by a later take" };
  if (t.judge.ok === false) return { label: "bad", strength: "weak", why: `judge failed: ${t.judge.failed.join(", ") || t.judge.score || "?"}` };
  if (t.isCurrent && t.judge.ok === true) return { label: "good", strength: "weak", why: "in use, judge passed" };
  if (t.isCurrent && t.judge.ok === null) return { label: "good", strength: "weak", why: "in use (not judged)" };
  if (t.rating) return { label: "unknown", strength: "none", why: `rated ${t.rating.rating}/5 (neutral)` };
  return { label: "unknown", strength: "none", why: "no outcome yet" };
}

/** Test doubles (mock:*) never enter memory. */
export const isTestModel = (modelId: string) => modelId.startsWith("mock:");

const KIND: Record<string, MemoryKind> = { shot_keyframe: "keyframe", shot_video: "clip" };

/** All finished takes of one shot node -> records (oldest first). Ratings are keyed by jobId. */
export function shotRecords(node: NodeRow, ratings: ReadonlyMap<string, HumanRating> = new Map()): ShotMemoryRecord[] {
  const kind = KIND[node.type];
  if (!kind || isTestModel(node.modelId)) return [];
  const done = node.takes.filter((t) => t.status === "succeeded" && t.outputKey).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const look = shotLook(node.params);
  const spec = obj(node.params.spec);
  return done.map((t, i) => {
    const req = obj(t.request);
    const next = done.slice(i + 1).find((n) => str(obj(n.request).retakeNote));
    // a complaint counts only for the take right before it (the one the user was looking at)
    const complaint = next && done.indexOf(next) === i + 1 ? str(obj(next.request).retakeNote) : null;
    const isCurrent = !!node.outputKey && t.outputKey === node.outputKey;
    const superseded = !isCurrent && i < done.length - 1;
    const base = {
      jobId: t.jobId,
      nodeId: node.id,
      projectId: node.projectId,
      userId: node.userId,
      kind,
      planKey: node.planKey,
      createdAt: t.createdAt,
      spec,
      prompt: str(req.prompt) ?? str(obj(req.veo).prompt) ?? str(node.params.motionPrompt) ?? "",
      model: str(req.modelId) ?? str(obj(req.gemini).model) ?? node.modelId,
      refCount: Array.isArray(req.refImages) ? req.refImages.length : num(req.refImages) ?? 0,
      look,
      judge: judgeOf(req),
      isCurrent,
      approved: node.approved,
      superseded,
      complaint,
      rating: ratings.get(t.jobId) ?? null,
      outputKey: t.outputKey,
    };
    return { ...base, ...labelTake(base) };
  });
}

/** Counts for a report: label x strength per kind. */
export function memorySummary(records: readonly ShotMemoryRecord[]) {
  const out: Record<string, number> = {};
  for (const r of records) out[`${r.kind}.${r.label}.${r.strength}`] = (out[`${r.kind}.${r.label}.${r.strength}`] ?? 0) + 1;
  return out;
}
