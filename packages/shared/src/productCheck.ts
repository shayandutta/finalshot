/**
 * E2 product fidelity (docs/ENTERPRISE_PLAN.md §4): a brand's product must look right in every frame. The vision judge
 * only READS the frame (what text is visible, what covers the label, shape/colour vs the reference); this module
 * decides, in code, against what the brand said is printed on it. M1b showed the failure: fingers over the label
 * ("ORTHFIELD" for "NORTHFIELD").
 */

export type LabelStatus = "exact" | "partly_hidden" | "misspelled" | "unreadable";

export interface LabelMatch {
  status: LabelStatus;
  /** expected words not found intact */
  missing: string[];
  /** read words that look like an expected word but are spelled differently (a model typo on the product) */
  wrong: { expected: string; read: string }[];
}

const norm = (t: string): string[] => t.toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);

export function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1); // transposition
    }
  }
  return d[a.length]![b.length]!;
}

/**
 * Compare the label text the brand prints with the text the judge read. A read word that is a cut-off piece of an
 * expected word (a hand or the frame edge hides letters) = partly hidden; a word that is close but not a piece of it
 * (letters swapped, changed, added) = misspelled, the worse failure (a brand can never ship a misspelled name).
 */
export function labelMatch(expected: string, read: string): LabelMatch {
  const want = norm(expected);
  const got = norm(read);
  if (!want.length) return { status: "exact", missing: [], wrong: [] };
  if (!got.length) return { status: "unreadable", missing: want, wrong: [] };
  const missing: string[] = [];
  const wrong: LabelMatch["wrong"] = [];
  for (const w of want) {
    if (got.includes(w)) continue;
    missing.push(w);
    const near = got
      .filter((g) => !(g.length >= 2 && w.includes(g)))
      .map((g) => ({ g, d: editDistance(w, g) }))
      .filter((x) => x.g.length >= 3 && x.d <= Math.max(1, Math.floor(w.length / 4)))
      .sort((a, b) => a.d - b.d)[0];
    if (near) wrong.push({ expected: w, read: near.g });
  }
  const status: LabelStatus = wrong.length ? "misspelled" : missing.length ? "partly_hidden" : "exact";
  return { status, missing, wrong };
}

/** What the judge reports for one product in one frame (it reads; it does not decide). */
export type ProductReading = {
  present: boolean;
  count: number;
  labelText: string; // exactly the letters visible on the product, hidden letters left out
  labelFacing: "toward" | "side" | "away" | "not_visible";
  coveredBy: "nothing" | "hand" | "fingers" | "object" | "frame_edge" | "other";
  shapeMatches: boolean;
  colourMatches: boolean;
  deformed: boolean;
};

export interface ProductExpectation {
  name: string;
  labelText?: string;
  /** the shot means to show the label (a product hero, a pack shot); default true when labelText is given */
  labelRequired?: boolean;
}

/** The problems a reading raises against what the brand expects. Every one is a retake reason (hard). */
export function productProblems(p: ProductExpectation, r: ProductReading): string[] {
  const name = p.name;
  if (!r.present) return [`the ${name} is missing from the frame: show it as in its reference`];
  const out: string[] = [];
  if (r.count > 1) out.push(`the ${name} appears ${r.count} times: show exactly one`);
  if (r.deformed) out.push(`the ${name} is deformed (warped or melted shape): keep its shape exactly as in the reference`);
  if (!r.shapeMatches) out.push(`the ${name}'s shape doesn't match its reference: keep its exact shape and proportions`);
  if (!r.colourMatches) out.push(`the ${name}'s colours don't match its reference: keep its exact colours`);
  const wantLabel = p.labelText && (p.labelRequired ?? true);
  if (wantLabel) {
    if (r.labelFacing === "away" || r.labelFacing === "not_visible") out.push(`the ${name}'s label is not visible: turn the label toward the camera`);
    else {
      const m = labelMatch(p.labelText!, r.labelText);
      if (m.status === "misspelled") out.push(`the ${name}'s label is misspelled (${m.wrong.map((w) => `"${w.read}" for "${w.expected}"`).join(", ")}): print exactly "${p.labelText}"`);
      else if (m.status === "partly_hidden" || m.status === "unreadable") {
        const by = r.coveredBy === "nothing" || r.coveredBy === "other" ? "" : ` (covered by ${r.coveredBy.replace("_", " ")})`;
        out.push(`the ${name}'s label is ${m.status === "unreadable" ? "not readable" : `partly hidden, ${m.missing.join(" ")} not fully visible`}${by}: keep the whole label "${p.labelText}" visible and unobstructed, fingers below it`);
      }
    }
  }
  return out;
}

/** A product reference's params (character_sheet kind "product") as the check needs them; the name is its description's
 *  first clause, short (the judge only uses it to know which object to inspect). */
export function productExpectation(params: { description: string; labelText?: string }): ProductExpectation {
  const name = params.description.split(/[.,;:\n]/)[0]!.trim().replace(/^(a|an|the)\s+/i, "").slice(0, 60) || "product";
  return { name, ...(params.labelText?.trim() ? { labelText: params.labelText.trim() } : {}) };
}
