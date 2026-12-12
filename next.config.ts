import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Rendered on the server only (invoice PDFs); keep it out of the bundler.
  serverExternalPackages: ["@react-pdf/renderer"],
  // Expense receipts (5 MB) and job card photos (up to 4, 15 MB in all) go through server actions; the limits are checked there.
  experimental: { serverActions: { bodySizeLimit: "16mb" } },
  // The offline service worker must never be served from a cache, or fixes to it would not reach phones.
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;
