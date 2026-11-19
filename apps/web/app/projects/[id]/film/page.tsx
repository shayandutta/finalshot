import { FilmView } from "@/components/report/FilmView";

export default async function FilmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FilmView projectId={id} />;
}
