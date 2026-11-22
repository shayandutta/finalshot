"use client";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { api } from "@/lib/api";

/** Asset Library: reference images attached in Quickstart, with the look the vision model read from them. */
export default function Assets() {
  const [items, setItems] = useState<Awaited<ReturnType<typeof api.assets>>>([]);
  useEffect(() => { api.assets().then(setItems).catch(() => undefined); }, []);
  return (
    <AppShell>
      <div className="h-full overflow-y-auto"><div className="mx-auto max-w-[1100px] px-4 pb-24 pt-10 sm:pt-24">
        <h1 className="font-serif text-[clamp(40px,5vw,56px)] font-normal leading-[1.05] tracking-[-0.01em] text-bone">Asset Library</h1>
        <p className="mt-2 text-smoke">Reference images you attached in Quick Start (fictional subjects only).</p>
        {items.length === 0 && <p className="mt-10 text-smoke">Nothing yet. Use the + button in Quick Start to attach a reference.</p>}
        <ul className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-4">{items.map((a) => (
          <li key={a.id} className="overflow-hidden rounded-xl border border-line">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={a.url} alt={a.description || "reference"} className="aspect-square w-full object-cover" />
            <p className="p-3 text-xs text-smoke">{a.description || "Not described yet (described when used in a plan)"}</p>
          </li>
        ))}</ul>
      </div></div>
    </AppShell>
  );
}
