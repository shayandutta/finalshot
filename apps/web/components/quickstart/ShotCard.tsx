"use client";
import {
  addLocation, appearanceText, usesSpec, CAMERA_HEIGHTS, CAMERA_LIBRARY, CAMERA_PRESETS, CAMERAS, HEADROOMS, HORIZONS, INTENSITIES, resolveSpec, SHOT_SIZES, SPEC_FACINGS, THIRDS, TRANSITIONS, withUserEdit,
  type NewLocation, type ShotList, type ShotSpecInput,
} from "@frameloop/shared";
import { ArrowDown, ArrowUp, ChevronDown, Lock, MapPinPlus, Trash2, Unlock } from "lucide-react";
import { useState } from "react";
import { PerformanceRow } from "./PerformanceRow";
import { VoiceRow } from "./VoiceRow";

type Shot = ShotList["shots"][number];
const input = "rounded-chip border border-border bg-surface-2 px-2.5 py-1.5 text-sm text-text focus:border-accent focus:outline-none disabled:opacity-60";
const chip = "rounded-full border px-2.5 py-0.5 text-xs transition-colors";
const label = "flex flex-col gap-1 text-[11px] uppercase tracking-wider text-text-faint";
const ANGLES = ["eye_level", "low", "high", "overhead"] as const;
const words = (v: string) => v.replace(/_/g, " ");

interface Props {
  shot: Shot;
  index: number;
  count: number;
  list: ShotList;
  onChange: (patch: Partial<Shot>) => void;
  /** plan-level edits from a card: a place's light, a person's wardrobe lock, an added location */
  onListChange?: (next: ShotList) => void;
  onMove?: (dir: -1 | 1) => void;
  onRemove?: () => void;
  /** after approval the shot list keeps its order (the storyboard edits shots in place) */
  fixedOrder?: boolean;
  /** open the Director fields at once (the storyboard's Edit) */
  openSpec?: boolean;
  /** gap #20: the session, for "Use my performance" (saved through the session's shot endpoint) */
  sessionId?: string;
}

/**
 * One storyboard card: shot label, camera, cast chips, location, duration, action, and (Part D, Director mode)
 * every Shot Spec v2 field: place + "Add location", time / light / light change, wardrobe lock, size, angle,
 * camera height, lens, composition (third / facing / headroom), camera move, action start -> end, eye line,
 * mood, negatives. Empty = auto (resolveSpec's value is shown as the placeholder). Script-mode words stay
 * visible and read-only unless unlocked; a field the script decides is shown as "from your script".
 */
