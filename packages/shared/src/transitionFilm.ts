/**
 * The transition film's plan check (docs/WORKFLOWS_PLAN.md §4f, Phase 4): "Room to anywhere". Code, not the LLM, checks
 * the structure; the planner's repair loop gets these messages, written as instructions it can act on.
 *   - exactly ONE world switch (a switch-style transitionOut), with world A before it and world B after it;
 *   - world A and world B never share a place (no B place before the switch, no A place after it);
 *   - the hero (the switch shot's person) is in every world-A shot and in every world-B shot that shows people;
 *   - world B is revealed WIDE: its first shot, or (after a world_swap, whose next shot keeps A's framing) its second;
 *   - the trigger action is planned on the switch shot (its end state), and fits the switch style;
 *   - the switch style fits the shot (a blink needs an eye close-up; a phone portal pushes into the phone's screen).
 */
import { resolveSpec, type Transition } from "./shotSpec";
import type { Shot, ShotList } from "./shotList";
import { checkDialogue, type DialogueLine } from "./voice/dialogue";

/** The ways world A hands over to world B (§4c). Edit-side: snap_flash, whip_pan, blink; push: phone_portal; bridge: world_swap. */
export const SWITCH_STYLES = ["snap_flash", "whip_pan", "phone_portal", "blink", "world_swap"] as const satisfies readonly Transition[];
export type SwitchStyle = (typeof SWITCH_STYLES)[number];
export const isSwitch = (t: string | undefined): t is SwitchStyle => !!t && (SWITCH_STYLES as readonly string[]).includes(t);

/**
 * The transition film's world_swap bridge (WORKFLOWS_PLAN §4c, from the footer-dust lesson 2026-11-24: Veo invented an
 * extra person and figures sank and came back when start and end differ a lot): Veo's negative prompt, and a SHORT
 * bridge on screen (the editor keeps at most this much of the 4 s Veo clip).
 */
export const TRANSITION_BRIDGE_NEGATIVE = "an extra person, a duplicate of the person, a second copy of anyone, people merging or melting, a person sinking into the ground, a face morphing into another face, warped hands, text, logos";
export const TRANSITION_BRIDGE_MAX_SEC = 2;

/** A world switch needs at least this much film around it (a 2-4 s bridge plus both worlds). */
export const WORLD_SWAP_MIN_FILM_SEC = 10;
const TRIGGER: Record<SwitchStyle, RegExp | null> = {
  snap_flash: /\b(?:snaps?|snapping|clicks?|clicking|claps?|clapping)\b/i,
  blink: /\b(?:blinks?|blinking|eyes? (?:close|closed|shut|closing))\b/i,
  phone_portal: /\b(?:phone|screen)\b/i,
  whip_pan: null,
  world_swap: null,
};
const WIDE = new Set(["extreme_wide", "wide"]);
const CLOSE = new Set(["close", "extreme_close"]);

type Plan = Pick<ShotList, "shots"> & Partial<Pick<ShotList, "characters" | "subjects" | "locations" | "anchors" | "style" | "beats" | "era" | "adLook">> & { dialogue?: DialogueLine[] };

