import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, Optional, UnprocessableEntityException } from "@nestjs/common";
import type { Prisma } from "@frameloop/db";
import { agentPlanPrompt, CLASSIFY_REFERENCE_SYSTEM, DEVELOP_STORY_SYSTEM, developStoryPrompt, screenwriterRequirement, REF_SELECT_SYSTEM, refSelectPrompt, SHOTLIST_SYSTEM, WRITE_SCRIPT_SYSTEM, writeScriptPrompt } from "@frameloop/llm";
import {
  AGENT_STEPS, checkShotList, checkTargetLength, filmFileName, type OutputLimits, type PlanEstimate, estimatePlanCredits, projectChannel, ShotListSchema,
  type AgentEvent, type AgentStepId, type ChatMessage, type ShotList, type StepState, nativeClipSec, assignDurations, identityIds, RefSelectionSchema, shotCountRange, ScriptSchema, StorySchema,
  durationsFromPacing, normalizePlan, normalizeShotListJson, checkScript, checkFootwear, checkActionLocks, checkDirections, checkContinuity, checkEyeLines, checkEmptyPublicPlaces, checkSurreal, checkPlaceFingerprints, pastPlaceNotes, referenceVideoBrief, structureShotCount, type ReferenceVideoAnalysis,
  parseScript, scriptShotRange, checkScriptFidelity, applyScript, scriptModeWaivers, scriptedSeconds, mergeUserEdits, calmWideShotRange, type ScriptScene, conceptBrief, type Concept, withFormat, bindByName, mentionNote, mentionRole, parseMentions, resolveMentions, type LibraryKind, type MentionedItem, applyPreflightPatch, placePhotoMismatch, preflight, scriptFitNote, videoChoiceUnavailable, videoChoicesFor, capFor, type PreflightPatch, type PreflightQuestion, type ShotEditPatch } from "@frameloop/shared";
import { conceptsOn, developConcepts, firstUser, latestOffer, seenLoglines, supersedeOffers } from "./concepts";
import { creativeNote, directCreative } from "./creative";
import { randomInt, randomUUID } from "node:crypto";
import { lockProject } from "@frameloop/db";
import { recomputeStatuses } from "../graph/stale";
import { aiVoiceTtsUsd, etaMinutes, faceModelUsd, familyOf, planEstimate } from "./estimate";
import { actionPrice, generateSelection } from "../jobs/preview";
import { aiVoiceQuestion, capFromError, fixPlanQuestion, isOwner, modelQuestion, moneyQuestion, performanceFix, planEditQuestion, planFailedQuestion, plannerQuestions, planSchemaQuestion, premiumCount, realPeopleQuestion, speechFix, withFewerPremium, type EditAsset } from "./askInstead";
import { attachPerShotSpeech, PERFORMANCE_LIMITS, performanceTransferOn, performanceUsd, setShotPerformance as setShotPerformanceIn, type PerformanceClip, lipSyncEstimateUsd, MIN_TALKING_SHOT_SEC, setShotSpeech as setShotSpeechIn, type ShotSpeech, stylePlannerBlock, creativeBrief, creativeOn, graphicsFor, sessionUserText, findPlacePack, perShotDurations, pickSegments, PlacePackSchema, refVideoSegments, sceneCutsFromShots, workflowPresetFor, worldsOf, type FilmInputs, type StyleBibleId, type WorkflowId } from "@frameloop/shared";
import { PLACE_RESEARCH_SYSTEM, placeResearchPrompt } from "@frameloop/llm";
import { apiVideoEnv, defaultModel, videoModelFor } from "../graph/defaults";
import { unavailableMessage } from "../graph/videoModel";
import { MODAL_CONTAINER_USD_PER_SEC, MODAL_MAX_CLIP_SEC, MODAL_OVERHEAD_SEC, type ModalVideoModel } from "@frameloop/providers";

const ROLLBACK = Symbol("rollback");
import { Redis } from "ioredis";
import { z } from "zod";
import { env } from "../env";
import { JobsService, withIdempotency } from "../jobs/jobs.service";
import { LlmService } from "../llm/llm.service";
import { PipelineService } from "../pipeline/pipeline.service";
import { PrismaService } from "../prisma.service";
import { StorageService } from "../storage.service";
import { QuickstartService } from "./quickstart.service";
import { isResourceOutage, OUTAGE_NOTE, OUTAGE_TEXT } from "./outage";
import { referenceVideoDuration } from "./referenceVideo";
import { aiVoiceFor, aiVoiceUnavailable, wantsAiVoice } from "@frameloop/shared";
import { ElevenLabsPausedError } from "@frameloop/providers";
import { pendingLines, renderAiVoice, transcribePlanVoice, type AssetDb } from "./aiVoice";
import { aiVoiceEnv, speechProviders, stockVoices } from "./voiceProviders";

import { kitFromRow } from "../library/brandKit.controller";

const now = () => new Date().toISOString();
const msgId = () => randomUUID().slice(0, 12);
const words = (t: string) => t.trim().split(/\s+/).length;

/**
 * Chat-style Quickstart (QUICKSTART_CHAT §6). Planning runs in the background and
 * reports each real step as an agent.step event on the project's SSE stream; the
 * whole thread is stored on the session so a reload rebuilds it.
 */
