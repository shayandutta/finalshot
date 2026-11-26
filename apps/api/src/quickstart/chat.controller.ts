import { Query, BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put } from "@nestjs/common";
import { voiceOptions } from "./voiceProviders";
import { FACE_CHECK_SYSTEM } from "@frameloop/llm";
import { LlmService } from "../llm/llm.service";
import { AUDIO_UPLOAD, checkUserUpload, CONVERT_UPLOAD, performanceOptions, USER_UPLOAD_MAX_SEC, ConceptChooseBody, ConceptRegenerateBody, SessionAnswerBody, REF_VIDEO_MAX_BYTES, REF_VIDEO_MAX_SEC, SessionCreateBody, SessionMessageBody } from "@frameloop/shared";
import { z } from "zod";
import { UserId } from "../common/user-id.decorator";
import { validate } from "../common/validate";
import { videoModelChoices } from "../graph/defaults";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";
import { QuickstartChatService } from "./chat.service";
import { analyzeReferenceVideoAsset, referenceVideoDuration, type StoredRefVideo } from "./referenceVideo";
import { cutTarget, transcodeUpload } from "./uploadMedia";

const PerformanceBody = z.object({ assetId: z.string().min(1).max(40), inSec: z.number().min(0).optional(), outSec: z.number().positive().optional(), part: z.enum(["face", "body"]).optional() });
const SpeechBody = z.object({ assetId: z.string().min(1).max(40), inSec: z.number().min(0).optional(), outSec: z.number().positive().optional(), text: z.string().max(500).optional() });
/** Round 2c: in / out for a too-long video or recording (the composer's picker), in seconds. */
const CompleteBody = z.object({ inSec: z.number().min(0).optional(), outSec: z.number().positive().optional() }).optional();
const IdempotencyKey = z.string({ error: "Idempotency-Key header is required" }).min(8).max(200);

/** Chat-style Quickstart sessions (dev-token auth, like the rest of the studio API). */
@Controller()
export class QuickstartChatController {
  constructor(private readonly chat: QuickstartChatService) {}

  @Post("quickstart/sessions")
  create(@UserId() userId: string, @Body() body: unknown) {
    const b = validate(SessionCreateBody, body);
    return this.chat.create(userId, b);
  }

  @Get("quickstart/sessions/:id") get(@UserId() u: string, @Param("id") id: string) { return this.chat.get(u, id); }
  @Get("projects/:id/quickstart/session") latest(@UserId() u: string, @Param("id") id: string) { return this.chat.latest(u, id); }

  @Post("quickstart/sessions/:id/messages")
  message(@UserId() u: string, @Param("id") id: string, @Body() body: unknown) {
    return this.chat.message(u, id, validate(SessionMessageBody, body));
  }

  /** Round 2c: the answer to a "Before we start" / approve question (200; the option is looked up on the server). */
  @Post("quickstart/sessions/:id/answer") @HttpCode(200)
  answer(@UserId() u: string, @Param("id") id: string, @Body() body: unknown) { return this.chat.answer(u, id, validate(SessionAnswerBody, body)); }

  // Part 1 Creative Director: "Use this one" (or skip) and "Regenerate" on the concepts card
  @Post("quickstart/sessions/:id/concept") @HttpCode(200)
  chooseConcept(@UserId() u: string, @Param("id") id: string, @Body() body: unknown) { return this.chat.chooseConcept(u, id, validate(ConceptChooseBody, body)); }
  @Post("quickstart/sessions/:id/concepts/regenerate") @HttpCode(200)
  regenerateConcepts(@UserId() u: string, @Param("id") id: string, @Body() body: unknown) { return this.chat.regenerateConcepts(u, id, validate(ConceptRegenerateBody, body ?? {}).note); }

  @Put("quickstart/sessions/:id/plan")
  editPlan(@UserId() u: string, @Param("id") id: string, @Body() body: unknown) {
    return this.chat.editPlan(u, id, (body as { plan?: unknown })?.plan);
  }

