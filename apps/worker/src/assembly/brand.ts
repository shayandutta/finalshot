/**
 * E5 brand finishing (docs/ENTERPRISE_PLAN.md §4), after the edit, for ads with a brand kit (plan.brand):
 *  1. packshot card: the REAL product photo (real pixels: perfect label, shape and colour) on a background taken from
 *     the photo, with the call to action, appended as the ad's last 2.5 s (replaces the farsight end card);
 *  2. logo: the brand's logo in the top-left safe zone for the whole film;
 *  3. aspects: 9:16 / 1:1 / 16:9 versions from the same film (crop around the subject, never stretched);
 *  4. provenance: a C2PA manifest "created by AI" (c2patool, Apache-2.0 OR MIT) when the tool is installed.
 * Gap #14: with the user's brand kit the packshot line uses the kit's font and a contrast-checked kit colour, the kit's
 * logo stands in when the plan has none, and an ad without a product photo ends on a brand card (kit background, logo,
 * tagline) instead of the farsight end card. Without a kit nothing changes.
 * Each step is optional and never fails the film: a failure is reported and the film goes on without it.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { brandCardColours, BrandKitBody, hexRgb, isSansFont, overlayTop, readableText, SAFE_ZONES, type BrandFontId, type BrandKit } from "@frameloop/shared";
import { brandFontFile, fontsourceFile } from "./endCard";
import { brandFonts } from "./editor";
import { probeFps } from "./format";
import { rasterizeLine } from "./textRaster";

const run = promisify(execFile);
export const PACKSHOT_SEC = 2.5;
const DEFAULT_FPS = 24;

async function inTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "brand-"));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

async function probe(file: string): Promise<{ width: number; height: number; duration: number; audio: boolean }> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", file]);
  const j = JSON.parse(stdout) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };
  const v = j.streams.find((s) => s.codec_type === "video")!;
  return { width: v.width!, height: v.height!, duration: Number(j.format.duration), audio: j.streams.some((s) => s.codec_type === "audio") };
}

/**
 * The photo's EDGE colour (the average of its outer ring of pixels): a studio photo on a plain backdrop then blends into
 * the card with no visible box (2026-11-24 sample: the whole-photo average, darkened, showed the photo as a grey box).
 */
export async function backdropColour(photo: Buffer): Promise<string> {
  return inTemp(async (dir) => {
    const f = join(dir, "p.png");
    await writeFile(f, photo);
    const { stdout } = await run("ffmpeg", ["-v", "error", "-i", f, "-vf", "scale=32:32:flags=area,format=rgb24", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 20 }) as unknown as { stdout: Buffer };
    return edgeColour(stdout, 32);
  });
}

/** Readable text on a background: near-black on light, bone on dark (WCAG relative luminance; pure, tested). */
export function textOn(hex: string): [number, number, number] {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35 ? [0x1c, 0x1a, 0x17] : [0xf2, 0xee, 0xe6];
}

/** Average colour of the outer ring of an n x n rgb24 image, as hex (pure, tested). */
export function edgeColour(rgb: Buffer, n: number): string {
  const sum = [0, 0, 0];
  let count = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (x > 0 && y > 0 && x < n - 1 && y < n - 1) continue;
    const i = (y * n + x) * 3;
    sum[0]! += rgb[i] ?? 0; sum[1]! += rgb[i + 1] ?? 0; sum[2]! += rgb[i + 2] ?? 0;
    count++;
  }
  return sum.map((c) => Math.round(c / Math.max(1, count)).toString(16).padStart(2, "0")).join("");
}

/**
 * The packshot card (video, PACKSHOT_SEC): the product photo fitted in the upper part of the safe zone, the CTA line
 * below it, a fade in. Silent audio when the film has sound, so the two can be joined.
 */
