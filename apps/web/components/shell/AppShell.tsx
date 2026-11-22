import type { ShotList } from "@frameloop/shared";
import type { ReactNode } from "react";
import { Sidebar } from "./Sidebar";
import { Starfield } from "./Starfield";
import { Toolbar } from "./Toolbar";

/**
 * Shared app shell: sidebar + main area (kohl, a faint starfield behind everything).
 * The toolbar (credits, tutorials, New) is its OWN row at the top of the main area,
 * so it never sits on top of content; the page scrolls in the area below it.
 */
export function AppShell({ children, toolbar = true, stars = true, plan }: { children: ReactNode; toolbar?: boolean; stars?: boolean; plan?: ShotList | null }) {
  return (
    <div className="relative flex h-screen overflow-hidden bg-kohl text-bone">
      <Sidebar />
      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-kohl">
        {stars && <Starfield plan={plan} />}
        {toolbar && <Toolbar />}
        <div className="relative min-h-0 flex-1">{children}</div>
      </main>
    </div>
  );
}
