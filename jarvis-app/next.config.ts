import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Pin the workspace root to this app. The repo root has its own package.json
  // (the test harness), so Next.js would otherwise infer the wrong root.
  turbopack: {
    root: __dirname,
  },
};

export default nextConfig;
