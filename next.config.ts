import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // AGENTS.md holds our own rules for every agent; stop `next dev` writing its rules into it.
  agentRules: false,
  // Ronny opens the design pages from the tailnet at
  // https://death-machine-server.tailb23883.ts.net:3443 (tailscale serve → 127.0.0.1:3000).
  allowedDevOrigins: ["death-machine-server.tailb23883.ts.net"],
};

export default nextConfig;
