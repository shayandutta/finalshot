import { BadRequestException } from "@nestjs/common";
import type { z } from "zod";

/**
 * Parse untrusted input with a Zod schema. On failure, respond 400 with
 * the list of problems instead of a 500.
 */
export function validate<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new BadRequestException({
      message: "invalid input",
      issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return result.data;
}
