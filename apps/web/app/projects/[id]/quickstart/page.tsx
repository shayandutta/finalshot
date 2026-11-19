import { Quickstart } from "@/components/quickstart/Quickstart";

export default async function QuickstartPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Quickstart projectId={id} />;
}
