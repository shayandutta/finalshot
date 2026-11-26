/**
 * Gap #13 (docs/GAPS_1126_PLAN.md): clean line icons for the motion-graphics cards, in plain TypeScript (no image
 * library, no new dependency). The geometry is vendored Lucide SVG data (lucideIcons.ts, ISC + MIT notice kept there);
 * this file parses the SVG elements (path / circle / rect / line / polyline / polygon / ellipse), flattens curves and
 * arcs to polylines and strokes them as a distance field: round caps and joins for free, anti-aliased edges. Pure.
 */
import { LUCIDE_ICONS, type IconNode } from "./lucideIcons";

type Pt = [number, number];
/** A flattened stroke: an open or closed polyline in the icon's 24 x 24 space. */
export type Polyline = Pt[];

/** Names of every line icon (Lucide-backed). */
export const LINE_ICON_NAMES = Object.keys(LUCIDE_ICONS);
export const hasLineIcon = (name: string) => Object.prototype.hasOwnProperty.call(LUCIDE_ICONS, name);

const num = (v: string | undefined, d = 0) => (v === undefined || v === "" ? d : Number(v));

/** Tokenize SVG path data into commands and numbers (handles "1.5.5", "-1-2", exponents, arc flags "01"). */
export function pathTokens(d: string): (string | number)[] {
  const out: (string | number)[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) out.push(m[1] ?? Number(m[2]));
  return out;
}

const bez3 = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, n: number): Pt[] => Array.from({ length: n }, (_, i) => {
  const t = (i + 1) / n, u = 1 - t;
  return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]];
});
const bez2 = (p0: Pt, p1: Pt, p2: Pt, n: number): Pt[] => Array.from({ length: n }, (_, i) => {
  const t = (i + 1) / n, u = 1 - t;
  return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
});

