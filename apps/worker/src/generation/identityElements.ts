/**
 * Gap #14: recurring characters on Kling shots keep the same face with Kling Elements (docs/research/KLING_ELEMENTS.md).
 * A shot_video on Kling 3 (direct or the fal:mix value side) gets one element per person in the shot whose character
 * sheet comes from a Library actor with enough CONSENTED photos (the main photo as the frontal view + 1-3 more, other
 * angles first). fal takes elements inline, so "creating" one = uploading the photos to fal storage once; the element is
 * cached per actor per model in our own storage (`identity-elements/<user>/<actor>/<model>.json`, the links live only
 * there) and reused across films while the photo set is unchanged and the cache is younger than KLING_ELEMENT_TTL_H
 * (24 h default: fal's storage lifetime is UNVERIFIED). At most KLING_MAX_ELEMENTS per request, the shot's main people
 * first. Never refuses a film: no element (no actor, too few consented photos, an upload error) = today's request, with
 * the reason on the job record (`request.identity`). Off with KLING_ELEMENTS=0 or without FAL_KEY.
 * Coexists with the trained face model (FACE_MODEL=1): that refines keyframes; elements ride on Kling clips.
 * Leftovers L2: an actor with a short consented video (LibraryItem.photos entry kind "video", 3-8 s, only them) gets a
 * VIDEO element instead ({ video_url }, fal's documented shape), when the request still allows one (fal: "A request
 * can only have one element with a video"): the shot's first such person; later ones fall back to their photos.
 */
import { appendFalSpend, KLING_ELEMENT_USD, pickElements, type IdentityElementProvider, type ShotElement } from "@frameloop/providers";
import { ledgerPath } from "@frameloop/llm";
import { ActorPhotosSchema, actorVideoOf, type ActorAngle, type ResolvedSpec } from "@frameloop/shared";
import { probeVideo } from "../media/frames";
import { clampFps, cutFit, editSize, frameRate } from "./videoEditStep";
import type { Deps } from "../deps";

/** frontal + at least 1 reference (fal: "1-3 images supported. At least one image is required.") */
export const ELEMENT_MIN_PHOTOS = 2;
export const ELEMENT_MAX_PHOTOS = 4;

export const identityElementsOn = (env: Record<string, string | undefined>) => !!env.FAL_KEY && env.KLING_ELEMENTS !== "0";
export const elementTtlMs = (env: Record<string, string | undefined>) => {
  const h = Number(env.KLING_ELEMENT_TTL_H ?? 24);
  return (Number.isFinite(h) && h > 0 ? h : 24) * 3_600_000;
};

/** References "from different angles" first (fal's wording); extra front photos last. */
const ANGLE_RANK: Record<ActorAngle, number> = { three_quarter_left: 0, three_quarter_right: 1, profile_left: 2, profile_right: 3, front: 4 };

type ElementDeps = Pick<Deps, "prisma" | "storage" | "logger">;

export interface ActorPhotos { actorId: string; handle: string; name: string; photos: { assetId: string; storageKey: string; consentAt: Date }[]; video?: { assetId: string; storageKey: string; consentAt: Date } }

/**
 * The consented photos of the Library actor behind a character sheet's reference photo (owner-scoped). A string = why
 * there is no element.
 */
