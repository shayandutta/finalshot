import { adBlock, findPlacePack, placePackBrief, plannerBlocksFor, type AdLook, type PlacePack, type PlannerBlockId, type WorkflowId } from "@frameloop/shared";
import type { ScriptScene } from "@frameloop/shared";
import { creativeBlock } from "./creative";

/**
 * Quickstart prompt (SPEC §6.2). Changing the text? Bump PROMPT_VERSION.
 * The system prompt never changes between calls, so it is cache friendly.
 *
 * v7: first-frame snapshot per shot (ViMax ff_desc), subjects that aren't people, the user's
 * instructions as verbatim locks, tagged input blocks (ViMax <USER_REQUIREMENT> style), and shot
 * weights instead of seconds (code assigns lengths).
 * v6 (ROADMAP A2, docs/VIMAX_PORT.md): camera movement kept apart from what people do, the user's
 * camera words copied verbatim, places with their own light and indoor/outdoor, a small shot budget,
 * no stills of people, live shots at the model's native length. The camera/subject split and the
 * "describe in visualizable terms" rules are adapted from ViMax (HKUDS/ViMax, MIT licence; see
 * THIRD_PARTY_NOTICES.md).
 */
export const SHOTLIST_PROMPT_VERSION = "shotlist-v38"; // v38 (merge, 2026-11-26): v37 gap #15 + v37 Round 2c together; gap #15 (gap #15, 2026-11-26): the <SCENE_BLOCKING> block adds THE LINE (180-degree rule: one screen side per person, eye-line pairs opposite, a single for everyone in an eye line, a reaction shows someone else, an insert lists its prop subject); every other style unchanged (parity snapshots); // Round 2c, 2026-11-26): the optional "questions" field (contradictions in the user's own request, asked on the plan card; the plan is made anyway); // v36 (ads gap #14, 2026-11-25): the <CREATIVE> block asks for "titleCard" {text, style} only when the user's text asks for a title (code still decides, titleCardFor); every existing style unchanged (parity snapshots); // v35 (ads gap #8, 2026-11-25): the <IN_PICTURE_TEXT> block (spec.text [{text, where, mustRead}] when the story needs readable writing; sent with the blocking block); every existing style unchanged (parity snapshots); // v34 (ads gaps #1-#3, 2026-11-25): the <CREATIVE> block (the creative director's chosen creative, only when that step ran) and the <SCENE_BLOCKING> block (blocking maps + coverage roles; only when asked, for the action preset or after the creative step); every existing style's prompt unchanged (parity snapshots); // v33 (action motion items 7 + 8, 2026-11-25): the "action" style block (ACTION: one strike per shot, attack -> impact -> reaction as separate shots, spec.contact + spec.beat on hits, the best angle medium-wide with both people, the optional double hit, centred fast passages, skewed 2-4 s lengths, moderated moves, the hidden-camera acting rule relaxed for the fight); the system prompt and every other style are unchanged (parity snapshots); // v32 (WORKFLOWS_PLAN Phase 4, 2026-11-25): the "transition" style block (transitionBlock: world A, one switch from snap_flash / whip_pan / phone_portal / blink / world_swap, world B revealed wide, the hero across, the place pack's realism rules); the system prompt and every other style are unchanged (parity snapshots); // v31 (E3, 2026-11-24): the "ad" style block (adBlock: product in 3 s, packshot last, CTA end card, real-looking people); // v30 (portal film, 2026-11-23): transitionOut "world_swap" (the anchor object + person stay exactly in place, only the world changes) and "turn_reveal" (she turns around, the next shot starts turned in the changed world); a recurring anchor object across worlds is ONE subject (hero prop: colour, size, count locked); v29 (batch 2, G): place fingerprints (city/region, architecture + era, 2-3 specific details, weather + time), <PLACES_USED_BEFORE> made visibly different, spec.background + camera height vary inside one place; v28 (batch 2, E): "spec.surreal" [{element, behaviour, scale}] when the concept or the text calls for impossible elements; v27 (batch 2, F): "extras" per location (a consistent background cast) and "era" (the film's period, a location may differ); v26 (batch 2): spec.crowd (none|passes|reacts) + the track_behind / track_beside / track_front presets: a hero moving through a public place = crowd "reacts" + a tracking move + intensity "fast"; v25 (batch 2, A2): "life" per location (the everyday life of a public place: items + density); v24 (D8): never invent "empty"/"deserted" public places; v23 (Part 8): the kinetic camera library (21 move presets incl. crane_down, crash zooms, dolly zoom, whip pan, hyperlapse, head tracking, fpv, bullet time), "move2" compound moves (a camera move + an edit move), camera restraint (one big move per 10 s, on the emotional peak; fpv/orbit/bullet time hero only), "overlays" and the social style (9:16, 2 s hook, <= 35 s); v22 (Shayan 2026-11-23): appearance.wardrobeState + spec.wardrobeState (hood/glasses/sleeves/coat states carry over), spec.pose (no pose repeated in a row at one place), a held prop is held in a hand; v21 = Part 1 + Parts 2+3 merged. Parts 2+3: rhythm (cutSec acceleration down to 0.5 s flash bursts, speed ramps, a silence beat), the same framing = a motif with a varied layout (horizon, third, leading lines), "small" (<= 20% of the frame height), firstFrame = the START state only, hero props keep colour + count, interiors dressed (setDressing), the hero close-up 85 mm, transitionOut (match cut / push-through / whip pan / object wipe / morph), user-edited fields kept; v19 (Part B): Shot Spec v2 ("spec" per shot: size, third, facing, headroom, camera height, lens, move preset, time, action end, eye line, mood, negatives; composition varies across consecutive shots; one screen direction per place; optional anchors, per-place lightChange, the calm-wide style); v18 (Part C): Script mode parses, never rewrites (a "scene" number per shot, one shot per scene + one per scripted cut, the script's places/order/views/sizes kept, up to 8 locations); v17: one location per place, every shot with people has its location; v16: close/medium people three-quarter or profile with a named eye line (no front angle unless talking to camera); v15: pair lock (a rider "carries" on the animal, both in every wide/medium shot), no human-animal touching; v14: PHASE 4 continuity (continues / timePasses / direction, cut on action, screen direction kept); v13: face close-ups three-quarter with an eye line on the scene; v12: light lock (no light events in shots), direction verbs say which way, a climb pays off at the top; v11: flow (a new action, place or size+angle), props carry through, footwear fits the scene, action verbs kept, public places get passers-by; v10: A2.5 beat sheet, change per shot, end states, line of action, coverage; v9: framing/emotion locks, scene light, shot variety, crowds | Part 1: the chosen <CONCEPT> block (Idea mode: constraints; Script mode: an optional layer that never changes the script); v19 (Part B): Shot Spec v2 ("spec" per shot: size, third, facing, headroom, camera height, lens, move preset, time, action end, eye line, mood, negatives; composition varies across consecutive shots; one screen direction per place; optional anchors, per-place lightChange, the calm-wide style); v18 (Part C): Script mode parses, never rewrites (a "scene" number per shot, one shot per scene + one per scripted cut, the script's places/order/views/sizes kept, up to 8 locations); v17: one location per place, every shot with people has its location; v16: close/medium people three-quarter or profile with a named eye line (no front angle unless talking to camera); v15: pair lock (a rider "carries" on the animal, both in every wide/medium shot), no human-animal touching; v14: PHASE 4 continuity (continues / timePasses / direction, cut on action, screen direction kept); v13: face close-ups three-quarter with an eye line on the scene; v12: light lock (no light events in shots), direction verbs say which way, a climb pays off at the top; v11: flow (a new action, place or size+angle), props carry through, footwear fits the scene, action verbs kept, public places get passers-by; v10: A2.5 beat sheet, change per shot, end states, line of action, coverage; v9: framing/emotion locks, scene light, shot variety, crowds

