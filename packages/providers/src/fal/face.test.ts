import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { FACE_REFINE_MODEL, FACE_TRAINER, faceRefineUsd, faceTrainingStatus, faceTrainUsd, FalLoraFaceRefine, refineBody, startFaceTraining, triggerWordFor } from "./face";
import { faceMaskPng, greyPng, pngSize } from "./png";
import { FalPausedError } from "./spend";
import { crc32, zipFiles } from "./zip";

/** A fake fal: upload initiate / PUT / queue submit / status / result, every call recorded. */
function fakeFal(result: unknown = {}, status: Record<string, unknown> = { status: "COMPLETED" }) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const raw = init?.body;
    sent.push({ url, method: init?.method ?? "GET", body: typeof raw === "string" ? JSON.parse(raw) : raw });
    if (url.includes("/storage/upload/initiate")) return new Response(JSON.stringify({ upload_url: "https://up.example/s?sig=1", file_url: "https://v3.fal.media/files/faces.zip" }), { status: 200 });
    if (init?.method === "PUT") return new Response("", { status: 200 });
    if (url.endsWith("/status")) return new Response(JSON.stringify(status), { status: 200 });
    if (init?.method === "POST") return new Response(JSON.stringify({ request_id: "req-7" }), { status: 200 });
    return new Response(JSON.stringify(result), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, auth: { key: "test-key", fetchFn } };
}
const photos = (n: number) => Array.from({ length: n }, (_, i) => ({ bytes: Buffer.from(`photo-${i}`), ext: "jpg" as const }));
const frame = greyPng(64, 36, () => 128);

describe("zip + png helpers (no deps)", () => {
  it("crc32 matches the standard check value", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });
  it("writes a zip with every file and a valid end record", () => {
    const z = zipFiles([{ name: "a.jpg", data: Buffer.from("aaaa") }, { name: "b.jpg", data: Buffer.alloc(500, 1) }]);
    expect(z.readUInt32LE(0)).toBe(0x04034b50);
    const end = z.subarray(z.length - 22);
    expect(end.readUInt32LE(0)).toBe(0x06054b50);
    expect(end.readUInt16LE(10)).toBe(2);
    expect(z.includes(Buffer.from("a.jpg"))).toBe(true);
  });
  it("the face mask is white over the (grown) box and black elsewhere, at the frame's size", () => {
    const mask = faceMaskPng({ width: 100, height: 50 }, { x: 0.4, y: 0.2, w: 0.2, h: 0.4 });
    expect(pngSize(mask)).toEqual({ width: 100, height: 50 });
    const idat = mask.indexOf(Buffer.from("IDAT"));
    const len = mask.readUInt32BE(idat - 4);
    const raw = inflateSync(mask.subarray(idat + 4, idat + 4 + len));
    const px = (x: number, y: number) => raw[y * 101 + 1 + x];
    expect(px(50, 20)).toBe(255); // the face centre
    expect(px(2, 2)).toBe(0); // a corner
    expect(px(95, 45)).toBe(0);
  });
});

