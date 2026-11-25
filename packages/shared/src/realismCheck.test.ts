import { describe, expect, it } from "vitest";
import { crowdProblems, looksLikeGibberish, realismChecksForShot, signageProblems, trafficProblems, type CrowdReading, type SignReading } from "./realismCheck";
import { TOKYO } from "./places";

const crowd = (o: Partial<CrowdReading> = {}): CrowdReading => ({ people: 120, mergedBodies: 0, extraLimbs: 0, smearedFaces: 0, clones: 0, intersecting: 0, ...o });
const sign = (o: Partial<SignReading>): SignReading => ({ text: "", script: "japanese", nearCamera: false, readsAsWords: true, brand: null, ...o });

describe("crowdSanity (hard)", () => {
  it("a clean crowd passes", () => expect(crowdProblems(crowd())).toEqual([]));
  it.each([
    [{ mergedBodies: 2 }, /2 merged bodies/],
    [{ extraLimbs: 1 }, /extra or missing limbs/],
    [{ smearedFaces: 3 }, /3 smeared or melted faces/],
    [{ clones: 1 }, /the same person appears more than once/],
    [{ intersecting: 1 }, /inside or through a vehicle/],
  ] as const)("%j", (o, re) => expect(crowdProblems(crowd(o)).join(" ")).toMatch(re));
  it("crowd problems are hard: none starts with the soft '... doesn't match the plan' form", () => {
    for (const p of crowdProblems(crowd({ mergedBodies: 1, extraLimbs: 1, smearedFaces: 1, clones: 1, intersecting: 1 }))) expect(p).not.toMatch(/doesn't match the plan/);
  });
});

describe("trafficSide (hard), from the pack's rules", () => {
  const r = (o: Partial<Parameters<typeof trafficProblems>[0]> = {}) => ({ roadVisible: true, movingVehicles: 6, drivingSide: "left" as const, vehicles: ["boxy two-tone taxi with a roof lamp", "kei van"], ...o });
  it("Tokyo: left-hand traffic with Japanese taxis passes", () => expect(trafficProblems(r(), TOKYO)).toEqual([]));
  it("right-hand or mixed traffic fails with the pack's side", () => {
    expect(trafficProblems(r({ drivingSide: "right" }), TOKYO)[0]).toMatch(/drive on the right in Tokyo; traffic keeps to the LEFT/);
    expect(trafficProblems(r({ drivingSide: "mixed" }), TOKYO)[0]).toMatch(/wrong side \(mixed\)/);
  });
  it("unclear side, no road, or parked cars only: not judged", () => {
    expect(trafficProblems(r({ drivingSide: "unclear" }), TOKYO)).toEqual([]);
    expect(trafficProblems(r({ roadVisible: false, drivingSide: "right" }), TOKYO)).toEqual([]);
    expect(trafficProblems(r({ movingVehicles: 0, drivingSide: "right" }), TOKYO)).toEqual([]);
  });
  it("a vehicle the pack names as wrong (a yellow New York cab) is flagged; a taxi alone is not", () => {
    expect(trafficProblems(r({ vehicles: ["yellow cab"] }), TOKYO).join(" ")).toMatch(/"yellow cab" does not belong in Tokyo/);
    expect(trafficProblems(r({ vehicles: ["taxi"] }), TOKYO)).toEqual([]);
  });
  it("a place with no road traffic (side null): moving vehicles fail", () => {
    const souk = { ...TOKYO, name: "a Moroccan souk", traffic: { side: null, vehicles: [], rules: [] } };
    expect(trafficProblems(r(), souk)[0]).toMatch(/has no road traffic/);
  });
});

describe("signageText (soft: redraw that shot only)", () => {
  it("Japanese generic signs and a far-away blur pass", () => {
    expect(signageProblems({ signs: [sign({ text: "ラーメン" }), sign({ text: "xqzvbt", script: "latin", readsAsWords: false, nearCamera: false })] }, TOKYO)).toEqual([]);
  });
  it("a real brand (the judge's or the blocklist's) fails", () => {
    expect(signageProblems({ signs: [sign({ text: "Ramen", brand: "Ichiran" })] }, TOKYO)[0]).toMatch(/a real brand on a sign \("Ichiran"\)/);
    expect(signageProblems({ signs: [sign({ text: "STARBUCKS COFFEE", script: "latin" })] }, TOKYO)[0]).toMatch(/real brand.*starbucks/);
    expect(signageProblems({ signs: [sign({ text: "7 Eleven", script: "latin" })] }, TOKYO)[0]).toMatch(/7-eleven/);
  });
  it("gibberish Latin lettering close to the camera fails; readable nonsense close up fails", () => {
    expect(signageProblems({ signs: [sign({ text: "KRWTSFH NMBRZ", script: "latin", nearCamera: true })] }, TOKYO)[0]).toMatch(/gibberish lettering near the camera/);
    expect(signageProblems({ signs: [sign({ text: "ラメソ", nearCamera: true, readsAsWords: false })] }, TOKYO)[0]).toMatch(/says nonsense/);
  });
  it("a wrong-script sign near the camera fails (Korean in Tokyo); English near the camera is allowed", () => {
    expect(signageProblems({ signs: [sign({ text: "라면", script: "korean", nearCamera: true })] }, TOKYO).join(" ")).toMatch(/a korean sign near the camera in Tokyo/);
    expect(signageProblems({ signs: [sign({ text: "EXIT", script: "latin", nearCamera: true })] }, TOKYO)).toEqual([]);
  });
  it("every signage problem is in the soft form", () => {
    for (const p of signageProblems({ signs: [sign({ text: "NIKE", script: "latin", nearCamera: true })] }, TOKYO)) expect(p).toMatch(/^signage doesn't match the plan/);
  });
  it("looksLikeGibberish: conservative", () => {
    expect(looksLikeGibberish("KRWTSFH NMBRZ")).toBe(true);
    expect(looksLikeGibberish("OPEN 24 HOURS")).toBe(false);
    expect(looksLikeGibberish("RAMEN KARAOKE")).toBe(false);
    expect(looksLikeGibberish("A B")).toBe(false);
  });
});

describe("realismChecksForShot: the preset's checks, only where they make sense", () => {
  const all = ["identity", "crowdSanity", "trafficSide", "signageText"] as const;
  it("an outdoor Tokyo crowd shot gets all three", () => expect(realismChecksForShot([...all], { crowd: true, people: 1, pack: TOKYO })).toEqual(["crowdSanity", "trafficSide", "signageText"]));
  it("the room (interior): the crowd check only if many people; no traffic, no signs", () => {
    expect(realismChecksForShot([...all], { interior: true, people: 1, pack: TOKYO })).toEqual([]);
    expect(realismChecksForShot([...all], { interior: true, people: 4 })).toEqual(["crowdSanity"]);
  });
  it("no pack (an unknown place): the crowd check only", () => expect(realismChecksForShot([...all], { crowd: true, people: 1 })).toEqual(["crowdSanity"]));
  it("a preset that lists none (every preset but the transition film) gets none", () => expect(realismChecksForShot(["identity", "productLabel"], { crowd: true, people: 9, pack: TOKYO })).toEqual([]));
});
