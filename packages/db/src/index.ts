import { PrismaClient } from "../generated/client";

export * from "../generated/client";
export { loadEnv } from "./env";
export * from "./ledger";
export * from "./graphHashes";
export * from "./storage";
export * from "./transfer";
export * from "./continuityJobs";

// The single dev user (SPEC §2). Auth can replace this later.
export const DEV_USER_ID = "dev-user";

/** Create a Prisma client. Each process (api, worker) creates exactly one. */
export function createPrisma(): PrismaClient {
  return new PrismaClient();
}
export * from "./pipeline";
