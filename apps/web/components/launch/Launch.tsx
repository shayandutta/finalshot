"use client";
/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { useMotionValueEvent, useScroll } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Lockup } from "../brand/Brand";
import { STAGES, THAW_SHOTS, type ThawShot } from "./thaw";

/** prefers-reduced-motion, live */
function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

/** A muted looping video that only plays while `active` (and never on reduced motion: the poster stays). */
function Loop({ src, poster, active = true, className }: { src: string; poster?: string; active?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (active && !reduced) {
      v.play().catch(() => undefined);
    } else {
      v.pause();
    }
  }, [active, reduced]);
  return <video ref={ref} src={src} poster={poster} muted loop playsInline preload="metadata" className={className} aria-hidden />;
}

export function Launch() {
  return (
    <main className="overflow-x-clip bg-kohl text-bone">
      <Nav />
      <Hero />
      <Making />
      <Checks />
      <Brands />
      <Closing />
    </main>
  );
}

function Nav() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 40);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <nav aria-label="Main" className={`fixed inset-x-0 top-0 z-50 transition-colors duration-300 ${scrolled ? "bg-kohl/70 backdrop-blur-xl" : ""}`}>
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between px-4 sm:h-20 sm:px-[5vw]">
        <a href="#top" aria-label="farsight, back to top" className="rounded-md"><Lockup /></a>
        <div className="flex items-center gap-1 sm:gap-2">
          <a href="#making" className="hidden rounded-full px-4 py-2 text-[15px] text-bone/80 hover:text-bone md:inline-block">How it works</a>
          <a href="#brands" className="hidden rounded-full px-4 py-2 text-[15px] text-bone/80 hover:text-bone md:inline-block">For brands</a>
          <a href="#waitlist" className="rounded-full bg-bone px-4 py-2 text-[15px] font-medium text-kohl transition-transform hover:-translate-y-px sm:px-5 sm:py-2.5">Join the waitlist</a>
        </div>
      </div>
    </nav>
  );
}

function Hero() {
  return (
    <header id="top" className="relative h-[100svh] min-h-[600px] overflow-hidden">
      <Loop src="/thaw/film.mp4" poster="/thaw/poster.jpg" className="absolute inset-0 h-full w-full object-cover object-[72%_center] md:object-center" />
      <div className="absolute inset-0 bg-[linear-gradient(to_top,#000_0%,rgb(0_0_0/0.55)_38%,rgb(0_0_0/0.05)_70%,rgb(0_0_0/0.35)_100%)]" />
      <div className="relative mx-auto flex h-full max-w-[1440px] flex-col justify-end px-4 pb-10 sm:px-[5vw] sm:pb-16">
        <h1 className="font-serif text-[clamp(56px,10.5vw,184px)] leading-[0.86] tracking-[-0.025em]">
          <span className="block">Write the scene.</span>
          <span className="block text-bone/55">Get the film.</span>
        </h1>
        <div className="mt-8 flex flex-col gap-8 sm:mt-10 md:flex-row md:items-end md:justify-between">
          <p className="max-w-[34ch] text-[17px] leading-[1.5] text-bone/80 sm:text-[19px]">
            farsight plans every shot, casts your people, draws and checks each frame, then films it and cuts it together.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <a href="#waitlist" className="rounded-full bg-[image:var(--eye)] px-6 py-3.5 text-[16px] font-medium text-kohl transition-transform hover:-translate-y-px">Join the waitlist</a>
            <a href="#making" className="rounded-full border border-line-strong px-6 py-3.5 text-[16px] text-bone backdrop-blur-md hover:bg-white/[0.06]">See how this film was made</a>
          </div>
        </div>
        <p className="mt-10 text-[13px] text-bone/55">The Thaw, three shots. Made with farsight from a written scene.</p>
      </div>
    </header>
  );
}

/* ───────────────────────── Making of: the pinned stage ───────────────────────── */

