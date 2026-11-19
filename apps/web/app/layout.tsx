import type { Metadata } from "next";
import { Geist, Geist_Mono, Instrument_Serif, Inter_Tight } from "next/font/google";
import { Toaster } from "sonner";
import { XrayKeys } from "@/components/XrayToggle";
import "@xyflow/react/dist/style.css";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-geist-sans", display: "swap" });
const display = Inter_Tight({ subsets: ["latin"], weight: ["500", "600"], variable: "--font-inter-tight", display: "swap" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-instrument-serif", display: "swap" });

export const metadata: Metadata = {
  title: "frameloop",
  description: "AI filmmaking with a check-and-fix loop",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${serif.variable} ${display.variable}`}>
      <body className="min-h-screen bg-bg font-sans text-text antialiased">
        {children}
        <XrayKeys />
        <div className="grain" aria-hidden />
        <Toaster theme="dark" position="bottom-right" toastOptions={{ className: "glass-3 !bg-surface-3 !border-border !text-text" }} />
      </body>
    </html>
  );
}
