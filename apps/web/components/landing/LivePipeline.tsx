import type { Landing } from "@frameloop/shared";
import { Headline, Reveal } from "./Reveal";

/** Reserved for Milestone 15. Honest empty state: never a fake "LIVE". */
export function LivePipeline({ data }: { data: Landing["live"] }) {
  return (
    <section id="live" className="section-pad">
      <div className="wrap">
        <Headline lines={data.headline} className="t-section" />
        <Reveal className="mt-14 rounded-[var(--radius)] border border-[var(--border)] p-[clamp(20px,3vw,40px)]">
          <ol className="flex flex-wrap items-center gap-2 opacity-60" aria-label="Pipeline stages">
            {data.stages.map((s, i) => (
              <li key={s} className="flex items-center gap-2">
                <span className="pill pill-glass h-9 text-sm text-text-muted">{s}</span>
                {i < data.stages.length - 1 && <span aria-hidden className="h-px w-6 bg-[var(--border-strong)]" />}
              </li>
            ))}
          </ol>
          <div className="mt-8 rounded-xl border border-[var(--border)] bg-black/40 p-5 font-mono text-[13px] text-text-muted">
            <p><span className="text-[var(--text-dim)]">--:--:--</span> {data.emptyNote}</p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
