import { describe, expect, it } from "vitest";
import { isResourceOutage } from "./outage";

describe("resource outage (plain UI line instead of provider errors)", () => {
  it("Gemini 503, quota, Claude cap and the combined fallback error are outages", () => {
    // verbatim shape of the 503 the owner saw on 2026-11-22 (Planning storyboard)
    expect(isResourceOutage(new Error('Gemini is unavailable ({"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}) and the fallback failed: Claude daily cap reached (all projects, today, CLAUDE_MAX_USD): $4.1940 of $0.5 spent'))).toBe(true);
    expect(isResourceOutage(Object.assign(new Error("x"), { name: "BudgetExceededError" }))).toBe(true);
    expect(isResourceOutage(Object.assign(new Error("x"), { name: "ModelExhaustedError" }))).toBe(true);
    expect(isResourceOutage(Object.assign(new Error("x"), { status: 503 }))).toBe(true);
  });
  it("a real planning error is not an outage (it keeps its own message)", () => {
    expect(isResourceOutage(new Error("plan failed validation: shot s3 has no characters"))).toBe(false);
    expect(isResourceOutage(new Error("400 bad request"))).toBe(false);
  });
});
