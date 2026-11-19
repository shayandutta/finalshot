import type { Metadata } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import { Toaster } from "sonner";
import { XrayToggle } from "@/components/XrayToggle";
import "@xyflow/react/dist/style.css";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });
const serif = Instrument_Serif({ subsets: ["latin"], weight: "400", variable: "--font-instrument-serif" });

export const metadata: Metadata = {
  title: "frameloop",
  description: "AI filmmaking with a check-and-fix loop",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} ${serif.variable}`}>
      <body className="min-h-screen bg-bg font-sans text-text antialiased">
        {children}
        <XrayToggle />
        <Toaster theme="dark" position="bottom-right" toastOptions={{ className: "glass-3 !bg-surface-3 !border-border !text-text" }} />
      </body>
    </html>
  );
}
