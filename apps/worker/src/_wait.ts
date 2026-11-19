import { kaggle, kaggleConfigFromEnv } from "@frameloop/providers";
import { loadEnv } from "@frameloop/db";
loadEnv();
const cfg = kaggleConfigFromEnv(process.env);
void (async () => {
  const t0 = Date.now();
  for (;;) {
    const s = (await kaggle(cfg, ["kernels", "status", "shayancodes/frameloop-weights"]).catch((e: Error) => e.message)).trim();
    if (!/RUNNING|QUEUED/i.test(s)) { console.log(`${((Date.now() - t0) / 60000).toFixed(1)} min: ${s}`); break; }
    if (Date.now() - t0 > 90 * 60_000) { console.log("still running after 90 min"); break; }
    await new Promise((r) => setTimeout(r, 60_000));
  }
})();
