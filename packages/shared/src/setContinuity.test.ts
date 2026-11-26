import { describe, expect, it } from "vitest";
import type { Blocking } from "./blocking";
import { checkSetContinuityReply, sameSet, SET_CONTINUITY_TRIES, SET_PROBLEM_HARD, SET_PROBLEM_SOFT, setContinuityItems, setContinuityJudgeCalls, setContinuityProblems, setContinuityRetryLine, type SetContinuityReply, type SetShot } from "./setContinuity";

/** Gap #8: what the set-continuity check asks and what code makes of the replies (fixtures, $0). */

const shop: Blocking = {
  locationId: "shop", positions: [{ id: "mira", where: "behind the counter" }], eyeLines: [],
  props: [{ name: "the brass bell", where: "on the counter, left of the till" }, { name: "a red kettle", where: "on the back shelf" }],
  signage: [{ text: "OPEN DAILY", where: "on the glass door" }],
};
const s1: SetShot = { shotId: "s1", locationId: "shop", interior: true, time: "morning", setDressing: "lived-in", wardrobe: [{ characterId: "mira", name: "Mira", state: "apron on" }] };
const s2: SetShot = { ...s1, shotId: "s2" };

describe("sameSet", () => {
  const plan = { blocking: [shop, { ...shop, scene: 2 }] };
  it("same place and the same blocking map", () => {
    expect(sameSet(plan, { locationId: "shop" }, { locationId: "shop" })).toBe(true);
    expect(sameSet(plan, { locationId: "shop", scene: 2 }, { locationId: "shop", scene: 2 })).toBe(true);
  });
  it("another place, or another scene's map in the same place (another moment): not the same set", () => {
    expect(sameSet(plan, { locationId: "shop" }, { locationId: "street" })).toBe(false);
    expect(sameSet(plan, { locationId: "shop", scene: 2 }, { locationId: "shop", scene: 3 })).toBe(false);
    expect(sameSet({}, { locationId: "shop", scene: 1 }, { locationId: "shop", scene: 2 })).toBe(false);
    expect(sameSet({}, { locationId: null }, { locationId: null })).toBe(false);
  });
});

describe("setContinuityItems: decisions from the plan", () => {
  it("no earlier shot in the set: nothing to check", () => {
    expect(setContinuityItems(s2, [], shop)).toEqual([]);
  });
  it("props + signs (hard; the sign's words are never in its label), dressing, light, wardrobe (soft)", () => {
    const items = setContinuityItems(s2, [s1], shop);
    expect(items.map((i) => `${i.id}:${i.kind}:${i.hard}`)).toEqual(["P1:prop:true", "P2:prop:true", "S1:sign:true", "D:dressing:false", "L:light:false", "W1:wardrobe:false"]);
    const sign = items.find((i) => i.kind === "sign")!;
    expect(sign.words).toBe("OPEN DAILY");
    expect(sign.label).not.toMatch(/OPEN|DAILY/);
  });
  it("planned changes are not checked: an earlier end state or this shot's object states, a light change, another time, another wardrobe state or dressing", () => {
    const items = setContinuityItems(
      { ...s2, lightChange: "the lights go out", wardrobe: [{ characterId: "mira", name: "Mira", state: "apron off" }], setDressing: "chairs stacked on the tables", objectStates: [{ name: "red kettle", start: "knocked over" }] },
      [{ ...s1, changes: ["the bell is knocked to the floor"] }], shop,
    );
    expect(items.map((i) => i.id)).toEqual(["S1"]);
    expect(setContinuityItems({ ...s2, time: "night" }, [s1]).map((i) => i.id)).toEqual(["D", "W1"]);
  });
  it("without a blocking map: dressing, light and wardrobe only", () => {
    expect(setContinuityItems(s2, [s1]).map((i) => i.kind)).toEqual(["dressing", "light", "wardrobe"]);
  });
});

const answer = (id: string, o: Partial<SetContinuityReply["items"][number]> = {}): SetContinuityReply["items"][number] => ({ id, earlierVisible: ["yes"], nowVisible: "yes", spotInView: "yes", same: "yes", differs: "", ...o });
const reply = (items: SetContinuityReply["items"]): SetContinuityReply => ({ images: [{ note: "earlier" }, { note: "new" }], items });

