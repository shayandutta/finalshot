import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace packages ship compiled JS, but let Next transpile them anyway.
  transpilePackages: ["@frameloop/shared"],
};

export default config;
