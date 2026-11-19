import type { GenInput } from "@frameloop/providers";
import { motionPrompt, PHOTOGRAPHIC_LOOK, realisticPrompt, type Camera, type NodeType } from "@frameloop/shared";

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
  const desc = (n: NodeLike) => String(p(n).description ?? "").replace(/\.+$/, "");
  switch (node.type as NodeType) {
    case "character_sheet":
      // ONE front-facing full-body photo. Never a front/side/back sheet: image models copy the
      // layout of reference images, so a 3-view sheet put 3 copies of the man into keyframes.
      return realisticPrompt({
        medium: "Full-body 35mm photograph of one person standing alone, facing the camera, centred",
        subject: [desc(node), params.style ? String(params.style) : ""].filter(Boolean).join(". "),
        setting: "Plain light-grey studio backdrop",
        extra: ["The whole body is visible from head to shoes, arms relaxed at the sides", "Exactly one person, shown once. No text, no labels, no other views or poses"],
      });
    case "location_ref":
      return realisticPrompt({ medium: "Candid 35mm film photograph of an empty place", subject: desc(node), camera: "wide", extra: ["No people in the frame"] });
    case "shot_keyframe": {
      const chars = parents.filter((x) => x.type === "character_sheet").map(desc);
      const loc = parents.find((x) => x.type === "location_ref");
      const camera = String(params.camera ?? "medium") as Camera;
      return realisticPrompt({
        subject: `${camera.replace("_", " ")} shot. ${String(params.action ?? "")}${chars.length ? ` The ${chars.length === 1 ? "person" : "people"}: ${chars.join("; ")}` : ""}`,
        setting: loc ? `Setting: ${desc(loc)}` : undefined,
        camera,
        extra: [PHOTOGRAPHIC_LOOK.acting],
      });
    }
    case "shot_video": {
      const kf = parents.find((x) => x.type === "shot_keyframe");
      return motionPrompt(String(params.motionPrompt ?? ""), (kf ? p(kf).camera : undefined) as Camera | undefined);
    }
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
