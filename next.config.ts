import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Rendered on the server only (invoice PDFs); keep it out of the bundler.
  serverExternalPackages: ["@react-pdf/renderer"],
  // Receipt photos are uploaded through a server action (5 MB max, checked there).
  experimental: { serverActions: { bodySizeLimit: "6mb" } },
};

export default nextConfig;
