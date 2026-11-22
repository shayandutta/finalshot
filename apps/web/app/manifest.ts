import type { MetadataRoute } from "next";

/** App icons for "add to home screen" (from brand/favicon-source.png). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "farsight",
    short_name: "farsight",
    start_url: "/quickstart",
    display: "standalone",
    background_color: "#0e0b14",
    theme_color: "#0e0b14",
    icons: [
      { src: "/icon.png", sizes: "512x512", type: "image/png" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
