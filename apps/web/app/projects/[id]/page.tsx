import { Canvas } from "@/components/canvas/Canvas";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/shell/AppShell";
import { FLAGS } from "@/lib/flags";

/** ?node=<id> opens the canvas with that node selected (used by the film view). */
export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ node?: string }> }) {
  const [{ id }, { node }] = await Promise.all([params, searchParams]);
  if (!FLAGS.canvas) redirect(`/projects/${id}/quickstart`); // Canvas is behind its flag (off by default)
  return <AppShell toolbar={false} stars={false}><Canvas projectId={id} initialNodeId={node} /></AppShell>;
}
