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
      <div className="mx-auto max-w-[880px] px-4 pt-24">
        <h1 className="text-4xl font-semibold tracking-tight">Credits & usage</h1>
        <p className="mt-6 font-mono text-5xl text-[#3DDC84]">{c?.available ?? "—"}</p>
        <p className="text-sm text-[#8A8A8A]">credits available · held credits are refunded if a generation fails</p>
        {u && <p className="mt-4 text-sm text-[#8A8A8A]">Mode: {u.providerMode} · Cloudflare neurons today {u.cloudflare.neuronsToday}/{u.cloudflare.neuronBudget}</p>}
        <table className="mt-8 w-full text-left text-sm">
          <thead className="text-[#8A8A8A]"><tr><th className="py-2">When</th><th>Type</th><th className="text-right">Amount</th></tr></thead>
          <tbody>{c?.entries.map((e) => <tr key={e.id} className="border-t border-[#1A1A1A]"><td className="py-2 font-mono text-xs text-[#8A8A8A]">{new Date(e.createdAt).toLocaleString()}</td><td>{e.type}</td><td className="text-right font-mono">{e.type === "grant" || e.type === "release" ? "+" : "−"}{e.amount}</td></tr>)}</tbody>
        </table>
      </div>
    </AppShell>
  );
}
