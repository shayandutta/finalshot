"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { BRAND_FONTS, brandCardColours, type BrandFontId } from "@frameloop/shared";
import { api, type BrandKitView, type LibraryItemView } from "@/lib/api";

type Colours = { primary: string; secondary: string; text: string; bg: string };
const START: Colours = { primary: "ff9933", secondary: "2e3a59", text: "f2eee6", bg: "111111" };
const COLOUR_LABEL: Record<keyof Colours, string> = { primary: "Primary", secondary: "Secondary", text: "Text", bg: "Background" };
const HEX = /^[0-9a-f]{6}$/;

/**
 * Gap #14: the brand kit (one per account): name, four colours, a font, the logo (one of the Library logos) and a
 * tagline. Ads use it for the packshot line, the end card and title cards. The preview shows the card as it will be
 * drawn: if the text colour doesn't read on the background, the card uses a readable one and says so.
 */
export function BrandKitPanel({ logos }: { logos: LibraryItemView[] }) {
  const [name, setName] = useState("");
  const [colours, setColours] = useState<Colours>(START);
  const [font, setFont] = useState<BrandFontId>("instrument-serif");
  const [logoItemId, setLogoItemId] = useState<string>("");
  const [tagline, setTagline] = useState("");
  const [saved, setSaved] = useState<BrandKitView | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.brandKit().then((v) => {
      setSaved(v);
      if (!v.kit) return;
      setName(v.kit.name); setColours(v.kit.colours); setFont(v.kit.font); setLogoItemId(v.kit.logoItemId ?? ""); setTagline(v.kit.tagline);
    }).catch(() => undefined);
  }, []);

  const valid = name.trim().length > 0 && Object.values(colours).every((c) => HEX.test(c));
  const card = Object.values(colours).every((c) => HEX.test(c)) ? brandCardColours({ colours }) : null;
  const logo = logos.find((l) => l.id === logoItemId);
  const fontLabel = BRAND_FONTS.find((f) => f.id === font)?.label ?? "";

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const v = await api.saveBrandKit({ name: name.trim(), colours, font, logoItemId: logoItemId || null, tagline: tagline.trim() });
      setSaved(v);
      toast.success("Brand kit saved");
    } catch (err) {
      toast.error((err as Error).message || "Could not save the brand kit");
    } finally { setBusy(false); }
  };

  return (
    <section className="mt-12" aria-labelledby="brand-kit-title">
      <h2 id="brand-kit-title" className="text-[22px] text-bone">Brand kit</h2>
      <p className="mt-1 text-[13px] text-smoke">Your colours, font, logo and tagline. Ads end on a card in your colours, and the packshot line uses your font.</p>
      <div className="mt-4 grid gap-6 rounded-2xl border border-line bg-ink-2/40 p-4 md:grid-cols-[1fr_minmax(0,380px)]">
        <div className="grid gap-4">
          <label className="block text-[13px] text-smoke">Brand name
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Northfield" className="mt-1 w-full rounded-lg border border-line bg-ink-2 px-3 py-2 text-[15px] text-bone focus:border-saffron/60 focus:outline-none" />
          </label>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(Object.keys(COLOUR_LABEL) as (keyof Colours)[]).map((k) => (
              <label key={k} className="block text-[13px] text-smoke">{COLOUR_LABEL[k]}
                <span className="mt-1 flex items-center gap-2 rounded-lg border border-line bg-ink-2 px-2 py-1.5">
                  <input type="color" aria-label={`${COLOUR_LABEL[k]} colour`} value={`#${HEX.test(colours[k]) ? colours[k] : "000000"}`} onChange={(e) => setColours((c) => ({ ...c, [k]: e.target.value.slice(1).toLowerCase() }))} className="h-7 w-7 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0" />
                  <input aria-label={`${COLOUR_LABEL[k]} hex`} value={`#${colours[k]}`} maxLength={7} onChange={(e) => setColours((c) => ({ ...c, [k]: e.target.value.replace(/^#/, "").toLowerCase() }))} className={`w-full min-w-0 bg-transparent font-mono text-[13px] focus:outline-none ${HEX.test(colours[k]) ? "text-bone" : "text-rose-400"}`} />
                </span>
              </label>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-[13px] text-smoke">Font
              <select value={font} onChange={(e) => setFont(e.target.value as BrandFontId)} className="mt-1 w-full rounded-lg border border-line bg-ink-2 px-3 py-2 text-[15px] text-bone focus:border-saffron/60 focus:outline-none">
                {BRAND_FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </label>
            <label className="block text-[13px] text-smoke">Logo
              <select value={logoItemId} onChange={(e) => setLogoItemId(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-ink-2 px-3 py-2 text-[15px] text-bone focus:border-saffron/60 focus:outline-none">
                <option value="">{logos.length ? "No logo" : "Add a logo below first"}</option>
                {logos.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
          </div>
          <label className="block text-[13px] text-smoke">Tagline
            <input value={tagline} maxLength={80} onChange={(e) => setTagline(e.target.value)} placeholder="Taste the morning" className="mt-1 w-full rounded-lg border border-line bg-ink-2 px-3 py-2 text-[15px] text-bone focus:border-saffron/60 focus:outline-none" />
          </label>
          <div className="flex items-center gap-3">
            <button onClick={() => void save()} disabled={!valid || busy} className={`rounded-full px-4 py-2 text-[14px] font-medium ${valid && !busy ? "btn-eye" : "bg-ink-2 text-smoke"}`}>{busy ? "Saving…" : saved?.kit ? "Save changes" : "Save brand kit"}</button>
            {!valid && <span className="text-[12px] text-smoke">A name and four hex colours (#rrggbb)</span>}
          </div>
        </div>

        <figure className="min-w-0">
          <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 overflow-hidden rounded-xl border border-line px-6 text-center" style={card ? { background: `#${card.bg}` } : undefined}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {logo?.imageUrl && <img src={logo.imageUrl} alt={`${logo.name} logo`} className="max-h-[38%] max-w-[50%] object-contain" />}
            <span className="font-serif text-[clamp(18px,3vw,26px)] leading-tight" style={card ? { color: `#${card.text}`, fontStyle: font === "instrument-serif-italic" ? "italic" : "normal", ...(font === "inter-tight" ? { fontFamily: "var(--sans)", fontWeight: 600 } : font === "outfit" ? { fontFamily: "var(--display)", fontWeight: 600 } : {}) } : undefined}>{tagline.trim() || name.trim() || "Your tagline"}</span>
          </div>
          <figcaption className="mt-2 text-[12px] text-smoke">
            End card preview · {fontLabel}
            {card && !card.fromKit && <span className="text-bone"> · your text, primary and secondary colours are too faint on this background, so the card uses #{card.text}</span>}
            {card && card.fromKit && card.text !== colours.text && <span className="text-bone"> · your text colour is too faint here, so the card uses your #{card.text}</span>}
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
