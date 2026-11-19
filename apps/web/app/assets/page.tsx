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
      <div className="mx-auto max-w-[1100px] px-4 pt-24">
        <h1 className="text-4xl font-semibold tracking-tight">Asset Library</h1>
        <p className="mt-2 text-[#8A8A8A]">Reference images you attached in Quick Start (fictional subjects only).</p>
        {items.length === 0 && <p className="mt-10 text-[#8A8A8A]">Nothing yet. Use the + button in Quick Start to attach a reference.</p>}
        <ul className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-4">{items.map((a) => (
          <li key={a.id} className="overflow-hidden rounded-xl border border-[#242424]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={a.url} alt={a.description || "reference"} className="aspect-square w-full object-cover" />
            <p className="p-3 text-xs text-[#8A8A8A]">{a.description || "Not described yet (described when used in a plan)"}</p>
          </li>
        ))}</ul>
      </div>
    </AppShell>
  );
}
