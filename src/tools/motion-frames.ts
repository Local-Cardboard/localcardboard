// Still frames of an animation, side by side in one PNG, for an agent to look
// at: a page of the dev server, scripted steps, then every animation on the
// page paused and moved on to each time asked for, and the element (or the
// view) pictured at each. Use it in place of a hand-written Playwright script.
//
//   npm run motion:frames -- /preview click:input 'type:sol ring' press:Enter --at=0,100,200,300
//   npm run motion:frames -- /preview click:input --at=0,60,120 --selector='form [data-state]' --scale=4
//   npm run motion:frames -- /preview click:input --at=0,150 --engine=webkit --reduced-motion
//
// Steps are motion:copy's (`click:<selector> hover:<selector> type:<text>
// press:<key> wait:<ms>`, run in order). Each frame loads the page afresh in a
// browser context of its own (no storage carried over) and runs them, then
// pauses every animation
// at once and moves each one on by the frame's time: `--at` is ms after the
// last step, on the page's own clock; only animations running then move on, so
// a paused one (reduced motion) stays put. With `--own-clock` each is put
// at that time from its own start instead, which lines up loops that began
// together. An animation that hasn't started when the steps end isn't there
// to show: add a `wait:` step to reach it. Timers and script-driven motion
// keep running while a frame is pictured, so a state change due within a few
// ms of the steps' end can land in the frame.
//
// Options:
//   --at=<ms,ms,…>       the frames' times (default 0,100,200,300)
//   --selector=<css>     picture this element (its first match), not the view
//   --scale=<n>          draw each frame n times larger, pixels kept square (1)
//   --engine=chromium|webkit   WebKit is Playwright's Linux build (CLAUDE.local.md)
//   --reduced-motion     the page sees prefers-reduced-motion: reduce
//   --density=1|2|3      device pixels per CSS pixel (2, like Ronny's Mac)
//   --width=<px>         the view's width (1200; 375 for a phone)
//   --out=<file.png>     where the strip goes (default: a new file in the temp folder)
//
// It prints the strip's path. It uses the dev server on 127.0.0.1:3000 (start
// one first; MOTION_CHECK_URL points elsewhere).

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, open, parseStep, runStep, type Engine, type Step } from "./browser";

export type FramesOptions = {
  path: string;
  steps: Step[];
  at: number[];
  selector: string | null;
  scale: number;
  engine: Engine;
  reducedMotion: boolean;
  density: number;
  width: number;
  ownClock: boolean;
  out: string;
};

const USAGE =
  "Usage: npm run motion:frames -- <path> [click:|hover:|type:|press:|wait:<value> ...] [--at=0,100,200] [--selector=<css>] [--scale=n] [--engine=chromium|webkit] [--reduced-motion] [--density=1|2|3] [--width=px] [--own-clock] [--out=file.png]";

/** The options a command line asks for, or a message saying what's wrong with it. */
export function parseFrames(argv: string[]): FramesOptions | string {
  const [path, ...rest] = argv;
  if (!path?.startsWith("/")) return "The first argument is the page's path, such as /preview.";
  const o: FramesOptions = {
    path,
    steps: [],
    at: [0, 100, 200, 300],
    selector: null,
    scale: 1,
    engine: "chromium",
    reducedMotion: false,
    density: 2,
    width: 1200,
    ownClock: false,
    out: join(tmpdir(), `motion-frames-${Date.now()}.png`),
  };
  for (const arg of rest) {
    const option = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    if (!option) {
      const step = parseStep(arg);
      if (!step) return `Not a step (a wait takes whole ms) or an option: ${arg}`;
      o.steps.push(step);
      continue;
    }
    const [, name, value = ""] = option;
    const number = Number(value);
    if (name === "at") {
      const times = value.split(",");
      if (!times.every((t) => /^\d+(\.\d+)?$/.test(t)))
        return "--at takes times in ms, such as --at=0,100,200.";
      o.at = times.map(Number);
    } else if (name === "selector" && value) o.selector = value;
    else if (name === "scale" && number >= 1 && number <= 16) o.scale = number;
    else if (name === "engine" && (value === "chromium" || value === "webkit")) o.engine = value;
    else if (name === "reduced-motion" && !value) o.reducedMotion = true;
    else if (name === "own-clock" && !value) o.ownClock = true;
    else if (name === "density" && [1, 2, 3].includes(number)) o.density = number;
    else if (name === "width" && number >= 200) o.width = number;
    else if (name === "out" && value.endsWith(".png")) o.out = value;
    else return `Not an option, or not a value it takes: ${arg}`;
  }
  return o;
}

