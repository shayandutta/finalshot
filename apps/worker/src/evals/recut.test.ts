/**
 * Action motion item R: the re-cut harness's pure parts, its clear failure when the DB is down, and one end-to-end
 * re-cut on generated clips with a fake read-only DB and storage (ffmpeg, $0; any write to the DB throws).
 */
import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orderShots, parseRecutArgs, recut, recutDir, serviceDown, SHEET_OFFSETS, sheetFrames } from "./recut";

describe("re-cut harness (pure)", () => {
  it("takes the project id; refuses a missing or odd one", () => {
    expect(parseRecutArgs(["--", "cmabc123"])).toEqual({ projectId: "cmabc123" });
    expect(() => parseRecutArgs([])).toThrow(/usage: pnpm action:recut <projectId>/);
    expect(() => parseRecutArgs(["../x"])).toThrow(/not a project id/);
  });
  it("writes under out/action/<projectId> at the repo root", () => {
    expect(recutDir("p1").replace(/\\/g, "/")).toMatch(/\/out\/action\/p1$/);
    expect(existsSync(join(recutDir("p1"), "..", "..", "..", "pnpm-workspace.yaml"))).toBe(true);
  });
  it("a contact-sheet row per contact, frames around it, clamped to the film", () => {
    expect(sheetFrames([{ filmSec: 1 }, { filmSec: 0.05 }], 100)).toEqual([SHEET_OFFSETS.map((o) => 24 + o), [0, 0, 0, 1, 2, 4, 7]]);
    expect(sheetFrames([{ filmSec: 4.1 }], 100)[0]!.at(-1)).toBe(99);
  });
  it("orders shots as the assembly job does (shotOrder first, then by creation; bridges apart)", () => {
    const n = (id: string, t: number, params: unknown = {}) => ({ id, createdAt: new Date(t), params });
    const r = orderShots([n("c", 3), n("a", 1), n("b", 2), n("br", 4, { bridge: { from: "a" } })], { shotOrder: ["b"] });
    expect(r.shots.map((s) => s.id)).toEqual(["b", "a", "c"]);
    expect(r.bridges.map((s) => s.id)).toEqual(["br"]);
    expect(orderShots([n("a", 1), n("b", 2)], { shotOrder: ["b"], onlyOrdered: true }).shots.map((s) => s.id)).toEqual(["b"]);
  });
  it("a down service gives a clear message", () => {
    expect(serviceDown("storage (MinIO)", new Error("connect ECONNREFUSED 127.0.0.1:9000")).message).toBe("storage (MinIO) not reachable: connect ECONNREFUSED 127.0.0.1:9000. Start the stack (pnpm dev:supervised, or the docker services) and run the recut again; nothing was written.");
  });
  it("fails clearly when the database is down", async () => {
    const prisma = { $queryRaw: () => Promise.reject(new Error("Can't reach database server at localhost:5432")) };
    await expect(recut({ prisma: prisma as never, storage: {} as never }, "p1", () => undefined)).rejects.toThrow(/^database \(Postgres\) not reachable: Can't reach database server at localhost:5432/);
  });
});

describe("re-cut end to end (generated clips, fake read-only DB + storage, ffmpeg: $0)", () => {
  const ff = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
  const dir = mkdtempSync(join(tmpdir(), "frameloop-recut-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it.skipIf(!ff)("writes the film, the EDL, the report and a contact sheet; never writes to the DB", async () => {
    const gen = (name: string, vf: string) => { const f = join(dir, name); execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "smptebars=s=320x180:r=16", "-frames:v", "81", "-vf", vf, "-c:v", "libx264", "-pix_fmt", "yuv420p", f]); return readFileSync(f); };
    const png = (clip: string) => { const f = join(dir, `${clip}.png`); execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", join(dir, clip), "-frames:v", "1", f]); return readFileSync(f); };
    const objects = new Map<string, Buffer>([
      ["v1.mp4", gen("v1.mp4", "noise=alls=8:allf=t,eq=brightness='0.3*eq(n\\,70)':eval=frame")],
      ["v2.mp4", gen("v2.mp4", "noise=alls=8:allf=t")],
    ]);
    objects.set("k1.png", png("v1.mp4"));
    objects.set("k2.png", png("v2.mp4"));
    const shot = (id: string, planKey: string, key: string, t: number) => ({ id, planKey, status: "succeeded", outputKey: key, modelId: "modal:wan22", createdAt: new Date(t), params: { durationSec: planKey === "s1" ? 3.5 : 4 } });
    const shots = [shot("n1", "s1", "v1.mp4", 1), shot("n2", "s2", "v2.mp4", 2)];
    const plan = { beats: [{ id: "b2", kind: "payoff" }], shots: [{ id: "s1", beatId: "b1", action: "He throws a punch.", spec: { intensity: "fast", contact: { what: "the fist meets the pad", at: 0.85, hit: "punch" } } }, { id: "s2", beatId: "b2", action: "He breathes." }] };
    const reads = {
      $queryRaw: async () => [{ "?column?": 1 }],
      project: { findUnique: async () => ({ aspect: "16:9" }) },
      node: { findFirst: async () => ({ id: "film", params: {} }) },
      edge: {
        findMany: async () => shots.map((from) => ({ from })),
        findFirst: async (q: { where: { toNodeId: string } }) => ({ from: { outputKey: q.where.toNodeId === "n1" ? "k1.png" : "k2.png" } }),
      },
      quickstartSession: { findFirst: async () => ({ plan }) },
      continuityResult: { findFirst: async () => null },
    };
    // any other model or method (create / update / delete ...) throws: the recut must only read
    const prisma = new Proxy(reads, { get: (t, k) => {
      const v = (t as Record<string | symbol, unknown>)[k];
      if (v === undefined) throw new Error(`recut touched prisma.${String(k)}`);
      return typeof v === "object" && v ? new Proxy(v as object, { get: (o, m) => { const f = (o as Record<string | symbol, unknown>)[m]; if (!f) throw new Error(`recut called prisma.${String(k)}.${String(m)}`); return f; } }) : v;
    } });
    const storage = { get: async (key: string) => objects.get(key)!, put: async () => { throw new Error("recut wrote to storage"); } };
    const prev = process.env.INIT_CWD;
    process.env.INIT_CWD = dir; // no pnpm-workspace.yaml above a temp dir: the output lands in <dir>/out/action/p1
    try {
      const r = await recut({ prisma: prisma as never, storage: storage as never }, "p1", () => undefined);
      expect(r.dir).toBe(join(dir, "out", "action", "p1"));
      expect(r.files.map((f) => f.slice(r.dir.length + 1))).toEqual(["film.mp4", "film.edl.txt", "edl.json", "report.json", "contacts.png"]);
      for (const f of r.files) expect(existsSync(f)).toBe(true);
      expect(r.contacts).toHaveLength(1);
      expect(r.contacts[0]).toMatchObject({ shotId: "s1", hit: "punch", strength: 1 });
      expect(readFileSync(r.files[1]!, "utf8")).toMatch(/contacts: s1 punch @/);
      const report = JSON.parse(readFileSync(r.files[3]!, "utf8"));
      expect(report.photosensitivity).toBeUndefined();
      expect(report.actionShots).toEqual(["s1"]);
    } finally {
      if (prev === undefined) delete process.env.INIT_CWD; else process.env.INIT_CWD = prev;
    }
  }, 240_000);
});
