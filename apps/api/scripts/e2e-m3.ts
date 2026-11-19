/**
 * Milestone 3 acceptance check, against a running api + worker (mock mode):
 * 1. generate a small graph end to end; credits hold -> capture
 * 2. double-click with the same Idempotency-Key creates one job
 * 3. a forced failure ("[fail]" in the prompt) releases the credits
 * 4. editing a node then regenerating stale only touches the stale nodes
 * Run: pnpm --filter @frameloop/api e2e:m3
 */
import { randomUUID } from "node:crypto";

const API = process.env.API_URL ?? "http://localhost:4000";
const H = { Authorization: `Bearer ${process.env.DEV_API_TOKEN ?? "dev-token"}`, "Content-Type": "application/json" };

async function call<T = any>(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(`${API}${path}`, { method, headers: { ...H, ...extra }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: (await res.json()) as T };
}
function check(ok: boolean, label: string): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) process.exitCode = 1;
}
const balance = async () => (await call("GET", "/credits")).data.available as number;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(projectId: string, ids: string[], done: (s: string) => boolean, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { data } = await call("GET", `/projects/${projectId}`);
    const statuses = ids.map((id) => data.nodes.find((n: any) => n.id === id).status as string);
    if (statuses.every(done)) return statuses;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${ids.join(",")}`);
}

async function main() {
  const project = (await call("POST", "/projects", { title: `e2e m3 ${new Date().toISOString()}` })).data;
  const add = async (type: string, params: object) => (await call("POST", `/projects/${project.id}/nodes`, { type, params })).data.id as string;
  const link = (from: string, to: string) => call("POST", "/edges", { fromNodeId: from, toNodeId: to });

  const char = await add("character_sheet", { description: "a woman in a red jacket" });
  const loc = await add("location_ref", { description: "rainy rooftop at night" });
  const kf = await add("shot_keyframe", { action: "she looks over the edge", camera: "wide" });
  const vid = await add("shot_video", { motionPrompt: "slow push in", durationSec: 3 });
  await link(char, kf); await link(loc, kf); await link(kf, vid);

  // 1 + 2: generate everything; send the same request twice (double-click)
  const before = await balance();
  const key = randomUUID();
  const [r1, r2] = await Promise.all([
    call("POST", `/projects/${project.id}/regenerate-stale?scope=all`, undefined, { "Idempotency-Key": key }),
    call("POST", `/projects/${project.id}/regenerate-stale?scope=all`, undefined, { "Idempotency-Key": key }),
  ]);
  check(r1.status === 202 && r1.data.jobIds.length === 4, `4 jobs created (got ${r1.data.jobIds?.length})`);
  check(JSON.stringify([...r1.data.jobIds].sort()) === JSON.stringify([...r2.data.jobIds].sort()), "same Idempotency-Key twice -> same jobs, no duplicates");
  const estimate = r1.data.estimatedCredits as number;
  check((await balance()) === before - estimate, `credits held: ${before} -> ${before - estimate}`);

  const statuses = await waitFor(project.id, [char, loc, kf, vid], (s) => s === "succeeded" || s === "failed");
  check(statuses.every((s) => s === "succeeded"), `graph generated end to end: ${statuses.join(", ")}`);
  const credits = (await call("GET", "/credits")).data;
  const captures = credits.entries.filter((e: any) => r1.data.jobIds.includes(e.jobId) && e.type === "capture");
  check(captures.length === 4 && (await balance()) === before - estimate, `holds captured (${captures.length} captures, balance ${await balance()})`);

  // single-node double-click
  const fkf = await add("shot_keyframe", { action: "[fail] he falls", camera: "close" });
  await link(char, fkf);
  const k2 = randomUUID();
  const [g1, g2] = await Promise.all([
    call("POST", `/nodes/${fkf}/generate`, undefined, { "Idempotency-Key": k2 }),
    call("POST", `/nodes/${fkf}/generate`, undefined, { "Idempotency-Key": k2 }),
  ]);
  check(g1.status === 202 && g1.data.jobId === g2.data.jobId, "double-click on one node -> one job");

  // 3: forced failure releases the hold
  const mid = await balance();
  const [failed] = await waitFor(project.id, [fkf], (s) => s === "succeeded" || s === "failed");
  check(failed === "failed", "forced failure marks the node failed");
  check((await balance()) === mid + 5, `credits released after failure (balance back to ${await balance()})`);

  // 4: edit the location -> only kf + vid + loc go stale -> regenerate only those
  const patch = (await call("PATCH", `/nodes/${loc}`, { params: { description: "sunny rooftop" } })).data;
  check([loc, kf, vid].every((id) => patch.staleNodeIds.includes(id)) && !patch.staleNodeIds.includes(char), `edit marks ${patch.staleNodeIds.length} stale, char untouched`);
  const regen = await call("POST", `/projects/${project.id}/regenerate-stale`, undefined, { "Idempotency-Key": randomUUID() });
  check(regen.data.jobIds.length === 3, `regenerate-stale creates 3 jobs (got ${regen.data.jobIds.length})`);
  const again = await waitFor(project.id, [loc, kf, vid], (s) => s === "succeeded" || s === "failed");
  check(again.every((s) => s === "succeeded"), "stale nodes regenerated");

  // never pay twice: generating a node that is already current reuses its output
  const reuse = await call("POST", `/nodes/${char}/generate`, undefined, { "Idempotency-Key": randomUUID() });
  check(reuse.status === 200 && reuse.data.reused === true, "up-to-date node -> reused, no job, no charge");

  // 402 when credits run out is covered by the ledger tests
  console.log(`\nproject ${project.id}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
