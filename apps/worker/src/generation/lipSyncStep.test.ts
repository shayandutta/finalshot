/**
 * Lip-sync stream ($0: ffmpeg test media, fake providers, fake prisma/storage): the step after a speaking shot's clip.
 */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { FakeLipSync, type LipSyncInput } from "@frameloop/providers";
import { lipSyncClip, padAudio, type LipSyncVendors } from "./lipSyncStep";

const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const clip = (w: number, h: number, sec: number) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=gray:s=${w}x${h}:r=24:d=${sec}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4", "-movflags", "frag_keyframe+empty_moov", "pipe:1"], { maxBuffer: 1 << 26 });
const wav = (sec: number) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", String(sec), "-ac", "1", "-ar", "48000", "-f", "wav", "pipe:1"], { maxBuffer: 1 << 26 });
const durOf = (b: Buffer) => { const i = b.indexOf("data"); return b.readUInt32LE(i + 4) / 96000; };

class PricedFake extends FakeLipSync {
  constructor(readonly price: number, private readonly fail?: string) { super(); }
  usd() { return this.price; }
  override async sync(input: LipSyncInput) {
    if (this.fail) throw new Error(this.fail);
    const r = await super.sync(input);
    return { ...r, video: Buffer.from("SYNCED"), costUsd: this.price };
  }
}

function deps(opts: { owner?: string; assetOwner?: string; vendors?: LipSyncVendors; voice?: Buffer } = {}) {
  const put: { key: string; bytes: Buffer }[] = [];
  return {
    put,
    d: {
      prisma: {
        userAsset: { findUnique: async () => ({ userId: opts.assetOwner ?? "u1", storageKey: "users/u1/assets/a1.wav", status: "ready" }) },
        project: { findUnique: async () => ({ userId: opts.owner ?? "u1" }) },
      } as never,
      storage: { get: async () => opts.voice ?? wav(6), put: async (key: string, bytes: Buffer) => { put.push({ key, bytes }); } } as never,
      logger: { warn: () => undefined, info: () => undefined } as never,
      ...(opts.vendors ? { lipSync: opts.vendors } : {}),
    },
  };
}
const job = (speech?: unknown) => ({ id: "j1", projectId: "p1", nodeId: "n1", planKey: "sh2", params: speech ? { speech } : {} });

describe("lipSyncClip", () => {
  it("a shot without speech passes through (no record, no cost)", async () => {
    const r = await lipSyncClip(deps().d, job(), Buffer.from("clip"));
    expect(r).toEqual({ bytes: Buffer.from("clip"), costUsd: 0 });
  });

  it("no provider (no FAL_KEY): the clip stays, the line plays as voice-over", async () => {
    const r = await lipSyncClip(deps().d, job({ assetId: "a1", inSec: 0, outSec: 3 }), Buffer.from("clip"));
    expect(r.bytes.toString()).toBe("clip");
    expect(r.record).toMatchObject({ synced: false, reason: expect.stringMatching(/FAL_KEY/) });
  });

  it("GAPS_1126 #9: a voice-over AI line (a wide) is never sent to a lip-sync vendor", async () => {
    const kling = new PricedFake(0.07), sync = new PricedFake(0.25);
    const r = await lipSyncClip(deps({ vendors: { kling, sync } }).d, job({ assetId: "a1", inSec: 0, outSec: 2, tts: true, voiceOver: true }), Buffer.from("clip"));
    expect(r.bytes.toString()).toBe("clip");
    expect(r.costUsd).toBe(0);
    expect(r.record).toMatchObject({ synced: false, reason: expect.stringMatching(/voice-over/) });
    expect(kling.calls).toHaveLength(0);
    expect(sync.calls).toHaveLength(0);
  });

  it.skipIf(!ff)("720p 5 s clip: Kling gets the clip as is + the slice padded to the clip; synced clip kept, unsynced stored, cost + ledger", async () => {
    const kling = new PricedFake(0.07), sync = new PricedFake(0.25);
    const t = deps({ vendors: { kling, sync } });
    const ledger: [string, number][] = [];
    const c = clip(1280, 720, 5);
    const r = await lipSyncClip(t.d, job({ assetId: "a1", inSec: 1, outSec: 4 }), c, (item, usd) => ledger.push([item, usd]));
    expect(r.bytes.toString()).toBe("SYNCED");
    expect(r.costUsd).toBe(0.07);
    expect(r.record).toMatchObject({ synced: true, vendor: "kling", lineSec: 3, unsyncedKey: "projects/p1/nodes/n1/j1.unsynced.mp4" });
    expect(r.record!.scaledTo).toBeUndefined();
    expect(kling.calls).toHaveLength(1);
    expect(kling.calls[0]!.video).toBe(c);
    expect(durOf(kling.calls[0]!.audio)).toBeCloseTo(5, 1); // 3 s line + silence to the clip's 5 s
    expect(t.put[0]).toMatchObject({ key: "projects/p1/nodes/n1/j1.unsynced.mp4" });
    expect(ledger[0]![0]).toMatch(/^lipsync kling 5\.0s clip, 3\.0s line, shot sh2/);
  }, 60_000);

  it.skipIf(!ff)("a 480p clip is scaled to 720 on the short side before Kling", async () => {
    const kling = new PricedFake(0.07), sync = new PricedFake(0.25);
    const r = await lipSyncClip(deps({ vendors: { kling, sync } }).d, job({ assetId: "a1", inSec: 0, outSec: 2 }), clip(854, 480, 4));
    expect(r.record).toMatchObject({ synced: true, vendor: "kling", scaledTo: { width: 1282, height: 720 } });
    expect(kling.calls[0]!.video).not.toBeUndefined();
  }, 60_000);

  it.skipIf(!ff)("a 12 s clip goes to Sync lipsync-2", async () => {
    const kling = new PricedFake(0.07), sync = new PricedFake(0.6);
    const r = await lipSyncClip(deps({ vendors: { kling, sync }, voice: wav(13) }).d, job({ assetId: "a1", inSec: 0, outSec: 11 }), clip(1280, 720, 12));
    expect(r.record).toMatchObject({ synced: true, vendor: "sync" });
    expect(sync.calls).toHaveLength(1);
    expect(kling.calls).toHaveLength(0);
  }, 60_000);

  it.skipIf(!ff)("a vendor failure keeps the original clip and records why (never fails the shot)", async () => {
    const kling = new PricedFake(0.07, "fal 500"), sync = new PricedFake(0.25);
    const c = clip(1280, 720, 4);
    const r = await lipSyncClip(deps({ vendors: { kling, sync } }).d, job({ assetId: "a1", inSec: 0, outSec: 2 }), c);
    expect(r.bytes).toBe(c);
    expect(r.costUsd).toBe(0);
    expect(r.record).toMatchObject({ synced: false, reason: expect.stringMatching(/lip sync failed \(fal 500\)/) });
  }, 60_000);

  it("someone else's recording is never used", async () => {
    const kling = new PricedFake(0.07), sync = new PricedFake(0.25);
    const r = await lipSyncClip(deps({ vendors: { kling, sync }, assetOwner: "u2" }).d, job({ assetId: "a1", inSec: 0, outSec: 2 }), Buffer.from("clip"));
    expect(r.record).toMatchObject({ synced: false, reason: expect.stringMatching(/not this film owner/) });
    expect(kling.calls).toHaveLength(0);
  });

  it.skipIf(!ff)("padAudio pads to the length asked", async () => {
    expect(durOf(await padAudio(wav(1.2), 2))).toBeCloseTo(2, 1);
  }, 30_000);
});
