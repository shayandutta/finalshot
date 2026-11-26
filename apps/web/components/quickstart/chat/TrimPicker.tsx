"use client";
import { useRef, useState } from "react";
import { Portal } from "@/components/shell/Portal";

type Ask = { name: string; durationSec: number; maxSec: number };
type Cut = { inSec: number; outSec: number };

/**
 * Round 2c E: a video or recording longer than we keep opens this in / out picker (the same in / out fields as "Add your
 * voice") instead of failing: the user picks the part, the server cuts it. ask() resolves with the cut, or null.
 */
export function useTrimPicker() {
  const [open, setOpen] = useState<Ask | null>(null);
  const [cut, setCut] = useState<Cut>({ inSec: 0, outSec: 0 });
  const done = useRef<((c: Cut | null) => void) | null>(null);
  const ask = (a: Ask) => new Promise<Cut | null>((resolve) => {
    done.current = resolve;
    setCut({ inSec: 0, outSec: Math.min(a.durationSec, a.maxSec) });
    setOpen(a);
  });
  const close = (c: Cut | null) => { setOpen(null); done.current?.(c); done.current = null; };
  const len = cut.outSec - cut.inSec;
  const ok = open !== null && len > 0.5 && len <= open.maxSec + 0.05 && cut.outSec <= open.durationSec;
  const input = "h-9 w-20 rounded-[6px] border border-line bg-ink-2 px-2 text-[14px] tabular-nums";
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const picker = open && (
    <Portal>
      <div role="alertdialog" aria-modal="true" aria-labelledby="trim-q" className="fixed inset-0 z-[90] grid place-items-center bg-kohl/70 p-4 backdrop-blur-sm">
        <div className="w-full max-w-[400px] rounded-[10px] border border-line bg-ink p-5">
          <p id="trim-q" className="text-[16px] font-medium">Which part should we use?</p>
          <p className="mt-1.5 text-[13px] text-smoke">{open.name} is {mmss(open.durationSec)} long; we keep up to {mmss(open.maxSec)}. Pick where it starts and ends.</p>
          <div className="mt-4 flex items-center gap-3 text-[13px] text-smoke">
            <label className="flex items-center gap-2">Starts at (s)
              <input type="number" step={0.1} min={0} max={open.durationSec} aria-label="Starts at (s)" className={input} value={cut.inSec}
                onChange={(e) => { const v = Math.max(0, Number(e.target.value)); setCut((c) => ({ inSec: v, outSec: Math.min(open.durationSec, Math.max(c.outSec, v + 1), v + open.maxSec) })); }} />
            </label>
            <label className="flex items-center gap-2">Ends at (s)
              <input type="number" step={0.1} min={0} max={open.durationSec} aria-label="Ends at (s)" className={input} value={cut.outSec}
                onChange={(e) => setCut((c) => ({ ...c, outSec: Math.min(open.durationSec, Number(e.target.value)) }))} />
            </label>
          </div>
          <p className={`mt-2 text-[13px] ${ok ? "text-smoke" : "text-warn"}`}>{len > 0 ? `${len.toFixed(1)} s picked` : "the end must be after the start"}{len > open.maxSec + 0.05 ? ` · at most ${open.maxSec} s` : ""}</p>
          <div className="mt-5 grid grid-cols-2 gap-2">
            <button onClick={() => close(null)} className="h-10 rounded-[6px] border border-line-strong text-[14px] hover:bg-ink-2">Cancel</button>
            <button disabled={!ok} onClick={() => close(cut)} className="h-10 rounded-[6px] bg-bone text-[14px] font-medium text-kohl hover:opacity-90 disabled:opacity-50">Use this part</button>
          </div>
        </div>
      </div>
    </Portal>
  );
  return { picker, ask };
}
