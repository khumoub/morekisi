import type { MetadataRoute } from "next";

/** Lets shops add Morekisi to the phone's home screen; it opens straight on the counter. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Morekisi",
    short_name: "Morekisi",
    description: "Your Business. Your WhatsApp. One Platform.",
    start_url: "/app/counter",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#047857",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
