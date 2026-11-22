import { describe, expect, it } from "vitest";
import { gradeLut, gradeRgb, labStats, labToRgb, lutAt, lutToCube, matchLab, matchLut, MATCH_STRENGTH_MAX, rgbToLab, type LabStats } from "./look";

describe("editor pass look: Lab", () => {
  it("round-trips sRGB through Lab", () => {
    for (const c of [[0, 0, 0], [1, 1, 1], [0.2, 0.5, 0.8], [0.9, 0.3, 0.1]] as const) {
      const back = labToRgb(rgbToLab([...c]));
      back.forEach((v, i) => expect(v).toBeCloseTo(c[i]!, 4));
    }
    expect(rgbToLab([1, 1, 1])[0]).toBeCloseTo(100, 3);
  });
  it("labStats: a flat colour has zero spread", () => {
    const s = labStats(Buffer.from([128, 64, 32, 128, 64, 32]));
    expect(s.std.every((v) => v < 1e-6)).toBe(true);
    expect(s.mean[0]).toBeCloseTo(rgbToLab([128 / 255, 64 / 255, 32 / 255])[0], 6);
  });
});

describe("editor pass look: colour match toward the hero (§4.2)", () => {
  const night: LabStats = { mean: [20, 2, -15], std: [8, 3, 6] };
  const day: LabStats = { mean: [70, 0, 10], std: [20, 6, 12] };
  it("equal stats -> identity", () => {
    const lut = matchLut(day, day, 0.6, 9);
    const [r, g, b] = lutAt(lut, 4, 2, 7);
    expect([r, g, b].map((v) => Math.round(v * 1000) / 1000)).toEqual([4 / 8, 2 / 8, 7 / 8].map((v) => Math.round(v * 1000) / 1000));
  });
  it("strength is capped at 0.6: the night mean moves 60% of the way to the day mean, never all the way", () => {
    expect(matchLab(night.mean, night, day, 1)[0]).toBeCloseTo(20 + 0.6 * 50, 6);
    expect(matchLab(night.mean, night, day, 1)).toEqual(matchLab(night.mean, night, day, MATCH_STRENGTH_MAX));
    expect(matchLab(night.mean, night, day, 0)).toEqual(night.mean);
  });
  it("the spread ratio is bounded (a flat clip is not stretched 10x)", () => {
    const flat: LabStats = { mean: [50, 0, 0], std: [1, 1, 1] };
    const v = matchLab([60, 0, 0], flat, { mean: [50, 0, 0], std: [10, 10, 10] }, 0.6);
    expect(v[0]).toBeCloseTo(60 + 0.6 * (50 + 10 * 2 - 60), 6); // ratio capped at 2
  });
});

describe("editor pass look: the A7 grade v2, same LUT as modal/finish_core.build_lut", () => {
  // reference values: finish_core.build_lut(33) computed locally with numpy 2.2.3 (2026-11-22), indices [r][g][b]
  const REF: [number[], number[]][] = [
    [[0, 0, 0], [0.010754, 0.022, 0.033246]],
    [[32, 32, 32], [0.981654, 0.973958, 0.959666]],
    [[16, 16, 16], [0.517631, 0.517631, 0.517631]],
    [[8, 8, 8], [0.267191, 0.269936, 0.272681]],
    [[28, 28, 28], [0.897763, 0.892014, 0.881337]],
    [[32, 0, 0], [1.0, 0.023597, 0.027506]],
    [[0, 32, 0], [0.078367, 1.0, 0.071541]],
    [[0, 0, 32], [0.001572, 0.010107, 1.0]],
    [[30, 20, 12], [0.978263, 0.658685, 0.401567]],
    [[5, 10, 25], [0.179097, 0.326977, 0.769076]],
    [[20, 14, 10], [0.634805, 0.450013, 0.326819]],
    [[31, 31, 0], [0.978859, 0.972701, 0.08186]],
  ];
  const lut = gradeLut();
  it("matches the Python LUT at sampled grid points (1e-5) and in total", () => {
    for (const [[r, g, b], want] of REF) lutAt(lut, r!, g!, b!).forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 5));
    expect(lut.data.reduce((a, v) => a + v, 0)).toBeCloseTo(56522.97737734346, 1);
  });
  it("lifts black to the toe (0.022), as grade v2 asks", () => {
    expect(gradeRgb([0, 0, 0])[1]).toBeCloseTo(0.022, 6);
  });
  it("writes a .cube with red fastest", () => {
    const cube = lutToCube(gradeLut(2), "t").split("\n");
    expect(cube.slice(0, 4)).toEqual(['TITLE "t"', "LUT_3D_SIZE 2", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"]);
    expect(cube[5]).toBe(lutAt(gradeLut(2), 1, 0, 0).map((v) => v.toFixed(6)).join(" ")); // second line: r=1, g=0, b=0
    expect(cube).toHaveLength(4 + 8 + 1);
  });
});
