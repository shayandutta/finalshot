"use client";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { isSectionType, sectionSchema, SECTION_LABELS } from "@frameloop/shared";
import { GripVertical } from "lucide-react";
import { useEffect, useState } from "react";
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

/** Landing page editor: reorder sections, edit each with a form generated from its schema, preview, publish. */
export default function PagesEditor() {
  const [page, setPage] = useState<PageState | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  useEffect(() => { adminApi.page().then(setPage).catch((e) => toast.error((e as Error).message)); }, []);
  const section = page?.sections.find((s) => s.id === selected) ?? null;
  useEffect(() => setDraft(section ? structuredClone(section.data) : null), [section]);

  const act = async (fn: () => Promise<PageState>, ok: string) => {
    setBusy(true);
    try { setPage(await fn()); toast.success(ok); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const onDragEnd = (e: DragEndEvent) => {
    if (!page || !e.over || e.active.id === e.over.id) return;
    const ids = page.sections.map((s) => s.id);
    const next = arrayMove(ids, ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id)));
    setPage({ ...page, sections: next.map((id) => page.sections.find((s) => s.id === id)!) });
    void act(() => adminApi.reorder(next), "Order saved (draft)");
  };

  const actions = page && (
    <>
      <span className="self-center font-mono text-xs text-text-muted">{page.publishedAt ? `published ${new Date(page.publishedAt).toLocaleString()}` : "never published"}{page.unpublishedChanges ? " · unpublished changes" : ""}</span>
      <a href="/admin/preview" target="_blank" className="pill pill-glass">Preview as visitor ↗</a>
      <button disabled={busy || !page.unpublishedChanges} onClick={() => act(adminApi.publish, "Published")} className="pill pill-solid disabled:opacity-40">Publish</button>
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
            <SortableContext items={page.sections.map((s) => s.id)} strategy={verticalListSortingStrategy}>
              <ol className="space-y-2" aria-label="Sections">{page.sections.map((s) => <Row key={s.id} s={s} active={s.id === selected} onClick={() => setSelected(s.id)} />)}</ol>
            </SortableContext>
          </DndContext>
          <section className="min-w-0 rounded-[var(--radius)] border border-[var(--border)] p-6">
            {!section && <p className="text-text-muted">Choose a section to edit. Drag the handles to reorder.</p>}
            {section && isSectionType(section.type) && draft !== null && (
              <>
                <div className="mb-6 flex items-center justify-between">
                  <h2 className="display text-3xl">{SECTION_LABELS[section.type]}</h2>
                  <button disabled={busy} onClick={() => act(() => adminApi.saveSection(section.id, draft), "Saved (draft)")} className="pill pill-solid">Save draft</button>
                </div>
                <SchemaForm schema={sectionSchema(section.type)} value={draft} path={section.type} onChange={setDraft} />
              </>
            )}
          </section>
        </div>
      )}
    </AdminShell>
  );
}
