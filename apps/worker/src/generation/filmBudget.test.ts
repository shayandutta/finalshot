import { describe, expect, it } from "vitest";
import { filmHasRoom } from "./filmBudget";

const prisma = (spend: number) => ({ $queryRaw: async () => [{ spend }] }) as never;

describe("filmHasRoom (retakes stay under FILM_BUDGET_USD)", () => {
  it("allows a second take only while the film stays under the cap", async () => {
    // film spent $3.20 elsewhere, this job's first take $1.51, one more take $1.51 -> $6.22 > $6
    expect((await filmHasRoom({ prisma: prisma(3.2) }, "p", "j", { takeUsd: 1.51, spentThisJobUsd: 1.51, capUsd: 6 })).ok).toBe(false);
    expect((await filmHasRoom({ prisma: prisma(2.0) }, "p", "j", { takeUsd: 1.51, spentThisJobUsd: 1.51, capUsd: 6 })).ok).toBe(true);
  });
  it("free / own-credit takes always have room", async () => {
    expect((await filmHasRoom({ prisma: prisma(99) }, "p", "j", { takeUsd: 0, spentThisJobUsd: 0, capUsd: 6 })).ok).toBe(true);
  });
});