@Injectable()
export class QuickstartChatService implements OnModuleDestroy {
  private readonly redis = new Redis(env.REDIS_URL, { lazyConnect: true });

  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    private readonly quickstart: QuickstartService,
    private readonly jobs: JobsService,
    private readonly storage: StorageService,
    @Optional() private readonly pipeline?: PipelineService,
  ) {}

  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }

  /**
   * First message: new project + session. Round 2c: never a refusal for a creative mismatch. The code-only preflight
   * (0 tokens) runs first; anything that does not fit becomes a "Before we start" question (status "needs_answer",
   * nothing planned or spent) and answering patches the input; when everything fits, planning starts in the background.
   */
  async create(userId: string, input: SessionInput) {
    const notes: string[] = [];
    let raw: SessionInput = { ...input };
    // a planner that is not set up here: plan on the default one, and say so (never a refusal)
    if (raw.planner === "claude" && !this.llm.claude) { const { planner: _p, ...rest } = raw; raw = rest; notes.push("Claude isn't set up on this server (no ANTHROPIC_API_KEY), so this film is planned on Gemini."); }
    if (raw.referenceVideo) {
      // integrity: only the user's own media
      const v = await this.prisma.db.userAsset.findFirst({ where: { id: raw.referenceVideo.assetId, userId, kind: "video" } });
      if (!v) throw new UnprocessableEntityException("reference video not found");
    }
    const questions = await this.preflightOf(userId, raw);
    const body = questions.length ? raw : formatted(raw);
    const project = await this.projectFor(userId, body);
    const messages: ChatMessage[] = [firstMessage(body), ...notes.map((text) => ({ id: msgId(), role: "assistant" as const, kind: "text" as const, ts: now(), text }))];
    if (questions.length) messages.push(questionCard(questions, "start", "planning"));
    const session = await this.prisma.db.quickstartSession.create({
      data: { projectId: project.id, aspect: body.aspect, durationSec: body.durationSec, messages: messages as unknown as Prisma.InputJsonValue, ...(questions.length ? { status: "needs_answer" } : {}) },
    });
    if (!questions.length) void this.plan(session.id, body.text, body.attachmentIds);
    return this.get(userId, session.id);
  }

  /**
   * The project a new session plans in: the user's own project when one is named (Films -> "New film" makes it
   * first, so it must not be left empty), else a new "Untitled film" (as before). A named project that already has a
   * session is not reused (its thread stays as it is): a new project, as before.
   */
  private async projectFor(userId: string, body: SessionInput) {
    if (body.projectId) {
      const p = await this.prisma.db.project.findFirst({ where: { id: body.projectId, userId }, select: { id: true } });
      if (!p) throw new NotFoundException("project not found");
      if (!(await this.prisma.db.quickstartSession.count({ where: { projectId: p.id } }))) {
        return this.prisma.db.project.update({ where: { id: p.id }, data: { aspect: body.aspect, videoModelId: body.videoModel ?? null } });
      }
    }
    return this.prisma.db.project.create({ data: { userId, title: "Untitled film", aspect: body.aspect, videoModelId: body.videoModel ?? null } });
  }

  /** The code-only preflight with what only the server knows (face checks, the Library, models and voices here). 0 tokens. */
  private async preflightOf(userId: string, b: SessionInput): Promise<PreflightQuestion[]> {
    const assets = b.attachmentIds.length ? await this.prisma.db.userAsset.findMany({ where: { id: { in: b.attachmentIds }, userId } }) : [];
    const library = parseMentions(b.text).length ? await this.prisma.db.libraryItem.findMany({ where: { userId }, select: { handle: true, kind: true, name: true, labelText: true } }) : undefined;
    const off = env.PROVIDER_MODE === "mock" ? {} : Object.fromEntries(videoChoicesFor(apiVideoEnv()).filter((c) => !c.available).map((c) => [c.id, c.reason ?? "not available"]));
    return preflight({
      text: b.text, inputKind: b.inputKind, aspect: b.aspect, durationSec: b.durationSec, workflow: b.workflow, style: b.style, inputs: b.inputs,
      attachments: assets.map((a) => ({ id: a.id, hasFace: a.hasFace, consent: !!a.consentAt })), library, videoModel: b.videoModel, videoModelOff: off,
      aiVoiceOff: aiVoiceUnavailable(aiVoiceEnv()), acks: b.acks, scriptFit: b.scriptFit,
    });
  }

  /** Face photos among these that still need the user's yes, as consent questions (one tap, then go). */
  private async consentQuestions(userId: string, ids: string[]): Promise<PreflightQuestion[]> {
    if (!ids.length) return [];
    const assets = await this.prisma.db.userAsset.findMany({ where: { id: { in: ids }, userId, hasFace: true, consentAt: null } });
    return preflight({ text: "", aspect: "16:9", durationSec: 4, attachments: assets.map((a) => ({ id: a.id, hasFace: true, consent: false })) }).filter((q) => q.id.startsWith("consent:"));
  }

  /**
   * Round 2c: the answer to a question (the option is looked up here, never trusted from the client). "Before we start"
   * answers patch the input and planning starts once nothing is left; approve / animate answers continue that step;
   * a plan-card question (the planner's own, or the place photo) re-plans or is kept. Owner-only answers need the owner.
   */
  async answer(userId: string, sessionId: string, a: { questionId: string; option: number }) {
    const s = await this.own(userId, sessionId);
    const messages = s.messages as unknown as ChatMessage[];
    const card = [...messages].reverse().find((m) => m.kind === "question" && !m.superseded && m.questions?.some((q) => q.id === a.questionId));
    const planCard = card ? undefined : [...messages].reverse().find((m) => m.kind === "plan" && !m.superseded && m.questions?.some((q) => q.id === a.questionId));
    const q = (card ?? planCard)?.questions?.find((x) => x.id === a.questionId);
    if (!q) throw new ConflictException("that question is no longer open");
    if (card && card.stage !== "message" && (s.status === "planning" || s.status === "generating")) throw new ConflictException("still working; answer when it is done");
    const opt = q.options[a.option];
    if (!opt) throw new UnprocessableEntityException("that answer does not exist");
    if (opt.owner && !isOwner(userId)) throw new ForbiddenException("only the owner of this server can raise a cap");
    const p = opt.patch;
    if (p.client || p.info) return this.get(userId, sessionId); // the client opens something / shows a line: nothing to change here
    if (card) card.answered = [...(card.answered ?? []), { id: q.id, option: a.option, label: opt.label }];
    if (p.replan) {
      if (card) card.superseded = true;
      if (planCard) planCard.questions = planCard.questions!.filter((x) => x.id !== q.id);
      // Leftovers L3 "Fix it for me" on an edit: the edit is kept (saved first), then re-planned from it
      const edited = p.planEdit ? ShotListSchema.safeParse(p.planEdit) : undefined;
      if (edited?.success && planCard) { planCard.plan = edited.data; await this.save(sessionId, { messages, plan: edited.data }); }
      // while busy the re-plan is a queued follow-up (applied once this step finishes)
      if (s.status === "generating" || s.status === "planning") { await this.save(sessionId, { messages }); return this.message(userId, sessionId, { text: p.replan }); }
      messages.push({ id: msgId(), role: "user", kind: "text", ts: now(), text: p.replan });
      await this.save(sessionId, { messages, status: "planning" });
      void this.plan(sessionId, p.replan, []);
      return this.get(userId, sessionId);
    }
    if (planCard) { // "Keep the plan" / "Use my photo's place" / "Undo my edit": the plan stays as it is
      planCard.questions = planCard.questions!.filter((x) => x.id !== q.id);
      await this.save(sessionId, { messages });
      // Leftovers L3: a card edit's one-tap fix ("Save it as it is", "Use the first 14 s", "It's me", ...)
      if (p.planEdit) return this.editPlan(userId, sessionId, p.planEdit, { asIs: true });
      if (p.shotEdit) return this.applyShotEdit(userId, sessionId, p.shotEdit);
      return this.get(userId, sessionId);
    }
    if (card!.stage === "start") return this.answerStart(userId, s, messages, card!, p);
    if (card!.stage === "message") return this.answerMessage(userId, s, messages, card!, p);
    // approve / animate: apply the answer, then continue that step
    const plan = [...messages].reverse().find((m) => m.kind === "plan" && !m.superseded);
    if (p.videoModel) await this.prisma.db.project.update({ where: { id: s.projectId }, data: { videoModelId: p.videoModel === "default" ? null : p.videoModel } });
    if (p.approve && plan) {
      if (p.approve === "realPeople" && !(await this.hasConsentedFace(userId, messages))) throw new UnprocessableEntityException("attach your photo of them and confirm you have their permission first");
      plan.ok = [...new Set([...(plan.ok ?? []), p.approve])];
      if (p.approve === "noPremium" && s.plan) { const fewer = withFewerPremium(s.plan as unknown as ShotList); plan.plan = fewer; await this.save(sessionId, { plan: fewer }); }
    }
    card!.superseded = true;
    await this.save(sessionId, { messages, status: card!.resume ?? "ready" });
    if (card!.stage === "approve") return this.approve(userId, sessionId);
    await this.drain(sessionId);
    return this.get(userId, sessionId);
  }

  /** "Before we start": patch the stored input; plan once nothing is left to ask. */
  private async answerStart(userId: string, s: { id: string; projectId: string; aspect: string; durationSec: number }, messages: ChatMessage[], card: ChatMessage, p: PreflightPatch) {
    const first = firstUser(messages)!;
    const project = await this.prisma.db.project.findUniqueOrThrow({ where: { id: s.projectId }, select: { videoModelId: true } });
    const raw = storedInput(first, s, project.videoModelId);
    if (p.consent?.length) await this.prisma.db.userAsset.updateMany({ where: { id: { in: p.consent }, userId }, data: { consentAt: new Date() } });
    const patched = applyPreflightPatch({ text: raw.text, aspect: raw.aspect, durationSec: raw.durationSec, workflow: raw.workflow, inputs: raw.inputs, acks: raw.acks, scriptFit: raw.scriptFit, attachments: raw.attachmentIds.map((id) => ({ id })) }, p);
    const next: SessionInput = { ...raw, text: patched.text, aspect: patched.aspect, durationSec: patched.durationSec, ...(patched.workflow ? { workflow: patched.workflow as WorkflowId } : {}), ...(patched.inputs ? { inputs: patched.inputs } : {}), acks: patched.acks, scriptFit: patched.scriptFit, attachmentIds: (patched.attachments ?? []).map((x) => x.id), ...(p.videoModel ? { videoModel: p.videoModel === "default" ? undefined : p.videoModel } : {}) };
    const questions = await this.preflightOf(userId, next);
    const at = messages.indexOf(first);
    const body = questions.length ? next : formatted(next);
    messages[at] = { ...firstMessage(body), id: first.id, ts: first.ts };
    if (questions.length) card.questions = questions;
    else card.superseded = true;
    await this.prisma.db.quickstartSession.update({ where: { id: s.id }, data: { aspect: body.aspect, durationSec: body.durationSec } });
    await this.prisma.db.project.update({ where: { id: s.projectId }, data: { aspect: body.aspect, videoModelId: body.videoModel ?? null } });
    await this.save(s.id, { messages, ...(questions.length ? {} : { status: "planning" }) });
    if (!questions.length) void this.plan(s.id, body.text, body.attachmentIds);
    return this.get(userId, s.id);
  }

  /** A follow-up with a face photo: consent inline, then the queued message runs. */
  private async answerMessage(userId: string, s: { id: string; status: string }, messages: ChatMessage[], card: ChatMessage, p: PreflightPatch) {
    if (p.consent?.length) await this.prisma.db.userAsset.updateMany({ where: { id: { in: p.consent }, userId }, data: { consentAt: new Date() } });
    if (p.removeAttachment) for (const m of messages) if (m.queued && m.attachments) m.attachments = m.attachments.filter((x) => x.id !== p.removeAttachment);
    const left = await this.consentQuestions(userId, messages.filter((m) => m.queued).flatMap((m) => m.attachments?.map((x) => x.id) ?? []));
    card.questions = left;
    if (!left.length) card.superseded = true;
    await this.save(s.id, { messages, ...(!left.length && s.status === "needs_answer" ? { status: card.resume ?? "ready" } : {}) });
    await this.drain(s.id);
    return this.get(userId, s.id);
  }

  /** Ask one question at approve / animate: the session waits ("needs_answer"); nothing has started. */
  private async ask(userId: string, sessionId: string, messages: ChatMessage[], q: PreflightQuestion, stage: "approve" | "animate", resume: string) {
    for (const m of messages) if (m.kind === "question" && !m.superseded && m.stage !== "message") m.superseded = true;
    messages.push(questionCard([q], stage, resume));
    await this.save(sessionId, { messages, status: "needs_answer" });
    return this.get(userId, sessionId);
  }

  /** A face photo the user confirmed (it is them, or they have the person's permission) anywhere in this thread. */
  private async hasConsentedFace(userId: string, messages: ChatMessage[]): Promise<boolean> {
    const ids = messages.flatMap((m) => m.attachments?.map((x) => x.id) ?? []);
    return ids.length > 0 && (await this.prisma.db.userAsset.count({ where: { id: { in: ids }, userId, hasFace: true, consentAt: { not: null } } })) > 0;
  }

  /** A message sent while busy (or waiting on consent) runs once the session is idle again: the oldest one first. */
  private async drain(sessionId: string): Promise<void> {
    const s = await this.prisma.db.quickstartSession.findUnique({ where: { id: sessionId } });
    if (!s || !["ready", "done", "failed"].includes(s.status)) return;
    const messages = s.messages as unknown as ChatMessage[];
    if (messages.some((m) => m.kind === "question" && m.stage === "message" && !m.superseded)) return;
    const q = messages.find((m) => m.queued && (m.role === "user" || m.remake));
    if (!q) return;
    delete q.queued;
    // Leftovers L3: a Remake pressed while generating runs now (only on a finished film; else it is dropped, said)
    if (q.remake) {
      if (s.status !== "done") {
        messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: "The queued Remake was skipped: the plan changed, approve it first." });
        await this.save(sessionId, { messages });
        return this.drain(sessionId);
      }
      await this.save(sessionId, { messages });
      const project = await this.prisma.db.project.findUniqueOrThrow({ where: { id: s.projectId }, select: { userId: true } });
      await this.startRemake(project.userId, sessionId);
      return;
    }
    await this.save(sessionId, { messages, status: "planning" });
    void this.plan(sessionId, q.text ?? "", (q.attachments ?? []).map((x) => x.id));
  }

  /** Draft quality: a cheaper video model that can run here, when there is one (paid: the Seedance draft default). */
  private draftChoice(current: string): { id: string | null; label: string } | undefined {
    if (env.PROVIDER_MODE === "paid") return current !== `fal:${env.SEEDANCE_DRAFT_MODEL}` ? { id: null, label: "Seedance fast" } : undefined;
    if (env.PROVIDER_MODE === "free" && current === "modal:wan22" && !videoChoiceUnavailable("modal:ltx2", apiVideoEnv())) return { id: "modal:ltx2", label: "LTX-2" };
    return undefined;
  }

  /**
   * Follow-up: re-plan from the previous plan + the instruction. Round 2c: sent while planning / generating / waiting
   * for an answer, it is queued and applied after (never a 409); a face photo without consent asks inline first.
   */
  async message(userId: string, sessionId: string, body: { text: string; attachmentIds?: string[] }) {
    const s = await this.own(userId, sessionId);
    const messages = s.messages as unknown as ChatMessage[];
    const msg: ChatMessage = { id: msgId(), role: "user", kind: "text", ts: now(), text: body.text, attachments: (body.attachmentIds ?? []).map((id) => ({ id })) };
    const consent = await this.consentQuestions(userId, body.attachmentIds ?? []);
    // waiting on an approve / plan question: a new message answers it in words (a re-plan); "Before we start" waits
    const open = s.status === "needs_answer" ? [...messages].reverse().find((m) => m.kind === "question" && !m.superseded && m.stage !== "message") : undefined;
    if (open && open.stage !== "start" && !consent.length) { open.superseded = true; s.status = open.resume ?? "ready"; }
    const busy = s.status === "planning" || s.status === "generating" || s.status === "needs_answer";
    if (busy || consent.length) {
      // appended to the stored thread under its row lock (planning may be writing it right now), never a stale copy
      const add: ChatMessage[] = [{ ...msg, queued: true }, ...(consent.length ? [questionCard(consent, "message", s.status)] : [])];
      await this.prisma.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "QuickstartSession" WHERE id = ${sessionId} FOR UPDATE`;
        const cur = await tx.quickstartSession.findUniqueOrThrow({ where: { id: sessionId } });
        const list = (cur.messages as unknown as ChatMessage[]).map((m) => (open?.superseded && m.id === open.id ? open : m));
        await tx.quickstartSession.update({ where: { id: sessionId }, data: { messages: [...list, ...add] as unknown as Prisma.InputJsonValue, ...(consent.length && !busy ? { status: "needs_answer" } : {}) } });
      });
      await this.drain(sessionId); // planning may have finished in the meantime
      return this.get(userId, sessionId);
    }
    messages.push(msg);
    // Part 1: a message while the concepts card is open asks for 3 new concepts, steered by it
    if (s.status === "concepts") supersedeOffers(messages);
    await this.save(sessionId, { messages, status: "planning" });
    void this.plan(sessionId, body.text, body.attachmentIds ?? []);
    return this.get(userId, sessionId);
  }

  /** Part 1 "Use this one": the user's concept; planning (story -> script -> plan) continues with it. */
  async chooseConcept(userId: string, sessionId: string, pick: { index: number } | { skip: true }) {
    const s = await this.own(userId, sessionId);
    if (s.status !== "concepts") throw new ConflictException("there are no concepts to choose from right now");
    const messages = s.messages as unknown as ChatMessage[];
    const card = latestOffer(messages);
    if (!card) throw new ConflictException("there are no concepts to choose from right now");
    if ("skip" in pick) {
      card.offer.skipped = true;
      messages.push({ id: msgId(), role: "user", kind: "text", ts: now(), text: "Plan it without a concept" });
    } else {
      const concept = card.offer.concepts[pick.index];
      if (!concept) throw new UnprocessableEntityException("that concept does not exist");
      card.offer.chosen = pick.index;
      messages.push({ id: msgId(), role: "user", kind: "text", ts: now(), text: `Use concept ${pick.index + 1}: "${concept.title}"` });
    }
    await this.save(sessionId, { messages, status: "planning" });
    const first = firstUser(messages);
    void this.plan(sessionId, first?.text ?? "", first?.attachments?.map((a) => a.id) ?? []);
    return this.get(userId, sessionId);
  }

  /** Part 1 "Regenerate": 3 new concepts (different from every set shown before), optionally steered by a note. */
  async regenerateConcepts(userId: string, sessionId: string, note?: string) {
    const s = await this.own(userId, sessionId);
    if (s.status !== "concepts") throw new ConflictException("there are no concepts to regenerate right now");
    const messages = s.messages as unknown as ChatMessage[];
    supersedeOffers(messages);
    if (note?.trim()) messages.push({ id: msgId(), role: "user", kind: "text", ts: now(), text: note.trim() });
    await this.save(sessionId, { messages, status: "planning" });
    const first = firstUser(messages);
    void this.plan(sessionId, note?.trim() || first?.text || "", first?.attachments?.map((a) => a.id) ?? []);
    return this.get(userId, sessionId);
  }

  async get(userId: string, sessionId: string) {
    let s = await this.own(userId, sessionId);
    // generating -> done once nothing is queued or running any more (follow-ups and Remake are allowed again)
    if (s.status === "generating" && (await this.prisma.db.job.count({ where: { projectId: s.projectId, status: { in: ["queued", "running", "waiting_quota"] } } })) === 0) {
      s = await this.prisma.db.quickstartSession.update({ where: { id: s.id }, data: { status: "done" } });
      // Round 2c: a message queued while it was generating runs now
      await this.drain(s.id);
      s = await this.own(userId, sessionId);
    }
    const project = await this.prisma.db.project.findUniqueOrThrow({ where: { id: s.projectId }, select: { videoModelId: true } });
    // gap 3: the model the film would use; a pick that stopped being available (the key was removed) is shown, and
    // approving / adding shots is refused with the same reason (defaultModel), never swapped silently
    const video = videoModelFor(project.videoModelId);
    const messages = s.messages as unknown as ChatMessage[];
    // attachments: short-lived URLs for thumbnails
    const ids = messages.flatMap((m) => m.attachments?.map((a) => a.id) ?? []);
    const assets = ids.length ? await this.prisma.db.userAsset.findMany({ where: { id: { in: ids }, userId } }) : [];
    for (const m of messages) {
      for (const a of m.attachments ?? []) {
        const asset = assets.find((x) => x.id === a.id);
        if (asset) a.url = await this.storage.storage.presignedUrl(asset.storageKey, 3600);
      }
    }
    const plan = s.plan ? ShotListSchema.safeParse(s.plan) : null;
    const estimate = !plan?.success ? null
      : s.status === "ready" && (await this.hasGenerated(s.projectId)) ? await this.followUpEstimate(s.projectId, plan.data)
      : await planEstimate(this.prisma.db, plan.data, s.aspect, env.PROVIDER_MODE, env.SEEDANCE_DRAFT_MODEL, video.modelId);
    // price before spend: what Approve itself starts (references + keyframes, never videos), shown on the button
    if (estimate && plan?.success && s.status === "ready") {
      const approveUsd = await this.approveUsd(userId, s.projectId, plan.data).catch((err) => { Logger.warn(`approve price preview failed: ${(err as Error).message}`, "Chat"); return undefined; });
      if (approveUsd !== undefined) estimate.approveUsd = approveUsd;
    }
    // Round 2c: the open "Before we start" / approve questions (200, never a 4xx for a creative mismatch)
    const open = [...messages].reverse().find((m) => m.kind === "question" && !m.superseded && (s.status === "needs_answer" || m.stage === "message"));
    return { id: s.id, projectId: s.projectId, status: s.status, aspect: s.aspect, durationSec: s.durationSec, plan: s.plan, messages, limits: outputLimits(video.modelId), estimate, videoModel: video.modelId, ...(video.unavailable ? { videoModelNote: unavailableMessage(video.unavailable) } : {}), ...(open?.questions?.length ? { needsAnswer: open.questions } : {}) };
  }

  async latest(userId: string, projectId: string) {
    const s = await this.prisma.db.quickstartSession.findFirst({ where: { projectId, project: { userId } }, orderBy: { createdAt: "desc" } });
    if (!s) throw new NotFoundException("no Quickstart session for this project");
    return this.get(userId, s.id);
  }

  /**
   * Inline shot edits on the plan card: validate, re-estimate, store. Part D (Director mode): after approval the
   * storyboard edits the same plan; the graph follows it (unchanged shots keep their hashes and images), changed
   * keyframes go stale and wait for the user's Redo, and new or changed references (an added location's plate) are
   * made right away through the usual reference checks. Never a video.
   */
  async editPlan(userId: string, sessionId: string, plan: unknown, opts: { asIs?: boolean } = {}) {
    const s = await this.own(userId, sessionId);
    if (s.status === "planning" || s.status === "failed") throw new ConflictException("the plan can only be edited once it is ready");
    // Leftovers L3 (never reject): an edit that is not a valid plan, or breaks a rule, is asked about on the plan card
    // (Fix it for me / Save it as it is / Undo my edit), 200 with needsAnswer; nothing is saved until the user picks
    let parsed = ShotListSchema.safeParse(plan);
    if (!parsed.success) { const n = ShotListSchema.safeParse(normalizeShotListJson(plan)); if (n.success) parsed = n; }
    if (!parsed.success) { const i = parsed.error.issues[0]; return this.askOnCard(userId, sessionId, planSchemaQuestion(i ? `${i.path.join(".")}: ${i.message}` : "invalid plan")); }
    const problems = checkShotList(parsed.data);
    // saved as it is only before approval (after it, the graph needs a plan that keeps the rules)
    if (problems.length && !(opts.asIs && s.status === "ready")) return this.askOnCard(userId, sessionId, planEditQuestion(problems, parsed.data, s.status === "ready"));
    const messages = s.messages as unknown as ChatMessage[];
    const card = [...messages].reverse().find((m) => m.kind === "plan" && !m.superseded);
    if (card) {
      card.plan = parsed.data; card.estimate = estimatePlanCredits(parsed.data);
      if (card.questions?.some((q) => q.id === "edit:plan")) card.questions = card.questions.filter((q) => q.id !== "edit:plan");
      if (problems.length) card.problems = problems.slice(0, 5); // saved as it is: marked on the card ([Fix it] [Keep it])
    }
    if (s.status !== "ready") {
      await withIdempotency(() => this.prisma.db.$transaction(async (tx) => {
        await lockProject(tx, s.projectId);
        await this.quickstart.syncIn(tx, s.projectId, parsed.data);
        await recomputeStatuses(tx, s.projectId);
        await this.jobs.createJobsIn(tx, userId, s.projectId, `edit-${sessionId}-${randomUUID().slice(0, 6)}`, (n) => (n.type === "character_sheet" || n.type === "location_ref") && (n.status === "idle" || n.status === "stale"));
      }));
    }
    await this.save(sessionId, { messages, plan: parsed.data });
    return this.get(userId, sessionId);
  }

  /**
   * Lip-sync stream, the card's "Add your voice": put the user's own recording (an uploaded audio or video asset) on a
   * shot; the clip is made with the mouth visible and lip-synced to [inSec, outSec) of it ("auto" = the whole recording).
   * The shot grows to fit the line (+0.3 s). `null` body removes it. Then the same path as a plan edit.
   */
  async setShotSpeech(userId: string, sessionId: string, shotId: string, body: { assetId: string; inSec?: number; outSec?: number; text?: string; splitAtSec?: number } | null) {
    const s = await this.own(userId, sessionId);
    const plan = ShotListSchema.safeParse(s.plan);
    if (!plan.success) throw new ConflictException("the plan is not ready yet");
    if (!plan.data.shots.some((x) => x.id === shotId)) throw new NotFoundException(`no shot "${shotId}" in this plan`);
    let speech: ShotSpeech | null = null;
    let next: ShotList = plan.data;
    if (body) {
      // Leftovers L3: a range or file that does not fit is a question with fixes (never a 422); another user's file stays a hard stop
      const r = speechFix(plan.data, shotId, body, await this.editAsset(userId, body.assetId, (a) => a.kind === "audio" || a.kind === "video"));
      if ("question" in r) return this.askOnCard(userId, sessionId, r.question);
      const asset = await this.prisma.db.userAsset.findFirstOrThrow({ where: { id: body.assetId, userId } });
      const line = (inSec: number, outSec: number, text?: string): ShotSpeech => ({ assetId: asset.id, assetKey: asset.storageKey, inSec, outSec, ...(text?.trim() ? { text: text.trim().slice(0, 500) } : {}) });
      speech = line(r.inSec, r.splitAtSec ?? r.outSec, r.splitAtSec === undefined ? body.text : undefined);
      next = setShotSpeechIn(next, shotId, speech);
      // "Split it over this shot and the next": the line runs on across the cut
      if (r.splitAtSec !== undefined && r.nextShotId) next = setShotSpeechIn(next, r.nextShotId, line(r.splitAtSec, r.outSec));
    } else next = setShotSpeechIn(next, shotId, null);
    const out = await this.editPlan(userId, sessionId, next);
    if (out.needsAnswer?.some((q) => q.id === "edit:plan")) return out;
    const shot = next.shots.find((x) => x.id === shotId)!;
    return { ...out, speech: speech ? { shotId, ...speech, durationSec: shot.durationSec, lipSyncUsd: env.FAL_KEY ? lipSyncEstimateUsd(Math.max(shot.durationSec, 2)) : 0 } : null };
  }

  /**
   * gap #20, the card's "Use my performance": the user's own video (consent ticked: it shows a person) drives this
   * shot's character (Kling 3 Motion Control on its approved keyframe) when PERFORMANCE_TRANSFER=1; off, it is stored
   * and unused. 2-10 s ("auto" = from inSec, at most 10 s). `null` removes it. Then the same path as a plan edit.
   * Leftovers L3: no consent, a range that does not fit or a file that is not a video is a question with fixes.
   */
  async setShotPerformance(userId: string, sessionId: string, shotId: string, body: { assetId: string; inSec?: number; outSec?: number; part?: "face" | "body"; consent?: true } | null) {
    const s = await this.own(userId, sessionId);
    const plan = ShotListSchema.safeParse(s.plan);
    if (!plan.success) throw new ConflictException("the plan is not ready yet");
    if (!plan.data.shots.some((x) => x.id === shotId)) throw new NotFoundException(`no shot "${shotId}" in this plan`);
    let clip: PerformanceClip | null = null;
    if (body) {
      const r = performanceFix(plan.data, shotId, body, await this.editAsset(userId, body.assetId, (a) => a.kind === "video"));
      if ("question" in r) return this.askOnCard(userId, sessionId, r.question);
      const asset = await this.prisma.db.userAsset.findFirstOrThrow({ where: { id: body.assetId, userId } });
      // "It's me, or I have their permission", answered on the card
      if (body.consent && !asset.consentAt) await this.prisma.db.userAsset.update({ where: { id: asset.id }, data: { consentAt: new Date() } });
      clip = { assetId: asset.id, assetKey: asset.storageKey, inSec: r.inSec, outSec: r.outSec, part: body.part ?? "body" };
    }
    const next = setShotPerformanceIn(plan.data, shotId, clip);
    const out = await this.editPlan(userId, sessionId, next);
    if (out.needsAnswer?.some((q) => q.id === "edit:plan")) return out;
    return { ...out, performance: clip ? { shotId, ...clip, on: performanceTransferOn(process.env), usd: env.FAL_KEY ? performanceUsd(clip.outSec - clip.inSec) : 0 } : null };
  }

  /** Leftovers L3: the user's file for a card edit (theirs only: another user's is a hard 404); its length when it can be read. */
  private async editAsset(userId: string, assetId: string, playable: (a: { kind: string }) => boolean): Promise<EditAsset> {
    const asset = await this.prisma.db.userAsset.findFirst({ where: { id: assetId, userId } });
    if (!asset) throw new NotFoundException("that file was not found among your uploads");
    const sec = asset.status === "ready" && playable(asset) ? await referenceVideoDuration(this.storage.storage, asset.storageKey).catch(() => NaN) : NaN;
    return { id: asset.id, kind: asset.kind, status: asset.status, consent: !!asset.consentAt, durationSec: sec };
  }

  /** Leftovers L3: a card-edit question goes on the live plan card (one per edit id), and the reply carries it as needsAnswer. */
  private async askOnCard(userId: string, sessionId: string, q: PreflightQuestion) {
    const s = await this.own(userId, sessionId);
    const messages = s.messages as unknown as ChatMessage[];
    const card = [...messages].reverse().find((m) => m.kind === "plan" && !m.superseded);
    if (!card) throw new ConflictException("the plan is not ready yet");
    card.questions = [...(card.questions ?? []).filter((x) => x.id !== q.id), q];
    await this.save(sessionId, { messages });
    return { ...(await this.get(userId, sessionId)), needsAnswer: [q] };
  }

  /** Leftovers L3: a one-tap fix on a voice / performance edit, applied as the user's own edit. */
  private applyShotEdit(userId: string, sessionId: string, e: ShotEditPatch) {
    const range = { ...(e.inSec !== undefined ? { inSec: e.inSec } : {}), ...(e.outSec !== undefined ? { outSec: e.outSec } : {}) };
    if (e.kind === "speech") return this.setShotSpeech(userId, sessionId, e.shotId, { assetId: e.assetId, ...range, ...(e.text ? { text: e.text } : {}), ...(e.splitAtSec !== undefined ? { splitAtSec: e.splitAtSec } : {}) });
    return this.setShotPerformance(userId, sessionId, e.shotId, { assetId: e.assetId, ...range, ...(e.part ? { part: e.part } : {}), ...(e.consent ? { consent: true as const } : {}) });
  }

  /** "Animate approved shots" (Part D): the only path to video; see JobsService.animateApproved. */
  async animate(userId: string, sessionId: string, key: string) {
    const s = await this.own(userId, sessionId);
    if (s.status === "planning" || s.status === "ready" || s.status === "failed" || s.status === "needs_answer") throw new ConflictException("approve the plan and its keyframes first");
    const messages = s.messages as unknown as ChatMessage[];
    let result: Awaited<ReturnType<JobsService["animateApproved"]>>;
    try { result = await this.jobs.animateApproved(userId, s.projectId, key); } catch (err) {
      // Round 2c: over a spend cap -> the estimate vs the cap and the ways in; nothing started
      const cap = capFromError(err);
      if (!cap) throw err;
      return this.ask(userId, sessionId, messages, moneyQuestion({ cap: cap.cap, estimateUsd: cap.totalUsd, capUsd: cap.capUsd, durationSec: s.durationSec, stage: "animate" }), "animate", s.status);
    }
    const waiting = result.waitingForApproval ? ` ${result.waitingForApproval} shot(s) wait for your approval; the film is cut once every shot is animated.` : "";
    messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: `Animating ${result.animated} approved shot(s).${waiting}` });
    if (!messages.some((m) => m.kind === "progress")) messages.push({ id: msgId(), role: "assistant", kind: "progress", ts: now() });
    await this.save(sessionId, { messages, status: "generating" });
    return { ...(await this.get(userId, sessionId)), jobs: result.jobIds.length, animated: result.animated, filmQueued: result.filmQueued };
  }

  /** "Cancel film" (Part D): stop everything queued or running for this film. */
  async cancel(userId: string, sessionId: string) {
    const s = await this.own(userId, sessionId);
    const result = await this.jobs.cancelProject(userId, s.projectId);
    const messages = s.messages as unknown as ChatMessage[];
    const gpu = result.providerNotCancelled.length ? ` ${result.providerNotCancelled.length} GPU call(s) could not be stopped at the provider; they end at the guard's timeout.` : "";
    messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: result.cancelled ? `Cancelled: ${result.cancelled} job(s) stopped.${gpu}` : "Nothing was running." });
    await this.save(sessionId, { messages, ...(s.status === "generating" ? { status: "done" } : {}) });
    return { ...(await this.get(userId, sessionId)), ...result };
  }

  /**
   * Approve: build the graph (same path as the canvas), then make the references and keyframes ONLY (Part D: the
   * keyframe storyboard is approved shot by shot before any video; "Animate approved shots" is the only path to
   * video). `?only=images` (golden --keyframes-only) is the same now.
   * Round 2c: nothing here refuses a creative choice. An older plan is re-planned automatically; a model that cannot run
   * here, real people, a spend cap, the AI voice or a plan problem becomes ONE question (status "needs_answer", 200)
   * and answering it continues the approve. Nothing starts until the user picks; nothing changes silently.
   */
  async approve(userId: string, sessionId: string, _only?: "images") {
    const s = await this.own(userId, sessionId);
    if (s.status !== "ready" || !s.plan) throw new ConflictException("nothing to approve yet");
    const messages = s.messages as unknown as ChatMessage[];
    const parsed = ShotListSchema.safeParse(s.plan);
    if (!parsed.success) {
      // a plan from an older schema: re-plan it as it is, automatically
      messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: "This plan was made by an older version of the planner, so I'm re-planning it as it is first." });
      await this.save(sessionId, { messages, status: "planning" });
      void this.plan(sessionId, "Keep the plan as it is.", []);
      return this.get(userId, sessionId);
    }
    const plan = parsed.data;
    const ok = new Set([...messages].reverse().find((m) => m.kind === "plan" && !m.superseded)?.ok ?? []);
    const project = await this.prisma.db.project.findUniqueOrThrow({ where: { id: s.projectId }, select: { videoModelId: true } });
    // a picked video model that stopped being available here (its key was removed): switch, the film goes on
    const video = videoModelFor(project.videoModelId);
    if (video.unavailable) {
      const q = modelQuestion(video.unavailable.picked, video.unavailable.reason, videoChoicesFor(apiVideoEnv()));
      if (q) return this.ask(userId, sessionId, messages, q, "approve", "ready");
    }
    // a real person: their face only with their permission (Shayan: real faces are allowed with consent)
    if (plan.realPeople.length && !ok.has("realPeople")) return this.ask(userId, sessionId, messages, realPeopleQuestion(plan.realPeople, await this.hasConsentedFace(userId, messages)), "approve", "ready");
    // WORKFLOWS_PLAN §2.4: the preset's cost cap, checked on the same estimate the plan card shows, before anything runs
    const generated = await this.hasGenerated(s.projectId);
    const est = generated ? await this.followUpEstimate(s.projectId, plan) : await planEstimate(this.prisma.db, plan, s.aspect, env.PROVIDER_MODE, env.SEEDANCE_DRAFT_MODEL, defaultModel("shot_video", project.videoModelId).modelId);
    const preset = workflowPresetFor(plan);
    const cap = capFor(preset, s.durationSec);
    const money = (c: { cap: "preset" | "film" | "day" | "elevenlabs"; estimateUsd: number; capUsd: number }) => moneyQuestion({ ...c, durationSec: s.durationSec, stage: "approve", presetLabel: preset.label, premium: premiumCount(plan), draft: this.draftChoice(video.modelId) });
    if (!est.free && est.usd > cap && !ok.has("cap")) return this.ask(userId, sessionId, messages, money({ cap: "preset", estimateUsd: est.usd, capUsd: cap }), "approve", "ready");
    // GAPS_1126 #9: the AI voice is spoken now (after the estimate and the cap, before the graph): each line becomes its
    // shot's own recording, so keyframes, clips, lip sync and the mix are made exactly as for a user's recording
    let voiced: ShotList = ok.has("noAiVoice") ? { ...plan, aiVoice: undefined } : plan;
    if (pendingLines(voiced).length) {
      const why = aiVoiceUnavailable(aiVoiceEnv());
      const { tts } = speechProviders(this.storage.storage);
      if (why || !tts) return this.ask(userId, sessionId, messages, aiVoiceQuestion(why ?? "no voice provider", false), "approve", "ready");
      try {
        voiced = (await renderAiVoice({ db: this.prisma.db as unknown as AssetDb, storage: this.storage.storage, tts }, plan, { userId })).plan;
      } catch (err) {
        if (err instanceof ElevenLabsPausedError) return this.ask(userId, sessionId, messages, money({ cap: "elevenlabs", estimateUsd: 0, capUsd: env.ELEVENLABS_MAX_USD }), "approve", "ready");
        return this.ask(userId, sessionId, messages, aiVoiceQuestion((err as Error).message.slice(0, 200), true), "approve", "ready");
      }
      await this.save(sessionId, { plan: voiced });
    }
    let result: Awaited<ReturnType<JobsService["generateProject"]>>;
    try {
      if (generated) {
        // follow-up plan on a film that was already generated: update the graph, regenerate only what is stale or new
        await this.prisma.db.$transaction(async (tx) => {
          await lockProject(tx, s.projectId);
          await this.quickstart.syncIn(tx, s.projectId, voiced);
          await recomputeStatuses(tx, s.projectId);
        });
      } else {
        await this.quickstart.approve(userId, s.projectId, voiced);
      }
      result = await this.jobs.generateProject(userId, s.projectId, `qs-${sessionId}-${randomUUID().slice(0, 6)}`, "images");
    } catch (err) {
      const c = capFromError(err);
      if (c) return this.ask(userId, sessionId, messages, money({ cap: c.cap, estimateUsd: c.totalUsd, capUsd: c.capUsd }), "approve", "ready");
      // the plan still breaks a rule the graph needs (after the repairs): fix it, never a dead end
      if (err instanceof UnprocessableEntityException) { const r = err.getResponse() as { message?: unknown }; return this.ask(userId, sessionId, messages, fixPlanQuestion(typeof r.message === "string" ? r.message : err.message), "approve", "ready"); }
      throw err;
    }
    messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: "Making the storyboard: one keyframe per shot. Approve or redo each one; videos start only when you press Animate." }, { id: msgId(), role: "assistant", kind: "progress", ts: now() });
    await this.save(sessionId, { messages, status: "generating" });
    return { ...(await this.get(userId, sessionId)), jobs: result.jobIds.length };
  }

  /**
   * Remake: new video takes from the SAME approved plan and images. Every shot video gets a new
   * seed (so new takes); references and keyframes that already passed are reused as they are
   * (same content hash -> never regenerated). Then the film is assembled again.
   */
  async remake(userId: string, sessionId: string) {
    const s = await this.own(userId, sessionId);
    if (s.status !== "done" && s.status !== "generating") throw new ConflictException("approve the plan first");
    if ((await this.prisma.db.job.count({ where: { projectId: s.projectId, status: { in: ["queued", "running", "waiting_quota"] } } })) > 0) {
      // Leftovers L3 (never reject): pressed while generating = queued, run when this take finishes (never a 409)
      const added = await this.prisma.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "QuickstartSession" WHERE id = ${sessionId} FOR UPDATE`;
        const cur = await tx.quickstartSession.findUniqueOrThrow({ where: { id: sessionId } });
        const list = cur.messages as unknown as ChatMessage[];
        if (list.some((m) => m.remake && m.queued)) return false; // one queued Remake is enough
        list.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: "Remake queued: new takes start when this take finishes.", remake: true, queued: true });
        await tx.quickstartSession.update({ where: { id: sessionId }, data: { messages: list as unknown as Prisma.InputJsonValue } });
        return true;
      });
      return { ...(await this.get(userId, sessionId)), jobs: 0, skipped: 0, queued: true, alreadyQueued: !added };
    }
    return this.startRemake(userId, sessionId);
  }

  /** New seeds on every shot video, then their jobs and the film's (references and keyframes are reused as they are). */
  private async startRemake(userId: string, sessionId: string) {
    const s = await this.own(userId, sessionId);
    const result = await this.prisma.db.$transaction(async (tx) => {
      await lockProject(tx, s.projectId);
      return this.jobs.remakeIn(tx, userId, s.projectId, `remake-${sessionId}-${randomUUID().slice(0, 6)}`); // the same path its price preview runs
    });
    const messages = s.messages as unknown as ChatMessage[];
    messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: "Making new takes from the same plan and images." });
    await this.save(sessionId, { messages, status: "generating" });
    return { ...(await this.get(userId, sessionId)), jobs: result.jobIds.length, skipped: result.skipped.length, queued: false };
  }

  private async hasGenerated(projectId: string) {
    return (await this.prisma.db.job.count({ where: { projectId } })) > 0;
  }

  /**
   * Approve's own price (price before spend): the plan applied to the graph and Approve's job selection (references +
   * keyframes, generateProject "images") run dry in a rolled-back transaction, so each job is priced by the same
   * estimate the budget gate uses; plus what Approve spends outside jobs (the AI voice's speech) and the face-model passes
   * on the keyframes. Nothing is saved, queued or held.
   */
  private async approveUsd(userId: string, projectId: string, plan: ShotList): Promise<number> {
    const batch = await this.jobs.previewIn(async (tx) => {
      await this.quickstart.syncIn(tx, projectId, plan);
      await recomputeStatuses(tx, projectId);
      return this.jobs.createJobsIn(tx, userId, projectId, `preview-approve-${randomUUID()}`, generateSelection("images"), undefined, { dry: true });
    });
    const extra = env.PROVIDER_MODE === "mock" ? 0 : aiVoiceTtsUsd(plan) + (await faceModelUsd(this.prisma.db, plan));
    return Math.round((actionPrice(batch).usd + extra) * 10_000) / 10_000;
  }

  /**
   * The real price of a follow-up plan: apply it to the graph in a transaction that is
   * rolled back, and count what would go stale or be new (hash-based reuse decides).
   */
  private async followUpEstimate(projectId: string, plan: ShotList): Promise<PlanEstimate> {
    let out: PlanEstimate | null = null;
    await this.prisma.db.$transaction(async (tx) => {
      await this.quickstart.syncIn(tx, projectId, plan);
      const { nodes } = await recomputeStatuses(tx, projectId);
      const todo = nodes.filter((n) => n.type !== "final_film" && ["idle", "stale", "failed"].includes(n.status));
      let usdSum = 0, credits = 0;
      for (const n of todo) { const e = await this.jobs.estimate(tx, n); usdSum += e.usd; credits += e.credits; }
      const live = todo.filter((n) => n.type === "shot_video" && n.modelId !== "still:ffmpeg"); // living stills take seconds
      const videos = live.length;
      const family = env.PROVIDER_MODE === "mock" || !live[0] ? "other" : familyOf(live[0].modelId);
      // Modal: one cold start + the idle minute after the last clip, on top of each clip's generation
      if (family === "modal") usdSum += MODAL_OVERHEAD_SEC[live[0]!.modelId.slice("modal:".length) as ModalVideoModel] * MODAL_CONTAINER_USD_PER_SEC;
      const eta = videos ? await etaMinutes(tx, family, videos) : { minutes: todo.length ? 1 : 0, basis: "default" as const, runs: 0 };
      out = { usd: Math.round(usdSum * 10_000) / 10_000, free: family !== "fal" && family !== "modal", ...eta, credits, regenerate: todo.length, reused: nodes.filter((n) => n.type !== "final_film").length - todo.length };
      throw ROLLBACK; // nothing is saved: this was only a preview
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
    return out!;
  }

  /** The final film as a download named after the film ("The Ascent.mp4"). */
  async download(userId: string, projectId: string) {
    const project = await this.prisma.db.project.findFirst({ where: { id: projectId, userId } });
    if (!project) throw new NotFoundException("project not found");
    // the last finished film, also while a Remake is rendering new takes
    const film = await this.prisma.db.node.findFirst({ where: { projectId, type: "final_film", outputKey: { not: null } } });
    if (!film?.outputKey) throw new NotFoundException("the film is not ready yet");
    const filename = filmFileName(project.title);
    return { url: await this.storage.storage.presignedUrl(film.outputKey, 600, { downloadName: filename }), filename };
  }

  /** Empty-state hero: published showcase films, then this user's own finished films (never placeholders). */
  async hero(userId: string) {
    const out: { title: string; url: string; poster?: string; aspect: string; projectId?: string }[] = [];
    const showcase = await this.prisma.db.showcaseFilm.findMany({ where: { status: "published" }, orderBy: [{ featured: "desc" }, { order: "asc" }], take: 5 });
    if (showcase.length) {
      const media = await this.prisma.db.mediaAsset.findMany({ where: { id: { in: showcase.flatMap((f) => [f.videoAssetId, f.posterAssetId]) } } });
      for (const f of showcase) {
        const v = media.find((m) => m.id === f.videoAssetId), p = media.find((m) => m.id === f.posterAssetId);
        const vk = v?.optimizedKey ?? v?.storageKey;
        if (vk) out.push({ title: f.title, url: await this.storage.storage.presignedUrl(vk, 3600), poster: p ? await this.storage.storage.presignedUrl(p.posterKey ?? p.storageKey, 3600) : undefined, aspect: "16:9" });
      }
    }
    const mine = await this.prisma.db.node.findMany({
      // real films only: never mock/test outputs (their shots were "generated" by the mock provider)
      where: { type: "final_film", status: "succeeded", outputKey: { not: null }, project: { userId, golden: false, nodes: { none: { type: "shot_video", modelId: { startsWith: "mock:" } } } } },
      orderBy: { updatedAt: "desc" }, take: 5 - out.length, include: { project: { select: { title: true, aspect: true } } },
    });
    for (const n of mine) out.push({ title: n.project.title, url: await this.storage.storage.presignedUrl(n.outputKey!, 3600), aspect: n.project.aspect, projectId: n.projectId });
    return out;
  }

  // ---------- planning ----------

  /** Gap #9: the project owner's brand kit, or null (no kit, a bad row, the table missing: never fails planning). */
  private async brandKitOf(projectId: string) {
    try {
      const owner = await this.prisma.db.project.findUnique({ where: { id: projectId }, select: { userId: true } });
      return owner ? kitFromRow(await this.prisma.db.brandKit.findUnique({ where: { userId: owner.userId } })) : null;
    } catch { return null; }
  }

  /** G (batch 2): notes on the places of the owner's last ~10 films (name + key specifics), newest first. */
  private async recentPlaces(projectId: string): Promise<string[]> {
    try {
      const owner = await this.prisma.db.project.findUnique({ where: { id: projectId }, select: { userId: true } });
      if (!owner) return [];
      const sessions = await this.prisma.db.quickstartSession.findMany({ where: { project: { userId: owner.userId }, projectId: { not: projectId } }, orderBy: { updatedAt: "desc" }, take: 20, select: { plan: true } });
      return pastPlaceNotes(sessions.map((x) => x.plan).filter(Boolean).slice(0, 10), 10);
    } catch { return []; } // a hint only: planning never fails for it
  }

  private async plan(sessionId: string, text: string, attachmentIds: string[]) {
    const s = await this.prisma.db.quickstartSession.findUniqueOrThrow({ where: { id: sessionId } });
    const projectId = s.projectId;
    // E1: "@maya drinks @northfield": the user's library items, bound by role and name; the planner reads names
    const mentioned = await this.mentionedItems(projectId, text);
    text = resolveMentions(text, mentioned);
    const messages = s.messages as unknown as ChatMessage[];
    const previous = s.plan ? (s.plan as unknown) : undefined; // may predate locked appearances; the planner adds them
    // steps that won't run are left out (no reference video; a follow-up has no story step)
    const hasVideo = !previous && !!(messages.find((m) => m.role === "user") as ChatMessage | undefined)?.referenceVideo;
    // Part 1 Creative Director: when the session asked for concepts, the first run stops after 3 concepts (the user
    // picks one); the run after the pick plans with the chosen concept as constraints
    const first = firstUser(messages);
    const offerCard = previous ? undefined : latestOffer(messages);
    const concept: Concept | undefined = offerCard?.offer?.chosen !== undefined ? offerCard.offer.concepts[offerCard.offer.chosen] : undefined;
    const wantConcepts = !previous && first?.concepts === true && !concept && !offerCard?.offer?.skipped;
    // ads gap #1: the creative director step (ad presets, or asked for); a revision keeps the plan's own creative
    const wantCreative = !previous && !wantConcepts && creativeOn({ workflow: first?.workflow, style: first?.style, adLook: first?.adLook, ...(typeof first?.creative === "boolean" ? { creative: first.creative } : {}) });
    const steps: StepState[] = AGENT_STEPS.filter((x) => wantConcepts ? x.id === "read" || x.id === "concept"
      : x.id !== "concept" && (x.id !== "creative" || wantCreative) && (x.id !== "video" || hasVideo) && (x.id !== "story" || !previous)).map((x) => ({ id: x.id, status: "pending" }));
    const card: ChatMessage = { id: msgId(), role: "assistant", kind: "steps", ts: now(), steps };
    messages.push(card);
    await this.save(sessionId, { messages, status: "planning" });
    if (this.pipeline && !previous && !concept) {
      await this.pipeline.startRun(projectId);
      await this.pipeline.record(projectId, "script", "succeeded", `${words(text)} words`);
    }

    const step = async <T>(id: AgentStepId, fn: () => Promise<{ value: T; note?: string }>): Promise<T> => {
      const st = steps.find((x) => x.id === id)!;
      st.status = "active";
      st.startedAt = now();
      await this.persistStep(sessionId, projectId, messages, st);
      try {
        const r = await fn();
        st.status = "done";
        st.endedAt = now();
        if (r.note) st.note = r.note;
        await this.persistStep(sessionId, projectId, messages, st);
        return r.value;
      } catch (err) {
        st.status = "error";
        st.endedAt = now();
        st.note = isResourceOutage(err) ? OUTAGE_NOTE : (err as Error).message.slice(0, 200);
        await this.persistStep(sessionId, projectId, messages, st);
        throw err;
      }
    };

    // the planner for this session: Claude when the first message asked for it (the A/B), else the default
    const plannerLlm = ((messages.find((m) => m.role === "user") as ChatMessage | undefined)?.planner === "claude" && this.llm.claude) || this.llm.client;
    const conceptMode = first?.inputKind === "script" ? "script" as const : "idea" as const;
    try {
      if (wantConcepts) {
        // the idea is always the first message; a later message (Regenerate's note, a follow-up) only steers
        const idea = first?.text ?? text;
        await step("read", async () => ({ value: null, note: `${words(idea)} words` }));
        const durationSec = conceptMode === "script" ? scriptedSeconds(parseScript(idea)) ?? s.durationSec : s.durationSec;
        const offer = await step("concept", async () => {
          const o = await developConcepts(plannerLlm, { text: idea, durationSec, mode: conceptMode, avoid: seenLoglines(messages.filter((m) => m.kind === "concepts").map((m) => m.offer)), note: text !== idea ? text : undefined, projectId });
          const best = o.scores.find((x) => x.index === o.selected);
          return { value: o, note: `${o.concepts.length} concepts · best: "${o.concepts[o.selected]!.title}"${best ? ` (${best.total}/40)` : " (not scored)"}` };
        });
        messages.push({ id: msgId(), role: "assistant", kind: "concepts", ts: now(), text: conceptMode === "script" ? "Three concept layers for your script (your words stay as written). Pick one, regenerate, or skip." : "Three concepts for your film. The judge's pick is marked; use it or another one, or regenerate.", offer });
        card.summary = `3 concepts · judge's pick: "${offer.concepts[offer.selected]!.title}"`;
        await this.save(sessionId, { messages, status: "concepts" });
        await this.emit({ type: "plan.ready", projectId, sessionId });
        return;
      }
      await step("read", async () => ({ value: null, note: `${words(text)} words` }));
      const references = await step("understand", async () => {
        const fromLibrary = new Set(mentioned.map((m) => m.assetId));
        const refs = [...mentionRefs(mentioned), ...(await this.classifyReferences(projectId, attachmentIds.filter((id) => !fromLibrary.has(id)), text))];
        return { value: refs, note: previous ? "revising the current plan" : refs.length ? refs.map((r) => `reference: ${r.role}`).join(", ") : undefined };
      });
      // R7: live shots at the video model's native clip length (5 s on Wan 2.2)
      const project = await this.prisma.db.project.findUnique({ where: { id: projectId }, select: { videoModelId: true } });
      const clipSec = nativeClipSec(videoModelFor(project?.videoModelId).modelId);
      // A2.5 reference video: wait for its analysis (it starts on upload), then copy its role
      const refVideo = previous ? undefined : (messages.find((m) => m.role === "user") as ChatMessage | undefined)?.referenceVideo;
      const video = refVideo ? await step("video", async () => { const v = await this.waitForAnalysis(refVideo.assetId); return { value: v, note: `${refVideo.role}: ${v.shots.length} shots in ${Math.round(v.durationSec)} s` }; }) : null;
      const structure = refVideo?.role === "structure" && video ? video : null;
      // Part C: Script mode PARSES the user's script (code, not an LLM): its scenes, places, order, durations and
      // own words are kept; the shot count is the script's (one per scene + one per cut it writes), never filler
      const inputKind = (messages.find((m) => m.role === "user") as { inputKind?: string } | undefined)?.inputKind === "script" ? "script" : "idea";
      // Part B: the planner style (calm wide: the fewest shots the clip length allows, each as long as it can be);
      // a revision keeps the plan's own style
      const style = (previous as ShotList | undefined)?.style ?? (messages.find((m) => m.role === "user") as ChatMessage | undefined)?.style;
      // WORKFLOWS_PLAN Phase 3: the preset the user picked (a revision keeps the plan's own); old sessions have none
      const workflow = (previous as ShotList | undefined)?.workflow ?? (messages.find((m) => m.role === "user") as ChatMessage | undefined)?.workflow;
      const styleBible = (messages.find((m) => m.role === "user") as ChatMessage | undefined)?.styleBible; // gap #7
      const adLook = style === "ad" ? ((previous as ShotList | undefined)?.adLook ?? (messages.find((m) => m.role === "user") as ChatMessage | undefined)?.adLook) : undefined;
      const scenes: ScriptScene[] = inputKind === "script" && !previous ? parseScript(text) : [];
      const filmSec = scriptedSeconds(scenes) ?? s.durationSec;
      // §4h-2 (M3): one recording per shot: the shot count and each length come from the recordings
      const inputs = (messages.find((m) => m.role === "user") as ChatMessage | undefined)?.inputs;
      const perShot = !previous && inputs?.audio?.mode === "per_shot" ? perShotDurations(inputs.audio.clips) : null;
      const shotRange = perShot ? { min: perShot.length, max: perShot.length } : scenes.length && !structure ? scriptShotRange(scenes) : structure
        ? (() => { const n = structureShotCount(structure.shots.length, s.durationSec, clipSec ?? 5); return { min: n, max: n }; })()
        : calmRange(shotCountRange(s.durationSec, clipSec), style, s.durationSec, clipSec);
      const refNotes = references.map((r: PlanRef) => r.item ? mentionNote(r.item) : r.role === "location" ? `The user's photo of the PLACE (it becomes the location; set the film in it${r.interior === false ? ", outdoors" : ""}): ${r.description}`
        : r.role === "style" ? `The user's photo for the COLOURS, LIGHT AND MOOD only: ${r.description}`
        : `The user's photo of a ${r.role === "character" ? "PERSON (their look becomes a character's appearance)" : "SUBJECT (an animal or object to appear in the film)"}: ${r.description}`);
      if (video && refVideo) refNotes.push(referenceVideoBrief(video, refVideo.role));
      // Round 2c: the user's answer for a script longer than the film (tighten / keep the length, best parts)
      const fit = previous ? undefined : scriptFitNote(first?.scriptFit, s.durationSec);
      if (fit) refNotes.push(fit);
      // screenwriter stage (ViMax Idea2Video / Script2Video): idea -> story -> script by scenes; a
      // pasted script is never rewritten (Part C: the screenwriter folded Lantern's 5 scenes into 1). Follow-ups
      // revise the plan directly.
      // Part 1: the chosen concept as constraints (Script mode: a layer for the planner only; the script is never rewritten)
      const brief = concept ? conceptBrief(concept, scenes.length ? "script" : "idea") : undefined;
      // ads gap #1: premise -> beats -> lines -> tagline / CTA, scored on ad formulas, before any shot (never fatal)
      const creative = previous ? (previous as ShotList | undefined)?.creative : wantCreative
        ? await step("creative", async () => { const c = await directCreative(plannerLlm, { text, durationSec: filmSec, aspect: s.aspect, projectId }); return { value: c, note: creativeNote(c) }; })
        : undefined;
      const creativeText = creative ? creativeBrief(creative) : undefined;
      // ads gaps #2/#3 + #8: scene blocking + coverage and planned in-picture text: asked for, the action preset, or an
      // ad with a creative (one set shot from many angles, signs that read)
      const blocking = first?.coverage === true || !!creative || workflowPresetFor({ workflow, style }).id === "action" || !!(previous as ShotList | undefined)?.blocking?.length;
      const screen = previous ? null : scenes.length ? await step("story", async () => ({
        value: { story: undefined, script: scenes.map((sc) => (sc.heading ? `${sc.heading}. ${sc.text}` : sc.text)) },
        note: `your script, word for word: ${scenes.length} scene${scenes.length > 1 ? "s" : ""}, ${new Set(scenes.map((sc) => sc.place).filter(Boolean)).size} places`,
      })) : await step("story", async () => {
        const requirement = screenwriterRequirement({ durationSec: s.durationSec, shots: shotRange });
        // a short idea gets a story first; a pasted script, or an idea that already is a full story
        // (FULL_STORY_WORDS+), goes straight to the script. The A2.5 rules apply to the shot list either way.
        const story = inputKind === "idea" && words(text) < FULL_STORY_WORDS
          ? (await plannerLlm.structured(StorySchema, { purpose: "story", system: DEVELOP_STORY_SYSTEM, prompt: developStoryPrompt(text, requirement, brief, creativeText), projectId })).value
          : undefined;
        const storyText = story ? `${story.title}\n${story.logline}\nSetting: ${story.setting}\nGoal: ${story.goal}\nCharacters: ${story.characters.map((c) => `${c.name} (${c.traits}; wants: ${c.motivation})`).join("; ") || "none"}\n\n${story.narrative}` : text;
        // the scene count scales with the film's length (a 60 s film may need more than 6 scenes)
        const script = (await plannerLlm.structured(ScriptSchema, { purpose: "script", system: WRITE_SCRIPT_SYSTEM, prompt: writeScriptPrompt(storyText, requirement, brief, creativeText), projectId, check: (v) => checkScript(v.scenes, s.durationSec) })).value.scenes;
        return { value: { story, script }, note: `${concept ? `concept "${concept.title}" · ` : ""}${story ? `"${story.title}" · ` : inputKind === "idea" ? "full story: no story step · " : ""}${script.length} scene${script.length > 1 ? "s" : ""}` };
      });
      // G: anti-repeat across films: the places of the owner's last films (new plans only)
      const avoidPlaces = previous ? [] : await this.recentPlaces(projectId);
      // WORKFLOWS_PLAN §4d (Phase 6c): a transition film into a place with no hand-written pack gets a generated one
      // (one cheap text call, cached on the plan; a revision keeps it). A failure is not fatal: the planner writes it.
      const placePack = workflowPresetFor({ workflow, style }).id !== "transition" ? undefined
        : (previous as ShotList | undefined)?.placePack ?? (findPlacePack(text) ? undefined : await plannerLlm.structured(PlacePackSchema, { purpose: "place_research", system: PLACE_RESEARCH_SYSTEM, prompt: placeResearchPrompt(text), projectId }).then((r) => r.value, (err: Error) => { Logger.warn(`place research failed (the planner writes the place itself): ${err.message.slice(0, 300)}`, "Chat"); return undefined; }));
      // Script mode: the script decides framing/camera; variety + world-swap camera rules never block a scripted plan
      const waive = (e: string[]) => (scenes.length ? scriptModeWaivers(e) : e);
      const { value: planned, repairs } = await step("plan", async () => {
        // the planner's own schema: without the fields code fills in (story, script, references), so it is
        // smaller for structured outputs; free-form camera words are normalised before validation
        const r = await plannerLlm.structured(ShotListPlannerSchema, {
          normalize: normalizeShotListJson,
          purpose: "shotlist",
          planMode: scenes.length ? "script" : "idea",
          system: SHOTLIST_SYSTEM,
          prompt: agentPlanPrompt({ ...(style ? { style } : {}), ...(adLook ? { adLook } : {}), ...(workflow ? { workflow } : {}), ...(placePack ? { placePack } : {}), text, durationSec: filmSec, aspect: s.aspect, references: refNotes, previousPlan: previous, clipSec, shots: shotRange, ...(brief ? { concept: brief } : {}), ...(creativeText ? { creative: creativeText } : {}), ...(styleBible ? { styleBlock: stylePlannerBlock(styleBible) } : {}), ...(blocking ? { blocking: true } : {}), ...(avoidPlaces.length ? { avoidPlaces } : {}), ...(scenes.length ? { scriptScenes: scenes } : screen ? { script: screen.script, storyLogline: screen.story?.logline } : {}) }),
          projectId,
          // lengths are assigned by code after this step: no total-duration check in the repair loop
          check: (l) => { const full = applyScript({ ...withSpec(ShotListSchema.parse(l), style, previous, adLook, mentioned, workflow), ...(styleBible ? { styleBible } : {}) }, scenes); /* the script's own sizes/views/words are set by code, never sent back to the LLM */ return waive([...checkShotList(normalizePlan(full), { story: !scenes.length, durations: false, locks: !scenes.length }), ...lengthCheck(full, s.durationSec, clipSec, shotRange),
            // Script mode: code copies the script's own words onto each shot (applyScript), so the story checks (beats,
            // "change") and the copy-the-user's-words checks don't apply; checkScriptFidelity guards the script instead
            ...(scenes.length ? [] : planTextChecks(full, text)), ...checkContinuity(full), ...checkEyeLines(full, text), ...checkEmptyPublicPlaces(full, text), ...checkSurreal(full, concept), ...checkPlaceFingerprints(full), ...scriptCheck(scenes, full)]); },
          maxRepairs: 4,
          lenient: true,
        });
        // the full plan (code-set fields get their defaults; code fills them in next)
        const full = { ...r, value: normalizePlan({ ...withSpec(ShotListSchema.parse(r.value), style, previous, adLook, mentioned, workflow), ...(styleBible ? { styleBible } : {}) }) };
        return { value: full, note: `${full.value.characters.length} characters · ${full.value.locations.length} locations · ${full.value.shots.length} shots` };
      });
      // code, not the LLM, assigns every length (R7), and wires the user's photos into the plan by role
      // Script mode: the script's own words, views, sizes and durations go onto its shots (code, after the repair loop)
      // the concept stays on the plan (a revision keeps the one it had)
      const keptConcept = concept ?? (previous as ShotList | undefined)?.concept;
      let timed = { ...applyScript(assignDurations(planned, filmSec, clipSec), scenes), ...(screen ? { ...(screen.story ? { story: screen.story } : {}), script: screen.script } : {}), ...(keptConcept ? { concept: keptConcept } : {}), ...(creative ? { creative } : {}) };
      if (video && refVideo && refVideo.role !== "world_a") timed = copyReferenceVideo(timed, video, refVideo.role, s.durationSec, clipSec ?? 5);
      // GAPS_1126 #1: a motion / structure reference also goes to Seedance reference-to-video shots as @Video (the segment
      // matching each shot); a revision keeps the one the plan had. "style" / "world_a" are never sent (falRefs.ts)
      if (video && (refVideo?.role === "motion" || refVideo?.role === "structure")) timed = { ...timed, refVideo: { assetId: refVideo.assetId, role: refVideo.role, segments: refVideoSegments([...timed.shots].sort((a, b) => a.order - b.order).map((x) => x.id), video.shots, video.durationSec) } };
      else if ((previous as ShotList | undefined)?.refVideo) timed = { ...timed, refVideo: (previous as ShotList).refVideo };
      // WORKFLOWS_PLAN §4e-2: the user's real world-A clip: its audio is the film's ONE voice track (laid by the editor)
      if (refVideo?.role === "world_a") timed = { ...timed, voiceTrack: { assetId: refVideo.assetId, source: "world_a" as const, offsetSec: 0 } };
      // WORKFLOWS_PLAN §4h (Phase 6d): world A IS the real clip: its first shot is the opening segment (cut at a scene cut
      // near the planned length; never generated, $0); the switch starts from reality
      if (refVideo?.role === "world_a" && video) timed = await realOpening(this.prisma, timed, refVideo.assetId, video);
      if (placePack) timed = { ...timed, placePack };
      // §4h (Phase 6d): the voice track from the user's recording (M4); per-shot recordings set every shot's length (M3)
      if (inputs?.audio?.mode === "continuous" && !timed.voiceTrack) timed = { ...timed, voiceTrack: { assetId: inputs.audio.assetId, source: "audio" as const, offsetSec: 0 } };
      if (perShot && perShot.length === timed.shots.length) { const order = [...timed.shots].sort((a, b) => a.order - b.order).map((s) => s.id); timed = { ...timed, shots: timed.shots.map((s) => ({ ...s, durationSec: perShot[order.indexOf(s.id)]!.durationSec })) }; }
      // lip-sync stream: each shot speaks its own recording (a recording split over two angles runs on across the cut)
      if (perShot && perShot.length === timed.shots.length && inputs?.audio?.mode === "per_shot") timed = attachPerShotSpeech(timed, inputs.audio.clips, perShot);
      // ads gap #9: brand films (ad-brand, or a visual-metaphor creative) whose user text names features get their motion
      // graphics from code (headline after the hook, a feature card, a logo sting with a brand kit); other films: none
      if (workflow === "ad-brand" || timed.creative?.formula === "visual_metaphor") {
        const graphics = graphicsFor({ ...timed, workflow: workflow ?? null }, timed.creative, await this.brandKitOf(projectId), [sessionUserText(messages), text].join("\n"));
        if (graphics.length) timed = { ...timed, graphics };
      }
      // a follow-up without new photos keeps the photos (and their roles) the plan already had
      Object.assign(planned, references.length ? attachReferences(timed, references) : { ...timed, references: (previous as ShotList | undefined)?.references ?? [] });
      let planProblems: string[] = [];
      await step("check", async () => {
        const problems = waive([...checkShotList(planned, { story: !scenes.length, locks: !scenes.length }), ...lengthCheck(planned, s.durationSec, clipSec, shotRange), ...(scenes.length ? [] : planTextChecks(planned, text)), ...checkContinuity(planned), ...checkEyeLines(planned, text), ...scriptCheck(scenes, planned, { durations: true })]);
        // Round 2c: still failing after the repairs = marked on the plan card ([Fix it] [Keep it]), never a failed session
        if (problems.length) { planProblems = problems.slice(0, 5); return { value: null, note: `${problems.length} problem${problems.length > 1 ? "s" : ""} left: marked on the plan` }; }
        // no filler: a script shorter than the length picked keeps its own shots (holds run to the clip length)
        const total = planned.shots.reduce((t, x) => t + x.durationSec, 0);
        if (scenes.length && total < s.durationSec) return { value: null, note: `your script fills ${total}s of the ${s.durationSec}s picked: no filler shots added${repairs ? ` · fixed ${repairs} issue${repairs > 1 ? "s" : ""}` : ""}` };
        return { value: null, note: repairs ? `Fixed ${repairs} issue${repairs > 1 ? "s" : ""}` : "schema and references valid" };
      });
      // ViMax per-shot reference selector: which portrait view (front / side / back) of each person and
      // which place each keyframe uses, and why (kept on the plan; the ledger shows the reason)
      await step("refs", async () => {
        const ids = identityIds(planned);
        const people = planned.characters.filter((c) => ids.has(c.id));
        const refs: { kind: "view" | "location"; id: string; view?: "front" | "side" | "back"; text: string }[] = [
          ...people.flatMap((c) => (["front", "side", "back"] as const).map((view) => ({ kind: "view" as const, id: c.id, view, text: `A full-body ${view}-view portrait of ${c.name}${view === "back" ? " (seen from behind: hair and clothes only)" : ""}.` }))),
          ...planned.locations.map((l) => ({ kind: "location" as const, id: l.id, text: `The location image of ${l.name}: ${l.description}` })),
        ];
        if (!people.length) return { value: null, note: "no recurring people: places only" };
        const picked = await plannerLlm.structured(RefSelectionSchema, { purpose: "refselect", planMode: scenes.length ? "script" : "idea", system: REF_SELECT_SYSTEM, prompt: refSelectPrompt({ refs: refs.map((r) => r.text), shots: planned.shots.map((x) => ({ id: x.id, firstFrame: x.firstFrame })) }), projectId }).then((r) => r.value).catch(() => ({ shots: [] }));
        let chosen = 0;
        for (const shot of planned.shots) {
          const answer = picked.shots.find((x) => x.shotId === shot.id);
          const views: { characterId: string; view: "front" | "side" | "back" }[] = [];
          for (const i of answer?.images ?? []) {
            const r = refs[i];
            // a portrait of someone who is in this shot, one view per person
            if (r?.kind === "view" && shot.characterIds.includes(r.id) && !views.some((v) => v.characterId === r.id)) views.push({ characterId: r.id, view: r.view! });
          }
          // a person the selector skipped gets the view their facing calls for
          for (const c of shot.characterIds) if (ids.has(c) && !views.some((v) => v.characterId === c)) views.push({ characterId: c, view: shot.facing === "away" ? "back" : shot.facing === "side" ? "side" : "front" });
          const location = !!shot.locationId && (answer ? answer.images.some((i) => refs[i]?.kind === "location" && refs[i]!.id === shot.locationId) : true);
          shot.refs = { views, location, reason: answer?.reason ?? `by facing (${shot.facing}): the selector gave no answer for this shot` };
          if (answer) chosen++;
        }
        return { value: null, note: `${chosen}/${planned.shots.length} shots chosen by the selector` };
      });
      // GAPS_1126 #5 / #9: the voice. A voice track (or per-shot recordings) -> timed lines from Scribe (cached by content
      // hash; no key = no transcript, as before). A script-only film with inputs -> plan.aiVoice: who says which line in
      // which voice (rendered at approve, never here). Neither ever fails the plan: the reason goes on the estimate note.
      const voiceNotes: string[] = [];
      {
        const owner = await this.prisma.db.project.findUniqueOrThrow({ where: { id: projectId }, select: { userId: true } });
        const speech = speechProviders(this.storage.storage);
        const hasRecording = !!planned.voiceTrack || planned.shots.some((x) => x.spec?.speech && !x.spec.speech.tts);
        if (hasRecording && speech.stt) {
          const t = await transcribePlanVoice({ db: this.prisma.db as unknown as AssetDb, storage: this.storage.storage, stt: speech.stt }, planned as ShotList, owner);
          Object.assign(planned, { ...(t.plan.dialogue ? { dialogue: t.plan.dialogue } : {}), shots: t.plan.shots });
          if (t.note) voiceNotes.push(t.note);
          else if (t.record.length) voiceNotes.push(`${t.record.reduce((n, r) => n + r.lines, 0)} spoken line(s) timed from your recording`);
        } else if (hasRecording) voiceNotes.push("lines not timed from your recording (speech-to-text needs ELEVENLABS_API_KEY)");
        const inputs = (messages.find((m) => m.role === "user") as ChatMessage | undefined)?.inputs;
        if (wantsAiVoice(inputs)) {
          const why = aiVoiceUnavailable(aiVoiceEnv());
          const av = why ? undefined : aiVoiceFor(planned as ShotList, inputs, stockVoices());
          if (why) voiceNotes.push(`your lines are not voiced: the AI voice ${why}`);
          else if (av) { Object.assign(planned, { aiVoice: av }); voiceNotes.push(`${av.lines.length} line(s) in an AI voice${av.skipped?.length ? ` (${av.skipped.length} not voiced)` : ""}`); }
          else if (!why) Object.assign(planned, { aiVoice: undefined });
        }
      }
      const estimate = await step("estimate", async () => {
        const credits = estimatePlanCredits(planned);
        return { value: credits, note: `~${credits} credits${voiceNotes.length ? ` · ${voiceNotes.join(" · ")}` : ""}` };
      });
      await step("save", async () => {
        for (const m of messages) if (m.kind === "plan") m.superseded = true;
        messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: previous ? "Here's the revised plan. Check the estimate and approve to generate." : "Your video is ready to review. Check the estimate and approve to generate." });
        const cardQuestions = [...plannerQuestions(planned.questions), placePhotoMismatch(text, references)].filter((q): q is PreflightQuestion => !!q);
        messages.push({ id: msgId(), role: "assistant", kind: "plan", ts: now(), plan: planned, estimate, ...(planProblems.length ? { problems: planProblems } : {}), ...(cardQuestions.length ? { questions: cardQuestions } : {}) });
        await this.prisma.db.project.update({ where: { id: projectId }, data: { title: planned.title } });
        return { value: null };
      });
      const secs = Math.max(1, Math.round((Date.parse(steps.at(-1)!.endedAt!) - Date.parse(steps[0]!.startedAt!)) / 1000));
      card.summary = `Planned in ${secs}s · ${planned.shots.length} shots`;
      await this.save(sessionId, { messages, plan: planned, status: "ready" });
      await this.pipeline?.record(projectId, "shotlist", "succeeded", `${planned.shots.length} shots`);
    } catch (err) {
      const reason = (err as Error).message;
      const outage = isResourceOutage(err);
      if (outage) Logger.warn(`planning stopped (resource outage): ${reason.slice(0, 400)}`, "Chat");
      if (outage) {
        messages.push({ id: msgId(), role: "assistant", kind: "text", ts: now(), text: OUTAGE_TEXT });
        await this.save(sessionId, { messages, status: previous ? "ready" : "failed" });
      } else {
        // Round 2c: never a dead end: [Try again] [Change my idea]
        messages.push(questionCard([planFailedQuestion(reason, text)], "approve", previous ? "ready" : "failed"));
        await this.save(sessionId, { messages, status: "needs_answer" });
      }
    }
    await this.emit({ type: "plan.ready", projectId, sessionId });
    // Round 2c: a message that came in while planning runs now
    await this.drain(sessionId).catch((err: Error) => Logger.warn(`queued message not started: ${err.message.slice(0, 200)}`, "Chat"));
  }

  /**
   * Each attached photo gets a ROLE (ROADMAP A2.4): the location plate, a person's or subject's
   * identity, or the colour/mood. The photo itself is then fed to the image model in that role;
   * the description only helps the planner write the shots.
   */
  /** E1: the library items a text mentions (@handle), the project owner's only, with ready photos. */
  private async mentionedItems(projectId: string, text: string): Promise<MentionedLibraryItem[]> {
    const handles = parseMentions(text);
    if (!handles.length) return [];
    const project = await this.prisma.db.project.findUnique({ where: { id: projectId }, select: { userId: true } });
    if (!project) return [];
    const items = await this.prisma.db.libraryItem.findMany({ where: { userId: project.userId, handle: { in: handles } } });
    const assets = new Map((await this.prisma.db.userAsset.findMany({ where: { userId: project.userId, id: { in: items.map((i) => i.assetId) }, status: "ready" } })).map((a) => [a.id, a]));
    return items.filter((i) => assets.has(i.assetId)).map((i) => ({ handle: i.handle, kind: i.kind as LibraryKind, name: i.name, description: i.description, labelText: i.labelText, assetId: i.assetId, assetKey: assets.get(i.assetId)!.storageKey }));
  }

  private async classifyReferences(projectId: string, ids: string[], idea: string): Promise<{ assetId: string; assetKey: string; role: "location" | "character" | "subject" | "style"; interior?: boolean; people?: number; description: string }[]> {
    if (!ids.length) return [];
    const assets = await this.prisma.db.userAsset.findMany({ where: { id: { in: ids }, status: "ready" } });
    const out = [];
    for (const a of assets) {
      const { value } = await this.llm.client.structured(z.object({
        role: z.enum(["location", "character", "subject", "style"]).default("character"),
        interior: z.boolean().optional(),
        people: z.number().int().min(0).max(20).optional(),
        description: z.string().min(3).max(400),
      }), {
        purpose: "reference",
        system: CLASSIFY_REFERENCE_SYSTEM,
        prompt: `The user's idea: ${idea.slice(0, 1500)}\n\nWhat is this reference image for?`,
        images: [{ mimeType: a.mimeType, data: await this.storage.storage.get(a.storageKey) }],
        projectId,
      });
      if (a.description !== value.description) await this.prisma.db.userAsset.update({ where: { id: a.id }, data: { description: value.description } });
      out.push({ assetId: a.id, assetKey: a.storageKey, role: value.role, interior: value.interior, people: value.people, description: value.description });
    }
    return out;
  }

  /** A2.5: a reference video's analysis (it runs in the background after upload; up to 5 min). */
  private async waitForAnalysis(assetId: string): Promise<ReferenceVideoAnalysis> {
    const t0 = Date.now();
    for (;;) {
      const a = await this.prisma.db.userAsset.findUnique({ where: { id: assetId } });
      if (a?.analysisStatus === "ready" && a.analysis) return a.analysis as unknown as ReferenceVideoAnalysis;
      if (!a || a.analysisStatus === "failed") throw new Error(`the reference video could not be analyzed${a?.description ? `: ${a.description}` : ""}`);
      if (Date.now() - t0 > 5 * 60_000) throw new Error("the reference video analysis took too long");
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  private async persistStep(sessionId: string, projectId: string, messages: ChatMessage[], st: StepState) {
    await this.save(sessionId, { messages });
    const def = AGENT_STEPS.find((x) => x.id === st.id)!;
    await this.emit({ type: "agent.step", projectId, sessionId, phase: def.phase, step: st.id, status: st.status === "error" ? "error" : st.status === "done" ? "done" : "active", startedAt: st.startedAt!, endedAt: st.endedAt, note: st.note });
  }

  private async save(sessionId: string, data: { messages?: ChatMessage[]; plan?: ShotList; status?: string }) {
    const write = (db: Prisma.TransactionClient, messages: ChatMessage[] | undefined) => db.quickstartSession.update({
      where: { id: sessionId },
      data: {
        ...(messages ? { messages: messages as unknown as Prisma.InputJsonValue } : {}),
        ...(data.plan ? { plan: data.plan as unknown as Prisma.InputJsonValue } : {}),
        ...(data.status ? { status: data.status } : {}),
      },
    });
    if (!data.messages) return write(this.prisma.db, undefined);
    // Round 2c: planning holds its own copy of the thread; a message queued (or a consent card added) meanwhile is kept.
    // Read + write under the session's row lock, so two writers never drop each other's queued message.
    return this.prisma.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "QuickstartSession" WHERE id = ${sessionId} FOR UPDATE`;
      const cur = await tx.quickstartSession.findUnique({ where: { id: sessionId }, select: { messages: true } });
      const have = new Set(data.messages!.map((m) => m.id));
      const extra = ((cur?.messages ?? []) as unknown as ChatMessage[]).filter((m) => !have.has(m.id) && (m.queued || (m.kind === "question" && m.stage === "message")));
      return write(tx, extra.length ? [...data.messages!, ...extra] : data.messages);
    });
  }

  private async emit(event: AgentEvent) {
    if (this.redis.status === "wait") await this.redis.connect();
    await this.redis.publish(projectChannel(event.projectId), JSON.stringify(event));
  }

  private async own(userId: string, sessionId: string) {
    const s = await this.prisma.db.quickstartSession.findFirst({ where: { id: sessionId, project: { userId } } });
    if (!s) throw new NotFoundException("session not found");
    return s;
  }
}

/** What the configured video provider really delivers, so the plan card can say so up front. */
export function outputLimits(videoModelId: string): OutputLimits {
  return {
    mode: env.PROVIDER_MODE,
    maxClipSec: videoModelId.startsWith("modal:") ? MODAL_MAX_CLIP_SEC : null,
    smokeClipSec: null,
    minClipSec: videoModelId.startsWith("fal:") ? 4 : 0, // Seedance clips are 4-15s
  };
}

type MentionedLibraryItem = MentionedItem & { assetId: string; assetKey: string };
type PlanRef = { assetId: string; assetKey: string; role: "location" | "character" | "subject" | "style"; interior?: boolean; people?: number; description: string; item?: MentionedItem };

/** E1: mentioned library items as references with known roles (no classifier call). */
export function mentionRefs(items: MentionedLibraryItem[]): PlanRef[] {
  return items.flatMap((i) => { const role = mentionRole(i.kind); return role ? [{ assetId: i.assetId, assetKey: i.assetKey, role, description: i.description || i.name, item: i }] : []; });
}

/** E5: the ad's brand kit from the mentioned library items (the first product photo, the first logo) + the plan's CTA. */
export function brandKit(items: MentionedLibraryItem[], endCardText?: string): ShotList["brand"] | undefined {
  const product = items.find((i) => i.kind === "product");
  const logo = items.find((i) => i.kind === "logo");
  if (!product && !logo) return undefined;
  return { ...(product ? { productKey: product.assetKey, productName: product.name } : {}), ...(logo ? { logoKey: logo.assetKey } : {}), ...(endCardText?.trim() ? { cta: endCardText.trim().slice(0, 80) } : {}) };
}

/**
 * The user's photos, by role, onto the plan. A mentioned library item binds to the character / subject with its name
 * (E1); an unnamed photo takes the first one not yet taken (before E1: always the first).
 */
export function attachReferences(plan: ShotList, refs: PlanRef[]): ShotList {
  const taken = new Set<string>();
  const target = (r: PlanRef) => {
    const id = r.role === "location" ? plan.locations[0]?.id : r.role === "character" ? bindByName(r.item?.name, plan.characters, taken) : r.role === "subject" ? bindByName(r.item?.name, plan.subjects, taken) : undefined;
    if (id && (r.role === "character" || r.role === "subject")) taken.add(id);
    return id;
  };
  // named references bind first, so an unnamed photo never takes a named item's character
  const ordered = [...refs.filter((r) => r.item), ...refs.filter((r) => !r.item)];
  const references = ordered.map((r) => { const t = target(r); return { assetId: r.assetId, assetKey: r.assetKey, role: r.role, description: r.description.slice(0, 400), ...(r.people ? { people: r.people } : {}), ...(t ? { targetId: t } : {}), ...(r.item ? { name: r.item.name, handle: r.item.handle, ...(r.item.labelText ? { labelText: r.item.labelText } : {}) } : {}) }; });
  const plate = refs.find((r) => r.role === "location" && r.interior !== undefined);
  const locations = plate && plan.locations[0] ? [{ ...plan.locations[0], interior: plate.interior }, ...plan.locations.slice(1)] : plan.locations;
  return { ...plan, references, locations };
}

/** Replayed fixtures (LLM_PROVIDER=fixture) are fixed 20s plans, so only real LLM plans are held to the chosen length. */
function lengthCheck(list: Parameters<typeof checkTargetLength>[0], target: number, clipSec?: number, range?: { min: number; max: number }): string[] {
  // a structure reference's shot count (shotRange) wins over the 3-5 s rule, as the prompt says
  return env.LLM_PROVIDER === "fixture" ? [] : checkTargetLength(list, target, clipSec, range);
}

/**
 * Part C Script mode fidelity (places, order, scenes, no filler, the script's views/sizes/durations). Replayed
 * fixtures are fixed plans: only one that numbers its shots by scene is held to the script.
 */
function scriptCheck(scenes: ScriptScene[], list: ShotList, opts: { durations?: boolean } = {}): string[] {
  if (!scenes.length || (env.LLM_PROVIDER === "fixture" && !list.shots.some((x) => x.scene))) return [];
  return checkScriptFidelity(scenes, list, opts);
}

/**
 * Part B: code sets the plan's style and its spec version (2 = prompts compiled from shot specs). A revision of an
 * older plan stays on the older prompts, so its nodes keep their hashes and nothing regenerates for this alone.
 */
function withSpec(list: ShotList, style: ShotList["style"], previous: unknown, adLook?: ShotList["adLook"], mentioned: MentionedLibraryItem[] = [], workflow?: WorkflowId): ShotList {
  const prev = previous as ShotList | undefined;
  const v2 = prev ? prev.specVersion === 2 : true;
  // the edit lock: a re-plan never changes what the user edited on a card (spec.userFields), it only fills the rest
  return { ...mergeUserEdits(prev, list), ...(v2 ? { specVersion: 2 as const } : {}), ...(style && style !== "default" ? { style } : {}), ...(style === "ad" && adLook ? { adLook } : {}), ...(workflow ? { workflow } : {}), ...(() => { const b = style === "ad" ? brandKit(mentioned, list.endCard?.text) ?? (prev?.brand ? { ...prev.brand, ...(list.endCard?.text ? { cta: list.endCard.text.slice(0, 80) } : {}) } : undefined) : undefined; return b ? { brand: b } : {}; })() };
}

/** The first world-A shot of a transition plan becomes the user's real opening segment (spec.realFootage). */
async function realOpening(prisma: PrismaService, plan: ShotList, assetId: string, video: { durationSec: number; shots: { durationSec: number }[] }): Promise<ShotList> {
  const w = worldsOf(plan);
  const first = w?.a[0];
  const asset = await prisma.db.userAsset.findUnique({ where: { id: assetId }, select: { storageKey: true } });
  if (!first || !asset) return plan;
  const seg = pickSegments({ durationSec: video.durationSec, sceneCuts: sceneCutsFromShots(video.shots), silences: [] }, { openingSec: Math.min(first.durationSec, video.durationSec) }).opening;
  if (!seg) return plan;
  const realFootage = { assetId, assetKey: asset.storageKey, inSec: seg.inSec, outSec: seg.outSec };
  return { ...plan, shots: plan.shots.map((s) => (s.id === first.id ? { ...s, durationSec: Math.max(1, Math.round(seg.outSec - seg.inSec)), spec: { ...s.spec, realFootage } } : s)) };
}

/** Calm wide (Part 2): 4-5 s holds, 6-7 shots per 30 s (calmWideShotRange); a script's own range still wins. */
function calmRange(r: { min: number; max: number }, style: string | undefined, targetSec?: number, clipSec?: number) {
  if (style !== "calm_wide") return r;
  return targetSec && clipSec ? calmWideShotRange(targetSec, clipSec) : { min: r.min, max: r.min };
}

/** What the planner LLM fills in: the shot list without the fields code sets afterwards. */
const ShotListPlannerSchema = ShotListSchema.omit({ story: true, script: true, concept: true, creative: true, references: true, specVersion: true, style: true, adLook: true, workflow: true, dialogue: true, voiceTrack: true, aiVoice: true, refVideo: true, placePack: true, brand: true, styleBible: true, graphics: true });

/** Checks against the user's own words: footwear only barefoot when asked, action verbs kept (supervisor review). */
function planTextChecks(list: ShotList, userText: string): string[] {
  return env.LLM_PROVIDER === "fixture" ? [] : [...checkFootwear(list, userText), ...checkActionLocks(list), ...checkDirections(list)];
}

/**
 * A2.5: apply a reference video's role in code after planning. STRUCTURE: shot lengths follow its
 * pacing curve and each shot takes the camera move of the reference shot at the same position;
 * MOTION: the camera moves only; STYLE: its look becomes style locks. The user's own camera words
 * (cameraMoveText) always win. Never people's likeness, logos or text (only numbers and moves).
 */
/** An idea this long already is a story: the screenwriter skips develop_story (saves a call). */
export const FULL_STORY_WORDS = 80;

export function copyReferenceVideo(list: ShotList, a: ReferenceVideoAnalysis, role: "structure" | "style" | "motion", targetSec: number, clipSec: number): ShotList {
  const shots = [...list.shots].sort((x, y) => x.order - y.order);
  const at = (i: number) => a.shots[Math.min(a.shots.length - 1, Math.floor((i * a.shots.length) / Math.max(1, shots.length)))]!;
  if (role === "style") {
    const look = a.look ? [`palette: ${a.look.palette}`, `light: ${a.look.light}`, `lens: ${a.look.lens}`] : [`palette: ${a.palette.join(", ")}`];
    return { ...list, locks: [...list.locks, ...look.map((text) => ({ kind: "style" as const, text: `reference video ${text}`.slice(0, 300) }))].slice(0, 12) };
  }
  const lens = role === "structure" ? durationsFromPacing(a.shots.map((s) => s.durationSec), targetSec, clipSec, shots.length) : [];
  const next = shots.map((s, i) => {
    const ref = at(i);
    const move = ref.cameraMove === "handheld" ? "handheld" : ref.cameraMove;
    return { ...s, ...(lens.length ? { durationSec: lens[i]! } : {}), ...(s.cameraMoveText ? {} : { cameraMove: move as ShotList["shots"][number]["cameraMove"] }) };
  });
  return { ...list, shots: list.shots.map((s) => next.find((x) => x.id === s.id)!) };
}


/** What a session is created from (SessionCreateBody, parsed) + the Round 2c answers. */
export type SessionInput = {
  text: string; aspect: string; durationSec: number; attachmentIds: string[]; videoModel?: string; inputKind?: "idea" | "script";
  referenceVideo?: { assetId: string; role: "structure" | "style" | "motion" | "world_a" }; planner?: "claude";
  style?: "default" | "calm_wide" | "social" | "ad" | "transition" | "action"; adLook?: ChatMessage["adLook"]; workflow?: WorkflowId; inputs?: FilmInputs;
  concepts?: boolean; fps?: 24 | 25 | 30; styleBible?: StyleBibleId; creative?: boolean; coverage?: boolean; acks?: string[]; scriptFit?: "tighten" | "best_parts";
  projectId?: string;
};

/** The preset's format rules applied (only once nothing is left to ask: a preflight question is never answered silently). */
export function formatted(input: SessionInput): SessionInput {
  // Part 8: the social format is vertical and at most 35 s, whatever the composer sent
  const body = withFormat(input);
  // a real video that opens the transition film = the world-A room clip (its audio is the voice track)
  if (body.inputs?.video && body.inputs.video.use !== "reference" && workflowPresetFor(body).id === "transition" && !body.referenceVideo) return { ...body, referenceVideo: { assetId: body.inputs.video.assetId, role: "world_a" } };
  return body;
}

/** The first message stores everything the session was created with (a reload rebuilds it; answers patch it). */
export function firstMessage(body: SessionInput): ChatMessage {
  return { id: msgId(), role: "user", kind: "text", ts: now(), text: body.text, attachments: body.attachmentIds.map((id) => ({ id })), ...(body.inputKind === "script" ? { inputKind: "script" as const } : {}), ...(body.referenceVideo ? { referenceVideo: body.referenceVideo } : {}), ...(body.planner ? { planner: body.planner } : {}), ...(body.style === "calm_wide" || body.style === "social" || body.style === "ad" || body.style === "transition" || body.style === "action" ? { style: body.style } : {}), ...(body.style === "ad" && body.adLook ? { adLook: body.adLook } : {}), ...(body.workflow ? { workflow: body.workflow } : {}), ...(body.inputs ? { inputs: body.inputs } : {}), ...(conceptsOn(body) ? { concepts: true as const } : {}), ...(body.fps === 25 || body.fps === 30 ? { fps: body.fps } : {}), ...(body.styleBible ? { styleBible: body.styleBible } : {}), ...(typeof body.creative === "boolean" ? { creative: body.creative } : {}), ...(body.coverage ? { coverage: true } : {}), ...(body.acks?.length ? { acks: body.acks } : {}), ...(body.scriptFit ? { scriptFit: body.scriptFit } : {}) };
}

/** The input back from a stored first message (to patch it with an answer). */
export function storedInput(first: ChatMessage, s: { aspect: string; durationSec: number }, videoModelId: string | null): SessionInput {
  return {
    text: first.text ?? "", aspect: s.aspect, durationSec: s.durationSec, attachmentIds: (first.attachments ?? []).map((a) => a.id), ...(videoModelId ? { videoModel: videoModelId } : {}),
    inputKind: first.inputKind === "script" ? "script" : "idea", concepts: first.concepts === true,
    ...(first.referenceVideo ? { referenceVideo: first.referenceVideo } : {}), ...(first.planner ? { planner: first.planner } : {}), ...(first.style ? { style: first.style } : {}), ...(first.adLook ? { adLook: first.adLook } : {}),
    ...(first.workflow ? { workflow: first.workflow } : {}), ...(first.inputs ? { inputs: first.inputs } : {}), ...(first.fps ? { fps: first.fps } : {}), ...(first.styleBible ? { styleBible: first.styleBible } : {}),
    ...(typeof first.creative === "boolean" ? { creative: first.creative } : {}), ...(first.coverage ? { coverage: true } : {}), ...(first.acks ? { acks: first.acks } : {}), ...(first.scriptFit ? { scriptFit: first.scriptFit } : {}),
  };
}

/** A "Before we start" / approve card in the thread. */
export function questionCard(questions: PreflightQuestion[], stage: NonNullable<ChatMessage["stage"]>, resume: string): ChatMessage {
  return { id: msgId(), role: "assistant", kind: "question", ts: now(), text: stage === "start" ? "Before we start" : undefined, questions, stage, resume };
}
