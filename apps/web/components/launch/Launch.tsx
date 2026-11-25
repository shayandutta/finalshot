"use client";
/* eslint-disable @next/next/no-img-element */
import { AnimatePresence, motion, useAnimationFrame, useMotionValue, useMotionValueEvent, useReducedMotion, useScroll, useSpring, useTransform, useVelocity, type MotionValue } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { Burst, BurstFill, BurstLockup } from "../brand/Burst";
import { GALLERY } from "./gallery";
import { STAGES, THAW_SHOTS, type ThawShot } from "./thaw";

/*
 * Light theme, orange on white. Contrast on white: ink #141210 (18:1), ink-2 #57534E (7.6:1), orange text #C2410C
 * (5.2:1). Buttons: orange #FF8A1F with ink text (8:1); white on that orange fails, so it isn't used.
 * Headlines and the wordmark: Outfit (var(--display)); body: Inter Tight.
 */
const EASE = [0.2, 0.7, 0.2, 1] as const;
const DISPLAY = "font-[family-name:var(--display)]";

/**
 * A muted looping video that plays only while `active` (reduced motion: the poster stays).
 * Mobile (iOS Safari, Android Chrome) only lets a page start a video that is muted and inline BEFORE play() is called.
 * React sets `muted` as a DOM property only, never as the HTML attribute, so the static export shipped <video> without
 * it and mobile browsers refused play() (the poster stayed). We set the property, defaultMuted and the attributes
 * ourselves before every play(), retry once the first frames load, and once more on the first touch (iOS Low Power
 * Mode refuses autoplay until the user interacts with the page).
 */
function Loop({ src, poster, active = true, className }: { src: string; poster?: string; active?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = true;
    v.defaultMuted = true;
    v.setAttribute("muted", "");
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    if (!active || reduced) { v.pause(); return; }
    let live = true;
    const play = () => { if (live && v.paused) v.play().catch(() => undefined); };
    play();
    v.addEventListener("loadeddata", play);
    document.addEventListener("touchstart", play, { passive: true });
    document.addEventListener("click", play);
    return () => {
      live = false;
      v.removeEventListener("loadeddata", play);
      document.removeEventListener("touchstart", play);
      document.removeEventListener("click", play);
    };
  }, [active, reduced]);
  return <video ref={ref} src={src} poster={poster} muted autoPlay={active && !reduced} loop playsInline preload="metadata" className={className} aria-hidden />;
}

export function Launch() {
  return (
    <main className="min-h-screen overflow-x-clip bg-white text-[#141210] [color-scheme:light]">
      <Nav />
      <Hero />
      <Making />
      <Gallery />
      <ProductShoot />
      <Closing />
    </main>
  );
}

/* ───────────────────────── Nav ───────────────────────── */

function Nav() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <nav aria-label="Main" className={`fixed inset-x-0 top-0 z-50 transition-[background,box-shadow] duration-300 ${scrolled ? "bg-white/80 shadow-[0_1px_0_#ECE7E0] backdrop-blur-xl" : ""}`}>
      <div className="mx-auto flex h-[72px] max-w-[1280px] items-center justify-between px-4 sm:px-8">
        <a href="#top" aria-label="finalshot, back to top" className="rounded-md"><BurstLockup /></a>
        <div className="flex items-center gap-1 sm:gap-2">
          {[["#making", "How it works"], ["#brands", "For brands"]].map(([h, l]) => (
            <a key={h} href={h} className="hidden rounded-full px-4 py-2 text-[16px] text-[#57534E] hover:text-[#141210] md:inline-block">{l}</a>
          ))}
          <a href="#waitlist" className="rounded-full bg-[#141210] px-5 py-2.5 text-[15px] font-medium text-white ring-4 ring-[#F4F1EC] transition-transform hover:-translate-y-px">Join waitlist</a>
        </div>
      </div>
    </nav>
  );
}

/* ───────────────────────── Hero ───────────────────────── */

/** Thin drafting lines around the headline's mark: cap and base lines across the page, the mark's edges, a measure. */
function Guides() {
  const l = "pointer-events-none absolute bg-[#141210]/[0.13]";
  return (
    <span aria-hidden className="absolute inset-0 -z-10">
      <span className={`${l} left-[-100vw] right-[-100vw] top-0 h-px`} />
      <span className={`${l} bottom-0 left-[-100vw] right-[-100vw] h-px`} />
      <span className={`${l} left-[-100vw] right-[-100vw] top-1/2 h-px opacity-60`} />
      <span className={`${l} -bottom-[0.45em] -top-[0.45em] left-0 w-px`} />
      <span className={`${l} -bottom-[0.45em] -top-[0.45em] right-0 w-px`} />
      <span className="absolute -bottom-[0.34em] left-0 right-0 flex items-center">
        <span className="h-[7px] w-px bg-[#C2410C]/60" />
        <span className="h-px flex-1 bg-[#C2410C]/40" />
        <span className="h-[7px] w-px bg-[#C2410C]/60" />
      </span>
    </span>
  );
}

