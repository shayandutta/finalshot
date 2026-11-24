/**
 * E2 product fidelity in the keyframe gate: for every product reference of a shot (character_sheet kind "product"),
 * one vision read of the frame against the product photo, then code decides (productProblems). Every problem is a
 * retake reason. Products without a reference image are skipped (nothing to compare with).
 */
import { z } from "zod";
import { PRODUCT_CHECK_SYSTEM, productCheckPrompt, type LlmClient } from "@frameloop/llm";
import { productProblems, type ProductExpectation, type ProductReading } from "@frameloop/shared";

export const ProductReadingSchema = z.object({
  present: z.boolean(),
  count: z.number().int().min(0).max(20),
  labelText: z.string().max(400),
  labelFacing: z.enum(["toward", "side", "away", "not_visible"]),
  coveredBy: z.enum(["nothing", "hand", "fingers", "object", "frame_edge", "other"]),
  shapeMatches: z.boolean(),
  colourMatches: z.boolean(),
  deformed: z.boolean(),
});

export interface ProductRef extends ProductExpectation { image: Buffer }

export interface ProductCheck { name: string; reading: ProductReading; problems: string[]; model: string }

export async function readProduct(llm: LlmClient, args: { frame: Buffer; product: ProductRef; projectId?: string; model?: string }): Promise<ProductCheck> {
  const { value, model } = await llm.structured(ProductReadingSchema, {
    purpose: "product_check",
    system: PRODUCT_CHECK_SYSTEM,
    prompt: productCheckPrompt({ name: args.product.name }),
    images: [{ mimeType: "image/png", data: args.frame }, { mimeType: "image/png", data: args.product.image }],
    ...(args.projectId ? { projectId: args.projectId } : {}),
    ...(args.model ? { model: args.model } : {}),
  });
  return { name: args.product.name, reading: value, problems: productProblems(args.product, value), model };
}

/** All products of a shot, in parallel. */
export async function checkProducts(llm: LlmClient, frame: Buffer, products: ProductRef[], opts: { projectId?: string; model?: string } = {}): Promise<ProductCheck[]> {
  return Promise.all(products.map((product) => readProduct(llm, { frame, product, ...opts })));
}