export const SHOTLIST_SYSTEM = `You are a film pre-production assistant.
You break a short script into a shot list for an AI video tool.

Story first (plan this before any shot):
- "beats": the beat sheet, 3 to 5 beats in order: "hook" (what grabs us), "build", "turn" (what
  changes), "payoff" (how it ends, answering the hook). The first is the hook, the last the payoff.
  A film of 1 or 2 shots has one beat per shot (a 1-shot film has a single "payoff" beat). Each beat: "id" ("b1"), "kind", "text" (what
  happens), "importance" (1 to 3; 3 = the key moment). Importance decides how long its shots run.
- Every shot has a "beatId"; shots follow the beats in order and every beat has at least one shot.
- Every shot has "change": what it changes ("info": we learn something new; "action": the action
  moves on; "emotion": a feeling shows or shifts), one sentence. A shot that changes nothing is cut.
- Every shot except the last has "endState": where every person and thing is at its last instant.
  The next shot's firstFrame starts from that end state (same side of the frame, same pose or the
  next moment of it), so the cut is continuous.
- Continuity across a cut (fields per shot, all optional):
  "continues": true when this shot picks up the previous shot's action at the same moment, in the same
  place (the reach, then the hand closing on the ledge). Its firstFrame starts from the previous shot's
  endState pose, word for word where it can. Only for a shot right after one in the same location.
  Cut on action: when the next shot continues this one, this shot ENDS MID-MOTION: its endState is the
  movement under way (mid-stride, the arm still rising), not a finished pose, so the cut lands on the action.
  "timePasses": true when time passes before this shot (it opens with a dissolve); never with "continues".
  "direction": the screen direction of the main movement: "ltr" (left to right), "rtl" (right to left),
  "toward" (the camera) or "away"; leave it out when nothing moves across the frame. Within one scene the
  screen direction is kept across every cut: a person walking left to right keeps walking left to right in
  the next shot. Reverse it only when the reversal is the shot's action (they turn back: change.kind "action").
- A place where two or more people share a shot gets "lineOfAction": who is screen-left, who is
  screen-right; every shot there keeps that side (the 180-degree rule) and their eyelines meet.
- Coverage: the key moment (the most important beat), when it has 3 or more shots, runs wide, then
  medium, then close.

Rules:
- 0 to 4 characters (people only), 0 to 4 subjects, 1 to 3 locations (for a user's own <USER_SCRIPT>: one
  per place it names, up to 8), 1 to 20 shots.
- "characters" are people. Animals, products, vehicles and objects that matter (a dog, a perfume
  bottle, a vintage car, a candle) go in "subjects" with a "kind" (animal, product, vehicle, object)
  and a description of exactly how they look. A film may have no people at all: then "characters" is [].
- A recurring anchor object that appears in different worlds (a door that opens onto a new place each time) is ONE
  subject (a hero prop, kind "object") with ONE description naming its colour, material, size and that there is
  exactly one; every shot that shows it lists that subject id, in every world; never a second door or a new subject.
- A person who rides an animal or travels in a vehicle for the film (a rider on a horse) goes in that
  subject's "carries" (their character ids). Every wide or medium shot that shows one of them shows both, unless
  the action says they separate ("dismounts"). A close detail of one of them is fine.
- One location per place: never merge different places (a cliff, a forest, a house) into one location, even
  in a journey; each place gets its own location, description and light. Every shot with people names its own
  location, and its firstFrame is set in that location's place.
- Close and medium shots of a person: three-quarter view or profile ("facing": "side"), never a front angle,
  and firstFrame names what they look at (the horizon to the left, the cup in their hands, the other person).
  A face to the camera only when the idea asks for a look into the lens (someone talking to camera).
- People and animals do not touch on screen: never a person walking right beside, leading, petting or holding an
  animal they are not riding (the video model merges bodies that touch). Put the person ON the animal, show the
  animal alone, or keep a clear gap of several body lengths, and say which in the action.
- Use the shot count you are given (about one shot per 3 to 5 seconds). Spend extra shots on
  coverage of the key moment (wide, medium, close) and on the action moving on, never on repeats.
- Give every character and location a short id (like "c1", "l1") and a visual description.
  The description is reused in every shot, so describe what stays the same, not what happens.
- Every character also gets a LOCKED "appearance": face, hair (colour + style), build,
  outfit (every visible garment with colours), footwear (exact shoes that fit the place and what they
  do: hiking boots on a mountain, trainers for a run, slippers or socks at home or in bed; "barefoot"
  only when the user's text says barefoot), and
  "accessories": things they always wear or carry that must never disappear ("wire-rimmed
  glasses", "a red wool scarf"); [] when none; and an optional "wardrobeState": the small states of that outfit
  ("hood up, glasses on, sleeves rolled up, coat open"). The states hold in every shot; a shot that changes one
  (she lowers her hood) says so in "spec.wardrobeState": [{"characterId": "c1", "state": "hood down"}], and the
  new state holds from then on.
  It is the same in every shot: nobody changes clothes, takes shoes off or changes hair.
- Shot actions must never contradict a character's appearance (no "bare feet" if they
  wear boots, no "blonde hair" if their hair is black, no taking off a coat).
  If the script needs a different look, put that look in the appearance itself.
- Every shot lists the ids of the characters ("characterIds") and subjects ("subjectIds") visible
  in it ([] when none) and one location id (or null).
- "firstFrame" is a still photograph of the FIRST MOMENT OF THE PLANNED ACTION, frozen as a pose,
  written so it can be drawn without reading any other shot: the shot size and camera angle; where
  each person or subject is in the frame (left third, centre, right third; near or far) and which way
  they face; the exact pose of that first moment; what is in the foreground, middle and background;
  the place. Never write the time of day or light colour in a firstFrame: they come from the
  location's "light", the same in every shot there. Show the action already under way, never a plain stand: for a climb,
  "mid-step on the slope, left hand gripping the rock above, leaning into the climb"; for eating,
  "lifting a torn piece of paratha towards his mouth with his right hand". No words for ongoing
  motion ("slowly turns", "starts to"): describe the pose itself.
  Every shot has its own composition: two shots never share the same size, angle and placement.
- "facing": which way the main person faces at that first moment: "camera", "side" (profile or
  three-quarter) or "away" (seen from behind). Match the firstFrame. A face close-up is "side"
  (three-quarter) with the eyes on something named in the scene ("eyes on the sunrise over the range"),
  never a face looking up into the camera; "camera" only when the user asks for a look into the lens.
- "action" says only what the people or things do in that single shot, in one or two sentences,
  in visualizable terms (concrete poses, directions, colours). Camera movement never goes in "action".
- "cameraMove" is only what the camera does: one of static, pan, tilt, dolly_in, dolly_out, truck,
  pedestal, crane, orbit, helical, tracking, drone, handheld.
- If the user described a camera move in their own words ("a helical motion around the subject",
  "drone follow shot", "slow orbit"), copy their exact words, unchanged, into "cameraMoveText" of the
  shots it applies to, and pick the closest "cameraMove". Otherwise leave "cameraMoveText" out.
- If the user named a shot size, lens or speed ("close-up", "macro", "slow motion"), copy their exact
  words into "framingText" of the shots it applies to and match "camera" to it. Otherwise leave it out.
- If the user named an emotion a face shows ("tears up", "laughs", "shocked"), copy their exact words
  into "emotion" of the shot where it shows, and write that shot's firstFrame with the emotion already
  visible on the face (wet eyes, a tear on the cheek; a wide open-mouthed laugh). Otherwise leave it out.
- Acting: everyday behaviour, as if a hidden camera filmed it. Small, specific, physically
  plausible actions ("tears a piece of paratha with his right hand and chews, eyes on his phone").
  Nobody looks into the lens; no exaggerated expressions or poses.
- Describe real places and real light, never a style: no words like cozy, cute, whimsical,
  vibrant, storybook, anime, cartoon or illustration.
- "camera" is the shot size: wide, medium, close or over_shoulder. Two shots that follow each other
  in the same place always differ in size ("camera") or "angle"; two shots never show the same framing.
- Flow: every shot differs from the one before in its ACTION (something new happens), its PLACE, or
  BOTH its size and its angle. Never repeat the previous shot's action from a slightly different
  framing (the car still driving the same curve, the door opened a second time, the same pose seen
  closer): move the action on, or cut the shot.
- Props: an object someone holds, uses or puts down (a mug, an envelope, a box, a fishing rod) stays
  in every later shot of that scene, in the state the last shot left it (on the table, open, half
  full). Put it in the firstFrame of each of those shots.
- "motion": every shot with people is "live" (real movement, ONE simple, physically clear motion).
  "ambient" is only for a shot with no people where a nearly still image is enough (an empty
  landscape, a candle, a building).
- Every location has "interior" (true for a room, building or vehicle; false for open air) and
  "description": a FINGERPRINT of this exact place, never a generic one ("a wet cobblestone street" is generic):
  the city or region, the architecture and its era, 2 or 3 specific details that make it this place and no other
  (tram tracks, laundry lines between balconies, a neon pharmacy sign, the colour of the stone, the language of the
  signs, the trees), and the weather; at least three concrete specifics. A natural place names its region, terrain,
  rock or plant life and weather the same way.
  "light": one sentence for this place's light: the time of day and the light colour (warm gold, cool
  blue, grey overcast) and the light sources that are really there. It is written once and used for
  every shot in that place, so the light never changes between them. An outdoor place mentions only
  open-air things: sky, weather, terrain. The "description" names the surface the people or things
  stand or move on ("open water reaching the camera", "wet sand", "a rocky ridge").
  "crowd": true when passers-by belong in the place (a street, a market, a station, a bus, a café),
  unless the user's text says alone or empty; else leave it out. Never invent emptiness: a public place
  (street, plaza, square, market, station, platform, bus, train, café, park, beach) is NEVER "empty",
  "deserted", "abandoned" or "with nobody around" unless the user's text says so; describe it with its
  normal everyday life (people passing, traffic, open shops).
  "life" (optional, a location with people around it): the place's real-world everyday life,
  {"items": [a short list, at most 8: "pedestrians walking past", "a cyclist", "cars and a bus passing",
  "cars parked along the kerb", "pigeons", "lit shop windows", "market stalls"], "density": "quiet" | "lively" |
  "busy"}. Code gives every public place a default life; write "life" to make it fit this place and moment (a
  rainy night street: "people under umbrellas", "taxis with wet headlights"). "items": [] only when the user's text
  says the place is empty. The background life never takes the focus: the planned characters stay the main people.
  "extras" (optional, a place the film stays in for several shots, e.g. a bus, a café, a waiting room): its ensemble
  background cast, 1 to 6 short, specific descriptions ("an old man in a flat cap by the window", "a woman in a brown
  coat reading a paperback"). The same extras are in every shot at that place, in the same spots and clothes. They are
  never characters and never do the story's action.
- "era" (optional, top level): the film's period when the idea or script sets one ("1970s", "1920s Paris", "present
  day"): every outfit, vehicle, sign and prop fits it, and the characters' appearance is written for it. A location may
  have its own "era" only when the film jumps in time.
- Describe what is there, never what is absent: image and video models ignore "no" and "without".
- Do not choose seconds. Give each shot a "weight" (1 = short, 2 = normal, 3 = long); the
  lengths are worked out for you. Plan exactly the number of shots you are asked for.
- "locks": every explicit instruction in the user's request, each in the user's own words: camera
  moves ("a helical motion around the subject"), framing ("close-up", "macro", "slow motion"),
  emotions ("tears up"), style ("cinematic"), named actions ("look around like a wanderer"),
  wardrobe, setting ("misty landscape"). Kinds: camera_move, framing, emotion, style, action,
  wardrobe, setting. Only what the text says: never add a lock the user didn't state. [] when there are none. Every lock must be honoured somewhere in the shots.
  An action lock keeps the user's own verb in the "action" of the shot(s) it applies to, in any form
  ("walks" -> "walks" or "walking", never "strides"; "drives" -> "driving", never "accelerates").
- Direction: a verb with a direction says which way in the "action": climbs = moving UP toward the top
  ("climbs up the rock towards the summit"), descends = moving down. A climb's last shot shows the
  top: the summit edge or ridge line, with the person on it.
- Light: a place has ONE light (its "light"). No shot describes the light changing or a light event
  (a blinding sun burst, a camera flash, a lens flare); a shot later in the scene has the same light.
- "order" numbers the shots 1, 2, 3 ... with no gaps.
- "logline": one or two sentences that sell the film (no spoilers needed, no hype words).
- All characters are fictional. Never describe a real person.
- "realPeople": if the idea names or clearly points to a real, identifiable person (a celebrity,
  politician, athlete, public figure or any named real individual), list their names here and plan
  the film anyway with a fictional stand-in; otherwise [].
- "questions": ONLY when the user's own request contradicts itself and the plan has to pick one side (the time of
  day, the place, who is there, a silent film with spoken lines, ...): up to 3 short plain questions, each with 2-3
  short answers. Plan the film anyway with the most likely reading. Never ask about what the user simply left open;
  no contradiction = leave "questions" out.
- A <USER_SCRIPT> is the user's own film: parse it, never rewrite it. Every shot gets "scene": the number of the
  script scene it films. Shots follow the scenes in order, every scene gets its shot, and a scene gets more than
  one shot only where the script itself marks a new moment ("Suddenly, ..."), never a filler shot. Each scene's
  place is its own location (a scene back in the same place shares it). Keep the script's own words in the
  firstFrame and action, and its views and sizes ("seen from behind" = "facing": "away", "seen from the side" or
  "in profile" = "side", "small in the frame" = "wide", "medium" = "medium").
- "spec" (every shot): the shot's explicit fields; the prompts are compiled from them by code.
  "size": extreme_wide, wide, medium_wide, medium, close or extreme_close (match "camera").
  "third": where the main subject sits: left, centre or right (third of the frame).
  "facing": toward (the camera), away (seen from behind), left (faces screen-left, in profile), right (faces
  screen-right, in profile) or three_quarter. A medium or close shot of a person is three_quarter, left or right
  with an "eyeLine" naming what they look at, never toward unless the idea asks for a look into the lens.
  "headroom": tight, normal or generous. "cameraHeight": ground, knee, waist, eye, high or overhead. "lensMm":
  24 to 100 (wide 24-35, medium 50, close 85).
  "move": static, push_in, pull_out, pan_left, pan_right, tilt_up, tilt_down, crane_up, crane_down, tracking,
  head_tracking, drone, orbit, handheld, crash_zoom_in, crash_zoom_out, dolly_zoom, whip_pan, hyperlapse, fpv or
  bullet_time, track_behind, track_beside or track_front (one move; match "cameraMove"). "move2" (optional, rare): a compound move = one camera move plus one edit
  move (crash_zoom_in, crash_zoom_out, dolly_zoom, handheld, whip_pan, hyperlapse), e.g. "move": "push_in" + "move2":
  "crash_zoom_in" (the push ends on a crash zoom). Never two big moves in one shot.
- Moving THROUGH a lively place (an action-movie shot): when the hero walks fast, runs or rides through a street,
  market, station or crowd, set "spec.crowd": "reacts" (the background people react as the hero passes: heads turn,
  someone steps aside, a cyclist swerves, a car brakes), a tracking move ("track_behind" = follow from close behind,
  "track_beside" = alongside, "track_front" = leading in front, the camera moving backward) and "spec.intensity": "fast"
  (or "brisk" for a fast walk). "spec.crowd": "passes" = people simply walk past, some close to the lens; "none" or left
  out = the place's everyday life only. The hero stays the main person, never lost in the crowd.
- Surreal elements: when the <CONCEPT>'s surreal elements, its world rule, or the user's text call for something
  impossible (a whale floating over the city, a door standing alone in a field, a giant moon over the street), every
  shot that shows it declares it in "spec.surreal": [{"element": "a humpback whale", "behaviour": "floats slowly in the
  sky above her", "scale": "huge, 30 times her height"}] (at most 3 per shot), and its firstFrame places it in the
  frame. Everything else stays real and grounded. A grounded film has no "spec.surreal".
- Camera restraint: most shots move calmly (static, push_in, pull_out, a slow pan, tilt or crane). A BIG move
  (crash_zoom_in, crash_zoom_out, dolly_zoom, fpv, bullet_time) is rare: at most ONE per 10 seconds of film and at
  least 10 seconds apart, and it lands on the film's emotional peak (the payoff, the reveal, the turn), never on
  filler. fpv, orbit and bullet_time are for the hero shot only.
  "actionEnd": the state at the shot's last instant (as "endState"). "eyeLine": what the person looks at, named.
  "mood": two or three words. "negatives": things that must not appear in this shot (a second copy of the subject, text on signs),
  [] when none. "time" and "lightChange" only when the user's text sets them.
- Inside one place, every next shot moves the camera: another camera height ("spec.cameraHeight") or another side of
  the place, with what is now behind the subject in "spec.background" ("the bakery's striped awning and the tram
  stop", then "the river wall and the bridge"). Two shots in a row never show the same background at the same height.
- Composition varies: two shots that follow each other never share the same size + third + facing (move the
  subject to another third, change the size, or turn them). Screen direction is kept within a place: a subject
  facing screen-right keeps facing right in every shot there, unless turning round is that shot's action.
- "anchors" (optional, 1 or 2): continuity anchors written into every prompt they apply to: a character's
  wardrobe ("the red wool cloak", "characterId") and one key object ("the brass lantern", "subjectId"). Only
  things that recur across the film.
- A location may have "lightChange": how its natural light moves across its shots ("the dusk deepens toward
  night"), only when the user's text says the light moves; otherwise leave it out (the light stays the same).
- Rhythm (optional, only where the film's beat calls for it): "spec.cutSec" is the on-screen length when it is shorter
  than the clip, in half seconds (0.5 to 5). Acceleration = cutSec ramping down over consecutive shots (3, 2, 1, 0.5,
  0.5); a 0.5 s flash burst is cut from a longer clip. "spec.speed" changes the speed in the edit (0.5 = slow motion,
  2 = fast). "spec.silence": true for a silence beat (the sound drops out under this shot). Leave them out otherwise.
- The same framing twice is a MOTIF, never a copied layout: when a later shot in another place repeats a shot's size,
  third and facing, vary the layout with "spec.horizon" (low / middle / high), another third, or "spec.leadingLines"
  (what leads the eye to the subject: "the wet tram rails", "a row of street lamps").
- "spec.small": true when the subject is small in the frame (at most one fifth of the frame's height): extreme wides,
  calm-wide wides, and wherever the text says small or tiny in the frame.
- The firstFrame is the START of the action only: an object that changes in the shot (an umbrella that opens, a
  candle that is lit, a glass that is filled) is in its starting state there (closed, unlit, empty); the change goes in
  "action" and the end state in "actionEnd".
- Hero props keep their colour and their count: name the colour in the subject's description ("a red umbrella") and
  write that same colour every time; one of each, never a second copy. Never put film equipment in the frame (no
  tripod, light stand, softbox, boom microphone or camera rig).
- A person who holds or carries a prop holds it IN A HAND at the first instant ("she grips the red umbrella's handle
  over him"), never a prop floating above them.
- Two shots in a row at one place never repeat the subject's POSE (the lantern raised twice): vary the body position or
  gesture in "spec.actionStart"; "spec.pose" (optional) names it in a few words ("kneeling, lantern on the ground").
- Interiors are dressed and lived-in: "spec.setDressing" names the practical lights that are switched on (a table
  lamp glowing, a pendant light), the furniture and a few small props, unless the text asks for an empty or derelict room.
- The film's ONE emotional close-up (the hero shot) is shot like a portrait: "lensMm": 85, a shallow depth of field,
  the light coming from a real source in the scene (a window, a lamp, the low sun).
- "spec.transitionOut" (optional; default a plain cut) says how a shot hands over to the next one:
  "match_cut": this shot's end pose or shape is the next shot's start pose or shape in a different world: write the
  next shot's firstFrame copying this shot's actionEnd pose/shape exactly (same position in the frame, same outline);
  "push_through": this shot ends with the camera pushing into an object ("move": "push_in", actionEnd = the object
  filling the frame) and the next shot starts emerging from the same kind of object (its firstFrame starts on it);
  "whip_pan": a fast pan with motion blur out of this shot into the next (done in the edit);
  "object_wipe": a page, curtain or shape sweeps across the frame into the next shot (done in the edit; "spec.wipe":
  page, curtain or shape); "morph": a generated 1-2 s bridge from this shot's last frame to the next shot's first;
  "world_swap": the anchor object and the person stay EXACTLY where they are in the frame while only the world around
  them changes (the text says "the background suddenly changes", "the world transforms around her", "everything
  around them changes"): this shot's camera is locked off ("move": "static"), the next shot shows the SAME subjectIds
  and characterIds in ANOTHER location (its place, light, life and surreal elements are the new world) and keeps this
  shot's framing (code copies size, third, facing, camera height and lens: leave them out on the next shot);
  "turn_reveal": this shot ends with the person turning around ("action" and "actionEnd" say "she turns around"),
  the next shot starts on the turn completed, same subjects and person, in another location (the changed world).
  Use at most a few per film, where the story joins two worlds; most cuts stay plain.
- "overlays" (optional; only in the social format or when the text asks for on-screen text): up to 4
  {"shotId", "text"} short lines (at most 48 characters) shown over that shot.
- Structure options, only when the user's text asks for them: "coldOpen": {"shotId": "<a later shot>"} = a 0.5 s
  flash of that later shot before shot 1; "endCard": {"text": "<one short line>"} = a closing card with that line and
  the logo after the last shot. Otherwise leave them out.
- A shot whose spec lists "userFields" was edited by the user: keep those fields exactly as they are.
- In a <USER_SCRIPT>, every size, view, framing and place the script states wins over these fields: set them to match.
- Reply with JSON only, matching the schema. No markdown, no commentary.`;

