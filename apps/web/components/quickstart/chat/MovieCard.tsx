"use client";
import { usd, type RunReport } from "@frameloop/shared";
import { Check, ChevronDown, Download, Film, Play, RotateCcw, Workflow } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { FLAGS } from "@/lib/flags";
import type { ApiNode } from "@/lib/types";
import { useProject } from "@/lib/useProject";
import { HowItWasMadePanel } from "./HowItWasMadePanel";

const fmt = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

const busy = (n?: ApiNode) => !!n && (n.status === "queued" || n.status === "running" || n.status === "waiting_quota");

/** Where the film is, in the user's words. */
function stageOf(nodes: ApiNode[]): { label: string; done: boolean } {
  const of = (...t: string[]) => nodes.filter((n) => t.includes(n.type));
  const film = of("final_film")[0];
  const videos = of("shot_video");
  if (film?.status === "succeeded" && !nodes.some(busy)) return { label: "Movie ready", done: true };
  if (busy(film) && videos.every((v) => v.status === "succeeded")) return { label: "Finishing", done: false };
  if (videos.some((v) => v.continuityJob)) return { label: "Checking quality", done: false };
  if (videos.some((v) => v.status === "running")) return { label: "Videos in progress", done: false };
  if (of("character_sheet", "location_ref", "shot_keyframe").some(busy)) return { label: "Creating images", done: false };
  if (videos.some(busy)) return { label: "Videos in progress", done: false };
  return { label: film?.status === "succeeded" ? "Movie ready" : "Planning shots", done: film?.status === "succeeded" };
}

/**
 * The movie card (reference layout): header row; the film itself (a placeholder of the same
 * size while it is made); a row of small clip thumbnails; "Show how it was made"; the clip count;
 * Remake on the left, Download on the right.
 */
