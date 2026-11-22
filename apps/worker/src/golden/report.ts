import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clipSheet, strip } from "./media";
import type { LedgerEntry, Metrics, RunRecord } from "./types";

export interface IdeaResult { run: RunRecord; entries: LedgerEntry[]; metrics: Metrics; ssim: { a: string; b: string; ssim: number }[]; diff: string[] }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const mark = (ok: boolean | null) => (ok === null ? "–" : ok ? "PASS" : "FAIL");

/** Contact sheets for one idea: all keyframes in a row, 6 frames per clip, 6 frames of the film. */
export async function sheets(run: RunRecord, dir: string): Promise<void> {
  await strip(run.keyframes.map((k) => join(dir, k.file)), join(dir, "keyframes.png"));
  await strip(run.refs.map((r) => join(dir, r.file)), join(dir, "refs.png"), 240);
  for (const c of run.clips) await clipSheet(join(dir, c.file), join(dir, `clips/${c.shotId}.sheet.png`));
  if (run.film) await clipSheet(join(dir, run.film.file), join(dir, "film.sheet.png"));
}

/** ledger.md: readable per idea (also what Claude Code reads before reporting). */
export async function writeLedger(r: IdeaResult, dir: string): Promise<void> {
  const m = r.metrics;
  const lines = [
    `# ${r.run.idea.title} (${r.run.idea.id}) · ${r.run.mode}`,
    "", `> ${r.run.idea.text}`, "",
    `- ${r.run.idea.aspect}, ${r.run.idea.durationSec}s${r.run.idea.reference ? `, reference ${r.run.idea.reference.file} (${r.run.idea.reference.role})` : ""}`,
    `- locks ${m.locksPassed}/${m.locksTotal} · duplicate keyframes ${m.duplicateKeyframes} · main-subject stills ${m.mainSubjectStills} · cost $${m.costUsd.toFixed(2)} · ${m.minutes} min`,
    ...(r.diff.length ? ["", "## vs baseline", ...r.diff.map((d) => `- ${d}`)] : []),
    "", "## Ledger", "", "| | check | detail |", "|---|---|---|",
    ...r.entries.map((x) => `| ${mark(x.ok)} | ${esc(x.label)} | ${esc(x.detail).slice(0, 300)} |`),
    "", "## Plan", "",
    ...(r.run.plan?.shots.map((s) => `- ${s.id} · ${s.durationSec}s · ${s.camera}${s.motion ? ` · ${s.motion}` : ""} · ${s.action}`) ?? ["(no plan)"]),
    "", "## Prompts (every image/video job)", "",
    ...r.run.jobs.filter((j) => j.request?.prompt).map((j) => `- **${j.type}** (${j.provider}, ${String(j.request?.refImages ?? 0)} input images): ${String(j.request?.prompt)}`),
  ];
  await writeFile(join(dir, "ledger.md"), lines.join("\n") + "\n");
  await writeFile(join(dir, "ledger.json"), JSON.stringify({ entries: r.entries, metrics: r.metrics, ssim: r.ssim, diff: r.diff }, null, 2));
}

/** A2.5 storyboard: the keyframes in film order, the beat label (and what changes) under each. */
function storyboard(r: IdeaResult): string {
  const plan = r.run.plan;
  if (!plan || !r.run.keyframes.length) return "";
  const beat = (id?: string) => plan.beats?.find((b) => b.id === id);
  const cells = plan.shots.map((s) => {
    const k = r.run.keyframes.find((x) => x.shotId === s.id);
    const b = beat(s.beatId);
    return `<figure>${k ? `<img src="${r.run.idea.id}/${k.file}" alt="${esc(s.id)}">` : `<div class="miss">not made</div>`}<figcaption><b>${esc(b ? b.kind.toUpperCase() : "no beat")}</b> · ${esc(s.id)} · ${esc(s.camera)} · ${s.durationSec}s<br>${esc(s.change?.text ?? s.action)}</figcaption></figure>`;
  });
  const gallery = r.run.galleryShots?.length
    ? `<p class="t">Keyframe (the gallery video, ${r.run.galleryShots.length} shots):</p><div class="sb">${r.run.galleryShots.map((g) => `<figure><img src="${r.run.idea.id}/${g.file}" alt="gallery ${g.index + 1}"><figcaption><b>GALLERY ${g.index + 1}</b> · ${esc(g.size ?? "?")} · ${g.durationSec.toFixed(1)}s${g.cameraMove !== "static" ? ` · ${esc(g.cameraMove)}` : ""}<br>${esc(g.action ?? "")}</figcaption></figure>`).join("")}</div>`
    : "";
  // gallery films: the Keyframe row first, ours right under it (supervisor review item 6)
  return `${gallery}<p class="t">Ours (${plan.shots.length} shots):</p><div class="sb">${cells.join("")}</div>`;
}

