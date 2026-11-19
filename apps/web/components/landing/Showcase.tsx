"use client";
import type { Landing } from "@frameloop/shared";
import { Play, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MediaSlot } from "./MediaSlot";
import { Headline, Reveal } from "./Reveal";

type Tile = Landing["showcase"]["tiles"][number];

/** Glass lightbox: Esc closes, focus stays inside, focus returns to the tile. */
function Lightbox({ tile, onClose }: { tile: Tile; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab") { e.preventDefault(); box.current?.querySelector<HTMLElement>("button")?.focus(); } // one control: keep focus on it
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); prev?.focus(); };
  }, [onClose]);
  return (
    <div ref={box} role="dialog" aria-modal="true" aria-label={tile.title} className="fixed inset-0 z-[70] grid place-items-center bg-black/80 p-[4vw] backdrop-blur-md" onClick={onClose}>
      <div className="relative w-full max-w-6xl overflow-hidden rounded-[var(--radius)]" onClick={(e) => e.stopPropagation()}>
        <MediaSlot media={{ ...tile.media, ratio: "16/9" }} />
        <button onClick={onClose} className="pill pill-glass absolute right-4 top-4"><X size={15} aria-hidden /> Close</button>
        <p className="display absolute bottom-5 left-6 text-[28px]">{tile.title}</p>
      </div>
    </div>
  );
}

export function Showcase({ data }: { data: Landing["showcase"] }) {
  const [open, setOpen] = useState<Tile | null>(null);
  return (
    <section id="showcase" className="section-pad">
      <div className="wrap">
        <Headline lines={data.headline} className="t-section" />
        <div className="mt-16 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.tiles.map((t, i) => (
            <Reveal key={t.title} delay={i * 0.07}>
              <button onClick={() => setOpen(t)} className="group relative block w-full overflow-hidden rounded-[var(--radius)] text-left transition-transform duration-300 hover:scale-[1.02] focus-visible:scale-[1.02]" aria-label={`Play ${t.title}`}>
                <MediaSlot media={t.media} showLabel={false} />
                <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/80 to-transparent" />
                <span className="glass-2 absolute left-1/2 top-1/2 grid h-14 w-20 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-2xl opacity-80 transition-opacity group-hover:opacity-100">
                  <Play size={20} aria-hidden fill="currentColor" />
                </span>
                <span className="display absolute bottom-4 left-5 text-[clamp(24px,2vw,28px)]">{t.title}</span>
              </button>
            </Reveal>
          ))}
        </div>
      </div>
      {open && <Lightbox tile={open} onClose={() => setOpen(null)} />}
    </section>
  );
}