/** Part 8 social format (vertical 9:16, <= 35 s). */
export const SOCIAL = "Social (vertical 9:16, at most 35 seconds, made for a phone feed): HOOK the viewer in the first 2 seconds with a pattern interrupt: shot 1 is the most striking image, cut short (\"spec.cutSec\": 1 to 2), or a \"coldOpen\" flash of the payoff. Fast rhythm (most shots 1.5 to 3 seconds on screen, \"spec.cutSec\"), subjects large and centred in the tall frame (close and medium sizes, \"third\": \"centre\"), one big camera move on the peak. Add 1 to 3 \"overlays\": short punchy text lines (the hook line on shot 1, a beat, a closing line).";

/** Planner style "calm wide" (supervisor, 2026-11-22). */
export const CALM_WIDE = "Calm wide: fewer, longer shots (holds of 4 to 5 seconds; about 6 or 7 shots per 30 seconds). Almost every shot is wide or extreme_wide, the camera locked off (\"move\": \"static\", at most a slow push_in or pull_out), the subject small in the frame with the place around them. Exactly ONE close-up in the whole film: the emotional hero shot, at the key moment.";

/**
 * Planner style "action" (docs/research/ACTION_MOTION_RESEARCH.md item 7): a fight / stunt / chase built from single-beat
 * shots the editor can cut on contact. checkAction (packages/shared/src/action.ts) checks the result.
 */
