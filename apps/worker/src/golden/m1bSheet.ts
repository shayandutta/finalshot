/**
 * Memory M1b: the blind sheets. Copies each study image to <DEST>/<code>.png (A01.., B01.., C01..) and tiles one sheet
 * per use case in code order (row-major), so the approver rates by code without seeing the parameter.
 *   OUT=<study dir> DEST=<folder> pnpm --filter @frameloop/worker exec tsx src/golden/m1bSheet.ts
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.env.OUT ?? "";
const dest = process.env.DEST ?? "";
const key = JSON.parse(readFileSync(join(out, "KEY-do-not-open.json"), "utf8")) as Record<string, { id: string }>;
mkdirSync(join(dest, "single"), { recursive: true });
const order: string[] = [];
for (const uc of ["A", "B", "C"]) {
  const codes = Object.keys(key).filter((c) => c.startsWith(uc)).sort();
  const files: string[] = [];
  for (const c of codes) {
    const src = join(out, "img", `${key[c]!.id}.png`);
    if (!existsSync(src)) { console.log(`${c}: missing (generation failed)`); continue; }
    const f = join(dest, "single", `${c}.png`);
    copyFileSync(src, f);
    files.push(f);
    order.push(c);
  }
  const cols = uc === "A" ? 5 : 3;
  const rows = Math.ceil(files.length / cols);
  const w = uc === "A" ? 432 : 768;
  const inputs = files.flatMap((f) => ["-i", f]);
  const scaled = files.map((_, i) => `[${i}:v]scale=${w}:-2,setsar=1[s${i}]`).join(";");
  const layout = files.map((_, i) => `${(i % cols) === 0 ? "0" : Array.from({ length: i % cols }, () => "w0").join("+")}_${Math.floor(i / cols) === 0 ? "0" : Array.from({ length: Math.floor(i / cols) }, () => "h0").join("+")}`).join("|");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...inputs, "-filter_complex", `${scaled};${files.map((_, i) => `[s${i}]`).join("")}xstack=inputs=${files.length}:layout=${layout}:fill=black[o]`, "-map", "[o]", "-frames:v", "1", "-q:v", "3", join(dest, `sheet-${uc}.jpg`)]);
  console.log(`sheet-${uc}.jpg: ${files.length} images, ${cols} per row, ${rows} rows, codes ${codes[0]}..${codes.at(-1)}`);
}
writeFileSync(join(dest, "RATE-ME.txt"), [
  "Rate each image 1-5: 'would I post this / does it look real and appealing?' Reply like: A01 4, A02 2, ...",
  "Sheets read left to right, top to bottom, in code order. Full-size images are in single/.",
  "A = social ad 9:16 (product in hand) | B = brand hero 16:9 | C = short film 16:9", "", ...order,
].join("\n"));
