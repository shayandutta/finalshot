/**
 * Byte-range responses for the landing page's videos. Cloudflare Pages serves static files with 200 + the whole body and
 * ignores the Range header (checked 2026-11-25 on /launch/picks/U3.mp4: no 206, no Accept-Ranges). iOS Safari refuses to
 * play a <video> whose server does not answer Range with 206, so on iPhones every clip stayed on its poster. This turns
 * the static asset into the right 206 (or 416) and advertises Accept-Ranges on full responses. Files here are small
 * (under ~4 MB), so slicing in memory is fine.
 */
export async function withRanges(request: Request, asset: Response): Promise<Response> {
  if (asset.status !== 200 || !asset.body) return asset;
  const headers = new Headers(asset.headers);
  headers.set("accept-ranges", "bytes");
  const range = request.headers.get("range");
  if (!range) return new Response(request.method === "HEAD" ? null : asset.body, { status: 200, headers });
  const buf = await asset.arrayBuffer();
  const size = buf.byteLength;
  const r = parseRange(range, size);
  if (!r) {
    headers.set("content-range", `bytes */${size}`);
    headers.delete("content-length");
    return new Response(null, { status: 416, headers });
  }
  headers.set("content-range", `bytes ${r.start}-${r.end}/${size}`);
  headers.set("content-length", String(r.end - r.start + 1));
  return new Response(request.method === "HEAD" ? null : buf.slice(r.start, r.end + 1), { status: 206, headers });
}

/** "bytes=0-1", "bytes=100-", "bytes=-500" -> inclusive [start, end]; undefined when unsatisfiable. One range only. */
export function parseRange(header: string, size: number): { start: number; end: number } | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || size <= 0 || (m[1] === "" && m[2] === "")) return undefined;
  let start: number, end: number;
  if (m[1] === "") { // the last N bytes
    const n = Number(m[2]);
    if (n <= 0) return undefined;
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return undefined;
  return { start, end };
}

/** A Pages route handler: .mp4 files get byte ranges, everything else passes through untouched. */
export const onRequest = async (ctx: { request: Request; next: () => Promise<Response> }): Promise<Response> => {
  const url = new URL(ctx.request.url);
  if (!url.pathname.endsWith(".mp4") || (ctx.request.method !== "GET" && ctx.request.method !== "HEAD")) return ctx.next();
  return withRanges(ctx.request, await ctx.next());
};
