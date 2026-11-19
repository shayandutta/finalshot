"use client";
import { usd, type RunReport } from "@frameloop/shared";
import { Check, Download, Film, RotateCcw, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { ApiNode } from "@/lib/types";
import { useProject } from "@/lib/useProject";
import { HowItWasMade } from "./HowItWasMade";

const busy = (n?: ApiNode) => !!n && (n.status === "queued" || n.status === "running" || n.status === "waiting_quota");
const fmt = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

/** Where the film is, in the user's words. */
function stageOf(nodes: ApiNode[]): { label: string; done: boolean } {
  const of = (...t: string[]) => nodes.filter((n) => t.includes(n.type));
  const film = of("final_film")[0];
  const videos = of("shot_video");
  if (film?.status === "succeeded") return { label: "Movie ready", done: true };
  if (busy(film) && videos.every((v) => v.status === "succeeded")) return { label: "Finishing", done: false };
  if (videos.some((v) => v.continuityJob)) return { label: "Checking quality", done: false };
  if (videos.some((v) => v.status === "running")) return { label: "Videos in progress", done: false };
  if (of("character_sheet", "location_ref", "shot_keyframe").some(busy)) return { label: "Creating images", done: false };
  if (videos.some(busy)) return { label: "Videos in progress", done: false };
  return { label: "Planning shots", done: false };
}

/**
 * The movie card: while generating, ONE row of video tiles (film aspect, contain, shimmer,
 * amber numbers) plus one-line errors; when done, only the movie with Download / Remake and
 * a muted facts line. "Show how it was made" (collapsed) holds everything else.
 */
export function MovieCard({ projectId, sessionId, title, aspect, onRemade }: { projectId: string; sessionId: string; title: string; aspect: string; onRemade: () => void }) {
  const { project, messages, refresh } = useProject(projectId);
  const [report, setReport] = useState<RunReport | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [remaking, setRemaking] = useState(false);
  const nodes = project?.nodes ?? [];
  const stage = stageOf(nodes);
  const film = nodes.find((n) => n.type === "final_film");
  const filmReady = film?.status === "succeeded" && !!film.outputUrl;
  // the report (costs, judge, times) refreshes whenever the stage changes
  useEffect(() => { if (project) api.report(projectId).then(setReport).catch(() => undefined); }, [projectId, stage.label, !!project]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!project) return <div className="h-40 w-full rounded-2xl border border-[#242424] bg-[#0E0E0E] shimmer" />;

  const videos = nodes.filter((n) => n.type === "shot_video");
  const keyframes = nodes.filter((n) => n.type === "shot_keyframe");
  const portrait = aspect === "9:16";
  const ratio = aspect.replace(":", " / ");
  const generating = videos.filter(busy).length;
  // one line per problem, never a blank tile
  const refs = nodes.filter((n) => n.type === "character_sheet" || n.type === "location_ref");
  const problems = [...refs, ...keyframes, ...videos]
    .map((n) => ({ n, i: (n.type === "shot_video" ? videos : n.type === "shot_keyframe" ? keyframes : refs).indexOf(n) + 1 }))
    .filter(({ n }) => n.status === "failed" || n.status === "waiting_quota");
  const what = (n: ApiNode, i: number) => n.type === "character_sheet" ? `Cast photo (${String(n.params.description ?? "").split(":")[0]})`
    : n.type === "location_ref" ? `Place photo (${String(n.params.description ?? "").split(":")[0]})`
    : `Shot ${i} ${n.type === "shot_keyframe" ? "image" : "video"}`;

  const download = async () => {
    try { const { url } = await api.filmDownload(projectId); window.location.href = url; } catch (e) { toast.error((e as Error).message); }
  };
  const remake = async () => {
    setRemaking(true);
    try { const s = await api.remake(sessionId); toast.success(`New takes started (${s.jobs} jobs)`); onRemade(); void refresh(); }
    catch (e) { toast.error((e as Error).message); } finally { setRemaking(false); }
  };
  const retry = async (n: ApiNode) => {
    try { await api.generateProject(projectId, "all"); toast.success(`Regenerating shot ${n.type === "shot_video" ? videos.indexOf(n) + 1 : keyframes.indexOf(n) + 1}`); void refresh(); }
    catch (e) { toast.error((e as Error).message); }
  };

  return (
    <section className="w-full rounded-2xl border border-[#242424] bg-[#0E0E0E] p-6 motion-safe:animate-[rise_250ms_ease-out]" aria-label="Movie">
      <header className="flex items-center gap-3.5">
        <Film size={20} className="text-[#BDBDBD]" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[17px] font-medium">{project.title || title}</p>
          <p className="text-[14px] text-[#8A8A8A]">{stage.label}</p>
        </div>
        {stage.done ? <Check size={20} className="text-[#3DDC84]" aria-label="done" />
          : <span className="h-5 w-5 rounded-full border-2 border-[#EDEDED]/20 border-t-[#EDEDED] motion-safe:animate-spin" aria-label="working" />}
      </header>

      {!filmReady && videos.length > 0 && (
        <div className="mt-6">
          <div className="mb-2.5 flex items-center justify-between text-[14px]">
            <span className="text-[#8A8A8A]">Videos</span>
            {generating > 0 && <span className="text-[#F5B800]">{generating} generating</span>}
          </div>
          <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${Math.min(videos.length, portrait ? 4 : 3)}, minmax(0, 1fr))` }}>
            {videos.slice(0, portrait ? 4 : 3).map((v, i) => (
              <div key={v.id} className={`relative overflow-hidden rounded-xl border bg-[#050505] ${busy(v) ? "border-[#F5B800]/70" : v.status === "failed" ? "border-[#FF5A5A]/70" : "border-[#242424]"}`} style={{ aspectRatio: ratio }}>
                {v.outputUrl && v.status === "succeeded"
                  ? <video src={v.outputUrl} muted loop autoPlay playsInline className="h-full w-full object-contain" />
                  : <div className={`h-full w-full ${busy(v) ? "shimmer" : ""}`} />}
                <span className={`absolute bottom-2 left-2.5 font-mono text-[12px] ${busy(v) ? "text-[#F5B800]" : "text-[#8A8A8A]"}`} style={{ textShadow: "0 1px 2px #000" }}>{i + 1}</span>
              </div>
            ))}
          </div>
          {videos.length > (portrait ? 4 : 3) && <p className="mt-2 text-[13px] text-[#6A6A6A]">+{videos.length - (portrait ? 4 : 3)} more shots</p>}
        </div>
      )}

      {problems.length > 0 && (
        <ul className="mt-4 space-y-1.5 text-[14px]">
          {problems.map(({ n, i }) => (
            <li key={n.id} className="flex flex-wrap items-center gap-2">
              {n.status === "waiting_quota" ? (
                <span className="text-[#8A8A8A]">{what(n, i)} · {messages[n.id] ?? "Free limit reached. Resumes after the reset."}</span>
              ) : (
                <>
                  <span className="text-[#FF8A8A]">{what(n, i)} failed{messages[n.id] ? `: ${messages[n.id]}` : ""}</span>
                  <button onClick={() => void retry(n)} className="text-[#EDEDED] underline decoration-[#555] underline-offset-4 hover:decoration-[#EDEDED]">Regenerate?</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {filmReady && (
        <div className="mt-6">
          <video src={film!.outputUrl!} controls playsInline preload="metadata" onLoadedMetadata={(e) => setDuration(Math.round(e.currentTarget.duration))}
            className={`mx-auto block rounded-2xl border border-[#242424] bg-black ${portrait ? "w-full max-w-[400px]" : "w-full"}`} style={{ aspectRatio: ratio }} />
          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <button onClick={() => void download()} className="inline-flex h-11 items-center gap-2 rounded-full bg-[#EDEDED] px-5 text-[15px] font-medium text-black hover:bg-white"><Download size={16} aria-hidden /> Download</button>
            <button onClick={() => void remake()} disabled={remaking} title="New video takes from the same plan and images" className="inline-flex h-11 items-center gap-2 rounded-full border border-[#2A2A2A] px-5 text-[15px] hover:bg-[#161616] disabled:opacity-50">
              {remaking ? <Sparkles size={16} className="motion-safe:animate-pulse" aria-hidden /> : <RotateCcw size={16} aria-hidden />} Remake
            </button>
          </div>
          <p className="mt-3 text-center font-mono text-[13px] text-[#6A6A6A]">
            {[duration !== null ? `${duration}s` : null, aspect, report ? (report.totals.usd.total > 0 ? usd(report.totals.usd.total) : "$0") : null, report?.totals.wallSeconds ? fmt(report.totals.wallSeconds) : null].filter(Boolean).join(" · ")}
          </p>
        </div>
      )}

      <HowItWasMade projectId={projectId} nodes={nodes} report={report} aspect={aspect} />
    </section>
  );
}
