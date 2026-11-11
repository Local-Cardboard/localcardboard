// Finds the Chromium the motion inspector's tools drive: CHROMIUM_PATH, else the
// newest one under ~/.cache/ms-playwright.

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
