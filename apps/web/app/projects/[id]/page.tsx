import { Canvas } from "@/components/canvas/Canvas";
import { AppShell } from "@/components/shell/AppShell";

/** ?node=<id> opens the canvas with that node selected (used by the film view). */
export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ node?: string }> }) {
  const [{ id }, { node }] = await Promise.all([params, searchParams]);
  return <AppShell toolbar={false} stars={false}><Canvas projectId={id} initialNodeId={node} /></AppShell>;
}