export function checkTransition(list: Plan, opts: { durations?: boolean } = {}): string[] {
  const shots = [...list.shots].sort((a, b) => a.order - b.order);
  const errors: string[] = [];
  const P = "transition film:";
  const switches = shots.filter((s) => isSwitch(s.spec?.transitionOut));
  if (switches.length === 0) return [`${P} plan ONE world switch: the last world-A shot gets "spec.transitionOut": one of ${SWITCH_STYLES.join(", ")} (snap_flash is the default), and every shot after it is in world B`];
  if (switches.length > 1) return [`${P} exactly ONE world switch; got ${switches.length} (${switches.map((s) => `${s.id}: ${s.spec!.transitionOut}`).join(", ")}): keep the one between the ordinary place and the new world, make the others plain cuts`];
  const sw = switches[0]!;
  const style = sw.spec!.transitionOut as SwitchStyle;
  const k = shots.indexOf(sw);
  const A = shots.slice(0, k + 1), B = shots.slice(k + 1);
  if (!B.length) return [`${P} the switch shot ${sw.id} is the last shot: plan 3 to 5 world-B shots after it (the reveal wide first)`];
  if (A.length > 3) errors.push(`${P} world A has ${A.length} shots (${A.map((s) => s.id).join(", ")}); at most 3 before the switch: the ordinary place, the person, the trigger`);
  if (B.length > 5) errors.push(`${P} world B has ${B.length} shots; at most 5 after the switch (the reveal, life around them, a detail, the hero close-up)`);
  // the two worlds never share a place
  const locA = new Set(A.map((s) => s.locationId).filter((x): x is string => !!x));
  const locB = new Set(B.map((s) => s.locationId).filter((x): x is string => !!x));
  for (const s of B) if (s.locationId && locA.has(s.locationId)) errors.push(`${P} shot ${s.id} is after the switch but set in world A's place (${s.locationId}); every shot after ${sw.id} is in world B: give it a world-B location`);
  for (const s of A) if (s.locationId && locB.has(s.locationId) && !locA.has(s.locationId)) errors.push(`${P} shot ${s.id} is before the switch but set in world B's place (${s.locationId}): world B appears only after ${sw.id}`);
  if (!locB.size) errors.push(`${P} world B has no location: give the shots after ${sw.id} a new location (the new world's place fingerprint)`);
  // the hero carries across
  const hero = sw.characterIds;
  if (!hero.length) errors.push(`${P} the switch shot ${sw.id} shows the hero: put the person's character id in its "characterIds"`);
  else {
    const name = hero.join(", ");
    for (const s of A) if (!s.characterIds.some((c) => hero.includes(c))) errors.push(`${P} world-A shot ${s.id} must show the hero (${name}): put the character id in its "characterIds"`);
    for (const [i, s] of B.entries()) {
      if (s.characterIds.length && !s.characterIds.some((c) => hero.includes(c))) errors.push(`${P} world-B shot ${s.id} shows people but not the hero (${name}): the same person carries across the switch`);
      if (i === 0 && !s.characterIds.some((c) => hero.includes(c))) errors.push(`${P} the first world-B shot ${s.id} must show the hero (${name}): the switch lands on the same person`);
    }
  }
  // the reveal is wide
  // an anchor-locked switch (world_swap, blink) keeps A's framing on B's first shot: the reveal is the one after it
  const revealIdx = style === "world_swap" || style === "blink" ? 1 : 0;
  const reveal = B[revealIdx];
  if (reveal) {
    const size = resolveSpec(list, reveal).size;
    if (!WIDE.has(size)) errors.push(`${P} world B is revealed wide: make ${reveal.id} a wide shot ("spec.size": "wide" or "extreme_wide", 24 mm) with the new world filling the frame around the hero${revealIdx === 1 ? ` (the shot right after a ${style.replace("_", " ")} keeps ${sw.id}'s framing, so the reveal is the one after it)` : ""}`);
  } else if (style === "world_swap" || style === "blink") errors.push(`${P} after a ${style.replace("_", " ")} the next shot keeps ${sw.id}'s framing; add a wide reveal shot after ${B[0]!.id}`);
  // the trigger
  const end = `${sw.spec?.actionEnd ?? ""} ${sw.endState ?? ""}`.trim();
  const words = `${sw.action} ${end} ${sw.spec?.actionStart ?? ""}`;
  if (!end) errors.push(`${P} the switch shot ${sw.id} ends on the trigger: write it in its "spec.actionEnd" (e.g. "he snaps his fingers, hand raised")`);
  const trig = TRIGGER[style];
  if (trig && !trig.test(words)) errors.push(`${P} the ${style.replace("_", " ")} switch needs its trigger in ${sw.id}'s "action" and "spec.actionEnd": ${style === "snap_flash" ? "the person snaps their fingers" : style === "blink" ? "the person blinks (eyes closing)" : "the camera pushes into the phone's screen, which shows the new world"}`);
  // §4g-6: a costume change lands on the switch; an anchor-locked switch (world_swap, blink) keeps the person exactly
  // as in world A's frame, clothes included, so a costume needs a cut switch (snap_flash, whip_pan, phone_portal)
  const costumes = (list as { costumes?: { characterId: string; fromShotId: string }[] }).costumes ?? [];
  if (costumes.length && (style === "world_swap" || style === "blink")) errors.push(`${P} a costume change across a ${style.replace("_", " ")} is impossible (the person stays exactly as in world A): use snap_flash, whip_pan or phone_portal`);
  for (const c of costumes) if (c.fromShotId !== B[0]!.id && !B.some((s) => s.id === c.fromShotId)) errors.push(`${P} the costume for ${c.characterId} starts on ${c.fromShotId}, which is not in world B: start it on ${B[0]!.id} (the first shot after the switch)`);
  // the switch style fits the shot
  const rs = resolveSpec(list, sw);
  if (style === "blink" && !CLOSE.has(rs.size)) errors.push(`${P} a blink switch is an eye close-up: make ${sw.id} "spec.size": "close" or "extreme_close" on the eyes, and ${B[0]!.id} opens on the same eyes in world B`);
  if (style === "phone_portal" && rs.move !== "push_in" && !rs.moveText) errors.push(`${P} a phone portal pushes into the phone: ${sw.id} "spec.move": "push_in", ending on the screen filling the frame`);
  // §4e-2: the voice across the switch (every line on a talking shot or voice-over, talking shots >= 1.2 s)
  errors.push(...checkDialogue(list, opts).map((e) => `${P} ${e}`));
  // the film's length (only once code has set the lengths)
  if (opts.durations !== false) {
    const total = shots.reduce((t, s) => t + (s.spec?.cutSec ?? s.durationSec), 0);
    if (style === "world_swap" && total < WORLD_SWAP_MIN_FILM_SEC) errors.push(`${P} a world_swap bridge needs a film of at least ${WORLD_SWAP_MIN_FILM_SEC} s (this one is ${total} s): use snap_flash or whip_pan`);
  }
  return errors;
}

/** The switch shot and the two worlds of a transition plan (undefined when it has no single switch). Pure. */
export function worldsOf(list: Pick<ShotList, "shots">): { switchShot: Shot; style: SwitchStyle; a: Shot[]; b: Shot[] } | undefined {
  const shots = [...list.shots].sort((x, y) => x.order - y.order);
  const sw = shots.filter((s) => isSwitch(s.spec?.transitionOut));
  if (sw.length !== 1) return undefined;
  const k = shots.indexOf(sw[0]!);
  return { switchShot: sw[0]!, style: sw[0]!.spec!.transitionOut as SwitchStyle, a: shots.slice(0, k + 1), b: shots.slice(k + 1) };
}
