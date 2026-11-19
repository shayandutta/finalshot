import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appearanceText, characterDescription, checkShotList, ShotListSchema, type ShotList } from "./shotList";

const base = (): ShotList =>
  ShotListSchema.parse(JSON.parse(readFileSync(join(__dirname, "../../../fixtures/llm/shotlist/default.json"), "utf8")));

const withAction = (action: string, shotIndex = 0, characterIds?: string[]): ShotList => {
  const list = base();
  list.shots[shotIndex] = { ...list.shots[shotIndex]!, action, ...(characterIds ? { characterIds } : {}) };
  return list;
};

describe("locked character appearance", () => {
  it("the fixture plan is valid and every character has an appearance", () => {
    expect(checkShotList(base())).toEqual([]);
    for (const c of base().characters) expect(appearanceText(c.appearance)).toContain("Footwear:");
  });

  it("requires the appearance (schema), so the repair loop asks for it", () => {
    const raw = JSON.parse(JSON.stringify(base())) as { characters: { appearance?: unknown }[] };
    delete raw.characters[0]!.appearance;
    expect(ShotListSchema.safeParse(raw).success).toBe(false);
  });

  it("flags bare feet when the character wears boots", () => {
    const errors = checkShotList(withAction("Mara walks bare feet across the wet rocks."));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/bare feet.*Mara.*dark brown leather boots/);
  });

  it("flags shoes when the character is barefoot", () => {
    const list = withAction("Mara laces her sneakers by the door.");
    list.characters[0]!.appearance.footwear = "barefoot";
    expect(checkShotList(list)[0]).toMatch(/sneakers.*barefoot/);
  });

  it("flags outfit changes and wrong hair colour", () => {
    expect(checkShotList(withAction("Mara takes off her coat and hangs it up."))[0]).toMatch(/outfits are locked/);
    expect(checkShotList(withAction("Mara shakes out her blonde hair."))[0]).toMatch(/blonde hair.*short black hair/);
  });

  it("checks only the character the action names in a two-character shot", () => {
    // shot 3 has both; Tomas has white hair, so "white hair" about Tomas is fine
    expect(checkShotList(withAction("Tomas brushes rain from his white hair.", 2, ["c1", "c2"]))).toEqual([]);
    expect(checkShotList(withAction("Mara brushes rain from her white hair.", 2, ["c1", "c2"]))[0]).toMatch(/Mara/);
  });

  it("puts the appearance into the character sheet description", () => {
    const c = base().characters[0]!;
    expect(characterDescription(c)).toContain(`Outfit: ${c.appearance.outfit}`);
  });
});
