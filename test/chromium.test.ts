import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { launch } from "../src/tools/browser";
import { chromiumEnv, findChromium } from "../src/tools/chromium.mjs";

// Antigravity's long TMPDIR exceeded the socket path limit and broke Chromium at startup.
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
    // 35 characters but 65 bytes, and Linux counts bytes.
    expect(chromiumEnv({ TMPDIR: "/tmp/" + "é".repeat(30) }).TMPDIR).toBe("/tmp");
  });

  it.skipIf(!chromium)(
    "starts and closes from browser.ts' launch()",
    async () => {
      const was = process.env.TMPDIR;
      process.env.TMPDIR = long;
      let launched: Awaited<ReturnType<typeof launch>> | undefined;
      try {
        launched = await launch({ density: 1 });
        await launched.page.setContent("<p>up</p>");
        expect(await launched.page.textContent("p")).toBe("up");
      } finally {
        await launched?.browser.close(); // a failed check leaves no Chromium running
        if (was === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = was;
      }
    },
    30_000,
  );
});

describe("Chromium's view from browser.ts' launch()", () => {
  // A transition's keyframes read in device pixels only under Chromium's own
  // scale factor, as on a Retina screen (#248); an emulated one reads -2px.
  it.skipIf(!chromium).each([
    [1, 375],
    [2, 375],
    [3, 375],
    [2, 1200],
  ])(
    "at density %i is %i × 900 CSS px, with the density as its own scale factor",
    async (density, width) => {
      const launched = await launch({ density, width });
      try {
        await launched.page.setContent('<div style="transition: transform 10s linear"></div>');
        const seen = await launched.page.evaluate(() => {
          const div = document.querySelector("div")!;
          div.getBoundingClientRect();
          div.style.transform = "translateY(-2px)";
          const [, to] = (div.getAnimations()[0]!.effect as KeyframeEffect).getKeyframes();
          return [innerWidth, innerHeight, devicePixelRatio, to!.transform];
        });
        expect(seen).toEqual([width, 900, density, `translateY(-${2 * density}px)`]);
      } finally {
        await launched.browser.close();
      }
    },
    30_000,
  );
});
