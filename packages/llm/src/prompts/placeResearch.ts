/**
 * WORKFLOWS_PLAN §4d (Phase 6c): placeResearch, one cheap text call in the planner: the user's place words -> a place
 * pack in the same shape as the hand-written Tokyo gold pack (its example). Used only when no hand-written pack fits;
 * cached on the plan (ShotList.placePack); the user can edit it in the plan card. Changing the text? Bump the version.
 */
import { TOKYO } from "@frameloop/shared";

export const PLACE_RESEARCH_VERSION = "place-research-v1";

export const PLACE_RESEARCH_SYSTEM = `You are a location researcher for a photoreal film tool. Given a place the user names, you write its PLACE PACK:
what makes a frame read as THAT place within one second, and what would look wrong there. Be concrete and visual.
- placeTypes: 3 to 6 kinds of spots in this place (a main square, a back alley, a market...), each with a "fingerprint"
  (architecture, layout, 2-3 specific details, the everyday life), its "light" and a "revealShot" (how a wide reveals it).
- traffic: "side" = the side of the road traffic drives on there ("left" or "right"), or null when the place has no road
  traffic (a souk, a canal city's lanes, the Moon); the typical vehicles; rules.
- signage: the script of the signs; generic shop words only (never a real brand); rules.
- crowd: who is there, how they move, what they wear (climate and culture).
- light, streetFurniture, weatherVariants, camera rules, and "negatives": what would look wrong in this place.
- medium: "photo" for a real place; "cgi" only for an impossible one (the Moon, a fantasy city).
Never name a real brand, a real business or a real person. Describe layouts, not famous landmarks by name.
"source" is "generated". Reply with JSON only, in exactly the shape of this example (a hand-written pack for Tokyo):
${JSON.stringify(TOKYO)}`;

export function placeResearchPrompt(text: string): string {
  return `Write the place pack for the place in this film idea (only the place the person switches INTO, world B):\n<IDEA>\n${text}\n</IDEA>`;
}
