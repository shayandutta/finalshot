"use client";
import { ChevronsUpDown, CircleHelp, Coins, Film, Images, LayoutTemplate, PanelLeft, Settings, Workflow, Zap } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { FLAGS } from "@/lib/flags";
import type { ProjectSummary } from "@/lib/types";
import { Lockup, Mark } from "../brand/Brand";

/**
 * App sidebar (260px <-> 64px rail, remembered), nav, recent projects, bottom group, user row.
 * Below 768px it is always the rail; expanding it opens the full sidebar over the page.
 */
export function Sidebar() {
  const path = usePathname();
  const [railPref, setRailPref] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  useEffect(() => setMobileOpen(false), [path]);
  const collapsed = narrow ? !mobileOpen : railPref;
  const setCollapsed = setRailPref;
  const [recent, setRecent] = useState<ProjectSummary[]>([]);
  const [ws, setWs] = useState(false);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem("fl-sidebar") === "collapsed"); } catch { /* storage blocked */ }
    api.listProjects().then((p) => setRecent(p.slice(0, 5))).catch(() => undefined);
  }, [path]);
  const toggle = () => narrow ? setMobileOpen((o) => !o) : setCollapsed((c) => { try { localStorage.setItem("fl-sidebar", c ? "open" : "collapsed"); } catch { /* ignore */ } return !c; });

  const latest = recent[0]?.id;
  const nav = [
    { href: "/quickstart", label: "Quick Start", icon: Zap, active: path.startsWith("/quickstart") || path.endsWith("/quickstart") },
    ...(FLAGS.canvas ? [{ href: latest ? `/projects/${latest}` : "/studio", label: "Canvas", icon: Workflow, active: /^\/projects\/[^/]+$/.test(path) }] : []),
    { href: "/studio", label: "Films", icon: Film, active: path === "/studio" },
  ];
  const bottom = [
    { href: "/assets", label: "Asset Library", icon: Images },
    { href: "/credits", label: "Credits & usage", icon: Coins },
    { href: "/help", label: "Help", icon: CircleHelp },
  ];
  const item = (active: boolean) => `group relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-[14px] ${active ? "nav-active bg-ink-2 text-bone" : "text-smoke hover:bg-ink hover:text-bone"}`;
  const tip = (label: string) => collapsed && <span className="pointer-events-none absolute left-12 z-50 hidden whitespace-nowrap rounded-md bg-ink-2 px-2 py-1 text-xs text-bone group-hover:block">{label}</span>;

  return (
    <>
    {narrow && mobileOpen && <div className="w-16 shrink-0" aria-hidden />}
    <aside className={`z-40 flex h-screen shrink-0 flex-col border-r border-line bg-kohl p-3 transition-[width] duration-200 ${collapsed ? "relative w-16" : narrow ? "absolute inset-y-0 left-0 w-[260px] shadow-[0_0_60px_rgba(0,0,0,0.6)]" : "relative w-[260px]"}`} aria-label="App">
      <div className="mb-4 flex h-8 items-center justify-between">
        <Link href="/" aria-label="farsight home" className={`flex items-center rounded-md ${collapsed ? "pl-2" : "px-1.5"}`}>{collapsed ? <Mark className="h-[26px] w-auto" /> : <Lockup />}</Link>
        <button onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} className={`rounded-md p-1.5 text-smoke hover:text-bone ${collapsed ? "absolute -right-3 top-4 z-10 border border-line-strong bg-ink" : ""}`}><PanelLeft size={15} /></button>
      </div>
      <div className="relative mb-4">
        <button onClick={() => setWs((v) => !v)} aria-expanded={ws} className={`flex h-10 w-full items-center gap-2 rounded-lg border border-line-strong px-2.5 text-[14px] text-bone ${collapsed ? "justify-center px-0" : ""}`}>
          <span className="grid h-5 w-5 place-items-center rounded bg-ink-2 text-[11px]">P</span>{!collapsed && <><span className="flex-1 text-left">Personal</span><ChevronsUpDown size={14} className="text-smoke" /></>}
        </button>
        {ws && <div className="absolute left-0 top-11 z-50 w-56 rounded-lg border border-line-strong bg-ink p-1 text-sm"><p className="rounded-md bg-ink-2 px-2.5 py-2 text-bone">Personal</p><p className="px-2.5 py-2 text-smoke">More workspaces soon</p></div>}
      </div>
      <nav className="space-y-1">
        {nav.map((n) => <Link key={n.label} href={n.href} aria-current={n.active ? "page" : undefined} className={item(n.active)}><n.icon size={16} aria-hidden />{!collapsed && n.label}{tip(n.label)}</Link>)}
        {FLAGS.templates && <span className={`${item(false)} cursor-not-allowed opacity-60`} aria-disabled="true"><LayoutTemplate size={16} aria-hidden />{!collapsed && <>Templates <span className="ml-auto rounded bg-ink-2 px-1.5 text-[10px] uppercase">soon</span></>}{tip("Templates (soon)")}</span>}
      </nav>
      {!collapsed && recent.length > 0 && (
        <div className="mt-6 min-h-0 flex-1 overflow-hidden">
          <p className="mb-1 px-2.5 text-xs text-smoke">Recent projects</p>
          {recent.map((p) => <Link key={p.id} href={`/projects/${p.id}/quickstart`} className="block truncate rounded-lg px-2.5 py-1.5 text-[13px] text-smoke hover:bg-ink-2 hover:text-bone">{p.title}</Link>)}
        </div>
      )}
      <div className="mt-auto space-y-1 border-t border-line pt-3">
        {bottom.map((n) => <Link key={n.label} href={n.href} aria-current={path === n.href ? "page" : undefined} className={item(path === n.href)}><n.icon size={16} aria-hidden />{!collapsed && n.label}{tip(n.label)}</Link>)}
        <div className={`mt-2 flex items-center gap-2.5 px-1.5 py-1 ${collapsed ? "justify-center" : ""}`}>
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink-2 text-xs text-bone">D</span>
          {!collapsed && <><span className="flex-1 truncate text-[13px] text-bone">Dev User</span><Link href="/help#settings" aria-label="Settings" className="text-smoke hover:text-bone"><Settings size={15} /></Link></>}
        </div>
      </div>
    </aside>
    </>
  );
}
