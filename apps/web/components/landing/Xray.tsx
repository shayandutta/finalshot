"use client";
import type { Landing } from "@frameloop/shared";
import { motion, useInView, useReducedMotion } from "motion/react";
import { useRef } from "react";
import { useXray } from "../XrayToggle";
import { MediaSlot } from "./MediaSlot";
import { EASE } from "./Reveal";

/** Under the glass: X-ray on (or scrolling into view) dims the image and draws the pipeline graph over it. */
export function Xray({ data }: { data: Landing["xray"] }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { amount: 0.5 });
  const xray = useXray();
  const reduce = useReducedMotion();
  const on = xray || inView;
  return (
    <section ref={ref} className="relative min-h-[90svh] overflow-hidden" aria-label="Under the glass">
      <motion.div className="absolute inset-0" animate={{ opacity: on ? 0.15 : 1 }} transition={{ duration: 0.8 }}>
        <MediaSlot media={data.media} fill />
      </motion.div>
      <div className="relative wrap flex min-h-[90svh] flex-col justify-center">
        <p className="label mb-10 text-text-muted">{data.caption}</p>
        <ol className="grid gap-3 md:grid-cols-5">
          {data.nodes.map((n, i) => (
            <motion.li key={n.name} className="glass-2 relative rounded-xl p-5"
              initial={false} animate={{ opacity: on ? 1 : 0, y: on || reduce ? 0 : 16 }} transition={{ duration: 0.6, ease: EASE, delay: on ? i * 0.12 : 0 }}>
              <p className="label text-[var(--text)]">{n.name}</p>
              <p className="mt-2 font-mono text-xs text-text-muted">{n.note}</p>
              {i < data.nodes.length - 1 && <span aria-hidden className="absolute -right-3 top-1/2 hidden h-px w-3 bg-[var(--border-strong)] md:block" />}
            </motion.li>
          ))}
        </ol>
      </div>
    </section>
  );
}
