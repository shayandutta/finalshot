import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HttpError, isTransient, statusWriter, withRetry } from "./net";

const noWait = { sleep: async () => undefined, log: () => undefined };

describe("isTransient", () => {
  it("retries network errors, 5xx and clock-skew 403s only", () => {
    expect(isTransient(new TypeError("fetch failed"))).toBe(true);
    expect(isTransient(Object.assign(new Error("x"), { cause: { code: "ENOTFOUND" } }))).toBe(true);
    expect(isTransient(new Error("x"), 503)).toBe(true);
    expect(isTransient(new Error("x"), 403, "<Code>RequestTimeTooSkewed</Code>")).toBe(true);
    expect(isTransient(new Error("x"), 403, "<Code>AccessDenied</Code>")).toBe(false);
    expect(isTransient(new Error("x"), 400, "bad body")).toBe(false);
  });
});

describe("withRetry", () => {
  it("retries a transient failure and returns the result (3 tries max)", async () => {
    let n = 0;
    const v = await withRetry("t", async () => { if (++n < 3) throw new TypeError("fetch failed"); return "ok"; }, noWait);
    expect(v).toBe("ok");
    expect(n).toBe(3);
  });
  it("gives up after 3 tries", async () => {
    let n = 0;
    await expect(withRetry("t", async () => { n++; throw new HttpError("503", 503, ""); }, noWait)).rejects.toThrow("503");
    expect(n).toBe(3);
  });
  it("never retries a real error", async () => {
    let n = 0;
    await expect(withRetry("t", async () => { n++; throw new HttpError("400", 400, "bad"); }, noWait)).rejects.toThrow("400");
    expect(n).toBe(1);
  });
});

describe("statusWriter", () => {
  it("writes a live status.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "golden-status-"));
    const st = statusWriter(dir, { mode: "keyframes", total: 3, modalCapUsd: 1.8 });
    await st.update({ step: "keyframes", idea: "paratha", done: 1, modalSpentUsd: 0.05 });
    const s = JSON.parse(await readFile(join(dir, "status.json"), "utf8"));
    expect(s).toMatchObject({ step: "keyframes", idea: "paratha", done: 1, total: 3, modalSpentUsd: 0.05, modalCapUsd: 1.8, finished: false });
  });
});
