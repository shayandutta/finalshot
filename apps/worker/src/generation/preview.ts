import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ambienceFor, renderLivingStill } from "@frameloop/providers";
import { sizeFor } from "@frameloop/shared";
import type { Deps } from "../deps";
import { publish } from "../events";

/**
 * As soon as a keyframe passes, every shot video it feeds gets a living-still preview (seconds,
 * $0), so the whole film can be watched as stills while the real clips render; each real clip
 * replaces its preview when it lands. Failures here never fail the keyframe.
 */
export async function renderPreviews(deps: Deps, keyframeNodeId: string, keyframe: Buffer): Promise<void> {
  const videos = (await deps.prisma.edge.findMany({ where: { fromNodeId: keyframeNodeId }, include: { to: true } })).map((e) => e.to).filter((n) => n.type === "shot_video");
  if (!videos.length) return;
  const project = await deps.prisma.project.findUnique({ where: { id: videos[0]!.projectId }, select: { aspect: true } });
  const size = sizeFor(project?.aspect);
  const dir = await mkdtemp(join(tmpdir(), "frameloop-preview-"));
  try {
    for (const v of videos) {
      const p = v.params as { motionPrompt?: string; durationSec?: number };
      const out = join(dir, `${v.id}.mp4`);
      await renderLivingStill(keyframe, out, { ...size, seconds: p.durationSec ?? 3, seed: v.seed, ambience: ambienceFor(p.motionPrompt ?? "") });
      const key = `projects/${v.projectId}/nodes/${v.id}/preview.mp4`;
      await deps.storage.put(key, await readFile(out), "video/mp4");
      await deps.prisma.node.update({ where: { id: v.id }, data: { previewKey: key } });
      await publish(deps.redis, { projectId: v.projectId, nodeId: v.id, jobId: "preview", status: v.status, message: "preview ready" });
    }
  } catch (err) {
    deps.logger.warn({ keyframeNodeId, err: (err as Error).message }, "living-still preview failed (the film is unaffected)");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
