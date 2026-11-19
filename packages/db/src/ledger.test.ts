import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { loadEnv } from "./env";
import { createPrisma } from "./index";
import { availableCredits, captureCredits, holdCredits, InsufficientCreditsError, releaseCredits } from "./ledger";

loadEnv();
const prisma = createPrisma();
const userId = `ledger-test-${randomUUID()}`;
let projectId = "";
let nodeId = "";

/** A job row to attach holds to (CreditEntry.jobId is a foreign key). */
async function newJob() {
  const job = await prisma.job.create({
    data: { projectId, nodeId, kind: "generation", provider: "mock", costEstimate: 0, inputHash: "h", idempotencyKey: randomUUID() },
  });
  return job.id;
}

beforeAll(async () => {
  await prisma.user.create({ data: { id: userId, name: "ledger test" } });
  await prisma.creditEntry.create({ data: { userId, type: "grant", amount: 100, idempotencyKey: `grant:${userId}` } });
  projectId = (await prisma.project.create({ data: { userId, title: "ledger" } })).id;
  nodeId = (await prisma.node.create({ data: { projectId, type: "location_ref", params: {}, provider: "mock", modelId: "mock:image", seed: 1 } })).id;
});

afterAll(async () => {
  await prisma.creditEntry.deleteMany({ where: { userId } });
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("ledger", () => {
  it("hold -> capture: credits are spent once", async () => {
    const jobId = await newJob();
    await prisma.$transaction((tx) => holdCredits(tx, { userId, jobId, amount: 30 }));
    expect(await availableCredits(prisma, userId)).toBe(70);

    expect(await prisma.$transaction((tx) => captureCredits(tx, { jobId, amount: 30 }))).toBe("settled");
    expect(await availableCredits(prisma, userId)).toBe(70);

    // capturing again changes nothing (idempotent)
    expect(await prisma.$transaction((tx) => captureCredits(tx, { jobId, amount: 30 }))).toBe("already-settled");
    expect(await availableCredits(prisma, userId)).toBe(70);
  });

  it("hold -> release: a failed job costs nothing", async () => {
    const jobId = await newJob();
    await prisma.$transaction((tx) => holdCredits(tx, { userId, jobId, amount: 20 }));
    expect(await availableCredits(prisma, userId)).toBe(50);

    await prisma.$transaction((tx) => releaseCredits(tx, { jobId }));
    expect(await availableCredits(prisma, userId)).toBe(70);

    // a late capture after release is ignored: never charge a failed job
    expect(await prisma.$transaction((tx) => captureCredits(tx, { jobId, amount: 20 }))).toBe("already-settled");
    expect(await availableCredits(prisma, userId)).toBe(70);
  });

  it("rejects a hold larger than the available balance, and writes nothing", async () => {
    const jobId = await newJob();
    await expect(prisma.$transaction((tx) => holdCredits(tx, { userId, jobId, amount: 71 }))).rejects.toBeInstanceOf(InsufficientCreditsError);
    expect(await prisma.creditEntry.count({ where: { jobId } })).toBe(0);
  });

  it("concurrent holds cannot overdraw (user row lock)", async () => {
    const jobs = await Promise.all([newJob(), newJob(), newJob()]);
    // 70 available, three holds of 30: exactly two may succeed
    const results = await Promise.allSettled(
      jobs.map((jobId) => prisma.$transaction((tx) => holdCredits(tx, { userId, jobId, amount: 30 }))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(await availableCredits(prisma, userId)).toBe(10);
  });

  it("a second hold for the same job is rejected by the idempotency key", async () => {
    const jobId = await newJob();
    await prisma.$transaction((tx) => releaseCredits(tx, { jobId })); // no hold yet: no-op
    await prisma.$transaction((tx) => holdCredits(tx, { userId, jobId, amount: 1 }));
    await expect(prisma.$transaction((tx) => holdCredits(tx, { userId, jobId, amount: 1 }))).rejects.toThrow();
  });
});
