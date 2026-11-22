"use client";
import { movieView, PROGRESS_STEPS, usd, type RunReport } from "@frameloop/shared";
import { Check, ChevronDown, Download, Film, RotateCcw, Workflow } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { FLAGS } from "@/lib/flags";
import type { ApiNode } from "@/lib/types";
import { useProject } from "@/lib/useProject";
import { HowItWasMadePanel } from "./HowItWasMadePanel";

const fmt = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

/**
 * The movie card (PHASE 2a): the FILM, not clips. Header; ONE player with the final film (the
 * finished one when finishing ran, else the assembled one, with a note); under it length · aspect ·
 * cost, Remake and Download (the same file the player shows). While it is made: one progress line
 * Planning -> Frames -> Shots x/N -> Editing -> Finishing, no clip thumbnails. Clips, keyframes and
 * earlier takes live only in "Show how it was made", collapsed by default. What to show is decided
 * by movieView() in @frameloop/shared (tested there); this component only renders it.
 */
export function MovieCard({ projectId, sessionId, title, aspect, onRemade }: { projectId: string; sessionId: string; title: string; aspect: string; onRemade: () => void }) {
  const { project, messages, refresh } = useProject(projectId);
  const [report, setReport] = useState<RunReport | null>(null);
  const [remaking, setRemaking] = useState(false);
  const [history, setHistory] = useState(false);
  const [made, setMade] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const nodes = project?.nodes ?? [];
  const filmNode = nodes.find((n) => n.type === "final_film");
  const view = movieView(nodes, { finish: report?.film?.nodeId === filmNode?.id ? report?.film?.finish : null, filmMessage: filmNode ? messages[filmNode.id] : null });
  const stage = view.progress;
  useEffect(() => { if (project) api.report(projectId).then(setReport).catch(() => undefined); }, [projectId, stage.label, !!project]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!project) return <div className="h-40 w-full rounded-[6px] border border-[#1F1F1F] bg-[#0C0C0C] shimmer" />;

  const videos = nodes.filter((n) => n.type === "shot_video");
  const keyframes = nodes.filter((n) => n.type === "shot_keyframe");
  const refs = nodes.filter((n) => n.type === "character_sheet" || n.type === "location_ref");
  const portrait = aspect === "9:16";
  const square = aspect === "1:1";
  const ratio = aspect.replace(":", " / ");
  const problems = [...refs, ...keyframes, ...videos]
    .map((n) => ({ n, i: (n.type === "shot_video" ? videos : n.type === "shot_keyframe" ? keyframes : refs).indexOf(n) + 1 }))
    .filter(({ n }) => n.status === "failed" || n.status === "waiting_quota");
  const what = (n: ApiNode, i: number) => n.type === "character_sheet" ? `Cast photo (${String(n.params.description ?? "").split(":")[0]})`
    : n.type === "location_ref" ? `Place photo (${String(n.params.description ?? "").split(":")[0]})`
    : `Shot ${i} ${n.type === "shot_keyframe" ? "image" : "video"}`;
  const playerWidth = portrait ? "w-[260px]" : square ? "w-[360px]" : "w-full";
  const takes = report?.filmTakes ?? [];

  const download = async () => {
    try { const { url } = await api.filmDownload(projectId); window.location.href = url; } catch (e) { toast.error((e as Error).message); }
  };
  const remake = async () => {
    setRemaking(true);
    try { await api.remake(sessionId); toast.success("Making new takes"); onRemade(); void refresh(); }
    catch (e) { toast.error((e as Error).message); } finally { setRemaking(false); }
  };
  const retry = async () => {
    try { await api.generateProject(projectId, "all"); toast.success("Regenerating"); void refresh(); }
    catch (e) { toast.error((e as Error).message); }
  };

  return (
    <section className="w-full overflow-hidden rounded-[6px] border border-[#1F1F1F] bg-[#0C0C0C] motion-safe:animate-[rise_250ms_ease-out]" aria-label="Movie">
      <header className="flex items-center gap-3 border-b border-[#1A1A1A] px-4 py-3">
        <Film size={16} className="text-[#BDBDBD]" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold leading-tight">{project.title || title}</p>
          <p className="text-[12px] text-[#8A8A8A]">{stage.label}</p>
        </div>
        {stage.done ? <Check size={16} className="text-[#3DDC84]" aria-label="done" />
          : stage.stopped ? null
          : <span className="h-4 w-4 rounded-full border-2 border-[#EDEDED]/20 border-t-[#EDEDED] motion-safe:animate-spin" aria-label="working" />}
      </header>

      <div className="px-4 pb-4 pt-4">
        {/* the film itself, or a placeholder of exactly its size with the one progress line while it is made */}
        <div className={`mx-auto max-w-full ${playerWidth}`}>
          {/* a Remake in flight: the progress line sits above the previous take */}
          {view.player?.previous && (
            <div className="mb-2 flex justify-center"><ProgressSteps index={stage.index} label={`New take: ${stage.label}`} stopped={stage.stopped} /></div>
          )}
          {view.player ? (
            <video key={view.player.nodeId} src={view.player.url} controls playsInline preload="metadata" data-testid="film-player"
              onLoadedMetadata={(e) => setDuration(Math.round(e.currentTarget.duration))}
              className="block w-full rounded-[12px] bg-black" style={{ aspectRatio: ratio }} />
          ) : (
            <div className="grid w-full place-items-center rounded-[12px] bg-[#080808] shimmer" style={{ aspectRatio: ratio }}>
              <ProgressSteps index={stage.index} label={stage.label} stopped={stage.stopped} />
            </div>
          )}
          {view.note && <p className="mt-2 text-center text-[12px] text-[#F5B800]">{view.note}</p>}
          {view.player && (
            <p className="mt-2 text-center text-[12px] text-[#6A6A6A]">
              {[duration !== null ? fmt(duration) : null, aspect, report ? (report.totals.usd.total > 0 ? usd(report.totals.usd.total) : "$0") : null].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>

        {problems.length > 0 && (
          <ul className="mt-4 space-y-1 text-[13px]">
            {problems.map(({ n, i }) => (
              <li key={n.id} className="flex flex-wrap items-center gap-2">
                {n.status === "waiting_quota" ? (
                  <span className="text-[#8A8A8A]">{what(n, i)} · {messages[n.id] ?? "Free limit reached. Resumes after the reset."}</span>
                ) : (
                  <>
                    <span className="text-[#FF8A8A]">{what(n, i)} failed{messages[n.id] ? `: ${messages[n.id]}` : ""}</span>
                    <button onClick={() => void retry()} className="text-[#EDEDED] underline decoration-[#555] underline-offset-4 hover:decoration-[#EDEDED]">Regenerate?</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 border-t border-[#1A1A1A] pt-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex gap-2">
              {FLAGS.canvas && <Link href={`/projects/${projectId}`} className="inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-[#2A2A2A] px-3 text-[13px] hover:bg-[#161616]"><Workflow size={14} aria-hidden /> Edit in Canvas</Link>}
              {view.player && !view.player.previous && (
                <button onClick={() => void remake()} disabled={remaking} title="New video takes from the same plan and images"
                  className="inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-[#2A2A2A] px-3 text-[13px] hover:bg-[#161616] disabled:opacity-50"><RotateCcw size={14} aria-hidden /> Remake</button>
              )}
            </div>
            {view.download && (
              <button onClick={() => void download()} className="inline-flex h-9 items-center gap-1.5 rounded-[6px] bg-[#EDEDED] px-3 text-[13px] font-medium text-black hover:bg-white"><Download size={14} aria-hidden /> Download</button>
            )}
          </div>

          {/* clips, keyframes and earlier takes: only here, collapsed by default */}
          <button onClick={() => setMade((m) => !m)} aria-expanded={made} className="mt-3 flex items-center gap-1 text-[12px] text-[#8A8A8A] hover:text-[#EDEDED]">
            <ChevronDown size={13} className={`transition-transform ${made ? "" : "-rotate-90"}`} aria-hidden /> Show how it was made
          </button>
          {made && (
            <>
              <HowItWasMadePanel projectId={projectId} nodes={nodes} report={report} aspect={aspect} />
              {takes.length > 1 && (
                <div className="mt-2.5">
                  <button onClick={() => setHistory((h) => !h)} aria-expanded={history} className="flex items-center gap-1 text-[12px] text-[#BDBDBD] hover:text-[#EDEDED]">
                    <ChevronDown size={13} className={`transition-transform ${history ? "" : "-rotate-90"}`} aria-hidden /> Generation history
                  </button>
                  {history && (
                    <ul className="mt-2 space-y-1 text-[12px]">
                      {takes.map((t, k) => (
                        <li key={t.jobId}>
                          <a href={t.url} target="_blank" rel="noreferrer" className="text-[#8A8A8A] hover:text-[#EDEDED]">
                            Take {takes.length - k} · {new Date(t.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}{k === 0 ? " · current" : ""}{t.judgeWeaker ? " · weaker judge" : ""}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** Planning -> Frames -> Shots x/N -> Editing -> Finishing: done steps bright, the current one labelled. */
function ProgressSteps({ index, label, stopped }: { index: number; label: string; stopped: boolean }) {
  return (
    <div className="px-4 text-center" role="status" aria-label={label}>
      <ol className="flex flex-wrap items-center justify-center gap-1.5 text-[12px]">
        {PROGRESS_STEPS.map((step, i) => (
          <li key={step} className="flex items-center gap-1.5">
            {i > 0 && <span className="text-[#3A3A3A]" aria-hidden>→</span>}
            <span className={i < index ? "text-[#BDBDBD]" : i === index ? (stopped ? "text-[#FF8A8A]" : "font-medium text-[#EDEDED]") : "text-[#4A4A4A]"}>
              {i === index && step === "Shots" ? label.replace(/^Stopped at /, "") : step}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
