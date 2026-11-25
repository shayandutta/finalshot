import type { Metadata, Viewport } from "next";
import { Toaster } from "sonner";
import { XrayKeys } from "@/components/XrayToggle";
// farsight type (OFL-1.1, self-hosted via fontsource): Inter Tight UI, Instrument Serif display, JetBrains Mono data
import "@fontsource-variable/inter-tight";
import "@fontsource-variable/outfit";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import "@xyflow/react/dist/style.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "finalshot",
  description: "AI filmmaking with a check-and-fix loop",
  applicationName: "finalshot",
};

export const viewport: Viewport = { themeColor: "#000000", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="launch">
      <body className="min-h-screen bg-bg font-sans text-text antialiased">
        {children}
        <XrayKeys />
        <div className="grain" aria-hidden />
        <Toaster theme="dark" position="bottom-right" toastOptions={{ className: "!bg-ink !border-line !text-bone" }} />
      </body>
    </html>
  );
}