export async function actorElementPhotos(deps: Pick<Deps, "prisma">, ownerId: string, referenceAssetKey: string): Promise<ActorPhotos | string> {
  const main = await deps.prisma.userAsset.findFirst({ where: { userId: ownerId, storageKey: referenceAssetKey } });
  if (!main) return "the reference photo is not this film owner's upload";
  const item = await deps.prisma.libraryItem.findFirst({ where: { userId: ownerId, kind: "actor", assetId: main.id } });
  if (!item) return "not a Library actor";
  const extras = ActorPhotosSchema.safeParse(item.photos).data ?? [];
  const assets = extras.length ? await deps.prisma.userAsset.findMany({ where: { userId: ownerId, id: { in: extras.map((p) => p.assetId) } } }) : [];
  const usable = (a: { status: string; kind: string; consentAt: Date | null }) => a.status === "ready" && a.kind === "image" && !!a.consentAt;
  const ok = <A extends { status: string; kind: string; consentAt: Date | null }>(a: A | undefined): a is A => !!a && usable(a);
  if (!usable(main)) return main.consentAt ? "the main photo is not a ready image" : "the main photo has no recorded consent";
  const refs = [...extras]
    .sort((a, b) => ANGLE_RANK[a.angle] - ANGLE_RANK[b.angle])
    .map((p) => assets.find((a) => a.id === p.assetId))
    .filter(ok)
    .slice(0, ELEMENT_MAX_PHOTOS - 1);
  const photos = [main, ...refs].map((a) => ({ assetId: a.id, storageKey: a.storageKey, consentAt: a.consentAt! }));
  // Leftovers L2: the actor's short video (the owner's own ready video, consent recorded on it)
  const v = actorVideoOf(item.photos);
  const va = v ? await deps.prisma.userAsset.findFirst({ where: { userId: ownerId, id: v.assetId } }) : null;
  const video = va && va.status === "ready" && va.kind === "video" && va.consentAt ? { assetId: va.id, storageKey: va.storageKey, consentAt: va.consentAt } : undefined;
  if (photos.length < ELEMENT_MIN_PHOTOS && !video) return `needs ${ELEMENT_MIN_PHOTOS} consented photos (the main front photo + 1 more angle), has ${photos.length}`;
  return { actorId: item.id, handle: item.handle, name: item.name, photos, ...(video ? { video } : {}) };
}

/** What the cache file holds (our storage only; the links never go on a job record or a log). */
export interface CachedElement { version: 1; provider: string; model: string; actorId: string; elementId: string; request: Record<string, unknown>; photoAssetIds: string[]; consentAt: string[]; createdAt: string }

export const elementCacheKey = (ownerId: string, actorId: string, model: string, video = false) => `identity-elements/${ownerId}/${actorId}/${model.replace(/[^a-zA-Z0-9.-]+/g, "_")}${video ? ".video" : ""}.json`;

/** fal's video element window (KLING_ELEMENT_LIMITS / the research page): 720-2160 px each side, 24-60 fps, no sound needed. */
const ELEMENT_VIDEO = { minSidePx: 720, maxSidePx: 2160, minFps: 24, maxFps: 60 } as const;
/** The actor's video as fal's video element takes it: H.264 MP4, no sound, sized and at a frame rate inside the window. */
export async function fitElementVideo(src: Buffer): Promise<Buffer> {
  const p = await probeVideo(src);
  const size = editSize(p.width, p.height, ELEMENT_VIDEO);
  if (!size) throw new Error(`the actor's video (${p.width}x${p.height}) cannot fit fal's ${ELEMENT_VIDEO.minSidePx}-${ELEMENT_VIDEO.maxSidePx} px`);
  return cutFit(src, 0, p.duration, { ...size, fps: clampFps(await frameRate(src), ELEMENT_VIDEO.minFps, ELEMENT_VIDEO.maxFps) });
}

