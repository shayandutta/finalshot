"use client";
import { useEffect, useRef } from "react";

/**
 * A still from Desert Sunset (shot 1) in which the rider and his camel crumble into dust on the wind, the empty dunes
 * hold for a breath, and the dust flies back together. Canvas, in image space (1280x720), drawn "cover".
 * Assets: the frame, the same frame with the figure removed (row-interpolated plate), and a hand-traced mask.
 * Pauses off-screen; reduced motion shows the still frame.
 */
const FULL = "/launch/desert-full.jpg";
const PLATE = "/launch/desert-plate.jpg";
const MASK = "/launch/desert-mask.png";
const IW = 1280;
const IH = 720;
const STEP = 2;

// timeline (seconds)
const HOLD = 2.6;
const DISSOLVE = 5.2;
const EMPTY = 1.6;
const REFORM = 2.6;
const CYCLE = HOLD + DISSOLVE + EMPTY + REFORM;

interface P { x: number; y: number; c: string; t0: number; vx: number; vy: number; ph: number; life: number }

const load = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

export function Dust({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0;
    let visible = true;
    let stopped = false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const cleanup: (() => void)[] = [];

    void (async () => {
      const [full, plate, mask] = await Promise.all([load(FULL), load(PLATE), load(MASK)]).catch(() => [null, null, null] as const);
      if (!full || !plate || !mask || stopped) return;

      // particles: every STEP px of the mask, coloured from the frame
      const off = document.createElement("canvas");
      off.width = IW; off.height = IH;
      const o = off.getContext("2d", { willReadFrequently: true })!;
      o.drawImage(full, 0, 0);
      const px = o.getImageData(0, 0, IW, IH).data;
      o.clearRect(0, 0, IW, IH);
      o.drawImage(mask, 0, 0);
      const mk = o.getImageData(0, 0, IW, IH).data;
      const ps: P[] = [];
      let minX = IW, maxX = 0;
      for (let y = 0; y < IH; y += STEP) for (let x = 0; x < IW; x += STEP) {
        if (mk[(y * IW + x) * 4]! > 127) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
      }
      for (let y = 0; y < IH; y += STEP) for (let x = 0; x < IW; x += STEP) {
        const i = (y * IW + x) * 4;
        if (mk[i]! <= 127) continue;
        const sweep = (x - minX) / Math.max(1, maxX - minX); // the head goes first, the tail last
        ps.push({
          x, y,
          c: `rgb(${px[i]},${px[i + 1]},${px[i + 2]})`,
          t0: sweep * 2.4 + Math.random() * 0.9,
          vx: 26 + Math.random() * 70, // the wind blows to the right
          vy: -(8 + Math.random() * 34), // and lifts
          ph: Math.random() * Math.PI * 2,
          life: 1.4 + Math.random() * 1.3,
        });
      }

      const fit = () => {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const r = canvas.getBoundingClientRect();
        canvas.width = Math.round(r.width * dpr);
        canvas.height = Math.round(r.height * dpr);
        const s = Math.max(canvas.width / IW, canvas.height / IH); // cover
        ctx.setTransform(s, 0, 0, s, (canvas.width - IW * s) / 2, (canvas.height - IH * s) / 2);
        ctx.imageSmoothingEnabled = true;
      };
      fit();
      const ro = new ResizeObserver(fit);
      ro.observe(canvas);
      cleanup.push(() => ro.disconnect());

      if (reduced) { ctx.drawImage(full, 0, 0, IW, IH); return; }

      // u: 0 = whole, 1 = gone. Each particle's own progress k = (u * span - t0) / life.
      const SPAN = 2.4 + 0.9 + 2.7;
      const drawAt = (u: number, tt: number) => {
        ctx.drawImage(plate, 0, 0, IW, IH);
        for (const p of ps) {
          const k = (u * SPAN - p.t0) / p.life;
          if (k <= 0) { ctx.fillStyle = p.c; ctx.globalAlpha = 1; ctx.fillRect(p.x, p.y, STEP + 0.4, STEP + 0.4); continue; }
          if (k >= 1) continue;
          const t = k * p.life;
          const swirl = Math.sin(p.ph + tt * 2.2 + t * 3) * 6 * k;
          ctx.globalAlpha = (1 - k) * (1 - k);
          ctx.fillStyle = p.c;
          const sz = STEP * (1 - 0.55 * k);
          ctx.fillRect(p.x + p.vx * t + t * t * 18, p.y + p.vy * t + swirl, sz, sz);
        }
        ctx.globalAlpha = 1;
      };

      const start = performance.now();
      const ease = (x: number) => x * x * (3 - 2 * x);
      const frame = (now: number) => {
        raf = requestAnimationFrame(frame);
        if (!visible) return;
        const t = ((now - start) / 1000) % CYCLE;
        const tt = (now - start) / 1000;
        if (t < HOLD) ctx.drawImage(full, 0, 0, IW, IH);
        else if (t < HOLD + DISSOLVE) drawAt((t - HOLD) / DISSOLVE, tt);
        else if (t < HOLD + DISSOLVE + EMPTY) ctx.drawImage(plate, 0, 0, IW, IH);
        else drawAt(1 - ease((t - HOLD - DISSOLVE - EMPTY) / REFORM), tt); // flies back together
      };
      raf = requestAnimationFrame(frame);
    })();

    const io = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; }, { rootMargin: "100px" });
    io.observe(canvas);
    cleanup.push(() => io.disconnect());
    return () => { stopped = true; cancelAnimationFrame(raf); cleanup.forEach((f) => f()); };
  }, []);

  return <canvas ref={ref} className={className} role="img" aria-label="A rider on a camel at sunset in the desert, crumbling into dust on the wind and coming back together" />;
}