function Hero() {
  const reduced = useReducedMotion();
  return (
    <header id="top" className="relative px-4 pb-24 pt-36 text-center sm:px-8 sm:pt-44">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[560px] bg-[radial-gradient(45%_60%_at_50%_0%,rgba(255,170,80,0.26),rgba(255,170,80,0)_70%)]" />
      <div className="relative mx-auto max-w-[1100px]">
        <a href="#waitlist" className="inline-flex items-center gap-2.5 rounded-full bg-[#F4F1EC] py-1.5 pl-4 pr-1.5 text-[15px] ring-1 ring-[#ECE7E0] transition-colors hover:bg-[#EFEAE3]">
          <span className="font-semibold">Now in private beta</span>
          <span className="text-[#57534E]">Get an invite</span>
          <span aria-hidden className="grid h-7 w-7 place-items-center rounded-full bg-white text-[13px] shadow-sm">↗</span>
        </a>
        <h1 className={`${DISPLAY} relative isolate mt-10 flex flex-wrap items-center justify-center gap-x-[0.24em] text-[clamp(52px,9vw,128px)] font-semibold leading-[0.95] tracking-[-0.035em]`}>
          <span>Write it.</span>
          <span className="relative inline-block h-[0.78em] w-[0.78em]">
            <Guides />
            <motion.span
              aria-hidden
              className="block h-full w-full"
              initial={reduced ? false : { scale: 0.3, rotate: -90, opacity: 0 }}
              animate={{ scale: 1, rotate: 0, opacity: 1 }}
              transition={{ duration: 1.1, ease: EASE, delay: 0.15 }}
            >
              <Burst className="h-full w-full" />
            </motion.span>
          </span>
          <span>Film it.</span>
        </h1>
        <p className="mx-auto mt-9 max-w-[34em] text-[clamp(18px,1.6vw,22px)] leading-[1.5] text-[#57534E]">
          finalshot turns a few written lines into a finished film. It plans every shot, keeps your people looking the same, and checks each frame before you see it.
        </p>
        <div className="mx-auto mt-10 max-w-[620px]">
          <Waitlist tone="light" />
        </div>
      </div>

      <ShotGrid />
    </header>
  );
}

/* ───────────────────────── Hero shot grid: tiles spawn one after another and fill the block ───────────────────────── */

const TILES: { src: string; poster: string; label: string; area: string; still?: boolean; pos?: string }[] = [
  // the approver's picks from the review sheet (2026-11-24); 1280 px clips with a 4% edge crop
  { src: "/launch/picks/U3.mp4", poster: "/launch/picks/U3.jpg", label: "The Red Umbrella", area: "col-span-2 aspect-video lg:aspect-auto lg:col-span-6" },
  { src: "/launch/picks/T4.mp4", poster: "/launch/picks/T4.jpg", label: "The Thaw", area: "col-span-2 aspect-video lg:aspect-auto lg:col-span-6" },
  { src: "/launch/picks/U5.mp4", poster: "/launch/picks/U5.jpg", label: "Petals in spring", area: "aspect-[4/3] lg:aspect-auto lg:col-span-4" },
  { src: "/launch/picks/DS2.mp4", poster: "/launch/picks/DS2.jpg", label: "Desert Sunset", area: "aspect-[4/3] lg:aspect-auto lg:col-span-4" },
  { src: "/launch/picks/R8.mp4", poster: "/launch/picks/R8.jpg", label: "Under the aurora", area: "col-span-2 aspect-video sm:col-span-1 sm:aspect-[4/3] lg:aspect-auto lg:col-span-4" },
];

/**
 * Each tile first lands as an orange block, then its shot wipes in from the centre over it and starts playing,
 * 180 ms after the one before, until the block is full. Once, when the grid comes into view.
 */
function ShotGrid() {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.25 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const on = shown || !!reduced;
  return (
    <div ref={ref} className="relative mx-auto mt-20 max-w-[1080px]">
      <div aria-hidden className="absolute -inset-x-10 -inset-y-8 rounded-[48px] bg-[radial-gradient(60%_60%_at_50%_50%,rgba(255,138,31,0.16),transparent_70%)] blur-2xl" />
      <div className="relative grid grid-cols-2 gap-2.5 sm:gap-3 lg:h-[min(520px,42vw)] lg:grid-cols-12 lg:grid-rows-2">
        {TILES.map((t, i) => (
          <motion.figure
            key={t.src}
            className={`relative overflow-hidden rounded-[18px] bg-[#FF8A1F] ${t.area}`}
            initial={reduced ? false : { scale: 0.6, opacity: 0, borderRadius: 60 }}
            animate={on ? { scale: 1, opacity: 1, borderRadius: 18 } : {}}
            transition={{ type: "spring", stiffness: 260, damping: 24, delay: i * 0.18 }}
          >
            <motion.div
              className="absolute inset-0"
              initial={reduced ? false : { clipPath: "inset(50% 50% 50% 50%)" }}
              animate={on ? { clipPath: "inset(0% 0% 0% 0%)" } : {}}
              transition={{ duration: 0.8, ease: EASE, delay: i * 0.18 + 0.3 }}
            >
              {t.still
                ? <motion.img src={t.src} alt="" className="h-full w-full object-cover" animate={reduced ? {} : { scale: [1, 1.08] }} transition={{ duration: 9, repeat: Infinity, repeatType: "reverse", ease: "linear" }} />
                : <Loop src={t.src} poster={t.poster} active={on} className={`h-full w-full object-cover ${t.pos ?? ""}`} />}
            </motion.div>
            <figcaption className="absolute bottom-2.5 left-2.5 rounded-full bg-white/90 px-2.5 py-1 text-[12px] text-[#141210] shadow-sm backdrop-blur-md sm:text-[13px]">{t.label}</figcaption>
          </motion.figure>
        ))}
      </div>
      <p className="mt-4 text-center text-[14px] text-[#57534E]">Shots made with finalshot, each from a few written lines.</p>
    </div>
  );
}

