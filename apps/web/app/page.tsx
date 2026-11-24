import type { Metadata } from "next";
import { Launch } from "@/components/launch/Launch";

export const metadata: Metadata = {
  title: "finalshot: write the scene, get the film",
  description: "finalshot plans every shot, casts your people, draws and checks each frame, then films it. Films and ads with your own faces and products.",
};

/**
 * Home = the finalshot landing (same page as /launch and the public site). The previous CMS-driven landing
 * (components/landing/LandingView, content/landing.ts) is kept for the admin CMS preview; restore it from git
 * (commit before this one) if the CMS home page is wanted again.
 */
export default function Home() {
  return <Launch />;
}
