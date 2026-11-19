"use client";
import type { Landing, LiveStatus, PublicPipelineEvent } from "@frameloop/shared";
import { useEffect, useRef, useState } from "react";
import { PipelineRail } from "../pipeline/PipelineRail";
import { Headline, Reveal } from "./Reveal";

const API = process.env.NEXT_PUBLIC_API_URL!;
const SPEEDS = [1, 8, 32] as const;
const since = (iso: string) => { const s = Math.floor((Date.now() - Date.parse(iso)) / 1000); return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`; };

/**
 * Live pipeline (SPEC_ADDENDUM_2 §4.2): LIVE only when a showcase run really is
 * running; otherwise a clearly labelled replay of the latest recorded run at 8x;
 * with nothing recorded, the honest empty state. Never a fake "LIVE".
 */
export function LivePipeline({ data }: { data: Landing["live"] }) {
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [events, setEvents] = useState<PublicPipelineEvent[]>([]);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(8);
  const [, tick] = useState(0);
  const replay = useRef<PublicPipelineEvent[]>([]);

  useEffect(() => {
    fetch(`${API}/public/live/status`).then((r) => r.json()).then(setStatus).catch(() => setStatus({ mode: "none" }));
  }, []);

  // live: SSE (history first, then new events)
  useEffect(() => {
    if (status?.mode !== "live") return;
    const es = new EventSource(`${API}/public/live`);
    es.onmessage = (m) => setEvents((prev) => [...prev, JSON.parse(m.data) as PublicPipelineEvent]);
    es.addEventListener("status", (m) => { const s = JSON.parse((m as MessageEvent).data) as LiveStatus; if (s.mode !== "live") setStatus(s); });
    const t = setInterval(() => tick((n) => n + 1), 1000); // elapsed clock
    return () => { es.close(); clearInterval(t); };
  }, [status?.mode]);

  // replay: re-play the recorded events at the chosen speed, then loop
  useEffect(() => {
    if (status?.mode !== "replay") return;
    let timer: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const run = async () => {
      if (!replay.current.length) replay.current = ((await fetch(`${API}/public/live/replay`).then((r) => r.json()).catch(() => ({ events: [] }))) as { events: PublicPipelineEvent[] }).events;
      const evs = replay.current;
      if (!evs.length || cancelled) return;
      setEvents([]);
      const t0 = Date.parse(evs[0]!.ts);
      evs.forEach((e) => { timer = setTimeout(() => !cancelled && setEvents((p) => [...p, e]), Math.min((Date.parse(e.ts) - t0) / speed, 120_000)); });
      timer = setTimeout(() => !cancelled && void run(), Math.min((Date.parse(evs.at(-1)!.ts) - t0) / speed, 120_000) + 6000);
    };
    void run();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [status?.mode, speed]);

  const mode = status?.mode ?? "none";
  return (
    <section id="live" className="section-pad">
      <div className="wrap">
        <Headline lines={data.headline} className="t-section" />
        <Reveal className="mt-14 rounded-[var(--radius)] border border-[var(--border)] p-[clamp(20px,3vw,40px)]">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            {mode === "live" && status?.startedAt && (
              <p className="flex items-center gap-2 text-sm"><span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--live)]/15 px-2.5 py-1 text-xs font-semibold text-[var(--live)]"><span className="live-dot h-1.5 w-1.5 rounded-full bg-[var(--live)]" aria-hidden />LIVE</span> {status.title} · {since(status.startedAt)}</p>
            )}
            {mode === "replay" && status?.recordedAt && (
              <p className="text-sm text-text-muted">Replay of a real run · recorded {new Date(status.recordedAt).toLocaleDateString()} · {speed}x</p>
            )}
            {mode === "replay" && (
              <div className="flex gap-1" role="group" aria-label="Replay speed">{SPEEDS.map((s) => <button key={s} onClick={() => setSpeed(s)} aria-pressed={speed === s} className={`pill h-8 text-xs ${speed === s ? "pill-solid" : "pill-glass"}`}>{s}x</button>)}</div>
            )}
          </div>
          {mode === "none" ? (
            <>
              <ol className="flex flex-wrap items-center gap-2 opacity-60" aria-label="Pipeline stages">
                {data.stages.map((s, i) => <li key={s} className="flex items-center gap-2"><span className="pill pill-glass h-9 text-sm text-text-muted">{s}</span>{i < data.stages.length - 1 && <span aria-hidden className="h-px w-6 bg-[var(--border-strong)]" />}</li>)}
              </ol>
              <div className="mt-8 rounded-xl border border-[var(--border)] bg-black/40 p-5 font-mono text-[13px] text-text-muted"><p><span className="text-[var(--text-dim)]">--:--:--</span> {data.emptyNote}</p></div>
            </>
          ) : (
            <PipelineRail events={events} />
          )}
        </Reveal>
      </div>
    </section>
  );
}
