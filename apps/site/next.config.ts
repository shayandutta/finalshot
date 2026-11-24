import type { NextConfig } from "next";

/** Static export of the landing page only. The components live in apps/web (one source); nothing else is bundled. */
const config: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  experimental: { externalDir: true },
  env: { NEXT_PUBLIC_WAITLIST_URL: "/api/waitlist" },
};

export default config;
