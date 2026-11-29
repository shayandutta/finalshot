"use client";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { api } from "@/lib/api";

/** Credits & usage: balance, recent ledger entries, free-tier usage. */
export default function Credits() {
  const [c, setC] = useState<Awaited<ReturnType<typeof api.creditEntries>> | null>(null);
  const [u, setU] = useState<Awaited<ReturnType<typeof api.usage>> | null>(null);
  useEffect(() => { api.creditEntries().then(setC).catch(() => undefined); api.usage().then(setU).catch(() => undefined); }, []);
  return (
    <AppShell>
      <div className="h-full overflow-y-auto"><div className="mx-auto max-w-[880px] px-4 pb-24 pt-10 sm:pt-24">
        <h1 className="font-serif text-[clamp(40px,5vw,56px)] font-normal leading-[1.05] tracking-[-0.01em] text-bone">Credits &amp; usage</h1>
        <p className="mt-6 font-mono text-5xl font-medium tabular-nums tracking-tight text-bone">{c?.available ?? "—"}</p>
        <p className="text-sm text-smoke">credits available · held credits are refunded if a generation fails</p>
        {/* not money: Cloudflare's free daily image quota (its own unit), shown so a "free limit reached" pause makes sense */}
        {u && <p className="mt-4 text-sm text-smoke">Mode: {u.providerMode} · free image quota used today: {u.cloudflare.neuronsToday} of {u.cloudflare.neuronBudget} (free, not billed)</p>}
        <table className="mt-10 w-full text-left text-sm">
          <thead className="label text-[11px] text-smoke"><tr><th className="py-2">When</th><th>Type</th><th className="text-right">Amount</th></tr></thead>
          <tbody>{c?.entries.map((e) => <tr key={e.id} className="border-t border-line"><td className="py-2 font-mono text-xs text-smoke">{new Date(e.createdAt).toLocaleString()}</td><td>{e.type}</td><td className="text-right font-mono">{e.type === "grant" || e.type === "release" ? "+" : "−"}{e.amount}</td></tr>)}</tbody>
        </table>
      </div></div>
    </AppShell>
  );
}
