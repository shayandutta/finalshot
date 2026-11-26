/**
 * Leftovers L2 (gap #19): the shared planned film timeline (filmTimeline, used for the world-edit segment) must match
 * where the editor really places each shot (buildEdl -> entryStarts) when every clip is long enough. Pure EDL math on
 * synthetic measures ($0, no ffmpeg).
 */
import { describe, expect, it } from "vitest";
import { filmTimeline, type ShotList } from "@frameloop/shared";
import { buildEdl, entryStarts, FILM_FPS, type ClipMeasure, type EdlOptions, type ShotPlan } from "./edl";

/** An 8 s clip at 16 fps: long enough for any planned length here (no trim, no hold). */
const clip = (): ClipMeasure => ({ fps: 16, ssim: Array.from({ length: 129 }, (_, i) => 0.98 - 0.3 * (i / 128)), motion: Array.from({ length: 129 }, (_, i) => (i ? 1 : 0)) });

type Sh = { id: string; sec: number; out?: string; timePasses?: boolean; payoff?: boolean };
function both(shots: Sh[], plan: { coldOpen?: string; style?: "transition"; bridges?: boolean }) {
  const list = {
    shots: shots.map((s, i) => ({ id: s.id, order: i, durationSec: s.sec, beatId: s.payoff ? "pay" : "b", ...(s.timePasses ? { timePasses: true } : {}), spec: s.out ? { transitionOut: s.out } : {} })),
    beats: [{ id: "b", kind: "hook", importance: 1 }, { id: "pay", kind: "payoff", importance: 3 }],
    ...(plan.coldOpen ? { coldOpen: { shotId: plan.coldOpen } } : {}),
    ...(plan.style ? { style: plan.style } : {}),
  } as unknown as ShotList;
  const planned = filmTimeline(list, { bridges: !!plan.bridges });
  const input = shots.map((s) => ({ id: s.id, plannedSec: s.sec, clipSec: 129 / 16, measure: clip(), ...(s.payoff ? { payoff: true } : {}), ...(s.timePasses ? { timePasses: true } : {}), ...(s.out ? { transitionOut: s.out } : {}) })) as (ShotPlan & { measure: ClipMeasure })[];
  const bridges = new Map<string, { clip: number; sec: number }>();
  if (plan.bridges) shots.forEach((s, i) => { if ((s.out === "world_swap" || s.out === "morph") && shots[i + 1]) bridges.set(s.id, { clip: 100 + i, sec: 4 }); });
  const opts: EdlOptions = { ...(plan.coldOpen ? { coldOpen: { shotId: plan.coldOpen } } : {}), ...(bridges.size ? { bridges } : {}), ...(plan.style === "transition" ? { switchFallback: "flash" as const, bridgeMaxSec: 2 } : {}) };
  const edl = buildEdl(input, {}, opts);
  const starts = entryStarts(edl);
  const cut = edl.entries.flatMap((e, i) => (e.kind ? [] : [{ id: e.shotId, startSec: starts[i]! / FILM_FPS }]));
  return { planned: planned.map((p) => ({ id: p.id, startSec: +p.startSec.toFixed(4) })), cut: cut.map((c) => ({ id: c.id, startSec: +c.startSec.toFixed(4) })) };
}

describe("Leftovers L2: the planned film timeline = the editor's shot starts", () => {
  it("plain cuts: the sum of the planned lengths", () => {
    const r = both([{ id: "a", sec: 4 }, { id: "b", sec: 3 }, { id: "c", sec: 5 }], {});
    expect(r.planned).toEqual(r.cut);
    expect(r.cut.map((c) => c.startSec)).toEqual([0, 4, 7]);
  });
  it("a transition film's world swap with its bridge (2 s on screen) shifts every later shot", () => {
    const r = both([{ id: "a", sec: 4 }, { id: "b", sec: 3, out: "world_swap" }, { id: "c", sec: 5 }, { id: "d", sec: 4 }], { style: "transition", bridges: true });
    expect(r.planned).toEqual(r.cut);
    expect(r.cut.find((c) => c.id === "c")!.startSec).toBe(9);
  });
  it("the bridge not made (bridges off): the switch cuts (flash), nothing shifts", () => {
    const r = both([{ id: "a", sec: 4 }, { id: "b", sec: 3, out: "world_swap" }, { id: "c", sec: 5 }], { style: "transition" });
    expect(r.planned).toEqual(r.cut);
  });
  it("a cold open, a dissolve (time passes), a whip pan and a morph bridge, with a payoff before the end", () => {
    const shots: Sh[] = [{ id: "a", sec: 4 }, { id: "b", sec: 3, out: "whip_pan" }, { id: "c", sec: 5, timePasses: true }, { id: "d", sec: 4, payoff: true, out: "morph" }, { id: "e", sec: 3, timePasses: true }];
    const r = both(shots, { coldOpen: "d", bridges: true });
    expect(r.planned).toEqual(r.cut);
    expect(r.cut[0]!.startSec).toBe(0.5);
  });
});
