import type { ReactNode } from "react";
import { GlassRing } from "../landing/GlassRing";

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="w-full max-w-sm">
        <p className="flex items-center gap-2.5 text-[17px] font-medium tracking-tight"><GlassRing size={24} /> frameloop admin</p>
        <h1 className="display mt-8 text-5xl">{title}</h1>
        <div className="mt-8">{children}</div>
      </div>
    </main>
  );
}

export const field = "w-full rounded-xl border border-[var(--border)] bg-white/[0.04] px-4 py-3 text-[var(--text)] placeholder:text-text-muted focus:border-[var(--border-strong)] focus:outline-none";
