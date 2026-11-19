import { loadEnv } from "./env";
import { createPrisma, DEV_USER_ID } from "./index";

loadEnv();
const prisma = createPrisma();

/**
 * Seeds the dev user and grants 1000 credits (SPEC §5.6).
 * Safe to run many times: upsert + a fixed idempotencyKey on the grant.
 */
async function main() {
  await prisma.user.upsert({
    where: { id: DEV_USER_ID },
    update: {},
    create: { id: DEV_USER_ID, name: "Dev User" },
  });

  await prisma.creditEntry.upsert({
    where: { idempotencyKey: "seed-grant-dev-user" },
    update: {},
    create: {
      userId: DEV_USER_ID,
      type: "grant",
      amount: 1000,
      idempotencyKey: "seed-grant-dev-user",
    },
  });

  console.log("seeded dev user with 1000 credits");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
