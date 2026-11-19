"use client";
import { checkShotList, ShotListSchema, type ShotList } from "@frameloop/shared";
import { ArrowLeft, Loader2, Plus, Sparkles, Workflow } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { CastList } from "./CastList";
import { ShotCard } from "./ShotCard";

type Shot = ShotList["shots"][number];
const renumber = (shots: Shot[]) => shots.map((s, i) => ({ ...s, order: i + 1 }));

/** "Script to shots": script on the left, editable storyboard on the right, Build canvas at the bottom. */
export function Quickstart({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [script, setScript] = useState("");
  const [fictional, setFictional] = useState(false);
  const [list, setList] = useState<ShotList | null>(null);
  const [busy, setBusy] = useState<"breakdown" | "build" | null>(null);

  // same checks the server runs, so problems show before you click Build
  const problems = useMemo(() => {
    if (!list) return [];
    const parsed = ShotListSchema.safeParse(list);
    if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    return checkShotList(parsed.data);
  }, [list]);
  const total = list?.shots.reduce((s, x) => s + x.durationSec, 0) ?? 0;

  const breakDown = async () => {
    setBusy("breakdown");
    try {
      const res = await api.quickstart(projectId, script);
      setList(res.shotList);
      if (res.repairs) toast.message(`The model needed ${res.repairs} repair${res.repairs > 1 ? "s" : ""} to get a valid shot list`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const build = async () => {
    if (!list) return;
    setBusy("build");
    try {
      await api.approveShotList(projectId, list);
      router.push(`/projects/${projectId}`);
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(null);
    }
  };

  const setShots = (shots: Shot[]) => list && setList({ ...list, shots: renumber(shots) });
  const move = (i: number, dir: -1 | 1) => {
    if (!list) return;
    const shots = [...list.shots];
    [shots[i], shots[i + dir]] = [shots[i + dir]!, shots[i]!];
    setShots(shots);
  };
  const addShot = () =>
    list && setShots([...list.shots, { id: `s${Date.now()}`, order: 0, characterIds: [list.characters[0]!.id], locationId: list.locations[0]?.id ?? null, action: "", camera: "medium", durationSec: 4 }]);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-14 items-center gap-3 border-b border-border bg-surface-1 px-4">
        <Link href={`/projects/${projectId}`} className="rounded-chip p-1.5 text-text-muted hover:bg-surface-2" aria-label="Back to canvas"><ArrowLeft size={16} /></Link>
        <h1 className="font-serif text-2xl">Script to shots</h1>
      </header>

      <div className="grid flex-1 gap-6 p-6 lg:grid-cols-[minmax(320px,2fr)_3fr]">
        <section className="flex flex-col gap-3">
          <label htmlFor="script" className="text-xs font-medium uppercase tracking-widest text-text-faint">Script</label>
          <textarea
            id="script"
            value={script}
            onChange={(e) => setScript(e.target.value)}
            placeholder="A lighthouse keeper's daughter returns one stormy night…"
            className="min-h-[320px] flex-1 rounded-card border border-border bg-surface-1 p-4 font-serif text-lg leading-relaxed text-text placeholder:text-text-faint focus:border-accent focus:outline-none"
          />
          <label className="flex items-center gap-2 text-sm text-text-muted">
            <input type="checkbox" checked={fictional} onChange={(e) => setFictional(e.target.checked)} className="accent-[var(--accent)]" />
            These characters are fictional.
          </label>
          <button
            onClick={() => void breakDown()}
            disabled={!fictional || script.trim().length < 20 || busy !== null}
            className="inline-flex items-center justify-center gap-2 rounded-card bg-accent px-4 py-2.5 font-medium text-accent-fg hover:brightness-110 disabled:opacity-40"
          >
            {busy === "breakdown" ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />} Break down
          </button>
        </section>

        <section className="space-y-5 pb-24">
          {!list && (
            <div className="flex h-full min-h-[320px] items-center justify-center rounded-card border border-dashed border-border text-center">
              <p className="max-w-xs font-serif text-2xl text-text-muted">Your shots will appear here as storyboard cards.</p>
            </div>
          )}
          {list && (
            <>
              <input aria-label="Film title" value={list.title} onChange={(e) => setList({ ...list, title: e.target.value })} className="w-full bg-transparent font-serif text-4xl focus:outline-none" />
              <CastList title="Characters" kind="character" items={list.characters} onChange={(characters) => setList({ ...list, characters })} />
              <CastList title="Locations" kind="location" items={list.locations} onChange={(locations) => setList({ ...list, locations })} />
              <h3 className="text-xs font-medium uppercase tracking-widest text-text-faint">Shots · {total}s</h3>
              <div className="grid gap-3 xl:grid-cols-2">
                {list.shots.map((shot, i) => (
                  <ShotCard
                    key={shot.id} shot={shot} index={i} count={list.shots.length} list={list}
                    onChange={(patch) => setShots(list.shots.map((s, j) => (j === i ? { ...s, ...patch } : s)))}
                    onMove={(d) => move(i, d)}
                    onRemove={() => setShots(list.shots.filter((_, j) => j !== i))}
                  />
                ))}
              </div>
              <button disabled={list.shots.length >= 10} onClick={addShot} className="inline-flex items-center gap-1.5 rounded-chip border border-border px-3 py-1.5 text-sm text-text-muted hover:bg-surface-2 disabled:opacity-40">
                <Plus size={14} /> Add shot
              </button>
            </>
          )}
        </section>
      </div>

      {list && (
        <footer className="sticky bottom-0 flex items-center justify-between gap-4 border-t border-border bg-surface-1/95 px-6 py-3 backdrop-blur">
          <p className={`text-sm ${problems.length ? "text-bad" : "text-text-muted"}`}>
            {problems.length ? problems[0] : `${list.shots.length} shots · ${total}s · nothing is generated until you press Generate`}
          </p>
          <button onClick={() => void build()} disabled={problems.length > 0 || busy !== null} className="inline-flex items-center gap-2 rounded-card bg-accent px-5 py-2.5 font-medium text-accent-fg hover:brightness-110 disabled:opacity-40">
            {busy === "build" ? <Loader2 size={16} className="animate-spin" /> : <Workflow size={16} />} Build canvas
          </button>
        </footer>
      )}
    </div>
  );
}
