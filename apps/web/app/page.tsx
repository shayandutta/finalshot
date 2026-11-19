import { Closing } from "@/components/landing/Closing";
import { Hero } from "@/components/landing/Hero";
import { LivePipeline } from "@/components/landing/LivePipeline";
import { Nav } from "@/components/landing/Nav";
import { Rotator } from "@/components/landing/Rotator";
import { Showcase } from "@/components/landing/Showcase";
import { Steps } from "@/components/landing/Steps";
import { ThreeWays } from "@/components/landing/ThreeWays";
import { Xray } from "@/components/landing/Xray";
import { landing } from "@/content/landing";

/** Public landing page (VISUAL_PASS §3). All copy + media slots come from content/landing.ts (CMS later). */
export default function Landing() {
  return (
    <main className="overflow-x-clip scroll-smooth">
      <Nav nav={landing.nav} />
      <Hero hero={landing.hero} />
      <Rotator rotator={landing.rotator} quote={landing.quote} />
      <ThreeWays data={landing.threeWays} />
      <Showcase data={landing.showcase} />
      <Steps data={landing.steps} />
      <LivePipeline data={landing.live} />
      <Xray data={landing.xray} />
      <Closing data={landing.closing} footer={landing.footer} wordmark={landing.nav.wordmark} />
    </main>
  );
}
