import { describe, expect, it, vi } from "vitest";
import { PRODUCT_CHECK_SYSTEM, productCheckPrompt } from "@frameloop/llm";
import { checkProducts } from "./productGate";
import { productImageLine } from "./prompt";

const reading = { present: true, count: 1, labelText: "ORTHFIELD COLD BREW OAT LATTE", labelFacing: "toward", coveredBy: "fingers", shapeMatches: true, colourMatches: true, deformed: false };

describe("E2 product gate", () => {
  it("prevention: the product's Image line pins label text and keeps fingers off it", () => {
    const l = productImageLine(2, "NORTHFIELD can", "NORTHFIELD COLD BREW OAT LATTE");
    expect(l).toMatch(/^Image 2 is the product \(NORTHFIELD can\)/);
    expect(l).toContain('reads exactly "NORTHFIELD COLD BREW OAT LATTE"');
    expect(l).toContain("no fingers, hands or objects over it");
  });
  it("reads each product with the frame + its photo, and code turns the reading into retake reasons", async () => {
    const structured = vi.fn(async () => ({ value: reading, repairs: 0, model: "gemini-3.5-flash" }));
    const [c] = await checkProducts({ structured } as never, Buffer.from("frame"), [{ name: "NORTHFIELD can", labelText: "NORTHFIELD COLD BREW OAT LATTE", image: Buffer.from("ref") }], { projectId: "p" });
    const req = (structured.mock.calls[0] as unknown[])[1] as { images: unknown[]; prompt: string; purpose: string };
    expect(req.images).toHaveLength(2);
    expect(req.purpose).toBe("product_check");
    expect(c!.problems[0]).toMatch(/label is partly hidden.*covered by fingers/);
  });
  it("the judge is never told the label text (it must transcribe, not confirm)", () => {
    expect(productCheckPrompt({ name: "NORTHFIELD can" })).not.toMatch(/COLD BREW/);
    expect(PRODUCT_CHECK_SYSTEM).toMatch(/LEAVE THEM OUT/);
  });
});
