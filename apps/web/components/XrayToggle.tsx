"use client";
import { ScanEye } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";

/** X-ray state lives on <html data-xray>, so CSS and every component see the same switch. */
const subscribe = (cb: () => void) => {
  window.addEventListener("xray-change", cb);
  return () => window.removeEventListener("xray-change", cb);
};
const read = () => document.documentElement.dataset.xray === "on";
export function setXray(on: boolean) {
  document.documentElement.dataset.xray = on ? "on" : "off";
  window.dispatchEvent(new Event("xray-change"));
}
export const useXray = () => useSyncExternalStore(subscribe, read, () => false);

/** Global key X (ignored while typing). Mounted once in the layout; renders nothing. */
export function XrayKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key.toLowerCase() !== "x" || e.metaKey || e.ctrlKey || e.altKey || t.isContentEditable) return;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      setXray(!read());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return null;
}

/** The X-ray pill for the nav / top bar, showing on/off state. */
export function XrayToggle({ className = "" }: { className?: string }) {
  const on = useXray();
  return (
    <button onClick={() => setXray(!on)} aria-pressed={on} title="X-ray (X): see through the glass" className={`pill pill-glass ${className}`}>
      <ScanEye size={15} aria-hidden /> X-ray <span className="label text-[10px] text-text-muted">{on ? "on" : "off"}</span>
    </button>
  );
}
