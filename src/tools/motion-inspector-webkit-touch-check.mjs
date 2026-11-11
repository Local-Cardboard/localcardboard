// The motion inspector's touch behaviour in real WebKit, the engine of every iPhone
// browser (src/dev/motion-inspector/README.md, "Pinch zoom" and "Inspect"). The
// second half of `npm run motion:check:webkit`; the first half
// (motion-inspector-webkit-check.py) covers placement at a real pinch scale, in a
// WebKit view with no touch device. This one runs Playwright's WebKit as an iPhone
// (a coarse pointer, touch events), with no zoom: Playwright has no command for the
// pinch scale (docs/research/webkit-linux-ports-vs-ios-safari.md).
//
// It uses the dev server on 127.0.0.1:3000 (start one first; MOTION_CHECK_URL points
// elsewhere) and the WebKit under ~/.cache/ms-playwright, set up as CLAUDE.local.md
// describes. No part of `npm test` or CI. MOTION_CHECK_VERBOSE=1 prints every check.
//
// What it cannot show is iOS itself: Safari's late reports during a pinch, its
// bounce, its toolbar and its keyboard. Those need the phone.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { devices, webkit } from "playwright-core";

const BASE = process.env.MOTION_CHECK_URL ?? "http://127.0.0.1:3000";
const VERBOSE = !!process.env.MOTION_CHECK_VERBOSE;
// The libraries WebKit needs are unpacked in the home folder, not installed.
process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "1";

const root = join(homedir(), ".cache", "ms-playwright");
const builds = existsSync(root) ? readdirSync(root).filter((d) => /^webkit-\d+$/.test(d)) : [];
builds.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
if (!builds.length) {
  console.log("No WebKit under ~/.cache/ms-playwright. Run: npx playwright install webkit");
  process.exit(1);
}

const results = [];
function check(name, ok, detail = "") {
  results.push(!!ok);
  if (!ok || VERBOSE)
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  — ${detail}` : ""}`);
}

const browser = await webkit.launch({ executablePath: join(root, builds[0], "pw_run.sh") });
try {
  const context = await browser.newContext({ ...devices["iPhone 15 Pro Max"] });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Agentation's own toolbar: watch every frame of the load for it.
  await page.addInitScript(() => {
    const until = performance.now() + 4000;
    const look = () => {
      const host = document.querySelector("agentation-toolbar");
      const bar = host?.shadowRoot?.querySelector("[data-agentation-toolbar]");
      if (
        bar &&
        getComputedStyle(bar).visibility !== "hidden" &&
        getComputedStyle(host).opacity !== "0"
      )
        window.__agentationShowed = true;
      window.__agentationSeen ||= !!bar;
      if (performance.now() < until) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const open = async (path) => {
    await page.goto(BASE + path);
    await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
    await page.waitForTimeout(1500);
  };
  const bar = () =>
    page.evaluate(() => {
      const r = document.querySelector("[data-motion-inspector]").shadowRoot;
      const panel = r.querySelector(".panel");
      const clip = r.querySelector(".clip").getBoundingClientRect();
      const shell = getComputedStyle(r.querySelector(".shell")).transform;
      return {
        coarse: matchMedia("(pointer: coarse)").matches,
        away: panel.hasAttribute("data-moving"),
        opacity: Number(getComputedStyle(panel).opacity),
        scale: shell === "none" ? 1 : Number(shell.slice(7).split(",")[0]),
        centre: Math.round(clip.left + clip.width / 2),
        fromBottom: Math.round(innerHeight - clip.bottom),
        height: Math.round(clip.height),
        buttons: [...r.querySelectorAll(".content button")].filter((b) => b.offsetParent).length,
      };
    });

  await open("/motion-test");
  const rest = await bar();
  const width = await page.evaluate(() => innerWidth);
  check(
    "WebKit as a phone: the slim bar rests at the bottom centre with touch-size buttons",
    rest.coarse &&
      rest.buttons === 5 &&
      rest.height === 48 &&
      Math.abs(rest.centre - width / 2) <= 1 &&
      rest.fromBottom === 16,
    JSON.stringify(rest),
  );
  check(
    "WebKit as a phone: Agentation's own toolbar never shows while the page loads",
    await page.evaluate(() => window.__agentationSeen === true && !window.__agentationShowed),
  );

  // Two fingers down: gone at once. Lifted: back, fading and growing in together.
  const two = [
    { identifier: 0, clientX: 120, clientY: 300 },
    { identifier: 1, clientX: 240, clientY: 420 },
  ];
  await page.dispatchEvent("body", "touchstart", {
    touches: two,
    targetTouches: two,
    changedTouches: two,
  });
  await page.waitForTimeout(40);
  const down = await bar();
  await page.waitForTimeout(400);
  const held = await bar();
  await page.dispatchEvent("body", "touchend", {
    touches: [],
    targetTouches: [],
    changedTouches: two,
  });
  const returning = [];
  for (let i = 0; i < 40; i++) {
    returning.push(await bar());
    await page.waitForTimeout(12);
  }
  await page.waitForTimeout(400);
  const back = await bar();
  check(
    "WebKit as a phone: two fingers down hide the bar at once, until they lift",
    down.away && down.opacity === 0 && down.scale === 0.96 && held.away,
    JSON.stringify({ down, held }),
  );
  check(
    "WebKit as a phone: the bar comes back eased, growing in as it fades in",
    !back.away &&
      back.opacity === 1 &&
      back.scale === 1 &&
      returning.some((f) => f.opacity > 0.05 && f.opacity < 0.95 && f.scale > 0.96 && f.scale < 1),
    JSON.stringify(returning.filter((f) => f.opacity > 0 && f.opacity < 1).slice(0, 4)),
  );

  // A tap that picks doesn't put the cursor in the search field.
  await open("/preview");
  const icon = await page.evaluate(() => {
    const input = document.querySelector("input");
    input.scrollIntoView({ block: "center" });
    const r = input.parentElement.querySelector("svg").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const inField = () =>
    page.evaluate(() => document.activeElement === document.querySelector("input"));
  await page.touchscreen.tap(icon.x, icon.y);
  await page.waitForTimeout(300);
  const plainTap = await inField();
  await page.evaluate(() => document.activeElement?.blur());
  await page.evaluate(() => window.__motionInspector.toggleInspect());
  await page.waitForTimeout(300);
  await page.touchscreen.tap(icon.x, icon.y);
  await page.waitForTimeout(400);
  const inspectTap = await inField();
  const card = await page.evaluate(
    () =>
      !!document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".inspect-card"),
  );
  await page.evaluate(() => window.__motionInspector.toggleInspect());
  await page.keyboard.press("Shift+KeyA");
  await page.waitForTimeout(700);
  await page.touchscreen.tap(icon.x, icon.y);
  const noteBox = await page
    .waitForSelector("[data-annotation-popup] textarea", { state: "visible", timeout: 2500 })
    .then(
      () => true,
      () => false,
    );
  const annotateTap = await inField();
  check(
    "WebKit as a phone: a tap that inspects or annotates the search icon leaves the search field alone",
    plainTap && !inspectTap && card && noteBox && !annotateTap,
    JSON.stringify({ plainTap, inspectTap, card, noteBox, annotateTap }),
  );
  await page.keyboard.press("Escape");
  check("WebKit as a phone: no page errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
