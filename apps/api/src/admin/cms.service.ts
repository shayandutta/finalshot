import { BadRequestException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import type { AdminUser, Prisma, Section } from "@frameloop/db";
import { collectSlots, isSectionType, LandingSchema, sectionSchema, SECTION_TYPES, type LandingDoc, type SectionType } from "@frameloop/shared";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";
import { audit } from "./audit";

const SLUG = "home";

/**
 * Landing page content (SPEC_ADDENDUM_2 §3): draft sections are edited, then
 * published as a snapshot. Draft and published rows live side by side, so the
 * public site never shows half-edited content.
 */
@Injectable()
export class CmsService {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  private async page() {
    return this.prisma.db.page.upsert({ where: { slug: SLUG }, update: {}, create: { slug: SLUG, title: "Landing page" } });
  }

  async get() {
    const page = await this.page();
    const all = await this.prisma.db.section.findMany({ where: { pageId: page.id }, orderBy: { order: "asc" } });
    const drafts = all.filter((s) => s.status === "draft");
    const published = all.filter((s) => s.status === "published");
    const sig = (rows: Section[]) => JSON.stringify(rows.map((r) => [r.type, r.data]));
    return { page, sections: drafts, publishedAt: page.publishedAt, unpublishedChanges: sig(drafts) !== sig(published) };
  }

  /** Replace the drafts with a full landing document (the default copy, or a reset). */
  async importDoc(admin: AdminUser, doc: unknown) {
    const landing = LandingSchema.parse(doc);
    const page = await this.page();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.section.deleteMany({ where: { pageId: page.id, status: "draft" } });
      await tx.section.createMany({ data: SECTION_TYPES.map((type, order) => ({ pageId: page.id, type, order, data: landing[type] as Prisma.InputJsonValue })) });
      await audit(tx, admin.id, "cms.import", "Page", page.id, {});
    });
    return this.get();
  }

  async updateSection(admin: AdminUser, id: string, data: unknown) {
    const section = await this.prisma.db.section.findUnique({ where: { id } });
    if (!section || section.status !== "draft" || !isSectionType(section.type)) throw new NotFoundException("draft section not found");
    const parsed = sectionSchema(section.type).safeParse(data); // validated on save...
    if (!parsed.success) throw new BadRequestException({ message: "invalid section", issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    await this.prisma.db.section.update({ where: { id }, data: { data: parsed.data as Prisma.InputJsonValue } });
    await audit(this.prisma.db, admin.id, "cms.section.update", "Section", id, { type: section.type });
    return this.get();
  }

  async reorder(admin: AdminUser, ids: string[]) {
    const page = await this.page();
    await this.prisma.db.$transaction(ids.map((id, order) => this.prisma.db.section.updateMany({ where: { id, pageId: page.id, status: "draft" }, data: { order } })));
    await audit(this.prisma.db, admin.id, "cms.reorder", "Page", page.id, { ids });
    return this.get();
  }

  /** Publish: every section valid, every chosen media asset ready AND with alt text. Then snapshot drafts -> published. */
  async publish(admin: AdminUser) {
    const { page, sections } = await this.get();
    if (sections.length === 0) throw new UnprocessableEntityException("nothing to publish yet");
    const problems: string[] = [];
    for (const s of sections) {
      if (!isSectionType(s.type) || !sectionSchema(s.type).safeParse(s.data).success) problems.push(`${s.type}: invalid content`);
    }
    const ids = sections.flatMap((s) => collectSlots(s.data).map((m) => m.assetId)).filter((x): x is string => !!x);
    const assets = await this.prisma.db.mediaAsset.findMany({ where: { id: { in: ids } } });
    for (const id of new Set(ids)) {
      const a = assets.find((x) => x.id === id);
      if (!a) problems.push(`a section uses media that was deleted (${id})`);
      else if (a.status !== "ready") problems.push(`media ${id} is still ${a.status}`);
      else if (!a.altText.trim()) problems.push(`media ${id} needs alt text before it can be published`);
    }
    if (problems.length) throw new UnprocessableEntityException({ message: problems[0], errors: problems });

    await this.prisma.db.$transaction(async (tx) => {
      await tx.section.deleteMany({ where: { pageId: page.id, status: "published" } });
      await tx.section.createMany({ data: sections.map((s) => ({ pageId: page.id, type: s.type, order: s.order, data: s.data as Prisma.InputJsonValue, status: "published" as const })) });
      await tx.page.update({ where: { id: page.id }, data: { status: "published", publishedAt: new Date() } });
      await audit(tx, admin.id, "cms.publish", "Page", page.id, { sections: sections.length });
    });
    return this.get();
  }

  /** Draft (preview) or published landing document, media slots resolved to short-lived URLs. */
  async doc(status: "draft" | "published"): Promise<LandingDoc> {
    const page = await this.page();
    const rows = await this.prisma.db.section.findMany({ where: { pageId: page.id, status }, orderBy: { order: "asc" } });
    if (rows.length === 0) throw new NotFoundException("no content");
    const doc = Object.fromEntries(rows.map((r) => [r.type, structuredClone(r.data)])) as Record<string, unknown>;
    const slots = collectSlots(doc).filter((m) => m.assetId);
    const assets = await this.prisma.db.mediaAsset.findMany({ where: { id: { in: slots.map((m) => m.assetId!) }, status: "ready" } });
    for (const m of slots) {
      const a = assets.find((x) => x.id === m.assetId);
      if (!a) continue;
      m.src = await this.storage.storage.presignedUrl(a.kind === "video" ? (a.optimizedKey ?? a.storageKey) : a.storageKey, 3600);
      if (a.posterKey) m.poster = await this.storage.storage.presignedUrl(a.posterKey, 3600);
      if (a.altText) m.alt = a.altText;
    }
    // Published showcase films replace the showcase section's placeholder tiles.
    const films = await this.prisma.db.showcaseFilm.findMany({ where: { status: "published" }, orderBy: [{ featured: "desc" }, { order: "asc" }] });
    const show = doc.showcase as { tiles: unknown[] } | undefined;
    if (show && films.length) {
      const media = await this.prisma.db.mediaAsset.findMany({ where: { id: { in: films.flatMap((f) => [f.videoAssetId, f.posterAssetId]) } } });
      const url = (id: string, which: "video" | "poster") => {
        const a = media.find((x) => x.id === id);
        const key = which === "video" ? (a?.optimizedKey ?? a?.storageKey) : (a?.posterKey ?? a?.storageKey);
        return key ? this.storage.storage.presignedUrl(key, 3600) : Promise.resolve(undefined);
      };
      show.tiles = await Promise.all(films.map(async (f) => ({
        title: f.title,
        media: { slot: `showcase.${f.slug}`, kind: "video", ratio: "16/9", alt: media.find((x) => x.id === f.videoAssetId)?.altText || f.title, src: await url(f.videoAssetId, "video"), poster: await url(f.posterAssetId, "poster") },
      })));
    }
    const order = rows.map((r) => r.type).filter(isSectionType) as SectionType[];
    return { ...(doc as object), order } as LandingDoc;
  }
}
