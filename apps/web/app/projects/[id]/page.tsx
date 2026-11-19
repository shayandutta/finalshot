import { Canvas } from "@/components/canvas/Canvas";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Canvas projectId={id} />;
}
