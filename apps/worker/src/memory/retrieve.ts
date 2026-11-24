/**
 * Memory M2/M3 in the live pipeline (docs/ENTERPRISE_PLAN.md §7), OFF unless MEMORY_PROMPTS=1 (the M2 blind A/B decides
 * whether it stays on). For a Gemini keyframe: embed the shot's recipe, find the most similar GOOD shots and the
 * approver's complaints on similar BAD ones (same user, other films), add the approver's approved craft rules, and
 * return a few prompt lines. Never blocks a shot: any failure -> no lines. Every embedding call is in the spend ledger.
 */
import type { Node } from "@frameloop/db";
import { createEmbedApi, embedTexts, ledgerPath, vertexFromEnv, type EmbedFn } from "@frameloop/llm";
import { memoryLines, recipeText, retrieve, ruleLines, shotLook, type MemoryCandidate, type ShotLook } from "@frameloop/shared";
import type { Deps } from "../deps";

export function memoryPromptsOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.MEMORY_PROMPTS === "1";
}

let api: Promise<EmbedFn> | null = null;
function embedApi(): Promise<EmbedFn> | null {
  const v = vertexFromEnv();
  if (!v) return null;
  api ??= createEmbedApi(v);
  return api;
}

/** Pool size guard: the newest labelled rows with a vector (cosine in code; pgvector when this outgrows memory). */
const POOL = 3000;

export async function memoryFor(deps: Pick<Deps, "prisma" | "logger">, node: Pick<Node, "id" | "projectId" | "params">, opts: { embed?: EmbedFn; ledger?: string; useCase?: string | null } = {}): Promise<string[] | undefined> {
  try {
    const project = await deps.prisma.project.findUnique({ where: { id: node.projectId }, select: { userId: true } });
    if (!project) return undefined;
    const rules = ruleLines(await deps.prisma.craftRule.findMany({ where: { userId: project.userId, kind: "keyframe", status: "approved" }, select: { kind: true, useCase: true, text: true, status: true } }), "keyframe", opts.useCase);
    const rows = await deps.prisma.shotMemory.findMany({
      where: { userId: project.userId, kind: "keyframe", label: { in: ["good", "bad"] }, NOT: { projectId: node.projectId }, embedModel: { not: null } },
      orderBy: { takenAt: "desc" }, take: POOL,
      select: { jobId: true, nodeId: true, projectId: true, userId: true, kind: true, label: true, strength: true, why: true, look: true, complaint: true, spec: true, embedding: true },
    });
    if (!rows.length) return rules.length ? rules : undefined; // nothing to compare with: no embedding call, no cost
    const ratings = new Map((await deps.prisma.shotRating.findMany({ where: { jobId: { in: rows.map((r) => r.jobId) } } })).map((r) => [r.jobId, r]));
    const pool: MemoryCandidate[] = rows.filter((r) => Array.isArray(r.embedding)).map((r) => {
      const rt = ratings.get(r.jobId);
      return {
        vector: r.embedding as number[],
        record: { jobId: r.jobId, nodeId: r.nodeId, projectId: r.projectId, userId: r.userId, kind: r.kind as "keyframe", label: r.label as "good", strength: r.strength as "strong", why: r.why, look: r.look as unknown as ShotLook, complaint: r.complaint, spec: (r.spec ?? {}) as Record<string, unknown>, rating: rt ? { rating: rt.rating, note: rt.note, by: rt.by } : null },
      };
    });
    const params = (node.params ?? {}) as Record<string, unknown>;
    const spec = (params.spec ?? {}) as Record<string, unknown>;
    const text = recipeText(shotLook(params), typeof spec.actionStart === "string" ? spec.actionStart : null);
    const fn = opts.embed ?? (await embedApi());
    if (!fn) return rules.length ? rules : undefined;
    const [q] = await embedTexts(fn, [text], { ledger: opts.ledger ?? ledgerPath(), purpose: "memory_query" });
    const lines = [...memoryLines(retrieve(q!, pool, { userId: project.userId, excludeProjectId: node.projectId }), "keyframe"), ...rules];
    return lines.length ? lines : undefined;
  } catch (e) {
    deps.logger.warn({ node: node.id, err: String((e as Error).message).slice(0, 200) }, "memory lookup failed; shot goes without memory");
    return undefined;
  }
}
