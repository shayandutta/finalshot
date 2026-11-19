"use client";
import { Check, Clock, Download, Film, Loader2, RotateCcw, Workflow, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { ApiNode } from "@/lib/types";
import { useProject } from "@/lib/useProject";
import { FixDriftedDialog } from "../../canvas/FixDriftedDialog";

const ratio = (aspect: string) => aspect.replace(":", " / ");
const busy = (n: ApiNode) => n.status === "queued" || n.status === "running";

function Tile({ node, aspect, index, message, onOpen }: { node: ApiNode; aspect: string; index?: number; message?: string; onOpen: (n: ApiNode) => void }) {
  const failed = node.status === "failed";
  const c = node.continuity;
  return (
    <div className={`group relative overflow-hidden rounded-lg border bg-[#050505] ${failed ? "border-[#FF5A5A]" : busy(node) ? "border-[#F5B800]" : "border-[#242424]"}`} style={{ aspectRatio: ratio(aspect) }} title={failed ? message : c?.reason}>
      {node.outputUrl && !failed ? (
        node.type === "shot_video" || node.type === "final_film"
          ? <video src={node.outputUrl} muted loop playsInline preload="metadata" className="h-full w-full cursor-pointer object-contain" onMouseEnter={(e) => void e.currentTarget.play()} onMouseLeave={(e) => e.currentTarget.pause()} onClick={() => onOpen(node)} />
          // eslint-disable-next-line @next/next/no-img-element
          : <img src={node.outputUrl} alt="" className="h-full w-full object-contain" />
      ) : (
        <div className={`h-full w-full ${busy(node) ? "shimmer" : "bg-[#0F0F0F]"}`} />
      )}
      {index !== undefined && <span className={`absolute bottom-1.5 left-2 font-mono text-[11px] ${busy(node) ? "text-[#F5B800]" : "text-[#8A8A8A]"}`}>{index}</span>}
      {node.status === "waiting_quota" && <Clock size={14} className="absolute right-2 top-2 text-[#8A8A8A]" aria-label="waiting for quota" />}
      {failed && <button aria-label="Retry" onClick={() => api.generateNode(node.id).then(() => toast.success("Retrying")).catch((e) => toast.error((e as Error).message))} className="absolute right-1.5 top-1.5 rounded-md bg-black/70 p-1 text-[#FF5A5A]"><RotateCcw size={13} /></button>}
      {c && <span className={`absolute right-1.5 top-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[11px] font-medium ${c.score === "green" ? "text-[#3DDC84]" : c.score === "amber" ? "text-[#F5B800]" : "text-[#FF5A5A]"}`}>{c.score === "green" ? `✓ ${c.sameFace?.toFixed(1) ?? ""}` : c.score === "amber" ? "!" : "✕"}</span>}
    </div>
  );
}

/** Live generation card: sections with counts, shimmering tiles, continuity badges, fix, final film. */
export function ProgressCard({ projectId, aspect }: { projectId: string; aspect: string }) {
  const { project, messages, refresh } = useProject(projectId);
  const [open, setOpen] = useState<ApiNode | null>(null);
  const [fixing, setFixing] = useState(false);
  if (!project) return <div className="h-40 w-full rounded-xl border border-[#242424] bg-[#0C0C0C] shimmer" />;

  const of = (...t: string[]) => project.nodes.filter((n) => t.includes(n.type));
  const refs = of("character_sheet", "location_ref"), keyframes = of("shot_keyframe"), videos = of("shot_video");
  const film = of("final_film")[0];
  const red = videos.filter((v) => v.continuity?.score === "red").length;
  const stage = film?.status === "succeeded" ? "Ready" : film && busy(film) ? "Assembling" : videos.some((v) => v.continuityJob) ? "Checking continuity" : videos.some(busy) ? "Videos in progress" : keyframes.some(busy) || refs.some(busy) ? "Keyframes in progress" : "Queued";
  const count = (list: ApiNode[]) => {
    const g = list.filter(busy).length, r = list.filter((n) => n.status === "succeeded").length, f = list.filter((n) => n.status === "failed").length;
    return <span className="text-[13px]">{g > 0 && <span className="text-[#F5B800]">{g} generating </span>}{r > 0 && <span className="text-[#3DDC84]">{r} ready </span>}{f > 0 && <span className="text-[#FF5A5A]">{f} failed</span>}</span>;
  };
  const section = (label: string, list: ApiNode[], square: boolean, numbered = false) => list.length > 0 && (
    <div className="mt-5">
      <div className="mb-2 flex items-center justify-between"><span className="text-[13px] text-[#8A8A8A]">{label}</span>{count(list)}</div>
      <div className="grid grid-cols-4 gap-2">{list.map((n, i) => <Tile key={n.id} node={n} aspect={square ? "1:1" : aspect} index={numbered ? i + 1 : undefined} message={messages[n.id]} onOpen={setOpen} />)}</div>
    </div>
  );

  return (
    <section className="w-full rounded-xl border border-[#242424] bg-[#0C0C0C] p-5 motion-safe:animate-[rise_250ms_ease-out]" aria-label="Generation progress">
      <header className="flex items-center gap-3">
        <Film size={18} aria-hidden />
        <div className="flex-1"><p className="font-medium">{project.title}</p><p className="text-[13px] text-[#8A8A8A]">{stage}</p></div>
        {stage === "Ready" ? <Check size={18} className="text-[#3DDC84]" aria-label="done" /> : <Loader2 size={18} className="text-[#8A8A8A] motion-safe:animate-spin" aria-label="working" />}
      </header>
      {project.nodes.some((n) => n.status === "waiting_quota") && <p className="mt-3 flex items-center gap-2 text-[13px] text-[#8A8A8A]"><Clock size={13} aria-hidden /> Free daily limit reached, resumes after reset</p>}
      {section("Characters & locations", refs, true)}
      {section("Keyframes", keyframes, false, true)}
      {section("Videos", videos, false, true)}
      {red > 0 && <button onClick={() => setFixing(true)} className="mt-4 h-10 rounded-full border border-[#FF5A5A]/60 px-4 text-sm text-[#FF5A5A]">Fix drifted shots ({red})</button>}
      {film?.status === "succeeded" && film.outputUrl && (
        <div className="mt-6">
          <video src={film.outputUrl} controls playsInline className="w-full rounded-lg border border-[#242424] bg-black" style={{ aspectRatio: ratio(aspect) }} />
          <div className="mt-3 flex gap-2">
            <a href={film.outputUrl} download className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#2A2A2A] px-3.5 text-[15px]"><Download size={15} aria-hidden /> Download</a>
            <Link href={`/projects/${projectId}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#2A2A2A] px-3.5 text-[15px]"><Workflow size={15} aria-hidden /> Open in Canvas</Link>
          </div>
        </div>
      )}
      {open?.outputUrl && (
        <div role="dialog" aria-modal="true" aria-label="Shot preview" className="fixed inset-0 z-[80] grid place-items-center bg-black/85 p-8" onClick={() => setOpen(null)} onKeyDown={(e) => e.key === "Escape" && setOpen(null)}>
          <video src={open.outputUrl} controls autoPlay className="max-h-full max-w-full rounded-lg" onClick={(e) => e.stopPropagation()} />
          <button autoFocus onClick={() => setOpen(null)} aria-label="Close" className="absolute right-6 top-6 rounded-full border border-[#2A2A2A] bg-[#0F0F0F] p-2"><X size={16} /></button>
        </div>
      )}
      {fixing && <FixDriftedDialog projectId={projectId} onClose={() => setFixing(false)} onDone={refresh} />}
    </section>
  );
}
