/**
 * WORKFLOWS_PLAN §4g / §4j (Phase 6c): identity providers, vendor-neutral. Candidates from the competitor brief
 * (2026-11-25, vendor pages, NOT verified): Kling Elements (2-4 reference images or a 3-8 s video -> a reusable element
 * id; ~$0.01 per image element on one aggregator), Higgsfield Soul ID (20+ photos, no API documented). Our gates stay on
 * top of any of them. Only fakes exist until a licence check + the owner's yes.
 */

/** A face-similarity score of one frame against the actor's references (cosine similarity, 0..1). */
export interface IdentityScoreProvider {
  readonly id: string;
  score(input: { frame: Buffer; references: Buffer[] }): Promise<{ faceFound: boolean; similarity: number; faceBox?: { x: number; y: number; w: number; h: number }; costUsd?: number }>;
}

/**
 * The consented face-refine pass (§4g-3): the user's OWN reference face onto their own generated body, only with
 * consent, logged on the asset, C2PA "AI-generated" on the output.
 */
export interface FaceRefineProvider {
  readonly id: string;
  refine(input: { frame: Buffer; references: Buffer[]; faceBox?: { x: number; y: number; w: number; h: number } }): Promise<{ frame: Buffer; costUsd?: number }>;
}

/** A trained / multi-reference identity at a vendor (an element id), reused across shots. Provider-scoped, not portable. */
export interface IdentityElementProvider {
  readonly id: string;
  /**
   * limits the vendor states: images per element (the first image is the frontal / main view), the video length it takes,
   * and how many elements one generation request may carry (`maxPerRequest`)
   */
  readonly limits: { minImages: number; maxImages: number; videoSec?: [number, number]; maxPerRequest?: number };
  /**
   * `elementId` names the element (a vendor id, or our own stable id when the vendor takes elements inline);
   * `request` = what goes into a generation request for this element when the vendor takes it inline (fal Kling:
   * frontal_image_url + reference_image_urls); undefined = refer to it by elementId.
   */
  create(input: { name: string; images: Buffer[]; video?: Buffer }): Promise<{ elementId: string; costUsd?: number; request?: Record<string, unknown> }>;
}
