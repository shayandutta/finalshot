"use client";
import type { AdminMe } from "@frameloop/shared";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { adminApi } from "@/lib/adminApi";
import { Burst } from "../brand/Burst";

const NAV = [
  { href: "/admin/pages", label: "Landing page" },
  { href: "/admin/media", label: "Media" },
  { href: "/admin/showcase", label: "Showcase" },
  { href: "/admin/live", label: "Live" },
  { href: "/admin/golden", label: "Golden", admin: true },
  { href: "/admin/users", label: "Users", admin: true },
  { href: "/admin/audit", label: "Audit log", admin: true },
];

/** Admin chrome: nav (Users/Audit only shown to ADMINs; the API enforces it anyway) + account actions. */
export function AdminShell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<AdminMe | null>(null);
  useEffect(() => { adminApi.me().then(setMe).catch(() => router.replace("/admin/login")); }, [router]);

  return (
    <div className="wrap min-h-screen pb-24">
      <nav className="flex flex-wrap items-center justify-between gap-3 py-5" aria-label="Admin">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/admin/pages" className="mr-4 flex items-center gap-2.5 text-[17px] font-medium tracking-tight"><Burst className="h-6 w-6" /> finalshot admin</Link>
          {NAV.filter((n) => !n.admin || me?.role === "ADMIN").map((n) => (
            <Link key={n.href} href={n.href} aria-current={path === n.href ? "page" : undefined} className={`pill h-9 text-sm ${path === n.href ? "pill-solid" : "pill-glass"}`}>{n.label}</Link>
          ))}
        </div>
        <div className="flex items-center gap-2 text-sm">
          <span className="hidden font-mono text-xs text-text-muted md:inline">{me?.email} · {me?.role}</span>
          <Link href="/admin/password" className="pill pill-glass h-9 text-sm">Password</Link>
          <button className="pill pill-glass h-9 text-sm" onClick={() => adminApi.logoutAll().then(() => router.replace("/admin/login"))}>Log out everywhere</button>
          <button className="pill pill-glass h-9 text-sm" onClick={() => adminApi.logout().then(() => router.replace("/admin/login"))}>Log out</button>
        </div>
      </nav>
      <header className="mt-6 flex flex-wrap items-end justify-between gap-4">
        <h1 className="display text-[clamp(44px,6vw,96px)]">{title}</h1>
        <div className="flex flex-wrap gap-2">{actions}</div>
      </header>
      <div className="mt-10">{children}</div>
    </div>
  );
}

export const input = "w-full rounded-lg border border-[var(--border)] bg-white/[0.03] px-3 py-2 text-sm text-[var(--text)] placeholder:text-text-muted focus:border-[var(--border-strong)] focus:outline-none";