/** One frame: a fresh load, the steps, then every animation paused and moved on by `ms`. */
async function frame(page: import("playwright-core").Page, o: FramesOptions, ms: number) {
  await open(page, o.path);
  await page.waitForTimeout(1500); // let the page and its inspector mount
  for (const step of o.steps) await runStep(page, step);
  const count = await page.evaluate(
    ({ ms, own }) => {
      // Only what was running moves on: a paused animation (reduced motion, or
      // one the page holds) stays where the page left it.
      const all = document.getAnimations();
      const running = all.filter((a) => a.playState === "running");
      for (const a of running) a.pause();
      for (const a of running) a.currentTime = (own ? 0 : Number(a.currentTime ?? 0)) + ms;
      return all.length;
    },
    { ms, own: o.ownClock },
  );
  // Two frames for the seek to be painted.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );
  const target = o.selector ? page.locator(o.selector).first() : page;
  return { png: await target.screenshot({ animations: "allow" }), count };
}

/** The frames side by side, each labelled with its time, as one PNG. */
async function strip(
  browser: import("playwright-core").Browser,
  o: FramesOptions,
  frames: Buffer[],
) {
  const title = [o.path, ...o.steps.map((s) => `${s.kind}:${s.value}`)].join(" ");
  const flags = [
    o.engine,
    `density ${o.density}`,
    o.reducedMotion && "reduced motion",
    o.ownClock && "own clock",
  ];
  // Laid out from the PNGs' own sizes and the density asked for, not the
  // browser's: Chromium's forced scale factor and WebKit's emulated one differ.
  const sizes = frames.map((png) => ({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) }));
  const css = (px: number) => (px / o.density) * o.scale;
  const width = sizes.reduce((sum, s) => sum + css(s.w) + 12, 24);
  const height = Math.max(...sizes.map((s) => css(s.h))) + 80;
  const cells = frames
    .map(
      (png, i) =>
        `<figure><img style="width:${css(sizes[i]!.w)}px" src="data:image/png;base64,${png.toString("base64")}"><figcaption>${o.at[i]}ms</figcaption></figure>`,
    )
    .join("");
  // A page of its own at the density asked for, in either engine, so each
  // frame's pixels come out ×scale and square.
  const context = await browser.newContext({
    viewport: { width: Math.ceil(Math.max(width, 600)), height: Math.ceil(height) },
    deviceScaleFactor: o.density,
  });
  const page = await context.newPage();
  await page.setContent(
    `<style>
      body { margin: 0; background: #fff; font: 14px system-ui, sans-serif; color: #222; }
      main { display: inline-flex; flex-direction: column; gap: 8px; padding: 12px; }
      .row { display: flex; gap: 12px; align-items: flex-start; }
      figure { margin: 0; display: flex; flex-direction: column; gap: 4px; }
      img { image-rendering: pixelated; outline: 1px solid #ccc; }
      p { margin: 0; color: #555; }
    </style>
    <main><p>${escape(title)} · ${flags.filter(Boolean).join(" · ")}</p><div class="row">${cells}</div></main>`,
  );
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
  const png = await page.locator("main").screenshot();
  await context.close();
  return png;
}

const escape = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function main() {
  const o = parseFrames(process.argv.slice(2));
  if (typeof o === "string") {
    console.error(`${o}\n${USAGE}`);
    process.exit(2);
  }
  const { browser, fresh } = await launch({
    engine: o.engine,
    density: o.density,
    reducedMotion: o.reducedMotion,
    width: o.width,
  });
  try {
    const frames: Buffer[] = [];
    let animations = 0;
    for (const ms of o.at) {
      const one = await fresh();
      const { png, count } = await frame(one.page, o, ms);
      await one.context.close();
      animations = Math.max(animations, count);
      frames.push(png);
    }
    if (!animations)
      console.error("Nothing was animating, running or paused, when the steps ended.");
    writeFileSync(o.out, await strip(browser, o, frames));
    console.log(o.out);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

if (process.argv[1]?.endsWith("motion-frames.ts")) await main();
