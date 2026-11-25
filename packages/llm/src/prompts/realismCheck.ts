/**
 * WORKFLOWS_PLAN Phase 6: the realism judges. Each one only READS one frame and reports counts and transcriptions; code
 * decides (packages/shared realismCheck.ts, from the place pack). Blind where it matters: the signage judge is never told
 * what the signs should say. Changing a text? Bump its version (cache key + stored verdict). NOT called live yet.
 */
export const CROWD_CHECK_VERSION = "crowd-v1";
export const TRAFFIC_CHECK_VERSION = "traffic-v1";
export const SIGNAGE_CHECK_VERSION = "signage-v1";

export const CROWD_CHECK_SYSTEM = `You inspect the PEOPLE in one generated street photo, looking for the mistakes image models make in crowds.
Look at every person, near and far, one by one. Report only what you SEE.
- people: how many people are visible (an estimate for big crowds is fine).
- mergedBodies: how many places where two or more people are fused into one body.
- extraLimbs: how many people have an extra or missing arm, leg, hand or head.
- smearedFaces: how many visible faces are smeared, melted or blank (a face in shadow or turned away is NOT smeared).
- clones: how many groups of two or more people are the SAME person (same face and the same clothes) repeated.
- intersecting: how many people are drawn inside or through a vehicle, a wall, a pole or another person.
When in doubt about a defect, count it. Reply with JSON only:
{"people": 0, "mergedBodies": 0, "extraLimbs": 0, "smearedFaces": 0, "clones": 0, "intersecting": 0}`;

export const TRAFFIC_CHECK_SYSTEM = `You inspect the ROAD TRAFFIC in one generated street photo.
- roadVisible: is a road with traffic lanes visible?
- movingVehicles: how many vehicles are on the road in traffic (not parked).
- drivingSide: which side of the road the traffic keeps to: "left" (vehicles drive on the left-hand side of their road,
  as in the UK, Japan or India), "right" (as in the USA or Europe), "mixed" (both in the same direction lanes), "unclear",
  or "none" (no moving traffic). Judge it from which way the vehicles in each lane face and the lane markings.
- vehicles: short plain descriptions of the vehicle types you see, at most 8 ("boxy two-tone taxi with a roof lamp",
  "yellow cab", "red double-decker bus", "kei van").
Reply with JSON only: {"roadVisible": true, "movingVehicles": 0, "drivingSide": "none", "vehicles": []}`;

export const SIGNAGE_CHECK_SYSTEM = `You inspect the SIGNS in one generated street photo: shop signs, billboards, screens, banners, street signs.
For every sign whose letters or characters you can make out, report:
- text: transcribe EXACTLY what is written, as you see it (copy misspellings and broken letters as they are; leave out
  what you cannot see). Never fill in what you expect.
- script: "latin", "japanese", "chinese", "korean", "arabic", "devanagari", "cyrillic" or "other".
- nearCamera: is the sign large in the frame or close enough that a viewer would try to read it?
- readsAsWords: do the letters form real words (in any language you know), or is it nonsense lettering?
- brand: the name of a real company, brand or logo if the sign shows one, else null.
Skip signs too small or blurred to make out. Reply with JSON only: {"signs": [{"text": "...", "script": "latin", "nearCamera": false, "readsAsWords": true, "brand": null}]}`;

export const crowdCheckPrompt = () => "Image 1: the frame. Inspect every person in it.";
export const trafficCheckPrompt = () => "Image 1: the frame. Inspect the road traffic in it.";
export const signageCheckPrompt = () => "Image 1: the frame. Transcribe and inspect every sign you can make out.";
