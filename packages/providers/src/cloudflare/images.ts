import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpeg } from "../mock/ffmpeg";

/** Run ffmpeg on one image buffer in a temp folder that is always cleaned up. */
async function transform(input: Buffer, vf: string | null): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "frameloop-img-"));
  try {
    const src = join(dir, "in");
    const out = join(dir, "out.png");
    await writeFile(src, input);
    await ffmpeg(["-i", src, ...(vf ? ["-vf", vf] : []), "-frames:v", "1", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Cloudflare accepts reference images up to 512x512. Keep the aspect ratio. */
export const shrinkTo512 = (img: Buffer) => transform(img, "scale=512:512:force_original_aspect_ratio=decrease");

const isPng = (b: Buffer) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

/** Everything downstream stores images as PNG; convert if the model returned JPEG/WebP. */
export const ensurePng = (img: Buffer) => (isPng(img) ? Promise.resolve(img) : transform(img, null));
