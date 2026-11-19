"use client";
import { usd, type RunReport } from "@frameloop/shared";
import { Workflow } from "lucide-react";
import Link from "next/link";
import type { ApiNode } from "@/lib/types";
import { FLAGS } from "@/lib/flags";

const scoreColor = (s?: string) => (s === "green" ? "text-[#3DDC84]" : s === "amber" ? "text-[#F5B800]" : s === "red" ? "text-[#FF5A5A]" : "text-[#8A8A8A]");

/** Opened from the facts line under the film: cast, keyframes + checks, clips + judge verdicts, cost per step. */
export function HowItWasMadePanel({ projectId, nodes, report, aspect }: { projectId: string; nodes: ApiNode[]; report: RunReport | null; aspect: string }) {
  const refs = nodes.filter((n) => n.type === "character_sheet" || n.type === "location_ref");
  const ratio = aspect.replace(":", " / ");
  return (
    <div className="mt-3 rounded-[6px] border border-[#1A1A1A] bg-[#090909] p-4">
      {(
        <div className="space-y-5 text-[13px]">
          {report?.totals.judge.model && (
            <p className="text-[#8A8A8A]">
              judge: <span className="font-mono text-[#BDBDBD]">{report.totals.judge.model}</span>
              {report.totals.judge.note && <span className="text-[#F5B800]"> · {report.totals.judge.note}</span>}
            </p>
          )}
          {refs.length > 0 && (
            <section>
              <h4 className="mb-2 text-[13px] uppercase tracking-wider text-[#6A6A6A]">Cast &amp; places</h4>
              <div className="flex flex-wrap gap-3">
                {refs.map((n) => (
                  <figure key={n.id} className="w-[120px]">
                    <div className="aspect-square overflow-hidden rounded-lg border border-[#242424] bg-[#050505]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {n.outputUrl && <img src={n.outputUrl} alt="" className="h-full w-full object-contain" />}
                    </div>
                    <figcaption className="mt-1 line-clamp-2 text-[12px] text-[#8A8A8A]">{String(n.params.description ?? "").split(":")[0]}</figcaption>
                  </figure>
                ))}
              </div>
            </section>
          )}
          {report && report.shots.length > 0 && (
            <section>
              <h4 className="mb-2 text-[13px] uppercase tracking-wider text-[#6A6A6A]">Shots</h4>
              <ol className="space-y-4">
                {report.shots.map((s) => {
                  const kf = nodes.find((n) => n.id === s.keyframeNodeId);
                  const clip = nodes.find((n) => n.id === s.videoNodeId);
                  const gate = s.keyframeAttempts.flatMap((a) => a.gate ?? []);
                  const lastVideo = s.videoAttempts.at(-1);
                  return (
                    <li key={s.videoNodeId} className="grid grid-cols-[auto_auto_1fr] gap-3">
                      <div className="w-[130px] overflow-hidden rounded-lg border border-[#242424] bg-[#050505]" style={{ aspectRatio: ratio }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {kf?.outputUrl && <img src={kf.outputUrl} alt={`keyframe ${s.index}`} className="h-full w-full object-contain" />}
                      </div>
                      <div className="w-[130px] overflow-hidden rounded-lg border border-[#242424] bg-[#050505]" style={{ aspectRatio: ratio }}>
                        {clip?.outputUrl && <video src={clip.outputUrl} muted loop playsInline preload="metadata" className="h-full w-full object-contain" onMouseEnter={(e) => void e.currentTarget.play()} onMouseLeave={(e) => e.currentTarget.pause()} />}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <p className="text-[#BDBDBD]"><span className="font-mono text-[#8A8A8A]">{s.index}</span> · {s.action}</p>
                        {gate.flatMap((g) => g.warnings ?? []).slice(0, 1).map((w) => <p key={w} className="text-[#F5B800]">⚠ {w}</p>)}
                        {gate.length > 0 && (
                          <p className="text-[#8A8A8A]">keyframe check: {gate.map((g, i) => <span key={i} className={g.ok ? "text-[#3DDC84]" : "text-[#FF5A5A]"}>{i > 0 && " → "}{g.ok ? "passed" : g.problems[0]}{g.model && /lite/i.test(g.model) ? " (weaker judge)" : ""}</span>)}</p>
                        )}
                        {s.current && (
                          <p className="text-[#8A8A8A]">judge: <span className={scoreColor(s.current.score)}>{s.current.score}</span> · {s.current.reason}
                            {s.current.weaker && <span className="ml-1.5 rounded-full border border-[#F5B800]/40 px-2 py-0.5 text-[12px] text-[#F5B800]" title={`${s.current.model}: the strong judge was out of quota; outfit checks are weaker`}>weaker judge</span>}</p>
                        )}
                        {(s.keyframeAttempts.at(-1)?.prompt || lastVideo?.prompt) && (
                          <details className="text-[12px] text-[#6A6A6A]">
                            <summary className="cursor-pointer hover:text-[#9A9A9A]">prompts sent</summary>
                            {s.keyframeAttempts.at(-1)?.prompt && <p className="mt-1"><span className="text-[#8A8A8A]">image:</span> {s.keyframeAttempts.at(-1)!.prompt}</p>}
                            {lastVideo?.prompt && <p className="mt-1"><span className="text-[#8A8A8A]">video:</span> {lastVideo.prompt}</p>}
                          </details>
                        )}
                        <p className="font-mono text-[12px] text-[#6A6A6A]">
                          {lastVideo?.model ?? ""}{s.videoAttempts.length > 1 ? ` · ${s.videoAttempts.length} takes` : ""}{s.costUsd > 0 ? ` · ${usd(s.costUsd)}` : " · $0"}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
          {report && (
            <section>
              <h4 className="mb-2 text-[12px] uppercase tracking-wider text-[#6A6A6A]">Cost per step</h4>
              <table className="font-mono text-[12px] text-[#9A9A9A]"><tbody>
                {([["cast & places", report.totals.usd.byStage.references], ["keyframes", report.totals.usd.byStage.keyframes], ["videos", report.totals.usd.byStage.videos], ["planning + judge", report.totals.usd.byStage.llm]] as const).map(([k, v]) => (
                  <tr key={k}><td className="pr-6">{k}</td><td className="text-right">{usd(v)}</td></tr>
                ))}
                <tr className="text-[#D0D0D0]"><td className="pr-6 pt-1">total</td><td className="pt-1 text-right">{usd(report.totals.usd.total)}</td></tr>
              </tbody></table>
            </section>
          )}
          {report && (
            <p className="font-mono text-[12px] text-[#6A6A6A]">
              total {usd(report.totals.usd.total)} · images {usd(report.totals.usd.byStage.references + report.totals.usd.byStage.keyframes)} · video {usd(report.totals.usd.byStage.videos)} · {report.totals.credits.charged} credits · {report.totals.llm.calls} LLM calls
            </p>
          )}
          {FLAGS.canvas && <Link href={`/projects/${projectId}`} className="inline-flex items-center gap-1.5 text-[14px] text-[#8A8A8A] hover:text-[#EDEDED]"><Workflow size={14} aria-hidden /> Open in Canvas</Link>}
        </div>
      )}
    </div>
  );
}
