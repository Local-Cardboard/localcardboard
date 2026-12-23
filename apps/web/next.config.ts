import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { NextConfig } from "next";

// The player API's address isn't secret, but it differs by machine. Every worktree shares this
// file. An API_BASE_URL already in the environment wins.
const addressFile = join(homedir(), ".config/localcardboard/api-base-url");
if (!process.env.API_BASE_URL && existsSync(addressFile)) {
  process.env.API_BASE_URL = readFileSync(addressFile, "utf8").trim();
}

const config: NextConfig = {
  // Stop `next dev` writing an AGENTS.md here. Ours is at the root.
  agentRules: false,
  experimental: { agentUpgrade: false },
  poweredByHeader: false,
};

export default config;