/* ───────────────────────── Waitlist ───────────────────────── */

type Role = "brand" | "creator" | "filmmaker" | "other";
const ROLES: [Role, string][] = [["brand", "Brand"], ["creator", "Creator"], ["filmmaker", "Filmmaker"]];

function Waitlist({ tone }: { tone: "light" | "dark" }) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("brand");
  const [website, setWebsite] = useState(""); // honeypot
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const dark = tone === "dark";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("sending");
    setError("");
    try {
      const res = await fetch(process.env.NEXT_PUBLIC_WAITLIST_URL || `${process.env.NEXT_PUBLIC_API_URL}/public/waitlist`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, role, website }) });
      if (res.ok) { setState("done"); return; }
      const body = (await res.json().catch(() => null)) as { message?: string; issues?: { message: string }[] } | null;
      setError(res.status === 429 ? (body?.message ?? "Too many sign-ups. Try again in a few minutes.") : body?.issues?.[0]?.message === "enter a valid email" ? "Enter a valid email address." : "Couldn't save your email. Try again.");
      setState("error");
    } catch {
      setError("Couldn't reach finalshot. Check your connection and try again.");
      setState("error");
    }
  };

  if (state === "done") {
    return (
      <div role="status" className={`rounded-[28px] p-6 text-left ${dark ? "bg-white/10 text-white backdrop-blur-md" : "bg-[#F4F1EC]"}`}>
        <p className={`${DISPLAY} text-[26px] font-semibold tracking-[-0.02em]`}>You're on the list.</p>
        <p className={`mt-2 text-[16px] ${dark ? "text-white/80" : "text-[#57534E]"}`}>We'll email {email} when your invite is ready.</p>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <div className={`flex items-center gap-2 rounded-full p-1.5 pl-6 ring-1 ${dark ? "bg-white/[0.12] ring-white/25 backdrop-blur-md focus-within:ring-white/60" : "bg-[#F4F1EC] ring-[#ECE7E0] focus-within:ring-[#C2410C]/50"}`}>
        <label className="sr-only" htmlFor={`${id}-email`}>Email</label>
        <input id={`${id}-email`} type="email" required autoComplete="email" inputMode="email" placeholder="you@company.com" value={email}
          onChange={(e) => { setEmail(e.target.value); if (state === "error") setState("idle"); }}
          aria-invalid={state === "error"} aria-describedby={state === "error" ? `${id}-err` : undefined}
          className={`composer-input h-12 min-w-0 flex-1 bg-transparent text-[17px] focus:outline-none ${dark ? "text-white placeholder:text-white/60" : "text-[#141210] placeholder:text-[#78716C]"}`} />
        <input tabIndex={-1} autoComplete="off" aria-hidden name="website" value={website} onChange={(e) => setWebsite(e.target.value)} className="absolute left-[-9999px] h-px w-px opacity-0" />
        <button type="submit" disabled={state === "sending"} className="h-12 shrink-0 rounded-full bg-[#FF8A1F] px-5 text-[16px] font-semibold text-[#141210] transition-[transform,background] hover:-translate-y-px hover:bg-[#FF9A3D] disabled:opacity-60 sm:px-7">
          {state === "sending" ? "Joining…" : "Join waitlist"}
        </button>
      </div>
      {state === "error" && <p id={`${id}-err`} role="alert" className={`mt-3 text-left text-[15px] ${dark ? "text-[#FFB4A8]" : "text-[#B3372B]"}`}>{error}</p>}
      <fieldset className={`mt-4 flex flex-wrap items-center gap-3 ${dark ? "" : "justify-center"}`}>
        <legend className="sr-only">I'm a</legend>
        <span aria-hidden className={`text-[15px] ${dark ? "text-white/80" : "text-[#57534E]"}`}>I'm a</span>
        <div className={`inline-flex rounded-full p-1 ${dark ? "bg-white/10" : "bg-[#F4F1EC]"}`}>
          {ROLES.map(([v, label]) => (
            <button key={v} type="button" aria-pressed={role === v} onClick={() => setRole(v)}
              className={`rounded-full px-4 py-1.5 text-[15px] transition-colors ${role === v ? "bg-white text-[#141210] shadow-sm" : dark ? "text-white/80 hover:text-white" : "text-[#57534E] hover:text-[#141210]"}`}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
    </form>
  );
}

/* ───────────────────────── How a film gets made: pinned; the mark fills step by step ───────────────────────── */

function Making() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const [stage, setStage] = useState(0);
  useMotionValueEvent(scrollYProgress, "change", (p) => setStage(Math.min(STAGES.length - 1, Math.max(0, Math.floor(p * STAGES.length)))));
  const go = (i: number) => {
    const el = ref.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    const span = el.offsetHeight - window.innerHeight;
    window.scrollTo({ top: top + span * ((i + 0.5) / STAGES.length), behavior: "smooth" });
  };

  return (
    <section id="making" ref={ref} aria-label="How a film gets made" className="relative" style={{ height: `${STAGES.length * 100 + 40}svh` }}>
      <div className="sticky top-0 h-[100svh] overflow-hidden bg-[radial-gradient(70%_60%_at_90%_100%,rgba(255,138,31,0.20),transparent_70%),radial-gradient(50%_45%_at_0%_10%,rgba(255,190,110,0.14),transparent_70%),#FBF9F6]">
        <div className="mx-auto flex h-full max-w-[1280px] flex-col px-4 pb-6 pt-24 sm:px-8 sm:pb-8 sm:pt-28">
          <div className="flex items-baseline justify-between gap-4 pr-6 sm:pr-10">
            <h2 className={`${DISPLAY} text-[clamp(28px,3vw,46px)] font-semibold leading-[1.05] tracking-[-0.03em]`}>How a film gets made</h2>
            <p className="whitespace-nowrap text-[15px] tabular-nums text-[#57534E]">Step {stage + 1} of {STAGES.length}</p>
          </div>

          <div className="flex min-h-0 flex-1 items-center pr-6 sm:pr-10">
            <div className="grid w-full gap-4 lg:grid-cols-3 lg:gap-5">
              {THAW_SHOTS.map((s, i) => <Lane key={s.n} shot={s} lane={i} stage={stage} className={i > 0 ? "hidden lg:block" : ""} />)}
            </div>
          </div>

          {/* the mark builds itself as the film does, and narrates */}
          <div className="flex items-center justify-center gap-4 pr-6 sm:gap-6 sm:pr-10" aria-live="polite">
            <BurstFill progress={scrollYProgress} className="h-[76px] w-[76px] shrink-0 sm:h-[112px] sm:w-[112px]" />
            <div className="relative min-h-[64px] w-full max-w-[760px] rounded-[22px] bg-white px-5 py-3.5 shadow-[0_12px_40px_-12px_rgba(60,30,0,0.25)] ring-1 ring-black/5 sm:px-6 sm:py-4">
              <AnimatePresence mode="wait" initial={false}>
                <motion.p key={stage} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.35, ease: EASE }} className="text-[16px] leading-[1.5] sm:text-[18px]">
                  <span className="font-semibold">{STAGES[stage]!.title}.</span> <span className="text-[#57534E]">{STAGES[stage]!.body}</span>
                </motion.p>
              </AnimatePresence>
            </div>
          </div>
        </div>

        {/* vertical step rail */}
        <nav aria-label="Steps" className="absolute right-3 top-1/2 flex -translate-y-1/2 flex-col items-center gap-2.5 sm:right-6">
          {STAGES.map((s, i) => (
            <button key={s.title} onClick={() => go(i)} aria-label={`Step ${i + 1}: ${s.title}`} aria-current={i === stage ? "step" : undefined} className="grid h-7 w-5 place-items-center rounded-full">
              <motion.span layout transition={{ type: "spring", stiffness: 420, damping: 32 }} className={`block w-[6px] rounded-full ${i === stage ? "h-7 bg-[#141210]" : i < stage ? "h-[6px] bg-[#C2410C]" : "h-[6px] bg-[#141210]/25"}`} />
            </button>
          ))}
        </nav>
      </div>
    </section>
  );
}

