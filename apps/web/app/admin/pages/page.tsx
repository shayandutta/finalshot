"use client";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { isSectionType, sectionSchema, SECTION_LABELS } from "@frameloop/shared";
import { GripVertical } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin/AdminShell";
import { SchemaForm } from "@/components/admin/SchemaForm";
import { landing } from "@/content/landing";
import { adminApi, type PageState, type SectionRow } from "@/lib/adminApi";

function Row({ s, active, onClick }: { s: SectionRow; active: boolean; onClick: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: s.id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`flex items-center gap-2 rounded-lg border px-2 py-2 ${active ? "border-[var(--border-strong)] bg-white/[0.06]" : "border-[var(--border)]"}`}>
      <button {...attributes} {...listeners} aria-label={`Drag to reorder ${s.type}`} className="cursor-grab p-1 text-text-muted"><GripVertical size={15} /></button>
      <button onClick={onClick} className="flex-1 text-left text-sm">{isSectionType(s.type) ? SECTION_LABELS[s.type] : s.type}</button>
    </li>
  );
}

// These always render in a fixed place (nav pinned on top, footer under the closing section,
// quote together with the rotator), so they are editable but not draggable.
const PINNED = new Set(["nav", "quote", "footer"]);

/** Landing page editor: reorder sections, edit each with a form generated from its schema (autosaved), preview, publish. */
export default function PagesEditor() {
  const [page, setPage] = useState<PageState | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [save, setSave] = useState<{ state: "saved" | "dirty" | "saving" | "error"; message?: string }>({ state: "saved" });
  const pending = useRef<{ id: string; data: unknown } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  useEffect(() => { adminApi.page().then(setPage).catch((e) => toast.error((e as Error).message)); }, []);
  const section = page?.sections.find((s) => s.id === selected) ?? null;
  // load the section into the form only when switching sections (not after each save)
  useEffect(() => { setDraft(section ? structuredClone(section.data) : null); }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Save the pending edit now (used by autosave, Preview and Publish). Returns false if it failed. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    const p = pending.current;
    if (!p) return true;
    pending.current = null;
    setSave({ state: "saving" });
    try {
      setPage(await adminApi.saveSection(p.id, p.data));
      setSave({ state: "saved" });
      return true;
    } catch (e) {
      setSave({ state: "error", message: (e as Error).message });
      return false;
    }
  }, []);

  /** Every change: remember it and autosave ~1s after typing stops. */
  const onEdit = (data: unknown) => {
    setDraft(data);
    if (!section) return;
    pending.current = { id: section.id, data };
    setSave({ state: "dirty" });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 1000);
  };
  const select = async (id: string) => { await flush(); setSelected(id); };

  const act = async (fn: () => Promise<PageState>, ok: string) => {
    setBusy(true);
    try { setPage(await fn()); toast.success(ok); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const onDragEnd = (e: DragEndEvent) => {
    if (!page || !e.over || e.active.id === e.over.id) return;
    const ids = movable.map((s) => s.id);
    const next = arrayMove(ids, ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id)));
    setPage({ ...page, sections: [...next.map((id) => page.sections.find((s) => s.id === id)!), ...pinned] });
    void act(() => adminApi.reorder(next), "Order saved (draft)");
  };

  const movable = page?.sections.filter((s) => !PINNED.has(s.type)) ?? [];
  const pinned = page?.sections.filter((s) => PINNED.has(s.type)) ?? [];
  const status = { saved: "All changes saved", dirty: "Unsaved changes…", saving: "Saving…", error: `Couldn't save: ${save.message}` }[save.state];

  const actions = page && (
    <>
      <span className="self-center font-mono text-xs text-text-muted">{page.publishedAt ? `published ${new Date(page.publishedAt).toLocaleString()}` : "never published"}{page.unpublishedChanges ? " · unpublished changes" : ""}</span>
      <span role="status" className={`self-center text-xs ${save.state === "error" ? "text-bad" : "text-text-muted"}`}>{status}</span>
      <button onClick={async () => { const w = window.open("about:blank", "_blank"); if (await flush()) { if (w) w.location.href = "/admin/preview"; } else w?.close(); }} className="pill pill-glass">Preview as visitor ↗</button>
      <button disabled={busy || save.state === "error" || (!page.unpublishedChanges && save.state === "saved")} onClick={async () => { if (await flush()) await act(adminApi.publish, "Published · live on the site now"); }} className="pill pill-solid disabled:opacity-40">Publish</button>
    </>
  );

  return (
    <AdminShell title="Landing page" actions={actions}>
      {page && page.sections.length === 0 && (
        <div className="rounded-[var(--radius)] border border-[var(--border)] p-8">
          <p className="text-text-muted">No content in the CMS yet. Start from the built-in copy, then edit it here.</p>
          <button disabled={busy} onClick={() => act(() => adminApi.importPage(landing), "Draft created from the default copy")} className="pill pill-solid mt-5">Start from the default copy</button>
        </div>
      )}
      {page && page.sections.length > 0 && (
        <div className="grid gap-8 lg:grid-cols-[280px_1fr]">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <div>
              <SortableContext items={movable.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                <ol className="space-y-2" aria-label="Sections, in page order">{movable.map((s) => <Row key={s.id} s={s} active={s.id === selected} onClick={() => void select(s.id)} />)}</ol>
              </SortableContext>
              <p className="label mb-2 mt-6 text-[10px] text-text-muted">Fixed position</p>
              <ul className="space-y-2">
                {pinned.map((s) => (
                  <li key={s.id}><button onClick={() => void select(s.id)} className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${s.id === selected ? "border-[var(--border-strong)] bg-white/[0.06]" : "border-[var(--border)]"}`}>{isSectionType(s.type) ? SECTION_LABELS[s.type] : s.type}</button></li>
                ))}
              </ul>
            </div>
          </DndContext>
          <section className="min-w-0 rounded-[var(--radius)] border border-[var(--border)] p-6">
            {!section && <p className="text-text-muted">Choose a section to edit. Drag the handles to reorder.</p>}
            {section && isSectionType(section.type) && draft !== null && (
              <>
                <div className="mb-6 flex items-center justify-between">
                  <h2 className="display text-3xl">{SECTION_LABELS[section.type]}</h2>
                  <span className="text-xs text-text-muted">Changes save automatically</span>
                </div>
                <SchemaForm schema={sectionSchema(section.type)} value={draft} path={section.type} onChange={onEdit} />
              </>
            )}
          </section>
        </div>
      )}
    </AdminShell>
  );
}