  /** Lip-sync stream: "Add your voice" on a shot (your own recording; in / out optional = the whole recording). */
  @Put("quickstart/sessions/:id/shots/:shotId/speech")
  setSpeech(@UserId() u: string, @Param("id") id: string, @Param("shotId") shotId: string, @Body() body: unknown) {
    return this.chat.setShotSpeech(u, id, shotId, validate(SpeechBody, body));
  }
  @Delete("quickstart/sessions/:id/shots/:shotId/speech")
  removeSpeech(@UserId() u: string, @Param("id") id: string, @Param("shotId") shotId: string) {
    return this.chat.setShotSpeech(u, id, shotId, null);
  }

  /** gap #20: "Use my performance" on a shot (your own consented video drives the character; in / out optional). */
  @Put("quickstart/sessions/:id/shots/:shotId/performance")
  setPerformance(@UserId() u: string, @Param("id") id: string, @Param("shotId") shotId: string, @Body() body: unknown) {
    return this.chat.setShotPerformance(u, id, shotId, validate(PerformanceBody, body));
  }
  @Delete("quickstart/sessions/:id/shots/:shotId/performance")
  removePerformance(@UserId() u: string, @Param("id") id: string, @Param("shotId") shotId: string) {
    return this.chat.setShotPerformance(u, id, shotId, null);
  }

  /** Part D: "Animate approved shots" (the only path to video) and "Cancel film". */
  @Post("quickstart/sessions/:id/animate") animate(@UserId() u: string, @Param("id") id: string, @Headers("idempotency-key") key: unknown) { return this.chat.animate(u, id, validate(IdempotencyKey, key)); }
  @Post("quickstart/sessions/:id/cancel") @HttpCode(200) cancel(@UserId() u: string, @Param("id") id: string) { return this.chat.cancel(u, id); }

  @Post("quickstart/sessions/:id/approve") approve(@UserId() u: string, @Param("id") id: string, @Query("only") only?: string) { return this.chat.approve(u, id, only === "images" ? "images" : undefined); }
  /** New video takes from the same approved plan and images (no re-plan, no new images). */
  @Post("quickstart/sessions/:id/remake") remake(@UserId() u: string, @Param("id") id: string) { return this.chat.remake(u, id); }
  /** { url, filename }: the final mp4, saved as "<film title>.mp4". */
  @Get("projects/:id/film/download") download(@UserId() u: string, @Param("id") id: string) { return this.chat.download(u, id); }
  /** Films for the empty-state hero (showcase + your own; empty if none). */
  @Get("quickstart/hero") hero(@UserId() u: string) { return this.chat.hero(u); }
  /** Gap 3: the composer's video models with whether each can run here (e.g. fal ones need FAL_KEY). */
  @Get("quickstart/video-models") videoModels() { return videoModelChoices(); }
  /** GAPS_1126 #9 / #5: whether the AI voice and transcripts can run here, and why not (never the key). */
  @Get("quickstart/voice-options") voiceOptions() { return voiceOptions(); }
  /** Leftovers L2: whether the card's "Use my performance" can run here (PERFORMANCE_TRANSFER=1 + FAL_KEY), the $ per second. */
  @Get("quickstart/performance-options") performanceOptions() { return performanceOptions(process.env); }
}

/** Reference images attached in Quickstart (images only, fictional subjects). Presigned upload like the CMS. */
@Controller("assets")
export class UserAssetsController {
  constructor(private readonly prisma: PrismaService, private readonly storage: StorageService, private readonly llm: LlmService) {}

  @Post("uploads")
  async upload(@UserId() userId: string, @Body() body: unknown) {
    const b = validate(z.object({ filename: z.string().min(1).max(255), mimeType: z.string(), sizeBytes: z.number().int().positive() }), body);
    const ok = checkUserUpload(b.mimeType, b.sizeBytes); // WORKFLOWS_PLAN Phase 6e: + voice recordings (audio)
    if ("error" in ok) throw new BadRequestException(ok.error);
    // A2.5: a reference video (mp4 / mov, up to 200 MB and 120 s) for structure, style or motion
    // (Round 2c: other video types are converted to mp4 after upload)
    if (ok.kind === "video" && ((!["video/mp4", "video/quicktime"].includes(b.mimeType) && !ok.convert) || b.sizeBytes > REF_VIDEO_MAX_BYTES)) throw new BadRequestException(`reference videos: mp4 or mov, at most ${REF_VIDEO_MAX_BYTES / 1024 / 1024} MB`);
    const asset = await this.prisma.db.userAsset.create({ data: { userId, storageKey: "pending", mimeType: b.mimeType, sizeBytes: b.sizeBytes, kind: ok.kind } });
    const storageKey = `users/${userId}/assets/${asset.id}.${ok.ext}`;
    await this.prisma.db.userAsset.update({ where: { id: asset.id }, data: { storageKey } });
    return { id: asset.id, uploadUrl: await this.storage.storage.presignedPutUrl(storageKey, b.mimeType, 900), contentType: b.mimeType };
  }

