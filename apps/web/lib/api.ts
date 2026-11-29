import type { BrandKit, FilmInputs, PerformanceClip, PreflightQuestion, StyleBibleId, WorkflowId } from "@frameloop/shared";
import type { ChatMessage, ClipTake, CostPreview,OutputLimits, VideoChoice, VideoChoiceStatus, PlanEstimate, CreateNodeInput, FixPreview, PublicPipelineEvent, RunReport, ShotList, StalePreview } from "@frameloop/shared";
import { precheckUpload } from "@frameloop/shared";
import type { ApiNode, ApiProject, ProjectSummary } from "./types";
import { mediaDuration } from "./mediaDuration";

export const API_URL = process.env.NEXT_PUBLIC_API_URL!;
export const API_TOKEN = process.env.NEXT_PUBLIC_DEV_API_TOKEN!;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Turn any API error body into one readable line. */
function errorText(body: any, status: number): string {
  if (body?.issues?.length) return body.issues.map((i: any) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; ");
  const m = body?.message;
  if (Array.isArray(m)) return m.join("; ");
  if (typeof m === "string") return m;
  if (typeof m?.message === "string") return m.message;
  return `request failed (${status})`;
}

async function request<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${API_TOKEN}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(errorText(data, res.status), res.status);
  return data as T;
}

const idem = () => ({ "Idempotency-Key": crypto.randomUUID() });

