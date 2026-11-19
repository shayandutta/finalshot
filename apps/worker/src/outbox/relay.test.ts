import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createPrisma, loadEnv } from "@frameloop/db";
import { relayOnce, type QueueLike } from "./relay";

loadEnv();
const prisma = createPrisma();
const userId = `relay-test-${randomUUID()}`;
const jobIds: string[] = [];

/** Fake queue: records every add, like BullMQ would receive them. */
function fakeQueue(log: string[]): QueueLike {
  return {
    add: async (_name, _data, opts) => {
      await new Promise((r) => setTimeout(r, 20)); // simulate Redis latency
      log.push(opts.jobId);
    },
  };
}

beforeAll(async () => {
  await prisma.user.create({ data: { id: userId, name: "relay test" } });
  const project = await prisma.project.create({ data: { userId, title: "relay" } });
  const node = await prisma.node.create({
    data: { projectId: project.id, type: "location_ref", params: {}, provider: "mock", modelId: "mock:image", seed: 1 },
  });
  for (let i = 0; i < 10; i++) {
    const job = await prisma.job.create({
      data: { projectId: project.id, nodeId: node.id, kind: "generation", provider: "mock", costEstimate: 1, inputHash: "h", idempotencyKey: randomUUID() },
    });
    await prisma.outbox.create({ data: { jobId: job.id, queue: "generation", payload: { jobId: job.id } } });
    jobIds.push(job.id);
  }
});

afterAll(async () => {
  await prisma.project.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("outbox relay", () => {
  it("two relays running at once enqueue every row exactly once (SKIP LOCKED)", async () => {
    const added: string[] = [];
    const queues = { generation: fakeQueue(added) };
    // small batches so both relays get work at the same time
    const [a, b] = await Promise.all([relayOnce(prisma, queues, 5), relayOnce(prisma, queues, 5)]);

    expect(a + b).toBe(10);
    expect([...added].sort()).toEqual([...jobIds].sort());

    const pending = await prisma.outbox.count({ where: { jobId: { in: jobIds }, status: "pending" } });
    expect(pending).toBe(0);
  });

  it("a second pass finds nothing left to send", async () => {
    const added: string[] = [];
    expect(await relayOnce(prisma, { generation: fakeQueue(added) })).toBe(0);
    expect(added).toEqual([]);
  });

  it("if enqueueing fails, the rows stay pending for the next pass", async () => {
    const job = await prisma.job.create({
      data: { projectId: (await prisma.project.findFirstOrThrow({ where: { userId } })).id, nodeId: (await prisma.node.findFirstOrThrow({ where: { project: { userId } } })).id, kind: "generation", provider: "mock", costEstimate: 1, inputHash: "h", idempotencyKey: randomUUID() },
    });
    await prisma.outbox.create({ data: { jobId: job.id, queue: "generation", payload: { jobId: job.id } } });

    const broken: QueueLike = { add: async () => { throw new Error("redis down"); } };
    await expect(relayOnce(prisma, { generation: broken })).rejects.toThrow("redis down");
    expect(await prisma.outbox.count({ where: { jobId: job.id, status: "pending" } })).toBe(1);
  });
});
