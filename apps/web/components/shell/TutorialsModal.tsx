"use client";
import { Portal } from "./Portal";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Guided examples. Planning is free (Gemini free tier); nothing is generated or charged until you approve. */
export const TUTORIALS = [
  {
    id: "single-moment",
    meta: "Start here · One moment · 10-second film · 9:16",
    title: "Morning Coffee",
    blurb: "One shot, one simple action. The fastest way to see how planning and approval work.",
    prompt: "At dawn, a woman in a yellow raincoat buys coffee from a small street cart. Steam rises from the cup in the cold air as she smiles at the vendor.",
    aspect: "9:16", durationSec: 10,
      },
  {
    id: "two-people",
    meta: "Next · Two people · 20-second film · 16:9",
    title: "The Last Bus",
    blurb: "Two characters, one place. Watch how each look stays locked from shot to shot.",
    prompt: "Late at night, an old bus driver and a young student in a green hoodie share the last bus home. She falls asleep against the window; at her stop he gently wakes her.",
    aspect: "16:9", durationSec: 30,
      },
  {
    id: "short-story",
    meta: "Then · A short story · 30-second film · 16:9",
    title: "The Lighthouse Keeper",
    blurb: "A beginning, a turn and an ending across a few shots and two places.",
    prompt: "A lighthouse keeper climbs the spiral stairs on a stormy night, finds the lamp dead, repairs it by hand, and watches the beam sweep across the dark sea.",
    aspect: "16:9", durationSec: 30,
      },
] as const;

export function TutorialsModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const start = (id: string) => { onClose(); router.push(`/quickstart?example=${id}`); };
  return (
    <Portal>
    <div role="dialog" aria-modal="true" aria-label="Tutorials" className="fixed inset-0 z-[90] grid place-items-center bg-kohl/70 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-[1560px] overflow-y-auto rounded-2xl border border-line bg-ink p-8 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-6">
          <div>
            <h2 className="font-serif text-[40px] leading-tight">Learn Quick Start by creating</h2>
            <p className="mt-2 text-[17px] text-smoke">Guided examples · Planning is free · Credits only when you approve</p>
          </div>
          <button autoFocus onClick={onClose} aria-label="Close" className="grid h-12 w-12 place-items-center rounded-xl bg-ink-2 text-bone hover:bg-ink-3"><X size={20} /></button>
        </div>
        <p className="mt-6 max-w-[900px] text-[19px] leading-relaxed text-bone/80">Go from an idea to a plan and a finished film. Each example fills in the idea for you; you review the plan and the estimate before anything is generated.</p>
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          {TUTORIALS.map((t) => (
            <article key={t.id} className="flex flex-col overflow-hidden rounded-2xl border border-line bg-ink-2">
              <div className="aspect-[16/9] border-b border-line bg-kohl p-5" aria-hidden>
                <p className="line-clamp-4 font-serif text-[20px] italic leading-snug text-bone/70">“{t.prompt}”</p>
              </div>
              <div className="flex flex-1 flex-col p-6">
                <p className="text-[14px] text-smoke">{t.meta}</p>
                <h3 className="mt-3 font-serif text-[32px] leading-tight">{t.title}</h3>
                <p className="mt-3 flex-1 text-[16px] leading-relaxed text-smoke">{t.blurb}</p>
                <button onClick={() => start(t.id)} className="mt-6 h-[52px] rounded-xl bg-bone text-[16px] font-medium text-kohl hover:opacity-90">Try this example</button>
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
    </Portal>
  );
}
