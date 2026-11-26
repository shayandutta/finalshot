/**
 * Gap #15 (docs/GAPS_1126_PLAN.md): the 180-degree line, checked on the keyframe image. For a shot of a BLOCKED scene
 * with people whose screen side the scene keeps (packages/shared/src/sceneAxis.ts sceneAxisExpectations), one blind
 * judge call (sceneaxis-v1, purpose "continuity": the free judge chain with its fallback and cache) reads where each
 * person is and which way they face; code compares with the plan's sides. A crossed line is one SOFT gate problem with a
 * redraw hint (isSoftProblem: "screen direction"). A quota error passes through (the gate turns it into JudgeQuotaError:
 * the keyframe waits, like the other gate judges); a malformed reply after the repairs is a warning, not a check.
 * Cost: one Flash judge call per such keyframe try (NOT MEASURED).
 */
import { LlmOutputError, SCENE_AXIS_SYSTEM, SCENE_AXIS_VERSION, sceneAxisPrompt, type LlmClient } from "@frameloop/llm";
import { checkSceneAxisReply, sceneAxisExpectations, sceneAxisProblems, SceneAxisReplySchema, ShotListSchema, type AxisPerson, type SceneAxisReply } from "@frameloop/shared";
import type { Node } from "@frameloop/db";
import type { Deps } from "../deps";

export type SceneAxisResult = {
  version: typeof SCENE_AXIS_VERSION;
  problems: string[];
  warnings: string[];
  /** the people asked about, with the side the scene keeps for each */
  people: AxisPerson[];
  reply?: SceneAxisReply;
  model?: string;
};

/** One blind judge call and the code's decision. Quota errors pass through; a malformed reply = a warning. */
export async function checkSceneAxisImage(llm: LlmClient, input: { image: Buffer; people: AxisPerson[]; projectId?: string; model?: string }): Promise<SceneAxisResult> {
  const base = { version: SCENE_AXIS_VERSION, people: input.people } as const;
  if (!input.people.length) return { ...base, problems: [], warnings: [] };
  try {
    const { value, model } = await llm.structured(SceneAxisReplySchema, {
      purpose: "continuity",
      system: SCENE_AXIS_SYSTEM,
      prompt: sceneAxisPrompt({ people: input.people }),
      images: [{ mimeType: "image/png", data: input.image }],
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.model ? { model: input.model } : {}),
      check: (v) => checkSceneAxisReply(v, input.people),
    });
    return { ...base, problems: sceneAxisProblems(input.people, value), warnings: [], reply: value, model };
  } catch (err) {
    if (err instanceof LlmOutputError) return { ...base, problems: [], warnings: ["the 180-degree line could not be checked (malformed judge reply): not checked"] };
    throw err;
  }
}

/** The gate's entry: undefined when there is nothing to check (not a keyframe, no plan, no blocked scene, no screen side). */
export async function sceneAxisFor(deps: Pick<Deps, "llm" | "prisma">, node: Node, image: Buffer, opts: { projectId: string; model?: string }): Promise<SceneAxisResult | undefined> {
  if (node.type !== "shot_keyframe" || !node.planKey) return undefined;
  const session = await deps.prisma.quickstartSession.findFirst({ where: { projectId: node.projectId }, orderBy: { createdAt: "desc" }, select: { plan: true } });
  const plan = ShotListSchema.safeParse(session?.plan);
  if (!plan.success || !plan.data.blocking?.length) return undefined;
  const people = sceneAxisExpectations(plan.data, node.planKey);
  if (!people.length) return undefined;
  return checkSceneAxisImage(deps.llm, { image, people, projectId: opts.projectId, ...(opts.model ? { model: opts.model } : {}) });
}