/** One shot's card. On every step change the new layer arrives lane by lane (0, 140, 280 ms), then its details. */
function Lane({ shot, lane, stage, className = "" }: { shot: ThawShot; lane: number; stage: number; className?: string }) {
  const reduced = useReducedMotion();
  const d = lane * 0.14;
  const enter = reduced ? { initial: false as const } : { initial: { opacity: 0, y: 26, scale: 0.97, filter: "blur(10px)" } };
  const caption = ["As written", `${shot.size}, ${shot.lens}`, `${shot.cast.map((c) => c.name).join(" and ")} at the ${shot.place.name.toLowerCase()}`, shot.action, `${shot.seconds} seconds of film`][stage];

  return (
    <figure className={className}>
      <div className="mb-2 flex items-baseline justify-between text-[14px] text-[#57534E]">
        <span>Shot {shot.n}</span>
        <span className="tabular-nums">{shot.seconds} s</span>
      </div>
      <div className="relative aspect-[4/3] max-h-[44svh] w-full overflow-hidden rounded-[20px] bg-white shadow-[0_18px_50px_-20px_rgba(60,30,0,0.35)] ring-1 ring-black/5">
        <AnimatePresence initial={false}>
          <motion.div
            key={stage}
            className="absolute inset-0"
            {...enter}
            animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, transition: { duration: 0.25 } }}
            transition={{ duration: 0.7, ease: EASE, delay: d }}
          >
            {stage === 0 && (
              <div className="flex h-full flex-col justify-center bg-[#FFFCF8] p-[7%]">
                <p className="text-[12px] tracking-[0.02em] text-[#C2410C]">{shot.slug}</p>
                <p className="mt-2 font-serif text-[clamp(16px,1.45vw,23px)] leading-[1.3] text-[#141210]">{shot.written}</p>
              </div>
            )}
            {stage === 1 && (
              <div className="flex h-full flex-col justify-between bg-white p-[7%]">
                <p className={`${DISPLAY} whitespace-nowrap text-[clamp(48px,5.4vw,88px)] font-semibold leading-none tracking-[-0.04em]`}>{shot.lens}</p>
                <dl className="grid gap-y-2 text-[clamp(13px,1vw,15px)]">
                  {[["Size", shot.size], ["Camera", shot.camera], ["Length", `${shot.seconds} s`]].map(([k, v], j) => (
                    <motion.div key={k} initial={reduced ? false : { opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: d + 0.35 + j * 0.1, duration: 0.4 }} className="grid grid-cols-[72px_1fr] border-t border-[#ECE7E0] pt-2">
                      <dt className="text-[#57534E]">{k}</dt><dd>{v}</dd>
                    </motion.div>
                  ))}
                </dl>
              </div>
            )}
            {stage === 2 && (
              <div className="relative h-full">
                <img src={shot.place.src} alt="" className="h-full w-full object-cover" />
                <div className="absolute inset-0 bg-gradient-to-t from-black/55 to-transparent" />
                <div className="absolute bottom-[6%] right-[5%] flex gap-2">
                  {shot.cast.map((c, j) => (
                    <motion.div key={c.name} initial={reduced ? false : { opacity: 0, y: 30, rotate: j ? 6 : -6 }} animate={{ opacity: 1, y: 0, rotate: 0 }} transition={{ delay: d + 0.35 + j * 0.12, type: "spring", stiffness: 260, damping: 22 }} className="overflow-hidden rounded-xl bg-[#e9e8e4] shadow-lg ring-2 ring-white">
                      <img src={c.src} alt={`${c.name}, cast sheet`} className="h-[clamp(90px,12vw,170px)] w-auto" />
                    </motion.div>
                  ))}
                </div>
                <p className="absolute bottom-[7%] left-[5%] text-[14px] font-medium text-white">{shot.place.name}</p>
              </div>
            )}
            {stage === 3 && (
              <div className="relative h-full">
                <img src={shot.keyframe} alt={`First frame of shot ${shot.n}`} className="h-full w-full object-cover" />
                <ul className="absolute bottom-[6%] left-[5%] flex flex-wrap gap-1.5 text-[13px]">
                  {(shot.cast.length > 1 ? ["Same faces", "Same coat", "Right place"] : ["Same face", "Same coat", "Right place"]).map((c, j) => (
                    <motion.li key={c} initial={reduced ? false : { opacity: 0, scale: 0.8 }} animate={reduced ? { opacity: 1 } : { opacity: [0, 1, 1, 0], scale: [0.8, 1, 1, 0.96] }} transition={{ delay: d + 0.45 + j * 0.15, duration: 3.2, times: [0, 0.12, 0.8, 1], ease: "easeOut" }} className="flex items-center gap-1.5 rounded-full bg-white/90 px-2.5 py-1 text-[#141210] shadow-sm backdrop-blur-md">
                      <svg aria-hidden width="10" height="10" viewBox="0 0 10 10"><path d="M1.5 5.2 4 7.5 8.5 2.5" fill="none" stroke="#17784A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      {c}
                    </motion.li>
                  ))}
                </ul>
              </div>
            )}
            {stage === 4 && <Loop src={shot.clip} poster={shot.keyframe} className="h-full w-full object-cover" />}
          </motion.div>
        </AnimatePresence>
      </div>
      <figcaption className="mt-2 min-h-[2.7em] text-[15px] leading-[1.35] text-[#57534E]">{caption}</figcaption>
    </figure>
  );
}