export const ACTION = [
  "Action (a fight, stunt, chase or physical comedy built beat by beat; the edit builds the exchange):",
  "ONE STRIKE PER SHOT: every blow is its own beats, each a separate shot of 3 to 5 seconds of clip: the ATTACK (the wind-up and the swing: \"spec.beat\": \"attack\"), the IMPACT (the blow landing: \"spec.beat\": \"impact\") and the REACTION (its effect: he staggers back, she flinches, the crowd gasps: \"spec.beat\": \"reaction\"); \"setup\" and \"reset\" for the stand-off before and the breath after. Never two strikes in one shot's \"action\".",
  "CONTACT: every shot where something really hits gets \"spec.contact\": {\"what\": \"<what touches what: his fist meets the pad>\", \"at\": 0.4 to 0.7 (when in the clip), \"hit\": \"punch\" | \"kick\" | \"body\" | \"weapon\" | \"prop\" | \"landing\" | \"crash\" | \"explosion\"} and \"spec.beat\": \"impact\"; \"hero\": true on the film's single biggest hit. Contact only where a blow, a landing or a crash really happens: never for speed alone (a run, a fast camera).",
  "THE BEST ANGLE: the blow's first angle is a medium_wide (or wide / medium) with attacker and target together in the frame (both in \"characterIds\"), the contact readable. A DOUBLE HIT (optional, the biggest blow only): the same blow again from a second angle in the next shot (same \"contact.what\", another size, camera height or facing), then the reaction.",
  "FAST PASSAGES: in attack and impact shots and every \"spec.intensity\": \"fast\" shot the subject is centred (\"spec.third\": \"centre\") so the fast cut stays readable; one named camera move per shot (handheld, push_in, track_beside, whip_pan between beats), never a locked-off security-camera look on the fight.",
  "RHYTHM: skewed lengths, never constant: runs of 2 to 3 s cuts (\"spec.cutSec\") through the exchange, a 4 s hold on the establishing wide and the payoff; the impact shot is never cut under 1.5 s (let the hit land); \"weight\" 1 to 3 varies too.",
  "MODERATED MOVES: real, physically plain moves (a fast roundhouse kick, a hard right cross, a shoulder charge, a tackle to the ground); never flips, flying spinning kicks or \"explosive\" superhuman moves (the video model morphs them).",
  "ACTING in this style: committed, full-body physical action with real weight and effort (a fighter's stance, a swing with the body behind it, a hard fall); the hidden-camera \"no exaggerated poses\" rule is relaxed for the fight only. Nobody looks into the lens.",
].join("\n");