export const api = {
  listProjects: () => request<ProjectSummary[]>("GET", "/projects"),
  createProject: (title: string) => request<ProjectSummary>("POST", "/projects", { title }),
  getProject: (id: string) => request<ApiProject>("GET", `/projects/${id}`),
  addNode: (projectId: string, input: CreateNodeInput) => request<ApiNode>("POST", `/projects/${projectId}/nodes`, input),
  patchNode: (id: string, body: { params?: Record<string, unknown>; seed?: number }) =>
    request<StalePreview & { node: ApiNode }>("PATCH", `/nodes/${id}`, body),
  deleteNode: (id: string) => request<StalePreview>("DELETE", `/nodes/${id}`),
  addEdge: (fromNodeId: string, toNodeId: string) => request<{ edge: { id: string } } & StalePreview>("POST", "/edges", { fromNodeId, toNodeId }),
  deleteEdge: (id: string) => request<StalePreview>("DELETE", `/edges/${id}`),
  generateNode: (id: string) => request<{ jobId: string | null; reused: boolean }>("POST", `/nodes/${id}/generate`, undefined, idem()),
  recheckContinuity: (id: string) => request<{ jobId: string }>("POST", `/nodes/${id}/continuity`, undefined, idem()),
  generateProject: (id: string, scope: "stale" | "all") =>
    request<{ jobIds: string[]; skipped: { nodeId: string; reason: string }[]; estimatedCredits: number }>(
      "POST", `/projects/${id}/regenerate-stale?scope=${scope}`, undefined, idem(),
    ),
  quickstart: (projectId: string, script: string) =>
    request<{ shotList: ShotList; repairs: number }>("POST", `/projects/${projectId}/quickstart`, { script, fictional: true }),
  approveShotList: (projectId: string, shotList: ShotList) =>
    request<{ nodes: number; edges: number }>("POST", `/projects/${projectId}/quickstart/approve`, { shotList }),
  fixPreview: (projectId: string) => request<FixPreview>("POST", `/projects/${projectId}/fix-drifted`),
  fixConfirm: (projectId: string, shots: { keyframeNodeId: string; newPrompt: string }[]) =>
    request<{ jobIds: string[]; estimatedCredits: number }>("POST", `/projects/${projectId}/fix-drifted?confirm=true`, { shots }, idem()),
  report: (projectId: string) => request<RunReport>("GET", `/projects/${projectId}/report`),
  /** price before spend: each money button's price (Animate / Remake / Regenerate) and spend so far */
  costPreview: (projectId: string) => request<CostPreview>("GET", `/projects/${projectId}/cost-preview`),
  usage: () => request<{ providerMode: string; cloudflare: { neuronsToday: number; neuronBudget: number } }>("GET", "/usage"),
  pipeline: (projectId: string) => request<{ runId: string | null; events: PublicPipelineEvent[]; stats: null | { elapsedSec: number; retries: number; cloudflareImages: number; llmCalls: number; stages: Record<string, { first: string; last: string; count: number }> } }>("GET", `/projects/${projectId}/pipeline`),
  useCurrentModels: (projectId: string) => request<{ switched: number; staleNodeIds: string[]; estimatedCredits: number }>("POST", `/projects/${projectId}/use-current-models`),
  createSession: (b: { text: string; aspect: string; durationSec: number; attachmentIds: string[]; fictional: true; videoModel?: VideoChoice; inputKind?: "idea" | "script"; style?: "default" | "calm_wide" | "social" | "ad" | "transition" | "action"; adLook?: "ugc-phone" | "brand-overcast" | "brand-teal-orange" | "brand-practical-dusk"; concepts?: boolean; workflow?: WorkflowId; inputs?: FilmInputs; fps?: 24 | 25 | 30; styleBible?: StyleBibleId; referenceVideo?: { assetId: string; role: "structure" | "style" | "motion" | "world_a" }; acks?: string[]; scriptFit?: "tighten" | "best_parts"; projectId?: string }) => request<Session>("POST", "/quickstart/sessions", b),
  // Round 2c: the answer to a "Before we start" / approve question (the option is looked up on the server)
  answer: (id: string, questionId: string, option: number) => request<Session & { jobs?: number }>("POST", `/quickstart/sessions/${id}/answer`, { questionId, option }),
  // gap 3: which composer video models can run on this server (and why not)
  videoModels: () => request<{ choices: VideoChoiceStatus[] }>("GET", "/quickstart/video-models"),
  // GAPS_1126 #9 / #5: whether the AI voice (script-only films) and transcripts can run on this server (and why not)
  voiceOptions: () => request<{ aiVoice: { available: boolean; reason?: string }; transcripts: { available: boolean; reason?: string }; capUsd: number }>("GET", "/quickstart/voice-options"),
  session: (id: string) => request<Session>("GET", `/quickstart/sessions/${id}`),
  projectSession: (projectId: string) => request<Session>("GET", `/projects/${projectId}/quickstart/session`),
  sendMessage: (id: string, text: string, attachmentIds: string[]) => request<Session>("POST", `/quickstart/sessions/${id}/messages`, { text, attachmentIds }),
  // Part 1 Creative Director: "Use this one" / skip, and "Regenerate" on the concepts card
  chooseConcept: (id: string, pick: { index: number } | { skip: true }) => request<Session>("POST", `/quickstart/sessions/${id}/concept`, pick),
  regenerateConcepts: (id: string, note?: string) => request<Session>("POST", `/quickstart/sessions/${id}/concepts/regenerate`, note ? { note } : {}),
  editPlan: (id: string, plan: ShotList) => request<Session>("PUT", `/quickstart/sessions/${id}/plan`, { plan }),
  approveSession: (id: string) => request<Session & { jobs: number }>("POST", `/quickstart/sessions/${id}/approve`),
  remake: (id: string) => request<Session & { jobs: number; skipped: number; queued?: boolean }>("POST", `/quickstart/sessions/${id}/remake`, undefined, idem()),
  /** Part D storyboard: approve a keyframe (or a shot video for Re-render final) */
  setApproval: (nodeId: string, approved: boolean | null) => request<{ nodeId: string; approved: boolean | null; effective: boolean }>("PATCH", `/nodes/${nodeId}/approval`, { approved }),
  /** storyboard "Approve all": every keyframe with a current image, in one request (starts no video) */
  approveAllKeyframes: (projectId: string) => request<{ approved: string[]; skipped: string[] }>("POST", `/projects/${projectId}/keyframes/approve-all`),
  /** a new take of one keyframe only (its approval is cleared) */
  redoKeyframe: (nodeId: string) => request<{ jobIds: string[]; skipped: { nodeId: string; reason: string }[]; estimatedCredits: number }>("POST", `/nodes/${nodeId}/redo`, undefined, idem()),
  /** "Retake clip" (after the film exists): the shot video's takes, whether it can be retaken, the estimate */
  clipTakes: (nodeId: string) => request<{ nodeId: string; takes: ClipTake[]; canRetake: boolean; blocked: string | null; filmStale: boolean; estimate: { clipUsd: number; clipCredits: number } }>("GET", `/nodes/${nodeId}/takes`),
  /** a new take of one shot's video (new seed + optional note); the keyframe stays */
  retakeClip: (nodeId: string, note?: string) => request<{ jobIds: string[]; skipped: { nodeId: string; reason: string }[]; estimatedCredits: number }>("POST", `/nodes/${nodeId}/retake`, note ? { note } : {}, idem()),
  /** use this take: the film re-assembles + re-finishes with it */
  pickTake: (nodeId: string, jobId: string) => request<{ picked: string; jobIds: string[]; filmQueued: boolean }>("POST", `/nodes/${nodeId}/takes/${jobId}/pick`, undefined, idem()),
  /** "Animate approved shots": the only path to video */
  animate: (sessionId: string) => request<Session & { jobs: number; animated: number; filmQueued: boolean }>("POST", `/quickstart/sessions/${sessionId}/animate`, undefined, idem()),
  /** "Cancel film": stops every queued/running job of the film */
  cancelFilm: (sessionId: string) => request<Session & { cancelled: number; providerNotCancelled: string[] }>("POST", `/quickstart/sessions/${sessionId}/cancel`),
  filmDownload: (projectId: string) => request<{ url: string; filename: string }>("GET", `/projects/${projectId}/film/download`),
  hero: () => request<HeroFilm[]>("GET", "/quickstart/hero"),
  /**
   * Round 2c E: checked in the browser first (type, size, and the length from the file's own metadata); a too-long video
   * or recording asks `askTrim` for in / out (the server cuts it) instead of failing after the upload. Without a picker,
   * or when the user cancels it, the upload stops with a plain message (ApiError status 0 = cancelled).
   */
  uploadReference: async (file: File, askTrim?: (a: { name: string; durationSec: number; maxSec: number }) => Promise<{ inSec: number; outSec: number } | null>, part?: { inSec: number; outSec: number }): Promise<UploadDone> => {
    const pre = precheckUpload(file.type, file.size, await mediaDuration(file));
    if ("error" in pre) throw new ApiError(pre.error, 400);
    const trim = async (durationSec: number, maxSec: number) => {
      if (!askTrim) throw new ApiError(`${file.name} is longer than ${Math.round(maxSec / 60)} min: trim it first`, 400);
      const c = await askTrim({ name: file.name, durationSec, maxSec });
      if (!c) throw new ApiError("upload cancelled", 0);
      return c;
    };
    // `part`: the caller already picked in / out (an actor video is 3-8 s): the server cuts it on complete
    const cut = part ?? ("trim" in pre ? await trim(pre.trim.durationSec, pre.trim.maxSec) : undefined);
    const up = await request<{ id: string; uploadUrl: string; contentType: string }>("POST", "/assets/uploads", { filename: file.name, mimeType: file.type, sizeBytes: file.size });
    const put = await fetch(up.uploadUrl, { method: "PUT", headers: { "Content-Type": up.contentType }, body: file });
    if (!put.ok) throw new ApiError(`upload failed (${put.status})`, put.status);
    let r = await api.completeUpload(up.id, cut);
    // the browser could not read the length: the server measured it and asks for in / out
    while (r.needsTrim) {
      const c = await trim(r.durationSec, r.needsTrim.maxSec).catch(async (e) => { await api.deleteAsset(up.id).catch(() => undefined); throw e; });
      r = await api.completeUpload(up.id, c);
    }
    return r;
  },
  completeUpload: (id: string, cut?: { inSec: number; outSec: number }) => request<UploadDone | UploadNeedsTrim>("POST", `/assets/${id}/complete`, cut ?? undefined),
  /** A2.5: a reference video's analysis (shots, thumbnails, palette, look). */
  referenceAnalysis: (id: string) => request<RefVideoAnalysisView>("GET", `/assets/${id}/analysis`),
  consentAsset: (id: string) => request<{ id: string; consent: true }>("PATCH", `/assets/${id}/consent`),
  deleteAsset: (id: string) => request<{ id: string; removed: boolean }>("DELETE", `/assets/${id}`),
  assets: () => request<UserAssetView[]>("GET", "/assets"),
  // gap #20 (Leftovers L2): the card's "Use my performance" (availability; set / remove; the server checks consent + length)
  performanceOptions: () => request<PerformanceOptions>("GET", "/quickstart/performance-options"),
  setShotPerformance: (id: string, shotId: string, b: { assetId: string; inSec?: number; outSec?: number; part?: "face" | "body" }) => request<Session & { performance: (PerformanceClip & { shotId: string; on: boolean; usd: number }) | null }>("PUT", `/quickstart/sessions/${id}/shots/${shotId}/performance`, b),
  removeShotPerformance: (id: string, shotId: string) => request<Session>("DELETE", `/quickstart/sessions/${id}/shots/${shotId}/performance`),
  // E1 library: saved actors, products, places and looks, used in the composer as @handle
  library: () => request<LibraryItemView[]>("GET", "/library"),
  addLibraryItem: (b: { kind: LibraryKindView; handle: string; name: string; description?: string; labelText?: string; assetId: string; consent?: boolean }) => request<LibraryItemView>("POST", "/library", b),
  updateLibraryItem: (id: string, b: Partial<{ handle: string; name: string; description: string; labelText: string; consent: boolean }>) => request<LibraryItemView>("PATCH", `/library/${id}`, b),
  // WORKFLOWS_PLAN Phase 6c: an actor's extra reference photos (angle + expression)
  addActorPhoto: (id: string, b: { assetId: string; angle?: string; expression?: string; consent?: boolean }) => request<LibraryItemView>("POST", `/library/${id}/photos`, b),
  removeActorPhoto: (id: string, assetId: string) => request<LibraryItemView>("DELETE", `/library/${id}/photos/${assetId}`),
  // gap #14 (Leftovers L2): an actor's short video (3-8 s, only them) for the Kling video element
  addActorVideo: (id: string, b: { assetId: string; consent?: boolean; singlePerson: true }) => request<LibraryItemView>("POST", `/library/${id}/video`, b),
  removeActorVideo: (id: string) => request<LibraryItemView>("DELETE", `/library/${id}/video`),
  // trained face model per actor (2026-11-26): status + train (consent + the confirmed price)
  faceModel: (id: string) => request<FaceModelInfo>("GET", `/library/${id}/face-model`),
  trainFaceModel: (id: string, b: { consent: true; confirmUsd: number }) => request<{ model: FaceModelView }>("POST", `/library/${id}/face-model`, b),
  // gap #14: the user's brand kit (one per user); card = the colours the brand cards will use (contrast-checked)
  brandKit: () => request<BrandKitView>("GET", "/library/brand-kit"),
  saveBrandKit: (kit: BrandKitInput) => request<BrandKitView>("PUT", "/library/brand-kit", kit),
  removeLibraryItem: async (id: string) => { await fetch(`${API_URL}/library/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${API_TOKEN}` } }); },
  creditEntries: () => request<{ available: number; entries: { id: string; type: string; amount: number; createdAt: string; jobId: string | null }[] }>("GET", "/credits"),
  credits: () => request<{ available: number }>("GET", "/credits"),
  eventsUrl: (projectId: string) => `${API_URL}/projects/${projectId}/events?token=${encodeURIComponent(API_TOKEN)}`,
};

