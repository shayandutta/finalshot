import type { LandingDoc, SectionType } from "@frameloop/shared";
import type { ReactNode } from "react";
import { Closing } from "./Closing";
import { Hero } from "./Hero";
import { LivePipeline } from "./LivePipeline";
import { Nav } from "./Nav";
import { Rotator } from "./Rotator";
import { Showcase } from "./Showcase";
import { Steps } from "./Steps";
import { ThreeWays } from "./ThreeWays";
import { Xray } from "./Xray";

/** Renders a landing document in the editor's chosen order. Used by the public page and the admin preview. */
export function LandingView({ doc }: { doc: LandingDoc }) {
  const render: Record<SectionType, () => ReactNode> = {
    nav: () => <Nav nav={doc.nav} />,
    hero: () => <Hero hero={doc.hero} />,
    rotator: () => <Rotator rotator={doc.rotator} quote={doc.quote} />,
    quote: () => null, // rendered together with the rotator
    threeWays: () => <ThreeWays data={doc.threeWays} />,
    showcase: () => <Showcase data={doc.showcase} />,
    steps: () => <Steps data={doc.steps} />,
    live: () => <LivePipeline data={doc.live} />,
    xray: () => <Xray data={doc.xray} />,
    closing: () => <Closing data={doc.closing} footer={doc.footer} wordmark={doc.nav.wordmark} />,
    footer: () => null, // rendered by the closing section
  };
  return <main className="overflow-x-clip">{doc.order.map((t) => <div key={t} className="contents">{render[t]()}</div>)}</main>;
}
