// Finds the Chromium the motion inspector's tools drive: CHROMIUM_PATH, else the
// newest one under ~/.cache/ms-playwright; and the environment to start it with.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const root = join(homedir(), ".cache", "ms-playwright");
  const dirs = existsSync(root) ? readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)) : [];
  dirs.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  for (const d of dirs) {
    for (const sub of [
      "chrome-linux64",
      "chrome-linux",
      "chrome-mac/Chromium.app/Contents/MacOS",
    ]) {
      for (const bin of ["chrome", "Chromium"]) {
        const p = join(root, d, sub, bin);
        if (existsSync(p)) return p;
      }
    }
  }
  throw new Error(
    "No Chromium found. Set CHROMIUM_PATH or run: npx playwright-core install chromium",
  );
}

// Chromium puts its single-instance socket at
// $TMPDIR/org.chromium.Chromium.XXXXXX/SingletonSocket, 45 bytes after the
// folder, and Linux allows 107 bytes in a socket's path. T3 Code gives Antigravity a
// 69-character TMPDIR, and Chromium crashed at start ("Socket path too long").
// --user-data-dir doesn't help: Playwright already sets it and the socket
// still goes under TMPDIR. WebKit makes no such socket.
const longestTmp = 107 - 45;

/**
 * The environment to launch Chromium with: `env` with TMPDIR=/tmp when its temp
 * folder is too long for Chromium's socket, otherwise `env` as given. Only
 * Chromium's copy changes; the tool keeps its own. /tmp is RAM-backed here
 * (SERVER.local.md), and Playwright removes the profile when Chromium closes.
 */
export function chromiumEnv(env = process.env) {
  // What Chromium reads, as os.tmpdir() does: TMPDIR without a trailing slash.
  const tmp = (env.TMPDIR ?? "").replace(/\/+$/, "");
  // Linux counts the socket's path in bytes.
  return Buffer.byteLength(tmp) > longestTmp ? { ...env, TMPDIR: "/tmp" } : env;
}
