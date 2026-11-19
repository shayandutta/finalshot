"use client";
import type { Landing } from "@frameloop/shared";
import { useRef } from "react";
import { GlassRing } from "./GlassRing";
import { MediaSlot } from "./MediaSlot";
import { Headline } from "./Reveal";

/** 100svh: full-bleed footage, a floating glass ring that shimmers with the cursor, a huge headline. */
export function Hero({ hero }: { hero: Landing["hero"] }) {
  const ring = useRef<HTMLDivElement>(null);
  const onMove = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    ring.current?.style.setProperty("--mx", `${((e.clientX - r.left) / r.width) * 100}%`);
    ring.current?.style.setProperty("--my", `${((e.clientY - r.top) / r.height) * 100}%`);
  };
  return (
    <header id="top" onPointerMove={onMove} className="relative flex h-[100svh] min-h-[640px] flex-col items-center justify-end overflow-hidden pb-10">
      <div className="motion-anim absolute inset-0 animate-[slowscale_20s_ease-in-out_infinite_alternate] will-change-transform motion-reduce:animate-none">
        <MediaSlot media={hero.media} fill showLabel={false} />
      </div>
      <div className="absolute inset-0 bg-black/45" />
      <div className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-b from-transparent to-[#0a0a0a]" />

      <div ref={ring} className="absolute left-1/2 top-[38%] -translate-x-1/2 -translate-y-1/2" style={{ "--mx": "50%", "--my": "30%" } as React.CSSProperties}>
        <div className="relative grid h-[min(280px,52vw)] w-[min(280px,52vw)] place-items-center rounded-full bg-[radial-gradient(circle_at_50%_35%,rgb(255_255_255/0.10),rgb(255_255_255/0.03)_60%)] shadow-[inset_0_1px_0_rgb(255_255_255/0.5)]">
          <GlassRing size={280} className="absolute inset-0 !h-full !w-full" />
          <div className="absolute inset-0 rounded-full bg-[radial-gradient(40%_40%_at_var(--mx)_var(--my),rgb(255_255_255/0.18),transparent)]" />
        </div>
      </div>

      <div className="relative w-full px-[4vw] text-center">
        <Headline as="h1" lines={hero.headline} className="t-hero" />
        <a href="#rotator" aria-label={hero.scrollLabel} className="mx-auto mt-8 grid h-12 w-12 place-items-center rounded-full bg-[var(--text)] text-[#0a0a0a] motion-safe:animate-[bob_2.4s_ease-in-out_infinite]">↓</a>
      </div>
    </header>
  );
}
