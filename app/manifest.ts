import type { MetadataRoute } from "next";

/** Makes Voom installable. It opens Home, which sends signed-out visitors to sign in. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/app/home",
    name: "Voom",
    short_name: "Voom",
    description: "Voom — MARA, your AI marketing manager.",
    start_url: "/app/home",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [
      { src: "/brand/voom-icon-e73c1c43-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/voom-icon-e73c1c43-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/voom-icon-e73c1c43-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
