import { ACTION_TUNING } from "@frameloop/shared";
import { cameraPeaks, entryFrames, entryStarts, filmContacts, FILM_FPS, PACING_FLOOR_SEC, type Edl, type GrammarRoll, type ShotPlan } from "./edl";
import { seedHash } from "./sfx";

/**
 * Commercial edit grammar (docs/ADS_GAP_ANALYSIS.md items 6 + 12; $0, pure, no LLM): what an ad editor does on top of the
 * EDITOR_PASS rules.
 * - Insert shots (short punctuation: a hand, a label, an eye): on screen 0.6-1.5 s, whatever the plan's length.
 * - Reaction shots cut in right after what they react to: the outgoing shot's contact + its hold frames, or the end of
 *   the line playing over it + a few frames.
 * - J / L cuts on dialogue (the voice lane, WORKFLOWS_PLAN §4e-2: ONE continuous voice track, lines timed on the film
 *   timeline): into a speaker change the voice leads the picture (the cut lands 4-8 frames after the new line starts);
 *   where a line ends and nobody new starts, the picture leaves early and the voice trails over the next shot.
 * - The payoff hold (comedic timing): the shot before the payoff runs a beat longer before the punchline lands.
 * - ASL profile "commercial": the non-payoff shots get skewed lengths (log-normal, mean ~2.75 s), longest where the plan
 *   was longest.
 * Cuts move as ROLL edits (the outgoing shot gains what the incoming one loses, in the same source time), so the film's
 * length, every other cut and every lip-sync alignment stay exactly where they were.
 * A film with no reaction / insert shots, no dialogue and no profile gets its EDL back untouched (the same object).
 * Every number below is TUNING, NOT MEASURED against viewers.
 */

export type EditRole = "reaction" | "insert";
export type EditProfile = "commercial";

export const GRAMMAR = {
  /** insert shots: on-screen length clamp (s) */
  insertSec: [0.6, 1.5] as [number, number],
  /** a reaction to a line cuts in this many frames after the line ends (TUNING) */
  reactionAfterLineFrames: 3,
  /** J-cut: the voice leads the picture by this many frames into a speaker change (4-8, TUNING) */
  jFrames: 6,
  /** L-cut: the voice trails this many frames over the next picture (4-8, TUNING) */
  lFrames: 6,
  /** only cuts already this close (s) to a line boundary are moved */
  dialogueWindowSec: 0.75,
  /** the beat held before the payoff (s, TUNING) */
  payoffHoldSec: 0.4,
} as const;

/** Average shot length profiles. commercial: ~2.5-3 s (ADS_GAP_ANALYSIS §1 references), log-normal skew (sigma). */
export const ASL_PROFILES: Record<EditProfile, { aslSec: number; sigma: number; minSec: number; maxSec: number }> = {
  commercial: { aslSec: 2.75, sigma: 0.4, minSec: 1.2, maxSec: 4.5 },
};

/** The edit role a plan shot asks for, read defensively (no schema field): a shot `role`, or spec.beat / spec.role. Pure. */
export function roleOf(shot: { role?: unknown; spec?: { beat?: unknown; role?: unknown; coverage?: unknown } | null } | null | undefined): EditRole | undefined {
  for (const v of [shot?.role, shot?.spec?.role, shot?.spec?.coverage, shot?.spec?.beat]) if (v === "reaction" || v === "insert") return v;
  return undefined;
}

/** The edit profile: env EDIT_PROFILE, else a plan's `editProfile` (read defensively); anything else = none. Pure. */
export function editProfileOf(env: NodeJS.ProcessEnv, plan?: { editProfile?: unknown } | null): EditProfile | undefined {
  const v = env.EDIT_PROFILE ?? plan?.editProfile;
  return v === "commercial" ? v : undefined;
}

/** Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). Pure. */
export function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1); }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5, r = q * q;
  return (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

/**
 * ASL profile lengths for n shots: the n quantiles of a log-normal with the profile's mean (right-skewed: many short, a
 * few long), clamped to [minSec, maxSec], in whole film frames, handed out by the planned lengths (the longest planned
 * shot gets the longest length; ties by a hash of the id, so the same plan always cuts the same). Pure.
 */
export function aslLengths(shots: readonly { id: string; plannedSec: number }[], profile: EditProfile): number[] {
  const p = ASL_PROFILES[profile];
  const n = shots.length;
  if (!n) return [];
  const mu = Math.log(p.aslSec) - (p.sigma * p.sigma) / 2;
  const lengths = Array.from({ length: n }, (_, k) => Math.min(p.maxSec, Math.max(p.minSec, Math.exp(mu + p.sigma * normInv((k + 0.5) / n)))))
    .map((s) => Math.round(s * FILM_FPS) / FILM_FPS).sort((x, y) => y - x);
  const rank = shots.map((s, i) => ({ i, planned: s.plannedSec, h: seedHash(s.id) })).sort((x, y) => y.planned - x.planned || x.h - y.h);
  const out = new Array<number>(n);
  rank.forEach((r, k) => { out[r.i] = lengths[k]!; });
  return out;
}

export interface LengthChange { shotId: string; cutSec: number; why: string }

/**
 * The length half of the grammar, before the EDL is built: inserts get a planned cut of 0.6-1.5 s; with the commercial
 * profile every other non-payoff shot without a planned cut or speed change gets its ASL length (as a planned cutSec,
 * the field a planned flash burst uses: kept exactly, capped by the clip). The payoff (else the last shot) is never
 * touched: it takes the rest, as today. No roles and no profile = the same array back. Pure.
 */
export function grammarLengths<T extends Pick<ShotPlan, "id" | "plannedSec" | "payoff" | "cutSec" | "speed"> & { role?: EditRole }>(shots: T[], profile?: EditProfile): { shots: T[]; changes: LengthChange[] } {
  if (!profile && !shots.some((s) => s.role === "insert")) return { shots, changes: [] };
  const heroIdx = shots.some((s) => s.payoff) ? shots.findIndex((s) => s.payoff) : shots.length - 1;
  const changes: LengthChange[] = [];
  const [lo, hi] = GRAMMAR.insertSec;
  const out = shots.map((s, i) => {
    if (i === heroIdx || s.role !== "insert") return s;
    const cutSec = Math.min(Math.floor(hi * FILM_FPS + 1e-6), Math.max(Math.ceil(lo * FILM_FPS - 1e-6), Math.round((s.cutSec ?? s.plannedSec) * FILM_FPS))) / FILM_FPS; // whole frames inside [lo, hi]
    if (cutSec === s.cutSec) return s;
    changes.push({ shotId: s.id, cutSec, why: `insert: ${lo}-${hi} s` });
    return { ...s, cutSec };
  });
  if (profile) {
    const idx = out.map((s, i) => (i !== heroIdx && s.cutSec === undefined && (s.speed ?? 1) === 1 ? i : -1)).filter((i) => i >= 0);
    const lengths = aslLengths(idx.map((i) => out[i]!), profile);
    idx.forEach((i, k) => {
      out[i] = { ...out[i]!, cutSec: lengths[k]! };
      changes.push({ shotId: out[i]!.id, cutSec: lengths[k]!, why: `${profile} ASL ${ASL_PROFILES[profile].aslSec} s` });
    });
  }
  return { shots: out, changes };
}

/** A dialogue line on the film timeline (DialogueLine from @frameloop/shared; `speaker` is read if a plan carries it). */
export interface GrammarLine { shotId: string; startSec: number; endSec: number; speaker?: unknown }
export interface GrammarShot { id: string; plannedSec: number; clipSec: number; cutSec?: number; role?: EditRole; camera?: ShotPlan["camera"] }

const F = (sec: number) => Math.round(sec * FILM_FPS);
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** A line starts a new speaker: the line before it (by time) has another speaker, or (no speakers) sits on another shot. */
function speakerChange(lines: readonly GrammarLine[], l: GrammarLine): boolean {
  const prev = lines.filter((x) => x !== l && x.startSec < l.startSec).sort((a, b) => b.startSec - a.startSec)[0];
  if (!prev) return false;
  if (prev.speaker !== undefined && l.speaker !== undefined) return prev.speaker !== l.speaker;
  return prev.shotId !== l.shotId;
}

/**
 * Roll the cut between entries i and i+1 by `d` film frames (+ = later): the outgoing shot gains d frames, the incoming
 * one starts d frames later in its own clip (same source time at the same film time: lip sync holds). Allowed only when
 * both stay at or above their pacing floor (planned - 0.5 s), the outgoing window stays inside its clip, the incoming
 * one starts at or after its clip's first frame, and every contact keeps its hold. `slip` (an earlier cut into a shot
 * with no line over it): when the incoming clip has no head room, it keeps its first frame and runs that much longer at
 * its tail instead (inside its clip). The largest allowed |d'| <= |d| (same sign) is applied; 0 = nothing. Mutates edl.
 */
export function rollCut(edl: Edl, i: number, d: number, shots: ReadonlyMap<string, GrammarShot>, opts: { slip?: boolean } = {}): { frames: number; slip?: boolean } {
  const e = edl.entries[i]!, n = edl.entries[i + 1]!;
  const se = shots.get(e.shotId), sn = shots.get(n.shotId);
  if (!se || !sn || !d) return { frames: 0 };
  const { frames } = entryFrames(edl);
  const floor = (s: GrammarShot) => Math.max(1, F((s.cutSec ?? s.plannedSec) - PACING_FLOOR_SEC));
  const hold = ACTION_TUNING.holdAfterContactFrames / FILM_FPS;
  const outOk = (k: number) => {
    const fe = frames[i]! + k, out = e.inSec + fe / FILM_FPS;
    return fe >= floor(se) && out <= se.clipSec + 1e-6 && (e.contactSec === undefined || out >= e.contactSec + hold - 1e-6);
  };
  const rollOk = (k: number) => {
    const inN = n.inSec + k / FILM_FPS;
    return frames[i + 1]! - k >= floor(sn) && inN >= -1e-6 && (n.contactSec === undefined || inN <= n.contactSec + 1e-6);
  };
  // slip (k < 0 only): the incoming shot keeps its in point and gains -k frames at its tail
  const slipOk = (k: number) => k < 0 && !!opts.slip && n.outSec - k / FILM_FPS <= sn.clipSec + 1e-6;
  for (let k = d; k !== 0; k -= Math.sign(d)) {
    if (!outOk(k)) continue;
    if (rollOk(k)) {
      e.outSec = r4(e.inSec + (frames[i]! + k) / FILM_FPS);
      n.inSec = r4(n.inSec + k / FILM_FPS);
      return { frames: k };
    }
    if (slipOk(k)) {
      e.outSec = r4(e.inSec + (frames[i]! + k) / FILM_FPS);
      n.outSec = r4(n.outSec - k / FILM_FPS);
      return { frames: k, slip: true };
    }
  }
  return { frames: 0 };
}

/**
 * The cut half of the grammar, on a built EDL: reaction cut-ins, then J / L cuts on dialogue, as roll edits. Only hard
 * cuts between two plain shots move (no structure entry, overlap, switch cut, speed change or editor camera move).
 * Nothing to do = the same EDL object back. Pure (returns a new EDL when something moved).
 */
export function cutGrammar(edl: Edl, shots: readonly GrammarShot[], dialogue: readonly GrammarLine[] = []): Edl {
  const byId = new Map(shots.map((s) => [s.id, s]));
  if (!shots.some((s) => s.role === "reaction") && !dialogue.length) return edl;
  const out: Edl = { ...edl, entries: edl.entries.map((e) => ({ ...e })) };
  const rolls: GrammarRoll[] = [];
  const W = GRAMMAR.dialogueWindowSec;
  for (let i = 0; i < out.entries.length - 1; i++) {
    const e = out.entries[i]!, n = out.entries[i + 1]!;
    if (e.kind || n.kind || n.cutIn !== "hard" || e.speed || n.speed || e.camera || n.camera) continue;
    const starts = entryStarts(out);
    const cut = starts[i + 1]! / FILM_FPS;
    let target: number | undefined, kind: GrammarRoll["kind"] | undefined, why = "";
    if (byId.get(n.shotId)?.role === "reaction") {
      if (e.contactSec !== undefined) {
        const contact = starts[i]! / FILM_FPS + (e.contactSec - e.inSec);
        target = contact + ACTION_TUNING.holdAfterContactFrames / FILM_FPS;
        kind = "reaction"; why = `reaction: cut in ${ACTION_TUNING.holdAfterContactFrames} frames after the contact at ${contact.toFixed(2)} s`;
      } else {
        const line = dialogue.filter((l) => l.startSec < cut && l.endSec > cut - 2 * W && l.endSec <= cut + W).sort((a, b) => b.endSec - a.endSec)[0];
        if (line) { target = line.endSec + GRAMMAR.reactionAfterLineFrames / FILM_FPS; kind = "reaction"; why = `reaction: cut in ${GRAMMAR.reactionAfterLineFrames} frames after the line ending at ${line.endSec.toFixed(2)} s`; }
      }
    } else {
      const j = dialogue.find((l) => l.shotId === n.shotId && Math.abs(l.startSec - cut) <= W && speakerChange(dialogue, l));
      if (j) { target = j.startSec + GRAMMAR.jFrames / FILM_FPS; kind = "j_cut"; why = `J-cut: the voice leads the picture by ${GRAMMAR.jFrames} frames (line at ${j.startSec.toFixed(2)} s)`; }
      else {
        const l = dialogue.find((x) => x.shotId === e.shotId && Math.abs(x.endSec - cut) <= W);
        const startsNear = dialogue.some((x) => Math.abs(x.startSec - cut) <= W);
        if (l && !startsNear) { target = l.endSec - GRAMMAR.lFrames / FILM_FPS; kind = "l_cut"; why = `L-cut: the voice trails ${GRAMMAR.lFrames} frames over the next shot (line ends at ${l.endSec.toFixed(2)} s)`; }
      }
    }
    if (target === undefined || !kind) continue;
    const want = F(target - cut);
    if (!want) { rolls.push({ from: e.shotId, to: n.shotId, kind, frames: 0, why: `${why}: already there` }); continue; }
    // a slip moves the incoming shot against the voice: only for a shot with no line over it (a reaction, a listener)
    const silentIn = !dialogue.some((l) => l.shotId === n.shotId);
    const r = rollCut(out, i, want, byId, { slip: silentIn });
    const got = r.frames;
    rolls.push({ from: e.shotId, to: n.shotId, kind, frames: got, ...(r.slip ? { slip: true } : {}), why: got === want ? why : `${why}: ${got} of ${want} frames (clip or pacing floor)` });
    if (got) n.reason = `${n.reason}; ${kind.replace("_", "-")} ${got > 0 ? "+" : ""}${got} frames${r.slip ? " (slip)" : ""}`;
  }
  if (!rolls.length) return edl;
  return retimed({ ...out, grammar: { ...edl.grammar, rolls: [...(edl.grammar?.rolls ?? []), ...rolls] } }, shots);
}

/**
 * The payoff hold: the shot before the payoff (a plain shot, no editor camera move) runs `sec` longer, inside its clip
 * (no frozen frames); the film grows by that much (the payoff keeps its length). Pure.
 */
export function payoffHold(edl: Edl, shots: readonly GrammarShot[], sec: number = GRAMMAR.payoffHoldSec): Edl {
  const h = edl.entries.findIndex((e) => !e.kind && e.shotId === edl.look.heroShotId);
  const prev = h > 0 ? edl.entries[h - 1]! : undefined;
  const s = prev && shots.find((x) => x.id === prev.shotId);
  if (!prev || !s || prev.kind || prev.camera || prev.speed) return edl;
  const add = Math.min(F(sec), Math.floor((s.clipSec - prev.outSec) * FILM_FPS + 1e-6));
  if (add <= 0) return edl;
  const entries = edl.entries.map((e, i) => (i === h - 1 ? { ...e, outSec: r4(e.outSec + add / FILM_FPS), reason: `${e.reason}; payoff hold +${add} frames` } : e));
  const next: Edl = { ...edl, entries, grammar: { ...edl.grammar, payoffHoldSec: r4(add / FILM_FPS) } };
  if (edl.plannedSec !== undefined) next.plannedSec = r4(edl.plannedSec + add / FILM_FPS);
  return retimed(next, shots);
}

/** After cuts moved: the film length, the contacts (by their source time) and the camera peaks follow. Pure. */
function retimed(edl: Edl, shots: readonly GrammarShot[]): Edl {
  const out: Edl = { ...edl, filmSec: entryFrames(edl).total / FILM_FPS };
  if (edl.contacts?.length) {
    const contacts = filmContacts(out, edl.contacts);
    if (contacts.length) out.contacts = contacts; else delete out.contacts;
  }
  if (edl.peaks?.length) {
    const peaks = cameraPeaks(out, shots.map((s) => ({ id: s.id, ...(s.camera ? { camera: s.camera } : {}) })));
    if (peaks.length) out.peaks = peaks; else delete out.peaks;
  }
  return out;
}