/** The actor's element for this model: from the cache when the photo set is the same and it is fresh, else created. */
export async function elementForActor(deps: ElementDeps, provider: IdentityElementProvider, args: { ownerId: string; model: string; actor: ActorPhotos; ttlMs: number; now?: number; useVideo?: boolean; fitVideo?: (src: Buffer) => Promise<Buffer> }): Promise<{ element: CachedElement; cached: boolean }> {
  const video = args.useVideo ? args.actor.video : undefined;
  if (args.useVideo && !video) throw new Error("the actor has no consented video");
  const key = elementCacheKey(args.ownerId, args.actor.actorId, args.model, !!video);
  // a video element is keyed by its video (one entry "video:<asset id>"), an image element by its photo set
  const ids = video ? [`video:${video.assetId}`] : args.actor.photos.map((p) => p.assetId);
  const now = args.now ?? Date.now();
  const hit = await deps.storage.get(key).then((b) => JSON.parse(b.toString("utf8")) as CachedElement, () => undefined);
  if (hit && hit.version === 1 && hit.provider === provider.id && hit.photoAssetIds.join() === ids.join() && now - Date.parse(hit.createdAt) < args.ttlMs) return { element: hit, cached: true };
  const made = video
    ? await provider.create({ name: args.actor.name, images: [], video: await (args.fitVideo ?? fitElementVideo)(await deps.storage.get(video.storageKey)) })
    : await provider.create({ name: args.actor.name, images: await Promise.all(args.actor.photos.map((p) => deps.storage.get(p.storageKey))) });
  if (!made.request) throw new Error(`${provider.id} returned no inline element (by-id elements are not wired)`);
  const element: CachedElement = { version: 1, provider: provider.id, model: args.model, actorId: args.actor.actorId, elementId: made.elementId, request: made.request, photoAssetIds: ids, consentAt: (video ? [video] : args.actor.photos).map((p) => p.consentAt.toISOString()), createdAt: new Date(now).toISOString() };
  await deps.storage.put(key, Buffer.from(JSON.stringify(element)), "application/json");
  try { appendFalSpend(ledgerPath(), { item: `kling element @${args.actor.handle} (${video ? "1 consented video" : `${ids.length} consented photos`} uploaded, ${made.elementId})`, costUsd: made.costUsd ?? KLING_ELEMENT_USD }); } catch (err) { deps.logger.warn({ err: (err as Error).message }, "fal ledger line not written"); }
  return { element, cached: false };
}

export interface ShotPerson { nodeId: string; name: string; characterId?: string; referenceAssetKey?: string }

/** The shot's people from its keyframe's character sheets (kind person), with their names and reference photos. */
export async function shotPeople(deps: Pick<Deps, "prisma">, parents: { id: string; type: string }[]): Promise<ShotPerson[]> {
  const keyframes = parents.filter((p) => p.type === "shot_keyframe");
  if (!keyframes.length) return [];
  const edges = await deps.prisma.edge.findMany({ where: { toNodeId: { in: keyframes.map((k) => k.id) } }, include: { from: true } });
  const seen = new Set<string>();
  const out: ShotPerson[] = [];
  for (const e of edges) {
    const n = e.from;
    const p = (n.params ?? {}) as { kind?: string; description?: string; referenceAssetKey?: string };
    if (n.type !== "character_sheet" || (p.kind ?? "person") !== "person" || seen.has(n.id)) continue;
    seen.add(n.id);
    out.push({ nodeId: n.id, name: String(p.description ?? "").split(":")[0]!.trim(), ...(n.planKey ? { characterId: n.planKey } : {}), ...(p.referenceAssetKey ? { referenceAssetKey: p.referenceAssetKey } : {}) });
  }
  return out;
}

/**
 * Main people first: the first named in the shot's action (start, then action), then the spec's wardrobe order (the
 * plan's character order for this shot), then the rest as found.
 */
