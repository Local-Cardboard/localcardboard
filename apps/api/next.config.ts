import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Stop `next dev` writing an AGENTS.md here. Ours is at the root.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // Next.js sends `X-Powered-By: Next.js` by default. It tells a visitor what we run, so leave it off.
  poweredByHeader: false,
};

export default nextConfig;
