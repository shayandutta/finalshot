"use client";
/**
 * The app's navigation as a floating menu behind the logo (top-left), so every page gets the full width. It replaces the
 * fixed sidebar: same destinations, the current page ticked. Closes on a click outside, Escape, or after navigating.
 * Its only motion answers the click (it unfolds from the logo); reduced motion: it simply appears.
 */
import { Check, ChevronDown, CircleHelp, Coins, Film, Images, Settings, Workflow, Zap } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { FLAGS } from "@/lib/flags";
import type { ProjectSummary } from "@/lib/types";
import { Burst } from "../brand/Burst";

export function AppMenu() {
  const path = usePathname();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<ProjectSummary[]>([]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => { if (open) api.listProjects().then((p) => setRecent(p.slice(0, 4))).catch(() => undefined); }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);

  const latest = recent[0]?.id;
  const main = [
    { href: "/quickstart", label: "Quick Start", icon: Zap, active: path.startsWith("/quickstart") || path.endsWith("/quickstart") },
    ...(FLAGS.canvas ? [{ href: latest ? `/projects/${latest}` : "/studio", label: "Canvas", icon: Workflow, active: /^\/projects\/[^/]+$/.test(path) }] : []),
    { href: "/studio", label: "Films", icon: Film, active: path === "/studio" },
    { href: "/assets", label: "Library", icon: Images, active: path === "/assets" },
  ];
  const more = [
    { href: "/credits", label: "Credits & usage", icon: Coins, active: path === "/credits" },
    { href: "/help", label: "Help", icon: CircleHelp, active: path === "/help" },
  ];
  const row = (active: boolean) => `flex h-9 items-center gap-3 rounded-[8px] px-2.5 text-[14px] ${active ? "bg-ink-2 font-medium text-bone" : "text-bone/80 hover:bg-ink hover:text-bone"}`;

  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" aria-label="Menu"
        className="flex h-10 items-center gap-2 rounded-[10px] border border-line bg-white pl-2.5 pr-2 text-bone hover:bg-ink">
        <Burst className="h-6 w-6 shrink-0" />
        <span className="font-[family-name:var(--display)] text-[18px] font-medium leading-none tracking-[-0.02em]">finalshot</span>
        <ChevronDown size={14} aria-hidden className={`text-smoke transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.nav role="menu" aria-label="Main"
            initial={reduced ? false : { opacity: 0, scale: 0.96, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -4 }}
            transition={{ duration: 0.16, ease: [0.2, 0.7, 0.2, 1] }}
            className="absolute left-0 top-12 z-50 w-64 origin-top-left rounded-[12px] border border-line bg-white p-1.5 shadow-[0_24px_60px_-24px_rgba(20,18,16,0.4)]">
            {main.map((n) => (
              <Link key={n.label} role="menuitem" href={n.href} aria-current={n.active ? "page" : undefined} className={row(n.active)}>
                <n.icon size={16} aria-hidden className="text-smoke" /><span className="flex-1">{n.label}</span>{n.active && <Check size={15} aria-hidden />}
              </Link>
            ))}
            {recent.length > 0 && (
              <div className="mt-1 border-t border-line pt-1">
                <p className="px-2.5 pb-1 pt-1.5 text-[12px] text-smoke">Recent</p>
                {recent.map((p) => <Link key={p.id} role="menuitem" href={`/projects/${p.id}/quickstart`} className="block truncate rounded-[8px] px-2.5 py-1.5 text-[13px] text-bone/80 hover:bg-ink hover:text-bone">{p.title}</Link>)}
              </div>
            )}
            <div className="mt-1 border-t border-line pt-1">
              {more.map((n) => (
                <Link key={n.label} role="menuitem" href={n.href} aria-current={n.active ? "page" : undefined} className={row(n.active)}>
                  <n.icon size={16} aria-hidden className="text-smoke" /><span className="flex-1">{n.label}</span>{n.active && <Check size={15} aria-hidden />}
                </Link>
              ))}
            </div>
            <div className="mt-1 flex items-center gap-2.5 border-t border-line px-2.5 pb-1 pt-2">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink-2 text-xs text-bone">D</span>
              <span className="flex-1 truncate text-[13px] text-bone">Dev User · Personal</span>
              <Link href="/help#settings" aria-label="Settings" className="text-smoke hover:text-bone"><Settings size={15} /></Link>
            </div>
          </motion.nav>
        )}
      </AnimatePresence>
    </div>
  );
}
