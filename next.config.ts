import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // CLAUDE.md is the project's one agent-instructions file; stop `next dev` writing AGENTS.md.
  agentRules: false,
  // Ronny opens the design pages from the tailnet at
  // https://death-machine-server.tailb23883.ts.net:3443 (tailscale serve → 127.0.0.1:3000),
  // a secure page, which the motion inspector's copy and video takes need.
  allowedDevOrigins: ["death-machine-server.tailb23883.ts.net"],
};

export default nextConfig;
