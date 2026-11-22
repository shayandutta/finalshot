import { AppShell } from "@/components/shell/AppShell";

/** Help, tutorials, and the settings notes the specs require (privacy + model licences). */
export default function Help() {
  const h = "mt-10 font-serif text-[30px] font-normal leading-tight";
  return (
    <AppShell>
      <div className="h-full overflow-y-auto"><div className="mx-auto max-w-[760px] px-4 pb-24 pt-10 text-[15px] leading-relaxed text-bone/80 sm:pt-24">
        <h1 className="font-serif text-[clamp(40px,5vw,56px)] font-normal leading-[1.05] tracking-[-0.01em] text-bone">Help</h1>
        <h2 id="tutorials" className={`${h} text-bone`}>Make a film in four steps</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5">
          <li>Open <b>Quick Start</b>, describe your film, pick an aspect ratio and length, tick “fictional”, press send.</li>
          <li>Watch the agent plan it, then review the plan card: open the shot list, edit any shot, or ask for changes in chat.</li>
          <li><b>Approve & generate</b>: images, then shot videos, are generated; every shot gets a continuity check.</li>
          <li>Fix drifted shots if any are red, then watch or download the assembled film. Open Canvas to change anything.</li>
        </ol>
        <h2 id="settings" className={`${h} text-bone`}>Settings & notes</h2>
        <p className="mt-3">The free Gemini tier may use prompts to improve Google's products, so only use fictional content. Reference images must show fictional subjects.</p>
        <p className="mt-3">Model licences: Wan 2.2 (Apache 2.0); FLUX.2 [klein] via Cloudflare (Black Forest Labs terms); Seedance via fal and gpt-image-2 via OpenAI under their providers' terms.</p>
      </div></div>
    </AppShell>
  );
}
