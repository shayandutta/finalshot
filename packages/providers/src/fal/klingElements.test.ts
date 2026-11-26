import { describe, expect, it } from "vitest";
import { FakeIdentityElement } from "../identity/fakes";
import type { GenInput } from "../types";
import { KlingAdapter } from "./kling";
import { elementImageProblem, elementPromptLine, FalKlingElements, KLING_MAX_ELEMENTS, pickElements, type ShotElement } from "./klingElements";
import { FalMixAdapter } from "./mix";
import { greyPng } from "./png";

const V3 = "fal-ai/kling-video/v3/pro/image-to-video" as const;
const photo = (w = 512, h = 640) => greyPng(w, h, () => 128);
const input = (over: Partial<GenInput> = {}): GenInput => ({ nodeType: "shot_video", prompt: "she walks to the window", seed: 1, width: 1280, height: 720, durationSec: 4, refImages: [Buffer.from("keyframe")], params: {}, ...over });
const el = (name: string, video = false): ShotElement => ({ name, request: video ? { video_url: `https://v3.fal.media/${name}.mp4` } : { frontal_image_url: `https://v3.fal.media/${name}-f.png`, reference_image_urls: [`https://v3.fal.media/${name}-r1.png`] } });

function fakeFal() {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : raw });
    if (url.includes("/storage/upload/initiate")) return new Response(JSON.stringify({ upload_url: "https://up.example/signed?x=1", file_url: `https://v3.fal.media/files/${sent.length}.png` }), { status: 200 });
    if (init?.method === "PUT") return new Response("", { status: 200 });
    return new Response(JSON.stringify({ request_id: "req-7" }), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}

describe("fal Kling elements (gap #14)", () => {
  it("create: uploads the frontal first, then the references; inline request, $0, a stable id", async () => {
    const fal = fakeFal();
    const p = new FalKlingElements(fal.auth);
    const r = await p.create({ name: "Mira Sol", images: [photo(), photo(), photo()] });
    expect(r.costUsd).toBe(0);
    expect(r.elementId).toMatch(/^fal-inline-[0-9a-f]{16}$/);
    const req = r.request as { frontal_image_url: string; reference_image_urls: string[] };
    expect(req.frontal_image_url).toMatch(/^https:\/\/v3\.fal\.media\//);
    expect(req.reference_image_urls).toHaveLength(2);
    const initiates = fal.sent.filter((s) => s.url.includes("initiate")).map((s) => (s.body as { file_name: string }).file_name);
    expect(initiates).toEqual(["element-mira-sol-front.png", "element-mira-sol-ref-1.png", "element-mira-sol-ref-2.png"]);
  });

  it("create refuses counts and photos outside fal's limits (nothing uploaded)", async () => {
    const fal = fakeFal();
    const p = new FalKlingElements(fal.auth);
    await expect(p.create({ name: "A", images: [photo()] })).rejects.toThrow(/2-4 images/);
    await expect(p.create({ name: "A", images: [photo(), photo(), photo(), photo(), photo()] })).rejects.toThrow(/2-4 images/);
    await expect(p.create({ name: "A", images: [photo(), photo(200, 200)] })).rejects.toThrow(/300 px/);
    await expect(p.create({ name: "A", images: [photo(), photo(1200, 300)] })).rejects.toThrow(/aspect/);
    expect(fal.sent).toHaveLength(0);
    expect(elementImageProblem(photo())).toBeUndefined();
  });

  it("pickElements: at most 3, main people first (input order), one video element per request", () => {
    const r = pickElements([el("Mira"), el("Joe", true), el("Ana", true), el("Kai"), el("Lu")]);
    expect(KLING_MAX_ELEMENTS).toBe(3);
    expect(r.sent.map((e) => e.name)).toEqual(["Mira", "Joe", "Kai"]);
    expect(r.left).toEqual([{ name: "Ana", reason: "only one video element per request (fal)" }, { name: "Lu", reason: "over 3 elements per request" }]);
    expect(pickElements([{ name: "X", request: { frontal_image_url: "https://a" } }]).left[0]!.reason).toMatch(/reference/);
  });

  it("the Kling request carries the elements and the @Element line; the stored description has names + count only", async () => {
    const fal = fakeFal();
    const a = new KlingAdapter(V3, fal.auth);
    const i = input({ params: { klingElements: [el("Mira"), el("Joe"), el("Ana"), el("Kai")] } });
    const desc = a.describeRequest(i);
    expect(desc.prompt).toMatch(/^@Element1 is Mira\. @Element2 is Joe\. @Element3 is Ana\. she walks/);
    expect(desc).toMatchObject({ identityElements: 3, identityElementNames: ["Mira", "Joe", "Ana"] });
    expect(JSON.stringify(desc)).not.toContain("fal.media");
    await a.submit(i);
    const body = fal.sent.at(-1)!.body as Record<string, unknown>;
    expect(body.elements).toEqual([el("Mira").request, el("Joe").request, el("Ana").request]);
    expect(body).not.toHaveProperty("identityElements");
    expect(body).not.toHaveProperty("identityElementNames");
    expect(String(body.prompt)).toContain("@Element1 is Mira.");
  });

  it("no elements: the request is exactly today's (no elements key, prompt unchanged); v2.6 never gets elements", async () => {
    const fal = fakeFal();
    const a = new KlingAdapter(V3, fal.auth);
    await a.submit(input());
    const body = fal.sent.at(-1)!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty("elements");
    expect(body.prompt).toBe("she walks to the window");
    const old = new KlingAdapter("fal-ai/kling-video/v2.6/pro/image-to-video", fal.auth);
    expect(old.describeRequest(input({ params: { klingElements: [el("Mira")] } }))).not.toHaveProperty("identityElements");
  });

  it("fal:mix passes the elements through to the Kling side", () => {
    const fal = fakeFal();
    const kling = new KlingAdapter(V3, fal.auth);
    const mix = new FalMixAdapter(kling, kling);
    expect(mix.describeRequest(input({ params: { klingElements: [el("Mira")] } }))).toMatchObject({ identityElements: 1 });
  });

  it("the fake element provider honours the same interface (request + limits)", async () => {
    const f = new FakeIdentityElement();
    const r = await f.create({ name: "Mira", images: [Buffer.from("a"), Buffer.from("b")] });
    expect(r.request).toEqual({ frontal_image_url: "https://fake.fal/mira/front.png", reference_image_urls: ["https://fake.fal/mira/ref-1.png"] });
    expect(f.limits.maxPerRequest).toBe(3);
    expect(elementPromptLine(["Mira", ""])).toBe("@Element1 is Mira. @Element2 is person 2.");
  });
});
