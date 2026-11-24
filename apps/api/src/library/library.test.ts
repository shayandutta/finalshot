import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { LibraryController } from "./library.controller";
import { attachReferences, brandKit, mentionRefs } from "../quickstart/chat.service";

function fakePrisma(asset: Record<string, unknown> | null) {
  return {
    db: {
      userAsset: { findFirst: vi.fn(async () => asset), update: vi.fn(async () => ({})), updateMany: vi.fn(), findMany: vi.fn(async () => []) },
      libraryItem: { findUnique: vi.fn(async () => null), create: vi.fn(async (a: { data: unknown }) => a.data), findMany: vi.fn(async () => []) },
    },
  };
}
const body = { kind: "actor", handle: "Maya", name: "Maya", assetId: "a1" };

describe("library: consent for real people", () => {
  it("an actor without consent is refused", async () => {
    const c = new LibraryController(fakePrisma({ id: "a1", hasFace: true, consentAt: null, description: "" }) as never, {} as never);
    await expect(c.create("u1", body)).rejects.toBeInstanceOf(BadRequestException);
  });
  it("consent given now is recorded on the photo, and the handle is normalised", async () => {
    const p = fakePrisma({ id: "a1", hasFace: true, consentAt: null, description: "" });
    const item = await new LibraryController(p as never, {} as never).create("u1", { ...body, consent: true });
    expect(p.db.userAsset.update).toHaveBeenCalledWith({ where: { id: "a1" }, data: { consentAt: expect.any(Date) } });
    expect(item).toMatchObject({ handle: "maya", kind: "actor", userId: "u1" });
  });
  it("a product photo without a face needs no consent; its label text is kept", async () => {
    const p = fakePrisma({ id: "a1", hasFace: false, consentAt: null, description: "a can" });
    const item = await new LibraryController(p as never, {} as never).create("u1", { kind: "product", handle: "northfield", name: "Northfield can", assetId: "a1", labelText: "NORTHFIELD" });
    expect(p.db.userAsset.update).not.toHaveBeenCalled();
    expect(item).toMatchObject({ labelText: "NORTHFIELD", description: "a can" });
  });
});

describe("@mentions bind by name", () => {
  const plan = { locations: [{ id: "l1" }], characters: [{ id: "c1", name: "The Barista" }, { id: "c2", name: "Maya" }], subjects: [{ id: "s1", name: "Northfield can" }] } as never;
  it("the actor binds to the character with its name, the product to its subject, with its label", () => {
    const refs = mentionRefs([
      { handle: "maya", kind: "actor", name: "Maya", description: "", assetId: "a1", assetKey: "k1" },
      { handle: "northfield", kind: "product", name: "Northfield can", description: "", labelText: "NORTHFIELD", assetId: "a2", assetKey: "k2" },
    ]);
    const r = (attachReferences(plan, refs) as unknown as { references: { targetId?: string; labelText?: string; role: string }[] }).references;
    expect(r.find((x) => x.role === "character")!.targetId).toBe("c2");
    expect(r.find((x) => x.role === "subject")).toMatchObject({ targetId: "s1", labelText: "NORTHFIELD" });
  });
});

describe("E5 brand kit", () => {
  const items = [
    { handle: "northfield", kind: "product" as const, name: "Northfield can", description: "", assetId: "a2", assetKey: "k2" },
    { handle: "nf-logo", kind: "logo" as const, name: "Northfield logo", description: "", assetId: "a3", assetKey: "k3" },
  ];
  it("product photo + logo + the plan's CTA; a logo is never a planner reference", () => {
    expect(brandKit(items, " Try it today ")).toEqual({ productKey: "k2", productName: "Northfield can", logoKey: "k3", cta: "Try it today" });
    expect(mentionRefs(items).map((r) => r.role)).toEqual(["subject"]);
    expect(brandKit([], "x")).toBeUndefined();
  });
});