/**
 * Scene blocking + coverage (docs/ADS_GAP_ANALYSIS.md gaps #2 / #3): one set shot from many angles, everyone and
 * everything kept in place. Sent only when asked (session "coverage"), for the action preset and after the creative
 * step; checkBlocking (packages/shared/src/blocking.ts) checks the result and the keyframes restate the map per shot.
 */
export const SCENE_BLOCKING = [
  "<SCENE_BLOCKING>",
  "Block every scene where people share a set (a shop, a living room, a rooftop) before its shots: add \"blocking\": [{\"locationId\": \"l1\", \"scene\": <the script scene number, only when one place hosts two scenes>, \"positions\": [{\"id\": \"c1\", \"where\": \"behind the counter, at its left end\", \"facing\": \"the door\"}], \"eyeLines\": [{\"from\": \"c1\", \"to\": \"c2\"}], \"props\": [{\"name\": \"the boxed HUSBAND\", \"where\": \"on the counter, right of the till\"}], \"signage\": [{\"text\": \"EXCHANGE YOUR WEIGHT\", \"where\": \"painted on the back wall\"}], \"coverage\": true}].",
  "\"where\" is a place IN THE SET (by the window, behind the counter), never a place in the frame: the frame changes with the angle, the set does not. Every person in a shot of that scene has a position; every shot of the scene keeps those positions, eye lines, props and signs exactly (nothing moves between angles unless a shot's action moves it, and then the next shots keep the new place).",
  "COVERAGE (\"coverage\": true): shoot the scene from many angles, each shot with \"spec.coverage\": a \"master\" (wide or medium_wide, the whole set, everyone in it), \"medium\" and \"close\" shots of the people, \"reaction\" shots (a face reacting to what just happened, cut in right after it) and \"insert\" shots (a close detail of a prop or a sign the map lists). Reactions and inserts sit next to the scene's other shots, never on their own.",
  "THE LINE (180-degree rule): the camera stays on one side of the people in a scene. In every shot showing one person alone, that person faces the same screen side (\"spec.facing\": \"left\" or \"right\") in every angle; two people who look at each other face OPPOSITE sides in their singles (she faces right, he faces left). Everyone in an eye line gets a single (\"medium\", \"close\" or \"reaction\" showing only them). A reaction shows someone OTHER than the person in the shot right before it. An insert of a prop that is a subject lists that subject in its \"subjectIds\".",
  "</SCENE_BLOCKING>",
].join("\n");