/* ───────────────────────── Gallery: two endless rows, scroll speeds them up ───────────────────────── */

const SCENERY: RingItem[] = [
  // approver's picks from the image review (2026-11-25): ST13, ST14, ST15, ST18, ST24
  { src: "/launch/scn-1.jpg", look: "Teal and orange, misty lake", pos: "72% 50%" },
  { src: "/launch/scn-2.jpg", look: "Soft overcast morning", pos: "30% 50%" },
  { src: "/launch/scn-3.jpg", look: "Blue hour by the truck", pos: "55% 50%" },
  { src: "/launch/scn-4.jpg", look: "Sunrise over the lake", pos: "76% 50%" },
  { src: "/launch/scn-5.jpg", look: "Lakeside dawn, full face detail", pos: "35% 50%" },
];

function Gallery() {
  const ads = GALLERY.find((g) => g.id === "ads")!.items;
  // one close-up, one scene, in turn
  const mixed: RingItem[] = [];
  const n = Math.min(ads.length, SCENERY.length); // equal counts, strictly alternating
  for (let i = 0; i < n; i++) mixed.push(ads[i]!, SCENERY[i]!);
  return (
    <section id="gallery" aria-labelledby="gallery-h" className="overflow-hidden pb-20 pt-28 sm:pt-36">
      <div className="mx-auto max-w-[760px] px-4 text-center">
        <h2 id="gallery-h" className={`${DISPLAY} text-[clamp(40px,5.5vw,80px)] font-semibold leading-[1] tracking-[-0.035em]`}>Made with finalshot</h2>
        <p className="mx-auto mt-4 max-w-[46ch] text-[18px] leading-[1.5] text-[#57534E]">Close-ups and wide scenes from our test shoots, the same face and product in every one. Each names the look it was made with. Drag to turn.</p>
      </div>
      <div className="mt-6"><Ring items={mixed} /></div>
    </section>
  );
}

