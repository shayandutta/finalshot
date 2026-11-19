import type { ShotList } from "@frameloop/shared";
import type { ReactNode } from "react";
import { Sidebar } from "./Sidebar";
import { Starfield } from "./Starfield";
import { Toolbar } from "./Toolbar";

/** Shared app shell: sidebar + main area (black with starfield) + floating toolbar. */
export function AppShell({ children, toolbar = true, stars = true, plan }: { children: ReactNode; toolbar?: boolean; stars?: boolean; plan?: ShotList | null }) {
  return (
    <div className="flex h-screen overflow-hidden bg-black text-[#EDEDED]">
      <Sidebar />
      <main className="relative min-w-0 flex-1 overflow-hidden bg-black">
        {stars && <Starfield plan={plan} />}
        {toolbar && <Toolbar />}
        <div className="relative h-full">{children}</div>
      </main>
    </div>
  );
}