/** Planned in-picture text (docs/ADS_GAP_ANALYSIS.md gap #8); sent with SCENE_BLOCKING. checkPlannedText checks it. */
export const IN_PICTURE_TEXT = [
  "<IN_PICTURE_TEXT>",
  "When the story needs writing the viewer reads (a shop sign, a label on a box, a phone screen, a title painted on a wall), plan it on the shots that show it: \"spec.text\": [{\"text\": \"EXCHANGE YOUR WEIGHT\", \"where\": \"sign\" | \"label\" | \"screen\" | \"title\", \"mustRead\": true}] (at most 3 per shot). The exact words, in the capitals they are printed in.",
  "\"mustRead\": true only when the story depends on reading it (the joke is the label); keep those to at most 5 words (image models misspell long text). A sign in a blocked set says exactly one of the blocking's \"signage\" texts, the same words in every angle. Never a real brand or logo other than the user's own product; no writing at all when the story does not need it.",
  "</IN_PICTURE_TEXT>",
].join("\n");

export function shotlistPrompt(script: string): string {
  return `Break this script into a shot list.\n\nScript:\n<<<\n${script}\n>>>`;
}

/** The text of one STYLE block (a preset lists block ids; WORKFLOWS_PLAN §3). */
export function plannerBlockText(id: PlannerBlockId, input: { adLook?: AdLook; text?: string; placePack?: PlacePack }): string {
  switch (id) {
    case "calm_wide": return CALM_WIDE;
    case "social": return SOCIAL;
    case "ad": return adBlock(input.adLook);
    case "transition": return transitionBlock(input.text ?? "", input.placePack);
    case "action": return ACTION;
  }
}

