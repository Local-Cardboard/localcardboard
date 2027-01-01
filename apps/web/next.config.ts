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
  instrumentationClientInject:
    process.env.NODE_ENV === "development" ? ["@aiforui/lapse/install"] : [],
  poweredByHeader: false,
  async headers() {
    // Next sends no-store by default, so browsers load the results again when a player comes back.
    // This lets the player's own browser keep them, on disk too, but no shared cache. ReloadOldResults
    // limits their age. If a page ever shows where the player is, such as distances, bring no-store back.
    return [
      { source: "/", headers: [{ key: "Cache-Control", value: "private, no-cache" }] },
      // Card symbols almost never change. Otherwise browsers ask about each one every time.
      {
        source: "/card-symbols/:file",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800" }],
      },
    ];
  },
};

export default config;
