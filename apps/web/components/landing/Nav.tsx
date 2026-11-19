"use client";
import type { Landing } from "@frameloop/shared";
import Link from "next/link";
import { useEffect, useState } from "react";
import { XrayToggle } from "../XrayToggle";
import { GlassRing } from "./GlassRing";

/** Transparent over the hero; pills get a little more opaque after 80px of scroll. */
export function Nav({ nav }: { nav: Landing["nav"] }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 80);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <nav className="fixed inset-x-0 top-0 z-50" aria-label="Main">
      <div className="wrap flex h-20 items-center justify-between">
        <a href="#top" className="flex items-center gap-2.5 text-[17px] font-medium tracking-tight">
          <GlassRing size={26} /> {nav.wordmark}
        </a>
        <div className={`flex items-center gap-2 transition-[filter] ${scrolled ? "[&_.pill-glass]:bg-white/[0.12]" : ""}`}>
          {nav.links.map((l) => (
            <a key={l.href} href={l.href} className="pill pill-glass hidden sm:inline-flex">{l.label}</a>
          ))}
          <XrayToggle className="hidden sm:inline-flex" />
          <Link href={nav.cta.href} className="pill pill-solid">{nav.cta.label} <span aria-hidden>↗</span></Link>
        </div>
      </div>
    </nav>
  );
}
