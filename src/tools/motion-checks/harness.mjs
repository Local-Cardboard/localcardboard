// The browser, the page and the helpers every section of the motion inspector's
// browser checks shares (usage: ../motion-inspector-check.mjs). Importing this
// starts Chromium, so only a run imports it. A section is one file in sections/:
// it imports what it uses from here and calls `section(name, run)`.

import { chromium } from "playwright-core";
import { chromiumEnv, findChromium } from "../chromium.mjs";
import { ANNOTATIONS_KEY, BASE, DENSITY, VERBOSE } from "./env.mjs";

export * from "./env.mjs";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  if (!ok || VERBOSE)
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  — ${detail}` : ""}`);
}

// Video takes: accept the "share this tab" prompt automatically.
const browser = await chromium.launch({
  executablePath: findChromium(),
  env: chromiumEnv(), // a short TMPDIR for its socket (chromium.mjs)
  args: [
    "--auto-accept-this-tab-capture",
    "--auto-select-tab-capture-source-by-title=Motion test page",
    // The browser's own scale factor: Playwright's emulated deviceScaleFactor
    // doesn't show the doubled distances, and an emulated viewport would hide them.
    ...(DENSITY > 1 ? [`--force-device-scale-factor=${DENSITY}`, "--window-size=1200,900"] : []),
  ],
});
const context = await browser.newContext({
  viewport: DENSITY > 1 ? null : { width: 1200, height: 900 },
});
await context.grantPermissions(["clipboard-read", "clipboard-write"], {
  origin: new URL(BASE).origin,
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => {
  // Agentation 3.1.2 logs the passive-listener error itself, from its drag-area select.
  if (m.type() === "error" && !/404|favicon|inside passive event listener/.test(m.text()))
    errors.push(m.text());
  if (m.type() === "warning" && m.text().includes("[motion-inspector]")) errors.push(m.text());
});

const engine = (fn, arg) => page.evaluate(fn, arg);
const state = () => engine(() => window.__motionInspector.getState());
const wait = (ms) => page.waitForTimeout(ms);
const setSpeed = (s) => engine((s) => window.__motionInspector.setSpeed(s), s);
/** A take copy's Sequence, its heading left off: one line per input, its motions under it. */
const sequenceOf = (text) => text.split(/^## Sequence.*$/m)[1]?.split("\n\n")[1] ?? "";
/** The Sequence's input lines. */
const sequenceInputs = (text) =>
  sequenceOf(text)
    .split("\n")
    .filter((l) => l.startsWith("- "));
/** Each motion line's span in take time, [start, end] ms, in a part of a Sequence. */
const spansIn = (lines) =>
  Array.from(lines.matchAll(/^  - (\d+)–(\d+)ms /gm), (m) => [Number(m[1]), Number(m[2])]);
/** Each motion line's span in a copy's Sequence. */
const motionSpans = (text) => spansIn(sequenceOf(text));
// waitForFunction polls with the page's rAF/setTimeout, which are frozen on the timeline: poll from here.
const until = async (fn, timeout = 5000) => {
  const end = Date.now() + timeout;
  while (!(await page.evaluate(fn))) {
    if (Date.now() > end) throw new Error(`timed out: ${fn}`);
    await wait(50);
  }
};

// Helpers more than one section uses.
const inPanel = (sel) => page.locator(`[data-motion-inspector] ${sel}`);
// The bar's buttons that show, in order (narrow phones hide detail with CSS).
const barButtons = (p = page) =>
  p.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".content button"),
    ]
      .filter((b) => b.offsetParent)
      .map((b) => b.getAttribute("aria-label")),
  );
const SLIM = ["Record", "Freeze", "Speed 1×", "Inspect", "Annotate"];
const EXPANDED = [...SLIM, "Detail level: Moderate", "Copy animation state", "More"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// What the inspector's own shadow root holds.
const shadowHas = (sel) =>
  page.evaluate(
    (sel) => !!document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(sel),
    sel,
  );
const shadowText = (sel) =>
  page.evaluate(
    (sel) =>
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(sel)
        ?.textContent ?? null,
    sel,
  );
const liftCard = page.locator(".card").first();
// How far up (px) the first element matching `selector` sits from its resting place.
const liftOf = (selector) =>
  engine(
    (selector) => -new DOMMatrix(getComputedStyle(document.querySelector(selector)).transform).m42,
    selector,
  );
const cardLift = () => liftOf(".card");
const liftLine = (copy) =>
  copy.match(/transform: [^\n]*\[none → [^\n]*/)?.[0] ?? "no lift in the copy";
// Records a hover on the first card and leaves the take on the timeline, at the lift's peak.
const hoverTake = async (afterHover = async () => wait(500)) => {
  await page.mouse.move(5, 5);
  await liftCard.scrollIntoViewIfNeeded();
  await engine(() => window.__motionInspector.startRecording());
  await liftCard.hover();
  await afterHover();
  await engine(() => window.__motionInspector.stopRecording());
  const hoverAt = (await state()).replay.markers[0];
  await engine((t) => window.__motionInspector.seek(t), hoverAt + 140);
  return {
    hoverAt,
    lift: await cardLift(),
    copy: await engine(() => window.__motionInspector.buildExport([], "moderate")),
  };
};
// A section run alone starts on a page with no annotation; the bar's detail, copy and ⋯
// show only once there is one. Saves one on a card through Agentation, as "bar" does.
const saveAnnotationIfNone = async () => {
  const count = await engine(
    (key) => JSON.parse(localStorage.getItem(key) ?? "[]").length,
    ANNOTATIONS_KEY,
  );
  if (count > 0) return;
  await page.keyboard.press("Shift+KeyA");
  await wait(400);
  await page.locator(".card").nth(1).click();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("a saved note");
  await page.keyboard.press("Enter");
  await wait(400);
  await page.keyboard.press("Shift+KeyA");
  await wait(700);
};
// The data-pick name of the element under the overlay box `selector`; "other" for
// an element with no name, null when nothing is outlined.
const outlinedBy = (selector, on = page) =>
  on.evaluate((selector) => {
    const box = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(selector);
    if (!box) return null;
    const o = box.getBoundingClientRect();
    const same = (el) => {
      const r = el.getBoundingClientRect();
      return ["left", "top", "width", "height"].every((k) => Math.abs(r[k] - o[k]) < 0.5);
    };
    return [...document.querySelectorAll("[data-pick]")].find(same)?.dataset.pick ?? "other";
  }, selector);

// The sections, as their files register them.
const sections = [];
const section = (name, run) => sections.push({ name, run });

export {
  browser,
  context,
  page,
  errors,
  engine,
  state,
  wait,
  setSpeed,
  sequenceOf,
  sequenceInputs,
  spansIn,
  motionSpans,
  until,
  inPanel,
  barButtons,
  SLIM,
  EXPANDED,
  same,
  shadowHas,
  shadowText,
  liftCard,
  liftOf,
  cardLift,
  liftLine,
  hoverTake,
  saveAnnotationIfNone,
  outlinedBy,
  results,
  check,
  sections,
  section,
};
