import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // CLAUDE.md is the project's one agent-instructions file; stop `next dev` writing AGENTS.md.
  agentRules: false,
};

export default nextConfig;
