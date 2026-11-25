// Tiny Excalidraw scene builder for docs/architecture (no dependencies).
// Style follows the hand-drawn system-design look: rough strokes, Excalifont, blue service boxes,
// labelled orthogonal arrows, icons under boxes, pink sticky notes, hatched layer zones.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const C = {
  ink: "#1e1e1e",
  blue: "#a5d8ff", // our code: a service, module or step
  purple: "#d0bfff", // an AI model / LLM call
  yellow: "#ffec99", // a data store
  green: "#b2f2bb", // a check done in code
  orange: "#ffd8a8", // a person / a decision
  grey: "#e9ecef", // outside provider
  pink: "#fcc2d7", // sticky note
  red: "#e03131", // loops / retries
  zone: { blue: "#1971c2", green: "#2f9e44", yellow: "#f08c00", purple: "#7048e8", orange: "#e8590c", grey: "#868e96", red: "#e03131", teal: "#0c8599" },
};

const BRAND = { postgresql: "#4169E1", redis: "#FF4438", prisma: "#2D3748", nextdotjs: "#000000", nestjs: "#E0234E", minio: "#C72E49", googlegemini: "#8E75B2", claude: "#D97757", anthropic: "#191919", ffmpeg: "#007808", cloudflare: "#F38020", googlecloud: "#4285F4", kaggle: "#20BEFF", python: "#3776AB" };

