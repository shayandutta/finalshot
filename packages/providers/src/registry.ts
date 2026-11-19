import { MockImageAdapter } from "./mock/mockImage";
import { MockVideoAdapter } from "./mock/mockVideo";
import type { ProviderAdapter } from "./types";

export type ProviderMode = "mock" | "free";

/**
 * Maps a node's modelId to its adapter (SPEC §5.5). Mock adapters are always
 * available; the free-tier adapters (Cloudflare, Kaggle) are added in 9a/9b
 * and only when PROVIDER_MODE=free.
 */
export class ProviderRegistry {
  private readonly adapters = new Map<string, ProviderAdapter>();

  constructor(readonly mode: ProviderMode) {
    this.register(new MockImageAdapter());
    this.register(new MockVideoAdapter());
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
