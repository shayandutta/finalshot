/**
 * Real data from "The Thaw" (project cmwthme75000eun3cd5iwpgu1, assembly cmwtkwb9z013hun3cf36zyw0q, 2026-11-23):
 * shots 3-5 of the finished film, with the planner's own shot specs, the cast sheets and location references it used,
 * and the first frames that passed the checks. Media lives in public/thaw/ (the film trimmed to 13.0-26.0 s).
 */
export interface ThawShot {
  n: number;
  slug: string; // screenplay scene heading
  written: string; // the scene as written (excerpt)
  size: string;
  lens: string;
  camera: string;
  seconds: number;
  cast: { name: string; src: string }[];
  place: { name: string; src: string };
  keyframe: string;
  clip: string;
  action: string; // the planner's action line (short)
}

const woman = { name: "Young Woman", src: "/thaw/cast-woman.jpg" };
const boatman = { name: "Boatman", src: "/thaw/cast-boatman.jpg" };

export const THAW_SHOTS: ThawShot[] = [
  {
    n: 1,
    slug: "EXT. FROZEN LAKE – DAWN",
    written: "She sits in the bow of an old rowing boat, pulling her ochre coat closer as thin plates of ice slide past the hull. Behind her, the boatman rows with slow, steady strokes.",
    size: "Medium",
    lens: "50 mm",
    camera: "Low on the water, moving with the boat",
    seconds: 5.5,
    cast: [woman, boatman],
    place: { name: "Frozen Lake", src: "/thaw/loc-1.jpg" },
    keyframe: "/thaw/kf-1.jpg",
    clip: "/thaw/clip-1.mp4",
    action: "She breathes out a small cloud, then lifts her eyes to the far shore.",
  },
  {
    n: 2,
    slug: "EXT. BIRCH CLEARING – LATE MORNING",
    written: "She turns her head while walking, her hand reaching near bare white branches. Just behind her shoulder, tight dark buds burst open into golden leaves.",
    size: "Close-up",
    lens: "85 mm",
    camera: "Locked off, three-quarter view",
    seconds: 4,
    cast: [woman],
    place: { name: "Birch Clearing", src: "/thaw/loc-2.jpg" },
    keyframe: "/thaw/kf-2.jpg",
    clip: "/thaw/clip-2.mp4",
    action: "White petals drift through warm, angled sunlight.",
  },
  {
    n: 3,
    slug: "EXT. RIVER VALLEY – LATE AFTERNOON",
    written: "She walks away along a winding dirt path. As the camera rises, the whole valley opens ahead of her: meadows, forest, and a river catching the low sun.",
    size: "Wide",
    lens: "24 mm",
    camera: "Crane rising high above her",
    seconds: 2.7,
    cast: [woman],
    place: { name: "River Valley", src: "/thaw/loc-3.jpg" },
    keyframe: "/thaw/kf-3.jpg",
    clip: "/thaw/clip-3.mp4",
    action: "A few white birds lift from the pines.",
  },
];

export const STAGES = [
  { title: "Write the scene", body: "Describe what happens, in your own words. A few lines per scene is enough." },
  { title: "Get a shot plan", body: "Every shot gets a size, a lens, a camera move and a length, like a real shot list. Edit anything before it's drawn." },
  { title: "Cast and places", body: "Your people get cast sheets and every location gets a reference, so they look the same in every shot." },
  { title: "First frames, checked", body: "Each shot's first frame is drawn and compared with the cast sheets. Frames that don't match are redrawn before you see them." },
  { title: "The film", body: "Approved frames are filmed, cut together and graded. You get the finished film." },
] as const;