export function scene(iconDir, seedStart = 7) {
  let s = seedStart;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const jit = (n) => Math.round((rnd() * 2 - 1) * n);
  const elements = [];
  const files = {};
  let idn = 0;
  const id = (p) => `${p}${++idn}`;

  const base = (type, x, y, w, h, o = {}) => ({
    id: o.id || id(type[0]), type, x, y, width: w, height: h, angle: o.angle ?? 0,
    strokeColor: o.stroke || C.ink, backgroundColor: o.bg || "transparent", fillStyle: o.fill || "solid",
    strokeWidth: o.sw ?? 2, strokeStyle: o.dash ? "dashed" : o.dot ? "dotted" : "solid", roughness: o.rough ?? 1, opacity: o.opacity ?? 100,
    groupIds: o.groupIds || [], frameId: null, roundness: o.round === false ? null : { type: 3 }, seed: Math.floor(rnd() * 1e9),
    version: 1, versionNonce: Math.floor(rnd() * 1e9), isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
  });

  const charW = (family) => (family === 3 ? 0.6 : family === 2 ? 0.52 : 0.56);
  const measure = (text, size, family) => {
    const lines = text.split("\n");
    return { w: Math.max(...lines.map((l) => l.length)) * size * charW(family) + 4, h: lines.length * size * 1.25 };
  };

  /** free text (top-left at x,y) */
  function text(x, y, t, o = {}) {
    const size = o.size || 16, family = o.family || 5;
    const m = measure(t, size, family);
    const w = o.width || m.w;
    const el = { ...base("text", x, y, w, m.h, { ...o, round: false }), text: t, originalText: t, fontSize: size, fontFamily: family,
      textAlign: o.align || "left", verticalAlign: "top", containerId: null, autoResize: !o.width, lineHeight: 1.25, baseline: Math.round(size * 0.9) };
    el.strokeColor = o.color || C.ink;
    elements.push(el);
    return el;
  }

  /** a box with centred text; o.shape = rectangle | ellipse | diamond */
  function box(x, y, w, h, label, o = {}) {
    x += o.nojit ? 0 : jit(5); y += o.nojit ? 0 : jit(4);
    const el = base(o.shape || "rectangle", x, y, w, h, { bg: C.blue, ...o });
    elements.push(el);
    if (label) {
      const size = o.size || 20, family = o.family || 5;
      const m = measure(label, size, family);
      const t = { ...base("text", x + 8, y + (h - m.h) / 2, w - 16, m.h, { round: false }), text: label, originalText: label, fontSize: size, fontFamily: family,
        textAlign: "center", verticalAlign: "middle", containerId: el.id, autoResize: true, lineHeight: 1.25, baseline: Math.round(size * 0.9) };
      el.boundElements.push({ type: "text", id: t.id });
      elements.push(t);
    }
    if (o.sub) text(x + 10, y + h - 22, o.sub, { size: 13, family: 3, color: "#495057" });
    if (o.icons) icons(o.icons, x + w - 6, y + h - 22, { anchor: o.iconAt || "right" });
    return el;
  }

  function loadIcon(name) {
    const fileId = `icon-${name}`;
    if (!files[fileId]) {
      let svg = readFileSync(join(iconDir, `${name}.svg`), "utf8");
      if (BRAND[name]) svg = svg.replace("<svg ", `<svg fill="${BRAND[name]}" width="48" height="48" `);
      files[fileId] = { mimeType: "image/svg+xml", id: fileId, dataURL: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, created: 1, lastRetrieved: 1 };
    }
    return fileId;
  }

  /** icons with small captions; [name, caption] pairs. anchor right: the row ends at x; left: starts at x */
  function icons(list, x, y, o = {}) {
    const size = o.size || 40, gap = 70;
    const startX = o.anchor === "left" ? x : x - list.length * gap + (gap - size);
    list.forEach(([name, cap], i) => {
      const ix = startX + i * gap;
      // a white tile behind the icon, so it reads on top of a box edge
      elements.push(base("rectangle", ix - 4, y - 4, size + 8, size + 8, { bg: "#ffffff", stroke: "#ced4da", sw: 1, rough: 0 }));
      elements.push({ ...base("image", ix, y, size, size, { round: false }), fileId: loadIcon(name), status: "saved", scale: [1, 1], crop: null, strokeColor: "transparent" });
      if (cap) text(ix + size / 2 - (cap.length * 12 * 0.56) / 2, y + size + 6, cap, { size: 12, family: 5, color: "#343a40" });
    });
  }

  /** a hatched layer zone with a title (and optional subtitle) in its top-left corner */
  function zone(x, y, w, h, title, sub, color, o = {}) {
    const el = base("rectangle", x, y, w, h, { bg: color + "22", stroke: color, fill: "hachure", sw: 1, opacity: 100, ...o });
    el.backgroundColor = o.solid ? color + "14" : color;
    if (!o.solid) el.opacity = 100;
    el.fillStyle = o.solid ? "solid" : "hachure";
    if (!o.solid) { el.backgroundColor = lighten(color); }
    elements.unshift(el); // zones sit behind everything
    text(x + 18, y + 14, title, { size: 22, color });
    if (sub) text(x + 18, y + 44, sub, { size: 14, color: "#495057" });
    if (o.icons) icons(o.icons, x + w - 14, y + 12, { size: 34 });
    return el;
  }

  /** pink sticky note */
  function note(x, y, t, o = {}) {
    const m = measure(t, o.size || 15, 5);
    return box(x, y, o.w || m.w + 28, o.h || m.h + 24, t, { bg: o.bg || C.pink, size: o.size || 15, round: false, sw: 1, ...o });
  }

  /** dashed header box like "Task: ..." */
  function header(x, y, w, h, title, body) {
    elements.push(base("rectangle", x, y, w, h, { dash: true, sw: 2 }));
    text(x + 24, y + h / 2 - 16, title, { size: 28 });
    text(x + 24 + title.length * 28 * 0.56 + 24, y + 16, body, { size: 15, family: 3, color: "#343a40" });
  }

  const side = (el, s, t = 0.5) => {
    switch (s) {
      case "l": return [el.x, el.y + el.height * t];
      case "r": return [el.x + el.width, el.y + el.height * t];
      case "t": return [el.x + el.width * t, el.y];
      case "b": return [el.x + el.width * t, el.y + el.height];
    }
  };

  /**
   * Orthogonal arrow a -> b. o.from / o.to = l|r|t|b (default: facing sides), o.ft / o.tt = position along the side,
   * o.via = absolute waypoints, o.label, o.dash, o.color, o.both (two heads), o.labelAt = [x,y] override.
   */
  function arrow(a, b, o = {}) {
    const dx = b.x + b.width / 2 - (a.x + a.width / 2), dy = b.y + b.height / 2 - (a.y + a.height / 2);
    const horiz = Math.abs(dx) > Math.abs(dy);
    const from = o.from || (horiz ? (dx > 0 ? "r" : "l") : dy > 0 ? "b" : "t");
    const to = o.to || (horiz ? (dx > 0 ? "l" : "r") : dy > 0 ? "t" : "b");
    const S = side(a, from, o.ft ?? 0.5), T = side(b, to, o.tt ?? 0.5);
    let pts;
    if (o.via) pts = [S, ...o.via, T];
    else {
      const hS = from === "l" || from === "r", hT = to === "l" || to === "r";
      if (Math.abs(S[0] - T[0]) < 2 || Math.abs(S[1] - T[1]) < 2) pts = [S, T];
      else if (hS && hT) { const mx = o.mid ?? (S[0] + T[0]) / 2; pts = [S, [mx, S[1]], [mx, T[1]], T]; }
      else if (!hS && !hT) { const my = o.mid ?? (S[1] + T[1]) / 2; pts = [S, [S[0], my], [T[0], my], T]; }
      else if (hS) pts = [S, [T[0], S[1]], T];
      else pts = [S, [S[0], T[1]], T];
    }
    const [x0, y0] = pts[0];
    const rel = pts.map(([x, y]) => [x - x0, y - y0]);
    const xs = rel.map((p) => p[0]), ys = rel.map((p) => p[1]);
    const el = { ...base("arrow", x0, y0, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys),
      { round: false, stroke: o.color || C.ink, dash: o.dash, sw: o.sw ?? 2 }), points: rel, lastCommittedPoint: null,
      startBinding: { elementId: a.id, focus: 0, gap: 4, fixedPoint: null }, endBinding: { elementId: b.id, focus: 0, gap: 4, fixedPoint: null },
      startArrowhead: o.both ? "arrow" : null, endArrowhead: "arrow", elbowed: false };
    a.boundElements.push({ type: "arrow", id: el.id });
    b.boundElements.push({ type: "arrow", id: el.id });
    elements.push(el);
    if (o.label) {
      let best = 0, bl = -1;
      for (let i = 0; i < pts.length - 1; i++) { const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); if (l > bl) { bl = l; best = i; } }
      const [p, q] = [pts[best], pts[best + 1]];
      const m = measure(o.label, o.lsize || 15, 5);
      let lx, ly;
      if (o.labelAt) [lx, ly] = o.labelAt;
      else if (Math.abs(p[1] - q[1]) < 2) { lx = (p[0] + q[0]) / 2 - m.w / 2; ly = p[1] - m.h - 6; }
      else { lx = p[0] + 10; ly = (p[1] + q[1]) / 2 - m.h / 2; }
      text(lx, ly, o.label, { size: o.lsize || 15, color: o.color && o.color !== C.ink ? o.color : "#343a40" });
    }
    return el;
  }

  /** an ER table card (clean, like a database tool): rows = [name, type, key, ref?] */
  function table(x, y, name, rows, color, o = {}) {
    const w = o.w || 390, rh = 22, hh = 34;
    const g = id("g");
    const head = base("rectangle", x, y, w, hh, { bg: color, stroke: o.stroke || C.ink, rough: 0, sw: 1, round: false, groupIds: [g] });
    const body = base("rectangle", x, y + hh, w, rows.length * rh + 8, { bg: "#ffffff", stroke: o.stroke || C.ink, rough: 0, sw: 1, round: false, groupIds: [g] });
    elements.push(head, body);
    text(x + 10, y + 8, name, { size: 17, family: 2, groupIds: [g] });
    rows.forEach(([n, t, k, ref], i) => {
      const ry = y + hh + 5 + i * rh;
      const col = k === "PK" ? "#c92a2a" : k === "FK" || k === "ref" ? "#1864ab" : C.ink;
      text(x + 10, ry, n, { size: 14, family: 2, color: col, groupIds: [g] });
      text(x + 175, ry, t, { size: 13, family: 3, color: "#495057", groupIds: [g] });
      if (k) text(x + 262, ry, ref ? `${k}›${ref}` : k, { size: 12, family: 3, color: col, groupIds: [g] });
    });
    const el = { x, y, width: w, height: hh + rows.length * rh + 8, head, body, rowY: (n) => y + hh + 5 + rows.findIndex((r) => r[0] === n) * rh + 9 };
    return el;
  }

  /** FK arrow from a table row to another table (bound to the body rects) */
  function fk(src, row, dst, o = {}) {
    const sy = src.rowY(row);
    const goLeft = o.side ? o.side === "l" : dst.x + dst.width / 2 < src.x;
    const S = [goLeft ? src.x : src.x + src.width, sy];
    let pts;
    if (o.via) pts = [S, ...o.via(S)];
    else {
      const tY = o.ty ?? dst.y + 17;
      const T = [goLeft ? dst.x + dst.width : dst.x, tY];
      const mx = o.mid ?? (S[0] + T[0]) / 2;
      pts = [S, [mx, S[1]], [mx, T[1]], T];
    }
    const [x0, y0] = pts[0];
    const rel = pts.map(([x, y]) => [x - x0, y - y0]);
    const xs = rel.map((p) => p[0]), ys = rel.map((p) => p[1]);
    const el = { ...base("arrow", x0, y0, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), { round: false, sw: 1, rough: 0, dash: o.dash, stroke: o.color || "#495057" }),
      points: rel, lastCommittedPoint: null, startBinding: { elementId: src.body.id, focus: 0, gap: 2, fixedPoint: null },
      endBinding: { elementId: dst.head.id, focus: 0, gap: 2, fixedPoint: null }, startArrowhead: null, endArrowhead: "arrow", elbowed: false };
    src.body.boundElements.push({ type: "arrow", id: el.id });
    dst.head.boundElements.push({ type: "arrow", id: el.id });
    elements.push(el);
    if (o.label) text(o.labelAt[0], o.labelAt[1], o.label, { size: 13, family: 3, color: "#495057" });
    return el;
  }

  const legend = (x, y, items) => {
    items.forEach(([color, label, extra], i) => {
      box(x, y + i * 40, 34, 26, "", { bg: color, nojit: true, sw: 1, ...(extra || {}) });
      text(x + 46, y + i * 40 + 2, label, { size: 16 });
    });
  };

  const toJSON = () => JSON.stringify({ type: "excalidraw", version: 2, source: "finalshot scripts/architecture/build.mjs",
    elements, appState: { viewBackgroundColor: "#ffffff", gridSize: 20, currentItemFontFamily: 5 }, files }, null, 1);

  return { box, text, icons, zone, note, header, arrow, table, fk, legend, toJSON, elements, files, C };
}

function lighten(hex) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => Math.round(c + (255 - c) * 0.55);
  return "#" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(mix).map((c) => c.toString(16).padStart(2, "0")).join("");
}
