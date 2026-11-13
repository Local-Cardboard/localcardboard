import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { parseStep } from "../src/tools/browser";
import { findChromium } from "../src/tools/chromium.mjs";
import { freeze, layout, parseFrames } from "../src/tools/motion-frames";

// motion:frames (src/tools/motion-frames.ts) is the agent's one tool for still
// frames of an animation; a wrong option should say so, not draw the wrong thing.
describe("motion:frames' command line", () => {
  it("reads steps and options", () => {
    const o = parseFrames([
      "/preview",
      "click:input",
      "type:sol ring",
      "press:Enter",
      "--at=0,80,160",
      "--selector=form [data-state]",
      "--scale=4",
      "--engine=webkit",
      "--reduced-motion",
      "--own-clock",
      "--density=3",
      "--width=375",
      "--out=/tmp/x.png",
    ]);
    expect(o).toMatchObject({
      path: "/preview",
      steps: [
        { kind: "click", value: "input" },
        { kind: "type", value: "sol ring" },
        { kind: "press", value: "Enter" },
      ],
      at: [0, 80, 160],
      selector: "form [data-state]",
      scale: 4,
      engine: "webkit",
      reducedMotion: true,
      ownClock: true,
      density: 3,
      width: 375,
      out: "/tmp/x.png",
    });
  });

  it("has defaults for everything but the page", () => {
    expect(parseFrames(["/preview"])).toMatchObject({
      steps: [],
      at: [0, 100, 200, 300],
      selector: null,
      engine: "chromium",
      reducedMotion: false,
      density: 2,
    });
  });

  it("says what's wrong instead of guessing", () => {
    expect(parseFrames([])).toContain("page's path");
    expect(parseFrames(["/p", "--at=0,x"])).toContain("--at");
    expect(parseFrames(["/p", "--at=0,,200"])).toContain("--at");
    expect(parseFrames(["/p", "--at="])).toContain("--at");
    expect(parseFrames(["/p", "--engine=firefox"])).toContain("--engine=firefox");
    expect(parseFrames(["/p", "--out=x.jpg"])).toContain("--out");
    expect(parseFrames(["/p", "tap:input"])).toContain("Not a step");
  });

  it("takes motion:copy's steps", () => {
    expect(parseStep("wait:400")).toEqual({ kind: "wait", value: "400" });
    expect(parseStep("hover:a:b")).toEqual({ kind: "hover", value: "a:b" });
    expect(parseStep("--at=1")).toBeNull();
    expect(parseStep("wait:4oo")).toBeNull();
  });
});

// Fake animations: what freeze reads and writes of each.
const animation = (playState: AnimationPlayState, currentTime: number, playbackRate = 1) => ({
  playState,
  currentTime: currentTime as CSSNumberish | null,
  playbackRate,
  timeline: {} as object | null,
  pause() {
    this.playState = "paused";
  },
});

describe("motion:frames' freeze", () => {
  it("moves running animations on by the page's time, at each one's rate", () => {
    const normal = { ...animation("running", 1000), timeline: null }; // animation-timeline: none
    const slowed = animation("running", 1000, 0.5);
    const reversed = animation("running", 1000, -1);
    const count = freeze({ ms: 100, own: false, all: [normal, slowed, reversed] });
    expect(count).toBe(3);
    expect([normal, slowed, reversed].map((a) => a.currentTime)).toEqual([1100, 1050, 900]);
    expect([normal, slowed, reversed].every((a) => a.playState === "paused")).toBe(true);
  });

  it("with own clock, puts each at the time from its own start", () => {
    const early = animation("running", 1000);
    const late = animation("running", 40, 0.5);
    freeze({ ms: 100, own: true, all: [early, late] });
    expect([early.currentTime, late.currentTime]).toEqual([100, 100]);
  });

  it("leaves a paused or finished animation where the page left it, but counts it", () => {
    const held = animation("paused", 250);
    const done = animation("finished", 400);
    expect(freeze({ ms: 100, own: false, all: [held, done] })).toBe(2);
    expect([held.currentTime, done.currentTime]).toEqual([250, 400]);
    expect(freeze({ ms: 100, own: true, all: [held] })).toBe(1);
    expect(held.currentTime).toBe(250);
  });

  it("leaves a scroll-driven animation alone, its timeline active or not", () => {
    const percent = { value: 40, unit: "percent" } as unknown as CSSNumberish;
    const scrolled = { ...animation("running", 0), currentTime: percent, timeline: { axis: "y" } };
    const inactive = { ...animation("running", 0), currentTime: null, timeline: { axis: "y" } };
    expect(freeze({ ms: 100, own: false, all: [scrolled, inactive] })).toBe(2);
    expect([scrolled.currentTime, inactive.currentTime]).toEqual([percent, null]);
    expect([scrolled.playState, inactive.playState]).toEqual(["running", "running"]);
    // Whatever its timeline, a time that isn't ms is never seeked.
    const odd = { ...animation("running", 0), currentTime: percent };
    freeze({ ms: 100, own: true, all: [odd] });
    expect(odd.currentTime).toBe(percent);
  });
});

describe("motion:frames' strip layout", () => {
  it("draws each frame scale times larger in CSS pixels, whatever the density", () => {
    // Two frames 200×100 and 300×80 device pixels, at density 2, scale 3.
    const strip = layout(
      [
        { w: 200, h: 100 },
        { w: 300, h: 80 },
      ],
      2,
      3,
    );
    expect(strip.widths).toEqual([300, 450]);
    expect(strip.width).toBe(24 + 300 + 12 + 450 + 12);
    expect(strip.height).toBe(150 + 80);
    expect(layout([{ w: 200, h: 100 }], 1, 1)).toEqual({ widths: [200], width: 236, height: 180 });
  });
});

let chromium = true;
try {
  findChromium();
} catch {
  chromium = false; // CI has none
}

describe("motion:frames' --selector", () => {
  // A built page renames CSS-module classes (.chevron is
  // search-bar-module__BvPSCq__chevron), so a plain class can never match.
  it.skipIf(!chromium)(
    "that matches nothing stops at once and says why",
    async () => {
      const server = createServer((_, res) =>
        res.end('<button class="search-bar-module__BvPSCq__chevron">v</button>'),
      );
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const { port } = server.address() as AddressInfo;
      const started = Date.now();
      try {
        const run = spawn(
          "npx",
          ["tsx", "src/tools/motion-frames.ts", "/", "--at=0,100", "--selector=.chevron"],
          { env: { ...process.env, MOTION_CHECK_URL: `http://127.0.0.1:${port}` } },
        );
        let said = "";
        run.stderr.on("data", (d) => (said += d));
        run.stdout.on("data", (d) => (said += d));
        const code = await new Promise((r) => run.on("close", r));
        expect(code).toBe(1);
        expect(said).toContain("No element matches --selector=.chevron");
        expect(said).toContain("[class*=chevron]");
      } finally {
        server.close();
      }
      expect(Date.now() - started).toBeLessThan(15_000); // not Playwright's 30 s wait
    },
    40_000,
  );
});
