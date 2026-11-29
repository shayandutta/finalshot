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
import { price, useCostPreview } from "@/lib/useCostPreview";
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
  // price before spend: Remake and Regenerate ask once, inline, with their price
  const [confirm, setConfirm] = useState<"remake" | "retry" | null>(null);
  const nodes = project?.nodes ?? [];
  const filmNode = nodes.find((n) => n.type === "final_film");
  const view = movieView(nodes, { finish: report?.film?.nodeId === filmNode?.id ? report?.film?.finish : null, filmMessage: filmNode ? messages[filmNode.id] : null });
  const stage = view.progress;
  const cost = useCostPreview(projectId, project?.nodes);
  useEffect(() => { if (project) api.report(projectId).then(setReport).catch(() => undefined); }, [projectId, stage.label, !!project]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!project) return <div className="h-40 w-full rounded-[6px] border border-line bg-ink shimmer" />;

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
    setConfirm(null);
    setRemaking(true);
    try { const r = await api.remake(sessionId); toast.success(r.queued ? "Remake queued: it starts when this take finishes" : "Making new takes"); onRemade(); void refresh(); }
    catch (e) { toast.error((e as Error).message); } finally { setRemaking(false); }
  };
  const retry = async () => {
    setConfirm(null);
    try { await api.generateProject(projectId, "all"); toast.success("Regenerating"); void refresh(); }
    catch (e) { toast.error((e as Error).message); }
  };

  // while it is made: spend so far (job records) and an ETA only from our own past runs, else the stage's count
  const progress = cost.preview?.progress;
  const working = !stage.done && !stage.stopped && nodes.some((n) => ["queued", "running", "waiting_quota"].includes(n.status));
  const countText = !progress ? null : stage.step === "Frames" ? `${progress.frames.done} of ${progress.frames.total} keyframes` : stage.step === "Shots" ? `${progress.clips.done} of ${progress.clips.total} clips` : null;
  const progressLine = working && progress
    ? [`Spent ${price(progress.spentDoneUsd)} so far`, progress.inFlightUsd > 0 ? `${price(progress.inFlightUsd)} running` : null, progress.etaMinutes !== null ? `about ${progress.etaMinutes} min left` : countText].filter(Boolean).join(" · ")
    : null;
  const remakePrice = cost.preview?.remake ? price(cost.preview.remake.usd) : null;
  const retryPrice = cost.preview ? price(cost.preview.regenerate.usd) : null;
  const confirmRow = (text: string, yes: string, onYes: () => void) => (
    <div role="group" aria-label="Confirm" className="mt-3 flex flex-wrap items-center gap-3 rounded-[6px] border border-line-strong px-3 py-2.5 text-[13px]">
      <span className="flex-1 text-bone/85">{text}</span>
      <button disabled={cost.loading} onClick={onYes} className="h-8 rounded-[6px] bg-bone px-3 text-[13px] font-medium text-kohl hover:opacity-90 disabled:opacity-50">{cost.loading ? "Pricing…" : yes}</button>
      <button onClick={() => setConfirm(null)} className="text-smoke hover:text-bone">Cancel</button>
    </div>
  );

  return (
    <section className="w-full overflow-hidden rounded-[12px] border border-line bg-ink motion-safe:animate-[rise_250ms_ease-out]" aria-label="Movie">
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <Film size={16} className="text-bone/80" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate font-serif text-[20px] leading-tight">{project.title || title}</p>
          <p className="text-[12px] text-smoke">{stage.label}</p>
        </div>
        {stage.done ? <Check size={16} className="text-saffron" aria-label="done" />
          : stage.stopped ? null
          : <span className="h-4 w-4 rounded-full border-2 border-bone/20 border-t-bone motion-safe:animate-spin" aria-label="working" />}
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
              className="block w-full rounded-[12px] bg-kohl" style={{ aspectRatio: ratio }} />
          ) : (
            <div className="grid w-full place-items-center rounded-[12px] bg-kohl shimmer" style={{ aspectRatio: ratio }}>
              <ProgressSteps index={stage.index} label={stage.label} stopped={stage.stopped} />
            </div>
          )}
          {progressLine && <p className="mt-2 text-center font-mono text-[12px] tabular-nums text-smoke" data-testid="film-spend">{progressLine}</p>}
          {view.note && <p className="mt-2 text-center text-[12px] text-warn">{view.note}</p>}
          {view.player && (
            <p className="mt-2 text-center font-mono text-[12px] tabular-nums text-smoke">
              {[duration !== null ? fmt(duration) : null, aspect, report ? (report.totals.usd.total > 0 ? usd(report.totals.usd.total) : "$0") : null].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>

        {problems.length > 0 && (
          <ul className="mt-4 space-y-1 text-[13px]">
            {problems.map(({ n, i }) => (
              <li key={n.id} className="flex flex-wrap items-center gap-2">
                {n.status === "waiting_quota" ? (
                  <span className="text-smoke">{what(n, i)} · {messages[n.id] ?? "Free limit reached. Resumes after the reset."}</span>
                ) : (
                  <>
                    <span className="text-bad">{what(n, i)} failed{messages[n.id] ? `: ${messages[n.id]}` : ""}</span>
                    <button onClick={() => setConfirm("retry")} className="text-bone underline decoration-line-strong underline-offset-4 hover:decoration-bone">Regenerate?{retryPrice ? ` ${retryPrice}` : ""}</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {confirm === "retry" && confirmRow(
          `Regenerate everything that failed${cost.preview?.regenerate.videos ? ` (${cost.preview.regenerate.videos} clip${cost.preview.regenerate.videos === 1 ? "" : "s"})` : ""}: ${retryPrice ?? "price unknown"}.`,
          `Regenerate · ${retryPrice ?? "?"}`, () => void retry())}

        <div className="mt-4 border-t border-line pt-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex gap-2">
              {FLAGS.canvas && <Link href={`/projects/${projectId}`} className="inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-line-strong px-3 text-[13px] hover:bg-ink-2"><Workflow size={14} aria-hidden /> Edit in Canvas</Link>}
              {view.player && !view.player.previous && (
                <button onClick={() => setConfirm("remake")} disabled={remaking || confirm === "remake"} title="New video takes from the same plan and images"
                  className="inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-line-strong px-3 text-[13px] hover:bg-ink-2 disabled:opacity-50"><RotateCcw size={14} aria-hidden /> Remake{remakePrice ? ` · ${remakePrice}` : ""}</button>
              )}
            </div>
            {view.download && (
              <button onClick={() => void download()} className="inline-flex h-9 items-center gap-1.5 rounded-[8px] bg-bone px-3 text-[13px] font-medium text-kohl hover:opacity-90"><Download size={14} aria-hidden /> Download</button>
            )}
          </div>

          {confirm === "remake" && confirmRow(
            `Remake makes ${cost.preview?.remake?.videos ?? "every"} new clip${cost.preview?.remake?.videos === 1 ? "" : "s"} from the same plan and keyframes, then cuts the film again: ${remakePrice ?? "price unknown"}.`,
            `Remake · ${remakePrice ?? "?"}`, () => void remake())}

          {/* clips, keyframes and earlier takes: only here, collapsed by default */}
          <button onClick={() => setMade((m) => !m)} aria-expanded={made} className="mt-3 flex items-center gap-1 text-[12px] text-smoke hover:text-bone">
            <ChevronDown size={13} className={`transition-transform ${made ? "" : "-rotate-90"}`} aria-hidden /> Show how it was made
          </button>
          {made && (
            <>
              <HowItWasMadePanel projectId={projectId} nodes={nodes} report={report} aspect={aspect} />
              {takes.length > 1 && (
                <div className="mt-2.5">
                  <button onClick={() => setHistory((h) => !h)} aria-expanded={history} className="flex items-center gap-1 text-[12px] text-bone/80 hover:text-bone">
                    <ChevronDown size={13} className={`transition-transform ${history ? "" : "-rotate-90"}`} aria-hidden /> Generation history
                  </button>
                  {history && (
                    <ul className="mt-2 space-y-1 text-[12px]">
                      {takes.map((t, k) => (
                        <li key={t.jobId}>
                          <a href={t.url} target="_blank" rel="noreferrer" className="text-smoke hover:text-bone">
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

/**
 * Planning -> Frames -> Shots x/N -> Editing -> Finishing: done steps bright, the current one labelled,
 * and one thin progress line under them (the brand gradient, filled to the current step).
 */
function ProgressSteps({ index, label, stopped }: { index: number; label: string; stopped: boolean }) {
  const pct = Math.min(100, Math.round(((index + (stopped ? 0 : 0.5)) / PROGRESS_STEPS.length) * 100));
  return (
    <div className="w-full max-w-[460px] px-4 text-center" role="status" aria-label={label}>
      <ol className="flex flex-wrap items-center justify-center gap-1.5 text-[12px]">
        {PROGRESS_STEPS.map((step, i) => (
          <li key={step} className="flex items-center gap-1.5">
            {i > 0 && <span className="text-line-strong" aria-hidden>→</span>}
            <span className={i < index ? "text-bone/80" : i === index ? (stopped ? "text-bad" : "font-medium text-bone") : "text-smoke"}>
              {i === index && step === "Shots" ? label.replace(/^Stopped at /, "") : step}
            </span>
          </li>
        ))}
      </ol>
      <div className="progress-track mx-auto mt-3 w-full" aria-hidden><div className={`progress-fill ${stopped ? "!bg-bad" : ""}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}
