import type { Node, PrismaClient } from "@frameloop/db";

export interface ShotReferences {
  keyframe: Node;
  characters: Node[];
  location?: Node;
}

/**
 * Walk the DAG upwards from a shot video (SPEC §6.3, no manual tagging):
 * video <- keyframe <- character sheet(s) + location ref.
 */
export async function loadReferences(prisma: PrismaClient, videoNodeId: string): Promise<ShotReferences> {
  const parentsOf = async (id: string) => (await prisma.edge.findMany({ where: { toNodeId: id }, include: { from: true } })).map((e) => e.from);

  const keyframe = (await parentsOf(videoNodeId)).find((n) => n.type === "shot_keyframe");
  if (!keyframe) throw new Error("shot video has no keyframe input");
  const inputs = await parentsOf(keyframe.id);
  return {
    keyframe,
    characters: inputs.filter((n) => n.type === "character_sheet"),
    location: inputs.find((n) => n.type === "location_ref"),
  };
}
