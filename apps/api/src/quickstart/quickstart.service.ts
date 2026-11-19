import { ConflictException, Injectable, NotFoundException, Optional, UnprocessableEntityException } from "@nestjs/common";
import { lockProject, type Prisma } from "@frameloop/db";
import { SHOTLIST_SYSTEM, shotlistPrompt } from "@frameloop/llm";
import { characterDescription, checkShotList, ShotListSchema, type ShotList } from "@frameloop/shared";
import { connectIn, createNodeIn } from "../graph/graph.service";
import { llmHttpError, LlmService } from "../llm/llm.service";
import { PipelineService } from "../pipeline/pipeline.service";
import { PrismaService } from "../prisma.service";

/**
 * Quickstart (SPEC §6.2): script -> shot list (not saved) -> user edits ->
 * approve -> graph. The graph is built with the same createNodeIn/connectIn
 * the manual canvas uses, so the same rules apply. Nothing is generated.
 */
@Injectable()
export class QuickstartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly llm: LlmService,
    @Optional() private readonly pipeline?: PipelineService,
  ) {}

  async breakDown(userId: string, projectId: string, script: string): Promise<{ shotList: ShotList; repairs: number }> {
    await this.assertProject(userId, projectId);
    if (this.pipeline) {
      await this.pipeline.startRun(projectId);
      await this.pipeline.record(projectId, "script", "succeeded", `${script.trim().split(/\s+/).length} words`);
    }
    try {
      const { value, repairs } = await this.llm.client.structured(ShotListSchema, {
        purpose: "shotlist",
        system: SHOTLIST_SYSTEM,
        prompt: shotlistPrompt(script),
        projectId,
        check: checkShotList,
      });
      await this.pipeline?.record(projectId, "shotlist", "succeeded", `${value.shots.length} shots · ${value.characters.length} characters${repairs ? ` · ${repairs} repair(s)` : ""}`);
      return { shotList: value, repairs };
    } catch (err) {
      throw llmHttpError(err);
    }
  }

  async approve(userId: string, projectId: string, shotList: ShotList) {
    await this.assertProject(userId, projectId);
    const problems = checkShotList(shotList); // the user may have edited it into an invalid state
    if (problems.length) throw new UnprocessableEntityException({ message: problems[0], errors: problems });

    return this.prisma.db.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      if ((await tx.node.count({ where: { projectId } })) > 0) {
        // a previous Approve built the graph but generating never started (e.g. too few credits):
        // nothing was generated or paid for, so rebuild from the current plan instead of refusing
        if ((await tx.job.count({ where: { projectId } })) > 0) {
          throw new ConflictException("this project already has nodes; Quickstart builds into an empty canvas");
        }
        await tx.node.deleteMany({ where: { projectId } }); // edges cascade
      }
      return buildGraph(tx, projectId, shotList);
    });
  }

  private async assertProject(userId: string, projectId: string) {
    const p = await this.prisma.db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
    if (!p) throw new NotFoundException("project not found");
  }
}

/**
 * character / location -> keyframe -> shot video -> final film.
 * One transaction: either the whole graph appears or none of it.
 */
async function buildGraph(tx: Prisma.TransactionClient, projectId: string, list: ShotList) {
  const chars = new Map<string, { id: string; type: string }>();
  const locs = new Map<string, { id: string; type: string }>();
  for (const c of list.characters) chars.set(c.id, await createNodeIn(tx, projectId, "character_sheet", { description: characterDescription(c), style: "" }));
  for (const l of list.locations) locs.set(l.id, await createNodeIn(tx, projectId, "location_ref", { description: `${l.name}: ${l.description}` }));

  const videos: { id: string; type: string }[] = [];
  for (const shot of [...list.shots].sort((a, b) => a.order - b.order)) {
    const kf = await createNodeIn(tx, projectId, "shot_keyframe", { action: shot.action, camera: shot.camera });
    for (const cid of shot.characterIds) await connectIn(tx, projectId, chars.get(cid)!, kf);
    if (shot.locationId) await connectIn(tx, projectId, locs.get(shot.locationId)!, kf);

    const video = await createNodeIn(tx, projectId, "shot_video", { motionPrompt: shot.action, durationSec: shot.durationSec });
    await connectIn(tx, projectId, kf, video);
    videos.push(video);
  }

  const film = await createNodeIn(tx, projectId, "final_film", { shotOrder: videos.map((v) => v.id) });
  for (const v of videos) await connectIn(tx, projectId, v, film);

  await tx.project.update({ where: { id: projectId }, data: { title: list.title } });
  return { nodes: chars.size + locs.size + videos.length * 2 + 1, edges: await tx.edge.count({ where: { projectId } }) };
}
