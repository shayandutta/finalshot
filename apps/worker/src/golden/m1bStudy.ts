/**
 * Memory M1b parameter study (docs/ENTERPRISE_PLAN.md §7; Shayan 2026-11-24 "go"). One fictional scene per use case,
 * one parameter changed at a time from a baseline, Gemini 3 Pro Image, rated BLIND by the approver (shuffled codes; the
 * key is written separately). Levels come from the market research (Kantar, NIQ, Meta, TikTok, Getty, System1): see
 * docs/ENTERPRISE_PLAN.md §7 / the M1b report. Every call lands in the spend ledger. Cap: M1B_CAP_USD (default 4.25).
 *   LEDGER=<main repo>/out/spend/ledger.jsonl OUT=<dir> pnpm --filter @frameloop/worker exec tsx src/golden/m1bStudy.ts
 * Re-runnable: finished images are skipped.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadEnv } from "@frameloop/db";
import { appendGeminiImageSpend, createGeminiImageApi, GeminiImageClient, ledgerPath, vertexCap, vertexFromEnv, vertexSpentUsd } from "@frameloop/llm";

const MODEL = "gemini-3-pro-image";
const REAL = "Real exposure as a camera records it: natural colours, not HDR, highlights roll off and shadows stay dark; an ordinary, unposed moment, not a postcard. No text, captions or watermarks other than the printed can label.";

// ---------- the fictional product (made first, then used as a reference) ----------
const PRODUCT_PROMPT = "Product photograph of a fictional drink can on a plain light grey background, front view, soft studio light. A 330 ml slim aluminium can, matte sage-green body, a cream-coloured band around the middle with the word NORTHFIELD in bold black capitals, and below it in smaller black capitals COLD BREW OAT LATTE. A small black mountain line icon above the word. Clean, sharp, true colours. No other text.";

// ---------- A: social ad, 9:16 ----------
export type Lv = Record<string, string>;
export const A_BASE: Lv = {
  polish: "Shot on a phone, vertical, like a real person's social video frame: slightly imperfect framing, phone-lens look",
  light: "soft daylight from a kitchen window to one side",
  grade: "neutral, slightly muted natural colours",
  framing: "close-up from the chest up, 35mm-equivalent, her face and the can both in the frame",
  gaze: "looking straight into the camera with a small genuine smile",
  texture: "visible skin texture and pores, a few flyaway hairs, faint natural grain",
  product: "holding the can in one hand near her face, label turned to camera, about to take a sip",
  setting: "an ordinary lived-in home kitchen behind her, slightly out of focus",
};
const A_VARY: Record<string, string[]> = {
  polish: ["Polished editorial photograph, magazine quality, careful composition", "Cinematic film still, anamorphic feel, shallow depth of field"],
  light: ["hard direct on-camera flash, crisp shadow behind her, night-time snapshot feel", "low warm golden-hour sun from behind, gentle rim light on her hair"],
  grade: ["warm colour grade, creamy skin tones", "bright, highly saturated punchy colours"],
  framing: ["medium-wide environmental shot on a 24mm-equivalent lens, her whole upper body and much of the room visible"],
  gaze: ["candid, looking off to the side mid-laugh, not at the camera"],
  texture: ["flawless smooth retouched skin, perfectly clean image, no grain"],
  product: ["the can standing on the counter in front of her as a hero packshot in sharp focus, she is softly behind it"],
  setting: ["a plain seamless studio backdrop in light grey", "a busy city street on a sunny morning behind her"],
};

// ---------- B: brand hero, 16:9 ----------
export const B_BASE: Lv = {
  scene: "Wide cinematic frame: the same woman sits on the tailgate of an old car parked at the edge of a quiet lake at dawn, holding the can, looking out over the water; mist on the water",
  light: "low golden sun just above the hills, warm side light",
  grade: "muted film colour, soft contrast, fine film grain",
  lens: "35mm lens, environmental, she fills a third of the frame, rule of thirds",
};
const B_VARY: Record<string, string[]> = {
  light: ["practical low-key light: dusk, the only light from the car's interior lamp and the sky's last blue", "flat overcast daylight, soft and even"],
  grade: ["warm golden colour grade", "teal-and-orange blockbuster colour grade"],
  lens: ["85mm lens close-up of her face and the can, background melted into soft blur"],
};

// ---------- C: short film, 16:9 (no product) ----------
const C_BASE: Lv = {
  scene: "Film still: the same woman stands alone at a rain-streaked bus stop at night, waiting, hands in her coat pockets, thinking",
  light: "motivated light: the bus-stop's cold fluorescent tube above her and a warm shop sign across the street",
  texture: "35mm film grain, slight halation on the lights",
  lens: "24mm lens, wide, the empty street around her",
};
const C_VARY: Record<string, string[]> = {
  light: ["flat even light on everything, no clear source"],
  texture: ["clean digital image, no grain, no halation"],
  lens: ["85mm lens close-up of her face, the street lights as soft bokeh"],
};

interface Item { id: string; useCase: "A" | "B" | "C"; param: string; level: string; prompt: string; aspect: "9:16" | "16:9"; refs: ("person" | "product")[] }

const PERSON_REF = "Image 1 is the woman: keep her face, hair and build exactly; her clothes may change to fit the scene.";
const PRODUCT_REF = (n: number) => `Image ${n} is the NORTHFIELD can: keep its shape, sage-green colour, cream band and printed label text exactly.`;

export function aPrompt(v: Lv): string {
  return [PERSON_REF, PRODUCT_REF(2), `${v.polish}. A woman in her late twenties, ${v.gaze}, ${v.product}.`, `Framing: ${v.framing}.`, `Setting: ${v.setting}.`, `Light: ${v.light}.`, `Colour: ${v.grade}.`, `Texture: ${v.texture}.`, REAL].join(" ");
}
export function bPrompt(v: Lv): string {
  return [PERSON_REF, PRODUCT_REF(2), `${v.scene}.`, `Lens: ${v.lens}.`, `Light: ${v.light}.`, `Colour: ${v.grade}.`, REAL].join(" ");
}
function cPrompt(v: Lv): string {
  return [PERSON_REF, `${v.scene}.`, `Lens: ${v.lens}.`, `Light: ${v.light}.`, `Texture: ${v.texture}.`, REAL.replace(" other than the printed can label", "")].join(" ");
}

function oneAtATime(uc: Item["useCase"], base: Lv, vary: Record<string, string[]>, build: (v: Lv) => string, aspect: Item["aspect"], refs: Item["refs"]): Item[] {
  const out: Item[] = [{ id: `${uc}-base`, useCase: uc, param: "baseline", level: "baseline", prompt: build(base), aspect, refs }];
  for (const [param, levels] of Object.entries(vary)) {
    levels.forEach((level, i) => out.push({ id: `${uc}-${param}-${i + 1}`, useCase: uc, param, level, prompt: build({ ...base, [param]: level }), aspect, refs }));
  }
  return out;
}

export function studyItems(): Item[] {
  return [
    ...oneAtATime("A", A_BASE, A_VARY, aPrompt, "9:16", ["person", "product"]),
    ...oneAtATime("B", B_BASE, B_VARY, bPrompt, "16:9", ["person", "product"]),
    ...oneAtATime("C", C_BASE, C_VARY, cPrompt, "16:9", ["person"]),
  ];
}

/** Deterministic shuffle (seeded) so the blind codes are stable across re-runs. */
export function shuffled<T>(xs: T[], seed: number): T[] {
  const a = [...xs];
  let s = seed;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

async function main() {
  loadEnv();
  const v = vertexFromEnv();
  if (!v) throw new Error("GEMINI_BACKEND is not vertex");
  const ledger = process.env.LEDGER ?? ledgerPath();
  const out = process.env.OUT ?? join(process.cwd(), "out", "memory", "m1b");
  const cap = Number(process.env.M1B_CAP_USD ?? 4.25);
  const portraitPath = process.env.PORTRAIT ?? "";
  if (!existsSync(portraitPath)) throw new Error("PORTRAIT (fictional reference portrait) not found");
  mkdirSync(join(out, "img"), { recursive: true });
  const start = vertexSpentUsd(ledger);
  const client = new GeminiImageClient({
    factory: () => createGeminiImageApi(v),
    budget: { capUsd: Math.min(vertexCap(), start + cap), spentUsd: () => vertexSpentUsd(ledger), onSpend: (s) => appendGeminiImageSpend(ledger, { item: `memory M1b ${s.item}`, costUsd: s.costUsd }) },
  });
  console.log(`vertex spent before $${start.toFixed(2)} | study cap $${cap} | global cap $${vertexCap()}`);
  const gen = async (id: string, prompt: string, refs: Buffer[], aspect: "9:16" | "16:9" | "1:1") => {
    const file = join(out, "img", `${id}.png`);
    if (existsSync(file)) return readFileSync(file);
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await client.generate({ model: MODEL, prompt, refs: refs.map((bytes) => ({ bytes })), aspectRatio: aspect, imageSize: "2K", item: id });
        writeFileSync(file, r.image);
        console.log(`${id} $${r.costUsd.toFixed(3)}`);
        return r.image;
      } catch (e) {
        const msg = String((e as Error).message);
        if (attempt < 4 && /429|RESOURCE_EXHAUSTED|transient|503|500/i.test(msg)) { console.log(`${id} busy, retry ${attempt} in ${20 * attempt}s`); await new Promise((r) => setTimeout(r, 20_000 * attempt)); continue; }
        throw e;
      }
    }
  };
  const person = readFileSync(portraitPath);
  const product = await gen("product", PRODUCT_PROMPT, [], "1:1");
  const items = studyItems();
  writeFileSync(join(out, "prompts.json"), JSON.stringify({ product: PRODUCT_PROMPT, items }, null, 2));
  for (const it of items) {
    try {
      await gen(it.id, it.prompt, it.refs.map((r) => (r === "person" ? person : product)), it.aspect);
    } catch (e) {
      console.error(`${it.id} FAILED: ${String((e as Error).message).slice(0, 200)}`);
    }
  }
  // blind codes per use case: shuffled, key kept apart
  const key: Record<string, { id: string; param: string; level: string }> = {};
  for (const uc of ["A", "B", "C"] as const) {
    shuffled(items.filter((i) => i.useCase === uc), 20261124 + uc.charCodeAt(0)).forEach((it, n) => { key[`${uc}${String(n + 1).padStart(2, "0")}`] = { id: it.id, param: it.param, level: it.level }; });
  }
  writeFileSync(join(out, "KEY-do-not-open.json"), JSON.stringify(key, null, 2));
  console.log(`spent this run $${(vertexSpentUsd(ledger) - start).toFixed(3)}`);
}

if (process.argv[1]?.endsWith("m1bStudy.ts")) main().catch((e) => { console.error(`m1b failed: ${String((e as Error).message).slice(0, 300)}`); process.exit(1); });
