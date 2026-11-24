import { describe, expect, it } from "vitest";
import { bindByName, LibraryItemBody, mentionNote, mentionRole, parseMentions, resolveMentions } from "./library";

describe("parseMentions", () => {
  it("finds @handles, lowercased, unique, in order; e-mail addresses are not mentions", () => {
    expect(parseMentions("@Maya drinks @northfield at dawn, then @maya smiles. mail me@x.com")).toEqual(["maya", "northfield"]);
    expect(parseMentions("(@lake-house) and @a")).toEqual(["lake-house"]);
  });
});

describe("resolveMentions", () => {
  it("replaces known handles with names, leaves unknown ones", () => {
    expect(resolveMentions("@maya drinks @northfield near @nobody", [{ handle: "maya", name: "Maya" }, { handle: "northfield", name: "Northfield can" }])).toBe("Maya drinks Northfield can near @nobody");
  });
});

describe("roles and notes", () => {
  it("each kind has a fixed role", () => {
    expect([mentionRole("actor"), mentionRole("product"), mentionRole("location"), mentionRole("style"), mentionRole("logo")]).toEqual(["character", "subject", "location", "style", null]);
  });
  it("the product note carries the exact label text and the name to keep", () => {
    const n = mentionNote({ handle: "northfield", kind: "product", name: "Northfield can", description: "sage-green slim can", labelText: "NORTHFIELD COLD BREW" });
    expect(n).toContain('named exactly "Northfield can"');
    expect(n).toContain('label reads "NORTHFIELD COLD BREW"');
  });
});

describe("bindByName", () => {
  const chars = [{ id: "c1", name: "The Barista" }, { id: "c2", name: "Maya" }];
  it("exact name first, then contains, then the first free one", () => {
    expect(bindByName("Maya", chars, new Set())).toBe("c2");
    expect(bindByName("maya", [{ id: "c3", name: "Maya Chen" }], new Set())).toBe("c3");
    expect(bindByName("Zoe", chars, new Set(["c1"]))).toBe("c2");
    expect(bindByName("Zoe", chars, new Set(["c1", "c2"]))).toBeUndefined();
  });
});

describe("LibraryItemBody", () => {
  it("normalises the handle and rejects bad ones", () => {
    expect(LibraryItemBody.parse({ kind: "actor", handle: " Maya ", name: "Maya", assetId: "a1" }).handle).toBe("maya");
    expect(() => LibraryItemBody.parse({ kind: "actor", handle: "-x", name: "X", assetId: "a1" })).toThrow();
  });
});