export async function packshotCard(photo: Buffer, opts: { width: number; height: number; cta?: string; audio: boolean; fps?: number; kit?: Pick<BrandKit, "colours" | "font"> }): Promise<Buffer> {
  const { width: W, height: H } = opts;
  const FPS = opts.fps ?? DEFAULT_FPS; // gap #13: the film's own rate (25 / 30 films are conformed before brand finishing)
  const zone = SAFE_ZONES[H > W ? "9:16" : W === H ? "1:1" : "16:9"]!;
  const bg = await backdropColour(photo);
  return inTemp(async (dir) => {
    const p = join(dir, "product.png");
    await writeFile(p, photo);
    const boxW = Math.round(W * (zone.right - zone.left) * 0.85);
    const boxH = Math.round(H * (zone.bottom - zone.top) * (opts.cta ? 0.62 : 0.8));
    const top = Math.round(H * zone.top + (H * (zone.bottom - zone.top) * (opts.cta ? 0.62 : 0.8) - boxH) / 2);
    const inputs = ["-f", "lavfi", "-i", `color=c=0x${bg}:s=${W}x${H}:r=${FPS}:d=${PACKSHOT_SEC}`, "-loop", "1", "-t", String(PACKSHOT_SEC), "-i", p];
    const filters = [`[1:v]scale=w=${boxW}:h=${boxH}:force_original_aspect_ratio=decrease,format=rgba[prod]`, `[0:v][prod]overlay=x=(W-w)/2:y=${top}+(${boxH}-h)/2[v0]`];
    let last = "v0";
    const font = opts.kit ? brandFontFor(opts.kit.font) : brandFontFile();
    if (opts.cta && font) {
      const px = Math.round(Math.min(H / 14, W / 11));
      // gap #14: the kit's text colour when it reads on the photo's backdrop (contrast-checked), else ink / bone
      const rgb = opts.kit ? hexRgb(packshotText(bg, opts.kit)) : textOn(bg);
      const line = rasterizeLine(opts.cta, brandFonts(font), px, Math.round(W * 0.86), rgb);
      if (line) {
        const f = join(dir, "cta.rgba");
        await writeFile(f, line.rgba);
        inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${line.width}x${line.height}`, "-i", f);
        filters.push(`[2:v]format=rgba,loop=loop=-1:size=1:start=0,setpts=N/${FPS}/TB[cta]`, `[v0][cta]overlay=x=(W-w)/2:y=H*${overlayTop(W, H, line.height).toFixed(4)}:shortest=1[v1]`);
        last = "v1";
      }
    }
    filters.push(`[${last}]fade=t=in:st=0:d=0.3,format=yuv420p,trim=duration=${PACKSHOT_SEC},setpts=PTS-STARTPTS[v]`);
    const audio = opts.audio ? ["-f", "lavfi", "-t", String(PACKSHOT_SEC), "-i", "anullsrc=r=48000:cl=stereo"] : [];
    const out = join(dir, "card.mp4");
    const aIdx = inputs.filter((x) => x === "-i").length;
    await run("ffmpeg", ["-v", "error", "-y", ...inputs, ...audio, "-filter_complex", filters.join(";"), "-map", "[v]", ...(opts.audio ? ["-map", `${aIdx}:a`, "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-r", String(FPS), "-t", String(PACKSHOT_SEC), out]);
    return readFile(out);
  });
}

/** The packshot line's colour on the photo's backdrop: the kit's text / primary / secondary that reads, else ink or bone. */
export function packshotText(bg: string, kit: Pick<BrandKit, "colours">): string {
  return readableText(bg, [kit.colours.text, kit.colours.primary, kit.colours.secondary]).hex;
}

/** The film + the packshot card, one file (same size, fps and audio layout). */
export async function appendPackshot(film: Buffer, photo: Buffer, cta?: string, kit?: Pick<BrandKit, "colours" | "font">): Promise<Buffer> {
  return inTemp(async (dir) => {
    const f = join(dir, "film.mp4");
    await writeFile(f, film);
    const m = await probe(f);
    const card = join(dir, "card.mp4");
    const fps = await probeFps(f);
    await writeFile(card, await packshotCard(photo, { width: m.width, height: m.height, cta, audio: m.audio, fps, ...(kit ? { kit } : {}) }));
    const out = join(dir, "out.mp4");
    const concat = m.audio ? "[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]" : "[0:v][1:v]concat=n=2:v=1:a=0[v]";
    await run("ffmpeg", ["-v", "error", "-y", "-i", f, "-i", card, "-filter_complex", concat, "-map", "[v]", ...(m.audio ? ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-r", String(fps), "-movflags", "+faststart", out]);
    return readFile(out);
  });
}

/** The brand logo, top-left inside the safe zone, about a sixth of the frame's short side wide, slightly see-through. */
/**
 * The time ranges (s, final film before the packshot) the logo must leave clean: the opening title card, then each
 * motion-graphics segment shifted by it (records job.request.titleCard / job.request.graphics). Pure, tested.
 */
export function logoSkipRanges(request: unknown): [number, number][] {
  const r = (request && typeof request === "object" ? request : {}) as { titleCard?: { sec?: unknown; problem?: unknown }; graphics?: { inserted?: { outSec?: unknown }[] } };
  const title = r.titleCard && !r.titleCard.problem && typeof r.titleCard.sec === "number" ? r.titleCard.sec : 0;
  const out: [number, number][] = title > 0 ? [[0, title]] : [];
  for (const g of r.graphics?.inserted ?? []) {
    const s = g.outSec;
    if (Array.isArray(s) && s.length === 2 && typeof s[0] === "number" && typeof s[1] === "number" && s[1] > s[0]) out.push([s[0] + title, s[1] + title]);
  }
  return out;
}

/**
 * The brand logo in the safe-zone corner, except over `skip` ranges (title card, graphics) and the last `tailSec`
 * (the packshot card): those carry the brand themselves.
 */
export async function overlayLogo(film: Buffer, logo: Buffer, opts: { skip?: [number, number][]; tailSec?: number } = {}): Promise<Buffer> {
  return inTemp(async (dir) => {
    const f = join(dir, "film.mp4");
    const l = join(dir, "logo.png");
    await writeFile(f, film);
    await writeFile(l, logo);
    const m = await probe(f);
    const zone = SAFE_ZONES[m.height > m.width ? "9:16" : m.width === m.height ? "1:1" : "16:9"]!;
    const w = Math.round(Math.min(m.width, m.height) / 6 / 2) * 2;
    const out = join(dir, "out.mp4");
    const skip = [...(opts.skip ?? []), ...(opts.tailSec ? [[Math.max(0, m.duration - opts.tailSec), m.duration + 1] as [number, number]] : [])];
    const enable = skip.length ? `:enable='not(${skip.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join("+")})'` : "";
    await run("ffmpeg", ["-v", "error", "-y", "-i", f, "-loop", "1", "-i", l, "-filter_complex", `[1:v]scale=${w}:-2,format=rgba,colorchannelmixer=aa=0.9[lg];[0:v][lg]overlay=x=${Math.round(m.width * zone.left)}:y=${Math.round(m.height * zone.top)}:shortest=1${enable},format=yuv420p[v]`, "-map", "[v]", ...(m.audio ? ["-map", "0:a", "-c:a", "copy"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-movflags", "+faststart", out]);
    return readFile(out);
  });
}

/** The crop that makes `target` from a W x H frame around a horizontal focus (0..1), never stretching (pure, tested). */
export function cropFor(W: number, H: number, target: "9:16" | "1:1" | "16:9", focusX = 0.5): { w: number; h: number; x: number; y: number } {
  const [a, b] = target.split(":").map(Number) as [number, number];
  const r = a / b;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  if (W / H > r) {
    const w = even(H * r);
    const x = Math.round(Math.min(Math.max(focusX * W - w / 2, 0), W - w));
    return { w, h: even(H), x, y: 0 };
  }
  const h = even(W / r);
  return { w: even(W), h, x: 0, y: Math.round((H - h) / 2) };
}

/** One aspect version of the film (a crop; the source keeps its own aspect untouched). */
export async function reframe(film: Buffer, target: "9:16" | "1:1" | "16:9", focusX = 0.5): Promise<Buffer> {
  return inTemp(async (dir) => {
    const f = join(dir, "film.mp4");
    await writeFile(f, film);
    const m = await probe(f);
    const c = cropFor(m.width, m.height, target, focusX);
    const out = join(dir, "out.mp4");
    await run("ffmpeg", ["-v", "error", "-y", "-i", f, "-vf", `crop=${c.w}:${c.h}:${c.x}:${c.y},format=yuv420p`, ...(m.audio ? ["-c:a", "copy"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-movflags", "+faststart", out]);
    return readFile(out);
  });
}

/** The other placements of an ad: every aspect except the film's own, and only those its frame can be cropped to. */
export function variantAspects(W: number, H: number): ("9:16" | "1:1" | "16:9")[] {
  const own = H > W ? "9:16" : W === H ? "1:1" : "16:9";
  // a crop only removes picture: a tall film gives a square, a wide one gives square and tall; never upscale a strip
  if (own === "9:16") return ["1:1"];
  if (own === "1:1") return ["9:16"];
  return ["1:1", "9:16"];
}

let c2paMemo: Promise<boolean> | undefined;
export const c2paAvailable = () => (c2paMemo ??= run("c2patool", ["--version"]).then(() => true, () => false));

/** The C2PA manifest for an AI-made ad (IPTC digital source type "trained algorithmic media"). */
export function c2paManifest(title: string): Record<string, unknown> {
  return {
    claim_generator: "farsight/1.0",
    title,
    assertions: [{ label: "c2pa.actions", data: { actions: [{ action: "c2pa.created", digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia", softwareAgent: "farsight" }] } }],
  };
}

/**
 * Embed the manifest. Signing: C2PA_SIGN_CERT + C2PA_PRIVATE_KEY (file paths) when set; without them c2patool signs with
 * its built-in TEST certificate (dev only: validators show it as untrusted). Returns null when the tool is missing.
 */
export async function c2paSign(film: Buffer, title: string, env: Record<string, string | undefined> = process.env): Promise<{ film: Buffer; signer: "production" | "test" } | null> {
  if (!(await c2paAvailable())) return null;
  return inTemp(async (dir) => {
    const f = join(dir, "in.mp4");
    const out = join(dir, "out.mp4");
    await writeFile(f, film);
    const prod = !!(env.C2PA_SIGN_CERT && env.C2PA_PRIVATE_KEY);
    const manifest = { ...c2paManifest(title), ...(prod ? { alg: env.C2PA_ALG ?? "es256", sign_cert: env.C2PA_SIGN_CERT, private_key: env.C2PA_PRIVATE_KEY } : {}) };
    const m = join(dir, "manifest.json");
    await writeFile(m, JSON.stringify(manifest));
    await run("c2patool", [f, "-m", m, "-o", out, "-f"]);
    return { film: await readFile(out), signer: prod ? "production" : "test" };
  });
}

// ---- gap #14: brand kit cards (end card, title card) ----

export const BRAND_CARD_SEC = 2.5;

/** The static sans cuts (OFL-1.1, WOFF 1.0, the worker's @fontsource deps): semibold, the weight cards are set in. */
export const SANS_FONT_FILES = {
  "inter-tight": { pkg: "inter-tight", file: "inter-tight-latin-600-normal.woff" },
  outfit: { pkg: "outfit", file: "outfit-latin-600-normal.woff" },
} as const;

/**
 * The font file for a kit font: Instrument Serif (bundled OFL; END_CARD_FONT overrides the regular cut) or the static
 * Inter Tight / Outfit cuts. A sans font that isn't installed falls back to the serif.
 */
export function brandFontFor(font: BrandFontId, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (font === "inter-tight" || font === "outfit") {
    const sans = fontsourceFile(SANS_FONT_FILES[font].pkg, SANS_FONT_FILES[font].file);
    if (sans) return sans;
  }
  const regular = brandFontFile(env);
  if (font !== "instrument-serif-italic" || !regular) return regular;
  const italic = regular.replace("-400-normal.", "-400-italic.");
  return italic !== regular && existsSync(italic) ? italic : regular;
}

/**
 * A brand card (video): the kit's background, the logo (fitted in the upper half) and/or one line in the kit's font in a
 * contrast-checked colour, a short fade in. Same size / fps / audio layout as the film it joins. Used as the end card
 * (tagline + logo) and as a title card (the title).
 */
export async function brandCard(kit: Pick<BrandKit, "colours" | "font">, opts: { width: number; height: number; fps: number; audio: boolean; line?: string; logo?: Buffer; sec?: number }): Promise<Buffer> {
  const { width: W, height: H } = opts;
  const sec = opts.sec ?? BRAND_CARD_SEC;
  const c = brandCardColours(kit);
  const zone = SAFE_ZONES[H > W ? "9:16" : W === H ? "1:1" : "16:9"]!;
  return inTemp(async (dir) => {
    const inputs = ["-f", "lavfi", "-i", `color=c=0x${c.bg}:s=${W}x${H}:r=${opts.fps}:d=${sec}`];
    const filters: string[] = [];
    let last = "0:v";
    let n = 1;
    const hasLine = !!opts.line?.trim();
    if (opts.logo) {
      const l = join(dir, "logo.png");
      await writeFile(l, opts.logo);
      inputs.push("-loop", "1", "-t", String(sec), "-i", l);
      const boxW = Math.round(W * (zone.right - zone.left) * 0.4);
      const boxH = Math.round(H * (zone.bottom - zone.top) * (hasLine ? 0.4 : 0.55));
      const y = hasLine ? `H*${zone.top.toFixed(4)}+(H*${((zone.bottom - zone.top) * 0.6).toFixed(4)}-h)/2` : "(H-h)/2";
      filters.push(`[${n}:v]scale=w=${boxW}:h=${boxH}:force_original_aspect_ratio=decrease,format=rgba[lg]`, `[${last}][lg]overlay=x=(W-w)/2:y=${y}[c${n}]`);
      last = `c${n}`; n++;
    }
    const font = brandFontFor(kit.font);
    if (hasLine && font) {
      const px = Math.round(Math.min(H / (opts.logo ? 13 : 9), W / 11));
      const line = rasterizeLine(opts.line!, brandFonts(font), px, Math.round(W * 0.86), hexRgb(c.text));
      if (line) {
        const f = join(dir, "line.rgba");
        await writeFile(f, line.rgba);
        inputs.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${line.width}x${line.height}`, "-i", f);
        const y = opts.logo ? `H*${overlayTop(W, H, line.height).toFixed(4)}` : "(H-h)/2";
        filters.push(`[${n}:v]format=rgba,loop=loop=-1:size=1:start=0,setpts=N/${opts.fps}/TB[ln]`, `[${last}][ln]overlay=x=(W-w)/2:y=${y}:shortest=1[c${n}]`);
        last = `c${n}`; n++;
      }
    }
    filters.push(`[${last}]fade=t=in:st=0:d=0.3,format=yuv420p,trim=duration=${sec},setpts=PTS-STARTPTS[v]`);
    const audio = opts.audio ? ["-f", "lavfi", "-t", String(sec), "-i", "anullsrc=r=48000:cl=stereo"] : [];
    const out = join(dir, "card.mp4");
    await run("ffmpeg", ["-v", "error", "-y", ...inputs, ...audio, "-filter_complex", filters.join(";"), "-map", "[v]", ...(opts.audio ? ["-map", `${n}:a`, "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-r", String(opts.fps), "-t", String(sec), out]);
    return readFile(out);
  });
}

/** The film with a brand card joined at its end (end card) or start (title card); same size, fps and audio layout. */
export async function joinBrandCard(film: Buffer, kit: Pick<BrandKit, "colours" | "font">, at: "start" | "end", card: { line?: string; logo?: Buffer; sec?: number }): Promise<Buffer> {
  return inTemp(async (dir) => {
    const f = join(dir, "film.mp4");
    await writeFile(f, film);
    const m = await probe(f);
    const fps = await probeFps(f);
    const c = join(dir, "card.mp4");
    await writeFile(c, await brandCard(kit, { width: m.width, height: m.height, fps, audio: m.audio, ...card }));
    const [a, b] = at === "end" ? [f, c] : [c, f];
    const out = join(dir, "out.mp4");
    const concat = m.audio ? "[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]" : "[0:v][1:v]concat=n=2:v=1:a=0[v]";
    await run("ffmpeg", ["-v", "error", "-y", "-i", a, "-i", b, "-filter_complex", concat, "-map", "[v]", ...(m.audio ? ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-r", String(fps), "-movflags", "+faststart", out]);
    return readFile(out);
  });
}

/** The kit's end card line: the plan's end-card line, else the kit's tagline (empty -> logo only). */
export const kitEndLine = (kit: Pick<BrandKit, "tagline">, planLine?: string) => (planLine?.trim() || kit.tagline.trim() || undefined);

/**
 * The user's brand kit for a project, with its logo's storage key. Never throws: no kit, a bad row or a missing table
 * (the BrandKit migration not applied yet) -> null, and brand finishing goes on as before.
 */
export interface KitPrisma {
  project: { findUnique(a: { where: { id: string }; select: { userId: true } }): Promise<{ userId: string } | null> };
  brandKit: { findUnique(a: { where: { userId: string } }): Promise<{ name: string; colours: unknown; font: string; logoItemId: string | null; tagline: string } | null> };
  libraryItem: { findFirst(a: { where: { id: string; userId: string; kind: string } }): Promise<{ assetId: string } | null> };
  userAsset: { findFirst(a: { where: { id: string; userId: string } }): Promise<{ storageKey: string } | null> };
}
export async function brandKitFor(prisma: KitPrisma, projectId: string): Promise<{ kit: BrandKit; logoKey?: string } | null> {
  try {
    const p = await prisma.project.findUnique({ where: { id: projectId }, select: { userId: true } });
    if (!p) return null;
    const row = await prisma.brandKit.findUnique({ where: { userId: p.userId } });
    if (!row) return null;
    const parsed = BrandKitBody.safeParse({ name: row.name, colours: row.colours, font: row.font, logoItemId: row.logoItemId, tagline: row.tagline });
    if (!parsed.success) return null;
    const kit = parsed.data;
    const item = kit.logoItemId ? await prisma.libraryItem.findFirst({ where: { id: kit.logoItemId, userId: p.userId, kind: "logo" } }) : null;
    const asset = item ? await prisma.userAsset.findFirst({ where: { id: item.assetId, userId: p.userId } }) : null;
    return { kit, ...(asset ? { logoKey: asset.storageKey } : {}) };
  } catch {
    return null;
  }
}

// ---- ads gap #14: the opening title card ----

/** The title card's length (s): the brand card's. */
export const TITLE_CARD_SEC = BRAND_CARD_SEC;

/** The edge colour of a film's first frame (hex): the title card's fallback background without a brand kit. */
export async function firstFrameEdgeColour(film: Buffer): Promise<string> {
  return inTemp(async (dir) => {
    const f = join(dir, "film.mp4");
    await writeFile(f, film);
    const { stdout } = await run("ffmpeg", ["-v", "error", "-i", f, "-frames:v", "1", "-vf", "scale=32:32:flags=area,format=rgb24", "-f", "rawvideo", "-"], { encoding: "buffer", maxBuffer: 1 << 20 }) as unknown as { stdout: Buffer };
    return edgeColour(stdout, 32);
  });
}

/**
 * The look of a title card: the kit's font and colours; without a kit, Instrument Serif on the first frame's edge colour
 * (the text colour then contrast-checked: near-black or bone). A "sans" card keeps a sans kit font, else Inter Tight.
 * Pure.
 */
export function titleCardLook(edge: string, kit?: Pick<BrandKit, "colours" | "font">, style: "serif" | "sans" = "serif"): { kit: Pick<BrandKit, "colours" | "font">; source: "kit" | "first-frame" } {
  const look = kit ? { kit, source: "kit" as const } : { kit: { colours: { bg: edge, text: edge, primary: edge, secondary: edge }, font: "instrument-serif" as BrandFontId }, source: "first-frame" as const };
  if (style === "sans" && !isSansFont(look.kit.font)) return { ...look, kit: { ...look.kit, font: "inter-tight" } };
  return look;
}

export interface TitleCardRecord { text: string; style: "serif" | "sans"; source: "kit" | "first-frame"; font: BrandFontId; sec: number; note?: string }

/**
 * The film with its title card joined at the start. "sans" draws in the kit's sans font, else Inter Tight; if the sans
 * file is missing (dependency not installed) it draws in the serif and the record says so.
 */
export async function joinTitleCard(film: Buffer, card: { text: string; style: "serif" | "sans" }, kit?: Pick<BrandKit, "colours" | "font">): Promise<{ film: Buffer; record: TitleCardRecord }> {
  const look = titleCardLook(kit ? "000000" : await firstFrameEdgeColour(film), kit, card.style);
  const out = await joinBrandCard(film, look.kit, "start", { line: card.text, sec: TITLE_CARD_SEC });
  const sansMissing = isSansFont(look.kit.font) && brandFontFor(look.kit.font) === brandFontFile();
  return { film: out, record: { text: card.text, style: card.style, source: look.source, font: look.kit.font, sec: TITLE_CARD_SEC, ...(sansMissing ? { note: "sans font file not installed (@fontsource static cut): drawn in the serif" } : {}) } };
}
