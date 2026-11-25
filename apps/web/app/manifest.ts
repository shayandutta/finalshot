import type { MetadataRoute } from "next";

/** App icons for "add to home screen" (from brand/favicon-source.png). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "finalshot",
    short_name: "finalshot",
    start_url: "/quickstart",
    display: "standalone",
    background_color: "#000000",
    theme_color: "#000000",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
