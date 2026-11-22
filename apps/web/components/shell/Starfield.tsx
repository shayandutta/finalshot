"use client";
import type { ShotList } from "@frameloop/shared";
import { useEffect, useRef } from "react";

interface Star { x: number; y: number; r: number; a: number; vx: number; vy: number }

/**
 * Slow, faint starfield + constellation (farsight: kept, dimmed to bone at about half strength). While a plan exists, the constellation
 * IS the film's graph: characters/locations -> shots -> film, appearing one by
 * one. The pointer pulls a faint web of lines to the stars around it.
 * Canvas 2D, <= 60fps, paused on a hidden tab, static with reduced motion.
 */
export function Starfield({ plan }: { plan?: ShotList | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const planRef = useRef(plan);
  const bornAt = useRef(0);
  if (planRef.current !== plan) { planRef.current = plan; bornAt.current = performance.now(); }

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0, h = 0, raf = 0, last = 0;
    const stars: Star[] = [];
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!stars.length) for (let i = 0; i < 140; i++) stars.push({ x: Math.random() * w, y: Math.random() * h, r: Math.random() * 1.2 + 0.2, a: Math.random() * 0.3 + 0.05, vx: (Math.random() - 0.5) * 0.02, vy: (Math.random() - 0.5) * 0.02 });
    };
    resize();
    window.addEventListener("resize", resize);
    // pointer web: target follows the mouse, the drawn point eases toward it
    const mouse = { x: -1e4, y: -1e4, tx: -1e4, ty: -1e4, on: 0 };
    const move = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      mouse.tx = e.clientX - r.left; mouse.ty = e.clientY - r.top;
      if (inside && mouse.on === 0) { mouse.x = mouse.tx; mouse.y = mouse.ty; }
      mouse.on = inside ? 1 : 0;
    };
    const leave = () => { mouse.on = 0; };
    window.addEventListener("pointermove", move);
    document.addEventListener("pointerleave", leave);

    const graph = () => {
      const p = planRef.current;
      if (!p) return null;
      const cols = [[...p.characters.map((c) => c.id), ...p.locations.map((l) => l.id)], p.shots.map((s) => s.id), ["film"]];
      const pos = new Map<string, { x: number; y: number; i: number }>();
      let i = 0;
      cols.forEach((col, ci) => col.forEach((id, ri) => pos.set(id, { x: w * (0.25 + ci * 0.25), y: h * ((ri + 1) / (col.length + 1)), i: i++ })));
      const edges: [string, string][] = [];
      for (const s of p.shots) { s.characterIds.forEach((c) => edges.push([c, s.id])); if (s.locationId) edges.push([s.locationId, s.id]); edges.push([s.id, "film"]); }
      return { pos, edges };
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        if (!reduce) { s.x = (s.x + s.vx * 16 + w) % w; s.y = (s.y + s.vy * 16 + h) % h; }
        ctx.fillStyle = `rgba(242,238,230,${s.a})`;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
      }
      if (!reduce && mouse.on) {
        mouse.x += (mouse.tx - mouse.x) * 0.18; mouse.y += (mouse.ty - mouse.y) * 0.18;
        const R = 190;
        const near = stars.map((s) => ({ s, d: Math.hypot(s.x - mouse.x, s.y - mouse.y) })).filter((n) => n.d < R).sort((a, b) => a.d - b.d).slice(0, 9);
        ctx.lineWidth = 0.7;
        for (const { s, d } of near) {
          const k = 1 - d / R;
          ctx.strokeStyle = `rgba(242,238,230,${0.22 * k})`;
          ctx.beginPath(); ctx.moveTo(mouse.x, mouse.y); ctx.lineTo(s.x, s.y); ctx.stroke();
          ctx.fillStyle = `rgba(242,238,230,${Math.min(0.8, s.a + 0.4 * k)})`;
          ctx.beginPath(); ctx.arc(s.x, s.y, s.r + 1.1 * k, 0, Math.PI * 2); ctx.fill();
        }
        // a few short links between the nearest stars, so it reads as a constellation, not a fan
        for (let i = 0; i < near.length - 1; i += 2) {
          const a = near[i]!.s, b = near[i + 1]!.s;
          ctx.strokeStyle = "rgba(242,238,230,0.07)";
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        ctx.fillStyle = "rgba(242,238,230,0.5)";
        ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 1.6, 0, Math.PI * 2); ctx.fill();
      }
      const g = graph();
      ctx.lineWidth = 0.6;
      if (!g) {
        // idle: a calm random constellation between nearby stars
        ctx.strokeStyle = "rgba(242,238,230,0.03)";
        for (let i = 0; i < 40; i++) for (let j = i + 1; j < 40; j++) {
          const a = stars[i]!, b = stars[j]!;
          if (Math.hypot(a.x - b.x, a.y - b.y) < 130) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
        }
        return;
      }
      const shown = reduce ? Infinity : (t - bornAt.current) / 140; // one node every 140 ms
      ctx.strokeStyle = "rgba(242,238,230,0.12)";
      for (const [a, b] of g.edges) {
        const pa = g.pos.get(a), pb = g.pos.get(b);
        if (!pa || !pb || pa.i > shown || pb.i > shown) continue;
        ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke();
      }
      for (const p of g.pos.values()) {
        if (p.i > shown) continue;
        ctx.fillStyle = "rgba(242,238,230,0.6)";
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2); ctx.fill();
      }
    };
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || t - last < 16) return;
      last = t;
      draw(t);
    };
    if (reduce) draw(performance.now()); else raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); window.removeEventListener("pointermove", move); document.removeEventListener("pointerleave", leave); };
  }, []);

  return <canvas ref={ref} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />;
}
