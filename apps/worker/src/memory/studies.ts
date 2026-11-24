/**
 * Memory: the approver's blind-rated study images (M1b parameter study, M1c detail study, 2026-11-24) as ShotMemory
 * rows, with strong labels. They are the cleanest taste signal memory has (one setting changed at a time, rated blind).
 * jobId "study:<study>:<id>", projectId "study:<study>" (so a real film never excludes them as "its own project").
 * Rating >= 4 -> good; <= 3 with a note -> bad (the note is the approver's reason); 3 without a note -> unknown.
 *   USER_ID=<owner> pnpm --filter @frameloop/worker exec tsx src/memory/studies.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPrisma, loadEnv } from "@frameloop/db";
import type { ShotLook } from "@frameloop/shared";

interface Rated { code: string; id: string; rating: number; note: string | null; param?: string; level?: string; variant?: string }

const base: Record<string, ShotLook> = {
  A: { size: "close", lensMm: 35, angle: "eye_level", move: "static", time: "day", interior: true, place: "home kitchen", light: "soft daylight from a kitchen window", mood: "casual", intensity: null, people: 1, style: "social ad, phone UGC, 9:16" },
  B: { size: "wide", lensMm: 35, angle: "eye_level", move: "static", time: "dawn", interior: false, place: "car tailgate at a misty lake", light: "low golden sun, warm side light", mood: "quiet", intensity: null, people: 1, style: "brand hero film, 16:9" },
  C: { size: "wide", lensMm: 24, angle: "eye_level", move: "static", time: "night", interior: false, place: "rainy bus stop", light: "cold fluorescent tube and a warm shop sign", mood: "lonely", intensity: null, people: 1, style: "short film still, 16:9" },
};

/** The study item's own look: the baseline with its one changed setting. */
export function studyLook(id: string, param?: string, level?: string): ShotLook {
  const uc = id[0] as "A" | "B" | "C";
  const l: ShotLook = { ...base[uc]! };
  if (!param || param === "baseline" || !level) return l;
  if (param === "light") l.light = level;
  if (param === "grade") l.mood = `${l.mood}; grade: ${level}`;
  if (param === "setting") { l.place = level; l.interior = level.includes("studio"); }
  if (param === "framing") { l.size = "medium_wide"; l.lensMm = 24; }
  if (param === "lens") { l.size = "close"; l.lensMm = 85; }
  if (param === "polish" || param === "texture" || param === "gaze" || param === "product") l.style = `${l.style}; ${param}: ${level}`;
  return l;
}

export function studyLabel(rating: number, note: string | null): { label: string; strength: string; why: string } {
  if (rating >= 4) return { label: "good", strength: "strong", why: `approver blind rating ${rating}` };
  if (note) return { label: "bad", strength: "strong", why: `approver blind rating ${rating}: ${note}` };
  return { label: "unknown", strength: "none", why: `approver blind rating ${rating}` };
}

async function main() {
  loadEnv();
  const userId = process.env.USER_ID ?? "";
  if (!userId) throw new Error("USER_ID (the owner whose memory this is) is required");
  const out = join(process.cwd(), "../../out/memory");
  const prisma = createPrisma();
  const prompts = new Map<string, string>();
  for (const it of (JSON.parse(readFileSync(join(out, "m1b/prompts.json"), "utf8")) as { items: { id: string; prompt: string }[] }).items) prompts.set(`m1b:${it.id}`, it.prompt);
  for (const it of JSON.parse(readFileSync(join(out, "m1c/prompts.json"), "utf8")) as { id: string; prompt: string }[]) prompts.set(`m1c:${it.id}`, it.prompt);
  let n = 0;
  for (const study of ["m1b", "m1c"] as const) {
    const m1bKey = JSON.parse(readFileSync(join(out, "m1b/KEY-do-not-open.json"), "utf8")) as Record<string, { id: string; param: string; level: string }>;
    const byId = new Map(Object.values(m1bKey).map((k) => [k.id, k]));
    for (const r of JSON.parse(readFileSync(join(out, study, "ratings.json"), "utf8")) as Rated[]) {
      // M1c re-showed the M1b baselines: that rating belongs to the M1b image (a second, consistent rating)
      const owner = study === "m1c" && r.id.endsWith("-base") ? "m1b" : study;
      const k = byId.get(r.id);
      const look = studyLook(r.id, r.param ?? k?.param, r.level ?? k?.level);
      if (study === "m1c" && !r.id.endsWith("-base")) look.style = `${look.style}; character-detail sentence${r.id.endsWith("4K") ? ", 4K" : ""}`;
      // the approver's note says how it looked; prefix what was tried, so the rejection line says what to avoid
      const tried = (r.level ?? k?.level) && (r.param ?? k?.param) !== "baseline" ? `${r.level ?? k?.level}` : r.variant ?? "the baseline look";
      const note = r.note ? `${tried}: ${r.note}` : null;
      const lab = studyLabel(r.rating, note);
      const jobId = `study:${owner}:${r.id}${owner !== study ? ":rerate" : ""}`;
      const row = {
        nodeId: jobId, projectId: `study:${owner}`, userId, kind: "keyframe", planKey: r.id, takenAt: new Date("2026-11-24T00:00:00Z"),
        spec: { study: owner, code: r.code }, look: look as object, prompt: prompts.get(`${owner}:${r.id}`) ?? prompts.get(`${study}:${r.id}`) ?? "",
        model: "gemini-3-pro-image", refCount: r.id.startsWith("C") ? 1 : 2, judge: { ok: null, score: null, failed: [] },
        isCurrent: true, approved: r.rating >= 4, superseded: false, complaint: r.rating <= 3 ? note : null, ...lab, outputKey: null,
      };
      await prisma.shotMemory.upsert({ where: { jobId }, create: { jobId, ...row }, update: { ...row, embedding: undefined } });
      await prisma.shotRating.upsert({ where: { jobId }, create: { jobId, rating: r.rating, note: note ?? "", by: "approver" }, update: { rating: r.rating, note: note ?? "" } });
      n++;
    }
  }
  console.log(`saved ${n} study records`);
  await prisma.$disconnect();
}

if (process.argv[1]?.endsWith("studies.ts")) main().catch((e) => { console.error(`studies failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
