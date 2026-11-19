"use client";
import { motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

export const EASE = [0.22, 1, 0.36, 1] as const;

/** Section reveal: fade + rise once in view (VISUAL_PASS §4). */
export function Reveal({ children, className = "", delay = 0, y = 32 }: { children: ReactNode; className?: string; delay?: number; y?: number }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-10% 0px" }}
      transition={{ duration: 0.7, ease: EASE, delay }}
    >
      {children}
    </motion.div>
  );
}

/** Renders "*word*" as the Instrument Serif italic accent. */
export function Accent({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*[^*]+\*)/).map((part, i) =>
        part.startsWith("*") ? <span key={i} className="accent-word">{part.slice(1, -1)}</span> : <span key={i}>{part}</span>,
      )}
    </>
  );
}

/** Headline revealed line by line with a mask slide-up. The h1 is never hidden (it is the page's main paint). */
export function Headline({ lines, className = "", as: Tag = "h2", id }: { lines: readonly string[]; className?: string; as?: "h1" | "h2"; id?: string }) {
  const reduce = useReducedMotion();
  return (
    <Tag id={id} className={`display ${className}`}>
      {lines.map((line, i) => (
        <span key={i} className="block overflow-hidden pb-[0.08em]">
          <motion.span className="block" initial={reduce || Tag === "h1" ? false : { y: "105%" }} whileInView={{ y: 0 }} viewport={{ once: true }} transition={{ duration: 0.8, ease: EASE, delay: i * 0.08 }}>
            <Accent text={line} />
          </motion.span>
        </span>
      ))}
    </Tag>
  );
}
