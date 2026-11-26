/** Fakes for the identity interfaces (tests, $0): deterministic scores, no model, no network. */
import type { FaceRefineProvider, IdentityElementProvider, IdentityScoreProvider } from "./types";

/** Scores from a queue (one per call), else a fixed score; records every call. */
export class FakeIdentityScore implements IdentityScoreProvider {
  readonly id = "fake:identity";
  readonly calls: { references: number }[] = [];
  constructor(private readonly scores: { faceFound: boolean; similarity: number }[] = [], private readonly fallback = { faceFound: true, similarity: 0.9 }) {}
  async score(input: { frame: Buffer; references: Buffer[] }) {
    this.calls.push({ references: input.references.length });
    return { ...(this.scores.shift() ?? this.fallback), costUsd: 0 };
  }
}

/** Returns the frame unchanged (the "refined" frame). */
export class FakeFaceRefine implements FaceRefineProvider {
  readonly id = "fake:face-refine";
  calls = 0;
  async refine(input: { frame: Buffer }) { this.calls++; return { frame: input.frame, costUsd: 0 }; }
}

/** Hands out element ids; checks the image count like a vendor would; records every create. */
export class FakeIdentityElement implements IdentityElementProvider {
  readonly id = "fake:identity-element";
  readonly limits = { minImages: 2, maxImages: 4, videoSec: [3, 8] as [number, number], maxPerRequest: 3 };
  readonly calls: { name: string; images: number }[] = [];
  async create(input: { name: string; images: Buffer[] }) {
    if (input.images.length < this.limits.minImages || input.images.length > this.limits.maxImages) throw new Error(`fake element: ${this.limits.minImages}-${this.limits.maxImages} images, got ${input.images.length}`);
    this.calls.push({ name: input.name, images: input.images.length });
    const slug = input.name.toLowerCase().replace(/\W+/g, "-");
    return { elementId: `fake-element-${slug}`, costUsd: 0, request: { frontal_image_url: `https://fake.fal/${slug}/front.png`, reference_image_urls: input.images.slice(1).map((_, i) => `https://fake.fal/${slug}/ref-${i + 1}.png`) } };
  }
}
