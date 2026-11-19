import type { GenInput } from "@frameloop/providers";
import type { NodeType } from "@frameloop/shared";

interface NodeLike {
  type: string;
  params: unknown;
  seed: number;
}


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
      // ONE front-facing full-body photo. Never a front/side/back sheet: image models copy the
      // layout of reference images, so a 3-view sheet put 3 copies of the man into keyframes.
      return [
        "Full-body photograph of one person standing alone, facing the camera, centred,",
        "the whole body visible from head to shoes, arms relaxed at the sides,",
        "plain light-grey studio backdrop, soft even light, natural skin texture.",
        "Exactly one person, shown once. No text, no labels, no other views or poses.",
        `${params.description}`,
        `${params.style ?? ""}`,
      ].join(" ").trim();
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

/** size comes from the project's aspect ratio (16:9 832x480, 9:16 480x832, 1:1 640x640). */
export function buildGenInput(node: NodeLike, parents: NodeLike[], refImages: Buffer[], size: { width: number; height: number } = { width: 832, height: 480 }): GenInput {
  const params = node.params as Record<string, unknown>;
  return {
    nodeType: node.type as NodeType,
    prompt: buildPrompt(node, parents),
    seed: node.seed,
    width: size.width,
    height: size.height,
    durationSec: typeof params.durationSec === "number" ? params.durationSec : undefined,
    refImages,
    params,
  };
}