describe("face model training (fal-ai/flux-lora-fast-training)", () => {
  it("zips + uploads the photos, then submits images_data_url + trigger_word + steps (face masks on, safety on)", async () => {
    const fal = fakeFal();
    const r = await startFaceTraining(fal.auth, { photos: photos(12), triggerWord: "fsqwert" });
    expect(r.providerJobId).toBe(`req-7@${FACE_TRAINER}`);
    expect(r.costUsd).toBe(2);
    expect(fal.sent[0]!.body).toEqual({ content_type: "application/zip", file_name: "face-fsqwert.zip" });
    expect(fal.sent[1]!.method).toBe("PUT");
    expect(fal.sent[2]!.url).toBe(`https://queue.fal.run/${FACE_TRAINER}`);
    expect(fal.sent[2]!.body).toEqual({ images_data_url: "https://v3.fal.media/files/faces.zip", trigger_word: "fsqwert", steps: 1000, create_masks: true, is_style: false, enable_safety_checker: true });
    expect(r.request.images_data_url).toBe("(uploaded zip)"); // the stored record never keeps the file URL
  });
  it("refuses too few photos, a bad trigger word, or a run past the fal cap, before any upload", async () => {
    const fal = fakeFal();
    await expect(startFaceTraining(fal.auth, { photos: photos(9), triggerWord: "fsqwert" })).rejects.toThrow(/at least 10/);
    await expect(startFaceTraining(fal.auth, { photos: photos(12), triggerWord: "Bad Word" })).rejects.toThrow(/trigger word/);
    await expect(startFaceTraining(fal.auth, { photos: photos(12), triggerWord: "fsqwert" }, { capUsd: 3, spentUsd: () => 1.5 })).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });
  it("reads the LoRA URL when the run is done", async () => {
    const fal = fakeFal({ diffusers_lora_file: { url: "https://v3.fal.media/files/lora.safetensors" }, config_file: { url: "https://x/c.json" } });
    expect(await faceTrainingStatus(fal.auth, `req-7@${FACE_TRAINER}`)).toEqual({ state: "ready", loraUrl: "https://v3.fal.media/files/lora.safetensors" });
    const running = fakeFal({}, { status: "IN_PROGRESS" });
    expect(await faceTrainingStatus(running.auth, `req-7@${FACE_TRAINER}`)).toEqual({ state: "running" });
  });
  it("prices: $2 per 1000 steps; trigger words are rare lowercase tokens, stable per actor", () => {
    expect(faceTrainUsd(1000)).toBe(2);
    expect(faceTrainUsd(500)).toBe(1);
    expect(triggerWordFor("item-1")).toMatch(/^fs[a-z]{5}$/);
    expect(triggerWordFor("item-1")).toBe(triggerWordFor("item-1"));
    expect(triggerWordFor("item-1")).not.toBe(triggerWordFor("item-2"));
  });
});

describe("face refine (fal-ai/flux-lora/inpainting)", () => {
  const lora = { loraUrl: "https://v3.fal.media/files/lora.safetensors", triggerWord: "fsqwert" };
  it("sends the frame, a face-box mask, the LoRA and the trigger word; keeps the frame size", () => {
    const b = refineBody(frame, { x: 0.4, y: 0.2, w: 0.2, h: 0.3 }, lora, { seed: 5 });
    expect(b.prompt).toMatch(/^a photo of fsqwert, the same person/);
    expect(b.loras).toEqual([{ path: lora.loraUrl, scale: 1 }]);
    expect(String(b.image_url)).toMatch(/^data:image\/png;base64,/);
    expect(String(b.mask_url)).toMatch(/^data:image\/png;base64,/);
    expect(b.image_size).toEqual({ width: 64, height: 36 });
    expect(b.strength).toBeLessThan(1);
    expect(b.enable_safety_checker).toBe(true);
    expect(b.seed).toBe(5);
    expect(() => refineBody(Buffer.from("not a png"), { x: 0, y: 0, w: 1, h: 1 }, lora)).toThrow(/PNG/);
  });
  it("submits, polls, returns the repainted frame and its megapixel cost", async () => {
    const out = greyPng(64, 36, () => 200);
    const fal = fakeFal({ images: [{ url: `data:image/png;base64,${out.toString("base64")}` }] });
    const r = await new FalLoraFaceRefine(fal.auth, undefined, { sleep: async () => {} }).refine({ frame, faceBox: { x: 0.4, y: 0.2, w: 0.2, h: 0.3 }, lora });
    expect(r.frame.equals(out)).toBe(true);
    expect(r.providerJobId).toBe(`req-7@${FACE_REFINE_MODEL}`);
    expect(r.costUsd).toBe(0.035);
    expect(faceRefineUsd(2048, 1152)).toBeCloseTo(0.105, 4); // 2.36 MP -> 3 MP
  });
  it("stops at the fal cap before sending", async () => {
    const fal = fakeFal();
    await expect(new FalLoraFaceRefine(fal.auth, { capUsd: 1, spentUsd: () => 0.99 }).refine({ frame, faceBox: { x: 0, y: 0, w: 1, h: 1 }, lora })).rejects.toBeInstanceOf(FalPausedError);
    expect(fal.sent).toHaveLength(0);
  });
});
