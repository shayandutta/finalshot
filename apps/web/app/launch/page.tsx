import type { Metadata } from "next";
import { Launch } from "@/components/launch/Launch";

export const metadata: Metadata = {
  title: "finalshot: write the scene, get the film",
  description: "finalshot plans every shot, casts your people, draws and checks each frame, then films it. Films and ads with your own faces and products.",
};

/** The new landing page, for review at /launch before it replaces the home page. */
export default function LaunchPage() {
  return <Launch />;
}
