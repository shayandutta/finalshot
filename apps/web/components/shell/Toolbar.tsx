"use client";
import { BookOpen, Plus, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { TutorialsModal } from "./TutorialsModal";

const btn = "inline-flex h-10 items-center gap-2 rounded-[10px] border border-[#242424] bg-[#0A0A0A]/80 px-3.5 text-[14px] text-[#EDEDED] backdrop-blur hover:bg-[#141414]";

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
    <header className="relative z-30 flex h-[68px] shrink-0 items-center justify-end gap-2 px-4">
      <span className={`${btn} font-mono text-[13px] text-[#3DDC84] transition-colors ${flash ? "bg-[#3DDC84]/15" : ""}`} title="Available credits" aria-live="polite">
        <Zap size={15} className="fill-[#3DDC84]" aria-hidden /> {credits ?? "—"}
      </span>
      <button onClick={() => setTutorials(true)} className={btn}><BookOpen size={15} aria-hidden /> Explore tutorials</button>
      <Link href="/quickstart" className="inline-flex h-10 items-center gap-1.5 rounded-[10px] bg-[#EDEDED] px-3.5 text-[14px] font-medium text-black hover:bg-white"><Plus size={15} aria-hidden /> New</Link>
      {tutorials && <TutorialsModal onClose={() => setTutorials(false)} />}
    </header>
  );
}
