import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { launch } from "../src/tools/browser";
import { chromiumEnv, findChromium } from "../src/tools/chromium.mjs";

// Chromium puts its single-instance socket at
// $TMPDIR/org.chromium.Chromium.XXXXXX/SingletonSocket, and Linux allows 107
// characters in a socket's path: Antigravity's 69-character TMPDIR crashed it.
const base = mkdtempSync("/tmp/lcb-");
const long = join(base, "x".repeat(114 - base.length - 1));
mkdirSync(long);
afterAll(() => rmSync(base, { recursive: true, force: true }));

let chromium = true;
try {
  findChromium();
} catch {
  chromium = false; // CI has none
}

describe("Chromium under a long temp folder", () => {
  it("gets /tmp as its temp folder when the given one is too long, and a short one as given", () => {
    expect(long).toHaveLength(114);
    const given = { TMPDIR: long, HOME: "/h" };
    expect(chromiumEnv(given)).toEqual({ TMPDIR: "/tmp", HOME: "/h" });
    expect(given.TMPDIR).toBe(long); // the tool keeps its own
    expect(chromiumEnv({ TMPDIR: "/tmp", HOME: "/h" })).toEqual({ TMPDIR: "/tmp", HOME: "/h" });
    expect(chromiumEnv({ HOME: "/h" })).toEqual({ HOME: "/h" });
  });

  it.skipIf(!chromium)(
    "starts and closes from browser.ts' launch()",
    async () => {
      const was = process.env.TMPDIR;
      process.env.TMPDIR = long;
      try {
        const { browser, page } = await launch({ density: 1 });
        await page.setContent("<p>up</p>");
        expect(await page.textContent("p")).toBe("up");
        await browser.close();
      } finally {
        if (was === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = was;
      }
    },
    30_000,
  );
});
