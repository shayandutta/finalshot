"use client";
import { ArrowUp, Crop, Plus, Timer, X } from "lucide-react";
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";

export interface ComposerHandle { focus: () => void }

/** Bottom composer: auto-growing textarea, attach reference image, aspect + duration, send. */
export const Composer = forwardRef<ComposerHandle, {
  first: boolean; disabled: boolean; aspect: string; duration: number;
  onAspect: (a: string) => void; onDuration: (d: number) => void;
  onSend: (text: string, attachmentIds: string[], fictional: boolean) => Promise<void>;
}>(function Composer({ first, disabled, aspect, duration, onAspect, onDuration, onSend }, ref) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<{ id: string; url: string }[]>([]);
  const [fictional, setFictional] = useState(false);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => area.current?.focus() }));
  const canSend = text.trim().length >= 3 && !disabled && !sending && (!first || fictional);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      await onSend(text.trim(), files.map((f) => f.id), fictional);
      setText(""); setFiles([]);
      if (area.current) area.current.style.height = "auto";
    } finally { setSending(false); }
  };
  const attach = async (list: FileList | null) => {
    for (const f of Array.from(list ?? [])) {
      try { const a = await api.uploadReference(f); setFiles((x) => [...x, a]); } catch (e) { toast.error((e as Error).message); }
    }
  };
  const select = "h-9 rounded-lg border border-[#2A2A2A] bg-[#0F0F0F] px-2 text-[14px] text-[#EDEDED]";

  return (
    <div className="rounded-[20px] border border-[#2A2A2A] bg-[#0F0F0F] p-3">
      {files.length > 0 && (
        <div className="mb-2 flex gap-2">{files.map((f) => (
          <div key={f.id} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={f.url} alt="reference" className="h-14 w-14 rounded-lg object-cover" />
            <button aria-label="Remove reference" onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))} className="absolute -right-1 -top-1 rounded-full bg-black p-0.5"><X size={12} /></button>
          </div>
        ))}</div>
      )}
      <textarea
        ref={area} rows={1} value={text} aria-label="Describe your film"
        placeholder={first ? "Describe your film…" : "Ask for changes… (e.g. make it night, add a second character)"}
        onChange={(e) => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 6 * 26)}px`; }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
        className="w-full resize-none bg-transparent px-2 py-1.5 text-[16px] leading-[26px] text-[#EDEDED] placeholder:text-[#666] focus:outline-none"
      />
      <div className="mt-2 flex items-center gap-2">
        <label className="grid h-9 w-9 cursor-pointer place-items-center rounded-lg border border-[#2A2A2A] text-[#8A8A8A] hover:text-[#EDEDED]" title="Attach a reference image (fictional characters or places only)">
          <Plus size={16} aria-hidden /><span className="sr-only">Attach reference image</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => void attach(e.target.files)} />
        </label>
        {first && <label className="flex items-center gap-1.5 text-[13px] text-[#8A8A8A]"><input type="checkbox" checked={fictional} onChange={(e) => setFictional(e.target.checked)} /> These characters are fictional</label>}
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-1 text-[#8A8A8A]"><Crop size={14} aria-hidden /><select aria-label="Aspect ratio" disabled={!first} value={aspect} onChange={(e) => onAspect(e.target.value)} className={select}>{["16:9", "9:16", "1:1"].map((a) => <option key={a}>{a}</option>)}</select></label>
          <label className="flex items-center gap-1 text-[#8A8A8A]"><Timer size={14} aria-hidden /><select aria-label="Duration" disabled={!first} value={duration} onChange={(e) => onDuration(Number(e.target.value))} className={select}>{[10, 20, 30].map((d) => <option key={d} value={d}>{d}s</option>)}</select></label>
          <button onClick={() => void send()} disabled={!canSend} aria-label="Send" title={first && !fictional ? "Tick 'These characters are fictional' first" : undefined}
            className={`grid h-9 w-9 place-items-center rounded-full ${canSend ? "bg-white text-black" : "bg-[#2A2A2A] text-[#666]"}`}><ArrowUp size={17} /></button>
        </div>
      </div>
    </div>
  );
});
