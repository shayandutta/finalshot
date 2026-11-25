import { describe, expect, it } from "vitest";
import { BAKEOFF_MODELS, inputFor, page, parseArgs } from "./falBakeoff";

describe("fal bake-off (estimate path, $0)", () => {
  const args = parseArgs(["--keyframe", "k.png", "--prompt", "she kicks the bag", "--seconds", "5"]);
  it("defaults to the four models, estimate only without --yes", () => {
    expect(args.models).toEqual(["kling26", "kling3", "mini", "seedance"]);
    expect(args.yes).toBe(false);
  });
  it("estimates ~$3.3 for 4 x 5 s at 720p", () => {
    const k = { auth: { key: "" }, budget: { capUsd: 10, spentUsd: () => 0 } };
    const input = inputFor(args, Buffer.from("png"));
    const usd = args.models.map((m) => BAKEOFF_MODELS[m].make(k).estimateUsd(input)).reduce((a, b) => a + b, 0);
    // Kling 2.6 5 s $0.35 + Kling 3 5 s $0.56 + Mini 5 s $0.756 + Seedance 5 s $1.512
    expect(usd).toBeCloseTo(0.35 + 0.56 + 0.756 + 1.512, 2);
  });
  it("rejects bad input and escapes the page", () => {
    expect(() => parseArgs(["--keyframe", "k.png"])).toThrow(/usage/);
    expect(() => parseArgs(["--keyframe", "k.png", "--prompt", "x", "--models", "sora"])).toThrow(/unknown model/);
    expect(page("<b>x</b>", [{ model: "a", label: "A", error: "<x>" }])).not.toContain("<b>x</b>");
  });
});
