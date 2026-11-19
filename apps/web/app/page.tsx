import { SECTION_TYPES, type LandingDoc } from "@frameloop/shared";
import { LandingView } from "@/components/landing/LandingView";
import { landing } from "@/content/landing";

// read published CMS content on every request, so Publish is visible immediately
export const dynamic = "force-dynamic";

const fallback: LandingDoc = { ...landing, order: [...SECTION_TYPES] };

/** Published CMS content if there is any, otherwise the built-in copy (content/landing.ts). */
async function load(): Promise<LandingDoc> {
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/public/pages/home`, { cache: "no-store" });
    if (res.ok) return { ...fallback, ...((await res.json()) as LandingDoc) };
  } catch {
    /* API down: show the built-in copy */
  }
  return fallback;
}

export default async function Home() {
  return <LandingView doc={await load()} />;
}