describe("setContinuityProblems: code decides from a blind reply", () => {
  const items = setContinuityItems(s2, [s1], shop);
  it("everything the same: no problems", () => {
    expect(setContinuityProblems(items, reply(items.map((i) => answer(i.id, i.kind === "sign" ? { wordsNow: "OPEN DAILY" } : {}))))).toEqual({ hard: [], soft: [] });
  });
  it("a prop gone from its spot (spot in view) is hard; out of view (a tighter angle) is fine", () => {
    const gone = setContinuityProblems(items, reply([answer("P1", { nowVisible: "no", spotInView: "yes" }), answer("P2", { nowVisible: "no", spotInView: "no" })]));
    expect(gone.hard).toEqual([`${SET_PROBLEM_HARD}the brass bell (on the counter, left of the till) is gone; it is there in the earlier shot of this place`]);
  });
  it("a changed prop is hard; a prop never seen before is not compared", () => {
    const r = setContinuityProblems(items, reply([answer("P1", { same: "no", differs: "the bell is now silver." }), answer("P2", { earlierVisible: ["no"], same: "no" })]));
    expect(r.hard).toEqual([`${SET_PROBLEM_HARD}the brass bell (on the counter, left of the till) changed from the earlier shot: the bell is now silver`]);
  });
  it("a sign read with other words is hard; the planned words or a partly hidden sign pass", () => {
    expect(setContinuityProblems(items, reply([answer("S1", { wordsNow: "OPNE DAILY", same: "no" })])).hard[0]).toMatch(/reads "OPNE DAILY", the scene's sign says "OPEN DAILY"/);
    expect(setContinuityProblems(items, reply([answer("S1", { wordsNow: "OPEN DAILY", same: "no" })])).hard).toEqual([]); // the words win over a "same: no" guess
    expect(setContinuityProblems(items, reply([answer("S1", { wordsNow: "OPEN", same: "unclear" })])).hard).toEqual([]);
  });
  it("dressing, light and wardrobe drift are soft; unclear is nothing; a person out of view is not compared", () => {
    const r = setContinuityProblems(items, reply([answer("D", { same: "no", differs: "the armchair is gone" }), answer("L", { same: "no", differs: "light from the right now" }), answer("W1", { same: "unclear" })]));
    expect(r.hard).toEqual([]);
    expect(r.soft).toEqual([`${SET_PROBLEM_SOFT}the set dressing: furniture, lamps and the objects on the surfaces, and where they stand differs from the earlier shot: the armchair is gone`, `${SET_PROBLEM_SOFT}the light: which side the main light comes from, its colour, and the time of day differs from the earlier shot: light from the right now`]);
    expect(setContinuityProblems(items, reply([answer("W1", { same: "no", nowVisible: "no" })])).soft).toEqual([]);
  });
});

describe("checkSetContinuityReply (repair messages)", () => {
  const items = setContinuityItems(s2, [s1], shop);
  it("every item answered, one visibility per earlier image, one note per image", () => {
    expect(checkSetContinuityReply(reply(items.map((i) => answer(i.id))), items, 1)).toEqual([]);
    const errs = checkSetContinuityReply({ images: [{ note: "x" }], items: [answer("P1", { earlierVisible: ["yes", "no"] })] }, items, 1);
    expect(errs).toContain(`"images" needs exactly 2 entries, one per image`);
    expect(errs).toContain(`item "P1": "earlierVisible" needs exactly 1 entries, one per earlier image`);
    expect(errs).toContain(`"items" is missing "L": answer every item`);
  });
});

describe("setContinuityJudgeCalls (the estimate)", () => {
  it("one call per keyframe try of every shot with an earlier shot in its set", () => {
    const plan = {
      blocking: [shop],
      shots: [
        { id: "a", order: 1, locationId: "shop" }, { id: "b", order: 2, locationId: "street" },
        { id: "c", order: 3, locationId: "shop" }, { id: "d", order: 4, locationId: "shop" }, { id: "e", order: 5, locationId: "street" },
      ],
    };
    expect(setContinuityJudgeCalls(plan)).toBe(3 * SET_CONTINUITY_TRIES); // c, d (shop), e (street)
    expect(setContinuityJudgeCalls({ shots: [{ id: "a", order: 1, locationId: "x" }] })).toBe(0);
  });
});

describe("Leftovers L1: setContinuityRetryLine (the redraw names only what failed)", () => {
  const items = setContinuityItems(s2, [s1], shop);
  it("a gone prop, a misspelled sign and light drift: one line naming those three; the planned sign words spelled", () => {
    const line = setContinuityRetryLine({ items, reply: reply([answer("P1", { nowVisible: "no", spotInView: "yes" }), answer("P2"), answer("S1", { wordsNow: "OPNE DAILY", same: "no" }), answer("L", { same: "no", differs: "light from the right" }), answer("W1", { same: "unclear" })]) });
    expect(line).toBe(' Same set as the earlier shots of this place: the brass bell (on the counter, left of the till) exactly as in the earlier shot, in the same spot; the sign or writing on the glass door reading exactly "OPEN DAILY", the same sign as before; the same light as the earlier shot (the main light from the same side, the same colour and time of day).');
    expect(line).not.toMatch(/kettle|Mira/);
  });
  it("wardrobe and dressing drift", () => {
    const line = setContinuityRetryLine({ items, reply: reply([answer("D", { same: "no" }), answer("W1", { same: "no" })]) });
    expect(line).toMatch(/the same set dressing/);
    expect(line).toMatch(/Mira's clothes as worn the same as in the earlier shot/);
  });
  it("nothing failed, no reply, no check: empty", () => {
    expect(setContinuityRetryLine({ items, reply: reply(items.map((i) => answer(i.id, i.kind === "sign" ? { wordsNow: "OPEN DAILY" } : {}))) })).toBe("");
    expect(setContinuityRetryLine({ items })).toBe("");
    expect(setContinuityRetryLine(undefined)).toBe("");
  });
});