  @Post(":id/complete")
  async complete(@UserId() userId: string, @Param("id") id: string, @Body() body: unknown) {
    const cut = validate(CompleteBody, body ?? undefined);
    let a = await this.prisma.db.userAsset.findFirst({ where: { id, userId } });
    if (!a) throw new BadRequestException("asset not found");
    let head = await this.storage.storage.head(a.storageKey);
    // Round 2c E: another common type (webm, ogg, gif, ...) is converted with ffmpeg instead of refused
    const conv = CONVERT_UPLOAD[a.mimeType];
    if (conv && head) {
      try {
        const t = await transcodeUpload(this.storage.storage, a.storageKey, conv.to);
        a = await this.prisma.db.userAsset.update({ where: { id }, data: { storageKey: t.key, mimeType: t.mimeType, sizeBytes: t.sizeBytes } });
        head = { size: t.sizeBytes, contentType: t.mimeType };
      } catch {
        await this.storage.storage.remove(a.storageKey).catch(() => undefined);
        await this.prisma.db.userAsset.delete({ where: { id } });
        throw new BadRequestException(`this ${conv.ext} file could not be converted: export it as ${conv.kind === "image" ? "PNG or JPG" : conv.kind === "video" ? "MP4" : "MP3 or M4A"} and try again`);
      }
    }
    // WORKFLOWS_PLAN §4h (Phase 6e): a voice recording (the film's voice track, or one per shot) / A2.5: a reference video
    if (a.kind === "audio" || a.kind === "video") {
      const kind = a.kind;
      const maxBytes = kind === "audio" ? AUDIO_UPLOAD.maxBytes : REF_VIDEO_MAX_BYTES;
      if (!head || head.size > maxBytes) throw new BadRequestException("upload missing or too large");
      let sec = await referenceVideoDuration(this.storage.storage, a.storageKey).catch(() => NaN);
      if (!Number.isFinite(sec) || sec <= 0) {
        await this.storage.storage.remove(a.storageKey).catch(() => undefined);
        await this.prisma.db.userAsset.delete({ where: { id } });
        throw new BadRequestException(kind === "audio" ? "could not read this recording: export it as MP3, WAV or M4A and try again" : "could not read this video: export it as MP4 and try again");
      }
      const maxSec = USER_UPLOAD_MAX_SEC[kind];
      // Round 2c E: too long = the in / out picker (the asset waits, nothing is deleted); with in / out it is cut here
      if (cut && (cut.inSec !== undefined || cut.outSec !== undefined)) {
        const inSec = Math.max(0, Math.min(cut.inSec ?? 0, sec));
        const outSec = Math.min(cut.outSec ?? sec, sec, inSec + maxSec);
        if (!(outSec - inSec > 0.5)) return { id, kind, durationSec: Math.round(sec * 10) / 10, needsTrim: { maxSec, note: "pick a part at least half a second long" } };
        const t = await transcodeUpload(this.storage.storage, a.storageKey, cutTarget(kind), { inSec, outSec });
        a = await this.prisma.db.userAsset.update({ where: { id }, data: { storageKey: t.key, mimeType: t.mimeType, sizeBytes: t.sizeBytes } });
        head = { size: t.sizeBytes, contentType: t.mimeType };
        sec = outSec - inSec;
      } else if (sec > maxSec + 1) {
        return { id, kind, durationSec: Math.round(sec * 10) / 10, needsTrim: { maxSec } };
      }
      if (kind === "audio") {
        await this.prisma.db.userAsset.update({ where: { id }, data: { status: "ready", sizeBytes: head.size, hasFace: false } });
        return { id, url: await this.storage.storage.presignedUrl(a.storageKey, 3600), hasFace: false, kind: "audio" as const, durationSec: Math.round(sec * 10) / 10 };
      }
      // no face consent needed: only structure, style and motion are copied, never anyone's likeness
      await this.prisma.db.userAsset.update({ where: { id }, data: { status: "ready", sizeBytes: head.size, hasFace: false, analysisStatus: "analyzing" } });
      void analyzeReferenceVideoAsset({ prisma: this.prisma.db, storage: this.storage.storage, llm: this.llm.client }, id);
      return { id, url: await this.storage.storage.presignedUrl(a.storageKey, 3600), hasFace: false, kind: "video" as const, durationSec: Math.round(sec) };
    }
    if (!head || head.size > 15 * 1024 * 1024) throw new BadRequestException("upload missing or too large");
    // a photo with a face needs the user's confirmation (it is them / they have permission) before use
    let hasFace = false;
    try {
      const { value } = await this.llm.client.structured(z.object({ hasFace: z.boolean() }), {
        purpose: "face_check", system: FACE_CHECK_SYSTEM, prompt: "Is a human face visible?",
        images: [{ mimeType: a.mimeType, data: await this.storage.storage.get(a.storageKey) }],
      });
      hasFace = value.hasFace;
    } catch {
      hasFace = true; // could not check: ask rather than assume
    }
    await this.prisma.db.userAsset.update({ where: { id }, data: { status: "ready", sizeBytes: head.size, hasFace } });
    return { id, url: await this.storage.storage.presignedUrl(a.storageKey, 3600), hasFace };
  }