function Making() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const [stage, setStage] = useState(0);
  const [progress, setProgress] = useState(0);
  useMotionValueEvent(scrollYProgress, "change", (p) => {
    setProgress(p);
    setStage(Math.min(STAGES.length - 1, Math.max(0, Math.floor(p * STAGES.length))));
  });

  return (
    <section id="making" ref={ref} aria-label="How The Thaw was made" className="relative" style={{ height: `${STAGES.length * 100 + 40}svh` }}>
      <div className="sticky top-0 flex h-[100svh] flex-col overflow-hidden pt-20 sm:pt-24">
        <div className="mx-auto flex w-full max-w-[1440px] flex-1 flex-col justify-center gap-7 px-4 pb-6 sm:px-[5vw] lg:gap-9 lg:pb-10">
          <div className="grid gap-3 lg:grid-cols-[1fr_minmax(0,56ch)] lg:items-end lg:gap-12">
            <h2 className="font-serif text-[clamp(34px,4.2vw,68px)] leading-[0.95] tracking-[-0.015em]">How this film was made</h2>
            {/* all five stacked in one cell: the box is always as tall as the longest, so the lanes below never move */}
            <div className="grid" aria-live="polite">
              {STAGES.map((s, i) => (
                <p key={s.title} aria-hidden={i !== stage} className={`[grid-area:1/1] text-[15px] leading-[1.5] text-bone/75 transition-[opacity,transform] duration-500 lg:text-[16px] ${i === stage ? "opacity-100" : "invisible translate-y-1 opacity-0"}`}><span className="text-bone md:hidden">{s.title}. </span>{s.body}</p>
              ))}
            </div>
          </div>
          <Stepper stage={stage} progress={progress} />
          <div className="grid w-full gap-4 lg:grid-cols-3 lg:gap-5">
            {THAW_SHOTS.map((s, i) => <Lane key={s.n} shot={s} stage={stage} className={i > 0 ? "hidden lg:block" : ""} />)}
          </div>
        </div>
      </div>
    </section>
  );
}

/** The five steps as a timeline; each segment fills while you scroll through it. */
function Stepper({ stage, progress }: { stage: number; progress: number }) {
  const n = STAGES.length;
  return (
    <ol className="grid grid-cols-5 gap-2 sm:gap-3">
      {STAGES.map((s, i) => {
        const fill = Math.min(1, Math.max(0, progress * n - i));
        const on = i === stage;
        return (
          <li key={s.title} aria-current={on ? "step" : undefined}>
            <div className="h-[3px] overflow-hidden rounded-full bg-line">
              <div className={`h-full origin-left ${on ? "bg-[image:var(--eye)]" : "bg-bone/70"}`} style={{ transform: `scaleX(${fill})` }} />
            </div>
            <p className={`mt-3 flex gap-2 text-[13px] transition-colors duration-300 sm:text-[15px] ${on ? "text-bone" : "text-smoke"}`}>
              <span className="tabular-nums">{i + 1}</span>
              <span className="hidden md:inline">{s.title}</span>
            </p>
          </li>
        );
      })}
    </ol>
  );
}

