import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Rendered on the server only (invoice PDFs); keep it out of the bundler.
  serverExternalPackages: ["@react-pdf/renderer"],
  // Expense receipts (5 MB) and job card photos (up to 4, 15 MB in all) go through server actions; the limits are checked there.
  experimental: { serverActions: { bodySizeLimit: "16mb" } },
};

export default nextConfig;
