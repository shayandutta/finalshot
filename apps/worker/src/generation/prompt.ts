import type { GenInput } from "@frameloop/providers";
import { anchorEditLine, asksForCameraLook, compileKeyframePrompt, compileGeminiKeyframePrompt, compileVideoPrompt, eraLine, extrasLine, eyeLineFor, lifeLine, motionPrompt, realisticPrompt, withRetakeNote, withSpeakingLine, type Camera, type Life, type NodeType, type ResolvedSpec } from "@frameloop/shared";

/**
 * Graph-derived context for a keyframe (never params: params are hashed). lastFrame: the first input image is
 * the previous shot's trimmed last frame (PHASE 4, CONTINUITY_LAST_FRAME=1; generation/lastFrame.ts). anchor: the first
 * input image is the previous shot's keyframe, which this keyframe EDITS (portal film: the shot after a world swap).
 */
/** engine "gemini" (parity P1): Gemini image keyframes get the whole portrait and the Gemini prompt compiler */
export type PromptContext = { priorState?: string; lastFrame?: boolean; anchor?: boolean; engine?: "gemini"; memory?: string[] };

/** The prompt line for the previous shot's last frame (ViMax "Image N" addressing, as the other reference lines). */
export const lastFrameLine = (n: number) => `Image ${n} is the last frame of the previous shot: continue from this exact moment, same place, same light, same person`;

interface NodeLike {
  type: string;
  params: unknown;
  seed: number;
}


const p = (n: NodeLike) => n.params as Record<string, string | number | boolean | string[] | undefined>;
/** A2: a location node's life (set on its params by the API when the place has it). */
/** F: a location node's ensemble extras. */
const extrasOf = (n: NodeLike): string[] | undefined => { const e = (n.params as { extras?: string[] }).extras; return e?.length ? e : undefined; };
const lifeOf = (n: NodeLike): Life | undefined => { const l = (n.params as { life?: Life }).life; return l?.items?.length ? l : undefined; };

/**
 * Turn a node + its parents into a model prompt. Parent descriptions are
 * written into the prompt, and parent images are passed as references, so
 * the character looks the same in every shot.
 */
/**
 * E2 (prevention, the gate is the check): a product reference keeps its exact shape, colours and printed label, and
 * its label stays readable (M1b: fingers covered the brand name).
 */
export function productImageLine(n: number, name: string, labelText?: string): string {
  const label = labelText?.trim() ? `its printed label reads exactly "${labelText.trim()}"` : "its printed label stays exactly as in the photo";
  return `Image ${n} is the product (${name}): keep its exact shape, proportions and colours; ${label}; the label faces the camera, fully readable, with no fingers, hands or objects over it; its position comes from the description below`;
}

