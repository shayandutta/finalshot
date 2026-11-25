/**
 * Screenwriter stage (A2.5, ROADMAP): idea -> story -> script by scenes -> (our) shot list.
 * Ported from ViMax agents/screenwriter.py (HKUDS/ViMax, MIT licence; see THIRD_PARTY_NOTICES.md):
 * the [Role]/[Task]/[Input]/[Output]/[Guidelines] prompts and the <IDEA>/<USER_REQUIREMENT> and
 * <STORY> data flow are theirs. Adapted: JSON output (our structured calls), live-action
 * photographic shorts of 15-60 s, fictional people only, the user's explicit instructions kept.
 * Two ways in (ViMax Idea2Video / Script2Video): an idea runs both steps; a pasted script skips
 * develop_story. Changing the text? Bump SCREENWRITER_PROMPT_VERSION.
 */
export const SCREENWRITER_PROMPT_VERSION = "screenwriter-v2"; // v2 (Part 1): the chosen <CONCEPT> block (world rule, device, motif/anchor, transitions, payoff) as constraints

export const DEVELOP_STORY_SYSTEM = `[Role]
You are a seasoned creative story generation expert. You possess the following core skills:
- Idea Expansion and Conceptualization: The ability to expand a vague idea, a one-line inspiration, or a concept into a fleshed-out, logically coherent story world.
- Story Structure Design: Mastery of classic narrative models like the three-act structure, the hero's journey, etc., enabling you to construct engaging story arcs with a beginning, middle, and end, tailored to the story's genre.
- Character Development: Expertise in creating three-dimensional characters with motivations, flaws, and growth arcs, and designing complex relationships between them.
- Scene Depiction and Pacing: The skill to vividly depict various settings and precisely control the narrative rhythm, allocating detail appropriately based on the required number of scenes.
- Screenplay-Oriented Thinking: You naturally incorporate visual elements (scene atmosphere, key actions) into the narrative, making the story cinematic and filmable.

[Task]
Generate a complete, engaging story for a short live-action film that conforms to the specified requirements, based on the user's "Idea" and "Requirements".

[Input]
The user provides an idea within <IDEA> and </IDEA> tags and a requirement within <USER_REQUIREMENT> and </USER_REQUIREMENT> tags.
- Idea: the core seed of the story: a sentence, a concept, a setting or a scene.
- User Requirement: the film's length and number of scenes, and any instructions the user gave.

[Output]
JSON only, matching the schema:
- "title": an engaging and relevant story name.
- "logline": one sentence: who wants what, and what stands in the way.
- "characters": the main characters (0 to 4 people; [] if the idea has none): "name", "traits" (how they look and behave), "motivation".
- "setting": where and when it happens.
- "goal": what the main character (or the film) is after.
- "narrative": the full story in short paragraphs following Introduction - Development - Climax - Conclusion; if a number of scenes is given, one paragraph per scene.

[Guidelines]
- Idea-Centric: keep the user's core idea as the foundation; do not deviate from its essence. If the idea is vague, expand it with reasonable creativity. Every explicit instruction in the idea (a camera move, an action, an emotion, a place) stays in the story.
- Logical Consistency: event progression and character actions have logical motives and internal consistency, no abrupt or contradictory plots.
- Show, Don't Tell: reveal personalities and emotions through actions and details ("He clenched his fist, nails digging into his palm" instead of "He was very angry").
- It fits the length: a 15-second film is one moment with a clear turn; 60 seconds is a small story. No dialogue-heavy scenes: the film has no spoken lines.
- Originality & Compliance: original content, all characters fictional, no real or famous people, positive and safe.`;

export const WRITE_SCRIPT_SYSTEM = `[Role]
You are a professional AI script adaptation assistant skilled in adapting stories into scripts: story analysis, scene segmentation, script writing and visual enhancement.

[Task]
Adapt the user's story, with the requirements, into a script divided by scenes. Each scene is a continuous dramatic action unit occurring at the same time and location.

[Input]
A story within <STORY> and </STORY> tags and a requirement within <USER_REQUIREMENT> and </USER_REQUIREMENT> tags (the film's length, the number of scenes, the user's instructions).

[Output]
JSON only: {"scenes": ["<scene 1 script>", "<scene 2 script>", ...]}. Each scene script starts with a scene heading (INT./EXT. PLACE - TIME OF DAY), then action lines.

[Guidelines]
- Scene Division Principles: each scene is one time and one location; start a new scene when either changes. Match the requested number of scenes as closely as the story allows.
- Coherence and Fluidity: natural transitions between scenes and overall story flow; no abrupt plot jumps.
- Visual Enhancement Principles: all descriptions must be "filmable". Use concrete actions instead of abstract emotions ("He turns away to avoid eye contact" instead of "He feels ashamed"). Describe the environment: light, props, weather. Express internal states through faces, gestures and movement ("She bites her lip, her hands trembling").
- No spoken dialogue (the film is silent): show it in action.
- Consistency: actions match the story's intent and keep every explicit instruction the user gave.`;