  /** A2.5: a reference video's analysis (shot strip under the composer). */
  @Get(":id/analysis")
  async analysis(@UserId() userId: string, @Param("id") id: string) {
    const a = await this.prisma.db.userAsset.findFirst({ where: { id, userId } });
    if (!a || a.kind !== "video") throw new BadRequestException("not a reference video");
    const stored = a.analysis as unknown as StoredRefVideo | null;
    const thumbs = stored ? await Promise.all(stored.thumbs.map(async (t) => ({ index: t.index, url: await this.storage.storage.presignedUrl(t.middle, 3600) }))) : [];
    return { id, status: a.analysisStatus ?? "analyzing", error: a.analysisStatus === "failed" ? a.description : undefined, shots: stored?.shots ?? [], durationSec: stored?.durationSec, palette: stored?.palette ?? [], look: stored?.look, thumbs };
  }

  /** "Is this you, or do you have this person's permission?" -> yes. */
  @Patch(":id/consent")
  async consent(@UserId() userId: string, @Param("id") id: string) {
    const a = await this.prisma.db.userAsset.findFirst({ where: { id, userId } });
    if (!a) throw new BadRequestException("asset not found");
    await this.prisma.db.userAsset.update({ where: { id }, data: { consentAt: new Date() } });
    return { id, consent: true };
  }

  /** -> no: the image is removed (storage + row). */
  @Delete(":id")
  @HttpCode(200)
  async remove(@UserId() userId: string, @Param("id") id: string) {
    const a = await this.prisma.db.userAsset.findFirst({ where: { id, userId } });
    if (!a) return { id, removed: false };
    await this.storage.storage.remove(a.storageKey).catch(() => undefined);
    await this.prisma.db.userAsset.delete({ where: { id } });
    return { id, removed: true };
  }

  @Get()
  async list(@UserId() userId: string) {
    const rows = await this.prisma.db.userAsset.findMany({ where: { userId, status: "ready" }, orderBy: { createdAt: "desc" }, take: 100 });
    // Leftovers L2: kind, consent and (a video's analysed) length, so a card can offer only your own consented videos
    return Promise.all(rows.map(async (r) => ({ id: r.id, description: r.description, createdAt: r.createdAt, kind: r.kind, consent: !!r.consentAt, ...((r.analysis as { durationSec?: number } | null)?.durationSec ? { durationSec: (r.analysis as { durationSec: number }).durationSec } : {}), url: await this.storage.storage.presignedUrl(r.storageKey, 3600) })));
  }
}