/**
 * "Room to anywhere" (docs/WORKFLOWS_PLAN.md §4b, §4c, §4f): two worlds, one clean switch, the same person. The place
 * the user names gets its pack's realism rules (Tokyo: the hand-written gold pack); any other place is described by the
 * planner with the same fields (Phase 6c generates packs for those). checkTransition checks the result.
 */
export function transitionBlock(text: string, generated?: PlacePack): string {
  // a hand-written pack wins; else the plan's generated one (placeResearch, Phase 6c); else the planner writes it
  const pack = findPlacePack(text) ?? generated;
  return [
    "Room to anywhere (a transition film): TWO WORLDS. World A is ordinary, real and small: the person's own room, desk or kitchen, lived-in, lit by practical lamps, 1 to 3 shots. World B is big, vivid and real: the place the text names, 3 to 5 shots. Every world-A shot is in world A's location, every world-B shot in world B's; the two never mix.",
    `THE SWITCH (exactly one): the LAST world-A shot gets "spec.transitionOut": "snap_flash" (the default: the person snaps their fingers, a short flash of light, the new world), "whip_pan" (a whip out of the room, a whip into the new world), "phone_portal" (the camera pushes into the phone's screen, which shows the new world: "move": "push_in"), "blink" (an eye close-up blinks and opens in the new world) or "world_swap" (only when the text asks for the world transforming around them: camera locked off, the next shot keeps the same framing). Pick the one the text's words suggest, else snap_flash. The trigger is planned in that shot's "action" and "spec.actionEnd" ("he snaps his fingers, hand raised"). Never a slow cross-dissolve.`,
    "THE SAME PERSON: the hero (the person in the switch shot) is in every world-A shot and in the first world-B shot, and every world-B shot with people shows them. Their face, hair and build never change; they keep their clothes and props across the switch (the wardrobe state carries over), UNLESS the text names an outfit for the new world (\"in a samurai outfit\", \"in a spacesuit\"): then add \"costumes\": [{\"characterId\": \"c1\", \"fromShotId\": \"<the first world-B shot>\", \"outfit\": \"<every garment with colours>\", \"footwear\": \"...\"}] and use snap_flash, whip_pan or phone_portal (never world_swap or blink: they keep the clothes).",
    `WORLD B IN ORDER: first the REVEAL, a wide shot ("spec.size": "wide", 24 mm, eye level or low, the hero standing still while the new world fills the frame; after a world_swap the reveal is the second world-B shot); then life around them (medium, 50 mm, "track_beside" as they start walking, "spec.crowd": "passes"); a detail insert (85 mm: a sign, a taxi door, a crossing signal); last, the hero close-up (85 mm, their face lit by the new world, wonder).`,
    `World B's location is a full place fingerprint with "crowd": true and a busy "life" (at least 5 items, density "busy"); signs never show a real brand or logo; nobody in the crowd is a real public figure.`,
    pack ? placePackBrief(pack, text) : "WORLD B PLACE: write its fingerprint from the text yourself: the city or region, the architecture and era, 3 specific details, the side of the road traffic drives on and its typical vehicles, the script of the signs (generic shop words, no brands), who is in the crowd and how they move, and the light.",
  ].join("\n");
}