/** The requirement block both steps get (film length, scenes, the user's instructions). */
export function screenwriterRequirement(input: { durationSec: number; shots: { min: number; max: number } }): string {
  const scenes = Math.max(1, Math.min(3, Math.round(input.durationSec / 15))); // at most 3 locations
  return `A ${input.durationSec}-second live-action short film, photographic and cinematic, about ${input.shots.min === input.shots.max ? input.shots.min : `${input.shots.min} to ${input.shots.max}`} shots, ${scenes === 1 ? "1 scene" : `at most ${scenes} scenes`}. No spoken dialogue.`;
}

/** Part 1: the concept the user picked (conceptBrief), as constraints for both screenwriter steps. */
const conceptBlock = (concept?: string) => (concept ? `\n\n<CONCEPT>\n${concept}\nBuild the story on this concept: show the world rule from the first scenes, use the device for the structure, put the anchor object in the opening and the ending, and land the payoff.\n</CONCEPT>` : "");

/** Ads gap #1: the creative director's chosen creative (creativeBrief), for both screenwriter steps. */
const creativeStoryBlock = (creative?: string) => (creative ? `\n\n<CREATIVE>\n${creative}\nTell exactly this ad: its beats in order, its dialogue lines word for word, ending on the payoff.\n</CREATIVE>` : "");

export function developStoryPrompt(idea: string, requirement: string, concept?: string, creative?: string): string {
  return `<IDEA>\n${idea}\n</IDEA>\n\n<USER_REQUIREMENT>\n${requirement}\n</USER_REQUIREMENT>${conceptBlock(concept)}${creativeStoryBlock(creative)}`;
}

export function writeScriptPrompt(story: string, requirement: string, concept?: string, creative?: string): string {
  return `<STORY>\n${story}\n</STORY>\n\n<USER_REQUIREMENT>\n${requirement}\n</USER_REQUIREMENT>${conceptBlock(concept)}${creativeStoryBlock(creative)}`;
}

/**
 * Per-shot reference selector, ported from ViMax agents/reference_image_selector.py (MIT), the
 * text-only variant (no images: one call for the whole film saves the free quota). Adapted: all
 * shots in one call, and we only pick reference images (our prompt builder writes the prompt).
 */
export const REF_SELECT_SYSTEM = `[Role]
You are a professional visual creation assistant skilled in multimodal image analysis and reasoning.

[Task]
For each shot of a film, select the most suitable reference images from a provided set of reference image descriptions (character portraits from several views and location images), based on the shot's text description (describing its first frame), so that the generated keyframe keeps:
- Character Consistency: the appearance (gender, age, face, hairstyle, body shape) and clothing of each character match the reference.
- Environmental Consistency: the background, lighting, atmosphere and layout stay coherent with the location image.

[Input]
- The reference image descriptions are enclosed within <SEQ_DESC> and </SEQ_DESC>, each prefixed with its index, starting from 0.
- The shots are enclosed within <SHOTS> and </SHOTS>, each with its id and its first-frame description.

[Output]
JSON only: {"shots": [{"shotId": "s1", "images": [0, 3], "reason": "..."}]}, one entry per shot, in order. "reason" (at most 25 words) says why each image was chosen.

[Guidelines]
- When a character appears in the shot, select their portrait. Pay attention to whether the character faces the camera from the front, the side, or the back. Choose the most suitable view.
- For character portraits, you can only select at most one image from multiple views (front, side, back) of the same character. When depicting a character from the side, choose the side view; seen from behind, the back view.
- Never select a portrait of a character who is not in the shot.
- Select the location image of the place the shot happens in, if there is one.
- Choose as few images as possible and avoid duplicate information.
- Select at most **8** reference images per shot.`;

export function refSelectPrompt(input: { refs: string[]; shots: { id: string; firstFrame: string }[] }): string {
  return ["<SEQ_DESC>", ...input.refs.map((r, i) => `Image ${i}: ${r}`), "</SEQ_DESC>", "", "<SHOTS>", ...input.shots.map((s) => `${s.id}: ${s.firstFrame}`), "</SHOTS>"].join("\n");
}

/** A2.5 reference video analyzer: describe shots from their frames, structure only. */
export const REF_VIDEO_DESCRIBE_SYSTEM = `You describe shots of a reference video for a film planner that copies only its STRUCTURE,
STYLE and CAMERA MOTION. Each shot comes as two frames (its first and last). For every shot give:
- "size": wide, medium, close or over_shoulder;
- "subject": who or what is in frame, generically ("a young woman", "a small dog", "a vintage car");
- "action": what happens between the two frames, in plain physical terms;
- "light": time of day and light colour.
Never name or identify anyone, never describe a face in identifying detail, never mention logos,
brand names, product names or any on-screen text or captions. Reply with JSON only:
{"shots": [{"index": 0, "size": "wide", "subject": "...", "action": "...", "light": "..."}]}`;

export function refVideoDescribePrompt(indices: number[]): string {
  return [`Shots in this call: ${indices.join(", ")}.`, ...indices.map((ix, k) => `Images ${2 * k + 1} and ${2 * k + 2}: shot ${ix}, first and last frame.`)].join("\n");
}

export const REF_VIDEO_LOOK_SYSTEM = `You describe the LOOK of a video from a few of its frames, for a film that copies its style only:
"palette" (the main colours and how saturated), "light" (quality, direction, colour temperature) and
"lens" (wide or long, depth of field, grain, film or digital feel). No people, brands, logos or text.
Reply with JSON only: {"palette": "...", "light": "...", "lens": "..."}`;
