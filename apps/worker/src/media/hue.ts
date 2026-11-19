import { spawn } from "node:child_process";

/** PNG in -> raw 48x48 RGB out, through ffmpeg's stdin/stdout. */
function rawPixels(png: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-vf", "scale=48:48", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
    const out: Buffer[] = [];
    p.stdout.on("data", (c: Buffer) => out.push(c));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg exited ${code}`))));
    p.stdin.end(png);
  });
}

/**
 * How much of an image sits in ONE hue band (QUICKSTART_MASTERPLAN §5.10 item 4: the Paratha
 * frames were all amber). Downscale to 48x48, take the coloured pixels, histogram their hue in
 * 30° bands and return the share of the busiest 60° window (two neighbouring bands, so a colour
 * on a band edge is not split). 0..1; grey images return 0.
 */
export async function dominantHueShare(png: Buffer): Promise<{ share: number; saturated: number }> {
  const stdout = await rawPixels(png);
  const bands = new Array(12).fill(0) as number[];
  let saturated = 0;
  for (let i = 0; i + 2 < stdout.length; i += 3) {
    const r = stdout[i]! / 255, g = stdout[i + 1]! / 255, b = stdout[i + 2]! / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (max < 0.08 || d / max < 0.18) continue; // too dark or too grey to have a hue
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    bands[Math.floor(h / 30)]!++;
    saturated++;
  }
  const window60 = Math.max(...bands.map((b, i) => b + bands[(i + 1) % 12]!));
  return { share: saturated ? window60 / saturated : 0, saturated: saturated / (stdout.length / 3) };
}
