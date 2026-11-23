import { describe, expect, it } from "vitest";
import { wanCamRoute } from "./wanCamRoute";

const on = { WAN_CAM_ENABLED: "1", MODAL_WANCAM_URL: "https://ws--frameloop-wancam-api.modal.run" };
const has = (id: string) => id === "modal:wancam" || id === "modal:wan22";
const clip = (spec: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}, modelId = "modal:wan22") =>
  ({ type: "shot_video", modelId, params: { ...(spec ? { spec } : {}), ...extra } });

describe("wanCamRoute: which model makes a shot's clip", () => {
  it("a supported WAN_CAM move goes to modal:wancam with its pose file", () => {
    expect(wanCamRoute(clip({ move: "push_in" }), on, { has })).toEqual({ route: "wancam", modelId: "modal:wancam", move: "push_in", code: "Zoom_In" });
    for (const [move, code] of [["pull_out", "Zoom_Out"], ["pan_left", "Pan_Left"], ["pan_right", "Pan_Right"], ["tilt_up", "Pan_Up"], ["tilt_down", "Pan_Down"], ["crane_up", "Pan_Up"], ["crane_down", "Pan_Down"]]) {
      expect(wanCamRoute(clip({ move }), on, { has })).toMatchObject({ route: "wancam", move, code });
    }
  });

  it("a compound generates its camera move there (the POST move stays in the editor)", () => {
    expect(wanCamRoute(clip({ move: "crash_zoom_in", move2: "pan_left" }), on, { has })).toMatchObject({ route: "wancam", move: "pan_left" });
    // a POST move alone is generated from its base: dolly zoom -> push_in
    expect(wanCamRoute(clip({ move: "dolly_zoom" }), on, { has })).toMatchObject({ route: "wancam", move: "push_in" });
  });

  it("unsupported moves stay on Wan with camera words", () => {
    for (const move of ["static", "tracking", "drone", "head_tracking", "orbit", "handheld", "crash_zoom_in"]) {
      expect(wanCamRoute(clip({ move }), on, { has })).toMatchObject({ route: "wan", reason: expect.stringMatching(/camera words/) });
    }
  });

  it("off unless WAN_CAM_ENABLED=1 and MODAL_WANCAM_URL (adapter registered)", () => {
    expect(wanCamRoute(clip({ move: "push_in" }), {}, { has })).toMatchObject({ route: "wan", reason: expect.stringMatching(/WAN_CAM_ENABLED/) });
    expect(wanCamRoute(clip({ move: "push_in" }), { WAN_CAM_ENABLED: "0", MODAL_WANCAM_URL: on.MODAL_WANCAM_URL }, { has })).toMatchObject({ route: "wan" });
    expect(wanCamRoute(clip({ move: "push_in" }), { WAN_CAM_ENABLED: "1" }, { has })).toMatchObject({ route: "wan", reason: expect.stringMatching(/MODAL_WANCAM_URL/) });
    expect(wanCamRoute(clip({ move: "push_in" }), on, { has: (id) => id === "modal:wan22" })).toMatchObject({ route: "wan", reason: expect.stringMatching(/not configured/) });
  });

  it("only Wan clips with a spec; morph bridges, other models, keyframes and older plans keep their path", () => {
    expect(wanCamRoute(clip({ move: "push_in" }, { bridge: { from: "s1", to: "s2" } }), on, { has })).toMatchObject({ route: "wan", reason: expect.stringMatching(/bridge/) });
    expect(wanCamRoute(clip({ move: "push_in" }, {}, "modal:ltx2"), on, { has })).toMatchObject({ route: "wan" });
    expect(wanCamRoute(clip({ move: "push_in" }, {}, "still:ffmpeg"), on, { has })).toMatchObject({ route: "wan" });
    expect(wanCamRoute({ type: "shot_keyframe", modelId: "modal:wan22", params: { spec: { move: "push_in" } } }, on, { has })).toMatchObject({ route: "wan" });
    expect(wanCamRoute(clip(undefined, { cameraMove: "push_in" }), on, { has })).toMatchObject({ route: "wan", reason: expect.stringMatching(/older plan/) });
  });

  it("the camera app stopped by the guard -> Wan with camera words, not a failed shot", () => {
    expect(wanCamRoute(clip({ move: "push_in" }), on, { has, stopped: () => true })).toMatchObject({ route: "wan", reason: expect.stringMatching(/budget guard/) });
  });

  it("the same node routes the same way every time (CLIP_RETAKE and Retake clip reuse it)", () => {
    const n = clip({ move: "tilt_up" }, { retakeNote: "slower" });
    expect(wanCamRoute(n, on, { has })).toEqual(wanCamRoute(n, on, { has }));
  });
});
