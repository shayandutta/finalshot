import { CloudflareImageAdapter, type CloudflareOptions } from "./cloudflare/cfImage";
import { KaggleVideoAdapter, type KaggleConfig } from "./kaggle/kaggleVideo";
import { MockImageAdapter } from "./mock/mockImage";
import { MockVideoAdapter } from "./mock/mockVideo";
import type { ProviderAdapter } from "./types";

export type ProviderMode = "mock" | "free";

/**
 * Maps a node's modelId to its adapter (SPEC §5.5). Mock adapters are always
 * registered (old projects keep working); free-tier adapters only when
 * PROVIDER_MODE=free: Cloudflare images (9a), Kaggle video (9b).
 */
export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  constructor(
    readonly mode: ProviderMode,
    opts: { cloudflare?: CloudflareOptions; kaggle?: KaggleConfig } = {},
  ) {
    this.register(new MockImageAdapter());
    this.register(new MockVideoAdapter());
    if (mode === "free" && opts.cloudflare) this.register(new CloudflareImageAdapter(opts.cloudflare));
    if (mode === "free" && opts.kaggle) this.register(new KaggleVideoAdapter(opts.kaggle));
  }

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  get(modelId: string): ProviderAdapter {
    const adapter = this.adapters.get(modelId);
    if (!adapter) throw new Error(`no provider adapter for model "${modelId}" (PROVIDER_MODE=${this.mode})`);
    return adapter;
  }

  has(modelId: string): boolean {
    return this.adapters.has(modelId);
  }
}
