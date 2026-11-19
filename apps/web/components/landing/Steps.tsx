"use client";
import type { Landing } from "@frameloop/shared";
import { motion, useReducedMotion } from "motion/react";
import { MediaSlot } from "./MediaSlot";
import { EASE, Headline, Reveal } from "./Reveal";

// Collage layouts: position/size of each piece (% of the collage box). Our own arrangement.
const LAYOUTS: Record<number, { l: number; t: number; w: number }[]> = {
  1: [{ l: 0, t: 8, w: 100 }],
  2: [{ l: 0, t: 0, w: 82 }, { l: 62, t: 52, w: 34 }],
  3: [{ l: 0, t: 0, w: 58 }, { l: 50, t: 28, w: 32 }, { l: 18, t: 56, w: 48 }],
  4: [{ l: 0, t: 0, w: 52 }, { l: 46, t: 6, w: 34 }, { l: 70, t: 40, w: 28 }, { l: 10, t: 50, w: 52 }],
};

function Collage({ media }: { media: Landing["steps"]["items"][number]["media"] }) {
  const reduce = useReducedMotion();
  const layout = LAYOUTS[media.length]!;
  const centre = (i: number) => ({ x: layout[i]!.l + layout[i]!.w / 2, y: layout[i]!.t + 18 });
  return (
    <div className="relative aspect-[4/3] w-full">
      <svg className="pointer-events-none absolute inset-0 z-10 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {media.slice(1).map((_, i) => {
          const a = centre(i), b = centre(i + 1);
          return <motion.path key={i} d={`M ${a.x} ${a.y} C ${a.x} ${(a.y + b.y) / 2 + 12}, ${b.x} ${(a.y + b.y) / 2 - 12}, ${b.x} ${b.y}`} fill="none" stroke="var(--gold)" strokeWidth={1} vectorEffect="non-scaling-stroke"
            initial={reduce ? false : { pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }} transition={{ duration: 0.6, ease: EASE, delay: 0.4 + i * 0.1 }} />;
        })}
      </svg>
      {media.map((m, i) => (
        <motion.div key={m.slot} className="absolute overflow-hidden rounded-xl shadow-[0_20px_60px_rgb(0_0_0/0.5)]"
          style={{ left: `${layout[i]!.l}%`, top: `${layout[i]!.t}%`, width: `${layout[i]!.w}%` }}
          initial={reduce ? false : { opacity: 0, y: 40 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.7, ease: EASE, delay: i * 0.08 }}>
          <MediaSlot media={m} />
        </motion.div>
      ))}
    </div>
  );
}

/** Five numbered rows: number, title, text, prompt chip, and a connected media collage. */
export function Steps({ data }: { data: Landing["steps"] }) {
  return (
    <section className="section-pad">
      <div className="wrap">
        <Headline lines={data.headline} className="t-section" />
        <Reveal><p className="mt-8 max-w-2xl text-[clamp(18px,1.4vw,22px)] text-text-muted">{data.sub}</p></Reveal>
        <ol className="mt-20">
          {data.items.map((step, i) => (
            <li key={step.title} className="grid gap-10 border-t border-[var(--border)] py-16 lg:grid-cols-[80px_1fr_1.2fr]">
              <span className="label pt-3 text-text-muted">{String(i + 1).padStart(2, "0")}</span>
              <Reveal>
                <h3 className="display text-[clamp(40px,5vw,88px)]">{step.title}</h3>
                <p className="mt-6 max-w-md text-[clamp(18px,1.3vw,20px)] text-text-muted">{step.body}</p>
                <p className="mt-8 inline-flex max-w-full items-center gap-3 rounded-full border border-[var(--border)] bg-white/[0.03] py-2 pl-2 pr-5 text-[15px]">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-white/10 font-serif text-sm" aria-hidden>T</span>
                  <span className="truncate">“{step.prompt}”</span>
                </p>
              </Reveal>
              <Collage media={step.media} />
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