export function buildPrompt(node: NodeLike, parents: NodeLike[], ctx: PromptContext = {}): string {
  const params = p(node);
  const desc = (n: NodeLike) => String(p(n).description ?? "").replace(/\.+$/, "");
  switch (node.type as NodeType) {
    case "character_sheet": {
      // ONE identity photo per recurring person/animal/thing. Never a front/side/back sheet: image
      // models copy the layout of reference images, so a 3-view sheet put 3 copies into keyframes.
      const kind = String(params.kind ?? "person");
      const fromPhoto = params.referenceAssetKey ? [`Image 1 is the user's photo: keep this ${kind === "person" ? "person's face, hair, build and clothes" : `${kind}'s exact look, shape and colours`}`] : [];
      // an animal (Desert Sunset item 2): its natural pose, never the person-style front/side/back set. One
      // animal, standing, in full side profile, so the whole body, head and every leg read clearly
      if (kind === "animal") {
        return realisticPrompt({
          medium: "Full-body photograph of one animal standing naturally on all its legs, in full side profile, centred",
          subject: desc(node), setting: "Plain light-grey studio backdrop",
          extra: [...fromPhoto, "The whole animal is visible from head to tail and down to its feet, seen side-on", "Exactly one animal with one head and one body, shown once, the only thing in the frame"],
        });
      }
      if (kind !== "person") {
        return realisticPrompt({
          medium: kind === "product" ? "Studio product photograph of one object, centred" : `Photograph of one ${kind}, whole and centred`,
          subject: desc(node), setting: "Plain light-grey studio backdrop",
          extra: [...fromPhoto, `Exactly one ${kind}, shown once, the only thing in the frame`],
        });
      }
      // ViMax portraits: side and back views are made from the front one (Image 1), same person and clothes
      if (params.view === "side" || params.view === "back") {
        return realisticPrompt({
          medium: `Full-body 35mm photograph of one person standing alone, ${params.view === "side" ? "in profile, facing left" : "seen from behind, the face turned away"}, centred`,
          subject: [`Image 1 is this person from the front: the same person, the same face, hair, build and clothes`, desc(node)].join(". "),
          setting: "Plain light-grey studio backdrop",
          extra: ["The whole body is visible from head to shoes, arms relaxed at the sides", "Exactly one person, shown once, the only person in the frame"],
        });
      }
      return realisticPrompt({
        medium: "Full-body 35mm photograph of one person standing alone, facing the camera, centred",
        subject: [desc(node), params.style ? String(params.style) : ""].filter(Boolean).join(". "),
        setting: "Plain light-grey studio backdrop",
        extra: [...fromPhoto, "The whole body is visible from head to shoes, arms relaxed at the sides", "Exactly one person, shown once, the only person in the frame"],
      });
    }
    case "location_ref": {
      // A2: a place with life (default for public places) shows it on the plate too, so every keyframe copies it
      const life = lifeOf(node);
      const extras = extrasOf(node);
      const lively = !!params.crowd || !!life || !!extras;
      // the place's own light; open-air places say so positively (no negative prompts on FLUX)
      return realisticPrompt({
        medium: lively ? `Candid 35mm film photograph of a ${params.interior === false ? "busy open-air place outdoors" : "busy place"}`
          : `Candid 35mm film photograph of an empty ${params.interior === false ? "open-air place outdoors" : "place"}`,
        subject: desc(node), light: params.light ? String(params.light) : undefined, camera: "wide",
        // the plate is the ground the shots stand on: seen from that ground, which fills the foreground
        // (Ridge at Dawn's plate had a flat paved foreground under a rocky ridge, and each shot used a different part)
        extra: [life ? lifeLine(life) : params.crowd || extras ? "Bystanders go about their day in the background" : "The place is empty of people",
          // F: the place's ensemble extras (the same people in every shot here) and the period
          ...(extras ? [extrasLine(extras)] : []), ...(params.era ? [eraLine(String(params.era))] : []),
          "Seen from eye level standing on that same ground, which fills the foreground and continues into the distance",
          `The ground right up to the camera is the terrain described: ${desc(node)}`],
      });
    }
    case "shot_keyframe": {
      // ViMax "Image N" addressing: one line per input image, in the order they are sent. References
      // give identity only; the composition, pose and placement come from the planned first frame.
      const loc = parents.find((x) => x.type === "location_ref");
      const lp = loc ? p(loc) : undefined;
      const camera = String(params.camera ?? "medium") as Camera;
      const images: string[] = [];
      let n = 1;
      // the previous shot's last frame goes first, so an adapter's reference cap (4) never drops it
      if (ctx.lastFrame) images.push(lastFrameLine(n++));
      // portal film: the anchor-locked keyframe is an edit of the previous shot's keyframe (Image 1)
      const anchorSpec = (node.params as { spec?: ResolvedSpec }).spec;
      if (ctx.anchor && !ctx.lastFrame) images.push(anchorSpec ? anchorEditLine(n++, anchorSpec) : `Image ${n++} is the previous shot's frame: keep its main subjects exactly as they are and replace everything else with the place described below`);
      // a text-only reference (an object in another state than its reference shows) gets no "Image N" line
      for (const x of parents.filter((q) => q.type === "character_sheet" && !(q as { textOnly?: boolean }).textOnly)) {
        const kind = String(p(x).kind ?? "person");
        const view = String(p(x).view ?? "front");
        images.push(kind === "person" && view === "back"
          ? `Image ${n++} shows ${desc(x).split(":")[0]} from behind, for hair and clothes only; their pose and place in the frame come from the description below`
          : kind === "person" && ctx.engine === "gemini"
          ? `Image ${n++} is ${desc(x).split(":")[0]}${view === "side" ? " in profile" : ""}: keep this person's face, hair, build and clothes exactly; their pose and place in the frame come from the description below`
          : kind === "person"
          ? `Image ${n++} is a ${view === "side" ? "profile " : ""}face reference for identity only: ${desc(x).split(":")[0]}'s face and hair; their pose, clothes and place in the frame come from the description below`
          : kind === "product"
          ? productImageLine(n++, desc(x).split(":")[0]!, p(x).labelText as string | undefined)
          : `Image ${n++} shows the ${kind} (${desc(x).split(":")[0]}): keep its exact look; its position comes from the description below`);
      }
      if (loc && !(loc as { textOnly?: boolean }).textOnly) {
        const platePeople = Number(lp?.platePeople ?? 0);
        images.push(lp?.assetKey
          ? `Image ${n++} is the real place: keep its terrain, layout, light, weather and colours, and set the scene in it${platePeople > 0 && Number(params.people ?? 0) > 0 ? `. The ${platePeople === 1 ? "figure" : "figures"} already in that photo ${platePeople === 1 ? "is" : "are"} the person described below, in the same spot and at the same scale` : ""}`
          : `Image ${n++} is the place: keep its layout, light and colours`);
      }
      if (params.styleAssetKey) images.push(`Image ${n++} sets the colour grade, light and mood to match`);
      // Part B: a v2 plan's keyframe prompt is COMPILED from the shot's resolved spec (packages/shared compilePrompt.ts)
      const spec = (node.params as { spec?: ResolvedSpec }).spec;
      if (spec) return (ctx.engine === "gemini" ? compileGeminiKeyframePrompt : compileKeyframePrompt)(spec, { images, ...(ctx.priorState ? { priorState: ctx.priorState } : {}), ...(ctx.memory?.length ? { memory: ctx.memory } : {}), ...(params.firstFrame && (spec.sources?.actionStart !== "plan" && !(spec.actionStart && spec.actionStart !== params.firstFrame)) ? { firstFrame: String(params.firstFrame) } : {}) });
      const frame = String(params.firstFrame ?? `${camera.replace("_", " ")} shot. ${String(params.action ?? "")}`);
      // Part C Script mode: the user's script for this shot, word for word, before the planner's first frame
      const scripted = params.scriptText ? [`The script for this shot, word for word: ${String(params.scriptText).replace(/[.\s]+$/, "")}`, `The first instant of it: ${frame.replace(/[.\s]+$/, "")}`] : [frame];
      const others = Array.isArray(params.others) ? (params.others as string[]) : [];
      // the appearance lock of everyone shown, every time (identity drift until the A5 identity pack)
      const looks = Array.isArray(params.appearances) ? (params.appearances as string[]).filter((a) => !others.includes(a)) : [];
      // A3 notes (2026-11-21): nobody looks into the camera unless the shot asks for it; props keep the
      // state the earlier shots at this place left them in (the eaten paratha stays eaten)
      const people = Number(params.people ?? 0) > 0;
      const noLensLook = people && !asksForCameraLook([params.firstFrame, params.action, params.framingText].filter(Boolean).join(" "));
      // prevention first (Shayan 2026-11-22, Ridge s3): close/medium faces turn three-quarter or profile and look
      // at a NAMED target; a face square to the camera is where the image model makes eye contact
      const near = params.camera === "close" || params.camera === "medium";
      const target = String(params.eyeLine ?? "") || eyeLineFor(String(params.firstFrame ?? ""), String(params.action ?? "")) || "the action in front of them";
      const gaze = !noLensLook ? [] : near
        ? [`The face is in three-quarter view or in profile, never square to the camera; the eyes look at ${target.replace(/[.\s]+$/, "")}, never into the lens`]
        : ["Nobody looks into the camera: eyes stay on the action, the place or each other"];
      const earlier = ctx.priorState
        ? [`Earlier in this scene: ${ctx.priorState.replace(/\.+$/, "")}. Every object keeps the state it has by now: anything eaten, bitten, torn, opened, poured or moved stays that way`] : [];
      return realisticPrompt({
        // the user's own camera words, verbatim: the keyframe is the first instant of that move (Wan gets them too)
        subject: [...images, ...earlier, ...(params.framingText ? [`Framing: ${String(params.framingText)}`] : []), ...(params.cameraMoveText ? [`Camera: ${String(params.cameraMoveText)}, at its first instant`] : []), ...scripted,
          ...(params.emotion ? [`Expression: ${String(params.emotion)}, clearly visible on the face`] : []), ...gaze,
          ...looks.map((a) => `The person: ${a}`), ...others.map((o) => `In the frame: ${o}`)].join(". "),
        setting: loc ? `Setting${lp?.interior === false ? ", outdoors in the open air" : ""}: ${desc(loc)}${lifeOf(loc) ? `. ${lifeLine(lifeOf(loc)!)}` : lp?.crowd ? ". Bystanders in the background" : ""}${extrasOf(loc) ? `. ${extrasLine(extrasOf(loc)!)}` : ""}${lp?.era ? `. ${eraLine(String(lp.era))}` : ""}` : undefined,
        // the scene's light, written once per place and the same in every shot there
        light: lp?.light ? `Light, the same in every shot of this scene: ${String(lp.light)}` : undefined,
        camera,
      });
    }
    case "shot_video":
      // Part B: a v2 plan's Wan prompt is compiled from the spec; the node's motionPrompt (editable) is its action
      {
        // "Retake clip": the user's optional note for this take goes at the end of the Wan prompt
        // a bridge clip (morph / world swap) has its own first + last frame prompt (shotSpec.bridgePrompt)
        if (params.bridge && params.bridgePrompt) return String(params.bridgePrompt);
        const spec = (node.params as { spec?: ResolvedSpec }).spec;
        if (spec) return withRetakeNote(compileVideoPrompt(spec, { action: String(params.motionPrompt ?? "") || undefined }), params.retakeNote);
      }
      return withRetakeNote(motionPrompt(String(params.motionPrompt ?? ""), params.cameraMove ? String(params.cameraMove) : undefined, params.cameraMoveText ? String(params.cameraMoveText) : undefined, params.framingText ? String(params.framingText) : undefined,
        { ...(params.light ? { light: String(params.light) } : {}), ...(params.camera ? { camera: String(params.camera) as Camera } : {}), ...(params.eyeLine ? { eyeLine: String(params.eyeLine) } : {}) }), params.retakeNote);
    default:
      return "";
  }
}

/** size comes from the project's aspect ratio (16:9 832x480, 9:16 480x832, 1:1 640x640). */
export function buildGenInput(node: NodeLike, parents: NodeLike[], refImages: Buffer[], size: { width: number; height: number } = { width: 832, height: 480 }, ctx: PromptContext = {}): GenInput {
  const params = node.params as Record<string, unknown>;
  return {
    nodeType: node.type as NodeType,
    // lip-sync stream: a speaking shot shows a readable, moving mouth (keyframe: params.speaking; clip: params.speech)
    prompt: withSpeakingLine(buildPrompt(node, parents, ctx), node.type, params),
    seed: node.seed,
    width: size.width,
    height: size.height,
    durationSec: typeof params.durationSec === "number" ? params.durationSec : undefined,
    refImages,
    params,
  };
}
