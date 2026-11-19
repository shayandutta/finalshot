import { Canvas } from "@/components/canvas/Canvas";

/** ?node=<id> opens the canvas with that node selected (used by the film view). */
export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ node?: string }> }) {
  const [{ id }, { node }] = await Promise.all([params, searchParams]);
  return <Canvas projectId={id} initialNodeId={node} />;
}
