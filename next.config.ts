import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // AGENTS.md holds our own rules for every agent; stop `next dev` writing its rules into it.
  agentRules: false,
};

export default nextConfig;
