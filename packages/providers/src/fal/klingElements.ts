import { createHash } from "node:crypto";
import type { IdentityElementProvider } from "../identity/types";
import { PermanentError } from "../types";
import { pngSize } from "./png";
import type { FalAuth } from "./queue";
import { falUpload } from "./storage";

/**
 * Gap #14: Kling Elements on fal (docs/research/KLING_ELEMENTS.md, pages read 2026-11-26). fal's Kling 3 pro
 * image-to-video takes `elements` INLINE on each request (no element-creation endpoint on fal): an image element =
 * `frontal_image_url` + `reference_image_urls` (1-3), or a `video_url` (one per request). Referenced in the prompt as
 * @Element1, @Element2, ...
 */
export const KLING_ELEMENT_LIMITS = {
  /** frontal + 1-3 references (fal OpenAPI schema: "1-3 images supported. At least one image is required.") */
  minImages: 2,
  maxImages: 4,
  /** video element: 3.0-10.05 s, 720-2160 px, max 200 MB (fal schema) */
  videoSec: [3, 10.05] as [number, number],
  /** UNVERIFIED: fal states no cap for v3 image-to-video; WaveSpeed's Kling V3.0 Pro page says element_list "0 ~ 3 items" */
  maxPerRequest: 3,
  /** fal schema: "A request can only have one element with a video." */
  videosPerRequest: 1,
  /** fal schema, per image: min 300 x 300 px, aspect 0.40-2.50, max 50 MB */
  minPx: 300,
  minAspect: 0.4,
  maxAspect: 2.5,
  maxImageBytes: 50 * 1024 * 1024,
  maxVideoBytes: 200 * 1024 * 1024,
} as const;
export const KLING_MAX_ELEMENTS = KLING_ELEMENT_LIMITS.maxPerRequest;

/** UNVERIFIED: fal's v3 page names no element surcharge (the clip is billed per second as before); uploads taken as $0. */
export const KLING_ELEMENT_USD = 0;

/** One element as fal's Kling 3 request takes it. */
export interface KlingElementInput { frontal_image_url?: string; reference_image_urls?: string[]; video_url?: string }

/** One element on a shot: who it is (for the prompt line) and the inline request part. */
export interface ShotElement { name: string; request: KlingElementInput }

export type ElementUploader = (bytes: Buffer, contentType: string, fileName: string) => Promise<string>;

/** Checks one image against fal's stated limits (PNG dimensions read from the header; other formats: size only). */
export function elementImageProblem(img: Buffer): string | undefined {
  if (img.length > KLING_ELEMENT_LIMITS.maxImageBytes) return "over fal's 50 MB per image";
  const s = pngSize(img);
  if (!s) return undefined;
  if (s.width < KLING_ELEMENT_LIMITS.minPx || s.height < KLING_ELEMENT_LIMITS.minPx) return `under fal's ${KLING_ELEMENT_LIMITS.minPx} px minimum (${s.width}x${s.height})`;
  const a = s.width / s.height;
  if (a < KLING_ELEMENT_LIMITS.minAspect || a > KLING_ELEMENT_LIMITS.maxAspect) return `aspect ${a.toFixed(2)} outside fal's 0.40-2.50`;
  return undefined;
}

/**
 * `IdentityElementProvider` for fal Kling: "create" = upload the actor's photos (frontal first) to fal storage and return
 * the inline element. `elementId` is our own stable id (a hash of the uploaded links), never sent to fal. $0 (no charge
 * stated). Throws PermanentError on photos outside fal's limits (the caller then goes on without the element).
 */
export class FalKlingElements implements IdentityElementProvider {
  readonly id = "fal:kling-elements";
  readonly limits = { minImages: KLING_ELEMENT_LIMITS.minImages, maxImages: KLING_ELEMENT_LIMITS.maxImages, videoSec: KLING_ELEMENT_LIMITS.videoSec, maxPerRequest: KLING_ELEMENT_LIMITS.maxPerRequest };
  private readonly upload: ElementUploader;

  constructor(auth: FalAuth, upload?: ElementUploader) {
    this.upload = upload ?? ((b, t, n) => falUpload(auth, b, t, n));
  }

  async create(input: { name: string; images: Buffer[]; video?: Buffer }): Promise<{ elementId: string; costUsd: number; request: Record<string, unknown> }> {
    const slug = input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "element";
    if (input.video) {
      if (input.video.length > KLING_ELEMENT_LIMITS.maxVideoBytes) throw new PermanentError("Kling element video: over fal's 200 MB");
      const url = await this.upload(input.video, "video/mp4", `element-${slug}.mp4`);
      return { elementId: elementIdOf([url]), costUsd: KLING_ELEMENT_USD, request: { video_url: url } };
    }
    const n = input.images.length;
    if (n < this.limits.minImages || n > this.limits.maxImages) throw new PermanentError(`Kling element: ${this.limits.minImages}-${this.limits.maxImages} images (a frontal + 1-3 references), got ${n}`);
    input.images.forEach((img, i) => {
      const p = elementImageProblem(img);
      if (p) throw new PermanentError(`Kling element photo ${i + 1}: ${p}`);
    });
    const urls: string[] = [];
    for (const [i, img] of input.images.entries()) urls.push(await this.upload(img, pngSize(img) ? "image/png" : "image/jpeg", `element-${slug}-${i === 0 ? "front" : `ref-${i}`}.${pngSize(img) ? "png" : "jpg"}`));
    return { elementId: elementIdOf(urls), costUsd: KLING_ELEMENT_USD, request: { frontal_image_url: urls[0], reference_image_urls: urls.slice(1) } };
  }
}

const elementIdOf = (urls: string[]) => `fal-inline-${createHash("sha256").update(urls.join("\n")).digest("hex").slice(0, 16)}`;

/**
 * The elements one Kling request carries: at most KLING_MAX_ELEMENTS, at most one video element, in the given order
 * (the caller puts the shot's main people first). Returns what is sent and what was left out (with why).
 */
export function pickElements<T extends ShotElement>(elements: T[], max: number = KLING_MAX_ELEMENTS): { sent: T[]; left: { name: string; reason: string }[] } {
  const sent: T[] = [];
  const left: { name: string; reason: string }[] = [];
  let videos = 0;
  for (const e of elements) {
    const isVideo = !!e.request.video_url;
    if (!isVideo && !(e.request.frontal_image_url && e.request.reference_image_urls?.length)) { left.push({ name: e.name, reason: "no frontal + reference images" }); continue; }
    if (isVideo && videos >= KLING_ELEMENT_LIMITS.videosPerRequest) { left.push({ name: e.name, reason: "only one video element per request (fal)" }); continue; }
    if (sent.length >= max) { left.push({ name: e.name, reason: `over ${max} elements per request` }); continue; }
    if (isVideo) videos++;
    sent.push(e);
  }
  return { sent, left };
}

/** The prompt sentence that binds each element to its name ("@Element1 is Mira. @Element2 is Joe."). */
export function elementPromptLine(names: string[]): string {
  return names.map((n, i) => `@Element${i + 1} is ${n || `person ${i + 1}`}.`).join(" ");
}
