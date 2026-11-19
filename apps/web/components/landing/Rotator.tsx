"use client";
import type { Landing } from "@frameloop/shared";
import { AnimatePresence, motion, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { MediaSlot } from "./MediaSlot";
import { EASE, Reveal } from "./Reveal";

/** "Make your [word] film": the word swaps with a blur slide; its box resizes to fit. Then the quote split. */
export function Rotator({ rotator, quote }: { rotator: Landing["rotator"]; quote: Landing["quote"] }) {
  const reduce = useReducedMotion();
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const ref = useRef<HTMLHeadingElement>(null);
  const inView = useInView(ref, { amount: 0.4 }); // only rotate while visible (no work during page load)
  useEffect(() => {
    if (reduce || paused || !inView) return;
    const t = setInterval(() => setI((n) => (n + 1) % rotator.words.length), 2200);
    return () => clearInterval(t);
  }, [reduce, paused, inView, rotator.words.length]);
  const word = rotator.words[i]!;

  return (
    <section id="rotator" className="section-pad">
      <div className="wrap">
        <h2 ref={ref} className="display t-section" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
          {rotator.before}{" "}
          <motion.span layout transition={{ duration: 0.5, ease: EASE }} className="inline-flex overflow-hidden rounded-[0.18em] bg-[#1a1a1a] px-[0.18em] align-baseline">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={word}
                className="accent-word block"
                initial={{ y: "60%", opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: "-60%", opacity: 0 }}
                transition={{ duration: 0.5, ease: EASE }}
              >
                {word}
              </motion.span>
            </AnimatePresence>
          </motion.span>{" "}
          {rotator.after}
        </h2>
        <span className="sr-only" aria-live="polite">{word}</span>

        <Reveal className="mt-16 grid min-h-[70vh] overflow-hidden rounded-[var(--radius)] border border-[var(--border)] md:grid-cols-2">
          <blockquote className="flex flex-col justify-between gap-10 p-[clamp(28px,4vw,64px)]">
            <p className="text-[clamp(32px,3.4vw,56px)] leading-[1.08] tracking-tight">{quote.line}</p>
            <footer className="label text-text-muted">{quote.attribution}</footer>
          </blockquote>
          <div className="relative min-h-[50vh]"><MediaSlot media={quote.media} fill /></div>
        </Reveal>
      </div>
    </section>
  );
}
