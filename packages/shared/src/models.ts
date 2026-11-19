/**
 * Model registry, minimal version (QUICKSTART_MASTERPLAN §5.2; Q3 Settings reads it).
 * Speed/quality/cost hints and the licence. `defaultable: false` = never picked automatically.
 */
export interface ImageModelInfo {
  id: string; // adapter id
  provider: "cloudflare" | "openai" | "mock";
  label: string;
  quality: "basic" | "good" | "high";
  speed: "fast" | "medium" | "slow";
  costNote: string;
  licence: { name: string; commercial: boolean; note?: string };
  defaultable: boolean;
}

export const IMAGE_MODELS: ImageModelInfo[] = [
  {
    id: "cf:@cf/black-forest-labs/flux-2-klein-4b", provider: "cloudflare", label: "FLUX.2 klein 4B", quality: "basic", speed: "fast",
    costNote: "~115 neurons per 1024px keyframe (~85/day on the free 10k)",
    licence: { name: "Apache-2.0 (open weights)", commercial: true }, defaultable: true,
  },
  {
    id: "cf:@cf/black-forest-labs/flux-2-klein-9b", provider: "cloudflare", label: "FLUX.2 klein 9B", quality: "good", speed: "medium",
    costNote: "~1,400 neurons per keyframe (~7/day on the free 10k)",
    licence: { name: "non-commercial licence", commercial: false, note: "BFL non-commercial licence for the open weights; check Cloudflare's and BFL's terms before offering it to paying users. Local/dev only." },
    defaultable: false,
  },
  {
    id: "cf:@cf/black-forest-labs/flux-2-dev", provider: "cloudflare", label: "FLUX.2 dev", quality: "high", speed: "slow",
    costNote: "billed per step: ~25 steps x ~190 neurons per keyframe (a few per day on the free 10k)",
    licence: { name: "non-commercial licence", commercial: false, note: "FLUX.2 [dev] open weights are non-commercial; check Cloudflare's and BFL's terms. Local/dev only." },
    defaultable: false,
  },
  {
    id: "openai:gpt-image-2", provider: "openai", label: "gpt-image-2", quality: "high", speed: "medium",
    costNote: "~$0.05-0.08 per image (medium)", licence: { name: "OpenAI terms", commercial: true }, defaultable: true,
  },
];

export const imageModel = (id: string) => IMAGE_MODELS.find((m) => m.id === id);
