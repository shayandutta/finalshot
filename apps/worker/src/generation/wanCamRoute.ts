import { generationCamera, type CameraPreset, type ResolvedSpec } from "@frameloop/shared";
import { MODAL_WANCAM_MODEL_ID } from "@frameloop/providers";

/** Only today's Wan clips can move to the camera-control model (same weights family, same 16 fps clips). */
export const WAN_CLIP_MODEL_ID = "modal:wan22";

export type WanCamRoute =
  | { route: "wancam"; modelId: typeof MODAL_WANCAM_MODEL_ID; move: CameraPreset; code: string }
  | { route: "wan"; reason: string };

/**
 * Which model makes a shot's clip (4b in films). The camera-control model (modal/frameloop_wancam.py) when
 * WAN_CAM_ENABLED=1, MODAL_WANCAM_URL is set (adapter registered), its app was not stopped by the guard, and the shot's
 * generated move (shared generationCamera: a WAN_CAM preset with a pose file, not static) is one it has; otherwise
 * today's Wan with the camera words in the prompt. Morph bridges stay on Wan first-last-frame. Pure.
 */
export function wanCamRoute(
  node: { type: string; modelId: string; params: unknown },
  env: Record<string, string | undefined>,
  deps: { has: (modelId: string) => boolean; stopped?: () => boolean },
): WanCamRoute {
  if (node.type !== "shot_video") return { route: "wan", reason: "not a clip" };
  if (node.modelId !== WAN_CLIP_MODEL_ID) return { route: "wan", reason: `model ${node.modelId} is not Wan` };
  const params = (node.params ?? {}) as { bridge?: unknown; spec?: ResolvedSpec };
  if (params.bridge) return { route: "wan", reason: "morph bridge (Wan first-last-frame)" };
  if (env.WAN_CAM_ENABLED !== "1") return { route: "wan", reason: "camera control off (WAN_CAM_ENABLED)" };
  if (!env.MODAL_WANCAM_URL || !deps.has(MODAL_WANCAM_MODEL_ID)) return { route: "wan", reason: "camera control not configured (MODAL_WANCAM_URL)" };
  if (!params.spec) return { route: "wan", reason: "no shot spec (older plan): camera words" };
  const cam = generationCamera(params.spec, env);
  if (cam.mode !== "camera_control") return { route: "wan", reason: `${cam.preset}: no camera-control pose file, camera words` };
  if (deps.stopped?.()) return { route: "wan", reason: "camera-control app stopped by the budget guard (2 failed calls): camera words" };
  return { route: "wancam", modelId: MODAL_WANCAM_MODEL_ID, move: cam.preset, code: cam.code };
}