export function ShotCard({ shot, index, count, list, onChange, onListChange, onMove, onRemove, fixedOrder, openSpec, sessionId }: Props) {
  const [specOpen, setSpecOpen] = useState(!!openSpec);
  const [scriptEdit, setScriptEdit] = useState(false);
  const [adding, setAdding] = useState(false);
  const [place, setPlace] = useState<NewLocation>({ name: "", description: "", light: "" });
  const spec: ShotSpecInput = shot.spec ?? {};
  const resolved = (() => { try { return resolveSpec(list, shot); } catch { return null; } })();
  const shown = resolved as unknown as Record<string, unknown> | null;
  const fromScript = (f: string) => resolved?.sources[f] === "script";
  // the edit lock: a field edited here is recorded in spec.userFields, wins over the planner and survives a re-plan
  const setSpec = <K extends keyof ShotSpecInput>(k: K, v: ShotSpecInput[K] | "" | undefined) => onChange({ spec: withUserEdit(shot.spec, k, v) });
  const toggleChar = (id: string) =>
    onChange({ characterIds: shot.characterIds.includes(id) ? shot.characterIds.filter((c) => c !== id) : [...shot.characterIds, id] });
  const loc = list.locations.find((l) => l.id === shot.locationId);
  const people = list.characters.filter((c) => shot.characterIds.includes(c.id));
  const setLocation = (patch: Partial<ShotList["locations"][number]>) =>
    onListChange?.({ ...list, locations: list.locations.map((l) => (l.id === loc?.id ? { ...l, ...patch } : l)) });
  const setOutfit = (id: string, outfit: string) =>
    onListChange?.({ ...list, characters: list.characters.map((c) => (c.id === id ? { ...c, appearance: { ...c.appearance, outfit } } : c)) });
  const addPlace = () => {
    try {
      const { plan } = addLocation(list, { ...place, light: place.light || undefined }, shot.id);
      onListChange?.(plan);
      setAdding(false); setPlace({ name: "", description: "", light: "" });
    } catch { /* the form keeps its text; the button is disabled until name + description are set */ }
  };

  const enumSelect = (field: "size" | "cameraHeight" | "move" | "move2" | "third" | "facing" | "headroom" | "horizon" | "transitionOut" | "intensity", values: readonly string[], aria: string) => (
    <select aria-label={aria} className={input} value={spec[field] ?? ""} disabled={fromScript(field)}
      onChange={(e) => setSpec(field, (e.target.value || undefined) as never)}>
      <option value="">auto{shown?.[field] !== undefined ? ` (${words(String(shown[field]))})` : ""}</option>
      {values.map((v) => <option key={v} value={v}>{words(v)}</option>)}
    </select>
  );
  const text = (field: "time" | "lightChange" | "actionStart" | "actionEnd" | "eyeLine" | "mood", aria: string, placeholder?: string) => (
    <input aria-label={aria} className={`${input} w-full`} value={spec[field] ?? ""} placeholder={placeholder ?? (shown?.[field] as string | undefined) ?? "auto"}
      onChange={(e) => setSpec(field, e.target.value)} />
  );
  const scriptNote = (f: string) => fromScript(f) && <span className="normal-case tracking-normal text-saffron">from your script</span>;

  return (
    <article className="glass-1 prism rounded-card p-4" aria-label={`Shot ${shot.order}`}>
      <header className="mb-3 flex items-center justify-between">
        <span className="font-mono text-xs tracking-wider text-accent">SH {String(shot.order).padStart(2, "0")}</span>
        {!fixedOrder && (
          <div className="flex items-center gap-1 text-text-muted">
            <button disabled={index === 0} onClick={() => onMove?.(-1)} className="rounded-chip p-1 hover:bg-surface-2 disabled:opacity-30" aria-label="Move shot up"><ArrowUp size={14} /></button>
            <button disabled={index === count - 1} onClick={() => onMove?.(1)} className="rounded-chip p-1 hover:bg-surface-2 disabled:opacity-30" aria-label="Move shot down"><ArrowDown size={14} /></button>
            <button disabled={count <= 3} onClick={onRemove} className="rounded-chip p-1 text-bad hover:bg-bad/10 disabled:opacity-30" aria-label="Remove shot"><Trash2 size={14} /></button>
          </div>
        )}
      </header>

      {shot.scriptText !== undefined && (
        <div className="mb-3 rounded-chip border border-border bg-surface-1 p-2.5" aria-label="Your script for this shot">
          <div className="mb-1 flex items-center justify-between text-[11px] uppercase tracking-wider text-text-faint">
            <span>Your script, word for word</span>
            <button onClick={() => setScriptEdit((v) => !v)} aria-pressed={scriptEdit}
              className="inline-flex items-center gap-1.5 rounded-chip border border-border bg-surface-2 px-2 py-1 text-xs normal-case tracking-normal text-text hover:border-accent hover:text-accent">
              {scriptEdit ? <Unlock size={13} aria-hidden /> : <Lock size={13} aria-hidden />} {scriptEdit ? "Lock your words again" : "Unlock to edit your script words"}
            </button>
          </div>
          <p className="mb-1.5 text-[11px] text-text-faint">
            {scriptEdit ? "Editing: these words are used exactly as you type them." : "Your words are locked so the planner can't change them. Unlock to edit them yourself."}
          </p>
          {scriptEdit
            ? <textarea aria-label="Script words" rows={3} className={`${input} w-full`} value={shot.scriptText} onChange={(e) => onChange({ scriptText: e.target.value })} />
            : <p className="whitespace-pre-wrap text-sm text-text">{shot.scriptText}</p>}
        </div>
      )}

      <textarea aria-label="Action" rows={2} className={`${input} w-full`} value={shot.action} onChange={(e) => onChange({ action: e.target.value })} />

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select aria-label="Camera" className={input} value={shot.camera} onChange={(e) => onChange({ camera: e.target.value as Shot["camera"] })}>
          {CAMERAS.map((c) => <option key={c} value={c}>{c.replace("_", " ")}</option>)}
        </select>
        <select aria-label="Location" className={input} value={shot.locationId ?? ""} onChange={(e) => onChange({ locationId: e.target.value || null })}>
          <option value="">no location</option>
          {list.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        {onListChange && (
          <button onClick={() => setAdding((a) => !a)} aria-expanded={adding} className="inline-flex items-center gap-1 rounded-chip border border-border px-2 py-1.5 text-xs text-text-muted hover:text-text">
            <MapPinPlus size={13} aria-hidden /> Add location
          </button>
        )}
        <label className="flex items-center gap-1 text-xs text-text-muted">
          <input type="number" min={3} max={8} aria-label="Duration in seconds" className={`${input} w-16`} value={shot.durationSec} onChange={(e) => onChange({ durationSec: Number(e.target.value) })} />
          sec
        </label>
      </div>

      {adding && (
        <div className="mt-2 grid gap-2 rounded-chip border border-border bg-surface-1 p-2.5" role="group" aria-label="New location">
          <input aria-label="New location name" placeholder="Name (e.g. Lighthouse lamp room)" className={input} value={place.name} onChange={(e) => setPlace({ ...place, name: e.target.value })} />
          <textarea aria-label="New location description" rows={2} placeholder="What the place looks like" className={input} value={place.description} onChange={(e) => setPlace({ ...place, description: e.target.value })} />
          <input aria-label="New location light" placeholder="Light (time of day + light colour), optional" className={input} value={place.light ?? ""} onChange={(e) => setPlace({ ...place, light: e.target.value })} />
          <div className="flex flex-wrap items-center gap-3">
            <button disabled={!place.name.trim() || !place.description.trim()} onClick={addPlace} className="rounded-chip bg-bone px-3 py-1.5 text-xs font-medium text-kohl disabled:opacity-40">Add and use here</button>
            <span className="text-xs text-text-faint">It gets its own plate, checked like every place image.</span>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Characters in this shot">
        {list.characters.map((c) => {
          const on = shot.characterIds.includes(c.id);
          return (
            <button key={c.id} aria-pressed={on} onClick={() => toggleChar(c.id)} title={c.appearance ? appearanceText(c.appearance) : c.description} className={`${chip} ${on ? "border-accent bg-accent/15 text-text" : "border-border text-text-faint hover:text-text-muted"}`}>
              {c.name}
            </button>
          );
        })}
      </div>

      {onListChange && shot.characterIds.length > 0 && <VoiceRow shot={shot} list={list} onListChange={onListChange} />}
      {onListChange && sessionId && shot.characterIds.length > 0 && !shot.spec?.realFootage && <PerformanceRow sessionId={sessionId} shot={shot} list={list} onListChange={onListChange} />}

      <button onClick={() => setSpecOpen((o) => !o)} aria-expanded={specOpen} className="mt-3 flex items-center gap-1 text-xs text-text-muted hover:text-text">
        <ChevronDown size={13} className={`transition-transform ${specOpen ? "" : "-rotate-90"}`} aria-hidden /> Director fields
      </button>
      {specOpen && (
        <div className="mt-2 grid gap-3" aria-label="Director fields">
          {!usesSpec(list) && <p className="text-xs text-warn">This plan was made before Shot Spec v2: these fields are saved, but its prompts still come from the older fields. Re-plan it to use them.</p>}
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="mb-1 text-xs font-medium text-text-muted">Time and light</legend>
            <label className={label}>Time of day {text("time", "Time of day")}</label>
            <label className={label}>Light change {text("lightChange", "Light change", "none")}</label>
            {loc && (
              <label className={`${label} col-span-2`}>Light at {loc.name} (every shot here)
                <input aria-label="Place light" className={`${input} w-full`} value={loc.light ?? ""} placeholder="auto" disabled={!onListChange} onChange={(e) => setLocation({ light: e.target.value || undefined })} />
              </label>
            )}
          </fieldset>

          {people.length > 0 && (
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-xs font-medium text-text-muted">Wardrobe lock (same in every shot)</legend>
              {people.map((c) => (
                <label key={c.id} className={label}>{c.name}
                  <input aria-label={`${c.name} wardrobe`} className={`${input} w-full`} value={c.appearance.outfit} disabled={!onListChange} onChange={(e) => setOutfit(c.id, e.target.value)} />
                </label>
              ))}
            </fieldset>
          )}

          <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <legend className="mb-1 text-xs font-medium text-text-muted">Camera</legend>
            <label className={label}>Size {scriptNote("size")} {enumSelect("size", SHOT_SIZES, "Shot size")}</label>
            <label className={label}>Angle
              <select aria-label="Angle" className={input} value={shot.angle} onChange={(e) => onChange({ angle: e.target.value as Shot["angle"] })}>
                {ANGLES.map((a) => <option key={a} value={a}>{words(a)}</option>)}
              </select>
            </label>
            <label className={label}>Height {enumSelect("cameraHeight", CAMERA_HEIGHTS, "Camera height")}</label>
            <label className={label}>Lens mm
              <input type="number" min={12} max={200} aria-label="Lens mm" className={input} value={spec.lensMm ?? ""} placeholder={resolved ? String(resolved.lensMm) : "auto"}
                onChange={(e) => setSpec("lensMm", e.target.value ? Math.round(Number(e.target.value)) : undefined)} />
            </label>
            <label className={`${label} col-span-2`}>Move {enumSelect("move", CAMERA_PRESETS, "Camera move")}</label>
            {/* Part 8 compound move: a camera move plus one editor move (crash zoom, dolly zoom, handheld, whip pan, hyperlapse) */}
            <label className={`${label} col-span-2`}>Edit move {enumSelect("move2", CAMERA_PRESETS.filter((p) => CAMERA_LIBRARY[p].engine === "POST"), "Second camera move (editor)")}</label>
            {shot.cameraMoveText && <p className="col-span-2 self-end text-xs text-text-muted">Your words win: “{shot.cameraMoveText}”</p>}
          </fieldset>

          <fieldset className="grid grid-cols-3 gap-2">
            <legend className="mb-1 text-xs font-medium text-text-muted">Composition</legend>
            <label className={label}>Third {scriptNote("third")} {enumSelect("third", THIRDS, "Subject third")}</label>
            <label className={label}>Facing {scriptNote("facing")} {enumSelect("facing", SPEC_FACINGS, "Facing")}</label>
            <label className={label}>Headroom {enumSelect("headroom", HEADROOMS, "Headroom")}</label>
            <label className={label}>Horizon {enumSelect("horizon", HORIZONS, "Horizon")}</label>
            <label className={`${label} col-span-2`}>Leading lines
              <input aria-label="Leading lines" className={`${input} w-full`} value={spec.leadingLines ?? ""} placeholder="none" onChange={(e) => setSpec("leadingLines", e.target.value)} />
            </label>
            <label className={`${label} col-span-3 flex-row items-center gap-2`}>
              <input type="checkbox" aria-label="Small in the frame" checked={spec.small ?? !!resolved?.subjectMaxPct} onChange={(e) => setSpec("small", e.target.checked)} /> Small in the frame (at most 20% of its height)
            </label>
            {loc?.interior && (
              <label className={`${label} col-span-3`}>Set dressing (lamps on, furniture, small props)
                <input aria-label="Set dressing" className={`${input} w-full`} value={spec.setDressing ?? ""} placeholder={resolved?.setDressing ?? "auto"} onChange={(e) => setSpec("setDressing", e.target.value)} />
              </label>
            )}
          </fieldset>

          <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <legend className="mb-1 text-xs font-medium text-text-muted">Rhythm and transition</legend>
            <label className={label}>On screen (s)
              <input type="number" min={0.5} max={5} step={0.5} aria-label="On-screen seconds" className={input} value={spec.cutSec ?? ""} placeholder={String(shot.durationSec)}
                onChange={(e) => setSpec("cutSec", e.target.value ? Math.min(5, Math.max(0.5, Math.round(Number(e.target.value) * 2) / 2)) : undefined)} />
            </label>
            <label className={label}>Speed
              <input type="number" min={0.25} max={4} step={0.25} aria-label="Speed" className={input} value={spec.speed ?? ""} placeholder="1" onChange={(e) => setSpec("speed", e.target.value ? Number(e.target.value) : undefined)} />
            </label>
            <label className={label}>Into next shot {enumSelect("transitionOut", TRANSITIONS, "Transition out")}</label>
            <label className={`${label} flex-row items-center gap-2`}>
              <input type="checkbox" aria-label="Silence beat" checked={!!spec.silence} onChange={(e) => setSpec("silence", e.target.checked || undefined)} /> Silence beat
            </label>
          </fieldset>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-xs font-medium text-text-muted">Action, start to end</legend>
            <label className={label}>First instant {text("actionStart", "Action start")}</label>
            <label className={label}>Last instant {text("actionEnd", "Action end", "auto")}</label>
            <label className={label}>Intensity {enumSelect("intensity", INTENSITIES, "Action intensity")}</label>
            {people.length > 0 && <label className={label}>Eye line (what they look at) {text("eyeLine", "Eye-line target")}</label>}
            <label className={label}>Mood {text("mood", "Mood", "auto")}</label>
            <label className={label}>Must not appear (comma-separated)
              <input aria-label="Negatives" className={`${input} w-full`} defaultValue={(spec.negatives ?? []).join(", ")} placeholder={resolved?.negatives.join(", ") || "nothing"}
                onBlur={(e) => setSpec("negatives", e.target.value.split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.slice(0, 80)).slice(0, 8))} />
              <span className="text-[11px] normal-case tracking-normal text-text-faint">Used by the checker; the image model has no negative prompt, so the frame description also says &quot;The frame contains no ...&quot;.</span>
            </label>
          </fieldset>
        </div>
      )}
    </article>
  );
}