export function rankPeople<T extends { name: string; characterId?: string }>(people: T[], spec?: Pick<ResolvedSpec, "actionStart" | "action" | "wardrobe">): T[] {
  const text = `${spec?.actionStart ?? ""} ${spec?.action ?? ""}`.toLowerCase();
  const wardrobe = (spec?.wardrobe ?? []).map((w) => w.characterId);
  const score = (p: T, i: number) => {
    const m = p.name ? new RegExp(`\\b${p.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).exec(text) : null;
    const at = m ? m.index : -1;
    const w = p.characterId ? wardrobe.indexOf(p.characterId) : -1;
    return [at >= 0 ? at : Number.MAX_SAFE_INTEGER, w >= 0 ? w : Number.MAX_SAFE_INTEGER, i] as const;
  };
  return people.map((p, i) => ({ p, s: score(p, i) })).sort((a, b) => a.s[0] - b.s[0] || a.s[1] - b.s[1] || a.s[2] - b.s[2]).map((x) => x.p);
}

/** What the job record says (`request.identity`): which identity path this clip used, by actor + photo ids, never links. */
export type IdentityRecord = {
  path: "kling_elements" | "references_only";
  provider?: string;
  elements: { name: string; actorId: string; handle: string; elementId: string; photoAssetIds: string[]; cached: boolean; costUsd: number; video?: boolean }[];
  notUsed: { name: string; reason: string }[];
  note?: string;
};

/** The elements for one Kling shot (params.klingElements) and the record. Never throws. */
export async function klingElementsForShot(deps: ElementDeps, provider: IdentityElementProvider, args: { projectId: string; parents: { id: string; type: string }[]; spec?: ResolvedSpec; model: string; env?: Record<string, string | undefined>; fitVideo?: (src: Buffer) => Promise<Buffer> }): Promise<{ elements: ShotElement[]; record: IdentityRecord }> {
  const env = args.env ?? process.env;
  const none = (note: string, notUsed: IdentityRecord["notUsed"] = []) => ({ elements: [], record: { path: "references_only" as const, elements: [], notUsed, note } });
  try {
    const owner = (await deps.prisma.project.findUnique({ where: { id: args.projectId }, select: { userId: true } }))?.userId;
    if (!owner) return none("no project owner");
    const people = rankPeople(await shotPeople(deps, args.parents), args.spec);
    if (!people.length) return none("no person in this shot");
    const made: (ShotElement & { rec: IdentityRecord["elements"][number] })[] = [];
    const notUsed: IdentityRecord["notUsed"] = [];
    const seen = new Set<string>();
    // fal: one video element per request; the provider must take videos (limits.videoSec)
    let videoFree = !!provider.limits.videoSec;
    for (const p of people) {
      if (!p.referenceAssetKey) { notUsed.push({ name: p.name, reason: "no reference photo (planned character)" }); continue; }
      if (seen.has(p.referenceAssetKey)) continue;
      seen.add(p.referenceAssetKey);
      // only as many as one request carries (main people first): later people are not uploaded at all
      if (made.length >= (provider.limits.maxPerRequest ?? Number.MAX_SAFE_INTEGER)) { notUsed.push({ name: p.name, reason: `over ${provider.limits.maxPerRequest} elements per request` }); continue; }
      const actor = await actorElementPhotos(deps, owner, p.referenceAssetKey);
      if (typeof actor === "string") { notUsed.push({ name: p.name, reason: actor }); continue; }
      const useVideo = !!actor.video && videoFree;
      if (!useVideo && actor.photos.length < ELEMENT_MIN_PHOTOS) { notUsed.push({ name: p.name, reason: `the shot's one video element is taken and only ${actor.photos.length} consented photo(s) (needs ${ELEMENT_MIN_PHOTOS})` }); continue; }
      try {
        const { element, cached } = await elementForActor(deps, provider, { ownerId: owner, model: args.model, actor, ttlMs: elementTtlMs(env), useVideo, ...(args.fitVideo ? { fitVideo: args.fitVideo } : {}) });
        if (useVideo) videoFree = false;
        const name = p.name || actor.name;
        made.push({ name, request: element.request, rec: { name, actorId: actor.actorId, handle: actor.handle, elementId: element.elementId, photoAssetIds: element.photoAssetIds, cached, costUsd: cached ? 0 : KLING_ELEMENT_USD, ...(useVideo ? { video: true } : {}) } });
      } catch (err) {
        notUsed.push({ name: p.name, reason: `element not made: ${(err as Error).message.slice(0, 160)}` });
      }
    }
    const pick = pickElements(made, provider.limits.maxPerRequest);
    const all = [...notUsed, ...pick.left];
    if (!pick.sent.length) return none("no element for this shot: today's request (keyframe + prompt)", all);
    return { elements: pick.sent.map(({ name, request }) => ({ name, request })), record: { path: "kling_elements", provider: provider.id, elements: pick.sent.map((e) => e.rec), notUsed: all } };
  } catch (err) {
    deps.logger.warn({ err: (err as Error).message }, "kling elements skipped");
    return none(`elements skipped: ${(err as Error).message.slice(0, 160)}`);
  }
}
