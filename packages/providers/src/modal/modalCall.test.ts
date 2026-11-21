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
