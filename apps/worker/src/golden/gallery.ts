import { analyzeReferenceVideo } from "@frameloop/providers";
import { refVideoDescribers, type LlmClient } from "@frameloop/llm";
import type { PrismaClient, Storage } from "@frameloop/db";
import type { ReferenceVideoAnalysis } from "@frameloop/shared";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { z } from "zod";
import { GOLDEN_DIR, type GoldenIdea } from "./types";

/**
 * A2.5 benchmark: the 6 public-gallery videos the owner downloaded, kept PRIVATE (storage under
 * golden/gallery/, files in evals/golden/gallery/ which git ignores; only /admin/golden shows them).
 * Each is analyzed (local + flash-lite) into a shot list, and gets a DRAFT idea text written from
 * that analysis (generic: no names, brands or on-screen text) for the owner to replace with the real
 * one. Two golden ideas per video: the same idea and length, with the video as a STRUCTURE
 * reference and without it.
 */
export const GALLERY_DIR = join(GOLDEN_DIR, "gallery");
const MAX_FILM = 60;

const IdeaDraft = z.object({ title: z.string().min(1).max(80), idea: z.string().min(10).max(600) });
const DRAFT_SYSTEM = `You write the short idea a person could have typed into an AI film tool to get a film like this one,
from its shot list. One or two plain sentences: who or what, where, what happens, the turn and the end.
Generic only: never names of people, brands, products, logos or any on-screen text. Also a 2-4 word title.
Reply with JSON only: {"title": "...", "idea": "..."}`;

export interface GalleryEntry { slug: string; file: string; analysis: ReferenceVideoAnalysis; title: string; text: string; draft: true; galleryId: string }

export async function importGallery(deps: { prisma: PrismaClient; storage: Storage; llm: LlmClient }, files: string[], source = "Keyframe gallery"): Promise<GalleryEntry[]> {
  await mkdir(GALLERY_DIR, { recursive: true });
  const out: GalleryEntry[] = [];
  for (const src of files) {
    const slug = basename(src, extname(src)).replace(/-audio$/, "").replace(/[^a-z0-9-]/gi, "-").toLowerCase();
    const dir = join(GALLERY_DIR, slug);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `video${extname(src).toLowerCase()}`);
    if (!existsSync(file)) await copyFile(src, file);
    // private copy for /admin/golden (presigned only there)
    let row = await deps.prisma.goldenGallery.findFirst({ where: { description: { contains: `[${slug}]` } } });
    if (!row) {
      const size = (await stat(file)).size;
      row = await deps.prisma.goldenGallery.create({ data: { storageKey: "pending", mimeType: "video/mp4", sizeBytes: size, source, description: `[${slug}]` } });
      const storageKey = `golden/gallery/${row.id}.mp4`;
      await deps.storage.put(storageKey, await readFile(file), "video/mp4");
      row = await deps.prisma.goldenGallery.update({ where: { id: row.id }, data: { storageKey, status: "ready" } });
    }
    // shot list (cached)
    const aFile = join(dir, "analysis.json");
    let analysis: ReferenceVideoAnalysis;
    if (existsSync(aFile)) analysis = JSON.parse(await readFile(aFile, "utf8")) as ReferenceVideoAnalysis;
    else {
      const r = await analyzeReferenceVideo(file, refVideoDescribers(deps.llm));
      analysis = r.analysis;
      await writeFile(aFile, JSON.stringify(analysis, null, 2));
      for (const f of r.frames) await writeFile(join(dir, `shot-${f.index}.jpg`), f.middle);
    }
    // a DRAFT idea text from the shot list
    const dFile = join(dir, "idea.json");
    let draft: z.infer<typeof IdeaDraft>;
    if (existsSync(dFile)) draft = JSON.parse(await readFile(dFile, "utf8")) as z.infer<typeof IdeaDraft>;
    else {
      const shots = analysis.shots.map((s) => `${s.index + 1}. ${s.durationSec.toFixed(1)} s ${s.size ?? ""}: ${s.subject ?? ""}, ${s.action ?? ""} (${s.light ?? ""})`).join("\n");
      draft = (await deps.llm.structured(IdeaDraft, { purpose: "refvideo", system: DRAFT_SYSTEM, prompt: `The film's shot list (${Math.round(analysis.durationSec)} s):\n${shots}` })).value;
      await writeFile(dFile, JSON.stringify({ ...draft, draft: true }, null, 2));
    }
    const ideaId = `gallery-${slug}`;
    await deps.prisma.goldenGallery.update({ where: { id: row.id }, data: { ideaId, description: `[${slug}] DRAFT idea (replace with the real one): ${draft.idea}` } });
    out.push({ slug, file: join("gallery", slug, basename(file)), analysis, title: draft.title, text: draft.idea, draft: true, galleryId: row.id });
  }
  return out;
}

/** Two golden ideas per gallery video: without the reference, and with it as STRUCTURE. */
export function galleryIdeas(entries: GalleryEntry[]): GoldenIdea[] {
  return entries.flatMap((e) => {
    const w = e.analysis.width, h = e.analysis.height;
    const aspect = (w / h > 1.25 ? "16:9" : w / h < 0.8 ? "9:16" : "1:1") as GoldenIdea["aspect"];
    const durationSec = Math.min(MAX_FILM, Math.max(15, Math.round(e.analysis.durationSec)));
    const base = { title: e.title, text: e.text, aspect, durationSec, locks: {}, kind: "gallery" as const, galleryId: e.galleryId, gallerySlug: e.slug, draftText: true };
    return [
      { ...base, id: `gallery-${e.slug}` },
      { ...base, id: `gallery-${e.slug}-structure`, title: `${e.title} (structure ref)`, referenceVideo: { file: e.file, role: "structure" as const } },
    ];
  });
}
