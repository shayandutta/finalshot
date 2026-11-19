"use client";
import { ScanEye } from "lucide-react";
import { useEffect, useState } from "react";

/** Global X-ray switch (key X): glass panels turn clear (SPEC_ADDENDUM_2 §2.3). */
export function XrayToggle() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    document.documentElement.dataset.xray = on ? "on" : "off";
  }, [on]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key.toLowerCase() === "x" && !e.metaKey && !e.ctrlKey && !["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) setOn((v) => !v);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <button
      onClick={() => setOn((v) => !v)}
      aria-pressed={on}
      title="X-ray (X): see through the glass"
      className="glass-3 prism fixed bottom-4 left-4 z-40 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-text-muted hover:text-text"
    >
      <ScanEye size={14} aria-hidden /> X-ray {on ? "on" : "off"}
    </button>
  );
}
