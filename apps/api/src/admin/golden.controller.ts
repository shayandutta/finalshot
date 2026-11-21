import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Query, Res, UseGuards } from "@nestjs/common";
import type { AdminUser } from "@frameloop/db";
import { findUp } from "@frameloop/providers";
import type { Response } from "express";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { z } from "zod";
import { Public } from "../common/public.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";
import { AdminGuard, CurrentAdmin, Roles } from "./admin.guard";
import { audit } from "./audit";

/**
 * /admin/golden (ROADMAP.md §3): the golden runs for Shayan to watch and rate, plus private
 * gallery comparison uploads. Admin only (moves behind the Better Auth admin role when the
 * private beta merges). Gallery videos are never served anywhere else.
 */
const OUT = () => join(findUp("out") ?? resolve(process.cwd(), "../../out"), "golden");
const FIXTURES = () => join(findUp("evals") ?? resolve(process.cwd(), "../../evals"), "golden", "fixtures");
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".mp4": "video/mp4", ".json": "application/json", ".md": "text/markdown; charset=utf-8" };
const RUN_ID = /^[\w.-]{1,120}$/;
const runRoot = (runId: string) => {
  if (!RUN_ID.test(runId)) throw new BadRequestException("bad run id");
  return runId === "fixtures" ? FIXTURES() : join(OUT(), runId);
};

const GALLERY_TYPES = ["video/mp4", "video/quicktime", "video/webm"];
const GalleryUploadBody = z.object({
  filename: z.string().min(1).max(200), mimeType: z.string(), sizeBytes: z.number().int().positive().max(300 * 1024 * 1024),
  source: z.string().min(1).max(100), description: z.string().max(1000).default(""),
});