/** index.html for the whole run (also listed in /admin/golden). */
export async function writeIndex(results: IdeaResult[], runDir: string, title: string): Promise<void> {
  const card = (r: IdeaResult) => {
    const id = r.run.idea.id;
    const m = r.metrics;
    return `<section><h2>${esc(r.run.idea.title)} <small>${esc(id)} · ${r.run.idea.aspect} · ${r.run.idea.durationSec}s · ${r.run.mode}</small></h2>
<p class="t">${esc(r.run.idea.text)}</p>
<p><b>${m.locksPassed}/${m.locksTotal}</b> checks · film <b>${m.filmTotal ? `${m.filmPassed}/${m.filmTotal}` : "-"}</b> · dupes ${m.duplicateKeyframes} · stills ${m.mainSubjectStills} · $${m.costUsd.toFixed(2)} · ${m.minutes} min${r.diff.length ? ` · <span class="d">${r.diff.map(esc).join(" · ")}</span>` : ""}</p>
<table>${r.entries.map((x) => `<tr class="${x.ok === null ? "na" : x.ok ? "ok" : "bad"}"><td>${mark(x.ok)}</td><td>${esc(x.label)}</td><td>${esc(x.detail).slice(0, 240)}</td></tr>`).join("")}</table>
${r.run.refs.length ? `<img src="${id}/refs.png" alt="references">` : ""}
${storyboard(r)}
${r.run.clips.map((c) => `<img src="${id}/clips/${c.shotId}.sheet.png" alt="${c.shotId}">`).join("")}
${r.run.film ? (r.run.film.raw
  ? `<div class="pair"><figure><figcaption>raw (assembled)</figcaption><video src="${id}/${r.run.film.raw}" controls preload="none"></video></figure><figure><figcaption>finished (24 fps + grade)</figcaption><video src="${id}/film.mp4" controls preload="none"></video></figure></div>`
  : `<video src="${id}/film.mp4" controls preload="none"></video>`) : ""}
<p><a href="${id}/ledger.md">ledger.md</a> · <a href="${id}/run.json">run.json</a></p></section>`;
  };
  const html = `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{background:#0b0b0b;color:#ddd;font:14px/1.45 system-ui;margin:24px;max-width:1400px}h2{margin:28px 0 4px}small{color:#888;font-weight:400}.t{color:#aaa}
table{border-collapse:collapse;margin:8px 0}td{border-bottom:1px solid #222;padding:3px 8px;vertical-align:top}tr.ok td:first-child{color:#5c5}tr.bad td:first-child{color:#f66}tr.na td{color:#777}
img{display:block;max-width:100%;margin:6px 0;border-radius:6px}th{text-align:left;padding:3px 8px;color:#aaa}
.sb{display:flex;flex-wrap:wrap;gap:10px}.sb figure{margin:0;flex:0 0 260px;break-inside:avoid}.sb img{width:260px;height:auto}.sb figcaption{font-size:12px;color:#bbb}.miss{width:260px;height:146px;background:#222;display:grid;place-items:center;color:#f66}video{max-height:420px;border-radius:8px}.d{color:#fc6}a{color:#9cf}</style>
<h1>${esc(title)}</h1>
<p>${esc(judgeMix(results))}</p>
<table><tr><th>Idea</th><th>Shot checks</th><th>Film checks (A2.5)</th><th>Film problems</th></tr>${results.map((r) => `<tr><td>${esc(r.run.idea.title)}</td><td>${r.metrics.locksPassed}/${r.metrics.locksTotal}</td><td>${r.metrics.filmTotal ? `${r.metrics.filmPassed}/${r.metrics.filmTotal}` : "-"}</td><td>${esc((r.run.filmVerdict?.problems ?? []).join(" · "))}</td></tr>`).join("")}</table>
${results.map(card).join("\n")}`;
  await writeFile(join(runDir, "index.html"), html);
}

/**
 * Which model judged what (the quota chain: flash -> flash-lite -> Claude Sonnet): the final verdict of every
 * gated image, e.g. "judged: flash 40, flash-lite 12, sonnet 3". Sonnet verdicts are their own bucket.
 */
export function judgeMix(results: IdeaResult[]): string {
  const count = new Map<string, number>();
  for (const r of results) for (const j of r.run.jobs) {
    const gate = (j.request?.gate as { model?: string }[] | undefined) ?? [];
    const last = gate.at(-1)?.model;
    if (last) count.set(last, (count.get(last) ?? 0) + 1);
  }
  const short = (m: string) => m.replace(/^gemini-[\d.]+-/, "").replace(/^claude-([a-z]+)-.*$/, "$1");
  return count.size ? `judged: ${[...count].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${short(m)} ${n}`).join(", ")}` : "judged: NOT MEASURED (no gate verdicts)";
}