export function MovieCard({ projectId, sessionId, title, aspect, onRemade }: { projectId: string; sessionId: string; title: string; aspect: string; onRemade: () => void }) {
  const { project, messages, refresh } = useProject(projectId);
  const [report, setReport] = useState<RunReport | null>(null);
  const [remaking, setRemaking] = useState(false);
  const [preview, setPreview] = useState<{ id: string; url: string; label: string } | null>(null);
  const [history, setHistory] = useState(false);
  const [made, setMade] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const nodes = project?.nodes ?? [];
  const stage = stageOf(nodes);
  useEffect(() => { if (project) api.report(projectId).then(setReport).catch(() => undefined); }, [projectId, stage.label, !!project]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!project) return <div className="h-40 w-full rounded-[6px] border border-[#1F1F1F] bg-[#0C0C0C] shimmer" />;

  const film = nodes.find((n) => n.type === "final_film");
  const filmReady = film?.status === "succeeded" && !!film.outputUrl;
  const videos = nodes.filter((n) => n.type === "shot_video");
  const keyframes = nodes.filter((n) => n.type === "shot_keyframe");
  const refs = nodes.filter((n) => n.type === "character_sheet" || n.type === "location_ref");
  const portrait = aspect === "9:16";
  const square = aspect === "1:1";
  const ratio = aspect.replace(":", " / ");
  const done = videos.filter((v) => v.status === "succeeded").length;
  const generating = videos.filter(busy).length;
  const problems = [...refs, ...keyframes, ...videos]
    .map((n) => ({ n, i: (n.type === "shot_video" ? videos : n.type === "shot_keyframe" ? keyframes : refs).indexOf(n) + 1 }))
    .filter(({ n }) => n.status === "failed" || n.status === "waiting_quota");
  const what = (n: ApiNode, i: number) => n.type === "character_sheet" ? `Cast photo (${String(n.params.description ?? "").split(":")[0]})`
    : n.type === "location_ref" ? `Place photo (${String(n.params.description ?? "").split(":")[0]})`
    : `Shot ${i} ${n.type === "shot_keyframe" ? "image" : "video"}`;
  const playerWidth = portrait ? "w-[260px]" : square ? "w-[360px]" : "w-full";
  const showing = preview ?? (filmReady ? { id: film!.id, url: film!.outputUrl!, label: "" } : null);
  const clips = videos.filter((v) => v.status === "succeeded" && v.outputUrl); // only clips that exist: no placeholder tiles
  // until the film is assembled: the shots in order, real clip where it exists, else its living-still preview
  const sequence = videos.map((v) => (v.status === "succeeded" && v.outputUrl ? { url: v.outputUrl, real: true } : v.previewUrl ? { url: v.previewUrl, real: false } : null));
  const playable = sequence.every(Boolean) ? (sequence as { url: string; real: boolean }[]) : [];
  const takes = report?.filmTakes ?? [];

  const download = async () => {
    try { const { url } = await api.filmDownload(projectId); window.location.href = url; } catch (e) { toast.error((e as Error).message); }
  };
  const remake = async () => {
    setRemaking(true);
    try { await api.remake(sessionId); toast.success("Making new takes"); setPreview(null); onRemade(); void refresh(); }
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
          : <span className="h-4 w-4 rounded-full border-2 border-[#EDEDED]/20 border-t-[#EDEDED] motion-safe:animate-spin" aria-label="working" />}
      </header>

      <div className="px-4 pb-4 pt-4">
        {/* the film itself, or a placeholder of exactly its size while it is being made */}
        <div className={`mx-auto max-w-full ${playerWidth}`}>
          {showing ? (
            <video key={showing.id} src={showing.url} controls playsInline preload="metadata" autoPlay={!!preview}
              onLoadedMetadata={(e) => { if (!preview) setDuration(Math.round(e.currentTarget.duration)); }}
              className="block w-full rounded-[12px] bg-black" style={{ aspectRatio: ratio }} />
          ) : playable.length > 0 ? (
            <SequencePlayer items={playable} ratio={ratio} />
          ) : (
            <div className="grid w-full place-items-center rounded-[12px] bg-[#080808] shimmer" style={{ aspectRatio: ratio }}>
              <span className="px-4 text-center text-[12px] text-[#6A6A6A]">{stage.label}</span>
            </div>
          )}
          {preview && <button onClick={() => setPreview(null)} className="mt-2 text-[12px] text-[#8A8A8A] hover:text-[#EDEDED]">{preview.label} · back to the film</button>}
          {filmReady && !preview && (
            <p className="mt-2 text-center text-[12px] text-[#6A6A6A]">
              {[duration !== null ? `${duration}s` : null, aspect, report ? (report.totals.usd.total > 0 ? usd(report.totals.usd.total) : "$0") : null, report?.totals.wallSeconds ? fmt(report.totals.wallSeconds) : null].filter(Boolean).join(" · ")}
              {" · "}<button onClick={() => setMade((m) => !m)} aria-expanded={made} className="underline decoration-[#3A3A3A] underline-offset-4 hover:text-[#BDBDBD]">Show how it was made</button>
            </p>
          )}
        </div>
        {made && <HowItWasMadePanel projectId={projectId} nodes={nodes} report={report} aspect={aspect} />}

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
          {clips.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {clips.map((v) => {
                const i = videos.indexOf(v);
                return (
                  <button key={v.id} onClick={() => setPreview({ id: v.id, url: v.outputUrl!, label: `Shot ${i + 1}` })} aria-label={`Play shot ${i + 1}`}
                    className={`relative h-[60px] w-[84px] overflow-hidden rounded-[4px] border bg-[#080808] ${preview?.id === v.id ? "border-[#3DDC84]" : "border-[#2A2A2A] hover:border-[#3A3A3A]"}`}>
                    <video src={v.outputUrl!} muted playsInline preload="metadata" className="h-full w-full object-contain" />
                    <span className="absolute inset-0 grid place-items-center"><span className="grid h-6 w-6 place-items-center rounded-full bg-black/60"><Play size={11} className="fill-white text-white" aria-hidden /></span></span>
                    <span className="absolute bottom-0.5 left-1 font-mono text-[10px] text-[#3DDC84]">{i + 1}</span>
                  </button>
                );
              })}
            </div>
          )}

          {takes.length > 1 && (
            <div className="mt-2.5">
              <button onClick={() => setHistory((h) => !h)} aria-expanded={history} className="flex items-center gap-1 text-[12px] text-[#BDBDBD] hover:text-[#EDEDED]">
                <ChevronDown size={13} className={`transition-transform ${history ? "" : "-rotate-90"}`} aria-hidden /> Generation history
              </button>
              {history && (
                <ul className="mt-2 space-y-1 text-[12px]">
                  {takes.map((t, k) => (
                    <li key={t.jobId}>
                      <button onClick={() => setPreview({ id: t.jobId, url: t.url, label: `Take ${takes.length - k}` })} className="text-[#8A8A8A] hover:text-[#EDEDED]">
                        Take {takes.length - k} · {new Date(t.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}{k === 0 ? " · current" : ""}{t.judgeWeaker ? " · weaker judge" : ""}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="mt-3 flex items-center justify-between text-[13px]">
            <span className="text-[#BDBDBD]">Videos</span>
            {generating > 0 ? <span className="text-[#F5B800]">{generating} generating</span> : <span className="text-[#3DDC84]">{done} completed</span>}
          </div>

          <div className="mt-3 flex items-center justify-between gap-3">
            <div className="flex gap-2">
              {FLAGS.canvas && <Link href={`/projects/${projectId}`} className="inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-[#2A2A2A] px-3 text-[13px] hover:bg-[#161616]"><Workflow size={14} aria-hidden /> Edit in Canvas</Link>}
              {filmReady && stage.done && (
                <button onClick={() => void remake()} disabled={remaking} title="New video takes from the same plan and images"
                  className="inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-[#2A2A2A] px-3 text-[13px] hover:bg-[#161616] disabled:opacity-50"><RotateCcw size={14} aria-hidden /> Remake</button>
              )}
            </div>
            {filmReady && (
              <button onClick={() => void download()} className="inline-flex h-9 items-center gap-1.5 rounded-[6px] bg-[#EDEDED] px-3 text-[13px] font-medium text-black hover:bg-white"><Download size={14} aria-hidden /> Download</button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Plays the shots back to back (and loops), labelled while some are still living-still previews. */
function SequencePlayer({ items, ratio }: { items: { url: string; real: boolean }[]; ratio: string }) {
  const [i, setI] = useState(0);
  const cur = items[Math.min(i, items.length - 1)]!;
  const stills = items.filter((x) => !x.real).length;
  return (
    <div className="relative">
      <video key={`${i}-${cur.url}`} src={cur.url} autoPlay muted playsInline onEnded={() => setI((n) => (n + 1) % items.length)}
        className="block w-full rounded-[12px] bg-black" style={{ aspectRatio: ratio }} />
      <span className="absolute left-2.5 top-2.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-[#CFCFCF]">
        Preview · shot {i + 1}/{items.length}{stills ? ` · ${stills} still${stills > 1 ? "s" : ""} until the clips land` : ""}
      </span>
    </div>
  );
}
