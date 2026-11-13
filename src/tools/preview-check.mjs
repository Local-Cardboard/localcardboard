// A browser check for the design pages: /preview and every /prototypes/* page,
// in headless Chromium at phone width (375px). Lint, typecheck and tests pass
// while one of these pages is broken (#244), so run this before calling a
// component finished (docs/agents/design.md § Designing a component, step 3).
//
//   npm run preview:check
//   npm run preview:check -- /preview        (only the pages named)
//
// A page fails when:
//   - it answers anything but 200;
//   - the console has an error, or the page throws;
//   - it scrolls sideways;
//   - a frame is empty: no visible text, and nothing that draws (an image, an
//     svg, a form field, a background or a border);
//   - something inside a frame shows past the frame's left or right edge, or
//     its text runs wider than the frame.
//
// A frame is an element with `data-frame`, its value the frame's name: each
// state on /preview, the phone on a prototype page. Frames clip sideways, so a
// line that runs past the edge never makes the page scroll: each element's box
// is compared with its frame's instead. What a clipping or scrolling parent
// inside the frame cuts off doesn't count: it isn't shown.
//
// It uses the dev server already on 127.0.0.1:3000, and starts one for the run
// when there is none. PREVIEW_CHECK_URL points it at a dev server elsewhere;
// CHROMIUM_PATH picks the browser. It prints each failure and a count, and
// exits 1 on any. No part of `npm test` or CI: it needs a dev server and a
// browser.

import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { chromiumEnv, findChromium } from "./chromium.mjs";
import { ensureDevServer } from "./dev-server.mjs";

const BASE = process.env.PREVIEW_CHECK_URL ?? "http://127.0.0.1:3000";
const WIDTH = 375;

// Every folder under src/app/prototypes that holds a page.
function prototypePages() {
  const folder = fileURLToPath(new URL("../app/prototypes/", import.meta.url));
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(`${folder}${entry.name}/page.tsx`))
    .map((entry) => `/prototypes/${entry.name}`);
}

// Runs in the page: what is wrong with its layout, one line each.
function layoutProblems() {
  const SLACK = 0.5; // boxes land on fractions of a pixel
  const problems = [];
  const name = (el) => {
    // A CSS module's class by its local name: `search-bar-module__BvPSCq__line` → `line`.
    const cls = el.classList[0]?.replace(/^.*__/, "");
    const text = el.textContent.trim().replace(/\s+/g, " ").slice(0, 30);
    return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}${text ? ` "${text}"` : ""}`;
  };

  const root = document.scrollingElement;
  if (root.scrollWidth > root.clientWidth)
    problems.push(
      `the page scrolls sideways: ${root.scrollWidth}px wide in a ${root.clientWidth}px window`,
    );

  const frames = [...document.querySelectorAll("[data-frame]")];
  if (!frames.length) problems.push("no frame on the page (nothing has `data-frame`)");
  for (const frame of frames) {
    const label = `frame "${frame.dataset.frame}"`;
    const box = frame.getBoundingClientRect();
    // Something to see: text, or an element that draws something of its own.
    // A bare sized wrapper is not, and neither is anything CSS hides.
    let shown = false;
    const visible = (el) => {
      // A `display: contents` element has no box of its own: its parent's counts.
      while (getComputedStyle(el).display === "contents") el = el.parentElement;
      return el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    };
    const draws = (el) => {
      if (el.matches("img, svg, canvas, video, input, textarea, select")) return true;
      const style = getComputedStyle(el);
      return (
        style.backgroundImage !== "none" ||
        !/^rgba\(.*, 0\)$|^transparent$/.test(style.backgroundColor) ||
        ["Top", "Right", "Bottom", "Left"].some((side) => parseFloat(style[`border${side}Width`]))
      );
    };
    const texts = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text && !shown; text = texts.nextNode()) {
      if (!text.data.trim() || !visible(text.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const { width, height } = range.getBoundingClientRect();
      shown = width > 0 && height > 0;
    }
    // The widest overrun only: its children overrun too, and say nothing new.
    let worst = null;
    for (const el of frame.querySelectorAll("*")) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height || !visible(el)) continue;
      shown ||= draws(el);
      // The part of the box a clipping parent inside the frame leaves showing.
      // A floating panel (position: absolute) is cut only by the parents it is
      // placed against, not by an unpositioned one in between.
      let { left, right } = rect;
      let floats = getComputedStyle(el).position === "absolute";
      for (let parent = el.parentElement; parent !== frame; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (floats && style.position === "static") continue;
        floats = style.position === "absolute";
        if (style.overflowX === "visible") continue;
        const clip = parent.getBoundingClientRect();
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
      }
      const over = Math.max(box.left - left, right - box.right);
      if (over > SLACK && right > left && (!worst || over > worst.over)) worst = { el, over };
    }
    if (!shown) problems.push(`${label} is empty`);
    if (worst)
      problems.push(
        `${label}: ${name(worst.el)} shows ${Math.round(worst.over)}px past the frame's edge`,
      );
    // Text that runs out of a box leaves the box its width, so no element above
    // shows it: the frame's own scroll width does.
    else if (frame.scrollWidth > frame.clientWidth)
      problems.push(
        `${label}: its content is ${frame.scrollWidth}px wide in a ${frame.clientWidth}px frame`,
      );
  }
  return problems;
}

const asked = process.argv.slice(2);
const pages = asked.length ? asked : ["/preview", ...prototypePages()];

const stopServer = await ensureDevServer(BASE, { canStart: !process.env.PREVIEW_CHECK_URL });
const failures = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: findChromium(), env: chromiumEnv() });
  for (const path of pages) {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 812 } });
    const fail = (problem) => failures.push(`${path}: ${problem}`);
    page.on("pageerror", (e) => fail(`the page threw: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      // "Failed to load resource" doesn't say which: the address does.
      const from = m.location().url;
      // The browser asks for this by itself, and the site has none yet.
      if (from.endsWith("/favicon.ico")) return;
      fail(`console error: ${m.text().split("\n")[0]}${from ? ` (${from})` : ""}`);
    });
    const response = await page.goto(`${BASE}${path}`, { waitUntil: "load" });
    if (response.status() !== 200) {
      fail(`answered ${response.status()}`);
    } else {
      // The frames are client components: let them hydrate and the font arrive.
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(1000);
      for (const problem of await page.evaluate(layoutProblems)) fail(problem);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  stopServer();
}

for (const failure of failures) console.log(`FAIL ${failure}`);
console.log(
  failures.length
    ? `${failures.length} failed on ${pages.join(", ")}`
    : `ok: ${pages.join(", ")} at ${WIDTH}px`,
);
process.exit(failures.length ? 1 : 0);