/** One shot's lane: the same 16:9 frame turns from words into a plan, references, a checked first frame and film. */
function Lane({ shot, stage, className = "" }: { shot: ThawShot; stage: number; className?: string }) {
  const layer = (i: number) => `absolute inset-0 transition-[opacity,filter,transform] duration-700 ease-[cubic-bezier(.2,.7,.2,1)] ${stage === i ? "opacity-100" : "pointer-events-none opacity-0"}`;
  const caption = ["As written", `${shot.size}, ${shot.lens}`, `${shot.cast.map((c) => c.name).join(" and ")} at the ${shot.place.name.toLowerCase()}`, shot.action, `${shot.seconds} seconds`][stage];
  return (
    <figure className={className}>
      <div className="mb-2.5 flex items-baseline justify-between text-[13px] text-smoke">
        <span>Shot {shot.n}</span>
        <span className="tabular-nums">{shot.seconds} s</span>
      </div>
      <div className="relative aspect-[4/3] max-h-[52svh] w-full overflow-hidden rounded-[14px] bg-ink ring-1 ring-line">
        {/* 1 written */}
        <div className={layer(0)}>
          <div className="flex h-full flex-col justify-center p-[7%]">
            <p className="text-[11px] tracking-[0.04em] text-smoke">{shot.slug}</p>
            <p className="mt-2 font-serif text-[clamp(15px,1.35vw,21px)] leading-[1.3] text-bone/90">{shot.written}</p>
          </div>
        </div>
        {/* 2 plan */}
        <div className={layer(1)}>
          <div className="flex h-full flex-col justify-between p-[7%]">
            <p className="whitespace-nowrap font-serif text-[clamp(48px,5.4vw,92px)] leading-none tracking-[-0.02em]">{shot.lens}</p>
            <dl className="grid gap-y-2 text-[clamp(13px,1vw,15px)]">
              {[["Size", shot.size], ["Camera", shot.camera], ["Length", `${shot.seconds} s`]].map(([k, v]) => (
                <div key={k} className="grid grid-cols-[72px_1fr] border-t border-line pt-2">
                  <dt className="text-smoke">{k}</dt><dd className="text-bone">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
        {/* 3 cast and place */}
        <div className={layer(2)}>
          <img src={shot.place.src} alt="" className="h-full w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent" />
          <div className="absolute bottom-[6%] right-[5%] flex gap-2">
            {shot.cast.map((c, i) => (
              <div key={c.name} className="overflow-hidden rounded-lg bg-[#e9e8e4] ring-1 ring-white/30 transition-transform duration-700" style={{ transform: stage === 2 ? "none" : `translateY(${16 + i * 8}px)` }}>
                <img src={c.src} alt={`${c.name}, cast sheet`} className="h-[clamp(90px,13vw,190px)] w-auto" />
              </div>
            ))}
          </div>
          <p className="absolute bottom-[7%] left-[5%] text-[13px] text-bone">{shot.place.name}</p>
        </div>
        {/* 4 first frame, checked: develops from a blurred, washed-out print */}
        <div className={layer(3)} style={{ filter: stage === 3 ? "none" : "blur(14px) grayscale(1) brightness(1.4)", transform: stage === 3 ? "none" : "scale(1.04)" }}>
          <img src={shot.keyframe} alt={`First frame of shot ${shot.n}`} className="h-full w-full object-cover" />
          <ul className="absolute bottom-[6%] left-[5%] flex flex-wrap gap-1.5 text-[12px]">
            {(shot.cast.length > 1 ? ["Same faces", "Same coat", "Right place"] : ["Same face", "Same coat", "Right place"]).map((c, i) => (
              <li key={c} className="flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-bone backdrop-blur-md transition-opacity duration-500" style={{ opacity: stage === 3 ? 1 : 0, transitionDelay: stage === 3 ? `${500 + i * 180}ms` : "0ms" }}>
                <svg aria-hidden width="10" height="10" viewBox="0 0 10 10"><path d="M1.5 5.2 4 7.5 8.5 2.5" fill="none" stroke="var(--ok)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                {c}
              </li>
            ))}
          </ul>
        </div>
        {/* 5 film */}
        <div className={layer(4)}>
          <Loop src={shot.clip} poster={shot.keyframe} active={stage === 4} className="h-full w-full object-cover" />
        </div>
      </div>
      <figcaption className="mt-2.5 min-h-[2.6em] text-[14px] leading-[1.35] text-bone/75">{caption}</figcaption>
    </figure>
  );
}

/* ───────────────────────── Checks ───────────────────────── */

function Checks() {
  return (
    <section aria-labelledby="checks-h" className="mx-auto max-w-[1440px] px-4 py-28 sm:px-[5vw] sm:py-40">
      <div className="grid items-center gap-12 lg:grid-cols-[1.35fr_1fr] lg:gap-20">
        <div className="relative">
          <img src="/thaw/kf-1.jpg" alt="First frame of the boat shot: the young woman in the bow, the boatman rowing behind her" className="w-full rounded-[18px]" />
          <div className="absolute -bottom-8 right-4 flex gap-2 sm:-bottom-10 sm:right-8">
            {THAW_SHOTS[0]!.cast.map((c) => (
              <figure key={c.name} className="overflow-hidden rounded-xl bg-[#e9e8e4] shadow-[0_20px_50px_-12px_rgb(0_0_0/0.8)] ring-1 ring-white/25">
                <img src={c.src} alt={`${c.name}, cast sheet`} className="h-[110px] w-auto sm:h-[170px]" />
                <figcaption className="bg-kohl px-2 py-1 text-[12px] text-smoke">{c.name}</figcaption>
              </figure>
            ))}
          </div>
        </div>
        <div>
          <h2 id="checks-h" className="font-serif text-[clamp(44px,5vw,80px)] leading-[0.95] tracking-[-0.02em]">Checked before you see it.</h2>
          <p className="mt-6 max-w-[44ch] text-[17px] leading-[1.6] text-bone/75">
            Every first frame is compared with its cast sheets and the shot plan. Wrong face, wrong coat, a missing person or the wrong place, and it's redrawn. You only review frames that already match.
          </p>
          <ul className="mt-8 space-y-3 text-[16px]">
            {["The same face in every shot", "Wardrobe and props that stay put", "Product labels that read exactly what you typed", "Camera, lens and framing from the plan"].map((t) => (
              <li key={t} className="flex items-start gap-3">
                <svg aria-hidden width="18" height="18" viewBox="0 0 18 18" className="mt-[3px] shrink-0"><circle cx="9" cy="9" r="8.25" fill="none" stroke="var(--line-strong)" /><path d="M5.2 9.3 7.8 11.8 12.8 6.4" fill="none" stroke="var(--ok)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <span className="text-bone/90">{t}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

/* ───────────────────────── Brands: library + @mentions ───────────────────────── */

const PROMPT: { t: string; chip?: "actor" | "product" | "logo" }[] = [
  { t: "@maya", chip: "actor" },
  { t: " cracks open a cold " },
  { t: "@northfield", chip: "product" },
  { t: " on a rooftop at golden hour. End on the can with " },
  { t: "@northfield-logo", chip: "logo" },
  { t: ". Call to action: Grab one today." },
];

function Brands() {
  return (
    <section id="brands" aria-labelledby="brands-h" className="border-t border-line">
      <div className="mx-auto max-w-[1440px] px-4 py-28 sm:px-[5vw] sm:py-40">
        <h2 id="brands-h" className="max-w-[16ch] font-serif text-[clamp(44px,6vw,104px)] leading-[0.92] tracking-[-0.02em]">Ads with your faces and your products.</h2>
        <p className="mt-6 max-w-[52ch] text-[17px] leading-[1.6] text-bone/75">
          Save your people, products, places and logo once. Type @ to put them in any ad. Real people need their consent, and you confirm it when you add them.
        </p>

        <div className="mt-14 max-w-[880px] rounded-[22px] border border-line bg-ink p-5 sm:p-7">
          <p className="text-[19px] leading-[1.7] sm:text-[23px]">
            {PROMPT.map((p, i) => p.chip
              ? <span key={i} className={`mx-0.5 inline-block rounded-md px-1.5 leading-[1.35] ${p.chip === "actor" ? "bg-saffron/15 text-saffron" : p.chip === "product" ? "bg-rani/15 text-[#ff7a9a]" : "bg-white/10 text-bone"}`}>{p.t}</span>
              : <span key={i} className="text-bone/90">{p.t}</span>)}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5 text-[14px] text-smoke">
            <span>Ad, phone look, 9:16, 15 seconds</span>
            <span className="rounded-full bg-bone px-4 py-2 text-kohl">Make the ad</span>
          </div>
        </div>

        <dl className="mt-20 grid gap-x-12 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Your product, exactly", "Every frame is read back and checked against the label text you typed. Misspelled or covered labels are redrawn."],
            ["A real packshot", "The ad ends on your own product photo with your call to action, not a drawn copy."],
            ["Your logo, safely placed", "Inside the platform safe zone, clear of captions and buttons."],
            ["Every format", "9:16, 1:1 and 16:9 versions from one render, tagged as made with AI."],
          ].map(([t, b]) => (
            <div key={t} className="border-t border-line-strong pt-5">
              <dt className="text-[18px] text-bone">{t}</dt>
              <dd className="mt-2 text-[15px] leading-[1.55] text-smoke">{b}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/* ───────────────────────── Closing ───────────────────────── */

function Closing() {
  return (
    <footer id="waitlist" className="relative scroll-mt-10 overflow-hidden border-t border-line">
      <img src="/thaw/kf-3.jpg" alt="" className="absolute inset-0 h-full w-full object-cover opacity-40" />
      <div className="absolute inset-0 bg-gradient-to-b from-kohl via-kohl/60 to-kohl" />
      <div className="relative mx-auto max-w-[1440px] px-4 pb-10 pt-40 sm:px-[5vw] sm:pt-56">
        <h2 className="max-w-[12ch] font-serif text-[clamp(56px,9vw,160px)] leading-[0.88] tracking-[-0.025em]">Your film starts with a sentence.</h2>
        <p className="mt-6 max-w-[46ch] text-[17px] leading-[1.6] text-bone/75">farsight is in early access. Leave your email and we'll invite you as places open up.</p>
        <Waitlist />
        <div className="mt-40 flex flex-col gap-6 border-t border-line pt-8 text-[14px] text-smoke sm:flex-row sm:items-center sm:justify-between">
          <Lockup />
          <nav aria-label="Footer" className="flex gap-6">
            <a href="#making" className="hover:text-bone">How it works</a>
            <a href="#brands" className="hover:text-bone">For brands</a>
            <Link href="/help" className="hover:text-bone">Help</Link>
          </nav>
          <p>Films and ads made with AI are labelled as such.</p>
        </div>
      </div>
    </footer>
  );
}

/* ───────────────────────── Waitlist form ───────────────────────── */

const ROLES = [["brand", "A brand"], ["creator", "A creator"], ["filmmaker", "A filmmaker"]] as const;

function Waitlist() {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"brand" | "creator" | "filmmaker" | "other">("other");
  const [website, setWebsite] = useState(""); // honeypot
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [error, setError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("sending");
    setError("");
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/public/waitlist`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, role, website }) });
      if (res.ok) { setState("done"); return; }
      const body = (await res.json().catch(() => null)) as { message?: string; issues?: { message: string }[] } | null;
      setError(res.status === 429 ? (body?.message ?? "Too many sign-ups. Try again in a few minutes.") : body?.issues?.[0]?.message === "enter a valid email" ? "Enter a valid email address." : "Couldn't save your email. Try again.");
      setState("error");
    } catch {
      setError("Couldn't reach farsight. Check your connection and try again.");
      setState("error");
    }
  };

  if (state === "done") {
    return (
      <div role="status" className="mt-10 max-w-[560px] rounded-[18px] border border-line-strong bg-black/50 p-6 backdrop-blur-md">
        <p className="font-serif text-[32px] leading-none">You're on the list.</p>
        <p className="mt-3 text-[15px] text-bone/75">We'll email {email} when your invite is ready.</p>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="mt-10 max-w-[620px]" noValidate>
      <fieldset>
        <legend className="text-[15px] text-bone/75">I'm</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {ROLES.map(([v, label]) => (
            <button key={v} type="button" aria-pressed={role === v} onClick={() => setRole(role === v ? "other" : v)} className={`rounded-full border px-4 py-2 text-[15px] transition-colors ${role === v ? "border-transparent bg-bone text-kohl" : "border-line-strong text-bone hover:bg-white/[0.06]"}`}>{label}</button>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        <label className="sr-only" htmlFor="wl-email">Email</label>
        <input id="wl-email" type="email" required autoComplete="email" inputMode="email" placeholder="you@company.com" value={email} onChange={(e) => { setEmail(e.target.value); if (state === "error") setState("idle"); }} aria-invalid={state === "error"} aria-describedby={state === "error" ? "wl-error" : undefined} className="h-14 flex-1 rounded-full border border-line-strong bg-black/50 px-6 text-[17px] text-bone placeholder:text-smoke backdrop-blur-md focus:border-bone/60 focus:outline-none" />
        <input tabIndex={-1} autoComplete="off" aria-hidden name="website" value={website} onChange={(e) => setWebsite(e.target.value)} className="absolute left-[-9999px] h-px w-px opacity-0" />
        <button type="submit" disabled={state === "sending" || !email.trim()} className="h-14 rounded-full bg-[image:var(--eye)] px-7 text-[17px] font-medium text-kohl transition-transform hover:-translate-y-px disabled:opacity-60 disabled:hover:translate-y-0">{state === "sending" ? "Joining…" : "Join the waitlist"}</button>
      </div>
      {state === "error" && <p id="wl-error" role="alert" className="mt-3 text-[15px] text-[var(--bad)]">{error}</p>}
      <p className="mt-4 text-[13px] text-smoke">We only use your email to send your invite.</p>
    </form>
  );
}
