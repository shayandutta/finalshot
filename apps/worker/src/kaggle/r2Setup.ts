import { createTransfer, loadEnv, transferConfigured } from "@frameloop/db";

/** pnpm r2:setup: check the R2 transfer bucket works and set "delete every object after 1 day". */
async function main() {
  loadEnv();
  const env = process.env as Record<string, string>;
  if (!transferConfigured(env)) throw new Error("set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET in .env");
  const t = createTransfer(env as never);
  await t.put("setup/check.txt", Buffer.from("ok"), "text/plain");
  const back = await t.get("setup/check.txt");
  await t.remove("setup/check.txt");
  if (back?.toString() !== "ok") throw new Error("R2 write/read check failed");
  await t.expireAfterOneDay();
  console.log(`R2 bucket ${env.R2_BUCKET}: write/read OK, lifecycle set (objects deleted after 1 day).`);
}
main().catch((err) => { console.error((err as Error).message); process.exitCode = 1; });