/** An SVG elliptical arc (endpoint form, SVG 1.1 F.6.5) as points after `p0`. */
export function arcPoints(p0: Pt, rx: number, ry: number, rotDeg: number, large: boolean, sweep: boolean, p1: Pt): Pt[] {
  if (rx === 0 || ry === 0) return [p1];
  if (p0[0] === p1[0] && p0[1] === p1[1]) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const phi = (rotDeg * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  const num2 = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  let k = Math.sqrt(Math.max(0, num2 / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
  if (large === sweep) k = -k;
  const cxp = (k * rx * y1) / ry, cyp = (-k * ry * x1) / rx;
  const cx = cos * cxp - sin * cyp + (p0[0] + p1[0]) / 2, cy = sin * cxp + cos * cyp + (p0[1] + p1[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const th1 = ang(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
  let dth = ang((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  if (sweep && dth < 0) dth += 2 * Math.PI;
  const n = Math.max(4, Math.ceil((Math.abs(dth) / (Math.PI / 2)) * 8));
  const pts: Pt[] = [];
  for (let i = 1; i <= n; i++) {
    const t = th1 + (dth * i) / n;
    pts.push([cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos]);
  }
  pts[pts.length - 1] = [p1[0], p1[1]];
  return pts;
}

/** SVG path data -> polylines (one per subpath). */
export function flattenPath(d: string): Polyline[] {
  const tk = pathTokens(d);
  const out: Polyline[] = [];
  let cur: Polyline = [];
  let p: Pt = [0, 0], start: Pt = [0, 0], lastCtrl: Pt | null = null, lastCmd = "";
  let i = 0, cmd = "";
  const n = () => tk[i++] as number;
  const flush = () => { if (cur.length > 1) out.push(cur); cur = []; };
  while (i < tk.length) {
    if (typeof tk[i] === "string") cmd = tk[i++] as string;
    else if (cmd === "M") cmd = "L"; else if (cmd === "m") cmd = "l"; // implicit lineto after a moveto
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? p[0] : 0, oy = rel ? p[1] : 0;
    let ctrl: Pt | null = null;
    switch (C) {
      case "M": { flush(); p = [ox + n(), oy + n()]; start = p; cur = [p]; break; }
      case "L": { p = [ox + n(), oy + n()]; cur.push(p); break; }
      case "H": { p = [(rel ? p[0] : 0) + n(), p[1]]; cur.push(p); break; }
      case "V": { p = [p[0], (rel ? p[1] : 0) + n()]; cur.push(p); break; }
      case "C": { const c1: Pt = [ox + n(), oy + n()], c2: Pt = [ox + n(), oy + n()], e: Pt = [ox + n(), oy + n()]; cur.push(...bez3(p, c1, c2, e, 12)); p = e; ctrl = c2; break; }
      case "S": { const c1: Pt = lastCtrl && "CS".includes(lastCmd) ? [2 * p[0] - lastCtrl[0], 2 * p[1] - lastCtrl[1]] : p; const c2: Pt = [ox + n(), oy + n()], e: Pt = [ox + n(), oy + n()]; cur.push(...bez3(p, c1, c2, e, 12)); p = e; ctrl = c2; break; }
      case "Q": { const c1: Pt = [ox + n(), oy + n()], e: Pt = [ox + n(), oy + n()]; cur.push(...bez2(p, c1, e, 10)); p = e; ctrl = c1; break; }
      case "T": { const c1: Pt = lastCtrl && "QT".includes(lastCmd) ? [2 * p[0] - lastCtrl[0], 2 * p[1] - lastCtrl[1]] : p; const e: Pt = [ox + n(), oy + n()]; cur.push(...bez2(p, c1, e, 10)); p = e; ctrl = c1; break; }
      case "A": { const rx = n(), ry = n(), rot = n(), large = n() !== 0, sweep = n() !== 0; const e: Pt = [ox + n(), oy + n()]; cur.push(...arcPoints(p, rx, ry, rot, large, sweep, e)); p = e; break; }
      case "Z": { cur.push(start); p = start; flush(); cur = [p]; break; }
      default: i++; // unknown token: skip
    }
    lastCtrl = ctrl; lastCmd = C;
  }
  flush();
  return out;
}

const ellipse = (cx: number, cy: number, rx: number, ry: number): Polyline => Array.from({ length: 49 }, (_, i) => [cx + rx * Math.cos((i * Math.PI) / 24), cy + ry * Math.sin((i * Math.PI) / 24)] as Pt);

/** An icon's SVG elements -> polylines in the 24 x 24 space. */
export function iconPolylines(node: IconNode): Polyline[] {
  const out: Polyline[] = [];
  for (const [tag, a] of node) {
    if (tag === "path") out.push(...flattenPath(a.d ?? ""));
    else if (tag === "circle") out.push(ellipse(num(a.cx), num(a.cy), num(a.r), num(a.r)));
    else if (tag === "ellipse") out.push(ellipse(num(a.cx), num(a.cy), num(a.rx), num(a.ry)));
    else if (tag === "line") out.push([[num(a.x1), num(a.y1)], [num(a.x2), num(a.y2)]]);
    else if (tag === "polyline" || tag === "polygon") {
      const v = (a.points ?? "").trim().split(/[\s,]+/).map(Number);
      const pts: Polyline = [];
      for (let k = 0; k + 1 < v.length; k += 2) pts.push([v[k]!, v[k + 1]!]);
      if (tag === "polygon" && pts.length) pts.push(pts[0]!);
      out.push(pts);
    } else if (tag === "rect") {
      const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
      const r = Math.min(num(a.rx, num(a.ry)), w / 2, h / 2);
      if (r <= 0) { out.push([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]); continue; }
      const d = `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
      out.push(...flattenPath(d));
    }
  }
  return out;
}

const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
  const t = l2 ? Math.min(1, Math.max(0, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
  return Math.hypot(px - ax - t * vx, py - ay - t * vy);
};

/**
 * Coverage (0..1 per pixel, `size` x `size`) of a line icon stroked at `strokeW` (in the 24-unit space; Lucide = 2),
 * the 24 x 24 box scaled to `size` px with `pad` px around it. Unknown name -> null.
 */
export function lineIconCoverage(name: string, size: number, pad = 0, strokeW = 2): Float32Array | null {
  const node = LUCIDE_ICONS[name];
  if (!node) return null;
  const s = (size - pad * 2) / 24;
  const hw = Math.max(0.6, (strokeW * s) / 2);
  const segs: number[] = [];
  for (const pl of iconPolylines(node)) for (let k = 0; k + 1 < pl.length; k++) segs.push(pad + pl[k]![0] * s, pad + pl[k]![1] * s, pad + pl[k + 1]![0] * s, pad + pl[k + 1]![1] * s);
  const cov = new Float32Array(size * size);
  for (let k = 0; k < segs.length; k += 4) {
    const [ax, ay, bx, by] = [segs[k]!, segs[k + 1]!, segs[k + 2]!, segs[k + 3]!];
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - hw - 1)), x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx) + hw + 1));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - hw - 1)), y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by) + hw + 1));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const c = Math.min(1, Math.max(0, hw + 0.5 - segDist(x + 0.5, y + 0.5, ax, ay, bx, by)));
      if (c > cov[y * size + x]!) cov[y * size + x] = c;
    }
  }
  return cov;
}
