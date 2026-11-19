"use client";
import { Cpu, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Usage = Awaited<ReturnType<typeof api.usage>>;

/** Free-tier usage (SPEC_ADDENDUM B4.3): Cloudflare neurons today, Kaggle GPU minutes this week, live run. */
export function QuotaChips() {
  const [u, setU] = useState<Usage | null>(null);
  useEffect(() => {
    const load = () => api.usage().then(setU).catch(() => undefined);
    void load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, []);
  if (!u || u.providerMode !== "free") return null;
  const chip = "inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-mono text-[11px] text-text-muted";
  return (
    <>
      <span className={chip} title="Cloudflare neurons used today (free plan: 10,000/day)">
        <Sparkles size={12} aria-hidden /> {u.cloudflare.neuronsToday}/{u.cloudflare.neuronBudget}
      </span>
      {u.kaggle && (
        <span className={chip} title="Kaggle GPU minutes this week">
          <Cpu size={12} aria-hidden /> {u.kaggle.gpuMinutesThisWeek}/{u.kaggle.gpuMinutesBudget}m
          {u.kaggle.runInProgress && <span className="live-dot ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--live)]" aria-label="Kaggle run in progress" />}
        </span>
      )}
    </>
  );
}
