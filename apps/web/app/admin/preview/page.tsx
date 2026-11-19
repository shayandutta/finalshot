"use client";
import type { LandingDoc } from "@frameloop/shared";
import { useEffect, useState } from "react";
import { LandingView } from "@/components/landing/LandingView";
import { adminApi } from "@/lib/adminApi";

/** The draft, rendered exactly as visitors will see it (admin-only: /admin/* is guarded). */
export default function Preview() {
  const [doc, setDoc] = useState<LandingDoc | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { adminApi.preview().then(setDoc).catch((e) => setError((e as Error).message)); }, []);
  if (error) return <p className="p-10 text-bad">{error}</p>;
  if (!doc) return <div className="slot-ph h-screen" />;
  return (
    <>
      <div className="fixed left-1/2 top-3 z-[90] -translate-x-1/2 rounded-full border border-warn/50 bg-black/70 px-4 py-1.5 text-xs text-warn">Draft preview, not published</div>
      <LandingView doc={doc} />
    </>
  );
}
