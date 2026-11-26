import { describe, expect, it } from "vitest";
import { checkUserUpload, precheckUpload } from "./cmsAdmin";

/** Round 2c E: uploads are checked in the browser first; other types are converted, a too-long clip asks for in / out. */
describe("upload checks (Round 2c)", () => {
  it("other common types are converted instead of refused", () => {
    expect(checkUserUpload("video/webm", 1000)).toEqual({ kind: "video", ext: "webm", convert: { mimeType: "video/mp4", ext: "mp4" } });
    expect(checkUserUpload("audio/ogg", 1000)).toMatchObject({ kind: "audio", convert: { mimeType: "audio/mp4" } });
    expect(checkUserUpload("image/gif", 1000)).toMatchObject({ kind: "image", convert: { mimeType: "image/png" } });
    expect(checkUserUpload("image/png", 1000)).toEqual({ kind: "image", ext: "png" });
    expect(checkUserUpload("application/pdf", 1000)).toHaveProperty("error");
    expect(checkUserUpload("video/webm", 300 * 1024 * 1024)).toEqual({ error: "videos can be at most 200 MB" });
  });

  it("a too-long video or recording opens the in / out picker instead of failing after the upload", () => {
    expect(precheckUpload("video/mp4", 1000, 300)).toEqual({ trim: { kind: "video", durationSec: 300, maxSec: 120 } });
    expect(precheckUpload("audio/mpeg", 1000, 900)).toEqual({ trim: { kind: "audio", durationSec: 900, maxSec: 600 } });
    expect(precheckUpload("video/mp4", 1000, 60)).toEqual({ ok: true, kind: "video", convert: false });
    expect(precheckUpload("image/jpeg", 20 * 1024 * 1024)).toEqual({ error: "images can be at most 15 MB" });
  });
});
