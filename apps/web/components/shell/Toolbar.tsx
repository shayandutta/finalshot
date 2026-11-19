"use client";
import { BookOpen, Plus, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

const btn = "inline-flex h-10 items-center gap-2 rounded-lg border border-[#2A2A2A] bg-[#0F0F0F] px-3.5 text-[15px] text-[#EDEDED] hover:bg-[#161616]";

/** Top-right toolbar: live credits pill (flashes when the balance changes), tutorials, + New. */
export function Toolbar() {
  const [credits, setCredits] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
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
    <div className="absolute right-4 top-4 z-30 flex items-center gap-2">
      <span className={`${btn} font-mono text-[#3DDC84] transition-colors ${flash ? "bg-[#3DDC84]/15" : ""}`} title="Available credits" aria-live="polite">
        <Zap size={15} aria-hidden /> {credits ?? "—"}
      </span>
      <Link href="/help#tutorials" className={btn}><BookOpen size={15} aria-hidden /> Explore tutorials</Link>
      <Link href="/quickstart" className={btn}><Plus size={15} aria-hidden /> New</Link>
    </div>
  );
}
