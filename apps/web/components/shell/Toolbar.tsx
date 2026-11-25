"use client";
import { BookOpen, Plus, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { TutorialsModal } from "./TutorialsModal";
import { AppMenu } from "./AppMenu";

const btn = "inline-flex h-10 items-center gap-2 rounded-[10px] border border-line bg-white px-3.5 text-[14px] text-bone backdrop-blur hover:bg-ink-2";

/** Top row of the main area (never overlaps content): live credits (green), Explore tutorials, + New. */
export function Toolbar() {
  const [credits, setCredits] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  const [tutorials, setTutorials] = useState(false);
  const prev = useRef<number | null>(null);
  useEffect(() => {
    const load = () => api.credits().then((c) => {
      if (prev.current !== null && prev.current !== c.available) { setFlash(true); setTimeout(() => setFlash(false), 700); }
      prev.current = c.available;
      setCredits(c.available);
    }).catch(() => undefined);
    void load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, []);
  return (
    <header className="relative z-30 flex h-[68px] shrink-0 items-center justify-end gap-2 px-3 sm:px-4">
      <div className="mr-auto"><AppMenu /></div>
      <span className={`${btn} font-mono text-[13px] tabular-nums transition-colors ${flash ? "bg-saffron/15" : ""}`} title="Available credits" aria-live="polite">
        <Zap size={15} className="fill-saffron text-saffron" aria-hidden /> {credits ?? "—"}
      </span>
      <button onClick={() => setTutorials(true)} aria-label="Explore tutorials" className={btn}><BookOpen size={15} aria-hidden /> <span className="max-sm:hidden">Explore tutorials</span></button>
      <Link href="/quickstart" className="btn-eye inline-flex h-10 items-center gap-1.5 rounded-[10px] px-3.5 text-[14px]"><Plus size={15} aria-hidden /> New</Link>
      {tutorials && <TutorialsModal onClose={() => setTutorials(false)} />}
    </header>
  );
}
