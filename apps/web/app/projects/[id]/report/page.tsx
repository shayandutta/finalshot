import { RunReportView } from "@/components/report/RunReportView";

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RunReportView projectId={id} />;
}
