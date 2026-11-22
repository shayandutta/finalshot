import { describe, expect, it } from "vitest";
import { TransientError } from "../types";
import { modalCall } from "./modalVideo";

const netErr = (code?: string) => Object.assign(new TypeError("fetch failed"), code ? { cause: { code } } : {});
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
const base = { url: "https://example.invalid", proxyKey: "k", proxySecret: "s", retryDelaysMs: [1, 1] };

function fetchSeq(...steps: Array<Error | Response>) {
  let n = 0;
  const fn = (async () => {
    const s = steps[n++]!;
    if (s instanceof Error) throw s;
    return s;
  }) as unknown as typeof fetch;
  return { fn, calls: () => n };
}

describe("modalCall network retries", () => {
  it("a status read (GET) survives two network failures", async () => {
    const f = fetchSeq(netErr(), netErr(), ok());
    await expect(modalCall({ ...base, fetchFn: f.fn }, "/result/x")).resolves.toEqual({ ok: true });
    expect(f.calls()).toBe(3);
  });

  it("gives up after 3 tries with a TransientError", async () => {
    const f = fetchSeq(netErr(), netErr(), netErr(), ok());
    await expect(modalCall({ ...base, fetchFn: f.fn }, "/result/x")).rejects.toBeInstanceOf(TransientError);
    expect(f.calls()).toBe(3);
  });

  it("a submit (POST) is resent only when it never connected (DNS), so no GPU job is started twice", async () => {
    const dns = fetchSeq(netErr("ENOTFOUND"), ok());
    await expect(modalCall({ ...base, fetchFn: dns.fn }, "/submit", { method: "POST", body: "{}" })).resolves.toEqual({ ok: true });
    expect(dns.calls()).toBe(2);

    const reset = fetchSeq(netErr("ECONNRESET"), ok());
    await expect(modalCall({ ...base, fetchFn: reset.fn }, "/submit", { method: "POST", body: "{}" })).rejects.toBeInstanceOf(TransientError);
    expect(reset.calls()).toBe(1);
  });
});

describe("network down (Shayan 2026-11-22: pause and resume, don't fail)", async () => {
  const { NetworkDownError, networkPause, NETWORK_PAUSE_MAX_MS } = await import("../types");
  it("a call that never connects after all tries is NetworkDownError (nothing reached Modal)", async () => {
    const f = fetchSeq(netErr("ENOTFOUND"), netErr("ENOTFOUND"), netErr("ENOTFOUND"));
    const err = await modalCall({ ...base, fetchFn: f.fn }, "/result/x").catch((e) => e);
    expect(err).toBeInstanceOf(NetworkDownError);
    expect(err.message).toMatch(/fetch failed \(ENOTFOUND\)/);
  });
  it("a dropped connection (ECONNRESET) is NOT network-down: it may have reached Modal", async () => {
    const f = fetchSeq(netErr("ECONNRESET"));
    const err = await modalCall({ ...base, fetchFn: f.fn }, "/submit", { method: "POST", body: "{}" }).catch((e) => e);
    expect(err).toBeInstanceOf(TransientError);
    expect(err).not.toBeInstanceOf(NetworkDownError);
  });
  it("jobs wait 60 s at a time, up to 2 h, then give up", () => {
    expect(networkPause(undefined, 1000)).toEqual({ delayMs: 60_000, pausedSince: 1000 });
    expect(networkPause(1000, 1000 + NETWORK_PAUSE_MAX_MS - 1)?.pausedSince).toBe(1000);
    expect(networkPause(1000, 1000 + NETWORK_PAUSE_MAX_MS)).toBeNull();
  });
});
