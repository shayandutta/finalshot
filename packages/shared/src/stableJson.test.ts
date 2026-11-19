import { describe, expect, it } from "vitest";
import { stableJson } from "./stableJson";

describe("stableJson", () => {
  it("ignores key order, including nested objects", () => {
    expect(stableJson({ b: 1, a: { d: 2, c: 3 } })).toBe(stableJson({ a: { c: 3, d: 2 }, b: 1 }));
    expect(stableJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it("keeps array order", () => {
    expect(stableJson([1, 2])).not.toBe(stableJson([2, 1]));
  });

  it("drops undefined keys like JSON.stringify", () => {
    expect(stableJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it("throws on values with no stable form", () => {
    expect(() => stableJson({ x: NaN })).toThrow(/non-finite/);
    expect(() => stableJson({ f: () => 1 })).toThrow(/unsupported function/);
  });
});
