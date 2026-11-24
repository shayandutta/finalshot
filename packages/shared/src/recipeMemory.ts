/**
 * Memory M2 (docs/ENTERPRISE_PLAN.md §7): retrieve the most similar GOOD shots (and the complaints on similar BAD ones)
 * for a new shot, and turn them into a few prompt lines. What transfers is craft (lens, light, camera feel) and the
 * approver's taste, never another film's subject or place. Pure; vectors come from packages/llm embed.ts.
 */
import type { ShotLook, ShotMemoryRecord } from "./shotMemory";

/** The canonical text a recipe is embedded from (craft fields + the action; no names, no ids). */
export function recipeText(look: ShotLook, action?: string | null): string {
  const parts = [
    look.size && `${look.size} shot`,
    look.lensMm && `${look.lensMm}mm lens`,
    look.angle && `${look.angle.replace(/_/g, " ")} angle`,
    look.move && `camera ${look.move.replace(/_/g, " ")}`,
    look.interior === null ? null : look.interior ? "interior" : "exterior",
    look.time,
    look.place && `place: ${look.place}`,
    look.light && `light: ${look.light}`,
    look.mood && `mood: ${look.mood}`,
    look.people !== null && `${look.people} ${look.people === 1 ? "person" : "people"}`,
    action && `action: ${action}`,
  ];
  return parts.filter(Boolean).join("; ").slice(0, 1500);
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface MemoryCandidate {
  record: Pick<ShotMemoryRecord, "jobId" | "nodeId" | "projectId" | "userId" | "kind" | "label" | "strength" | "why" | "look" | "complaint" | "rating" | "spec">;
  vector: readonly number[];
}

export interface Retrieved {
  good: { c: MemoryCandidate; score: number }[];
  bad: { c: MemoryCandidate; score: number }[];
}

const WEIGHT = { strong: 1, weak: 0.8, none: 0 } as const;

/**
 * Top-k good recipes and the top complaints on similar bad ones. Tenant-scoped (same userId only); the query's own
 * project can be excluded (tests: leave-one-project-out); at most one recipe per project, so no single film dominates.
 */
export function retrieve(query: readonly number[], pool: readonly MemoryCandidate[], opts: { userId: string; excludeProjectId?: string; kind?: string; k?: number; minSim?: number }): Retrieved {
  const k = opts.k ?? 3;
  const minSim = opts.minSim ?? 0.75;
  const scored = pool
    .filter((c) => c.record.userId === opts.userId && c.record.projectId !== opts.excludeProjectId && (!opts.kind || c.record.kind === opts.kind))
    .map((c) => ({ c, sim: cosine(query, c.vector) }))
    .filter((x) => x.sim >= minSim);
  const pick = (label: "good" | "bad", need: (c: MemoryCandidate) => boolean) => {
    const seen = new Set<string>();
    return scored
      .filter((x) => x.c.record.label === label && need(x.c))
      .map((x) => ({ c: x.c, score: x.sim * WEIGHT[x.c.record.strength as keyof typeof WEIGHT] }))
      .sort((a, b) => b.score - a.score)
      .filter((x) => (seen.has(x.c.record.projectId) ? false : (seen.add(x.c.record.projectId), true)))
      .slice(0, k);
  };
  // bad shots teach only when a human said why (a complaint or a rating note)
  return { good: pick("good", () => true), bad: pick("bad", (c) => c.record.strength === "strong" && !!(c.record.complaint || c.record.rating?.note)) };
}

/** A few prompt lines from what was retrieved (empty when nothing similar is known). */
export function memoryLines(r: Retrieved, kind: "keyframe" | "clip" = "keyframe"): string[] {
  const lines: string[] = [];
  const good = r.good.filter((g) => g.c.record.strength === "strong" || r.good.length > 0).slice(0, 2);
  if (good.length) {
    const craft = good.map((g) => {
      const l = g.c.record.look;
      const move = kind === "clip" ? str((g.c.record.spec as Record<string, unknown>).moveText) : null;
      return [l.lensMm && `${l.lensMm}mm`, l.light, move].filter(Boolean).join(", ");
    }).filter(Boolean);
    if (craft.length) lines.push(`Craft that looked real on similar approved shots (match the feel, not the content): ${craft.join(" | ")}`);
  }
  const notes = r.bad.map((b) => (b.c.record.rating?.note || b.c.record.complaint || "").replace(/^s\d+ (clip|keyframe)( v\d)?: /i, "").slice(0, 140)).filter(Boolean);
  if (notes.length) lines.push(`On similar shots the approver rejected: ${notes.join("; ")}. Avoid that.`);
  return lines;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** M3: an approved craft rule (DB CraftRule), as the prompt needs it. */
export interface CraftRuleLite { kind: string; useCase: string | null; text: string; status: string }

/** The approver's approved rules for this kind (and use case, when given) as one prompt line; nothing when none. */
export function ruleLines(rules: readonly CraftRuleLite[], kind: "keyframe" | "clip", useCase?: string | null): string[] {
  const keep = rules.filter((r) => r.status === "approved" && r.kind === kind && (!r.useCase || r.useCase === useCase)).map((r) => r.text.trim().replace(/\.$/, "")).filter(Boolean);
  return keep.length ? [`House rules from the approver: ${[...new Set(keep)].slice(0, 6).join("; ")}`] : [];
}