/* ───────────────────────── Ring: prints on a curve that always face you ───────────────────────── */

const GAP = 24;
type RingItem = { src: string; look: string; wide?: boolean; pos?: string };

/**
 * One print on the curve. Prints sit on a track (each takes its own width plus a gap) that scrolls by `offset`.
 * A print's place t = (its track centre - offset) / R; screen x = R(t + 0.15t^3), scale 1 + 0.45t^2, so the gaps stay
 * even while prints further out grow. Prints never skew more than a few degrees: faces keep their proportions.
 */
function RingCard({ it, centre, total, offset, R, h }: { it: RingItem; centre: number; total: number; offset: MotionValue<number>; R: number; h: number }) {
  const w = it.wide ? h * 1.5 : h * (9 / 16);
  const t = useTransform(offset, (o) => ((((centre - o) % total) + total * 1.5) % total - total / 2) / R);
  const x = useTransform(t, (v) => R * (v + 0.07 * v * v * v));
  const scale = useTransform(t, (v) => 1 + 0.22 * v * v);
  const rotateY = useTransform(t, (v) => -Math.sign(v) * Math.min(10, Math.abs(v) * 9));
  const opacity = useTransform(t, (v) => (Math.abs(v) > 2.6 ? 0 : Math.abs(v) > 2.3 ? (2.6 - Math.abs(v)) / 0.3 : 1)); // fades in well off-screen, so the edges never sit empty
  const zIndex = useTransform(t, (v) => Math.round(Math.abs(v) * 100));
  return (
    <motion.figure
      className="absolute left-1/2 top-1/2 overflow-hidden rounded-[20px] bg-[#141210] shadow-[0_24px_50px_-24px_rgba(0,0,0,0.55)]"
      style={{ width: w, height: h, marginLeft: -w / 2, marginTop: -h / 2, x, scale, rotateY, opacity, zIndex }}
    >
      <img src={it.src} alt={it.look} draggable={false} decoding="async" className="h-full w-full object-cover" style={{ objectPosition: it.pos ?? "50% 50%" }} />
      <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-3 pb-3 pt-10 text-[13px] leading-[1.3] text-white">{it.look}</figcaption>
    </motion.figure>
  );
}

/** Close-ups and wide scenes on one curve that turns on its own, faster while you scroll; drag to turn. Reduced motion: still. */
function Ring({ items }: { items: RingItem[] }) {
  const reduced = useReducedMotion();
  const [h, setH] = useState(360);
  useEffect(() => {
    const on = () => setH(Math.max(220, Math.min(380, window.innerWidth * 0.25)));
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const centres: number[] = [];
  let acc = 0;
  for (const it of items) { const w = it.wide ? h * 1.5 : h * (9 / 16); centres.push(acc + w / 2); acc += w + GAP; }
  const total = acc;
  const R = h * 1.1;

  const offset = useMotionValue(0);
  const { scrollY } = useScroll();
  const vel = useSpring(useVelocity(scrollY), { damping: 50, stiffness: 300 });
  const drag = useRef<{ x: number; o: number } | null>(null);
  useAnimationFrame((_, delta) => {
    if (reduced || drag.current) return;
    const boost = Math.min(6, Math.abs(vel.get()) / 500);
    offset.set(offset.get() + (delta / 1000) * 55 * (1 + boost));
  });

  return (
    <div
      className="relative cursor-grab touch-pan-y select-none overflow-hidden active:cursor-grabbing"
      style={{ height: h * 1.7, perspective: "2400px" }}
      onPointerDown={(e) => { drag.current = { x: e.clientX, o: offset.get() }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (drag.current) offset.set(drag.current.o - (e.clientX - drag.current.x)); }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
    >
      {items.map((it, i) => <RingCard key={`${it.src}-${i}`} it={it} centre={centres[i]!} total={total} offset={offset} R={R} h={h} />)}
    </div>
  );
}

/* ───────────────────────── Product shoot ───────────────────────── */

/** A fanned deck of frames: the front one is fully visible; click any card to bring it forward; it shuffles every 3 s. */
function Fan({ srcs }: { srcs: string[] }) {
  const reduced = useReducedMotion();
  const [front, setFront] = useState(0);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    if (reduced || hover) return;
    const t = setInterval(() => setFront((f) => (f + 1) % srcs.length), 3000);
    return () => clearInterval(t);
  }, [reduced, hover, srcs.length]);
  const n = srcs.length;
  return (
    <div className="relative h-full" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {srcs.map((src, i) => {
        const rel = (i - front + n) % n; // 0 = front
        const side = rel === 0 ? 0 : rel % 2 ? 1 : -1;
        const depth = Math.ceil(rel / 2);
        return (
          <motion.button
            key={src}
            type="button"
            onClick={() => setFront(i)}
            aria-label={rel === 0 ? "Front frame" : "Bring this frame to the front"}
            className="absolute left-1/2 top-1/2 h-[84%] overflow-hidden rounded-xl shadow-lg ring-2 ring-white"
            style={{ aspectRatio: "9 / 16", zIndex: 10 - rel }}
            animate={{ x: `calc(-50% + ${side * depth * 24}%)`, y: "-50%", rotate: side * depth * 7, scale: 1 - depth * 0.06 }}
            transition={{ type: "spring", stiffness: 260, damping: 26 }}
          >
            <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />
          </motion.button>
        );
      })}
    </div>
  );
}



/**
 * A note that floats in over a picture, stays ~2 s and fades, every `every` seconds while the picture is in view,
 * so it never sits on the details for long. Reduced motion: not shown (the text under the picture says the same).
 */
function Blink({ children, className = "", every = 6 }: { children: React.ReactNode; className?: string; every?: number }) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || reduced) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    let i: ReturnType<typeof setInterval> | undefined;
    const pulse = () => { setOn(true); t = setTimeout(() => setOn(false), 2200); };
    const io = new IntersectionObserver(([e]) => {
      clearInterval(i); clearTimeout(t); setOn(false);
      if (e?.isIntersecting) { t = setTimeout(pulse, 700); i = setInterval(pulse, every * 1000); }
    }, { threshold: 0.5 });
    io.observe(el);
    return () => { io.disconnect(); clearInterval(i); clearTimeout(t); };
  }, [every, reduced]);
  return (
    <div ref={ref} className={`pointer-events-none ${className}`} aria-hidden>
      <AnimatePresence>
        {on && <motion.div initial={{ opacity: 0, y: 10, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -8 }} transition={{ type: "spring", stiffness: 380, damping: 26 }}>{children}</motion.div>}
      </AnimatePresence>
    </div>
  );
}



