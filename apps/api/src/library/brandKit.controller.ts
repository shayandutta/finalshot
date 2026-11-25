import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Put } from "@nestjs/common";
import { BrandKitBody, brandCardColours, type BrandKit } from "@frameloop/shared";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";

/** The stored row -> the kit (pure; a bad colours JSON row reads as no kit). */
export function kitFromRow(row: { name: string; colours: unknown; font: string; logoItemId: string | null; tagline: string } | null): BrandKit | null {
  if (!row) return null;
  const p = BrandKitBody.safeParse({ name: row.name, colours: row.colours, font: row.font, logoItemId: row.logoItemId, tagline: row.tagline });
  return p.success ? p.data : null;
}

/**
 * Gap #14: the user's brand kit (one per user), shown on the Library page. The logo is one of the user's Library "logo"
 * items. GET also returns the card colours the worker will use (the contrast-checked text colour), so the panel can
 * preview them. Tenant-scoped: every query is by userId.
 */
@Controller("library/brand-kit")
export class BrandKitController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService) {}

  @Get()
  async get(@UserId() userId: string) {
    const kit = kitFromRow(await this.prisma.db.brandKit.findUnique({ where: { userId } }));
    if (!kit) return { kit: null };
    const logo = kit.logoItemId ? await this.prisma.db.libraryItem.findFirst({ where: { id: kit.logoItemId, userId, kind: "logo" } }) : null;
    const asset = logo ? await this.prisma.db.userAsset.findFirst({ where: { id: logo.assetId, userId } }) : null;
    return { kit, card: brandCardColours(kit), logoUrl: asset ? await this.storage.storage.presignedUrl(asset.storageKey, 3600) : null };
  }

  @Put()
  async put(@UserId() userId: string, @Body() body: unknown) {
    const kit = validate(BrandKitBody, body);
    if (kit.logoItemId && !(await this.prisma.db.libraryItem.findFirst({ where: { id: kit.logoItemId, userId, kind: "logo" } }))) throw new BadRequestException("logo not found in your library");
    const data = { name: kit.name, colours: kit.colours, font: kit.font, logoItemId: kit.logoItemId ?? null, tagline: kit.tagline };
    await this.prisma.db.brandKit.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    return { kit, card: brandCardColours(kit) };
  }

  @Delete()
  @HttpCode(204)
  async remove(@UserId() userId: string) {
    await this.prisma.db.brandKit.deleteMany({ where: { userId } });
  }
}
