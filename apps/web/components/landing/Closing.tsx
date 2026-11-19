import type { Landing } from "@frameloop/shared";
import Link from "next/link";
import { GlassRing } from "./GlassRing";
import { MediaSlot } from "./MediaSlot";
import { Headline } from "./Reveal";

export function Closing({ data, footer, wordmark }: { data: Landing["closing"]; footer: Landing["footer"]; wordmark: string }) {
  return (
    <>
      <section className="relative grid h-[100svh] min-h-[600px] place-items-center overflow-hidden text-center">
        <MediaSlot media={data.media} fill showLabel={false} />
        <div className="absolute inset-0 bg-black/55" />
        <div className="relative px-[4vw]">
          <Headline lines={data.headline} className="t-hero" />
          <Link href={data.cta.href} className="pill pill-solid mt-10 h-14 px-7 text-base">{data.cta.label} <span aria-hidden>↗</span></Link>
        </div>
      </section>
      <footer className="border-t border-[var(--border)]">
        <div className="wrap flex flex-wrap items-center gap-x-8 gap-y-3 py-8 text-sm text-text-muted">
          <span className="flex items-center gap-2 text-[var(--text)]"><GlassRing size={18} /> {wordmark}</span>
          {footer.links.map((l) => <a key={l.label} href={l.href} className="hover:text-[var(--text)]">{l.label}</a>)}
        </div>
      </footer>
    </>
  );
}
