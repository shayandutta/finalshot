/**
 * Gap #15 (docs/GAPS_1126_PLAN.md): the 180-degree-line judge. It gets ONE keyframe of a blocked scene and the people to
 * find (a name and a short look each). It is BLIND: it is never told which way anyone should face or where they should
 * stand; it reports where each person is in the frame and which way they face. Code compares that with the scene's
 * sides (packages/shared/src/sceneAxis.ts sceneAxisProblems). Wired into the keyframe gate
 * (apps/worker/src/generation/sceneAxisGate.ts, purpose "continuity": the free judge chain with its fallback and cache).
 * Changing the text? Bump the version (cache key + stored verdict). NOT called live yet.
 */
export const SCENE_AXIS_VERSION = "sceneaxis-v1"; // v1: one keyframe; per person visible / side of the frame / screen facing

export const SCENE_AXIS_SYSTEM = `You look at ONE still frame from a film and report, for each listed person, where they are in the frame
and which way they face ON SCREEN. Report only what you SEE in this image.

Step 1. "note": what the frame shows, at most 25 words.
Step 2. For EACH listed person, by their id:
- visible: is this person in the frame? "yes", "no", or "unclear" (you cannot tell which person it is).
- side: where their body is in the frame, by thirds: "left", "centre", "right", or "unclear".
- facing: which way their face and body point, as seen on the screen: "screen-left" (toward the frame's LEFT edge,
  as you look at the image), "screen-right" (toward the frame's RIGHT edge), "camera" (toward us), "away" (we see
  their back), or "unclear". Use the person's own head direction, not where the light comes from. A three-quarter view
  turned toward one edge counts as that edge.
When in doubt, "unclear". Reply with JSON only:
{"note": "...", "people": [{"id": "P1", "visible": "yes", "side": "left", "facing": "screen-right"}, ...one per person]}`;

/** The request: the people to find (labels only: never a direction or a side). */
export function sceneAxisPrompt(input: { people: readonly { id: string; label: string }[] }): string {
  return [`One image. Answer for each of these ${input.people.length} people:`, ...input.people.map((p) => `${p.id}: ${p.label.trim().slice(0, 160)}`)].join("\n");
}
