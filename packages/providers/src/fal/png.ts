import { deflateSync } from "node:zlib";
import { crc32 } from "./zip";

/** PNG helpers for the face-refine mask (PNG spec, ISO/IEC 15948). Pure, no deps. */

/** Width / height from a PNG's IHDR; undefined when the bytes are not a PNG. */
export function pngSize(png: Buffer): { width: number; height: number } | undefined {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.toString("ascii", 12, 16) !== "IHDR") return undefined;
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

/** An 8-bit greyscale PNG from a pixel function (0 = black, 255 = white). */
export function greyPng(width: number, height: number, pixel: (x: number, y: number) => number): Buffer {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x++) raw[row + 1 + x] = pixel(x, y);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A normalised box (0..1 of the frame), e.g. a face box from the face-match judge. */
export interface NormBox { x: number; y: number; w: number; h: number }

/**
 * The inpaint mask for a face: a white ellipse over the box, grown by `grow` on every side (hairline, jaw and ears are
 * repainted too, so the new face blends in), on black. The rest of the frame (body, clothes, place) is kept.
 */
export function faceMaskPng(size: { width: number; height: number }, box: NormBox, grow = 0.25): Buffer {
  const cx = (box.x + box.w / 2) * size.width;
  const cy = (box.y + box.h / 2) * size.height;
  const rx = Math.max(2, (box.w / 2) * (1 + 2 * grow) * size.width);
  const ry = Math.max(2, (box.h / 2) * (1 + 2 * grow) * size.height);
  return greyPng(size.width, size.height, (x, y) => (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1 ? 255 : 0));
}