@Public()
@Controller("admin/golden")
@UseGuards(AdminGuard)
@Roles("ADMIN")
export class AdminGoldenController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  /** Every golden run folder (newest first) + the fixtures, with per-idea metrics. */
  @Get("runs")
  async runs() {
    const ids = existsSync(OUT()) ? (await readdir(OUT(), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse() : [];
    const all = [...ids, ...(existsSync(FIXTURES()) ? ["fixtures"] : [])];
    return Promise.all(all.map(async (runId) => ({ runId, ideas: await this.ideas(runId) })));
  }

  private async ideas(runId: string) {
    const root = runRoot(runId);
    const dirs = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory());
    const ratings = await this.prisma.db.goldenRating.findMany({ where: { runId } });
    const out = [];
    for (const d of dirs) {
      const runFile = join(root, d.name, "run.json"), ledgerFile = join(root, d.name, "ledger.json");
      if (!existsSync(runFile)) continue;
      const r = JSON.parse(await readFile(runFile, "utf8")) as { idea: { id: string; title: string; text: string; aspect: string; durationSec: number; kind?: string }; mode: string; status: string; error?: string; film: unknown; clips: { shotId: string; file: string }[]; keyframes: { shotId: string; file: string }[];
        plan?: { beats?: { id: string; kind: string; text: string }[]; shots: { id: string; beatId?: string; camera: string; durationSec: number; action: string; change?: { text: string } }[] } | null; filmVerdict?: { problems: string[] }; galleryShots?: { index: number; durationSec: number; size?: string; cameraMove: string; action?: string; file: string }[] };
      const l = existsSync(ledgerFile) ? (JSON.parse(await readFile(ledgerFile, "utf8")) as { entries: unknown[]; metrics: unknown; diff: string[] }) : null;
      const rating = ratings.find((x) => x.ideaId === r.idea.id);
      out.push({
        ideaId: r.idea.id, dir: d.name, title: r.idea.title, text: r.idea.text, aspect: r.idea.aspect, durationSec: r.idea.durationSec, kind: r.idea.kind ?? "golden",
        mode: r.mode, status: r.status, error: r.error, hasFilm: !!r.film,
        keyframes: r.keyframes.map((k) => k.file), clips: r.clips.map((c) => ({ shotId: c.shotId, file: c.file, sheet: `clips/${c.shotId}.sheet.png` })),
        ledger: l?.entries ?? [], metrics: l?.metrics ?? null, diff: l?.diff ?? [],
        rating: rating ? { rating: rating.rating, notes: rating.notes, flowOk: rating.flowOk } : null,
        // A2.5 storyboard: shots in film order, the beat label under each
        storyboard: (r.plan?.shots ?? []).map((s) => ({ shotId: s.id, file: r.keyframes.find((k) => k.shotId === s.id)?.file ?? null, beat: r.plan?.beats?.find((b) => b.id === s.beatId)?.kind ?? null, camera: s.camera, durationSec: s.durationSec, text: s.change?.text ?? s.action })),
        filmProblems: r.filmVerdict?.problems ?? null,
        galleryShots: r.galleryShots ?? null, // A2.5: the gallery video's shot list beside ours
      });
    }
    return out;
  }

  /** A file inside a run folder (images, clips, ledgers). Path-checked: never outside the run. */
  @Get("file")
  async file(@Query("run") runId: string, @Query("path") rel: string, @Res() res: Response) {
    const root = runRoot(runId ?? "");
    const full = normalize(join(root, rel ?? ""));
    if (!full.startsWith(root + sep) || !TYPES[extname(full).toLowerCase()] || !existsSync(full)) throw new NotFoundException("file not found");
    const s = await stat(full);
    if (!s.isFile()) throw new NotFoundException("file not found");
    res.setHeader("Content-Type", TYPES[extname(full).toLowerCase()]!);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.sendFile(full);
  }

  @Put("ratings")
  async rate(@CurrentAdmin() admin: AdminUser, @Body() body: unknown) {
    const b = validate(z.object({ runId: z.string().regex(RUN_ID), ideaId: z.string().min(1).max(80), rating: z.number().int().min(1).max(5), notes: z.string().max(2000).default("") }), body);
    const row = await this.prisma.db.goldenRating.upsert({
      where: { runId_ideaId: { runId: b.runId, ideaId: b.ideaId } },
      create: b, update: { rating: b.rating, notes: b.notes },
    });
    await audit(this.prisma.db, admin.id, "golden.rate", "GoldenRating", row.id, { runId: b.runId, ideaId: b.ideaId, rating: b.rating });
    return row;
  }

  /** A2.5: "flow ok?" y/n, independent of the 1-5 rating. */
  @Put("flow")
  async flow(@CurrentAdmin() admin: AdminUser, @Body() body: unknown) {
    const b = validate(z.object({ runId: z.string().regex(RUN_ID), ideaId: z.string().min(1).max(80), flowOk: z.boolean() }), body);
    const row = await this.prisma.db.goldenRating.upsert({
      where: { runId_ideaId: { runId: b.runId, ideaId: b.ideaId } },
      create: b, update: { flowOk: b.flowOk },
    });
    await audit(this.prisma.db, admin.id, "golden.flow", "GoldenRating", row.id, { runId: b.runId, ideaId: b.ideaId, flowOk: b.flowOk });
    return row;
  }

  // ---- private gallery comparisons ----

  @Get("gallery")
  async gallery() {
    const rows = await this.prisma.db.goldenGallery.findMany({ where: { status: "ready" }, orderBy: { createdAt: "asc" } });
    return Promise.all(rows.map(async (g) => ({ ...g, url: await this.storage.storage.presignedUrl(g.storageKey, 3600) })));
  }

  @Post("gallery/uploads")
  async upload(@CurrentAdmin() admin: AdminUser, @Body() body: unknown) {
    const b = validate(GalleryUploadBody, body);
    if (!GALLERY_TYPES.includes(b.mimeType)) throw new BadRequestException("upload an mp4, mov or webm video");
    if ((await this.prisma.db.goldenGallery.count({ where: { status: "ready" } })) >= 12) throw new BadRequestException("the gallery holds up to 12 comparison videos");
    const row = await this.prisma.db.goldenGallery.create({ data: { storageKey: "pending", mimeType: b.mimeType, sizeBytes: b.sizeBytes, source: b.source, description: b.description } });
    const ext = b.mimeType === "video/quicktime" ? "mov" : b.mimeType === "video/webm" ? "webm" : "mp4";
    const storageKey = `golden/gallery/${row.id}.${ext}`; // private: only ever presigned for /admin/golden
    await this.prisma.db.goldenGallery.update({ where: { id: row.id }, data: { storageKey } });
    await audit(this.prisma.db, admin.id, "golden.gallery.upload", "GoldenGallery", row.id, { source: b.source });
    return { id: row.id, uploadUrl: await this.storage.storage.presignedPutUrl(storageKey, b.mimeType, 900), contentType: b.mimeType };
  }

  @Post("gallery/:id/complete")
  async complete(@Param("id") id: string) {
    const g = await this.prisma.db.goldenGallery.findUnique({ where: { id } });
    if (!g) throw new NotFoundException("upload not found");
    const head = await this.storage.storage.head(g.storageKey);
    if (!head) throw new BadRequestException("the file didn't arrive; upload again");
    return this.prisma.db.goldenGallery.update({ where: { id }, data: { status: "ready", sizeBytes: head.size } });
  }

  @Put("gallery/:id")
  async edit(@Param("id") id: string, @Body() body: unknown) {
    const b = validate(z.object({ source: z.string().min(1).max(100).optional(), description: z.string().max(1000).optional(), ideaId: z.string().max(80).nullable().optional() }), body);
    return this.prisma.db.goldenGallery.update({ where: { id }, data: b });
  }

  @Delete("gallery/:id")
  async remove(@CurrentAdmin() admin: AdminUser, @Param("id") id: string) {
    const g = await this.prisma.db.goldenGallery.findUnique({ where: { id } });
    if (!g) throw new NotFoundException("upload not found");
    await this.storage.storage.remove(g.storageKey).catch(() => undefined);
    await this.prisma.db.goldenGallery.delete({ where: { id } });
    await audit(this.prisma.db, admin.id, "golden.gallery.delete", "GoldenGallery", id);
    return { ok: true };
  }
}
