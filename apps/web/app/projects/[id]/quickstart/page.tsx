import { Suspense } from "react";
import { QuickstartChat } from "@/components/quickstart/chat/QuickstartChat";

export default async function ProjectQuickstart({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Suspense><QuickstartChat projectId={id} /></Suspense>;
}