const PROMPT: { t: string; chip?: "actor" | "product" }[] = [
  { t: "@ava", chip: "actor" },
  { t: " holds a cold " },
  { t: "@northfield", chip: "product" },
  { t: " at her kitchen counter and takes a first sip. End on the can. Call to action: Try it today." },
];

/** The library the prompt reads from: what each @handle is, sliding in one card at a time. */
function LibraryPanel() {
  const reduced = useReducedMotion();
  const items = [
    { handle: "@ava", kind: "Actor", src: "/launch/ad-7.jpg", pos: "50% 22%", note: "Consent confirmed", tone: "bg-[#FFEBD6] text-[#9A3412]" },
    { handle: "@northfield", kind: "Product", src: "/launch/product.jpg", pos: "50% 50%", note: "Label: NORTHFIELD COLD BREW OAT LATTE", tone: "bg-[#E7F0E9] text-[#1F5131]" },
    { handle: "@kitchen", kind: "Place", src: "/launch/ad-6.jpg", pos: "15% 30%", note: "Every shot is set here", tone: "bg-[#F4F1EC] text-[#57534E]" },
  ];
  return (
    <div className="flex h-full flex-col rounded-[24px] bg-white p-4 shadow-[0_18px_50px_-24px_rgba(60,30,0,0.3)] ring-1 ring-black/5 sm:p-5">
      <p className="px-1 pb-3 text-[14px] text-[#57534E]">Your library</p>
      <ul className="flex flex-1 flex-col gap-2.5">
        {items.map((it, i) => (
          <motion.li key={it.handle}
            initial={reduced ? false : { opacity: 0, x: 40 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ type: "spring", stiffness: 220, damping: 24, delay: i * 0.15 }}
            className="flex flex-1 items-center gap-4 rounded-2xl bg-[#FBF9F6] p-2.5 pr-4 ring-1 ring-[#ECE7E0]">
            <img src={it.src} alt="" className="h-20 w-20 shrink-0 rounded-xl object-cover" style={{ objectPosition: it.pos }} />
            <div className="min-w-0">
              <p className="flex items-center gap-2"><span className={`rounded-md px-1.5 text-[15px] font-medium ${it.tone}`}>{it.handle}</span><span className="text-[13px] text-[#57534E]">{it.kind}</span></p>
              <p className="mt-1 truncate text-[13px] text-[#57534E]">{it.note}</p>
            </div>
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

function ProductShoot() {
  const steps = [
    {
      title: "Your product photo",
      body: "One clear photo. Its shape and colours are kept in every shot.",
      visual: <div className="grid h-full place-items-center bg-[#F1F0EE]"><img src="/launch/product.jpg" alt="The NORTHFIELD can: sage green with a cream label" className="h-[88%] w-auto object-contain" /></div>,
    },
    {
      title: "Its exact label",
      body: "Type what's printed on it. Every frame is checked against this text.",
      visual: (
        <div className="flex h-full flex-col justify-center gap-2 bg-[#FFFCF8] p-5">
          <p className="text-[13px] text-[#57534E]">Label text</p>
          <p className="rounded-xl bg-white px-3 py-2.5 text-[15px] font-semibold tracking-[0.02em] ring-1 ring-[#ECE7E0]">NORTHFIELD COLD BREW OAT LATTE</p>
        </div>
      ),
    },
    {
      bare: true,
      title: "Shots with your product",
      body: "Real-looking people, your product in use, in the look you pick.",
      visual: (
        <Fan srcs={["/launch/ad-3.jpg", "/launch/ad-7.jpg", "/launch/ad-2.jpg"]} />
      ),
    },
    {
      title: "Every label read back",
      body: "A label that's covered or misspelled is caught, and the frame is redrawn.",
      visual: (
        <div className="relative h-full bg-[#141210]">
          <img src="/launch/ad-caught.jpg" alt="A frame where her fingers cover part of the NORTHFIELD label" className="h-full w-full object-cover" />
          <Blink className="absolute left-1/2 top-3 -translate-x-1/2">
            <span className="whitespace-nowrap rounded-full bg-white px-3 py-1.5 text-[13px] shadow-lg"><span className="font-semibold text-[#B3372B]">Caught:</span> label covered. Redrawn.</span>
          </Blink>
        </div>
      ),
    },
    {
      title: "Packshot and every format",
      body: "Ends on your real product photo and your call to action. 9:16, 1:1 and 16:9.",
      visual: (
        <div className="relative grid h-full place-items-center bg-[#ECEBE8]">
          <Loop src="/launch/packshot.mp4" poster="/launch/packshot.jpg" className="h-full w-auto" />
        </div>
      ),
    },
  ];

  return (
    <section id="brands" aria-labelledby="brands-h" className="bg-[#FBF9F6]">
      <div className="mx-auto max-w-[1280px] px-4 py-28 sm:px-8 sm:py-36">
        <div className="grid items-stretch gap-12 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:gap-16">
          <div>
          <h2 id="brands-h" className={`${DISPLAY} max-w-[18ch] text-[clamp(40px,5vw,72px)] font-semibold leading-[1] tracking-[-0.035em]`}>A product shoot, start to finish</h2>
          <p className="mt-4 max-w-[52ch] text-[18px] leading-[1.5] text-[#57534E]">Save your people, products and logo once in your library, then type @ to use them. Real people need their consent, which you confirm when you add them.</p>

          <div className="mt-10 max-w-[820px] rounded-[24px] bg-white p-5 shadow-[0_18px_50px_-24px_rgba(60,30,0,0.3)] ring-1 ring-black/5 sm:p-6">
            <p className="text-[18px] leading-[1.7] sm:text-[21px]">
              {PROMPT.map((p, i) => p.chip
                ? <span key={i} className={`mx-0.5 inline-block rounded-md px-1.5 font-medium leading-[1.35] ${p.chip === "actor" ? "bg-[#FFEBD6] text-[#9A3412]" : "bg-[#E7F0E9] text-[#1F5131]"}`}>{p.t}</span>
                : <span key={i}>{p.t}</span>)}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#ECE7E0] pt-4 text-[14px] text-[#57534E]">
              <span>Ad, phone look, 9:16, 15 seconds</span>
              <a href="#waitlist" className="rounded-full bg-[#141210] px-4 py-2 text-white transition-transform hover:-translate-y-px">Make the ad</a>
            </div>
          </div>
          </div>
          <LibraryPanel />
        </div>

        <ol className="-mx-4 mt-14 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-4 lg:mx-0 lg:grid lg:grid-cols-5 lg:overflow-visible lg:px-0">
          {steps.map((s, i) => (
            <li key={s.title} className="w-[76vw] max-w-[300px] shrink-0 snap-start lg:w-auto lg:max-w-none">
              <div className={`aspect-[4/5] ${"bare" in s && s.bare ? "" : "overflow-hidden rounded-[20px] ring-1 ring-black/5"}`}>{s.visual}</div>
              <p className="mt-4 flex gap-2 text-[17px] font-semibold tracking-[-0.01em]"><span className="tabular-nums text-[#C2410C]">{i + 1}</span>{s.title}</p>
              <p className="mt-1.5 text-[15px] leading-[1.5] text-[#57534E]">{s.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/* ───────────────────────── Closing: the rider turns to dust (Veo take B from 3.0 s, approver's pick) ───────────────────────── */

function Closing() {
  return (
    <footer>
      <section id="waitlist" aria-labelledby="waitlist-h" className="relative min-h-[100svh] overflow-hidden bg-[#2a1a10] text-white">
        <Loop src="/launch/footer-dust.mp4" poster="/launch/footer-dust.jpg" className="absolute inset-0 h-full w-full object-cover" />
        <div aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(20,10,4,0.62)_0%,rgba(20,10,4,0.25)_55%,rgba(20,10,4,0)_80%),linear-gradient(to_top,rgba(20,10,4,0.55),transparent_45%)]" />
        <div className="relative mx-auto flex min-h-[100svh] max-w-[1280px] flex-col justify-center px-4 pb-44 pt-28 sm:px-8 sm:pb-36">
          <h2 id="waitlist-h" className={`${DISPLAY} max-w-[11ch] text-[clamp(48px,7vw,112px)] font-semibold leading-[0.95] tracking-[-0.035em]`}>Your film starts with a sentence.</h2>
          <p className="mt-6 max-w-[40ch] text-[19px] leading-[1.5] text-white/85">finalshot is in private beta. Leave your email and we'll invite you as places open up.</p>
          <div className="mt-10 max-w-[560px]"><Waitlist tone="dark" /></div>
        </div>
        <div className="absolute inset-x-0 bottom-0">
          <div className="mx-auto flex max-w-[1280px] flex-col gap-5 border-t border-white/15 px-4 py-7 text-[15px] text-white/80 sm:flex-row sm:items-center sm:justify-between sm:px-8">
            <BurstLockup className="text-white" />
            <nav aria-label="Footer" className="flex gap-6">
              <a href="#making" className="hover:text-white">How it works</a>
              <a href="#brands" className="hover:text-white">For brands</a>
            </nav>
            <p>Films and ads made with finalshot are labelled as made with AI.</p>
          </div>
        </div>
      </section>
    </footer>
  );
}
