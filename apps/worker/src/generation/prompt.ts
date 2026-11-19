import type { GenInput } from "@frameloop/providers";
import type { NodeType } from "@frameloop/shared";

interface NodeLike {
  type: string;
  params: unknown;
  seed: number;
}

const WIDTH = 832; // matches the video size (SPEC_ADDENDUM A4)
const HEIGHT = 480;

const p = (n: NodeLike) => n.params as Record<string, string | number | undefined>;

/**
 * Turn a node + its parents into a model prompt. Parent descriptions are
 * written into the prompt, and parent images are passed as references, so
 * the character looks the same in every shot.
 */
export function buildPrompt(node: NodeLike, parents: NodeLike[]): string {
  const params = p(node);
  switch (node.type as NodeType) {
    case "character_sheet":
      return `Character reference sheet, front, side and back views, plain background. ${params.description}. ${params.style ?? ""}`.trim();
    case "location_ref":
      return `Establishing shot, no people. ${params.description}`;
    case "shot_keyframe": {
      const chars = parents.filter((x) => x.type === "character_sheet").map((x) => p(x).description);
      const loc = parents.find((x) => x.type === "location_ref");
      return [
        `${String(params.camera).replace("_", " ")} shot.`,
        `${params.action}.`,
        chars.length ? `Characters: ${chars.join("; ")}.` : "",
        loc ? `Location: ${p(loc).description}.` : "",
      ].filter(Boolean).join(" ");
    }
    case "shot_video":
      return String(params.motionPrompt);
    default:
      return "";
  }
}

export function buildGenInput(node: NodeLike, parents: NodeLike[], refImages: Buffer[]): GenInput {
  const params = node.params as Record<string, unknown>;
  return {
    nodeType: node.type as NodeType,
    prompt: buildPrompt(node, parents),
    seed: node.seed,
    width: WIDTH,
    height: HEIGHT,
    durationSec: typeof params.durationSec === "number" ? params.durationSec : undefined,
    refImages,
    params,
  };
}
