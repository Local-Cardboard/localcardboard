import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // AGENTS.md holds our own rules for every agent; stop `next dev` writing its rules into it.
  agentRules: false,
  // Next.js sends `X-Powered-By: Next.js` by default. It tells a visitor what we run, so leave it off.
  poweredByHeader: false,
};

export default nextConfig;
