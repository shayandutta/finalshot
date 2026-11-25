import { describe, expect, it } from "vitest";
import { ShotListSchema } from "./shotList";
import { asksForTitleCard, sessionUserText, titleCardFor, titleFromText } from "./titleCard";

describe("ads gap #14: title card decision (code, from the user's text)", () => {
  it("asked only when the text asks for a title", () => {
    expect(asksForTitleCard("A 30 s ad for oat milk with a title card")).toBe(true);
    expect(asksForTitleCard('A short film titled "Blue Hour"')).toBe(true);
    expect(asksForTitleCard("A woman walks through a forest at dusk")).toBe(false);
    expect(asksForTitleCard("The book's title is on the cover")).toBe(false);
  });
  it("the user's own words win; else the planner's titleCard; else the plan title", () => {
    expect(titleFromText('a film titled "Blue Hour" about the sea')).toBe("Blue Hour");
    expect(titleFromText("title: Morning Run. Then a jog.")).toBe("Morning Run");
    expect(titleCardFor('titled "Blue Hour"', { title: "x", titleCard: { text: "Other", style: "sans" } })).toEqual({ text: "Blue Hour", style: "sans" });
    expect(titleCardFor("with a title card", { title: "Plan Title", titleCard: { text: "Planner Title" } })).toEqual({ text: "Planner Title", style: "serif" });
    expect(titleCardFor("with an opening title in sans-serif", { title: "Plan Title" })).toEqual({ text: "Plan Title", style: "sans" });
  });
  it("a planner titleCard the user never asked for is ignored", () => {
    expect(titleCardFor("A dog runs on the beach", { title: "x", titleCard: { text: "Beach Dog", style: "serif" } })).toBeUndefined();
  });
  it("session text: every user message, nothing else", () => {
    expect(sessionUserText([{ role: "user", text: "a dog" }, { role: "assistant", text: "title card" }, { role: "user", text: "add a title card" }])).toBe("a dog\nadd a title card");
    expect(sessionUserText(null)).toBe("");
  });
  it("the plan schema accepts an optional titleCard", () => {
    const shape = (ShotListSchema as unknown as { shape: Record<string, { safeParse(v: unknown): { success: boolean } }> }).shape;
    expect(shape.titleCard!.safeParse({ text: "Blue Hour", style: "serif" }).success).toBe(true);
    expect(shape.titleCard!.safeParse(undefined).success).toBe(true);
    expect(shape.titleCard!.safeParse({ text: "", style: "serif" }).success).toBe(false);
  });
});