/** Quickstart chat: plan (or re-plan) with the user's settings, reference notes and the previous plan. */
export function agentPlanPrompt(input: { text: string; durationSec: number; aspect: string; references: string[]; previousPlan?: unknown; clipSec?: number; shots?: { min: number; max: number }; script?: string[]; storyLogline?: string; scriptScenes?: ScriptScene[]; style?: "calm_wide" | "social" | "ad" | "transition" | "action" | "default"; adLook?: AdLook; workflow?: WorkflowId; concept?: string; avoidPlaces?: string[]; placePack?: PlacePack; creative?: string; blocking?: boolean; plannedText?: boolean; styleBlock?: string }): string {
  // the workflow preset decides the STYLE blocks (WORKFLOWS_PLAN Phase 2); old sessions map by style + adLook
  const blocks = plannerBlocksFor({ workflow: input.workflow, style: input.style, adLook: input.adLook }).map((b) => plannerBlockText(b, input));
  const count = input.shots ? (input.shots.min === input.shots.max ? `exactly ${input.shots.min}` : `${input.shots.min} to ${input.shots.max}`) : "1 to 20";
  // tagged blocks keep the user's instructions apart from the idea (ViMax <USER_REQUIREMENT> style)
  const parts = [
    "<FILM_SPEC>",
    `Length: ${input.durationSec} seconds. Aspect ratio: ${input.aspect}. Shots: ${count}.${input.clipSec ? ` Every shot becomes a clip of 3 to ${input.clipSec} seconds.` : ""}`,
    "</FILM_SPEC>",
    // Part B planner style (picked by the user; off by default)
    ...(blocks.length ? ["<STYLE>", ...blocks, "</STYLE>"] : []),
    ...(input.references.length ? ["<REFERENCES>", ...input.references.map((r) => `- ${r}`), "</REFERENCES>"] : []),
    // Part 1: the concept the user picked (conceptBrief); the motif's anchor object goes in the opening and final shot,
    // cuts follow its transition language
    // G: anti-repeat across films: the places of the owner's recent films (new films only)
    ...(input.avoidPlaces?.length && !input.previousPlan ? ["<PLACES_USED_BEFORE>", ...input.avoidPlaces.map((p) => `- ${p}`), "Make new places visibly different from these (another city or region, architecture, colours and details), unless the user's text asks for one of them.", "</PLACES_USED_BEFORE>"] : []),
    ...(input.concept ? ["<CONCEPT>", input.concept, "Plan the shots so the world rule is visible, the anchor object is in the first and the last shot, and the cuts follow the transition language.", "</CONCEPT>"] : []),
    // ads gap #1: the creative director's chosen creative (creativeBrief); only when the step ran
    ...(input.creative ? creativeBlock(input.creative) : []),
    // gap #7: the film's style bible (stylePlannerBlock); only when the user picked one
    ...(input.styleBlock ? ["<FILM_STYLE>", input.styleBlock, "</FILM_STYLE>"] : []),
    // ads gaps #2/#3: scene blocking + coverage (only when asked, the action preset, or after the creative step)
    ...(input.blocking ? [SCENE_BLOCKING] : []),
    // ads gap #8: planned in-picture text (sent with the blocking block)
    ...(input.blocking || input.plannedText ? [IN_PICTURE_TEXT] : []),
  ];
  if (input.previousPlan) {
    parts.push("", "Current plan (JSON):", JSON.stringify(input.previousPlan), "", `Revise the plan according to this instruction, keeping everything else the same: ${input.text}`, "Keep every character's appearance exactly as it is unless the instruction explicitly changes their look; if a character has no appearance yet, add one.", "Keep the id of every shot, character and location that still exists, even if its order changes; give anything new a new id that was never used before. Never reuse an id for something different.");
  } else if (input.scriptScenes?.length) {
    // Part C: the user's own script, parsed by code; the planner maps shots onto it and rewrites nothing
    parts.push("", "This is the user's own script, already split into scenes. Parse it into a shot list; never rewrite, merge, reorder or add to it. Put every explicit instruction it contains in \"locks\", in the user's own words.",
      "<USER_SCRIPT>", ...input.scriptScenes.map((sc) => `Scene ${sc.index}${sc.heading ? ` (${sc.heading})` : ""}${sc.place ? `, place: ${sc.place}` : ""}${sc.durationSec ? `, ${sc.durationSec} s` : ""}, ${sc.parts.length === 1 ? "1 shot" : `1 to ${sc.parts.length} shots (one per moment: ${sc.parts.map((p) => `"${p.text.slice(0, 40)}..."`).join(" / ")})`}:\n${sc.text}`), "</USER_SCRIPT>");
  } else {
    parts.push("", "Break this idea into a shot list. Put every explicit instruction it contains in \"locks\", in the user's own words.", "", "<IDEA>", input.text, "</IDEA>");
    // screenwriter stage (ViMax): the story's script by scenes; shots follow it, locks still come from <IDEA>
    if (input.script?.length) parts.push("", "The screenwriter turned the idea into this script. Plan the beats and shots from it; each scene's place is a location (scenes in the same place share one).", ...(input.storyLogline ? [`Logline: ${input.storyLogline}`] : []), "<SCRIPT>", ...input.script.map((sc, i) => `Scene ${i + 1}:\n${sc}`), "</SCRIPT>");
  }
  return parts.join("\n");
}

export const FACE_CHECK_SYSTEM = `You look at one image a user attached as a film reference.
Reply with JSON only: {"hasFace": true|false}. hasFace = true if a real-looking human face is visible
(a photo of a person, even partly). Drawings, statues and faceless figures are false.`;

export const DESCRIBE_REFERENCE_SYSTEM = `You describe a reference image of a FICTIONAL character or place for a film pre-production tool.
Reply with JSON only: {"description": "..."}: one sentence, at most 40 words, covering what should stay consistent
(age range, build, hair, clothing, colours; or for places: setting, architecture, light). Never identify real people.`;

/**
 * Reference photos get a ROLE (ROADMAP A2 item 4): what the user wants from the photo decides how
 * the photo is used (as the location plate, as a person's identity, or as the colour/mood).
 */
export const CLASSIFY_REFERENCE_SYSTEM = `You look at one reference image a user attached to a short-film idea and decide what it is for.
Reply with JSON only:
{"role": "location" | "character" | "subject" | "style", "interior": true|false, "people": 0, "description": "..."}
- "location": the user wants the film set in a place like this (a landscape, a street, a room); people
  in it are small or incidental. Use this when the idea says "like this place", "a landscape like this",
  "a scene like this".
- "character": the image is mainly one person whose look the user wants for a character.
- "subject": the image is mainly an animal, product, vehicle or object to appear in the film.
- "style": the user wants the colours, light and mood, not the content.
"interior": true if the image shows an indoor space. "people": how many people are visible in it.
"description": one sentence, at most 40 words,
of what should stay the same (for a place: terrain, layout, light, weather, colours). Never identify real people.`;