export type UserAssetView = { id: string; description: string; url: string; createdAt: string; kind?: string; consent?: boolean; durationSec?: number };
export type PerformanceOptions = { available: boolean; reason?: string; usdPerSec: number; minSec: number; maxSec: number };
export type UploadDone = { id: string; url: string; hasFace: boolean; kind?: "video" | "audio"; durationSec?: number; needsTrim?: undefined };
export type UploadNeedsTrim = { id: string; kind: "video" | "audio"; durationSec: number; needsTrim: { maxSec: number; note?: string } };
export interface Session { needsAnswer?: PreflightQuestion[]; id: string; projectId: string; status: "planning" | "concepts" | "ready" | "generating" | "done" | "failed" | "needs_answer"; aspect: string; durationSec: number; plan: ShotList | null; messages: ChatMessage[]; limits?: OutputLimits; estimate?: PlanEstimate | null; videoModel?: string; videoModelNote?: string }
export interface HeroFilm { title: string; url: string; poster?: string; aspect: string; projectId?: string }

export interface RefVideoAnalysisView {
  id: string; status: "analyzing" | "ready" | "failed"; error?: string; durationSec?: number;
  shots: { index: number; durationSec: number; cameraMove: string; size?: string; action?: string }[];
  thumbs: { index: number; url: string }[]; palette: string[]; look?: { palette: string; light: string; lens: string };
}

export type LibraryKindView = "actor" | "product" | "location" | "style" | "logo";
export interface LibraryItemView { video?: { assetId: string; durationSec: number; url: string | null; consent: boolean } | null; klingElement?: { photos: number; minPhotos: number; video: boolean; ready: boolean }; photos?: { assetId: string; angle: string; expression: string; url: string | null }[]; id: string; kind: LibraryKindView; handle: string; name: string; description: string; labelText: string | null; assetId: string; imageUrl: string | null; consent: boolean; hasFace: boolean | null }

/** Gap #14: the brand kit as the API returns it (kit null = none saved yet). */
export type BrandKitInput = Omit<BrandKit, "font" | "tagline"> & Partial<Pick<BrandKit, "font" | "tagline">>;
export interface BrandKitView { kit: BrandKit | null; card?: { bg: string; text: string; ratio: number; fromKit: boolean }; logoUrl?: string | null }

export type FaceModelView = { id: string; status: "training" | "ready" | "failed" | string; triggerWord: string; photos: number; costUsd: number; error: string | null; createdAt: string; updatedAt: string } | null;
export type FaceModelInfo = { model: FaceModelView; priceUsd: number; minPhotos: number; maxPhotos: number; guide: string; available: boolean };
