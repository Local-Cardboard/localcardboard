import type { NextConfig } from "next";

const config: NextConfig = {
  // Stop `next dev` writing an AGENTS.md here. Ours is at the root.
  agentRules: false,
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
};

export default config;
