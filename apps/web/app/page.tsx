import Link from "next/link";
import { GlassLoop } from "@/components/landing/GlassLoop";
import { landing } from "@/lib/landing";

const section = "mx-auto max-w-6xl px-6 py-24";
const kicker = "font-mono text-xs uppercase tracking-[0.25em] text-accent";

/** Public landing page (SPEC_ADDENDUM_2 §5). Static for now; content in lib/landing.ts, CMS later. */
export default function Landing() {
  const { hero, loop, howItWorks, underTheGlass, cta } = landing;
  return (
    <main className="overflow-x-hidden">
      <nav className="glass-2 sticky top-0 z-30 flex h-14 items-center justify-between border-x-0 border-t-0 px-6">
        <span className="flex items-center gap-2 font-semibold tracking-tight"><GlassLoop className="h-6 w-10" /> frameloop</span>
        <Link href="/studio" className="rounded-chip px-3 py-1.5 text-sm text-text-muted hover:text-text">Studio</Link>
      </nav>

      <header className="relative flex min-h-[86vh] items-center">
        <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60%_50%_at_70%_40%,rgb(142_197_255/0.18),transparent),radial-gradient(40%_40%_at_20%_80%,rgb(214_243_255/0.10),transparent)]" />
        <GlassLoop className="pointer-events-none absolute right-[-6%] top-1/2 -z-10 w-[60vw] max-w-3xl -translate-y-1/2 opacity-70 motion-safe:animate-[pulse_8s_ease-in-out_infinite]" />
        <div className={`${section} relative`}>
          <p className={kicker}>{hero.kicker}</p>
          <h1 className="mt-5 max-w-4xl text-6xl font-semibold leading-[0.95] tracking-[-0.04em] sm:text-8xl">
            {hero.headline[0]} <em className="font-serif font-normal tracking-normal">{hero.headline[1]}</em>
          </h1>
          <p className="mt-8 max-w-xl text-lg text-text-muted">{hero.sub}</p>
          <div className="mt-10 flex flex-wrap gap-3">
            <Link href={hero.primary.href} className="prism rounded-card bg-accent px-6 py-3 font-medium text-accent-fg hover:brightness-105">{hero.primary.label}</Link>
            <a href={hero.secondary.href} className="glass-2 prism rounded-card px-6 py-3 font-medium text-text">{hero.secondary.label}</a>
          </div>
        </div>
      </header>

      <section id="loop" className={section} aria-labelledby="loop-title">
        <h2 id="loop-title" className="text-4xl font-semibold tracking-tight">{loop.title}</h2>
        <div className="mt-10 grid gap-4 md:grid-cols-3">
          {loop.panes.map((p, i) => (
            <article key={p.step} className={`glass-${(i % 3) + 1} prism rounded-card p-6`}>
              <p className="font-mono text-xs text-text-faint">0{i + 1}</p>
              <h3 className="mt-2 font-serif text-3xl italic">{p.step}</h3>
              <p className="mt-3 text-text-muted">{p.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className={section} aria-labelledby="how-title">
        <h2 id="how-title" className="text-4xl font-semibold tracking-tight">{howItWorks.title}</h2>
        <ol className="mt-10 flex snap-x gap-4 overflow-x-auto pb-4">
          {howItWorks.slides.map((s, i) => (
            <li key={s.label} className="glass-1 prism w-72 shrink-0 snap-start rounded-card p-6">
              <div className="flex items-center gap-2 font-mono text-xs text-accent">{s.label}{i < howItWorks.slides.length - 1 && <span aria-hidden className="text-text-faint">→</span>}</div>
              <p className="mt-3 text-text-muted">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className={section} aria-labelledby="glass-title">
        <div className="glass-1 rounded-card p-8">
          <h2 id="glass-title" className="text-3xl font-semibold tracking-tight">{underTheGlass.title}</h2>
          <p className="mt-2 max-w-2xl text-text-muted">{underTheGlass.body} Press <kbd className="rounded border border-border px-1.5 font-mono text-xs">X</kbd> for X-ray.</p>
          <div className="mt-8 grid gap-3 md:grid-cols-4">
            {underTheGlass.parts.map((p, i) => (
              <div key={p.name} className="glass-2 rounded-chip p-4">
                <p className="font-mono text-sm text-text">{p.name}{i < underTheGlass.parts.length - 1 && <span aria-hidden className="ml-2 text-text-faint">→</span>}</p>
                <p className="mt-1 text-xs text-text-muted">{p.note}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className={`${section} text-center`}>
        <p className="text-5xl font-semibold tracking-tight">{cta.line.split(" ").slice(0, -1).join(" ")} <em className="font-serif font-normal">{cta.line.split(" ").at(-1)}</em></p>
        <Link href={cta.button.href} className="prism mt-8 inline-block rounded-card bg-accent px-6 py-3 font-medium text-accent-fg">{cta.button.label}</Link>
      </section>

      <footer className="border-t border-border px-6 py-8 text-center text-xs text-text-faint">frameloop · open models on free tiers · every shot checked</footer>
    </main>
  );
}
