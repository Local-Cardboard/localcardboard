// Browser checks for the motion inspector (src/dev/motion-inspector/README.md),
// in headless Chromium against the inspector's test page, /motion-test. Run it
// after any change to the inspector or its wiring (src/instrumentation-client.ts,
// the root layout, wants.ts).
//
//   npm run motion:check
//
// Every check runs twice, side by side: at screen density 1, and at a real
// density of 2 (a Retina screen), where Chromium reports a transition's
// distances doubled (README.md, "Density"). MOTION_CHECK_DENSITY=1 or =2 runs
// one of the two.
//
// The checks are in named sections (`section("touch", …)` below). A full run takes
// about four minutes; MOTION_CHECK_ONLY=touch,zoom runs just those sections, each
// from a fresh page, in seconds. Use it while working on one part, then run the
// whole thing once before committing. A section that throws or hangs stops the run
// as a failed check that names the section and the last check it reached.
//
// A check that fails now and then: MOTION_CHECK_REPEAT=20 runs everything asked
// for that many times and prints how often each check failed, with its last
// failure text. Pair it with MOTION_CHECK_ONLY; twenty full runs take over an hour.
// Timing checks fail more on a busy machine, and the two densities side by side
// are half of that: MOTION_CHECK_SERIAL=1 runs density 1, then density 2. Set it
// when something else heavy is running (another builder's checks, `npm test`),
// and before calling a check flaky.
//
// It uses the dev server already on 127.0.0.1:3000, and starts one for the run
// when there is none. MOTION_CHECK_URL points it at a dev server elsewhere.
// CHROMIUM_PATH picks the browser; otherwise the newest Chromium under
// ~/.cache/ms-playwright. It prints the checks that fail and a count, and exits 1
// on any failure; MOTION_CHECK_VERBOSE=1 prints every check. It runs no part of
// `npm test` or CI: it needs a dev server and a browser.
//
// Plain JavaScript, copied from ~/agentation-motion's scripts/smoke.mjs: its
// page-side functions are too loosely typed for this repo's TypeScript settings.
// Waits poll from Node, because a frozen page's own timers are frozen too.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { findChromium } from "./chromium.mjs";
import { motionInspector } from "../dev/motion-inspector/playwright.ts";

const BASE = process.env.MOTION_CHECK_URL ?? "http://127.0.0.1:3000";
const TEST_PAGE = `${BASE}/motion-test`;
// Agentation keeps a page's annotations under its path.
const ANNOTATIONS_KEY = "feedback-annotations-/motion-test";
const VERBOSE = !!process.env.MOTION_CHECK_VERBOSE;
// Unset: this process only starts one run per density (below).
const DENSITY = process.env.MOTION_CHECK_DENSITY ? Number(process.env.MOTION_CHECK_DENSITY) : null;
const REPEAT = Math.max(1, Number(process.env.MOTION_CHECK_REPEAT) || 1);
const SERIAL = !!process.env.MOTION_CHECK_SERIAL;
// Set on the runs this process starts, one per density and repeat.
const IS_RUN = !!process.env.MOTION_CHECK_RUN;

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  if (!ok || VERBOSE)
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  — ${detail}` : ""}`);
}

// The dev server: the one already running, or one of our own for this run.
const serverUp = () =>
  fetch(TEST_PAGE).then(
    (r) => r.ok,
    () => false,
  );
let ownServer = null;
if (!(await serverUp())) {
  if (process.env.MOTION_CHECK_URL) throw new Error(`No dev server answers at ${TEST_PAGE}.`);
  // Its own process group, so stopping it takes Next's child processes too.
  ownServer = spawn("npx", ["next", "dev", "-H", "127.0.0.1", "-p", "3000"], {
    detached: true,
    stdio: "ignore",
  });
  const giveUp = Date.now() + 90_000;
  while (!(await serverUp())) {
    if (Date.now() > giveUp) {
      process.kill(-ownServer.pid);
      throw new Error(
        "The dev server didn't answer within 90s. Is port 3000 taken by something else?",
      );
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

if (!IS_RUN && (DENSITY === null || REPEAT > 1)) {
  const densities = DENSITY === null ? [1, 2] : [DENSITY];
  // Per density, each check that failed: how often, and its last failure text.
  const failures = new Map(densities.map((d) => [d, new Map()]));
  const run = (density, round) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
        env: {
          ...process.env,
          MOTION_CHECK_DENSITY: String(density),
          MOTION_CHECK_URL: BASE,
          MOTION_CHECK_RUN: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const tag =
        REPEAT > 1 ? `[density ${density}, run ${round}/${REPEAT}]` : `[density ${density}]`;
      let sawFail = false;
      let errorLine = "";
      for (const stream of [child.stdout, child.stderr])
        createInterface({ input: stream }).on("line", (line) => {
          const failed = /^FAIL (.*?)(?: {2}— (.*))?$/.exec(line);
          // The error's own line, not Node's version line after the stack.
          if (!errorLine && /^\w*Error\b/.test(line.trim())) errorLine = line.trim().slice(0, 200);
          if (failed) {
            sawFail = true;
            const seen = failures.get(density).get(failed[1]) ?? { count: 0, detail: "" };
            failures
              .get(density)
              .set(failed[1], { count: seen.count + 1, detail: failed[2] ?? "" });
          }
          // A repeat prints each run's count, then the table below.
          if (REPEAT === 1 || !failed) console.log(`${tag} ${line}`);
        });
      child.on("exit", (code) => {
        // A run that stopped before any check (no Chromium, an unknown section) prints no FAIL line.
        if (code !== 0 && !sawFail) {
          const name = `the run itself (exit ${code ?? "signal"}, no FAIL line)`;
          const seen = failures.get(density).get(name) ?? { count: 0, detail: "" };
          failures.get(density).set(name, { count: seen.count + 1, detail: errorLine });
        }
        resolve(code ?? 1);
      });
    });
  const codes = [];
  for (let round = 1; round <= REPEAT; round++) {
    if (SERIAL) for (const d of densities) codes.push(await run(d, round));
    else codes.push(...(await Promise.all(densities.map((d) => run(d, round)))));
  }
  if (ownServer) process.kill(-ownServer.pid);
  if (REPEAT > 1) {
    const rows = densities.flatMap((d) =>
      Array.from(failures.get(d), ([name, f]) => ({ d, name, ...f })),
    );
    console.log(
      rows.length
        ? `\nFailed at least once in ${REPEAT} runs:`
        : `\nNo check failed in ${REPEAT} runs.`,
    );
    for (const r of rows.sort((a, b) => b.count - a.count))
      console.log(
        `  [density ${r.d}] ${r.count}/${REPEAT}  ${r.name}${r.detail ? `  — ${r.detail}` : ""}`,
      );
  }
  process.exit(codes.some((code) => code !== 0) ? 1 : 0);
}

// Video takes: accept the "share this tab" prompt automatically.
const browser = await chromium.launch({
  executablePath: findChromium(),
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

// The checks, in sections. A full run takes them in order on one page, each
// starting where the one before left off; MOTION_CHECK_ONLY runs only the named
// ones, each from a fresh load of the test page (runSections, below).
const sections = [];
const section = (name, run) => sections.push({ name, run });
const ONLY = process.env.MOTION_CHECK_ONLY?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// The slowest section, "bar", takes about 40s.
const SECTION_LIMIT_MS = 90_000;

// Runs the sections; a section that throws or outlasts SECTION_LIMIT_MS ends the
// run as a failed check naming it and the last check it reached.
async function runSections() {
  const names = sections.map((s) => s.name);
  const unknown = (ONLY ?? []).filter((n) => !names.includes(n));
  if (unknown.length)
    throw new Error(`No section ${unknown.join(", ")}. Sections: ${names.join(", ")}.`);
  for (const s of sections) {
    if (ONLY && !ONLY.includes(s.name)) continue;
    if (ONLY) {
      await page.goto(TEST_PAGE);
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
      await wait(1500); // let Agentation mount and the 1s patch check run
    }
    const started = Date.now();
    let timer;
    const problem = await Promise.race([
      s.run().then(
        () => null,
        (e) => (process.env.MOTION_CHECK_DEBUG ? e.message : e.message.split("\n")[0]),
      ),
      new Promise((resolve) => {
        timer = setTimeout(
          () => resolve(`still running after ${SECTION_LIMIT_MS / 1000}s`),
          SECTION_LIMIT_MS,
        );
      }),
    ]);
    clearTimeout(timer);
    if (VERBOSE) console.log(`---- ${s.name}: ${((Date.now() - started) / 1000).toFixed(1)}s`);
    if (problem) {
      const last = results.at(-1)?.name ?? "none";
      check(`section "${s.name}" runs to its end`, false, `${problem}; last check: ${last}`);
      return;
    }
  }
}

// ---------------------------------------------------------------- wiring: which pages get the inspector
section("wiring", async () => {
  const hasEngine = () => page.evaluate(() => "__motionInspector" in window);
  const hasBar = () =>
    page.evaluate(() => document.querySelector("[data-motion-inspector]") !== null);
  await page.goto(`${BASE}/`);
  await page.waitForLoadState("load");
  await wait(300);
  check("the site's home page gets no inspector", !(await hasEngine()) && !(await hasBar()));
  await page.goto(`${BASE}/?motion`);
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  check("?motion turns it on for any page", await hasEngine());
  await page.goto(`${BASE}/preview`);
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  check("/preview gets the engine and the bar", await hasEngine());

  await page.goto(TEST_PAGE);
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  await wait(1500); // let Agentation mount and the 1s patch check run
});

// ---------------------------------------------------------------- panel
section("bar", async () => {
  const panel = page.locator("[data-motion-inspector] .panel");
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(400);
  const box = await panel.boundingBox();
  const windowHeight = await page.evaluate(() => innerHeight); // the real window's, at density 2
  check(
    "one bar, centered at the bottom",
    box && Math.abs(box.x + box.width / 2 - 600) <= 2 && box.y > windowHeight - 100,
    JSON.stringify(box),
  );
  const idleButtons = await barButtons();
  check(
    "idle bar with no annotation: record, freeze, speed, inspect | annotate",
    same(idleButtons, SLIM),
    JSON.stringify(idleButtons),
  );
  check(
    "Agentation's own toolbar is hidden (our bar drives it)",
    await page.evaluate(
      () =>
        getComputedStyle(
          document
            .querySelector("agentation-toolbar")
            .shadowRoot.querySelector("[data-agentation-toolbar]"),
        ).visibility === "hidden",
    ),
  );
  await inPanel("button[aria-label='Record']").hover();
  await wait(100);
  check(
    "hover shows an instant tooltip with the shortcut",
    (await inPanel(".tip").textContent()) === "Record⇧R",
  );
  await page.mouse.move(600, 300);
  // Straight from the page onto a button, in one step: a quick mouse skips the bar's
  // 2px edge, and the tooltip must still come.
  const freezeAt = await inPanel("button[aria-label='Freeze']").boundingBox();
  await page.mouse.move(freezeAt.x + freezeAt.width / 2, freezeAt.y + freezeAt.height / 2);
  await wait(100);
  check(
    "a pointer arriving straight from the page gets the tooltip too",
    (await inPanel(".tip").count()) === 1 && (await inPanel(".tip").textContent()) === "Freeze⌥P",
    `${await inPanel(".tip").count()}`,
  );
  await page.mouse.move(600, 300);
  // The speed menu from the keyboard: arrows move through it, Escape hands focus back.
  const focusedInBar = () =>
    page.evaluate(() => {
      const a = document.querySelector("[data-motion-inspector]").shadowRoot.activeElement;
      return a ? (a.getAttribute("aria-label") ?? a.textContent) : null;
    });
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label^='Speed']")
      .focus(),
  );
  await page.keyboard.press("Enter");
  await wait(150);
  await page.keyboard.press("ArrowDown");
  const menuFirst = await focusedInBar();
  await page.keyboard.press("ArrowDown");
  const menuSecond = await focusedInBar();
  await page.keyboard.press("ArrowUp");
  const menuBack = await focusedInBar();
  await page.keyboard.press("Escape");
  await wait(100);
  const afterEscape = await focusedInBar();
  check(
    "speed menu by keyboard: ↓ and ↑ move through the speeds, Escape closes it and returns focus to Speed",
    menuFirst === "1×normal" &&
      menuSecond === "0.5×" &&
      menuBack === "1×normal" &&
      afterEscape === "Speed 1×" &&
      (await inPanel(".menu").count()) === 0,
    JSON.stringify({ menuFirst, menuSecond, menuBack, afterEscape }),
  );
  // Choosing a speed from the keyboard hands focus back to Speed too.
  await page.keyboard.press("Enter");
  await wait(150);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await wait(100);
  const afterPick = await focusedInBar();
  await setSpeed(1);
  check("a speed chosen by keyboard returns focus to Speed", afterPick === "Speed 0.5×", afterPick);
  // With Inspect on, the menu's arrows are the menu's: the outline doesn't step out.
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(600, 300);
  await wait(200);
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label^='Speed']")
      .focus(),
  );
  await page.keyboard.press("Enter");
  await wait(150);
  for (const key of ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowUp"]) await page.keyboard.press(key);
  const stepsInMenu = await engine(() => window.__motionInspector.stepped.levels);
  await page.keyboard.press("Escape");
  await wait(100);
  await page.keyboard.press("Shift+KeyI");
  check(
    "with Inspect on, ↑ and ↓ in the speed menu don't step the outline",
    stepsInMenu === 0,
    `${stepsInMenu} steps`,
  );
  // Inspect switched on by a click leaves focus on its button: ↑ still steps out.
  await inPanel("button[aria-label='Inspect']").click();
  await page.mouse.move(600, 300);
  await wait(200);
  await page.keyboard.press("ArrowUp");
  const stepsFromButton = await engine(() => window.__motionInspector.stepped.levels);
  await inPanel("button[aria-label='Inspect']").click();
  await page.mouse.move(600, 300);
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  check(
    "with focus on a bar button and no menu open, ↑ still steps the outline out",
    stepsFromButton === 1,
    `${stepsFromButton} steps`,
  );
  // Only a shortcut switches the bar's motion off: not Shift alone, not a letter typed on the page.
  const instantAfter = async (key) => {
    await page.keyboard.press(key);
    return page.evaluate(() =>
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .hasAttribute("data-instant"),
    );
  };
  await wait(500);
  const instantShift = await instantAfter("Shift");
  await wait(500);
  const instantLetter = await instantAfter("KeyX");
  await wait(500);
  check(
    "Shift alone, or a key that is no shortcut, leaves the bar's morph and fade on",
    !instantShift && !instantLetter,
    JSON.stringify({ instantShift, instantLetter }),
  );
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  // The bar's look with a mouse and keyboard (the desktop look list, #257).
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='Record']")
      .focus(),
  );
  await page.keyboard.press("Tab");
  await wait(100);
  check(
    "a button focused from the keyboard shows its tooltip too",
    (await focusedInBar()) === "Freeze" &&
      (await inPanel(".tip").count()) === 1 &&
      (await inPanel(".tip").textContent()) === "Freeze⌥P",
    `${await focusedInBar()}, ${await inPanel(".tip").count()} tooltip`,
  );
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  const look = await page.evaluate(() => {
    const r = document.querySelector("[data-motion-inspector]").shadowRoot;
    const a = r.querySelector("button[aria-label='Record']").getBoundingClientRect();
    const b = r.querySelector("button[aria-label='Freeze']").getBoundingClientRect();
    const at = (x, y) =>
      r.elementFromPoint(x, y)?.closest("button")?.getAttribute("aria-label") ?? null;
    return {
      // The 2px strip between two buttons, and the bar's 2px edge above one.
      between: at((a.right + b.left) / 2, a.top + a.height / 2),
      edge: at(a.left + a.width / 2, a.top - 1),
    };
  });
  check(
    "no dead strips: the gap between two buttons and the bar's edge above a button press a button",
    look.between !== null && look.edge === "Record",
    JSON.stringify(look),
  );
  const freezeBox = await inPanel("button[aria-label='Freeze']").boundingBox();
  await page.mouse.move(freezeBox.x + 16, freezeBox.y + 16);
  await page.mouse.down();
  await wait(200);
  const pressed = await inPanel("button[aria-label='Freeze']").evaluate(
    (b) => getComputedStyle(b).transform,
  );
  await page.mouse.up();
  await wait(200);
  await page.keyboard.press("Alt+KeyP"); // the press froze the page: undo it
  check("a pressed button scales to 0.97", pressed === "matrix(0.97, 0, 0, 0.97, 0, 0)", pressed);
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(600, 300);
  await wait(250);
  const background = () =>
    inPanel("button[aria-label='Inspect']").evaluate((b) => getComputedStyle(b).backgroundColor);
  const onRest = await background();
  await inPanel("button[aria-label='Speed 1×']").hover();
  await inPanel("button[aria-label='Inspect']").hover();
  await wait(250);
  const onHover = await background();
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(600, 300);
  check("a toggle that is on still answers to hover", onRest !== onHover, `${onRest} / ${onHover}`);
  // A shortcut changes the bar at once: no morph, no fade. A click keeps both.
  await page.keyboard.press("Shift+KeyR");
  const byKey = [];
  for (let i = 0; i < 12; i++) {
    byKey.push(
      await page.evaluate(() => {
        const r = document.querySelector("[data-motion-inspector]").shadowRoot;
        const m = /inset\(\S+ (\S+)px/.exec(getComputedStyle(r.querySelector(".clip")).clipPath);
        return [
          m ? Math.round(Number(m[1])) : null,
          getComputedStyle(r.querySelector(".content")).opacity,
        ];
      }),
    );
    await wait(16);
  }
  await page.keyboard.press("Shift+KeyR");
  await wait(400);
  await engine(() => window.__motionInspector.exitReplay());
  await wait(500);
  const insetsByKey = [...new Set(byKey.map((f) => f[0]).filter((x) => x !== null))];
  check(
    "a shortcut changes the bar at once: no morph and no fade",
    insetsByKey.length <= 1 && byKey.every((f) => f[1] === "1"),
    JSON.stringify(byKey),
  );

  // ---------------------------------------------------------------- the slim idle bar
  // Detail, copy and ⋯ show when there is something to copy: Annotate on, an
  // annotation on this page, or a take on the timeline.
  const clipInsets = () =>
    page.evaluate(() => {
      const clip = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".clip");
      const m = /inset\(\S+ (\S+)px/.exec(getComputedStyle(clip).clipPath);
      return m ? Number(m[1]) : null;
    });
  const slimWidth = (await inPanel(".clip").boundingBox()).width;
  await inPanel("button[aria-label='Annotate']").click();
  // The morph: the bar takes the wider size at once and a clip-path inset opens to it.
  const openInsets = [];
  for (let i = 0; i < 25; i++) {
    openInsets.push(await clipInsets());
    await wait(16);
  }
  await wait(400);
  const expandedButtons = await barButtons();
  const expandedWidth = (await inPanel(".clip").boundingBox()).width;
  check(
    "Annotate on: detail, copy and ⋯ appear",
    same(expandedButtons, EXPANDED),
    `${expandedButtons}`,
  );
  const side = (expandedWidth - slimWidth) / 2;
  check(
    "…with the bar's morph, not a jump between the two widths",
    expandedWidth > slimWidth + 80 && openInsets.some((x) => x !== null && x > 1 && x < side - 1),
    `${slimWidth} → ${expandedWidth}, insets ${openInsets.filter((x) => x !== null).map(Math.round)}`,
  );
  // A button hovered while the bar is shrinking: the bar settles to its new width
  // under a still pointer, and the tooltip must still sit over its button.
  await page.keyboard.press("Shift+KeyA"); // Annotate off: the bar starts to slim
  for (let i = 0; i < 80 && (await clipInsets()) === null; i++) await wait(10); // …and is slimming
  await inPanel("button[aria-label='Record']").hover();
  await inPanel("button[aria-label='Freeze']").hover();
  await wait(700);
  const tipOff = await page.evaluate(() => {
    const r = document.querySelector("[data-motion-inspector]").shadowRoot;
    const t = r.querySelector(".tip")?.getBoundingClientRect();
    const b = r.querySelector("button[aria-label='Freeze']").getBoundingClientRect();
    return t ? Math.round(t.left + t.width / 2 - (b.left + b.width / 2)) : null;
  });
  check(
    "a tooltip stays over its button when the bar settles to a new width under it",
    tipOff !== null && Math.abs(tipOff) <= 1,
    `${tipOff}px off`,
  );
  await page.mouse.move(600, 300);
  await inPanel("button[aria-label='Annotate']").click();
  await wait(700);
  // A tooltip on a button that is about to leave must leave with it.
  await inPanel("button[aria-label='Annotate']").hover();
  await inPanel("button[aria-label='Copy animation state']").hover();
  await wait(100);
  const copyTip = await inPanel(".tip").textContent();
  await page.keyboard.press("Shift+KeyA");
  const closeInsets = [];
  for (let i = 0; i < 25; i++) {
    closeInsets.push(await clipInsets());
    await wait(16);
  }
  await wait(400);
  check(
    "Annotate off again with no annotation: five buttons",
    same(await barButtons(), SLIM),
    `${await barButtons()}`,
  );
  check(
    "…the bar slims at once for a shortcut, and the tooltip of a button that left goes with it",
    copyTip === "Copy⇧C" &&
      (await inPanel(".tip").count()) === 0 &&
      // ⇧A is a shortcut: the bar slims at once, with no shape in between.
      closeInsets.every((x) => x === null || x >= side - 1),
    `${copyTip}, insets ${closeInsets.filter((x) => x !== null).map(Math.round)}`,
  );
  await page.mouse.move(600, 300); // off the bar: a hovered button's tooltip comes first
  await page.keyboard.press("Shift+KeyD");
  const slimDetail = (await state()).detail;
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+KeyD"); // back round to Moderate
  await page.keyboard.press("Shift+KeyC");
  await wait(300);
  check(
    "⇧D and ⇧C work from the five-button bar",
    slimDetail === "detailed" &&
      (await state()).detail === "moderate" &&
      ((await engine(() => window.__motionInspector.lastCopy))?.text ?? "").startsWith(
        "# Animation State",
      ) &&
      ((await inPanel(".tip").textContent()) ?? "").startsWith("Copied"),
    `${slimDetail}`,
  );
  await wait(1900); // the "Copied" tooltip goes

  // ---------------------------------------------------------------- shortcuts: speed and detail
  await page.keyboard.press("Shift+KeyS");
  await page.keyboard.press("Shift+KeyS");
  check(
    "⇧S cycles 1 → 0.5 → 0.25",
    (await state()).speed === 0.25,
    `speed ${(await state()).speed}`,
  );
  const detail0 = (await state()).detail;
  await page.keyboard.press("Shift+KeyD");
  check(
    "⇧D cycles detail level",
    (await state()).detail !== detail0,
    `${detail0} → ${(await state()).detail}`,
  );
  await engine(() => window.__motionInspector.setDetail("moderate"));
  await setSpeed(1);

  // ---------------------------------------------------------------- speed: CSS transitions before their first frame
  await page.click(".account-trigger");
  await wait(700);
  await setSpeed(0.25);
  const menuRates = await engine(async () => {
    document.querySelector(".account-trigger").click(); // close
    await Promise.resolve();
    await new Promise((r) => queueMicrotask(r)); // MutationObserver flush has run
    return document
      .querySelector(".menu")
      .getAnimations()
      .map((a) => Animation.prototype.__motionInspectorRate.get.call(a)); // the browser's rate
  });
  check(
    "0.25×: menu close transitions get rate 0.25 before their first frame (the browser's; the page reads 1)",
    menuRates.length === 2 && menuRates.every((r) => r === 0.25),
    JSON.stringify(menuRates),
  );
  await wait(2200);

  // ---------------------------------------------------------------- speed: Web Animations
  await page.click("text=Show toast");
  await page.waitForSelector("[data-toast]");
  await wait(50);
  const toastRates = await engine(
    () =>
      document
        .querySelector("[data-toast]")
        .getAnimations()
        .map((a) => Animation.prototype.__motionInspectorRate.get.call(a)), // the browser's rate
  );
  check(
    "0.25×: element.animate() toast gets rate 0.25",
    toastRates.length > 0 && toastRates.every((r) => r === 0.25),
    JSON.stringify(toastRates),
  );

  // ---------------------------------------------------------------- speed: rAF + performance.now
  const rafX = () =>
    engine(
      () => new DOMMatrix(getComputedStyle(document.querySelector("[data-raf-box]")).transform).m41,
    );
  await setSpeed(1);
  await page.click("text=Run rAF box");
  await wait(400);
  const raf1 = await rafX();
  await wait(900);
  await page.click("text=Run rAF box"); // runs back to 0
  await wait(1300);
  await setSpeed(0.25);
  await page.click("text=Run rAF box");
  await wait(400);
  const raf025 = await rafX();
  check(
    "0.25×: rAF box moves slower (virtual clock)",
    raf025 > 10 && raf025 < raf1 * 0.6,
    `x after 400ms: 1× ${raf1.toFixed(0)}px, 0.25× ${raf025.toFixed(0)}px`,
  );
  await setSpeed(1);
  await wait(1200);

  // ---------------------------------------------------------------- speed: Framer Motion spring
  const springX = () =>
    engine(
      () =>
        new DOMMatrix(getComputedStyle(document.querySelector("[data-spring-box]")).transform).m41,
    );
  // Sample early: this spring overshoots, so later samples can coincide.
  await page.click("text=Toggle spring");
  await wait(60);
  const spring1 = await springX();
  await wait(1500);
  await page.click("text=Toggle spring"); // back to 0
  await wait(1500);
  await setSpeed(0.25);
  await page.click("text=Toggle spring");
  await wait(60);
  const spring025 = await springX();
  check(
    "0.25×: Framer Motion spring moves slower",
    spring1 > 5 && spring025 < spring1 * 0.5,
    `x after 60ms: 1× ${spring1.toFixed(0)}px, 0.25× ${spring025.toFixed(0)}px`,
  );
  await setSpeed(1);
  await wait(1500);
  await page.click("text=Toggle spring");
  await wait(1500);

  // ---------------------------------------------------------------- speed: setTimeout waits for the slowed exit
  await setSpeed(0.25);
  await page.click("[data-notice] >> text=Dismiss");
  await wait(600); // 150ms of virtual time; the 300ms timer must not have fired
  const noticeMid = await engine(() => {
    const n = document.querySelector("[data-notice]");
    return n ? Number(getComputedStyle(n).opacity) : null;
  });
  check(
    "0.25×: notice still mid-exit at 600ms real (timer slowed too)",
    noticeMid !== null && noticeMid > 0.05,
    `opacity ${noticeMid}`,
  );
  await wait(900);
  check(
    "0.25×: notice removed after ~1200ms real",
    (await engine(() => !document.querySelector("[data-notice]"))) === true,
  );
  await setSpeed(1);
  await page.click("text=Show notice again");

  // ---------------------------------------------------------------- freeze (Alt+P)
  await page.click(".account-trigger");
  await wait(700);
  await page.click(".account-trigger");
  await wait(150);
  await page.keyboard.press("Alt+KeyP");
  check("Alt+P freezes", (await state()).frozen === true);
  await wait(50);
  check(
    "frozen: a shield keeps hover and clicks off the page (⇧I lifts it)",
    await page.evaluate(
      () => !!document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
    ),
  );
  check(
    "frozen: our bar stays above the shield",
    await page.evaluate(() => {
      const host = document.querySelector("[data-motion-inspector]");
      const b = host.shadowRoot.querySelector("[aria-label='Annotate']").getBoundingClientRect();
      return (
        host.shadowRoot
          .elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)
          ?.closest("button")
          ?.getAttribute("aria-label") === "Annotate"
      );
    }),
  );
  await page.keyboard.press("Shift+KeyI");
  // The menu's own padding: over an item, the item is picked.
  const mb = await engine(() => {
    const r = document.querySelector(".menu").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 2 };
  });
  await page.mouse.move(mb.x, mb.y);
  await wait(400);
  const hoverCard = await page.evaluate(
    () =>
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".inspect-card")
        ?.textContent ?? "",
  );
  check(
    "⇧I inspect: hovering the frozen menu shows its outline and live opacity",
    hoverCard.includes("Account menu") &&
      /opacity/.test(hoverCard) &&
      (await page.evaluate(
        () =>
          !!document
            .querySelector("[data-motion-inspector]")
            .shadowRoot.querySelector(".inspect-box"),
      )),
    hoverCard.slice(0, 120),
  );
  await page.keyboard.press("Shift+KeyI");
  await page.mouse.move(5, 5);
  const f1 = await engine(() => ({
    opacity: Number(getComputedStyle(document.querySelector(".menu")).opacity),
    times: document
      .querySelector(".menu")
      .getAnimations()
      .map((a) => a.currentTime),
  }));
  await wait(500);
  const f2 = await engine(() => ({
    opacity: Number(getComputedStyle(document.querySelector(".menu")).opacity),
    times: document
      .querySelector(".menu")
      .getAnimations()
      .map((a) => a.currentTime),
  }));
  check(
    "freeze keeps the menu mid-fade (transitions paused, not cancelled)",
    f1.times.length === 2 &&
      f2.opacity > 0 &&
      f2.opacity < 1 &&
      JSON.stringify(f1.times) === JSON.stringify(f2.times),
    `opacity ${f2.opacity.toFixed(3)}, currentTime ${f2.times.map((t) => Math.round(t)).join("/")}`,
  );
  const held = await engine(async () => {
    let fired = false;
    setTimeout(() => (fired = true), 30);
    await new Promise((r) => window.__motionInspectorReal.setTimeout(r, 200));
    const a = [Date.now(), Date.now(), Date.now()];
    return { fired, unique: a[0] < a[1] && a[1] < a[2] };
  });
  check("frozen: setTimeout is held", held.fired === false);
  check("frozen: Date.now() still unique per call (Agentation IDs)", held.unique);
  await page.keyboard.press("Alt+KeyP");
  await wait(800);
  check(
    "unfreeze: the fade finishes",
    (await engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity))) === 0,
  );

  // ---------------------------------------------------------------- Agentation: pause button and P go to our freeze
  await page.keyboard.press("Control+Shift+KeyF");
  await wait(400);
  check(
    "Agentation toolbar opens",
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "true",
    ),
  );
  await engine(() =>
    document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector('button[aria-label="Pause animations"]')
      .click(),
  ); // hidden, but still wired
  const pauseBtn = await engine(() => ({
    frozen: window.__motionInspector.getState().frozen,
    agentationStyle: !!document.getElementById("feedback-freeze-styles"),
  }));
  check(
    "Agentation's pause button → our freeze, its own pause not run",
    pauseBtn.frozen && !pauseBtn.agentationStyle,
    JSON.stringify(pauseBtn),
  );
  await engine(() =>
    document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector('button[aria-label="Pause animations"]')
      .click(),
  ); // hidden, but still wired
  check("…and clicking it again unfreezes", (await state()).frozen === false);
  await page.keyboard.press("KeyP");
  const pKey = await engine(() => ({
    frozen: window.__motionInspector.getState().frozen,
    agentationStyle: !!document.getElementById("feedback-freeze-styles"),
  }));
  check(
    "Agentation's P key → our freeze",
    pKey.frozen && !pKey.agentationStyle,
    JSON.stringify(pKey),
  );
  await page.keyboard.press("KeyP");

  // ---------------------------------------------------------------- annotation 1: hover card, nothing running
  const card = page.locator(".card").nth(1);
  await card.hover();
  await wait(1300); // past the 1s window in which a finished transition still shows "@ done"
  await card.click();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300); // Agentation focuses the note box after it opens
  const before = await state();
  await page.keyboard.type("Slow Down, Copy Later");
  check(
    "typing capitals in Agentation's note box doesn't trigger ⇧S/⇧D/⇧C",
    JSON.stringify(await state()) === JSON.stringify(before),
  );
  await page.keyboard.press("Control+A");
  await page.keyboard.type("lift it a bit more");
  await page.keyboard.press("Enter");
  await wait(400);

  // ---------------------------------------------------------------- annotation 2: closing menu, frozen, at 0.25×
  await page.keyboard.press("Control+Shift+KeyF"); // close toolbar so clicks reach the app
  await wait(300);
  await setSpeed(0.25);
  await page.click(".account-trigger");
  await wait(2500);
  await page.click(".account-trigger");
  await wait(1200); // ~300ms of virtual time
  await page.keyboard.press("Alt+KeyP");
  await page.keyboard.press("Control+Shift+KeyF");
  await wait(300);
  const menuBox = await page.locator(".menu").boundingBox();
  await page.mouse.click(menuBox.x + menuBox.width / 2, menuBox.y + 20);
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300); // Agentation focuses the note box after it opens
  await page.keyboard.type("feels heavy on the way out");
  await page.keyboard.press("Enter");
  await wait(400);

  const captures = await engine(() => window.__motionInspector.captures.all());
  check(
    "two annotations captured at the click",
    captures.length === 2 && captures.every((c) => c.capturedAt === "click"),
    captures.map((c) => `${c.capturedAt}:${c.comment}`).join(", "),
  );

  // ---------------------------------------------------------------- one block per annotation (#264)
  // The copy is ours alone: Agentation's block is gone, so each comment appears once.
  const copies = async (press) => {
    const n = (await state()).copyCount;
    await press();
    await wait(500);
    const last = await engine(() => window.__motionInspector.lastCopy);
    return { text: last?.text ?? "", ok: last?.ok === true, count: (await state()).copyCount - n };
  };
  const combined = await copies(() => page.keyboard.press("Shift+KeyC"));
  const text = combined.text;
  const once = (needle) => text.split(needle).length === 2;
  // The Annotations section (the rest, hover and long frames, moves between two copies).
  const annotationsOf = (t) =>
    t.slice(t.indexOf("## Annotations"), t.indexOf("\n\nInteraction state"));
  check(
    "⇧C with Annotate on: each comment once, in its own numbered block, and none of Agentation's block",
    once('### 1. "lift it a bit more"') &&
      once("lift it a bit more") &&
      once('### 2. "feels heavy on the way out"') &&
      once("feels heavy on the way out") &&
      !/Page Feedback|\*\*(Location|Feedback|React|Viewport):\*\*/.test(text),
    text.slice(0, 300),
  );
  check("…copied once, not once by us and again by Agentation's C", combined.count === 1);
  // The layout viewport in CSS pixels, as the header reads it (README, The copy and Agentation).
  const screen = await engine(
    () =>
      `viewport ${document.documentElement.clientWidth}×${document.documentElement.clientHeight} · density ${devicePixelRatio}×`,
  );
  const copiedAt = text.match(/^# Animation State at (\d+)ms/)?.[1];
  check(
    "…the header carries the page, the viewport size and the screen density",
    text.startsWith(
      `# Animation State at ${copiedAt}ms (frozen at 0.25×, no recording)\nPage: /motion-test · ${screen}\n`,
    ),
    text.split("\n").slice(0, 2).join(" | "),
  );
  check(
    "hover card (nothing running) prints only its element, components and comment",
    /\n### 1\. "lift it a bit more"\n- Element: div\.card[^\n]*\n- React components: <MotionTestPage> <HoverCards>\n\n/.test(
      text,
    ),
    text.slice(text.indexOf("### 1."), text.indexOf("### 2.")),
  );
  check(
    "the click picked a menu item, with its components, and the closing menu it rides in caught mid-fade",
    /### 2\. "feels heavy on the way out"[^\n]*\n- Element: button\.menu-item "Profile"[^\n]*\n- React components: <MotionTestPage> <AccountMenu>\n/.test(
      text,
    ) &&
      /opacity \(500ms cubic-bezier\(0\.7, 0, 0\.84, 0\) @ \d+%\) \(on ancestor div\.menu "Account menu"\)/.test(
        text,
      ),
  );
  check(
    "annotation marked frozen at 0.25×",
    /"feels heavy on the way out" — at \d+ms \(frozen at 0\.25×\)/.test(text),
  );
  check("clipboard write succeeded", combined.ok);
  const clip = await engine(() => navigator.clipboard.readText().catch(() => null));
  check("clipboard holds the copied text", clip === text);
  // Agentation's own copy (its plain C, toolbar open) gives ours too.
  const plainC = await copies(() => page.keyboard.press("KeyC"));
  check(
    "Agentation's own C copies ours, once",
    plainC.count === 1 && annotationsOf(plainC.text) === annotationsOf(text),
    `${plainC.count} copies: ${plainC.text.slice(0, 80)}`,
  );
  const viaButton = await copies(() =>
    inPanel("button[aria-label='Copy animation state']").click(),
  );
  await page.mouse.move(600, 300);
  check(
    "the bar's copy button copies the same, once",
    viaButton.count === 1 && annotationsOf(viaButton.text) === annotationsOf(text),
    `${viaButton.count} copies: ${annotationsOf(viaButton.text).slice(0, 120)}`,
  );
  // Our detail button is the one level control: it changes the whole copy, the
  // annotation blocks included, and Agentation's Output Detail row is gone.
  await page.keyboard.press("Shift+KeyD"); // moderate → detailed
  const detailedCopy = await copies(() => page.keyboard.press("Shift+KeyC"));
  for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+KeyD"); // → granular → brief
  const briefCopy = await copies(() => page.keyboard.press("Shift+KeyC"));
  await page.keyboard.press("Shift+KeyD"); // back to moderate
  check(
    "the detail level changes the whole copy, annotation blocks included",
    /### 1\. "lift it a bit more" — no running animation \(live at 1×\)\n[^]*?- Transitions: transform 150ms ease-out, box-shadow 150ms ease-out/.test(
      detailedCopy.text,
    ) &&
      detailedCopy.text.includes("currentTime") &&
      /^- 1\. "lift it a bit more"/m.test(briefCopy.text) &&
      !briefCopy.text.includes("### 1.") &&
      (await state()).detail === "moderate",
    `${detailedCopy.text.length} / ${briefCopy.text.length} characters`,
  );
  await inPanel("button[aria-label='More']").click();
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  const settingsRows = await engine(() => {
    const p = document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector("[data-agentation-settings-panel]");
    const shown = (label) =>
      Array.from(p?.querySelectorAll('[class*="__settingsLabel_"]') ?? []).some(
        (l) => l.textContent.startsWith(label) && l.getBoundingClientRect().height > 0,
      );
    return { panel: !!p, outputDetail: shown("Output Detail"), react: shown("React Components") };
  });
  await page.keyboard.press("Escape");
  await wait(300);
  check(
    "Agentation's settings show no Output Detail row (React Components stays)",
    settingsRows.panel && !settingsRows.outputDetail && settingsRows.react,
    JSON.stringify(settingsRows),
  );

  // ---------------------------------------------------------------- Agentation UI animations left alone
  const agentationRates = await engine(() => {
    const root = document.querySelector("agentation-toolbar").shadowRoot;
    return root.getAnimations().map((a) => a.playbackRate);
  });
  check(
    "Agentation's own animations keep rate 1 at 0.25×",
    agentationRates.every((r) => r === 1),
    `${agentationRates.length} animations: ${JSON.stringify(agentationRates)}`,
  );

  // ---------------------------------------------------------------- all four levels
  const levels = await engine(async (key) => {
    const ann = JSON.parse(localStorage.getItem(key) ?? "[]").map((a) => ({
      id: a.id,
      comment: a.comment,
    }));
    const out = {};
    for (const d of ["brief", "moderate", "detailed", "granular"])
      out[d] = await window.__motionInspector.buildExport(ann, d);
    return out;
  }, ANNOTATIONS_KEY);
  check(
    "brief: one-line annotations + withheld note",
    /^- 1\. "lift it a bit more"/m.test(levels.brief) &&
      levels.brief.includes("> Withheld at brief detail"),
  );
  check(
    "moderate: annotation entries with value lines",
    /- opacity: [\d.]+ \[1 → 0\]/.test(levels.moderate),
  );
  check(
    "detailed: timing details",
    levels.detailed.includes("currentTime") && !levels.moderate.includes("currentTime"),
  );
  check(
    "granular: keyframes",
    levels.granular.includes("keyframes:") && !levels.detailed.includes("keyframes:"),
  );
  const sizes = Object.fromEntries(
    Object.entries(levels).map(([k, v]) => [k, Math.ceil(v.length / 4)]),
  );
  check(
    "levels grow brief < moderate < detailed < granular",
    sizes.brief < sizes.moderate &&
      sizes.moderate < sizes.detailed &&
      sizes.detailed < sizes.granular,
    JSON.stringify(sizes),
  );

  // ---------------------------------------------------------------- ⇧C with Agentation closed: ours alone
  await page.keyboard.press("Control+Shift+KeyF");
  await wait(300);
  await page.keyboard.press("Shift+KeyC");
  await wait(400);
  const alone = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  check(
    "⇧C with Agentation closed copies the same blocks",
    alone.startsWith("# Animation State") && alone.includes('### 2. "feels heavy on the way out"'),
  );
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);

  // ---------------------------------------------------------------- panel drag snaps to a slot
  const grip = inPanel('button[aria-label="Freeze"]');
  const g = await grip.boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(1100, 60, { steps: 8 });
  check(
    "dragging the bar from a button shows the grabbing cursor",
    (await grip.evaluate((b) => getComputedStyle(b).cursor)) === "grabbing",
  );
  await page.mouse.up();
  await wait(400);
  const after = await panel.boundingBox();
  const slot = await engine(() => localStorage.getItem("motion-inspector:panel-slot"));
  check(
    "panel drag (from a button) snaps to top-center and remembers it",
    slot === "top-center" && Math.abs(after.x + after.width / 2 - 600) <= 2 && after.y < 40,
    `${slot} ${JSON.stringify(after)}`,
  );
  check("…and the drag didn't click the button", (await state()).frozen === false);
});

// ================================================================ step 2: record and scrub
section("record", async () => {
  await engine(() => localStorage.setItem("motion-inspector:panel-slot", "bottom-left"));
  // Agentation's own toolbar must never show, not even while the page loads: watch
  // every frame of the next load for it (its button flashed beside our bar on
  // Ronny's phone, Nov 10, 2026).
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
  await page.reload();
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  check(
    "Agentation's own toolbar never shows while the page loads",
    await page.evaluate(() => window.__agentationSeen === true && !window.__agentationShowed),
    JSON.stringify(
      await page.evaluate(() => ({
        seen: window.__agentationSeen,
        showed: window.__agentationShowed,
      })),
    ),
  );

  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  check(
    "⇧R starts recording; the bar becomes the stop button",
    (await state()).mode === "recording" && (await inPanel(".stop").count()) === 1,
  );
  await page.click(".feedback-trigger");
  await wait(500);
  await page.keyboard.type("Hi!");
  await wait(200);
  await page.click(".feedback-send");
  await page.waitForSelector(".feedback-sent");
  await page.waitForSelector(".feedback-trigger");
  await wait(600);
  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  let st = await state();
  const D = st.replay?.duration ?? 0;
  check(
    "⇧R again stops; the timeline opens at 0",
    st.mode === "replay" && st.replay.time === 0 && D > 2500,
    `duration ${Math.round(D)}ms`,
  );
  check(
    "markers where animations start",
    st.replay.markers.length >= 3,
    st.replay.markers.map(Math.round).join(", "),
  );
  const replayButtons = await barButtons();
  check(
    "timeline bar: back, play, track, inspect, annotate, detail, copy, more",
    JSON.stringify(replayButtons) ===
      JSON.stringify([
        "Discard take",
        "Play",
        "Inspect",
        "Annotate",
        "Detail level: Moderate",
        "Copy animation state",
        "More",
      ]) && (await inPanel(".track").count()) === 1,
    JSON.stringify(replayButtons),
  );
  check(
    "scrubbing: the page is shielded",
    await page.evaluate(
      () => !!document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
    ),
  );

  // Walk the take and read the real DOM at each moment.
  const probe = () =>
    engine(() => {
      const fb = document.querySelector("[data-feedback]");
      const input = document.querySelector(".feedback-input");
      const blurs = [...fb.children].map((c) =>
        parseFloat((getComputedStyle(c).filter.match(/blur\(([\d.]+)px\)/) || [0, 0])[1]),
      );
      return {
        trigger: !!document.querySelector(".feedback-trigger"),
        input: input ? input.value : null,
        spinner: !!document.querySelector(".spinner"),
        sent: !!document.querySelector(".feedback-sent"),
        midBlur: blurs.some((b) => b > 0.3 && b < 3.7),
      };
    });
  const seen = [];
  let midBlur = false;
  for (let t = 0; t <= D; t += 40) {
    await engine((t) => window.__motionInspector.seek(t), t);
    const p = await probe();
    midBlur ||= p.midBlur;
    const key = p.sent
      ? "sent"
      : p.spinner
        ? "sending"
        : p.input === "Hi!"
          ? "typed"
          : p.input === ""
            ? "open"
            : p.trigger
              ? "closed"
              : "?";
    if (seen[seen.length - 1] !== key) seen.push(key);
  }
  check(
    "scrubbing rebuilds the real DOM: closed → open → typed → sending → sent → closed",
    ["closed", "open", "typed", "sending", "sent", "closed"].every(
      (k, i, arr) => seen.indexOf(k, i ? seen.indexOf(arr[i - 1]) : 0) >= 0,
    ) &&
      seen[0] === "closed" &&
      seen[seen.length - 1] === "closed",
    seen.join(" → "),
  );
  check("…including mid-crossfade blur frames", midBlur);

  // Drag the track.
  const trackBox = await inPanel(".track").boundingBox();
  await page.mouse.move(
    trackBox.x + 10 + (trackBox.width - 20) * 0.3,
    trackBox.y + trackBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    trackBox.x + 10 + (trackBox.width - 20) * 0.5,
    trackBox.y + trackBox.height / 2,
    { steps: 5 },
  );
  await wait(50);
  const dragged = (await state()).replay.time;
  check(
    "dragging the track scrubs",
    Math.abs(dragged - D * 0.5) < D * 0.03,
    `${Math.round(dragged)}ms of ${Math.round(D)}ms`,
  );
  check(
    "…with the ms readout showing",
    (await inPanel(".ms[data-visible]").count()) === 1 &&
      (await inPanel(".ms").textContent()) === `${Math.round(dragged)}ms`,
  );
  await page.mouse.up();
  await page.keyboard.press("ArrowRight");
  const stepped = (await state()).replay.time;
  check(
    "→ steps one recorded frame",
    stepped > dragged && stepped - dragged < 40,
    `+${(stepped - dragged).toFixed(1)}ms`,
  );
  await page.keyboard.press("ArrowLeft");
  check("← steps back", (await state()).replay.time < stepped);
  await engine((t) => window.__motionInspector.seek(t), D * 0.9);
  const hb = await inPanel("[data-handle='out']").boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 - (trackBox.width - 20) * 0.25, hb.y + hb.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  const trimmed = (await state()).replay;
  check(
    "the right handle trims the end; the playhead stays inside",
    trimmed.outPoint > D * 0.65 &&
      trimmed.outPoint < D * 0.85 &&
      Math.abs(trimmed.time - trimmed.outPoint) < 1,
    `out ${Math.round(trimmed.outPoint)}ms, playhead ${Math.round(trimmed.time)}ms`,
  );
  await engine(() =>
    window.__motionInspector.setTrim(0, window.__motionInspector.getState().replay.duration),
  );

  // Export at a recorded moment: the sending frame.
  let sendingAt = null;
  for (let t = 0; t <= D && sendingAt === null; t += 40) {
    await engine((t) => window.__motionInspector.seek(t), t);
    if ((await probe()).spinner) sendingAt = t + 120;
  }
  await engine((t) => window.__motionInspector.seek(t), sendingAt);
  await engine(() => window.__motionInspector.setFilter("all"));
  const recExport = await engine(() => window.__motionInspector.buildExport([], "granular"));
  await engine(() => window.__motionInspector.setFilter("involved"));
  check(
    'export header: "at Xms into Yms recording"',
    recExport.startsWith(
      `# Animation State at ${Math.round(sendingAt)}ms into ${Math.round(D)}ms recording`,
    ),
    recExport.split("\n")[0],
  );
  check(
    "…lists the spinner (an @keyframes loop, filter 'all animations') at that moment",
    /spin/.test(recExport),
    "",
  );

  // Annotate a recorded moment through Agentation.
  await page.keyboard.press("Shift+KeyA");
  await wait(400);
  check(
    "⇧A opens Agentation; the shield steps aside",
    (await page.evaluate(
      () => !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
    )) === true,
  );
  await page.locator(".feedback-input").click();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("spinner should be smaller");
  await page.keyboard.press("Enter");
  await wait(400);
  await page.keyboard.press("Shift+KeyC");
  await wait(500);
  const recCopy = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  check(
    'annotation pinned to the moment, Lapse-style: "— at Xms"',
    new RegExp(`### \\d+\\. "spinner should be smaller" — at ${Math.round(sendingAt)}ms\\n`).test(
      recCopy,
    ),
  );
  check(
    "…and the copy is a recording export",
    recCopy.includes(
      `# Animation State at ${Math.round(sendingAt)}ms into ${Math.round(D)}ms recording`,
    ),
  );
  await page.keyboard.press("Shift+KeyA");
  await wait(300);

  // ⇧I lifts the shield; play runs the take.
  await page.keyboard.press("Shift+KeyI");
  await wait(50);
  check(
    "⇧I: inspect on, no shield",
    (await state()).inspect === true &&
      (await page.evaluate(
        () =>
          !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".shield"),
      )),
  );
  await page.keyboard.press("Shift+KeyI");
  await engine(() => window.__motionInspector.seek(0));
  await inPanel("button[aria-label='Play']").click();
  await wait(500);
  const playing = (await state()).replay;
  check(
    "play runs the take in real time",
    playing.playing && playing.time > 300 && playing.time < 800,
    `${Math.round(playing.time)}ms after 500ms`,
  );
  await page.keyboard.press("Alt+KeyP");
  check(
    "Alt+P pauses playback on the timeline",
    (await state()).replay.playing === false && (await state()).mode === "replay",
  );

  // Discard: back to the app's own end state, live.
  await inPanel("button[aria-label='Discard take']").click();
  await wait(100);
  const back = await engine(() => ({
    mode: window.__motionInspector.getState().mode,
    frozen: window.__motionInspector.getState().frozen,
    ghosts: document.getAnimations().filter((a) => a.id === "motion-inspector-ghost").length,
    sheet: !!document.querySelector("[data-motion-inspector-replay]"),
    trigger: !!document.querySelector(".feedback-trigger"),
    form: !!document.querySelector(".feedback-form"),
    menuAnims: document.querySelector(".menu").getAnimations().length,
  }));
  check(
    "discard: live again, end state restored, nothing left behind",
    back.mode === "idle" &&
      !back.frozen &&
      back.ghosts === 0 &&
      !back.sheet &&
      back.trigger &&
      !back.form &&
      back.menuAnims === 0,
    JSON.stringify(back),
  );
  await page.click(".feedback-trigger");
  await page.waitForSelector(".feedback-input");
  check(
    "the app still works after scrubbing (React's DOM intact)",
    (await engine(() => document.querySelector("[data-feedback]").dataset.stage)) === "open",
  );
  await page.click(".feedback-cancel");
  await wait(500);

  // Recording time is animation time: a take at 0.25× counts virtual ms.
  await setSpeed(0.25);
  await page.keyboard.press("Shift+KeyR");
  await wait(1200);
  await page.keyboard.press("Shift+KeyR");
  const slowD = (await state()).replay?.duration ?? 0;
  check(
    "a 1.2s take at 0.25× lasts ~300ms of animation time",
    slowD > 250 && slowD < 360,
    `${Math.round(slowD)}ms`,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
});

// ================================================================ true distances at any density and zoom
section("distances", async () => {
  // Chromium reports a CSS transition's transform keyframes in device pixels: the test
  // page's 2px hover lift read as 4px at density 2, and scrubbed to 3.98px.
  const says2px = (copy) => /transform: [^\n]*\[none → translateY\(-2px\)\]/.test(copy);
  const lifted = await hoverTake();
  check(
    "a scrubbed hover lifts the card 2px, and the copy says 2px",
    Math.abs(lifted.lift - 2) < 0.25 && says2px(lifted.copy),
    `${lifted.lift.toFixed(2)}px, ${liftLine(lifted.copy)}`,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => (document.querySelector(".cards").style.zoom = "2"));
  const zoomed = await hoverTake();
  check(
    "…and the same with CSS zoom 2 on a parent",
    Math.abs(zoomed.lift - 2) < 0.25 && says2px(zoomed.copy),
    `${zoomed.lift.toFixed(2)}px, ${liftLine(zoomed.copy)}`,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => (document.querySelector(".cards").style.zoom = ""));
  // A live copy, slowed and frozen with no take. Inspect is on so that the frozen
  // page keeps its hover (the shield would take it).
  await page.mouse.move(5, 5);
  await engine(() => window.__motionInspector.toggleInspect());
  await setSpeed(0.1);
  await liftCard.hover();
  await wait(400); // 40ms into the 150ms lift
  await page.keyboard.press("Alt+KeyP");
  const liveLift = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check("a live copy, slowed and frozen, says 2px too", says2px(liveLift), liftLine(liveLift));
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);
  await engine(() => window.__motionInspector.toggleInspect());
  await page.mouse.move(5, 5);
  await wait(300);
});

// ================================================================ values read as translate
section("values", async () => {
  // A computed matrix that is a plain move prints as its translate (#259).
  const { hoverAt } = await hoverTake();
  await engine((t) => window.__motionInspector.seek(t), hoverAt + 60); // mid-way up the 150ms lift
  const copy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const line = copy.match(/transform: [^\n]*/)?.[0] ?? "no transform in the copy";
  check(
    "a mid-move frame's copy prints the lift as translateY, with no matrix(",
    /^transform: translateY\(-[\d.]+px\) \[none → translateY\(-2px\)\]/.test(line) &&
      !copy.includes("matrix("),
    line,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await page.mouse.move(5, 5);
  await wait(300);
});

// ================================================================ text keeps its size and weight (#268)
section("text-transitions", async () => {
  // Chromium reports a CSS transition on font-size as `0px → 0px`, font-weight as
  // `400 → 400` and font-variation-settings as `normal → normal`, at any density, so a
  // take's text vanished (or never changed weight). The inspector reads the true ends.
  const toggle = page.locator("[data-text-toggle]");
  const textStyle = () =>
    engine(() => {
      const read = (sel) => {
        const el = document.querySelector(sel);
        const style = getComputedStyle(el);
        return {
          size: parseFloat(style.fontSize),
          weight: parseFloat(style.fontWeight),
          variation: parseFloat(style.fontVariationSettings.replace(/^"wght" /, "")),
          height: el.getBoundingClientRect().height,
        };
      };
      return {
        size: read("[data-text-size]"),
        weight: read("[data-text-weight]"),
        variable: read("[data-text-variable]"),
      };
    });
  await toggle.scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await engine(() => {
    window.__textEvents = [];
    for (const type of ["transitionend", "transitioncancel"])
      document
        .querySelector("[data-text-size]")
        .addEventListener(type, (e) => window.__textEvents.push(`${type} ${e.propertyName}`));
  });
  await engine(() => window.__motionInspector.startRecording());
  await toggle.click();
  await wait(700);
  await engine(() => window.__motionInspector.stopRecording());
  check(
    "reading the true ends sends the page one transitionend and no cancel",
    same(await engine(() => window.__textEvents), ["transitionend font-size"]),
    JSON.stringify(await engine(() => window.__textEvents)),
  );
  const clickAt = (await state()).replay.markers[0];
  await engine((t) => window.__motionInspector.seek(t + 200), clickAt);
  const mid = await textStyle();
  const copy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "mid-way in a take the text size is between 16 and 20px, and the text is still there",
    mid.size.size > 16.5 && mid.size.size < 19.5 && mid.size.height > 10,
    `${mid.size.size}px, ${mid.size.height}px tall`,
  );
  check(
    "…the weight is between 400 and 700 (the variation too)",
    mid.weight.weight > 450 &&
      mid.weight.weight < 650 &&
      mid.variable.variation > 450 &&
      mid.variable.variation < 650,
    `${mid.weight.weight}, ${mid.variable.variation}`,
  );
  const line = (property) =>
    copy.match(new RegExp(`${property} [^\\n]*→[^\\n]*`))?.[0] ?? `no ${property} in the copy`;
  check(
    "the copy reads font-size 20px → 16px",
    /font-size 20px → 16px/.test(copy),
    line("font-size"),
  );
  check(
    '…font-weight 400 → 700 and font-variation-settings "wght" 400 → "wght" 700',
    /font-weight 400 → 700/.test(copy) &&
      /font-variation-settings "wght" 400 → "wght" 700/.test(copy),
    `${line("font-weight")} | ${line("font-variation-settings")}`,
  );
  await engine((t) => window.__motionInspector.seek(t + 10000), clickAt);
  const end = await textStyle();
  check(
    "at the end of the take the text is 16px and 700",
    end.size.size === 16 && end.weight.weight === 700 && end.variable.variation === 700,
    JSON.stringify(end),
  );
  await engine(() => window.__motionInspector.seek(0));
  const start = await textStyle();
  check(
    "scrubbed back to the start of the take it is 20px and 400",
    start.size.size === 20 && start.weight.weight === 400 && start.variable.variation === 400,
    JSON.stringify(start),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(800);

  // A live frame, slowed and frozen with the change under way (the way back).
  await setSpeed(0.1);
  await toggle.click();
  await wait(1500); // 150ms into the 400ms transitions
  await page.keyboard.press("Alt+KeyP");
  const live = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const liveLine = (property) =>
    live.match(new RegExp(`${property}: [^\\n]*`))?.[0] ?? `no ${property} in the live copy`;
  check(
    "a live copy, slowed and frozen, says font-size 16px → 20px, font-weight 700 → 400",
    /font-size: [\d.]+px \[16px → 20px\]/.test(live) &&
      /font-weight: [\d.]+ \[700 → 400\]/.test(live),
    `${liveLine("font-size")} | ${liveLine("font-weight")}`,
  );
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);
  await wait(700);
});

// ================================================================ script-driven motion, measured
section("measured", async () => {
  // The rAF box writes its transform each frame for 1000ms of the page's clock
  // (#265). The page notes, on that clock, when each write happened and what the
  // last one was: what the Sequence's measured start, end and to must match.
  // Frames come in real time, so at 0.25× a frame is a quarter as long in take time.
  for (const speed of [1, 0.25]) {
    const frame = (1000 / 60) * speed;
    await page.locator("[data-raf-box]").scrollIntoViewIfNeeded();
    await setSpeed(speed);
    const takeStart = await engine(() => {
      const box = document.querySelector("[data-raf-box]");
      window.__rafWrites = [];
      window.__rafWatch = new MutationObserver(() => window.__rafWrites.push(performance.now()));
      window.__rafWatch.observe(box, { attributeFilter: ["style"] });
      window.__motionInspector.startRecording();
      return performance.now();
    });
    await wait(100);
    await page.click("text=Run rAF box");
    await wait(1300 / speed);
    const wrote = await engine(() => {
      window.__rafWatch.disconnect();
      const last = document.querySelector("[data-raf-box]").style.transform;
      return { times: window.__rafWrites, last };
    });
    await engine(() => window.__motionInspector.stopRecording());
    const copy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
    await engine(() => window.__motionInspector.exitReplay());
    await setSpeed(1);
    const sequence = sequenceOf(copy);
    const m = sequence.match(
      /^- \d+ms click button\.button "Run rAF box" \([^)]+\)\n {2}- (\d+)–(\d+)ms div\.raf-box: transform translateX\([\d.]+px\) → (translateX\([\d.]+px\)) \(\d+ms, measured\)$/m,
    );
    const [start, end] = (m ?? []).slice(1, 3).map(Number);
    const [first, last] = [wrote.times[0], wrote.times.at(-1)].map((t) => t - takeStart);
    // A frame is as long as this machine made it: with both densities running, the
    // first or last frame of the box's run can be a long one (the check failed once
    // in five full runs against the nominal 16.7ms, Nov 10, 2026).
    // Plus 1ms: the Sequence prints whole ms (up to 0.5 off), and the page's times are
    // read from a take start taken in another call (it failed at 17ms against a 16.8ms
    // frame twice in about ten full runs, Nov 10, 2026).
    const firstFrame = Math.max(frame, wrote.times[1] - wrote.times[0]) + 1;
    const lastFrame = Math.max(frame, wrote.times.at(-1) - wrote.times.at(-2)) + 1;
    check(
      `${speed}×: a take of the rAF box lists its motion in the Sequence, measured, starting and ending within a frame of when it moved`,
      !!m &&
        Math.abs(start - first) <= firstFrame &&
        Math.abs(end - last) <= lastFrame &&
        m[3] === wrote.last,
      `its first frame took ${firstFrame.toFixed(1)}ms and its last ${lastFrame.toFixed(1)}ms; the page wrote ${first.toFixed(0)}–${last.toFixed(0)}ms, ending at ${wrote.last}: ${sequence}`,
    );
  }
  // Motion's layout morph is script-driven too: the Feedback click lists it.
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  await engine(() => window.__motionInspector.startRecording());
  await page.click(".feedback-trigger");
  await wait(900);
  await engine(() => window.__motionInspector.stopRecording());
  const feedbackCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const clickGroup = sequenceOf(feedbackCopy);
  check(
    "a take of the Feedback click lists div.feedback's morph under the click, measured",
    /^- \d+ms click button\.feedback-trigger[^\n]*\n(?: {2}- [^\n]*\n)* {2}- \d+–\d+ms div\.feedback[^:]*: [^\n]*transform [^\n]*→ none[^\n]*\(\d+ms, measured\)/m.test(
      clickGroup,
    ),
    clickGroup,
  );
  await engine(() => window.__motionInspector.exitReplay());
  await page.click(".feedback-cancel");
  await page.locator(".feedback-trigger").waitFor();
  await wait(800); // the closing morph, so the next section's take doesn't start inside it
});

// ================================================================ the stylesheet rule behind each motion
section("rule", async () => {
  // Each transition or animation in the copy names the rule that sets it (#260).
  const elementLine = (copy, kind) =>
    copy.match(new RegExp(`^${kind}: [^\\n]*`, "m"))?.[0] ?? `no ${kind} line in the copy`;
  const cardCopy = (await hoverTake()).copy;
  check(
    "the hover lift's copy names the global rule that sets its transition, by its selector alone",
    /^Transitions: [^\n]*transform 150ms ease-out — set by \.card$/m.test(cardCopy),
    elementLine(cardCopy, "Transitions"),
  );
  await engine(() => window.__motionInspector.exitReplay());
  // The module's hover rule shortens the base rule's 300ms transition, so it is the
  // one named on the way in; on the way out the base rule (a var() shorthand) is.
  await page.mouse.move(5, 5);
  const nudge = page.locator("text=Hover to nudge");
  await nudge.scrollIntoViewIfNeeded();
  await engine(() => window.__motionInspector.startRecording());
  await nudge.hover();
  await wait(400);
  await page.mouse.move(5, 5);
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  const nudgeCopyAt = async (marker) => {
    const t = (await state()).replay.markers[marker];
    await engine((t) => window.__motionInspector.seek(t), t + 40);
    return engine(() => window.__motionInspector.buildExport([], "moderate"));
  };
  const inCopy = await nudgeCopyAt(0);
  check(
    "a motion set by a CSS-module rule names the rule by its local name and the module's file",
    /^Transitions: transform 120ms ease-out — set by \.nudge:hover in hover-cards\.module\.css$/m.test(
      inCopy,
    ),
    elementLine(inCopy, "Transitions"),
  );
  const outCopy = await nudgeCopyAt(1);
  check(
    "…and the way back names the base rule, whose shorthand holds a var()",
    /^Transitions: transform 300ms ease-out — set by \.nudge in hover-cards\.module\.css$/m.test(
      outCopy,
    ),
    elementLine(outCopy, "Transitions"),
  );
  await engine(() => window.__motionInspector.exitReplay());
  // A live frame, slowed and frozen with no take (Inspect keeps the frozen page's hover).
  await page.mouse.move(5, 5);
  await engine(() => window.__motionInspector.toggleInspect());
  await setSpeed(0.1);
  await liftCard.hover();
  await wait(400);
  await page.keyboard.press("Alt+KeyP");
  const liveCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  await page.keyboard.press("Alt+KeyP");
  await setSpeed(1);
  await engine(() => window.__motionInspector.toggleInspect());
  check(
    "a live copy names the rule too",
    /^Transitions: [^\n]*transform 150ms ease-out — set by \.card$/m.test(liveCopy),
    elementLine(liveCopy, "Transitions"),
  );
  await page.mouse.move(5, 5);
  // The page's intro: `.section` sets the keyframes; `.section:nth-child(2)` only delays one.
  await Promise.all([page.waitForEvent("load"), page.keyboard.press("Shift+KeyL")]);
  await wait(1500);
  await page.keyboard.press("Shift+KeyR");
  await wait(150);
  await engine(() => window.__motionInspector.seek(150));
  const introCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const introLines = introCopy.match(/^Animations: section-in [^\n]*/gm) ?? [];
  check(
    "a keyframes animation names the rule that sets `animation`, not one that only delays it",
    introLines.length > 1 && introLines.every((l) => l.endsWith(" — set by .section")),
    introLines.join(" | ") || elementLine(introCopy, "Animations"),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await page.reload();
  await wait(600);
});

// ================================================================ a finished hover holds in a take
section("hover-holds", async () => {
  // Replay can't put the pointer back over an element, so the card dropped back to
  // rest when its lift's ghost ended (README.md, "Held end values").
  const seekTo = (t) => engine((t) => window.__motionInspector.seek(t), t);
  const moderateCopy = () => engine(() => window.__motionInspector.buildExport([], "moderate"));
  const heldTake = await hoverTake(() => wait(1500));
  await seekTo(heldTake.hoverAt + 400);
  const heldLift = await cardLift();
  const heldCopy = await moderateCopy();
  const cardInspect = () =>
    engine(() => window.__motionInspector.command("inspect", { selector: ".card" }));
  const heldCard = await cardInspect();
  check(
    "400ms after the hover in a take, the card is still lifted",
    Math.abs(heldLift - 2) < 0.01,
    `${heldLift.toFixed(2)}px`,
  );
  check(
    "…and its transition reads as finished, not running, in the copy and on the inspect card",
    heldCopy.includes("Nothing is animating at this frame.") &&
      heldCard.lines.some((l) => l.includes("transform @ done")),
    `${liftLine(heldCopy)}, card: ${heldCard.lines.join(" | ")}`,
  );
  await seekTo(heldTake.hoverAt + 1300);
  const lateLift = await cardLift();
  const lateCopy = await moderateCopy();
  const lateCard = await cardInspect();
  check(
    "a second after it finished, the held value is no longer in the copy or on the inspect card",
    Math.abs(lateLift - 2) < 0.01 &&
      // The Sequence lists the lift; the moment's own sections don't hold it.
      !lateCopy.replace(sequenceOf(lateCopy), "").includes("translateY(-2px)") &&
      lateCard.lines[0] === "Not animating at this frame",
    `${lateLift.toFixed(2)}px, ${liftLine(lateCopy)}, card: ${lateCard.lines[0]}`,
  );
  await seekTo((await state()).replay.duration);
  check("…and it holds until the take ends", Math.abs((await cardLift()) - 2) < 0.01);
  await engine(() => window.__motionInspector.exitReplay());

  await hoverTake(async () => {
    await wait(400);
    await page.mouse.move(5, 5);
    await wait(500);
  });
  const leftAt = (await state()).replay.markers[1];
  await seekTo(leftAt - 30);
  const beforeLeaving = await cardLift();
  await seekTo(leftAt + 300);
  const afterLeaving = await cardLift();
  await seekTo((await state()).replay.duration);
  const atTheEnd = await cardLift();
  check(
    "once the pointer leaves the card in the take, it is back at rest from then on",
    Math.abs(beforeLeaving - 2) < 0.01 && afterLeaving === 0 && atTheEnd === 0,
    JSON.stringify({ leftAt, beforeLeaving, afterLeaving, atTheEnd }),
  );
  await engine(() => window.__motionInspector.exitReplay());

  // The same for a look that keyboard focus reached through a transition. The focus
  // is taken away before scrubbing, as it is when Ronny goes on to use the bar.
  await engine(() => document.querySelector(".account-trigger").focus());
  await engine(() => window.__motionInspector.startRecording());
  await page.keyboard.press("Tab");
  const focusVisible = await engine(() =>
    document.activeElement.matches(".focus-lift:focus-visible"),
  );
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => document.activeElement.blur());
  const focusedAt = (await state()).replay.markers[0];
  await seekTo(focusedAt + 400);
  const focusLift = await liftOf(".focus-lift");
  check(
    "a keyboard-focused look reached through a transition holds the same way",
    focusVisible && Math.abs(focusLift - 2) < 0.01,
    `focus-visible ${focusVisible}, ${focusLift.toFixed(2)}px`,
  );
  await engine(() => window.__motionInspector.exitReplay());
});

// ================================================================ picking: one rule (picker.ts)
section("picking", async () => {
  // The smallest visible thing under the pointer. The test page's picking section
  // marks every target with data-pick; `outlinedAt` names the one Inspect outlines.
  await page.locator("[data-pick='icon']").scrollIntoViewIfNeeded();
  await wait(100);
  const pickBox = (name) =>
    engine((name) => {
      const r = document.querySelector(`[data-pick="${name}"]`).getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    }, name);
  const middleOf = (b) => [b.x + b.w / 2, b.y + b.h / 2];
  const outlinedAt = async (x, y) => {
    await page.mouse.move(x, y);
    await wait(100);
    return outlinedBy(".inspect-box");
  };
  await engine(() => window.__motionInspector.toggleInspect());
  const icon = await pickBox("icon");
  const inLens = await outlinedAt(...middleOf(await pickBox("lens")));
  const onHandle = await outlinedAt(...middleOf(await pickBox("handle")));
  const inCorner = await outlinedAt(icon.x + icon.w - 3, icon.y + 3);
  check(
    "pointing at a part inside the icon outlines that part, not the icon",
    inLens === "lens" && onHandle === "handle" && inCorner === "icon",
    JSON.stringify({ inLens, onHandle, inCorner }),
  );
  const onFading = await outlinedAt(...middleOf(await pickBox("fading")));
  check(
    "pointing at the fading element with clicks off outlines it",
    onFading === "fading",
    `${onFading}`,
  );
  const onCover = await outlinedAt(...middleOf(await pickBox("cover")));
  check(
    "the covered element is never outlined; what covers it is",
    onCover === "cover",
    `${onCover}`,
  );
  const unseen = [];
  for (const name of ["hidden", "transparent", "in-transparent"])
    unseen.push(await outlinedAt(...middleOf(await pickBox(name))));
  check(
    "an element that is hidden or fully transparent (itself or through an ancestor) is never outlined",
    unseen.every((name) => name === "base"),
    JSON.stringify(unseen),
  );
  const barBox = await inPanel(".clip").boundingBox();
  const onBar = await outlinedAt(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2);
  await page.keyboard.press("Shift+KeyA");
  await wait(400);
  await page.mouse.click(...middleOf(await pickBox("base")));
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  const popupBox = await page.locator("[data-annotation-popup]").boundingBox();
  const onPopup = await outlinedAt(popupBox.x + 12, popupBox.y + 12);
  check(
    "pointing at the inspector's bar or Agentation's interface outlines nothing",
    onBar === null && onPopup === null,
    JSON.stringify({ onBar, onPopup }),
  );
  await page.keyboard.press("Escape");
  await wait(300);

  // A near miss picks a thin or tiny shape (4px with a mouse), and only those.
  const stroke = await pickBox("stroke");
  const besideStroke = await outlinedAt(stroke.x + 6, stroke.y - 2);
  check(
    "aiming 2px beside the thin stroke outlines the stroke, not the icon",
    besideStroke === "stroke",
    `${besideStroke}`,
  );
  const dot = await pickBox("dot");
  const besideDot = await outlinedAt(dot.x - 3, dot.y + dot.h / 2);
  check("aiming 3px beside the tiny shape outlines it", besideDot === "dot", `${besideDot}`);
  const tray = await pickBox("tray");
  const besideTray = await outlinedAt(tray.x - 2, tray.y + tray.h / 2);
  check(
    "aiming 2px outside a large element (over 16px on both sides) does not pick it",
    besideTray === "other",
    `${besideTray}`,
  );
  const insideDot = await outlinedAt(dot.x + dot.w - 1, dot.y + dot.h / 2); // 3px from the second dot
  check(
    "a point inside one small element and within forgiveness of another picks the one it is inside",
    insideDot === "dot",
    `${insideDot}`,
  );
  // From below and from the right too: a hit test leaves out a box's bottom and right edges.
  const rule = await pickBox("rule");
  const aboveRule = await outlinedAt(rule.x + 20, rule.y - 2);
  const belowRule = await outlinedAt(rule.x + 20, rule.y + rule.h + 2);
  const rightOfDot2 = await pickBox("dot-2");
  const besideDot2 = await outlinedAt(rightOfDot2.x + rightOfDot2.w + 3, dot.y + dot.h / 2);
  check(
    "a near miss works from every side: above and below a hairline, right of a dot",
    aboveRule === "rule" && belowRule === "rule" && besideDot2 === "dot-2",
    JSON.stringify({ aboveRule, belowRule, besideDot2 }),
  );
  // A link that wraps: its box spans both lines, but the words before it are the paragraph's.
  const wrap = await pickBox("wrap-text");
  const beforeLink = await outlinedAt(wrap.x + 8, wrap.y + 8);
  check(
    "words beside a link that wraps are the paragraph's, not the link's box",
    beforeLink === "wrap-text",
    `${beforeLink}`,
  );
  // Tiny things a near miss must not reach: a transparent one, a covered one, and
  // one that belongs to Agentation's interface (its markers carry this attribute).
  await engine(() => {
    const tiny = "position: absolute; top: 20px; width: 6px; height: 6px; background: #e8590c;";
    const wrap = document.createElement("div");
    wrap.id = "near-miss-fixture";
    wrap.dataset.pick = "fixture";
    wrap.style.cssText =
      "position: fixed; left: 20px; top: 200px; width: 240px; height: 46px; background: #eee;";
    wrap.innerHTML = `
      <i data-pick="tiny-unseen" style="${tiny} left: 20px; opacity: 0"></i>
      <i data-pick="tiny-covered" style="${tiny} left: 90px"></i>
      <b data-pick="tiny-cover" style="position: absolute; left: 80px; top: 10px; width: 26px; height: 26px; background: #333"></b>
      <i data-pick="tiny-tool" data-annotation-marker style="${tiny} left: 160px"></i>`;
    document.body.appendChild(wrap);
  });
  const nearUnseen = await outlinedAt(20 + 20 - 3, 200 + 23);
  const nearCovered = await outlinedAt(20 + 80 - 3, 200 + 23); // 3px outside its cover too
  const nearTool = await outlinedAt(20 + 160 - 3, 200 + 23);
  check(
    "a near miss never reaches something invisible, covered, or part of Agentation's interface",
    nearUnseen === "fixture" && nearCovered === "fixture" && nearTool === "fixture",
    JSON.stringify({ nearUnseen, nearCovered, nearTool }),
  );
  await engine(() => document.getElementById("near-miss-fixture").remove());

  // ---- Annotate picks by the same rule: for the length of one click the inspector
  // answers Agentation's "what is at this point" with the picker's element.
  const overlayCount = (selector) =>
    engine(
      (selector) =>
        document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll(selector)
          .length,
      selector,
    );
  // Agentation's own hover outline and label, where they show.
  const agentationHover = () =>
    engine(
      () =>
        [
          ...document
            .querySelector("agentation-toolbar")
            .shadowRoot.querySelectorAll('[class*="hoverHighlight"], [class*="hoverTooltip"]'),
        ].filter((el) => getComputedStyle(el).display !== "none").length,
    );
  const lastAnnotation = async () =>
    (await engine((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), ANNOTATIONS_KEY)).at(-1);
  const lastCapture = async () =>
    (await engine(() => window.__motionInspector.captures.all())).at(-1);
  // Agentation saves the box of the element it annotated, in page coordinates.
  const annotationOn = async (annotation, name) => {
    const b = await pickBox(name);
    const top = b.y + (await engine(() => scrollY));
    const a = annotation?.boundingBox;
    return (
      !!a &&
      Math.abs(a.x - b.x) < 1 &&
      Math.abs(a.y - top) < 1 &&
      Math.abs(a.width - b.w) < 1 &&
      Math.abs(a.height - b.h) < 1
    );
  };
  const annotateAt = async (x, y, note) => {
    await page.mouse.click(x, y);
    await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
    await wait(300);
    await page.keyboard.type(note);
    await page.keyboard.press("Enter");
    await wait(400);
  };
  const lookupRestored = () => engine(() => !Object.hasOwn(document, "elementFromPoint"));

  await engine(() => window.__motionInspector.toggleInspect()); // Annotate alone
  const fading = await pickBox("fading");
  const annotateOutline = await outlinedAt(...middleOf(fading));
  const chip = (await shadowText(".pick-chip")) ?? "";
  check(
    "with Annotate on, hovering shows one outline and a name chip, and none of Agentation's own",
    annotateOutline === "fading" &&
      (await overlayCount(".inspect-box")) === 1 &&
      chip.startsWith("div.pick-fading") &&
      (await agentationHover()) === 0,
    JSON.stringify({ annotateOutline, chip, agentationHover: await agentationHover() }),
  );
  check("…and no state card with Annotate alone", (await overlayCount(".inspect-card")) === 0);
  await annotateAt(...middleOf(fading), "leaving too fast");
  const fadingNote = await lastAnnotation();
  const fadingCapture = await lastCapture();
  check(
    "a click saves the annotation on the outlined element (the fading one, clicks off), and the capture is of it",
    fadingNote?.comment === "leaving too fast" &&
      (await annotationOn(fadingNote, "fading")) &&
      fadingNote.element.includes("Leaving") &&
      fadingCapture?.target?.selector === '[data-pick="fading"]',
    `${fadingNote?.element} ${JSON.stringify(fadingNote?.boundingBox)}, capture ${fadingCapture?.target?.selector}`,
  );
  const restoredBlocking = await lookupRestored();
  await annotateAt(stroke.x + 6, stroke.y - 2, "thicker");
  const strokeNote = await lastAnnotation();
  check(
    "a click 2px beside the thin stroke annotates the stroke",
    strokeNote?.comment === "thicker" && (await annotationOn(strokeNote, "stroke")),
    `${strokeNote?.element} ${JSON.stringify(strokeNote?.boundingBox)}`,
  );
  await engine(() => window.__motionInspector.toggleInspect());
  await wait(100); // the overlay starts listening once Inspect is on
  await page.mouse.move(5, 5);
  await outlinedAt(...middleOf(await pickBox("cover"))); // the fading one now carries a marker
  await wait(300);
  const both = {
    outlines: await overlayCount(".inspect-box"),
    cards: await overlayCount(".inspect-card"),
    chips: await overlayCount(".pick-chip"),
    agentation: await agentationHover(),
  };
  check(
    "with Inspect and Annotate both on: one outline, and the state card in place of the chip",
    both.outlines === 1 && both.cards === 1 && both.chips === 0 && both.agentation === 0,
    JSON.stringify(both),
  );
  await engine(() => window.__motionInspector.toggleInspect());

  // On a slowed page the outline follows the lifting card every frame, the pointer still.
  await page.mouse.move(5, 5);
  await liftCard.scrollIntoViewIfNeeded();
  await setSpeed(0.1);
  const cardBox = await liftCard.boundingBox();
  await page.mouse.move(cardBox.x + 8, cardBox.y + cardBox.height - 8); // its padding
  const tops = () =>
    engine(() => ({
      outline: document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".inspect-box")
        ?.getBoundingClientRect().top,
      card: document.querySelector(".card").getBoundingClientRect().top,
    }));
  await wait(400);
  const early = await tops();
  await wait(600);
  const late = await tops();
  check(
    "on a slowed page the outline tracks a moving element with the pointer still",
    Math.abs(early.outline - early.card) < 0.3 &&
      Math.abs(late.outline - late.card) < 0.3 &&
      early.card - late.card > 0.3,
    JSON.stringify({ early, late }),
  );
  // A note on a small part carries the motion of the group it rides in.
  const titleBox = await liftCard.locator("h3").boundingBox();
  await annotateAt(titleBox.x + 10, titleBox.y + titleBox.height / 2, "title rides the lift");
  const titleCapture = await lastCapture();
  check(
    "an annotation on a small part of a moving group carries the group's motion in its capture",
    titleCapture?.target?.tagClass === "h3" &&
      titleCapture.snapshot.elements.some(
        (el) =>
          el.relation === "ancestor" &&
          el.tagClass === "div.card" &&
          el.anims.some((a) => a.name === "transform"),
      ),
    `${titleCapture?.target?.tagClass}: ${titleCapture?.snapshot.elements.map((el) => `${el.relation} ${el.tagClass}`).join(", ")}`,
  );
  await setSpeed(1);
  await page.mouse.move(5, 5);
  await wait(300);

  // With "block interactions" off the click travels on to the page; the lookup is put back all the same.
  const setBlocking = (on) =>
    engine((on) => {
      const root = document.querySelector("agentation-toolbar").shadowRoot;
      const label = [...root.querySelectorAll("label")].find(
        (l) => l.textContent === "Block page interactions",
      );
      const box = root.getElementById(label.htmlFor);
      if (box.checked !== on) box.click();
      return box.checked;
    }, on);
  const blockingOff = await setBlocking(false);
  await wait(200);
  await page.locator("[data-pick='icon']").scrollIntoViewIfNeeded();
  await annotateAt(...middleOf(await pickBox("dot")), "bigger dot");
  const dotNote = await lastAnnotation();
  const restoredTravelling = await lookupRestored();
  check(
    "the document's own lookup is restored after the click, with block interactions on and off",
    restoredBlocking &&
      blockingOff === false &&
      dotNote?.comment === "bigger dot" &&
      (await annotationOn(dotNote, "dot")) &&
      restoredTravelling,
    JSON.stringify({ restoredBlocking, blockingOff, restoredTravelling, dot: dotNote?.element }),
  );
  await setBlocking(true);
  await wait(200);

  // ⌘/Ctrl-click multi-select stays Agentation's own: its hover shows, ours steps aside.
  // (Two targets that carry no marker yet: a marker would take the click.)
  const cover = await pickBox("cover");
  const base = await pickBox("base");
  await page.mouse.move(...middleOf(cover));
  await wait(200);
  const plainHover = {
    ours: await overlayCount(".inspect-box"),
    agentation: await agentationHover(),
  };
  await page.keyboard.down("Control");
  await wait(200);
  const multiHover = {
    ours: await overlayCount(".inspect-box"),
    agentation: await agentationHover(),
  };
  await page.mouse.click(...middleOf(cover));
  await page.mouse.click(base.x + 10, base.y + 10);
  await page.keyboard.up("Control");
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("these two");
  await page.keyboard.press("Enter");
  await wait(400);
  const multiNote = await lastAnnotation();
  check(
    "Ctrl-click multi-select is still Agentation's own, with its own hover outline",
    plainHover.ours === 1 &&
      plainHover.agentation === 0 &&
      multiHover.ours === 0 &&
      multiHover.agentation > 0 &&
      multiNote?.comment === "these two" &&
      multiNote.isMultiSelect === true,
    JSON.stringify({
      plainHover,
      multiHover,
      multi: multiNote?.isMultiSelect,
      comment: multiNote?.comment,
    }),
  );

  // Drag-area select is Agentation's own too: a drag across the two rows.
  const rows = [await pickBox("row-above"), await pickBox("row-below")];
  await page.mouse.move(rows[0].x - 6, rows[0].y - 6);
  await page.mouse.down();
  await page.mouse.move(rows[1].x + rows[1].w + 6, rows[1].y + rows[1].h + 6, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("dragged over");
  await page.keyboard.press("Enter");
  await wait(400);
  const dragNote = await lastAnnotation();
  check(
    "drag-area select is still Agentation's own, and the lookup is put back after it",
    dragNote?.comment === "dragged over" && (await lookupRestored()),
    `${dragNote?.comment}: ${dragNote?.element}`,
  );
  // Each still prints a block of its own (#264). Both are matched to the last click
  // before the note box opened (capturedAt "click", measured Nov 10, 2026).
  await page.keyboard.press("Shift+KeyC");
  await wait(500);
  const pickedCopy = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  // A note on several elements names them all, in Agentation's words (Greptile, #267);
  // a drag over an area it calls "Area selection".
  const ownBlock = (comment, elements) =>
    pickedCopy.split(`"${comment}"`).length === 2 &&
    new RegExp(`### \\d+\\. "${comment}"[^\\n]*\\n- Elements: ${elements}`).test(pickedCopy);
  const savedAt = await engine(() =>
    window.__motionInspector.captures
      .all()
      .filter((c) => c.comment === "these two" || c.comment === "dragged over")
      .map((c) => `${c.comment}: ${c.capturedAt}`),
  );
  check(
    "multi-select and drag-area notes each print one block of their own in the copy",
    ownBlock("these two", "2 elements: \\S") &&
      ownBlock("dragged over", "\\S") &&
      savedAt.length === 2,
    `${savedAt.join(", ")} | ${pickedCopy.match(/- Elements?: [^\n]*/g)?.join(" | ")}`,
  );

  // A note on selected text quotes the selection in its block (Ronny, Nov 10, 2026):
  // Agentation's own block used to, and the copy is ours alone now.
  // Agentation reads the page's selection at the click that makes the note.
  const above = await pickBox("row-above");
  await engine(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('[data-pick="row-above"]'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.mouse.click(...middleOf(above));
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("this word");
  await page.keyboard.press("Enter");
  await wait(400);
  const textNote = await lastAnnotation();
  await page.keyboard.press("Shift+KeyC");
  await wait(500);
  const textCopy = (await engine(() => window.__motionInspector.lastCopy))?.text ?? "";
  check(
    "a note on selected text quotes the selection in its block",
    !!textNote?.selectedText &&
      textCopy.includes(`- Selected text: ${JSON.stringify(textNote.selectedText)}`),
    `${textNote?.comment}: selected ${JSON.stringify(textNote?.selectedText)} | ${textCopy.match(/- Selected text: [^\n]*/)?.[0]}`,
  );
  await engine(() => getSelection()?.removeAllRanges());

  // ---- ↑ steps out to the parent, ↓ back in (Annotate is on, Inspect off)
  const lens = await pickBox("lens");
  await page.mouse.move(5, 5);
  const firstPick = await outlinedAt(...middleOf(lens));
  await page.keyboard.press("ArrowUp");
  await wait(100);
  const steppedOut = await outlinedBy(".inspect-box");
  const steppedChip = (await shadowText(".pick-chip")) ?? "";
  await page.keyboard.press("ArrowDown");
  await wait(100);
  const steppedIn = await outlinedBy(".inspect-box");
  await page.keyboard.press("ArrowDown");
  await wait(100);
  const atFirstPick = await outlinedBy(".inspect-box");
  check(
    "↑ outlines the parent and the chip names it; ↓ returns to the first pick; ↓ there does nothing",
    firstPick === "lens" &&
      steppedOut === "icon" &&
      steppedChip.startsWith("svg.pick-icon") &&
      steppedIn === "lens" &&
      atFirstPick === "lens",
    JSON.stringify({ firstPick, steppedOut, steppedChip, steppedIn, atFirstPick }),
  );
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowUp");
  await wait(100);
  const outermost = await engine(() => {
    const box = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".inspect-box")
      ?.getBoundingClientRect();
    let el = document.querySelector("[data-pick='icon']");
    while (el.parentElement !== document.body) el = el.parentElement;
    const r = el.getBoundingClientRect();
    return !!box && ["left", "top", "width", "height"].every((k) => Math.abs(r[k] - box[k]) < 0.5);
  });
  check("↑ repeated stops at the last element below the page body", outermost);
  const trayBox = await pickBox("tray");
  const movedAway = await outlinedAt(trayBox.x + 4, trayBox.y + 4); // clear of the dots and their marker
  const movedBack = await outlinedAt(...middleOf(lens));
  check(
    "moving the pointer to another element resets the step",
    movedAway === "tray" && movedBack === "lens",
    JSON.stringify({ movedAway, movedBack }),
  );
  // A click after stepping out annotates the element stepped to. In the note box,
  // ↑ moves the text cursor: from the end of the second line to the end of the first.
  await page.keyboard.press("ArrowUp");
  await wait(100);
  await page.mouse.click(...middleOf(lens));
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("one");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("two");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("!");
  await page.keyboard.press("Enter");
  await wait(400);
  const iconNote = await lastAnnotation();
  check(
    "with Annotate on, a click after ↑ saves the annotation on the parent",
    await annotationOn(iconNote, "icon"),
    `${iconNote?.element} ${JSON.stringify(iconNote?.boundingBox)}`,
  );
  check(
    "with the annotation's note box focused, ↑ and ↓ are left to the box",
    iconNote?.comment === "one!\ntwo",
    JSON.stringify(iconNote?.comment),
  );
  // The arrows are taken only while picking; the wheel always scrolls the page.
  await engine(() => {
    window.__arrowsSeen = [];
    document.addEventListener("keydown", (e) => {
      if (e.key.startsWith("Arrow")) window.__arrowsSeen.push(e.key);
    });
  });
  await page.mouse.move(...middleOf(await pickBox("cover")));
  const scrollBefore = await engine(() => scrollY);
  await page.keyboard.press("ArrowUp");
  await page.mouse.wheel(0, -120);
  await wait(300);
  const whilePicking = {
    arrows: await engine(() => window.__arrowsSeen.length),
    scrolled: scrollBefore - (await engine(() => scrollY)),
  };
  await page.keyboard.press("Shift+KeyA");
  await wait(300);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await wait(100);
  const bothOff = await engine(() => window.__arrowsSeen.join(","));
  check(
    "with Inspect and Annotate both off, ↑ and ↓ reach the page; the wheel scrolls throughout",
    whilePicking.arrows === 0 && whilePicking.scrolled > 50 && bothOff === "ArrowUp,ArrowDown",
    JSON.stringify({ whilePicking, bothOff }),
  );
  await page.locator("[data-pick='icon']").scrollIntoViewIfNeeded();
  // Hold S + click scopes what the picker gives.
  await page.keyboard.down("s");
  await page.mouse.click(...middleOf(await pickBox("lens")));
  await page.keyboard.up("s");
  await wait(100);
  const scopedPart = await outlinedBy(".scope-box");
  check(
    "hold S + click scopes the picked element (the lens, not the icon)",
    (await state()).scopeCount === 1 && scopedPart === "lens",
    `${scopedPart}`,
  );
  await page.keyboard.down("s");
  await page.mouse.click(10, 300);
  await page.keyboard.up("s");
  // An open shadow root in the page: the picker looks inside it.
  await engine(() => {
    const host = document.createElement("div");
    host.id = "pick-shadow-host";
    host.style.cssText = "position: fixed; left: 20px; top: 200px; width: 120px; height: 60px;";
    host.attachShadow({ mode: "open" }).innerHTML =
      '<div style="width: 120px; height: 60px; background: #ccc"><b id="inside" style="display: block; width: 40px; height: 20px; background: #333"></b></div>';
    document.body.appendChild(host);
  });
  await engine(() => window.__motionInspector.toggleInspect());
  await page.mouse.move(30, 210);
  await wait(400);
  const inShadow = await page.evaluate(
    () =>
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".inspect-card")
        ?.textContent ?? "",
  );
  check(
    "the picker looks through an open shadow root",
    inShadow.startsWith("b#inside"),
    inShadow.slice(0, 40),
  );
  await engine(() => window.__motionInspector.toggleInspect());
  await engine(() => document.getElementById("pick-shadow-host").remove());
  await page.mouse.move(5, 5);
});

// ================================================================ step 3 and fixes
section("step-3", async () => {
  // Frozen: → steps the page one frame; inspect shows the element under the pointer.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click(".account-trigger");
  await wait(700);
  await page.click(".account-trigger");
  await wait(120);
  await page.keyboard.press("Alt+KeyP");
  const op0 = await engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity));
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  const op1 = await engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity));
  check(
    "frozen: → steps the page one frame at a time",
    op1 < op0 && (await state()).frozen,
    `opacity ${op0.toFixed(4)} → ${op1.toFixed(4)} after 6 frames`,
  );
  const liveExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "triggers: click → data-state change → transitions, evidence-graded",
    /## Triggers \(evidence-graded, not causation claims\)\n\n- click on "Account" @ -?\d+ms\n  - data-state changed on Account menu \(open → closed\) \(\+\d+ms, handler\) → "opacity", "transform" started/.test(
      liveExport,
    ),
    liveExport.split("## Triggers")[1]?.split("\n\n")[1],
  );
  await page.keyboard.press("Shift+KeyI");
  const mBox = await page.locator(".menu").boundingBox();
  await page.mouse.move(mBox.x + mBox.width / 2, mBox.y + 2); // its padding, not an item
  await wait(400);
  const inspectCard = (await shadowText(".inspect-card")) ?? "";
  check(
    "inspect: card for the closing menu under the pointer (pointer-events: none)",
    inspectCard.startsWith('div.menu "Account menu"') && /opacity @ \d+%/.test(inspectCard),
    inspectCard.slice(0, 120),
  );
  const focusExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "the copy's interaction state names the focused element by its label",
    focusExport.includes('- Focused: button.account-trigger "Account"'),
    focusExport.match(/Interaction state:[^#]*/)?.[0],
  );
  check("inspect: no shield, the frozen page gets hover and clicks", !(await shadowHas(".shield")));
  await page.keyboard.press("Shift+KeyI");
  await page.keyboard.press("Alt+KeyP");
  await wait(800);

  // ⇧F: ambient filter.
  await page.keyboard.press("Shift+KeyF");
  await page.keyboard.press("Shift+KeyF");
  await wait(50);
  check(
    "⇧F cycles the ambient filter and says so",
    (await state()).filter === "all" &&
      (await shadowText(".tip")) === "Ambient filter: all animations⇧F",
  );
  const allExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "'all animations' lists the ambient pulse",
    /## Ambient animations \(filter: all animations\)\n\n- span\.sync-dot/.test(allExport),
  );
  await page.keyboard.press("Shift+KeyF");
  check(
    "…and back to involved (summarized, Lapse wording)",
    (await state()).filter === "involved" &&
      /filter 'active' or 'all animations' lists them\./.test(
        await engine(() => window.__motionInspector.buildExport([], "moderate")),
      ),
  );

  // Hold S + click: scope the next take.
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  const demo = await page.locator(".feedback-demo").boundingBox();
  await page.keyboard.down("s");
  await page.mouse.move(demo.x + 10, demo.y + 10);
  await wait(100);
  check("hold S: the element under the pointer is outlined", await shadowHas(".scope-box.picking"));
  await page.mouse.click(demo.x + 10, demo.y + 10);
  await page.keyboard.up("s");
  await wait(50);
  check(
    "S + click scopes an element (the click doesn't reach the app)",
    (await state()).scopeCount === 1 &&
      (await shadowHas(".scope-box")) &&
      (await shadowText(".badge")) === "1",
  );
  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  check(
    "scoped take: animations outside the scope hold still",
    (await engine(() =>
      document
        .querySelector(".sync-dot")
        .getAnimations()
        .every((a) => a.playState === "paused"),
    )) === true,
  );
  await page.click(".feedback-trigger");
  await wait(500);
  await page.keyboard.type("Hi!");
  await page.click(".feedback-send");
  await page.waitForSelector(".feedback-sent");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);
  await page.keyboard.press("Shift+KeyR");
  await wait(100);
  let st = await state();
  check(
    "scoped take: pulse resumes after stopping, header says scoped",
    st.replay.scoped === 1 &&
      /scoped to 1 element\)/.test(
        await engine(() => window.__motionInspector.buildExport([], "brief")),
      ),
  );
  await engine(() => window.__motionInspector.seek(350));
  const takeCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const spans = motionSpans(takeCopy);
  check(
    "a take's copy holds a Sequence, not Triggers: the click on Feedback, then what it started, in time order",
    !takeCopy.includes("## Triggers") &&
      // The button Motion mounts again at the end is another element: one of them says its place.
      /^- \d+ms click button\.feedback-trigger(:nth-child\(1\))? "Feedback" \(handler\)\n  - \d+–\d+ms button\.feedback-trigger(:nth-child\(1\))? "Feedback": opacity 1 → 0; filter blur\(0px\) → blur\(4px\) /.test(
        sequenceOf(takeCopy),
      ) &&
      spans.length > 2 &&
      spans.every(([start], i) => i === 0 || start >= spans[i - 1][0]),
    sequenceOf(takeCopy),
  );
  // Trimmed to start after the click's own motions end: only what moves in the range.
  const clickGroup = sequenceOf(takeCopy).split(/\n(?=- )/)[0];
  const clickEnd = Math.max(...spansIn(clickGroup).map(([, end]) => end));
  await engine((from) => window.__motionInspector.setTrim(from, Infinity), clickEnd + 20);
  const trimmedCopy = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const { inPoint, outPoint } = (await state()).replay;
  const trimmedSpans = motionSpans(trimmedCopy);
  check(
    "after trimming, the Sequence holds only motions inside the trim range",
    new RegExp(
      `^## Sequence, trimmed to ${Math.round(inPoint)}–${Math.round(outPoint)}ms`,
      "m",
    ).test(trimmedCopy) &&
      !/click button\.feedback-trigger/.test(sequenceOf(trimmedCopy)) &&
      trimmedSpans.length > 0 &&
      trimmedSpans.every(([start, end]) => end >= inPoint && start <= outPoint),
    `${Math.round(inPoint)}–${Math.round(outPoint)}ms: ${sequenceOf(trimmedCopy)}`,
  );
  await engine(() => window.__motionInspector.setTrim(0, Infinity));
  const briefCopy = await engine(() => window.__motionInspector.buildExport([], "brief"));
  check(
    "brief withholds the Sequence",
    briefCopy.includes("sequence, source files") && !briefCopy.includes("## Sequence"),
  );

  // Bigger track, Shift for fine scrubbing.
  const tb = await inPanel(".track").boundingBox();
  check(
    "the track is wide enough to scrub precisely",
    tb.width >= 300,
    `${Math.round(tb.width)}px`,
  );
  const D3 = st.replay.duration;
  const msPerPx = D3 / (tb.width - 20);
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.mouse.down();
  const tA = (await state()).replay.time;
  await page.keyboard.down("Shift");
  await page.mouse.move(tb.x + tb.width / 2 + 80, tb.y + tb.height / 2, { steps: 4 });
  const tB = (await state()).replay.time;
  await page.keyboard.up("Shift");
  await page.mouse.up();
  check(
    "Shift-drag scrubs 8× finer",
    Math.abs(tB - tA - (80 * msPerPx) / 8) < msPerPx * 1.5,
    `80px moved ${(tB - tA).toFixed(1)}ms (1:1 would be ${(80 * msPerPx).toFixed(0)}ms)`,
  );

  // Annotate from the bar: our bar is never annotated; pins on the track.
  await inPanel("button[aria-label='Annotate']").click();
  await wait(400);
  await inPanel("button[aria-label^='Detail level']").click();
  await wait(400);
  check(
    "annotation mode: clicking the bar doesn't annotate it",
    !(await page.evaluate(() => !!document.querySelector("[data-annotation-popup]"))),
  );
  await engine(() => window.__motionInspector.cycleDetail()); // undo the detail click (cycle back round)
  await engine(() => window.__motionInspector.cycleDetail());
  await engine(() => window.__motionInspector.cycleDetail());
  await engine(() => window.__motionInspector.seek(350));
  await page.locator(".feedback-input").click({ position: { x: 30, y: 70 } }); // step 2's marker sits at the center
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("pin me");
  await page.keyboard.press("Enter");
  await wait(400);
  check(
    "the annotation shows as a pin on the track",
    JSON.stringify((await state()).replay.pins.map((p) => [Math.round(p.time), p.comment])) ===
      JSON.stringify([[350, "pin me"]]) && (await inPanel(".pin").count()) === 1,
  );
  await inPanel("button[aria-label='Annotate']").click();
  await wait(300);
  check(
    "…and the annotate button turns annotation mode off again",
    (await engine(() =>
      document
        .querySelector("agentation-toolbar")
        .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
        .getAttribute("aria-expanded"),
    )) === "false",
  );
  await engine(() => window.__motionInspector.seek(0));
  await inPanel(".pin").click();
  check("clicking a pin jumps to its moment", Math.round((await state()).replay.time) === 350);

  // Inspect while scrubbing: card from the recording; clicks stay off the app.
  await page.keyboard.press("Shift+KeyI");
  await page.locator(".feedback-input").hover();
  await wait(400);
  check(
    "scrub inspect: card for the hovered element",
    ((await shadowText(".inspect-card")) ?? "").startsWith("textarea.feedback-input"),
  );
  await page.locator(".feedback-cancel").click();
  await wait(200);
  check(
    "scrub inspect: clicks don't reach the app (its state is at the end of the take)",
    (await engine(() => document.querySelector("[data-feedback]").dataset.stage)) === "open",
  );
  await page.keyboard.press("Shift+KeyI");
  await inPanel("button[aria-label='Discard take']").click();
  await wait(200);
  // The take's own scope cleared when it ended; scope again, then clear it by the background.
  await engine(() =>
    window.__motionInspector.toggleScope(document.querySelector(".feedback-demo")),
  );
  const rescoped = (await state()).scopeCount;
  await page.keyboard.down("s");
  await page.mouse.click(10, 300);
  await page.keyboard.up("s");
  check(
    "S + click on the page background clears the scope",
    rescoped === 1 && (await state()).scopeCount === 0,
  );
});

// ================================================================ one click, one trigger (#261)
section("one-trigger", async () => {
  // Clicking Feedback mounts the form under the still pointer, and the browser
  // logs a hover on it. At 0.1× that hover lands within a virtual millisecond
  // of the click's change, which used to blame it every time.
  await page.locator("[data-feedback]").scrollIntoViewIfNeeded();
  const demo = await page.locator(".feedback-demo").boundingBox();
  await page.mouse.move(demo.x + 10, demo.y + 10);
  await setSpeed(0.1);
  await engine(() => window.__motionInspector.startRecording());
  await wait(100);
  await page.click(".feedback-trigger");
  await wait(1500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(100));
  const text = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const inputs = sequenceInputs(text);
  check(
    "a click that mounts an element under the still pointer is one trigger, the click",
    inputs.length === 1 &&
      /^- \d+ms click button\.feedback-trigger "Feedback" \(handler\)$/.test(inputs[0]),
    inputs.join(" | ") || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
  await page.waitForSelector(".feedback-cancel");
  await wait(500);
  await page.click(".feedback-cancel");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);

  // The same with Enter, the pointer resting on the button: a click the keyboard
  // fires reports the pointer at (0, 0), which isn't where it is.
  await page.hover(".feedback-trigger");
  await page.focus(".feedback-trigger");
  await setSpeed(0.1);
  await engine(() => window.__motionInspector.startRecording());
  await wait(100);
  await page.keyboard.press("Enter");
  await wait(1500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(100));
  const byKey = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const keyInputs = sequenceInputs(byKey);
  check(
    "…and with Enter on the button, one trigger, not the hover",
    keyInputs.length === 1 && !keyInputs[0].includes("hover"),
    keyInputs.join(" | ") || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
  await page.waitForSelector(".feedback-cancel");
  await wait(500);
  await page.click(".feedback-cancel");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);

  // Enter again, after the pointer came in at the button's edge and moved to its
  // middle: the log holds a position only where the pointer crossed into an
  // element, so the page-made hover is away from the last one logged (Greptile, #267).
  const trigger = await page.locator(".feedback-trigger").boundingBox();
  await page.mouse.move(trigger.x - 20.3, trigger.y + 5.2);
  await page.mouse.move(trigger.x + 0.4, trigger.y + 5.2);
  await page.mouse.move(trigger.x + trigger.width / 2 + 0.3, trigger.y + trigger.height / 2 + 0.6, {
    steps: 3,
  });
  await page.focus(".feedback-trigger");
  await setSpeed(0.1);
  await engine(() => window.__motionInspector.startRecording());
  await wait(100);
  await page.keyboard.press("Enter");
  await wait(1500);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(100));
  const afterMove = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const movedInputs = sequenceInputs(afterMove);
  check(
    "…and with Enter after the pointer moved inside the button, one trigger, not the hover",
    movedInputs.length === 1 && !movedInputs[0].includes("hover"),
    movedInputs.join(" | ") || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await setSpeed(1);
  await page.waitForSelector(".feedback-cancel");
  await wait(500);
  await page.click(".feedback-cancel");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);

  // A wheel scroll that brings a card under the still pointer: its hover lift is
  // the hover's, not the click's from just before it.
  const cardTop = await engine(
    () => document.querySelector(".card").getBoundingClientRect().top + window.scrollY,
  );
  await engine((y) => window.scrollTo(0, y - 400), cardTop);
  await wait(300);
  const card = await page.locator(".card").first().boundingBox();
  await page.mouse.move(card.x + card.width / 2, card.y - 150);
  await engine(() => window.__motionInspector.startRecording());
  await wait(200);
  await page.mouse.click(card.x + card.width / 2, card.y - 150);
  await wait(300);
  await page.mouse.wheel(0, 200);
  await wait(800);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(640));
  const byWheel = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const wheelSequence = sequenceOf(byWheel);
  check(
    "a card a wheel scroll brings under the still pointer lifts on the hover",
    /^- \d+ms hover p "12 active" \([a-z ]+\)\n  - \d+–\d+ms div\.card(:nth-child\(\d+\))? "Projects 12 active": box-shadow .*; transform /m.test(
      wheelSequence,
    ),
    wheelSequence || "no Sequence",
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => window.scrollTo(0, 0));
  await wait(300);
});

// ================================================================ step 4: performance and page-load takes
section("page-load", async () => {
  await page.keyboard.press("Alt+KeyP");
  const livePerf = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  await page.keyboard.press("Alt+KeyP");
  check(
    "live frames get a Performance section (LoAF tier, live, display Hz)",
    /## Performance \(LoAF tier, live at 1×, display \d+Hz\)\n\n- (No long frames \(≥50ms\) observed in the last 3s|\d+ long frames?)/.test(
      livePerf,
    ),
    livePerf.match(/## Performance.*/)?.[0],
  );

  await Promise.all([page.waitForEvent("load"), page.keyboard.press("Shift+KeyL")]);
  await wait(50);
  const pl = await engine(() => ({
    mode: window.__motionInspector.getState().mode,
    early: window.__motionInspectorEarly?.records.length ?? 0,
  }));
  check(
    "⇧L reloads with recording already live (from document_start)",
    pl.mode === "recording" && pl.early > 0,
    JSON.stringify(pl),
  );
  await wait(1500);
  await page.keyboard.press("Shift+KeyR");
  await wait(150);
  const plState = (await state()).replay;
  const bootBar = () =>
    engine(() => {
      const b = document.querySelector("[data-boot-bar]");
      return b ? new DOMMatrix(getComputedStyle(b).transform).a : null;
    });
  await engine(() => window.__motionInspector.seek(0));
  const bar0 = await bootBar();
  await engine((t) => window.__motionInspector.seek(t), plState.duration);
  const barEnd = await bootBar();
  check(
    // 0 is its first painted frame; a take that started late, at boot, shows it full.
    "page-load take starts at first paint: the pre-JS boot bar is still filling at 0ms and gone at the end",
    bar0 !== null && bar0 >= 0 && bar0 < 0.9 && barEnd === null,
    `scaleX at 0ms ${bar0?.toFixed(2)}, at end ${barEnd}`,
  );
  await engine(() => window.__motionInspector.seek(150));
  const plExport = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  const sectionsIn = (sequence) =>
    Array.from(
      sequence.matchAll(/^  - [-\d]+–\d+ms (\d+) × section\.section, (\d+ms apart|together): /gm),
      (m) => m[1],
    );
  check(
    "header marks the page-load take",
    /^# Animation State at 150ms into \d+ms recording \(page load, from first paint\)/.test(
      plExport,
    ),
    plExport.split("\n")[0],
  );
  check(
    "Performance section: Lapse layout with dropped frames and property costs",
    /## Performance \(LoAF tier, recorded at 1×, display \d+Hz\)\n\n- (No long frames|\d+ long frames?)[^\n]*\n- (No dropped-frame clusters detected|Dropped-frame clusters: [^\n]+)\n- Animated property costs: [^\n]*section\.section animates opacity \(composite\), transform \(composite\)/.test(
      plExport,
    ),
    plExport.match(/## Performance[\s\S]*?\n\n/)?.[0],
  );
  check(
    // The stylesheet staggers sections 1–4 by 40ms and starts 5–9 together, with the fifth.
    "the Sequence collapses the nine sections: 5 × section.section 40ms apart, then 4 together",
    sectionsIn(sequenceOf(plExport)).join(" + ") === "5 + 4",
    sequenceOf(plExport) || "no Sequence",
  );
  check(
    "brief withholds performance",
    (await engine(() => window.__motionInspector.buildExport([], "brief"))).includes(
      "keyframes, performance, sequence",
    ),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(50);
  check(
    "leaving the timeline doesn't replay the page's intro",
    (await engine(() => Number(getComputedStyle(document.querySelector(".section")).opacity))) ===
      1,
  );
  await page.reload();
  await wait(600);
  check("a normal reload afterwards isn't a page-load take", (await state()).mode === "idle");
});

// ================================================================ one bar: Agentation's controls in ours
section("one-bar", async () => {
  await saveAnnotationIfNone();
  await page.evaluate(() => window.scrollTo(0, 0));
  const annotationCount = () =>
    engine((key) => JSON.parse(localStorage.getItem(key) ?? "[]").length, ANNOTATIONS_KEY);
  const count0 = await annotationCount();
  check(
    "annotate shows the annotation count",
    count0 > 0 &&
      (await inPanel("[aria-label='Annotate'] .badge").textContent()) === String(count0),
    `${count0}`,
  );
  check(
    "a saved annotation on this page: detail, copy and ⋯ show with Annotate off",
    same(await barButtons(), EXPANDED),
    `${await barButtons()}`,
  );
  await inPanel("button[aria-label='More']").click();
  await wait(200);
  const moreItems = await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ].map((b) => b.textContent),
  );
  check(
    "⋯ menu: clear annotations and Agentation settings",
    moreItems.includes(`Clear ${count0} annotation${count0 === 1 ? "" : "s"}`) &&
      moreItems.includes("Agentation settings"),
    JSON.stringify(moreItems),
  );
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  const settingsLayout = await page.evaluate(() => {
    const r = document.querySelector("agentation-toolbar").shadowRoot;
    const sp = r.querySelector("[data-agentation-settings-panel]");
    const ours = document.querySelector("[data-motion-inspector]").shadowRoot;
    const bar = ours.querySelector(".clip").getBoundingClientRect();
    const s = sp.getBoundingClientRect();
    return {
      open:
        sp.getAttribute("aria-hidden") === "false" && getComputedStyle(sp).visibility === "visible",
      barHidden:
        getComputedStyle(r.querySelector("[data-agentation-toolbar]")).visibility === "hidden",
      rightGap: Math.round(bar.right - s.right),
      gapAbove: Math.round(bar.top - s.bottom),
      morePressed:
        ours.querySelector("[data-settings-toggle]").getAttribute("aria-expanded") === "true",
      annotatePressed:
        ours.querySelector("button[aria-label='Annotate']").getAttribute("aria-pressed") === "true",
    };
  });
  check(
    "…settings open as a popover on our bar, without Agentation's own bar",
    settingsLayout.open &&
      settingsLayout.barHidden &&
      settingsLayout.rightGap === 0 &&
      settingsLayout.gapAbove >= 4 &&
      settingsLayout.gapAbove <= 12,
    JSON.stringify(settingsLayout),
  );
  check(
    "…⋯ shows it's open, annotate doesn't",
    settingsLayout.morePressed && !settingsLayout.annotatePressed,
  );
  await page.mouse.click(40, 200);
  await wait(500);
  const afterOutside = await page.evaluate(() => {
    const host = document.querySelector("agentation-toolbar");
    return {
      revealed: host.hasAttribute("data-motion-inspector-reveal"),
      feedback: host.shadowRoot
        .querySelector('[aria-keyshortcuts*="Shift+F"]')
        .getAttribute("aria-expanded"),
      popup:
        !!document.querySelector("[data-annotation-popup]") ||
        !!host.shadowRoot.querySelector("[data-annotation-popup]"),
    };
  });
  check(
    "…a click outside closes settings and turns annotate back off",
    !afterOutside.revealed && afterOutside.feedback === "false" && !afterOutside.popup,
    JSON.stringify(afterOutside),
  );
  await page.evaluate(() =>
    [...document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label") === "More")
      .click(),
  );
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  await inPanel("[data-settings-toggle]").click();
  await wait(500);
  check(
    "…⋯ closes settings again (without opening its menu)",
    await page.evaluate(() => {
      const host = document.querySelector("agentation-toolbar");
      return (
        !host.hasAttribute("data-motion-inspector-reveal") &&
        !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".menu")
      );
    }),
  );
  await page.evaluate(() =>
    [...document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll("button")]
      .find((b) => b.getAttribute("aria-label") === "More")
      .click(),
  );
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  await wait(600);
  await page.keyboard.press("Escape");
  await wait(500);
  check(
    "Escape closes settings and puts focus back on ⋯",
    await page.evaluate(() => {
      const ours = document.querySelector("[data-motion-inspector]").shadowRoot;
      return (
        !document
          .querySelector("agentation-toolbar")
          .hasAttribute("data-motion-inspector-reveal") &&
        ours.activeElement?.hasAttribute("data-settings-toggle")
      );
    }),
  );
  await page.evaluate(() =>
    document.querySelector("[data-motion-inspector]").shadowRoot.activeElement?.blur(),
  );
  const anchored = await page.evaluate(
    () =>
      innerHeight -
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .getBoundingClientRect().bottom,
  );
  check(
    "bar is anchored 16px from the bottom with CSS (follows Safari's toolbar)",
    Math.round(anchored) === 16 &&
      (await page.evaluate(
        () =>
          getComputedStyle(
            document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".panel"),
          ).bottom,
      )) === "16px",
    `${anchored}`,
  );
  await inPanel("button[aria-label='Annotate']").click(); // leave feedback mode
  await wait(300);
  if (
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "true",
    )
  ) {
    await inPanel("button[aria-label='Annotate']").click();
    await wait(300);
  }
  await inPanel("button[aria-label='More']").click();
  await wait(200);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent.startsWith("Clear"))
      .click(),
  );
  await wait(900);
  check(
    "⋯ → Clear removes Agentation's annotations",
    (await annotationCount()) === 0 &&
      (await inPanel("[aria-label='Annotate'] .badge").count()) === 0,
  );
  check("…and the bar is slim again", same(await barButtons(), SLIM), `${await barButtons()}`);
  check(
    "…and leaves annotate mode off, as it was",
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "false",
    ),
  );
});

// ---------------------------------------------------------------- touch: 44px targets, 16px margins at 375px
section("touch", async () => {
  const phone = await browser.newContext({
    viewport: { width: 375, height: 700 },
    hasTouch: true,
    isMobile: true,
  });
  const mp = await phone.newPage();
  await mp.goto(TEST_PAGE);
  await mp.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await mp.waitForTimeout(800);
  const touchLayout = () =>
    mp.evaluate(() => {
      const r = document.querySelector("[data-motion-inspector]").shadowRoot;
      const clip = r.querySelector(".clip").getBoundingClientRect();
      const small = [...r.querySelectorAll(".content button")]
        .filter((b) => b.offsetParent)
        .map((b) => b.getBoundingClientRect())
        .filter((b) => b.width < 44 || b.height < 44).length;
      const track = r.querySelector(".track");
      return {
        small,
        left: Math.round(clip.left),
        right: Math.round(innerWidth - clip.right),
        height: Math.round(clip.height),
        track: track ? Math.round(track.getBoundingClientRect().width) : null,
      };
    });
  const idleTouch = await touchLayout();
  const idleTouchButtons = await barButtons(mp);
  await mp.locator("[data-motion-inspector] button[aria-label='Annotate']").tap();
  await mp.waitForTimeout(700);
  const expandedTouch = await touchLayout();
  const expandedTouchButtons = await barButtons(mp);
  await mp.locator("[data-motion-inspector] button[aria-label='Annotate']").tap();
  await mp.waitForTimeout(500);
  await mp.evaluate(() => window.__motionInspector.startRecording());
  await mp.waitForTimeout(300);
  await mp.evaluate(() => window.__motionInspector.stopRecording());
  await mp.waitForTimeout(600);
  const timelineTouch = await touchLayout();
  // Press and hold, then drag: 8× finer. Real touch events through CDP, so pointerType is "touch".
  const cdp = await phone.newCDPSession(mp);
  const tb2 = await mp.evaluate(() => {
    const r = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".track")
      .getBoundingClientRect();
    return { x: r.left, y: r.top + r.height / 2, w: r.width };
  });
  const touch = (type, x) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: tb2.y }],
    });
  const x0 = tb2.x + tb2.w * 0.5;
  await touch("touchStart", x0);
  await mp.waitForTimeout(450);
  const tHold = await mp.evaluate(() => window.__motionInspector.getState().replay.time);
  const fineShown = await mp.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".track")
      .hasAttribute("data-fine"),
  );
  for (let i = 1; i <= 8; i++) await touch("touchMove", x0 + i * 5);
  await touch("touchEnd");
  await mp.waitForTimeout(100);
  const st2 = await mp.evaluate(() => window.__motionInspector.getState().replay);
  const msPerPx2 = st2.duration / (tb2.w - 20);
  check(
    "touch: press and hold, then drag, scrubs 8× finer",
    fineShown && Math.abs(st2.time - tHold - (40 * msPerPx2) / 8) < msPerPx2 * 1.5,
    `40px moved ${(st2.time - tHold).toFixed(1)}ms (1:1 would be ${(40 * msPerPx2).toFixed(0)}ms)`,
  );
  await mp.locator("[data-motion-inspector] button[aria-label='Play']").tap();
  await mp.waitForTimeout(50);
  check(
    "touch: tapping a button doesn't flash its tooltip",
    (await mp.evaluate(
      () =>
        document.querySelector("[data-motion-inspector]").shadowRoot.querySelectorAll(".tip")
          .length,
    )) === 0,
  );
  check(
    "touch: every bar button is 44px+, with 16px+ margins at 375px (idle, expanded and timeline)",
    [idleTouch, expandedTouch, timelineTouch].every(
      (t) => t.small === 0 && t.left >= 16 && t.right >= 16,
    ) && idleTouch.height === 48,
    JSON.stringify({ idleTouch, expandedTouch, timelineTouch }),
  );
  check(
    "touch: the idle bar is slim, and at 375px the expanded bar keeps detail inside ⋯",
    same(idleTouchButtons, SLIM) &&
      same(
        expandedTouchButtons,
        EXPANDED.filter((b) => !b.startsWith("Detail")),
      ) &&
      expandedTouch.left > 16 &&
      expandedTouch.left < idleTouch.left,
    JSON.stringify({ idleTouchButtons, expandedTouchButtons }),
  );
  check(
    "touch: on a phone the timeline is two rows, the track full width over the controls",
    timelineTouch.height > 80 && timelineTouch.track >= 300,
    JSON.stringify(timelineTouch),
  );
  // iOS 26 Safari: the fixed layout runs under its floating toolbar while the visual viewport
  // stops above it. Fake a 90px overlap and check that the bar (and the settings anchor) lift.
  const barBottom = () =>
    mp.evaluate(
      () =>
        innerHeight -
        document
          .querySelector("[data-motion-inspector]")
          .shadowRoot.querySelector(".panel")
          .getBoundingClientRect().bottom,
    );
  const restBottom = await barBottom();
  await mp.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      get: () => innerHeight - 90,
      configurable: true,
    });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await mp.waitForTimeout(400); // sampled once things are quiet, then eased in
  const liftedBottom = await barBottom();
  const settingsLift = await mp.evaluate(() =>
    getComputedStyle(document.querySelector("agentation-toolbar"))
      .getPropertyValue("--mi-lift")
      .trim(),
  );
  check(
    "touch: the bar lifts above a toolbar that overlaps the fixed layout (iOS 26 Safari)",
    Math.round(restBottom) === 16 && Math.round(liftedBottom) === 106 && settingsLift === "90px",
    `${restBottom} → ${liftedBottom}, settings ${settingsLift}`,
  );
  await mp.evaluate(() => {
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await mp.waitForTimeout(600); // quiet for 150ms, then a 240ms ease
  const stillBottom = await barBottom();
  await mp.evaluate(() => {
    Object.defineProperty(visualViewport, "height", {
      get: () => innerHeight - 400,
      configurable: true,
    }); // a glitch, not a toolbar
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await mp.waitForTimeout(300);
  const glitchBottom = await barBottom();
  await mp.evaluate(() => {
    delete visualViewport.height;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  check(
    "touch: the lift goes when the overlap goes, and ignores implausible jumps",
    Math.round(stillBottom) === 16 && Math.round(glitchBottom) === 16,
    `${stillBottom} / ${glitchBottom}`,
  );
  await mp.setViewportSize({ width: 380, height: 700 }); // rotation-like width change resets it
  await mp.waitForTimeout(500);
  check(
    "touch: a width change (rotation) re-measures the lift",
    Math.round(await barBottom()) === 16,
    `${await barBottom()}`,
  );
  await mp.setViewportSize({ width: 375, height: 700 });
  await mp.waitForTimeout(300);
  // Typing: the bar steps aside for the keyboard, and comes back after.
  await mp.locator("[data-motion-inspector] button[aria-label='Discard take']").tap();
  await mp.waitForTimeout(400);
  const hiddenWhile = async (fn) => {
    await mp.evaluate(fn);
    await mp.waitForTimeout(250);
    return mp.evaluate(() => {
      const p = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel");
      return p.hasAttribute("data-hidden") && getComputedStyle(p).opacity === "0";
    });
  };
  const hiddenTyping = await hiddenWhile(() => {
    const t = document.createElement("textarea");
    t.id = "smoke-field";
    document.body.appendChild(t);
    t.focus();
  });
  const hiddenAfter = await hiddenWhile(() => document.getElementById("smoke-field").blur());
  check(
    "touch: the bar hides while typing in a field and comes back after",
    hiddenTyping && !hiddenAfter && Math.round(await barBottom()) === 16,
    `${hiddenTyping} ${hiddenAfter}`,
  );
  // Inspect on touch: a tap stands in for hover. First tap on an element inspects it
  // (no click); a second tap on the same element clicks it.
  await mp.evaluate(() => window.scrollTo(0, 0));
  await mp.locator("[data-motion-inspector] button[aria-label='Inspect']").tap();
  await mp.waitForTimeout(150);
  const acct = await mp.locator("button", { hasText: "Account" }).first().boundingBox();
  const menuOpen = () =>
    mp.evaluate(
      () => document.querySelector("[data-account-menu]")?.getAttribute("data-state") === "open",
    );
  await mp.touchscreen.tap(acct.x + acct.width / 2, acct.y + acct.height / 2);
  await mp.waitForTimeout(400);
  const tapCard = await mp.evaluate(
    () =>
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".inspect-card")
        ?.textContent ?? "",
  );
  const openAfterFirst = await menuOpen();
  await mp.touchscreen.tap(acct.x + acct.width / 2, acct.y + acct.height / 2);
  await mp.waitForTimeout(400);
  const openAfterSecond = await menuOpen();
  check(
    "touch inspect: a tap shows the card without clicking; a second tap clicks",
    tapCard.includes("Account") && !openAfterFirst && openAfterSecond,
    JSON.stringify({ tapCard: tapCard.slice(0, 40), openAfterFirst, openAfterSecond }),
  );
  await mp.touchscreen.tap(acct.x + acct.width / 2, acct.y + acct.height / 2); // close it again
  await mp.waitForTimeout(300);
  // A finger gets 12px of forgiveness around a tiny shape.
  await mp.locator("[data-pick='dot']").scrollIntoViewIfNeeded();
  const tapped = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='dot']").getBoundingClientRect();
    return { x: r.left - 10, y: r.top + r.height / 2 };
  });
  await mp.touchscreen.tap(tapped.x, tapped.y);
  await mp.waitForTimeout(300);
  const tapOutline = await outlinedBy(".inspect-box", mp);
  check("touch: a tap 10px from the tiny shape picks it", tapOutline === "dot", `${tapOutline}`);
  // A keyboard connected to the phone: ↑ and ↓ step the tapped element's outline, as on the Mac.
  const lensTap = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='lens']").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const coverSpot = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='cover']").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const tapThenOutline = async (spot) => {
    await mp.touchscreen.tap(spot.x, spot.y);
    await mp.waitForTimeout(300);
    return outlinedBy(".inspect-box", mp);
  };
  const pressThenOutline = async (key) => {
    await mp.keyboard.press(key);
    await mp.waitForTimeout(200);
    return outlinedBy(".inspect-box", mp);
  };
  const touchSteps = {
    tapped: await tapThenOutline(lensTap),
    up: await pressThenOutline("ArrowUp"),
    down: await pressThenOutline("ArrowDown"),
    upAgain: await pressThenOutline("ArrowUp"),
    elsewhere: await tapThenOutline(coverSpot),
    back: await tapThenOutline(lensTap),
  };
  check(
    "touch with a keyboard: ↑ and ↓ step the tapped element's outline, and a tap elsewhere resets the step",
    JSON.stringify(touchSteps) ===
      JSON.stringify({
        tapped: "lens",
        up: "icon",
        down: "lens",
        upAgain: "icon",
        elsewhere: "cover",
        back: "lens",
      }),
    JSON.stringify(touchSteps),
  );
  // While annotating, the first tap goes through: Agentation opens its note box on the tapped element.
  await mp.locator("[data-motion-inspector] button[aria-label='Annotate']").tap();
  await mp.waitForTimeout(500);
  const coverTap = await mp.evaluate(() => {
    const r = document.querySelector("[data-pick='cover']").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await mp.touchscreen.tap(coverTap.x, coverTap.y);
  const tapWentThrough = await mp
    .waitForSelector("[data-annotation-popup] textarea", { state: "visible", timeout: 2000 })
    .then(
      () => true,
      () => false,
    );
  check("touch: taps go through while annotating", tapWentThrough);
  await mp.keyboard.press("Escape");
  await mp.waitForTimeout(300);
  // Annotate off again through Agentation's own toggle: the bar is away while its note box has the keyboard.
  await mp.evaluate(() =>
    document
      .querySelector("agentation-toolbar")
      .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
      .click(),
  );
  await mp.waitForTimeout(400);
  await mp.evaluate(() => window.scrollTo(0, 0));
  await mp.waitForTimeout(200);
  // A scroll starts on a new element but never clicks: it must not eat the next tap on the bar.
  const sy = 400;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 120, y: sy }],
  });
  for (let i = 1; i <= 6; i++)
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: 120, y: sy - i * 25 }],
    });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await mp.waitForTimeout(1200); // a tap during the fling only stops the scroll (browser behavior)
  await mp.locator("[data-motion-inspector] button[aria-label='Inspect']").tap();
  await mp.waitForTimeout(300);
  check(
    "touch inspect: after a scroll, the next tap on the bar still works",
    (await mp.evaluate(() => window.__motionInspector.getState().inspect)) === false,
  );

  // Pinch zoom on touch: the bar stays at the bottom centre of what is on screen, at
  // its normal size, as with a mouse (Ronny, Nov 10, 2026).
  const touchBar = () =>
    mp.evaluate(() => {
      const v = visualViewport;
      const r = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".clip")
        .getBoundingClientRect();
      const round = (n) => Math.round(n * 10) / 10;
      return {
        left: round((r.left - v.offsetLeft) * v.scale),
        right: round((v.offsetLeft + v.width - r.right) * v.scale),
        bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
        width: round(r.width * v.scale),
        height: round(r.height * v.scale),
      };
    });
  await mp.evaluate(() => window.scrollTo(0, 0));
  await mp.waitForTimeout(300);
  const touchBarRest = await touchBar();
  // While the view is moving the bar steps out (on a phone it can't follow the
  // fingers without wobbling), and it eases back in once the view is still.
  const barAway = () =>
    mp.evaluate(() =>
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .hasAttribute("data-moving"),
    );
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.5 });
  await mp.waitForTimeout(60);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(60);
  const outWhileZooming = await barAway();
  await mp.waitForTimeout(600);
  const backWhenStill =
    !(await barAway()) &&
    (await mp.evaluate(
      () =>
        getComputedStyle(
          document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".panel"),
        ).opacity,
    )) === "1";
  check(
    "touch: the bar steps out while the zoom is changing and is back once it is still",
    outWhileZooming && backWhenStill,
    JSON.stringify({ outWhileZooming, backWhenStill }),
  );
  // From the frame review of Ronny's iPhone recording (Nov 10, 2026): the bar must be
  // gone before the page moves, must not move while it is away, and must not come back
  // while fingers are down.
  const barStyle = () =>
    mp.evaluate(() => {
      const p = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel");
      return {
        away: p.hasAttribute("data-moving"),
        opacity: getComputedStyle(p).opacity,
        scale: p.style.getPropertyValue("--vs"),
      };
    });
  const fingers = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await mp.waitForTimeout(600);
  await fingers("touchStart", [
    [120, 300],
    [240, 420],
  ]);
  await mp.waitForTimeout(40);
  const twoDown = await barStyle();
  await mp.waitForTimeout(500);
  const twoHeld = await barStyle();
  await fingers("touchEnd", []);
  await mp.waitForTimeout(500);
  const twoUp = await barStyle();
  check(
    "touch: two fingers down hide the bar at once, with no fade, until they lift",
    twoDown.away && twoDown.opacity === "0" && twoHeld.away && !twoUp.away && twoUp.opacity === "1",
    JSON.stringify({ twoDown, twoHeld, twoUp }),
  );
  // The fingers' element leaves the page mid-touch: its touchend never reaches the
  // window, and the bar must come back all the same.
  await mp.evaluate(() => {
    const d = document.createElement("div");
    d.id = "mi-gone-mid-touch";
    d.style.cssText = "position:fixed;inset:0;z-index:2147483646";
    document.body.append(d);
  });
  await fingers("touchStart", [
    [120, 300],
    [240, 420],
  ]);
  await mp.waitForTimeout(40);
  const goneDown = await barStyle();
  await mp.evaluate(() => document.getElementById("mi-gone-mid-touch").remove());
  await fingers("touchEnd", []);
  await mp.waitForTimeout(500);
  const goneUp = await barStyle();
  check(
    "touch: the bar comes back when the touched element left the page before the fingers lifted",
    goneDown.away && !goneUp.away && goneUp.opacity === "1",
    JSON.stringify({ goneDown, goneUp }),
  );
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(600);
  const zoomedStill = await barStyle();
  await fingers("touchStart", [[200, 300]]);
  await fingers("touchMove", [[200, 290]]);
  await fingers("touchMove", [[200, 280]]);
  await mp.waitForTimeout(40);
  const panning = await barStyle();
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 3 });
  await mp.waitForTimeout(500);
  const heldAtThree = await barStyle();
  const shell = () =>
    mp.evaluate(() => {
      const r = document.querySelector("[data-motion-inspector]").shadowRoot;
      const t = getComputedStyle(r.querySelector(".shell")).transform;
      return {
        opacity: Number(getComputedStyle(r.querySelector(".panel")).opacity),
        scale: t === "none" ? 1 : Number(t.slice(7).split(",")[0]),
      };
    });
  const shellAway = await shell();
  await fingers("touchEnd", []);
  // The return, sampled as it happens: it fades and grows in together.
  const returning = [];
  for (let i = 0; i < 40; i++) {
    returning.push(await shell());
    await mp.waitForTimeout(12);
  }
  await mp.waitForTimeout(400);
  const fingerUp = await barStyle();
  const shellBack = await shell();
  check(
    "touch: the bar comes back eased, growing in from slightly small as it fades in",
    shellAway.scale === 0.96 &&
      shellBack.scale === 1 &&
      shellBack.opacity === 1 &&
      returning.some((f) => f.opacity > 0.05 && f.opacity < 0.95 && f.scale > 0.96 && f.scale < 1),
    JSON.stringify({
      shellAway,
      mid: returning.filter((f) => f.opacity > 0 && f.opacity < 1).slice(0, 6),
    }),
  );
  // Safari keeps resizing its toolbar after the fingers lift: the view changes with
  // no touch and no change of zoom. The bar glides to its new place; it doesn't blink out.
  await mp.setViewportSize({ width: 375, height: 640 });
  await mp.waitForTimeout(50);
  const afterResize = await barStyle();
  await mp.waitForTimeout(600);
  const glided = await touchBar();
  await mp.setViewportSize({ width: 375, height: 700 });
  await mp.waitForTimeout(600);
  check(
    "touch: a change of view with no touch and the same zoom moves the bar without hiding it",
    !afterResize.away && afterResize.opacity === "1" && Math.abs(glided.bottom - 16) <= 1.5,
    JSON.stringify({ afterResize, glided }),
  );
  check(
    "touch: a zoomed pan hides the bar; it stays put and away while the finger is down, then returns placed for the new zoom",
    !zoomedStill.away &&
      zoomedStill.scale === "0.5" &&
      panning.away &&
      heldAtThree.away &&
      heldAtThree.scale === "0.5" &&
      !fingerUp.away &&
      Math.abs(Number(fingerUp.scale) - 1 / 3) < 0.001,
    JSON.stringify({ zoomedStill, panning, heldAtThree, fingerUp }),
  );
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(600);
  const touchScale = await mp.evaluate(() => visualViewport.scale);
  const touchBarZoomed = await touchBar();
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await mp.waitForTimeout(500);
  const touchBarBack = await touchBar();
  const sameBar = (a, b) => Object.keys(a).every((k) => Math.abs(a[k] - b[k]) <= 1.5);
  check(
    "touch: under 2× pinch zoom the bar is at the bottom centre of what is on screen, at its normal size, and back in place after",
    touchScale === 2 &&
      touchBarRest.bottom === 16 &&
      touchBarRest.height === 48 &&
      sameBar(touchBarZoomed, touchBarRest) &&
      sameBar(touchBarBack, touchBarRest),
    JSON.stringify({ touchBarRest, touchBarZoomed, touchBarBack }),
  );

  // A tap that inspects under 2× zoom: the outline hugs what was tapped, and the card
  // is on screen at its normal size (#247: the card, chip and outline stay in view at
  // normal size under pinch zoom on touch too).
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  await mp.waitForTimeout(600);
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  // A third of the way down the middle of what is on screen (touch points are given
  // in screen px, from the visible area's corner).
  const tapAt = await mp.evaluate(() => ({
    x: (visualViewport.width / 2) * visualViewport.scale,
    y: (visualViewport.height / 3) * visualViewport.scale,
  }));
  await fingers("touchStart", [[tapAt.x, tapAt.y]]);
  await fingers("touchEnd", []);
  await mp.waitForTimeout(500);
  const tapOverlays = await mp.evaluate(() => {
    const v = visualViewport;
    const root = document.querySelector("[data-motion-inspector]").shadowRoot;
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    };
    const outline = box(root.querySelector(".inspect-box"));
    const card = box(root.querySelector(".inspect-card"));
    const same = (el) => {
      const r = el.getBoundingClientRect();
      return ["x", "y", "w", "h"].every(
        (k) => Math.abs({ x: r.left, y: r.top, w: r.width, h: r.height }[k] - outline[k]) < 1,
      );
    };
    return {
      scale: v.scale,
      outline,
      card,
      hugs: !!outline && [...document.querySelectorAll("body *")].some(same),
      cardOnScreen: card && {
        width: Math.round(card.w * v.scale),
        inView:
          card.x >= v.offsetLeft - 0.5 &&
          card.y >= v.offsetTop - 0.5 &&
          card.x + card.w <= v.offsetLeft + v.width + 0.5 &&
          card.y + card.h <= v.offsetTop + v.height + 0.5,
      },
    };
  });
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await mp.waitForTimeout(500);
  check(
    "touch, 2× zoom: a tap with Inspect on outlines what was tapped, and the card is on screen at its normal size",
    tapOverlays.scale === 2 &&
      tapOverlays.hugs &&
      Math.abs(tapOverlays.cardOnScreen?.width - 300) <= 2 &&
      tapOverlays.cardOnScreen?.inView,
    JSON.stringify(tapOverlays),
  );

  // Picking by tap must not take the keyboard: the search bar focuses its field on a
  // press on its icon or its edge, and a tap that only inspects or annotates is not a
  // press on the page (Ronny's iPhone, Nov 10, 2026: the keyboard came up).
  await mp.goto(`${BASE}/preview`);
  await mp.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await mp.waitForTimeout(1500);
  const iconPoint = await mp.evaluate(() => {
    const input = document.querySelector("input");
    input.scrollIntoView({ block: "center" });
    const r = input.parentElement.querySelector("svg").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const focused = () => mp.evaluate(() => document.activeElement?.tagName ?? null);
  await mp.touchscreen.tap(iconPoint.x, iconPoint.y);
  await mp.waitForTimeout(300);
  const plainTap = await focused();
  await mp.evaluate(() => document.activeElement?.blur());
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  await mp.waitForTimeout(300);
  await mp.touchscreen.tap(iconPoint.x, iconPoint.y);
  await mp.waitForTimeout(400);
  const inspectTap = {
    focus: await focused(),
    card: await mp.evaluate(
      () =>
        !!document
          .querySelector("[data-motion-inspector]")
          .shadowRoot.querySelector(".inspect-card"),
    ),
  };
  await mp.evaluate(() => window.__motionInspector.toggleInspect());
  await mp.evaluate(() => document.activeElement?.blur()); // the bar is away while a field has the keyboard
  await mp.waitForTimeout(300);
  await mp.keyboard.press("Shift+KeyA");
  await mp.waitForTimeout(600);
  await mp.touchscreen.tap(iconPoint.x, iconPoint.y);
  const notePopup = await mp
    .waitForSelector("[data-annotation-popup] textarea", { state: "visible", timeout: 2000 })
    .then(
      () => true,
      () => false,
    );
  const annotateTap = await mp.evaluate(() => {
    const a = document.activeElement;
    return a === document.querySelector("input") ? "the search field" : "elsewhere";
  });
  check(
    "touch: a tap that inspects or annotates the search icon doesn't put the cursor in the search field",
    plainTap === "INPUT" &&
      inspectTap.focus !== "INPUT" &&
      inspectTap.card &&
      notePopup &&
      annotateTap === "elsewhere",
    JSON.stringify({ plainTap, inspectTap, notePopup, annotateTap }),
  );
  await mp.keyboard.press("Escape");

  await phone.close();
});

// ================================================================ step 5: video takes (⇧V)
section("video", async () => {
  await page.evaluate(() => window.scrollTo(0, 0));
  const beforeVideo = await barButtons();
  await page.keyboard.press("Shift+KeyV");
  await until(() => window.__motionInspector.getState().video?.status === "recording");
  check("⇧V works from the five-button bar", same(beforeVideo, SLIM), `${beforeVideo}`);
  check(
    "⇧V starts a video take (tab capture) with the DOM recorder underneath",
    (await state()).mode === "recording",
  );
  await wait(300);
  await page.click(".account-trigger");
  await wait(700);
  await page.keyboard.press("Shift+KeyV");
  await until(() => window.__motionInspector.getState().video?.status === "ready", 8000);
  await until(
    () =>
      !!document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector("video[data-ready]"),
    8000,
  );
  const vt = await state();
  check(
    "⇧V stops it onto the timeline, with markers from the DOM take",
    vt.mode === "replay" && vt.replay.markers.length > 0,
    JSON.stringify(vt.replay.markers),
  );
  const vMid = vt.replay.markers[0] + 100;
  await engine((t) => window.__motionInspector.seek(t), vMid);
  await until(() => {
    const v = document.querySelector("[data-motion-inspector]").shadowRoot.querySelector("video");
    const want = window.__motionInspector.videoTimeAt(
      window.__motionInspector.getState().replay.time,
    );
    return !v.seeking && Math.abs(v.currentTime - want) < 0.005;
  }, 4000);
  check("scrubbing seeks the video to the playhead", true);
  const vExport = await engine(() =>
    window.__motionInspector.command("export", { detail: "moderate" }),
  );
  check(
    "video take export: header says so, and the DOM state is there",
    /^# Animation State at \d+ms into \d+ms recording \(video take\)/.test(vExport) &&
      vExport.includes("Account menu"),
    vExport.split("\n")[0],
  );
  await page.keyboard.press("Shift+KeyV");
  await wait(100);
  const peek = await page.evaluate(() => ({
    hidden: document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("video")
      .hasAttribute("data-hidden"),
    showing: window.__motionInspector.getState().video.visible,
  }));
  check("⇧V on the timeline switches to the replayed page", peek.hidden && !peek.showing);
  await inPanel("button[aria-label='Discard take']").click();
  await wait(300);
  check(
    "discarding a video take removes the video",
    (await state()).video === null &&
      (await page.evaluate(
        () => !document.querySelector("[data-motion-inspector]").shadowRoot.querySelector("video"),
      )),
  );
  await page.click(".account-trigger"); // close the menu again
  await wait(700);
});

// ================================================================ the bar's morph: clip-path, not width/height
section("morph", async () => {
  await engine(() => window.__motionInspector.startRecording());
  await wait(200);
  const morph = await page.evaluate(async () => {
    const c = document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".clip");
    window.__motionInspector.stopRecording();
    const frames = [];
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => window.__motionInspectorReal.requestAnimationFrame(r));
      frames.push({
        w: Math.round(c.getBoundingClientRect().width),
        clip: getComputedStyle(c).clipPath,
      });
    }
    await new Promise((r) => window.__motionInspectorReal.setTimeout(r, 400));
    const content = c.querySelector(".content").getBoundingClientRect();
    return {
      frames,
      end: {
        w: Math.round(c.getBoundingClientRect().width),
        clip: getComputedStyle(c).clipPath,
        content: Math.round(content.width),
      },
    };
  });
  const sameSize = morph.frames.every((f) => f.w === morph.frames[0].w);
  const insets = morph.frames.filter((f) => f.clip.startsWith("inset(")).length;
  check(
    "mode change morphs with clip-path at a fixed size, then settles to the content",
    sameSize && insets >= 4 && morph.end.clip === "none" && morph.end.w === morph.end.content,
    JSON.stringify({ insets, end: morph.end }),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(400);
});

// ================================================================ inspect around takes
section("inspect-around-takes", async () => {
  await engine(() => window.__motionInspector.toggleInspect());
  await engine(() => window.__motionInspector.startRecording());
  const inspectWhileRecording = (await state()).inspect;
  await page.click(".account-trigger");
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  await wait(200);
  check(
    "starting a take turns inspect off (it would take the page's clicks)",
    inspectWhileRecording === false,
  );
  await inPanel("button[aria-label='Inspect']").click();
  const timelineInspect = (await state()).inspect;
  await inPanel("button[aria-label='Inspect']").click();
  check(
    "inspect toggles on the timeline (read a name, then annotate)",
    timelineInspect === true && (await state()).inspect === false,
  );
  await inPanel("button[aria-label='Discard take']").click();
  await wait(300);
  await page.click(".account-trigger");
  await wait(700);
});

// ================================================================ Playwright adapter
section("adapter", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  await mi.setSpeed(0.5);
  const recorded = await mi.record(() => page.click(".account-trigger"), { settleMs: 700 });
  check(
    "adapter: record() around a click lands a take on the timeline",
    recorded.mode === "replay" && recorded.replay.markers.length > 0 && recorded.speed === 0.5,
    JSON.stringify({ mode: recorded.mode, markers: recorded.replay?.markers }),
  );
  const at = await mi.seek(recorded.replay.markers[0] + 60);
  const miExport = await mi.export({ detail: "brief" });
  const miInspect = await mi.inspect(".menu");
  check(
    "adapter: seek, export and inspect at the playhead",
    Math.round(at.replay.time) === Math.round(recorded.replay.markers[0] + 60) &&
      miExport.startsWith(`# Animation State at ${Math.round(at.replay.time)}ms`) &&
      miInspect.label.includes("Account menu") &&
      miInspect.lines.length > 0,
    `${miExport.split("\n")[0]} | ${miInspect.label}`,
  );
  const stepped2 = await mi.step(1);
  check("adapter: step moves one recorded frame", stepped2.replay.time > at.replay.time);
  await mi.exitReplay();
  await mi.setSpeed(1);
  const miVideo = await mi.videoTake(() => page.click(".account-trigger"), { settleMs: 500 });
  check(
    "adapter: videoTake() records a video take around a click (⇧V as a real key press)",
    miVideo.mode === "replay" &&
      miVideo.video?.status === "ready" &&
      miVideo.replay.markers.length > 0,
    JSON.stringify(miVideo.video),
  );
  await mi.exitReplay();
  await page.click(".account-trigger");
  await wait(700);
  // An interaction that leaves a field focused: ⇧V typed into it would be text.
  const miFormVideo = await mi
    .videoTake(
      async () => {
        await page.click(".feedback-trigger");
        await page.waitForSelector(".feedback-input");
        await page.focus(".feedback-input");
        await page.keyboard.type("x");
      },
      { settleMs: 300, timeoutMs: 3000 },
    )
    .then(
      (s) => s.video?.status ?? "no video",
      (e) => e.message.split("\n")[0],
    );
  if ((await state()).mode === "replay") await mi.exitReplay();
  await page.click(".feedback-send");
  await page.waitForSelector(".feedback-trigger");
  await wait(500);
  check(
    "adapter: videoTake() stops even when the interaction leaves a field focused",
    miFormVideo === "ready",
    miFormVideo,
  );
  const miErr = await mi.seek(10).then(
    () => "no error",
    (e) => e.message,
  );
  check(
    "adapter: commands that don't apply explain why",
    /no take on the timeline/.test(miErr),
    miErr,
  );
  await page.click(".account-trigger");
  await wait(700);
});

// ================================================================ reduced motion keeps the fades
section("reduced-motion", async () => {
  const calm = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    reducedMotion: "reduce",
  });
  const cp = await calm.newPage();
  await cp.goto(TEST_PAGE);
  await cp.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await cp.waitForTimeout(1200);
  await cp.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label^='Speed']")
      .click(),
  );
  await cp.waitForTimeout(100);
  const calmMotion = await cp.evaluate(() => {
    const r = document.querySelector("[data-motion-inspector]").shadowRoot;
    const fades = (el) => {
      const c = getComputedStyle(el);
      return c.animationName !== "none" && parseFloat(c.animationDuration) > 0;
    };
    return {
      content: fades(r.querySelector(".content")),
      menu: fades(r.querySelector(".menu")),
      morph: getComputedStyle(r.querySelector(".clip")).transitionDuration,
      panel: getComputedStyle(r.querySelector(".panel")).transitionProperty,
    };
  });
  check(
    "reduced motion: the menu and the bar's content still fade; the morph and all movement are off",
    calmMotion.content &&
      calmMotion.menu &&
      calmMotion.morph === "0s" &&
      calmMotion.panel === "opacity",
    JSON.stringify(calmMotion),
  );
  await calm.close();
});

// ================================================================ the search bar's icon on a slowed page (/preview)
section("search-icon", async () => {
  // The deck finishes the shuffle it is in before it takes a new state. On a slowed
  // page that wait was counted slow twice (16× at 0.25×), so the icon switched in
  // a later run, or long after a single run ended. Watched every real frame.
  await page.goto(`${BASE}/preview`);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  await setSpeed(0.25);
  const field = page.locator("input[value='Sol Ring']").first();
  await field.focus();
  await page.keyboard.press("Enter");
  const frames = await field.evaluate(async (input) => {
    const real = window.__motionInspectorReal;
    const svg = input.closest("form").querySelector("svg[data-state]");
    const seen = [];
    const start = real.now();
    while (real.now() - start < 15_000) {
      await new Promise((r) => real.requestAnimationFrame(r));
      const run = svg
        .getAnimations({ subtree: true })
        .find((a) => "animationName" in a && a.playState === "running");
      const d = run?.effect?.getComputedTiming().duration;
      seen.push({
        state: svg.dataset.state,
        phase: run && d > 0 ? (Number(run.currentTime) % d) / d : null,
      });
      if (svg.dataset.state !== seen[0].state) break;
    }
    return seen;
  });
  await setSpeed(1);
  await page.goto(TEST_PAGE);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  // The first switch away from the shuffling it starts in (the focus starts a shuffle):
  // it should come as that run ends, not after frames of a finished, still deck.
  const from = frames[0]?.state;
  const ran = frames.some((f) => f.state === from && f.phase !== null);
  const stillFrames = frames.filter((f) => f.state === from && f.phase === null).length;
  const switched = ["shuffle", "load"].includes(from) && frames.at(-1)?.state !== from;
  check(
    "slowed 0.25×, the search icon takes its new state as its shuffle ends, not long after",
    switched && ran && stillFrames <= 3,
    JSON.stringify({ from, to: frames.at(-1)?.state, ran, stillFrames, frames: frames.length }),
  );
});

// ================================================================ /preview: a ledger opened in any frame can be read
section("preview-ledger", async () => {
  await page.goto(`${BASE}/preview`);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  // A handle, not a locator: a locator would find the next closed one after the click.
  const toggle = await page.locator("form button[aria-expanded='false']").first().elementHandle();
  await toggle.scrollIntoViewIfNeeded();
  await toggle.click();
  await wait(600);
  // Its last row is what a press at that spot reaches: not cut off by the frame.
  const lastRow = await toggle.evaluate((b) => {
    const dd = [...b.closest("[class*=frame]").querySelectorAll("dl dd")].at(-1);
    if (!dd) return { found: false };
    const r = dd.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2);
    return { found: true, reachable: !!hit && dd.contains(hit) };
  });
  await page.goto(TEST_PAGE);
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  check(
    "/preview: a ledger opened in a frame without reserved room shows all its rows",
    lastRow.found && lastRow.reachable,
    JSON.stringify(lastRow),
  );
});

// ================================================================ pinch zoom with a mouse or trackpad
section("zoom", async () => {
  await saveAnnotationIfNone();
  // The page scale is the pinch zoom: the window shows a piece of the page, magnified.
  // Fixed elements are laid out against the whole window, so without help the bar is
  // outside that piece and three times its size.
  const pageCdp = await context.newCDPSession(page);
  const zoom = async (factor) => {
    await pageCdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: factor });
    await wait(300);
  };
  // The mouse is driven in px from the visible area's corner; the page's own
  // coordinates (client px) start at the window's corner.
  const mouseAt = async (clientX, clientY, how = "move", options) => {
    const o = await page.evaluate(() => [visualViewport.offsetLeft, visualViewport.offsetTop]);
    await page.mouse[how](clientX - o[0], clientY - o[1], options);
  };
  // A box of ours as it is on screen: px from the visible area's edges, at screen size.
  const onScreen = (sel) =>
    page.evaluate((sel) => {
      const v = visualViewport;
      const el = document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const round = (n) => Math.round(n * 10) / 10;
      return {
        left: round((r.left - v.offsetLeft) * v.scale),
        right: round((v.offsetLeft + v.width - r.right) * v.scale),
        top: round((r.top - v.offsetTop) * v.scale),
        bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
        width: round(r.width * v.scale),
        height: round(r.height * v.scale),
      };
    }, sel);
  const near = (a, b, slack = 1.5) =>
    a && b && Object.keys(a).every((k) => Math.abs(a[k] - b[k]) <= slack);
  const inside = (b) => b && b.left >= 0 && b.right >= 0 && b.top >= 0 && b.bottom >= 0;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(600, 300);
  const barRest = await onScreen(".clip");
  // Inspect's outline and card, and Annotate's name chip, on the Account button:
  // boxes as they are on screen, in px from the visible area's corner.
  const overlaysOn = async (key) => {
    await page.keyboard.press(key);
    await wait(400);
    const t = await page.evaluate(() => {
      const r = document.querySelector(".account-trigger").getBoundingClientRect();
      const v = visualViewport;
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        zoomed: v.scale > 1,
        // From the middle of what is on screen to the button, in wheel px.
        pan: [
          (r.left + r.width / 2 - v.offsetLeft - v.width / 2) * v.scale,
          (r.top + r.height / 2 - v.offsetTop - v.height / 2) * v.scale,
        ],
      };
    });
    if (t.zoomed) {
      await page.mouse.wheel(t.pan[0], t.pan[1]); // bring the button on screen
      await wait(300);
    }
    await mouseAt(t.x - 3, t.y);
    await mouseAt(t.x, t.y);
    await wait(500);
    const boxes = await page.evaluate((t) => {
      const v = visualViewport;
      const root = document.querySelector("[data-motion-inspector]").shadowRoot;
      const round = (n) => Math.round(n * 10) / 10;
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          x: round((r.left - v.offsetLeft) * v.scale),
          y: round((r.top - v.offsetTop) * v.scale),
          w: round(r.width * v.scale),
          h: round(r.height * v.scale),
        };
      };
      const outline = root.querySelector(".inspect-box");
      return {
        view: { w: round(v.width * v.scale), h: round(v.height * v.scale) },
        pointer: {
          x: round((t.x - v.offsetLeft) * v.scale),
          y: round((t.y - v.offsetTop) * v.scale),
        },
        target: box(document.querySelector(".account-trigger")),
        outline: box(outline),
        // The line is a box-shadow's spread: an outline can't be thinner than a layout px.
        line: outline
          ? round(parseFloat(getComputedStyle(outline).boxShadow.split(" ").pop()) * v.scale)
          : null,
        card: box(root.querySelector(".inspect-card")),
        chip: box(root.querySelector(".pick-chip")),
      };
    }, t);
    await page.mouse.move(2, 2);
    await page.keyboard.press(key);
    await wait(800); // Annotate off: the bar has morphed back to slim
    return boxes;
  };
  const within = (b, view) =>
    b && b.x >= 0 && b.y >= 0 && b.x + b.w <= view.w && b.y + b.h <= view.h;
  const close = (a, b, slack = 1) => Math.abs(a - b) <= slack;
  // The outline hugs the element with a 1.5px line; the card is 300px wide, 8px
  // under the element; the chip is 14px right of the pointer and 18px below it,
  // or 14px to the other side of it near the window's edge.
  const overlaysRight = (o, cardHeight) =>
    o.outline &&
    o.card &&
    ["x", "y", "w", "h"].every((k) => close(o.outline[k], o.target[k])) &&
    close(o.line, 1.5, 0.1) &&
    close(o.card.w, 300) &&
    close(o.card.x, Math.min(Math.max(8, o.target.x), o.view.w - 308)) &&
    close(o.card.y, o.target.y + o.target.h + 8) &&
    within(o.card, o.view) &&
    (cardHeight === undefined || close(o.card.h, cardHeight));
  const chipRight = (o, rest) =>
    o.chip &&
    (close(o.chip.x, o.pointer.x + 14) || close(o.chip.x + o.chip.w, o.pointer.x - 14)) &&
    (close(o.chip.y, o.pointer.y + 18) || close(o.chip.y + o.chip.h, o.pointer.y - 14)) &&
    within(o.chip, o.view) &&
    (!rest || (close(o.chip.w, rest.chip.w) && close(o.chip.h, rest.chip.h)));
  const inspectRest = await overlaysOn("Shift+KeyI");
  const annotateRest = await overlaysOn("Shift+KeyA");
  check(
    "no zoom: Inspect's outline and card and Annotate's chip are where they were",
    overlaysRight(inspectRest) && chipRight(annotateRest),
    JSON.stringify({ inspectRest, chip: annotateRest.chip, pointer: annotateRest.pointer }),
  );
  await zoom(3);
  const barZoomed = await onScreen(".clip");
  check(
    "3× pinch zoom: the bar is at the bottom centre of what is on screen, at its normal size",
    barRest.bottom === 16 &&
      near(barZoomed, barRest) &&
      // With a mouse the bar follows the zoom; it never steps out.
      !(await page.evaluate(() =>
        document
          .querySelector("[data-motion-inspector]")
          .shadowRoot.querySelector(".panel")
          .hasAttribute("data-moving"),
      )),
    JSON.stringify({ barRest, barZoomed }),
  );
  // Safari sends gesturestart for a trackpad pinch too; with a mouse the bar keeps following.
  await page.evaluate(() => window.dispatchEvent(new Event("gesturestart")));
  await wait(100);
  check(
    "a trackpad pinch's gesturestart doesn't send the bar away",
    !(await page.evaluate(() =>
      document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(".panel")
        .hasAttribute("data-moving"),
    )),
  );
  await page.mouse.move(200, 150);
  await page.mouse.wheel(300, 200); // zoomed in, the wheel pans the visible area first
  await wait(300);
  const panned = await page.evaluate(() => [visualViewport.offsetLeft, visualViewport.offsetTop]);
  const barPanned = await onScreen(".clip");
  check(
    "…and still there after panning",
    panned[0] > 50 && panned[1] > 50 && near(barPanned, barRest),
    JSON.stringify({ panned, barPanned }),
  );
  const inspectZoomed = await overlaysOn("Shift+KeyI");
  check(
    "zoomed: Inspect's card is on screen at its normal size, and the outline hugs the element with a thin line",
    overlaysRight(inspectZoomed, inspectRest.card.h),
    JSON.stringify(inspectZoomed),
  );
  const annotateZoomed = await overlaysOn("Shift+KeyA");
  check(
    "zoomed: Annotate's name chip is by the pointer, on screen, at its normal size",
    chipRight(annotateZoomed, annotateRest),
    JSON.stringify({
      chip: annotateZoomed.chip,
      pointer: annotateZoomed.pointer,
      rest: annotateRest.chip,
    }),
  );
  // Tooltips and menus are part of the bar: they move and scale with it.
  const centreOf = (b) => b.left + b.width / 2;
  const buttonCentre = (label) =>
    page.evaluate((label) => {
      const r = document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelector(`button[aria-label^='${label}']`)
        .getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, label);
  const speedButton = await buttonCentre("Speed");
  const freezeButton = await buttonCentre("Freeze");
  await mouseAt(freezeButton.x, freezeButton.y); // onto the bar first, as a real pointer arrives
  await mouseAt(speedButton.x, speedButton.y);
  await wait(150);
  const zoomTip = await onScreen(".tip");
  const zoomSpeed = await onScreen("button[aria-label^='Speed']");
  check(
    "zoomed: a tooltip sits over its button, on screen",
    inside(zoomTip) && Math.abs(centreOf(zoomTip) - centreOf(zoomSpeed)) <= 2,
    JSON.stringify({ zoomTip, zoomSpeed }),
  );
  await mouseAt(speedButton.x, speedButton.y, "click");
  await wait(300);
  const zoomSpeedMenu = await onScreen(".menu");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='More']")
      .click(),
  );
  await wait(300);
  const zoomMoreMenu = await onScreen(".menu-right");
  const zoomWideBar = await onScreen(".clip");
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='More']")
      .click(),
  );
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  const besideBar = (menu, bar) => menu && Math.abs(bar.bottom + bar.height + 6 - menu.bottom) <= 2;
  check(
    "zoomed: the speed menu and the ⋯ menu open next to the bar, on screen",
    inside(zoomSpeedMenu) &&
      inside(zoomMoreMenu) &&
      besideBar(zoomSpeedMenu, barRest) &&
      besideBar(zoomMoreMenu, zoomWideBar),
    JSON.stringify({ zoomSpeedMenu, zoomMoreMenu }),
  );
  // A pan with a still mouse: the browser sends no pointer move, but what is under
  // the pointer changed. The name chip stays by the pointer and names the new element.
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  await mouseAt(
    ...Object.values(
      await page.evaluate(() => {
        const v = visualViewport;
        return { x: v.offsetLeft + 150, y: v.offsetTop + 120 };
      }),
    ),
  );
  await page.mouse.move(150.5, 120.5);
  await wait(300);
  await page.mouse.wheel(-90, 150);
  await wait(400);
  const chipAfterPan = await page.evaluate(() => {
    const v = visualViewport;
    const chip = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".pick-chip")
      ?.getBoundingClientRect();
    // The mouse is 150.5, 120.5 px from the visible area's corner, whatever the pan.
    return chip
      ? {
          dx: Math.round((chip.left - v.offsetLeft - 150.5) * v.scale),
          dy: Math.round((chip.top - v.offsetTop - 120.5) * v.scale),
        }
      : null;
  });
  check(
    "zoomed: after a pan with a still mouse, the name chip is still by the pointer",
    chipAfterPan &&
      (chipAfterPan.dx === 14 || chipAfterPan.dx < -14) &&
      (chipAfterPan.dy === 18 || chipAfterPan.dy < -14),
    JSON.stringify(chipAfterPan),
  );
  // Agentation's own pieces under zoom: its note box and marker at their normal size,
  // on screen; its settings on our bar, as with no zoom.
  const inAgentation = (sel) =>
    page.evaluate((sel) => {
      const v = visualViewport;
      const el = document.querySelector("agentation-toolbar").shadowRoot.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const round = (n) => Math.round(n * 10) / 10;
      return {
        left: round((r.left - v.offsetLeft) * v.scale),
        right: round((v.offsetLeft + v.width - r.right) * v.scale),
        top: round((r.top - v.offsetTop) * v.scale),
        bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
        width: round(r.width * v.scale),
        height: round(r.height * v.scale),
      };
    }, sel);
  await page.mouse.click(150.5, 120.5);
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(500);
  const zoomNote = await inAgentation("[data-annotation-popup]");
  const zoomPending = await inAgentation("[data-annotation-pending]");
  await page.keyboard.press("Escape");
  await wait(300);
  check(
    "zoomed: Agentation's note box and its marker are on screen at their normal size, by the click",
    inside(zoomNote) &&
      Math.abs(zoomNote.width - 280) <= 2 &&
      zoomPending &&
      zoomPending.width < 30 &&
      // The mouse is driven in layout px from the visible corner: 150.5 is 451.5 on screen.
      Math.abs(zoomPending.left + zoomPending.width / 2 - 451.5) <= 3 &&
      Math.abs(zoomPending.top + zoomPending.height / 2 - 361.5) <= 3 &&
      Math.abs(zoomNote.left + zoomNote.width / 2 - 451.5) <= 160 &&
      zoomNote.top - 361.5 < 60,
    JSON.stringify({ zoomNote, zoomPending }),
  );
  await page.evaluate(() =>
    document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector("button[aria-label='More']")
      .click(),
  );
  await wait(250);
  await page.evaluate(() =>
    [
      ...document
        .querySelector("[data-motion-inspector]")
        .shadowRoot.querySelectorAll(".menu-right button"),
    ]
      .find((b) => b.textContent === "Agentation settings")
      .click(),
  );
  // Measured once they are shown (the reveal is what places them on the bar): a fixed
  // wait came too early under load, with both densities running.
  await until(() =>
    document.querySelector("agentation-toolbar")?.hasAttribute("data-motion-inspector-reveal"),
  );
  await wait(300);
  const settingsOnBar = (panel, bar) =>
    inside(panel) &&
    Math.abs(panel.width - 253) <= 3 &&
    Math.abs(panel.right - bar.right) <= 2 &&
    panel.bottom - (bar.bottom + bar.height) >= 4 &&
    panel.bottom - (bar.bottom + bar.height) <= 12;
  const zoomSettings = await inAgentation("[data-agentation-settings-panel]");
  const zoomSettingsBar = await onScreen(".clip");
  await page.mouse.wheel(60, -40); // and it stays on the bar through a pan
  // Polled, up to 2s: under load, with both densities running, it was still
  // the pan's 60px off the bar after a fixed 400ms (Nov 10, 2026).
  let pannedSettings;
  for (const giveUp = Date.now() + 2000; ;) {
    await wait(100);
    pannedSettings = await inAgentation("[data-agentation-settings-panel]");
    if (settingsOnBar(pannedSettings, zoomSettingsBar) || Date.now() > giveUp) break;
  }
  await inPanel("[data-settings-toggle]").evaluate((b) => b.click());
  await wait(600);
  check(
    "zoomed: Agentation's settings open on our bar at their normal size, and stay there through a pan",
    settingsOnBar(zoomSettings, zoomSettingsBar) && settingsOnBar(pannedSettings, zoomSettingsBar),
    JSON.stringify({ zoomSettings, pannedSettings, bar: zoomSettingsBar }),
  );
  if (
    await engine(
      () =>
        document
          .querySelector("agentation-toolbar")
          .shadowRoot.querySelector('[aria-keyshortcuts*="Shift+F"]')
          .getAttribute("aria-expanded") === "true",
    )
  ) {
    await page.keyboard.press("Shift+KeyA");
    await wait(500);
  }
  // Drag works against what is on screen: up to the top of it, and the bar settles there.
  const corner = await page.evaluate(() => [visualViewport.offsetLeft, visualViewport.offsetTop]);
  const freezeNow = await buttonCentre("Freeze"); // the view was panned since
  await mouseAt(freezeNow.x, freezeNow.y);
  await page.mouse.down();
  await mouseAt(corner[0] + 1, corner[1] + 1, "move", { steps: 8 }); // past the corner: it stops at the edges
  const barDragged = await onScreen(".clip");
  await page.mouse.up();
  await wait(500);
  const topRest = { ...barRest, top: barRest.bottom, bottom: barRest.top };
  const barTop = await onScreen(".clip");
  check(
    "zoomed: a drag keeps the bar on screen and settles it at the top centre of what is on screen",
    inside(barDragged) &&
      barDragged.left <= 2 &&
      near(barTop, topRest) &&
      (await engine(() => localStorage.getItem("motion-inspector:panel-slot"))) === "top-center" &&
      (await state()).frozen === false,
    JSON.stringify({ barDragged, barTop }),
  );
  // A wheel pan in the middle of a drag: the pointer stays put on screen, so the bar does too.
  const grab = await onScreen(".clip");
  const gx = grab.left + 20;
  const gy = grab.top + 24;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 60, gy + 80, { steps: 6 });
  await wait(100);
  const midDrag = await onScreen(".clip");
  const viewTop = () => page.evaluate(() => visualViewport.offsetTop);
  const topBefore = await viewTop();
  await page.mouse.wheel(0, 120);
  await wait(300);
  const panBy = (await viewTop()) - topBefore;
  const midPan = await onScreen(".clip");
  await page.mouse.up();
  await wait(500);
  check(
    "zoomed: a wheel pan in the middle of a drag leaves the bar under the pointer",
    panBy > 10 &&
      Math.abs(midPan.left - midDrag.left) <= 2 &&
      Math.abs(midPan.top - midDrag.top) <= 2,
    JSON.stringify({ panBy, midDrag, midPan }),
  );
  await page.mouse.move(200, 150);
  await page.mouse.wheel(-120, -80);
  await wait(300);
  const barTopPanned = await onScreen(".clip");
  await zoom(1);
  const barTopBack = await onScreen(".clip");
  check(
    "top slot: still there after panning, and at its usual place zoomed back out",
    near(barTopPanned, topRest) && near(barTopBack, topRest, 0.5),
    JSON.stringify({ barTopPanned, barTopBack }),
  );
  await zoom(3);
  await engine(() => localStorage.setItem("motion-inspector:panel-slot", "bottom-center"));
  await page.reload();
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  const barLoadedZoomed = await onScreen(".clip");
  await zoom(1);
  const barBack = await onScreen(".clip");
  check(
    "bottom slot: right on a page opened zoomed, and at its usual place zoomed back out",
    near(barLoadedZoomed, barRest) && near(barBack, barRest, 0.5),
    JSON.stringify({ barLoadedZoomed, barBack }),
  );

  // Safari measures boxes from the corner of what is on screen; Chromium from the
  // corner of the whole window. Fake Safari's way (every box moved by the visible
  // area's offset) and check the bar and the outline against the true boxes: seen on
  // Ronny's iPhone, Nov 10, 2026 (no bar when pinched in; the outline 60px too high).
  await page.evaluate(() => {
    const real = Element.prototype.getBoundingClientRect;
    window.__realRect = (el) => real.call(el);
    Element.prototype.getBoundingClientRect = function () {
      const r = real.call(this);
      return new DOMRect(
        r.x - visualViewport.offsetLeft,
        r.y - visualViewport.offsetTop,
        r.width,
        r.height,
      );
    };
    // Points go in the same way.
    for (const proto of [Document.prototype, ShadowRoot.prototype])
      for (const name of ["elementFromPoint", "elementsFromPoint"]) {
        const lookup = proto[name];
        proto[name] = function (x, y) {
          return lookup.call(this, x + visualViewport.offsetLeft, y + visualViewport.offsetTop);
        };
      }
  });
  await zoom(3);
  await page.mouse.move(200, 150);
  await page.mouse.wheel(240, 300);
  await wait(400);
  const safariBar = await page.evaluate(() => {
    const v = visualViewport;
    const r = window.__realRect(
      document.querySelector("[data-motion-inspector]").shadowRoot.querySelector(".clip"),
    );
    const round = (n) => Math.round(n * 10) / 10;
    return {
      left: round((r.left - v.offsetLeft) * v.scale),
      right: round((v.offsetLeft + v.width - r.right) * v.scale),
      top: round((r.top - v.offsetTop) * v.scale),
      bottom: round((v.offsetTop + v.height - r.bottom) * v.scale),
      width: round(r.width * v.scale),
      height: round(r.height * v.scale),
      panned: v.offsetTop > 50 && v.offsetLeft > 50,
    };
  });
  check(
    "boxes measured Safari's way: the zoomed bar is still at the bottom centre of what is on screen",
    safariBar.panned && near({ ...safariBar, panned: 0 }, { ...barRest, panned: 0 }),
    JSON.stringify(safariBar),
  );
  // Inspect on, through the engine: Safari's way moves the pointer's coordinates too.
  await page.keyboard.press("Shift+KeyI");
  await wait(300);
  const safariTarget = await page.evaluate(() => {
    const v = visualViewport;
    // Something on screen: the element at the middle of the visible area.
    const el = document.elementFromPoint(v.width / 2, v.height / 2);
    el.setAttribute("data-safari-target", "");
    const r = window.__realRect(el);
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, ox: v.offsetLeft, oy: v.offsetTop };
  });
  await page.evaluate((t) => {
    // The pointer as Safari reports it: from the visible area's corner.
    const at = { clientX: t.x - t.ox, clientY: t.y - t.oy, pointerType: "mouse", bubbles: true };
    window.dispatchEvent(new PointerEvent("pointermove", at));
  }, safariTarget);
  await wait(500);
  const safariOutline = await page.evaluate(() => {
    const box = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".inspect-box");
    const el = document.querySelector("[data-safari-target]");
    el.removeAttribute("data-safari-target");
    if (!box) return null;
    const a = window.__realRect(box);
    const b = window.__realRect(el);
    return [a.left - b.left, a.top - b.top, a.width - b.width, a.height - b.height].map(
      (n) => Math.round(n * 10) / 10,
    );
  });
  check(
    "boxes measured Safari's way: the outline is on its element",
    safariOutline && safariOutline.every((d) => Math.abs(d) <= 1),
    JSON.stringify(safariOutline),
  );
  await page.keyboard.press("Shift+KeyI");
  await zoom(1);
  await page.reload(); // back to the browser's own way of measuring
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);

  // Scrubbing while zoomed: a press on the track seeks to the time drawn there.
  await engine(() => window.__motionInspector.startRecording());
  await page.click(".account-trigger");
  await wait(700);
  await engine(() => window.__motionInspector.stopRecording());
  await wait(500);
  await zoom(3);
  const quarter = await page.evaluate(() => {
    const r = document
      .querySelector("[data-motion-inspector]")
      .shadowRoot.querySelector(".track")
      .getBoundingClientRect();
    const pad = 10 / visualViewport.scale; // the track's 10px inner pad, as laid out
    return { x: r.left + pad + (r.width - 2 * pad) * 0.25, y: r.top + r.height / 2 };
  });
  await mouseAt(quarter.x, quarter.y, "click");
  const zoomSeek = (await state()).replay;
  check(
    "zoomed: a press a quarter of the way along the track seeks to a quarter of the take",
    Math.abs(zoomSeek.time / zoomSeek.duration - 0.25) < 0.01,
    `${(zoomSeek.time / zoomSeek.duration).toFixed(3)}`,
  );
  await zoom(1);
  await engine(() => window.__motionInspector.exitReplay());
  await page.click(".account-trigger"); // close the menu again
  await wait(700);
});

// ================================================================ a take's notes stay with that take, across reloads
// (Last, with the next one: they reload the page and animate a card.)
section("take-ids", async () => {
  const pinCount = async () => (await state()).replay?.pins?.length ?? 0;
  const take = async () => {
    await engine(() => window.__motionInspector.startRecording());
    await page.click(".account-trigger");
    await wait(500);
    await engine(() => window.__motionInspector.stopRecording());
    await wait(300);
  };
  const annotating = async () =>
    (await inPanel("button[aria-label='Annotate']").getAttribute("aria-pressed")) === "true";
  const annotate = async (text, nth) => {
    if (!(await annotating())) await page.keyboard.press("Shift+KeyA");
    await wait(400);
    // On an element of its own: an earlier section's note on a card would be edited
    // instead. By position: on the timeline the page's frames are held, so
    // Playwright's "stable" test for a locator click never passes.
    const target = await page.evaluate((nth) => {
      const el = document.createElement("div");
      el.dataset.takeIdsTarget = "";
      el.textContent = `take-ids target ${nth}`;
      el.style.cssText = `position:fixed;left:${40 + nth * 120}px;top:200px;width:100px;height:40px;background:#333;z-index:10`;
      document.body.append(el);
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, nth);
    await page.mouse.click(target.x, target.y);
    await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
    await wait(300);
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await wait(400);
    if (await annotating()) await page.keyboard.press("Shift+KeyA");
    await wait(400);
  };
  await take();
  await annotate("a note on this take", 1);
  const pinsBefore = await pinCount();
  await engine(() => window.__motionInspector.exitReplay());
  await page.reload();
  await page.waitForSelector("[data-motion-inspector] .panel[data-ready]", { state: "attached" });
  await wait(1500);
  await take();
  await annotate("a note on the new take", 2); // another card: the same one edits its note
  const pinsAfter = await pinCount();
  await engine(() => window.__motionInspector.exitReplay());
  await page.click(".account-trigger"); // close the menu again
  await engine(() =>
    document.querySelectorAll("[data-take-ids-target]").forEach((e) => e.remove()),
  );
  await wait(500);
  check(
    "a new take after a reload doesn't get the last session's notes",
    pinsBefore === 1 && pinsAfter === 1,
    JSON.stringify({ pinsBefore, pinsAfter }),
  );
});

// ================================================================ a stopped take lets go of the page's animations
section("take-cleanup", async () => {
  // The listeners takes put on a long-lived script animation, counted after three takes.
  const cdp = await context.newCDPSession(page);
  await engine(() => {
    window.__endless = document
      .querySelector(".card")
      .animate([{ outlineColor: "transparent" }, { outlineColor: "transparent" }], {
        duration: 1000,
        iterations: Infinity,
      });
  });
  const listenersOnEndless = async () => {
    const { result } = await cdp.send("Runtime.evaluate", { expression: "window.__endless" });
    const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
      objectId: result.objectId,
    });
    return listeners.filter((l) => ["finish", "cancel", "remove"].includes(l.type)).length;
  };
  for (let i = 0; i < 3; i++) {
    await engine(() => window.__motionInspector.startRecording());
    await wait(200);
    await engine(() => window.__motionInspector.stopRecording());
    await wait(100);
    await engine(() => window.__motionInspector.exitReplay());
    await wait(100);
  }
  const left = await listenersOnEndless();
  await engine(() => window.__endless.cancel());
  await cdp.detach();
  check(
    "a stopped take leaves no listeners on the page's animations",
    left === 0,
    `${left} listeners`,
  );
});

// ================================================================ what the inspector costs while it watches (#275)
section("cost", async () => {
  // Inspect with the pointer still on a resting card: a pick is made only when
  // something could have changed (before #275: one per frame, 120 in 2s).
  await liftCard.scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await engine(() => window.__motionInspector.toggleInspect());
  const box = await liftCard.boundingBox();
  await page.mouse.move(box.x + 8, box.y + box.height - 8); // the card's padding
  await wait(1200); // the hover lift comes to rest
  const picks = await engine(async () => {
    const mi = window.__motionInspector;
    const real = mi.pick;
    let n = 0;
    mi.pick = (...args) => (n++, real.apply(mi, args));
    await new Promise((resolve) => setTimeout(resolve, 2000));
    mi.pick = real;
    return n;
  });
  check(
    "Inspect with the pointer still on a resting card picks under 10 times in 2s",
    picks < 10,
    `${picks} picks`,
  );

  // The pick still follows what changes under a still pointer: a box that
  // slides by on a CSS animation, one a script moves with style writes, and one a
  // growing neighbour pushes.
  const spot = { x: box.x + 8, y: box.y + box.height - 8 };
  const sweeps = (mode) =>
    engine(
      ({ spot, mode }) =>
        new Promise((resolve) => {
          const el = document.createElement("div");
          el.dataset.pick = "sweeper";
          el.style.cssText = `position:fixed;left:${spot.x - 150}px;top:${spot.y - 40}px;width:80px;height:80px;background:#c33;z-index:5`;
          // The box that gets pushed: a column whose first item grows, above it.
          const holder = document.createElement("div");
          if (mode === "push") {
            holder.style.cssText = `position:fixed;left:${spot.x - 40}px;top:${spot.y - 200}px;z-index:5;pointer-events:none`;
            const spacer = document.createElement("div");
            spacer.style.cssText = "width:80px;height:0";
            el.style.cssText = "width:80px;height:80px;background:#c33";
            holder.append(spacer, el);
            spacer.animate([{ height: "0px" }, { height: "400px" }], {
              duration: 2000,
              easing: "linear",
              fill: "forwards",
            });
          } else holder.append(el);
          document.body.append(holder);
          const box = document.querySelector("[data-motion-inspector]").shadowRoot;
          // Outlined within a few frames of covering the pointer (not just by the next refresh).
          let covered = null;
          let seen = false;
          let frames = 0;
          const look = () => {
            const o = box.querySelector(".inspect-box")?.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            // The page's own rAF can move it a frame after ours: the outline may trail by one step.
            if (
              covered === null &&
              r.left <= spot.x &&
              r.right >= spot.x &&
              r.top <= spot.y &&
              r.bottom >= spot.y
            )
              covered = frames;
            if (
              covered !== null &&
              frames - covered <= 6 &&
              o &&
              Math.abs(o.left - r.left) < 12 &&
              Math.abs(o.width - 80) < 0.5
            )
              seen = true;
            if (++frames < 150) requestAnimationFrame(look);
            else {
              holder.remove();
              resolve(seen);
            }
          };
          if (mode === "push") void 0;
          else if (mode === "animation")
            el.animate([{ transform: "translateX(0)" }, { transform: "translateX(300px)" }], {
              duration: 1000,
              easing: "linear",
            });
          else {
            const t0 = performance.now();
            const step = () => {
              el.style.left = `${spot.x - 150 + Math.min(300, (performance.now() - t0) * 0.3)}px`;
              if (el.isConnected) requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          }
          requestAnimationFrame(look);
        }),
      { spot, mode },
    );
  check(
    "a box that slides under a still pointer on a CSS animation is outlined as it passes",
    await sweeps("animation"),
  );
  await wait(300);
  check(
    "a box a script moves with style writes under a still pointer is outlined as it passes",
    await sweeps("script"),
  );
  await wait(300);
  check(
    "a layout animation away from the pointer that pushes a box under it: the box is outlined",
    await sweeps("push"),
  );

  // A frozen page stepped a frame at a time: the animation's time moves with nothing
  // else changing, and the outline still follows it.
  await engine(() => window.__motionInspector.toggleFreeze());
  await wait(200);
  await engine(
    ({ spot }) => {
      const el = document.createElement("div");
      el.dataset.pick = "stepper";
      el.style.cssText = `position:fixed;left:${spot.x - 150}px;top:${spot.y - 40}px;width:80px;height:80px;background:#c33;z-index:5;pointer-events:none`;
      document.body.append(el);
      el.animate([{ transform: "translateX(0)" }, { transform: "translateX(300px)" }], {
        duration: 1000,
        easing: "linear",
      });
    },
    { spot },
  );
  // Outlined within a step or two of covering the pointer, not by the next refresh.
  let steppedOver = false;
  let coveredAt = null;
  for (let i = 0; i < 60 && !steppedOver && (coveredAt === null || i - coveredAt <= 1); i++) {
    await engine(() => window.__motionInspector.stepFrozen(16.7));
    await wait(80);
    const [outlined, covers] = await Promise.all([
      outlinedBy(".inspect-box"),
      engine(
        ({ spot }) => {
          const r = document.querySelector("[data-pick=stepper]").getBoundingClientRect();
          return r.left < spot.x - 10 && r.right > spot.x + 10;
        },
        { spot },
      ),
    ]);
    if (covers) coveredAt ??= i;
    if (coveredAt !== null && i - coveredAt <= 1) steppedOver = outlined === "stepper";
  }
  check(
    "stepping a frozen page a frame at a time, a box that slides under a still pointer is outlined",
    steppedOver,
  );
  await engine(() => document.querySelector("[data-pick=stepper]").remove());
  await engine(() => window.__motionInspector.toggleFreeze());
  await wait(300);
  await engine(() => window.__motionInspector.toggleInspect());
  await page.mouse.move(5, 5);

  // The registry lets go of animations on elements that left the page.
  await engine(() => {
    for (let i = 0; i < 200; i++) {
      const el = document.createElement("div");
      el.dataset.gone = "1";
      document.body.append(el);
      el.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 1000, iterations: Infinity });
    }
  });
  await wait(300);
  const heldGone = () =>
    engine(
      () =>
        [...window.__motionInspector.registry.seen.values()].filter(
          (e) => e.target.dataset.gone === "1",
        ).length,
    );
  const whileOnPage = await heldGone();
  await engine(() => document.querySelectorAll("[data-gone]").forEach((el) => el.remove()));
  let left = await heldGone();
  for (let i = 0; i < 16 && left > 0; i++) {
    await wait(500);
    left = await heldGone();
  }
  check(
    "200 endless animations on removed elements: within 8s the registry holds none of them",
    whileOnPage === 200 && left === 0,
    `${whileOnPage} while on the page, ${left} after`,
  );

  // A finished script animation played again is no longer listed as finished.
  const again = await engine(async () => {
    const mi = window.__motionInspector;
    const a = document
      .querySelector(".card")
      .animate([{ outlineColor: "transparent" }, { outlineColor: "transparent" }], {
        duration: 80,
      });
    await a.finished;
    await new Promise((resolve) => setTimeout(resolve, 50));
    const listed = () => mi.registry.recentlyFinished(Infinity).some((e) => e.anim === a);
    const whenFinished = listed();
    a.play();
    const result = { whenFinished, state: a.playState, whenPlayedAgain: listed() };
    await a.finished;
    await new Promise((resolve) => setTimeout(resolve, 50));
    result.afterSecondFinish = listed();
    a.cancel();
    return result;
  });
  check(
    "a finished animation played again is not in recentlyFinished until it ends again",
    again.whenFinished &&
      again.state === "running" &&
      !again.whenPlayedAgain &&
      again.afterSecondFinish,
    JSON.stringify(again),
  );
});

// ================================================================ leaving a take leaves the page as it was (#269)
section("exit", async () => {
  // The page's intro finished long ago. Leaving a take put the freeze sheet's
  // `animation: none` back and restarted every finished CSS animation from 0.
  await page.locator(".account-trigger").scrollIntoViewIfNeeded();
  await wait(1200);
  const sectionOpacities = () =>
    engine(() =>
      Array.from(document.querySelectorAll(".section"), (e) => getComputedStyle(e).opacity),
    );
  const lowest = (list) => Math.min(...list.map(Number));
  const takeAndLeave = async () => {
    await engine(() => window.__motionInspector.startRecording());
    await page.click(".account-trigger");
    await wait(500);
    await engine(() => window.__motionInspector.stopRecording());
    await engine(() => window.__motionInspector.seek(100));
    await engine(() => window.__motionInspector.exitReplay());
  };
  const before = await sectionOpacities();
  check("the intro has finished before the take", lowest(before) === 1, before.join(" "));
  await takeAndLeave();
  const readings = [];
  for (const after of [0, 30, 170]) {
    await wait(after);
    readings.push(lowest(await sectionOpacities()));
  }
  check(
    "leaving the timeline keeps every section's opacity at 1: at once, 30ms and 200ms after",
    readings.every((o) => o === 1),
    readings.join(" "),
  );

  // A take started straight after leaving another has no intro to list (its click closes the menu).
  await engine(() => window.__motionInspector.startRecording());
  await page.click(".account-trigger");
  await wait(500);
  await engine(() => window.__motionInspector.stopRecording());
  const next = await engine(() => window.__motionInspector.buildExport([], "moderate"));
  check(
    "a take started straight after leaving another opens with no `no input` group",
    !/no input in the 1\.5s before/.test(next) && !/section\.section/.test(sequenceOf(next)),
    sequenceOf(next),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await wait(700);

  // A radio checked in a take: scrubbing back puts the one the browser unchecked back.
  const radios = () =>
    engine(() => ({
      a: document.querySelector("[data-radio-choice] [value=a]").checked,
      b: document.querySelector("[data-radio-choice] [value=b]").checked,
    }));
  await page.locator("[data-radio-choice]").scrollIntoViewIfNeeded();
  await engine(() => window.__motionInspector.startRecording());
  await wait(200);
  await page.click("[data-radio-choice] [value=b]");
  await wait(300);
  await engine(() => window.__motionInspector.stopRecording());
  const { duration } = (await state()).replay;
  await engine(() => window.__motionInspector.seek(0));
  const atStart = await radios();
  check(
    "a radio checked in a take: at 0ms A is checked and B is not",
    atStart.a && !atStart.b,
    JSON.stringify(atStart),
  );
  await engine((t) => window.__motionInspector.seek(t), duration);
  const atEnd = await radios();
  check("…and at the end B is checked and A is not", atEnd.b && !atEnd.a, JSON.stringify(atEnd));
  await engine(() => window.__motionInspector.seek(0));
  await engine(() => window.__motionInspector.exitReplay());
  const left = await radios();
  check(
    "…and leaving the timeline leaves B checked, as the page ended",
    left.b && !left.a,
    JSON.stringify(left),
  );
  await page.click("[data-radio-choice] [value=a]");

  // A group mounted during the take, with A checked in its markup: the same.
  await engine(() => window.__motionInspector.startRecording());
  await engine(() => {
    const box = document.createElement("div");
    box.dataset.lateRadios = "";
    box.style.cssText = "position:fixed;left:0;bottom:0;z-index:10";
    box.innerHTML =
      '<input type="radio" name="late" value="a" checked><input type="radio" name="late" value="b">';
    document.body.append(box);
  });
  await wait(300);
  await engine(() => document.querySelector("[data-late-radios] [value=b]").click());
  await wait(200);
  await engine(() => window.__motionInspector.stopRecording());
  await engine(() => window.__motionInspector.seek(150));
  const lateAt = await engine(() => ({
    a: document.querySelector("[data-late-radios] [value=a]")?.checked,
    b: document.querySelector("[data-late-radios] [value=b]")?.checked,
  }));
  check(
    "a radio group mounted in the take: before the choice A is checked and B is not",
    lateAt.a === true && lateAt.b === false,
    JSON.stringify(lateAt),
  );
  await engine(() => window.__motionInspector.exitReplay());
  await engine(() => document.querySelector("[data-late-radios]")?.remove());
});

// ================================================================ the virtual timers behave like the browser's (#272)
section("timers", async () => {
  const result = await engine(() => {
    const mi = window.__motionInspector;
    mi.freeze();
    let runs = 0;
    let windowThis = false;
    let ranOnce = 0;
    // Capped, so a step that wrongly runs it again can't hang the page this check runs on.
    const again = function () {
      windowThis = this === window;
      if (++runs < 50) setTimeout(again, 0);
    };
    setTimeout(again, 0);
    setTimeout(() => ranOnce++, 0);
    mi.stepFrozen();
    const afterOne = { runs, ranOnce, windowThis };
    mi.stepFrozen();
    const afterTwo = runs;
    mi.unfreeze();
    return { afterOne, afterTwo };
  });
  check(
    "a frozen step runs a timer that sets itself again once, and the next step runs it again",
    result.afterOne.runs === 1 && result.afterOne.ranOnce === 1 && result.afterTwo === 2,
    JSON.stringify(result),
  );
  check("a timer's callback gets window as this", result.afterOne.windowThis);
  await wait(500); // let the capped chain run out (the browser spaces nested timers 4ms apart)
  await engine(() => {
    window.__motionInspector.freeze();
    for (let i = 0; i < 3000; i++) Date.now();
    window.__motionInspector.unfreeze();
  });
  const drift = await engine(
    () =>
      new Promise((resolve) => {
        const d0 = Date.now();
        const p0 = performance.now();
        setTimeout(() => resolve({ date: Date.now() - d0, perf: performance.now() - p0 }), 400);
      }),
  );
  check(
    "Date.now moves with performance.now after being called while frozen",
    Math.abs(drift.date - drift.perf) < 50 && drift.date > 300,
    JSON.stringify(drift),
  );
  const atOnce = await engine(
    () =>
      new Promise((resolve) => {
        let fired = 0;
        setTimeout(() => fired++, Infinity);
        setTimeout(() => fired++, 2 ** 31);
        setTimeout(() => resolve(fired), 100);
      }),
  );
  check("a delay of Infinity or 2³¹ms fires at once", atOnce === 2, `${atOnce} of 2 fired`);
});

// ================================================================ animations the page controls itself (#271)
section("page-control", async () => {
  await setSpeed(0.5);
  const r = await engine(async () => {
    // The rate the browser runs an animation at; the page reads its own value.
    const browserRate = (a) => {
      const o = Animation.prototype.__motionInspectorRate;
      return o ? o.get.call(a) : a.playbackRate;
    };
    const mi = window.__motionInspector;
    const el = document.createElement("div");
    document.body.append(el);
    const make = (duration) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration });
    // Animation ms per virtual ms over `ms` of virtual time (the page's own clock).
    const measure = async (a, ms) => {
      const p0 = performance.now();
      const t0 = a.currentTime;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return (a.currentTime - t0) / (performance.now() - p0);
    };
    const out = {};
    const long = make(1e6);
    await long.ready; // a new animation's clock starts at its first frame
    out.leftAlone = await measure(long, 300);
    long.playbackRate = 2;
    out.setReads = long.playbackRate;
    out.setSpeed = await measure(long, 300);
    long.updatePlaybackRate(3);
    await long.ready;
    out.updateReads = long.playbackRate;
    out.updateSpeed = await measure(long, 300);
    long.reverse();
    await long.ready;
    out.reverseReads = long.playbackRate;
    out.reverseSpeed = await measure(long, 300);
    long.cancel();
    const t0 = performance.now();
    const short = make(500);
    short.playbackRate = 2;
    await short.finished;
    out.finishMs = performance.now() - t0;
    const zero = make(1e6);
    zero.playbackRate = 0;
    out.zero = [zero.playbackRate, browserRate(zero)];
    let rejected = false;
    try {
      zero.playbackRate = NaN;
    } catch {
      rejected = true;
    }
    out.nanRejected = rejected && zero.playbackRate === 0;
    zero.cancel();
    mi.setSpeed(1);
    const one = make(1e6);
    one.playbackRate = 2;
    out.atOne = [one.playbackRate, browserRate(one)];
    mi.setSpeed(0.25);
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
    out.afterSpeedChange = [one.playbackRate, browserRate(one)];
    one.cancel();
    mi.setSpeed(0.5);
    el.remove();
    return out;
  });
  const near = (x, want, tol = 0.05) => typeof x === "number" && Math.abs(x / want - 1) <= tol;
  check(
    "0.5×: an animation left alone runs at 1 animation ms per virtual ms",
    near(r.leftAlone, 1),
    JSON.stringify(r),
  );
  check(
    "0.5×: a page that sets playbackRate = 2 reads back 2",
    r.setReads === 2,
    JSON.stringify(r),
  );
  check(
    "0.5×: that animation advances 2 animation ms per virtual ms",
    near(r.setSpeed, 2),
    JSON.stringify(r),
  );
  check(
    "0.5×: updatePlaybackRate(3) reads back 3 and advances 3 per virtual ms",
    r.updateReads === 3 && near(r.updateSpeed, 3),
    JSON.stringify(r),
  );
  check(
    "0.5×: reverse() on it reads -3 and runs backwards at 3 per virtual ms",
    r.reverseReads === -3 && near(r.reverseSpeed, -3),
    JSON.stringify(r),
  );
  check(
    "0.5×: a 500ms animation at rate 2 finishes in about 250 virtual ms",
    r.finishMs > 225 && r.finishMs < 300,
    `${Math.round(r.finishMs)}ms`,
  );
  check(
    "a rate of 0 reads back 0 and is the browser's 0; NaN is still refused",
    r.zero[0] === 0 && r.zero[1] === 0 && r.nanRejected,
    JSON.stringify(r),
  );
  check(
    "the page's rate is its own at 1× and after the speed changes",
    r.atOne[0] === 2 &&
      r.atOne[1] === 2 &&
      r.afterSpeedChange[0] === 2 &&
      Math.abs(r.afterSpeedChange[1] - 0.5) < 1e-9,
    JSON.stringify(r),
  );
  await setSpeed(1);

  // An updatePlaybackRate the browser drops (cancel) leaves no stale base behind.
  await setSpeed(0.5);
  const dropped = await engine(async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1e6 });
    a.playbackRate = 2;
    a.updatePlaybackRate(3);
    a.cancel();
    a.play();
    await new Promise((resolve) => setTimeout(resolve, 100)); // a few sweeps
    const p0 = performance.now();
    const t0 = a.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const out = { reads: a.playbackRate, speed: (a.currentTime - t0) / (performance.now() - p0) };
    a.cancel();
    el.remove();
    return out;
  });
  check(
    "0.5×: after an updatePlaybackRate that cancel() drops, the rate the page reads is the speed it gets",
    Math.abs(dropped.speed / dropped.reads - 1) <= 0.05,
    JSON.stringify(dropped),
  );
  await setSpeed(1);

  // An updatePlaybackRate still on its way when the speed changes lands at the new speed.
  await setSpeed(0.5);
  const pendingRate = await engine(async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1e6 });
    await a.ready;
    await new Promise((resolve) => setTimeout(resolve, 100)); // a sweep scales it: 0.5 in the browser
    a.updatePlaybackRate(2);
    window.__motionInspector.setSpeed(0.25); // 2 × 0.25 is the 0.5 the browser already runs at
    await a.ready;
    await new Promise((resolve) => setTimeout(resolve, 100)); // a few sweeps
    const p0 = performance.now();
    const t0 = a.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const out = { reads: a.playbackRate, speed: (a.currentTime - t0) / (performance.now() - p0) };
    a.cancel();
    el.remove();
    return out;
  });
  check(
    "an updatePlaybackRate(2) pending across a speed change reads back 2 and advances 2 per virtual ms",
    pendingRate.reads === 2 && Math.abs(pendingRate.speed - 2) <= 0.1,
    JSON.stringify(pendingRate),
  );
  await setSpeed(1);

  // Unfreezing leaves an animation the page paused while frozen paused.
  await engine(() => {
    const mi = window.__motionInspector;
    const el = document.createElement("div");
    document.body.append(el);
    const make = () => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1e6 });
    const anims = {
      before: make(), // the page pauses it before the freeze
      pausedWhileFrozen: make(), // the page pauses it during the freeze
      left: make(), // the page leaves it alone
      playedWhileFrozen: make(), // the page paused it before the freeze, plays it during
    };
    anims.before.pause();
    anims.playedWhileFrozen.pause();
    window.__t271 = { el, anims };
    mi.freeze();
    anims.pausedWhileFrozen.pause();
    anims.playedWhileFrozen.play();
  });
  await wait(150); // sweeps run: the freeze holds the one the page played
  const state = () =>
    engine(() =>
      Object.fromEntries(
        Object.entries(window.__t271.anims).map(([k, a]) => [k, [a.playState, a.currentTime]]),
      ),
    );
  const frozenState = await state();
  check(
    "frozen: the animation the page plays is held with the others",
    Object.values(frozenState).every(([playState]) => playState === "paused"),
    JSON.stringify(frozenState),
  );
  await engine(() => window.__motionInspector.unfreeze());
  await wait(300);
  const p = await state();
  await engine(() => {
    for (const a of Object.values(window.__t271.anims)) a.cancel();
    window.__t271.el.remove();
    delete window.__t271;
  });
  check(
    "an animation paused before the freeze stays paused after it",
    p.before[0] === "paused",
    JSON.stringify(p),
  );
  check(
    "an animation the page pauses while frozen is still paused after unfreeze",
    p.pausedWhileFrozen[0] === "paused",
    JSON.stringify(p),
  );
  check(
    "an animation the freeze paused runs again after unfreeze",
    p.left[0] === "running" && p.left[1] > 200,
    JSON.stringify(p),
  );
  check(
    "an animation the page plays while frozen runs after unfreeze",
    p.playedWhileFrozen[0] === "running" && p.playedWhileFrozen[1] > 200,
    JSON.stringify(p),
  );
});

// ================================================================ a take lists only what the page did (#270)
section("take-lists", async () => {
  const mi = (fn, arg) => engine(fn, arg);
  // A take, left on the timeline, copied at Moderate.
  const copyOf = () => mi(() => window.__motionInspector.buildExport([], "moderate"));

  // Finding 3: Motion's feature test animates a <div> that was never in the page.
  await Promise.all([page.waitForEvent("load"), page.keyboard.press("Shift+KeyL")]);
  await wait(1500);
  await page.keyboard.press("Shift+KeyR");
  await wait(150);
  const loadCopy = await copyOf();
  const plainDiv = sequenceOf(loadCopy)
    .split("\n")
    .filter((l) => /\bdiv: /.test(l));
  check(
    "a page-load take lists no motion on a plain div",
    plainDiv.length === 0 && /section\.section/.test(sequenceOf(loadCopy)),
    plainDiv[0] ?? sequenceOf(loadCopy).slice(0, 200),
  );
  await mi(() => window.__motionInspector.exitReplay());
  await page.reload();
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  await wait(1500);

  // An element never in the page is skipped; one removed later in the take still counts.
  await mi(() => window.__motionInspector.startRecording());
  await mi(() => {
    const fade = [{ opacity: 0 }, { opacity: 1 }];
    const never = document.createElement("div");
    never.id = "never-in-page";
    never.animate(fade, { duration: 600 });
    const gone = document.createElement("div");
    gone.id = "removed-later";
    gone.textContent = "removed later";
    document.body.append(gone);
    gone.animate(fade, { duration: 600 });
    setTimeout(() => gone.remove(), 200);
  });
  await wait(800);
  await mi(() => window.__motionInspector.stopRecording());
  const elementCopy = await copyOf();
  check(
    "an animation on an element that was never in the page is left out",
    !/never-in-page/.test(elementCopy),
    sequenceOf(elementCopy).slice(0, 200),
  );
  check(
    "…but an element removed later in the take still counts",
    /removed-later/.test(elementCopy),
    sequenceOf(elementCopy).slice(0, 200),
  );
  await mi(() => window.__motionInspector.exitReplay());

  // Finding 4: a freeze in a take has no frames, and is not a dropped-frame cluster.
  await mi(() => window.__motionInspector.startRecording());
  await wait(400);
  await mi(() => window.__motionInspector.freeze());
  await wait(700);
  await mi(() => window.__motionInspector.unfreeze());
  await wait(400);
  await mi(() => window.__motionInspector.stopRecording());
  const frozenCopy = await copyOf();
  check(
    "a take with a 0.7s freeze in it reads No dropped-frame clusters detected",
    frozenCopy.includes("- No dropped-frame clusters detected"),
    frozenCopy.match(/- Dropped-frame clusters: [^\n]*/)?.[0],
  );
  await mi(() => window.__motionInspector.exitReplay());

  // Stepping a frozen page is frozen time too, and a step runs at no speed.
  await mi(() => window.__motionInspector.startRecording());
  await wait(300);
  await mi(() => {
    window.__motionInspector.freeze();
    window.__motionInspector.setSpeed(0.1);
  });
  for (let i = 0; i < 3; i++) {
    await wait(350);
    await mi(() => window.__motionInspector.stepFrozen());
  }
  await mi(() => {
    window.__motionInspector.unfreeze();
    window.__motionInspector.setSpeed(1);
  });
  await wait(300);
  await mi(() => window.__motionInspector.stopRecording());
  const steppedCopy = await copyOf();
  check(
    "stepping a frozen page in a take is no dropped-frame cluster, and names no speed it never ran at",
    steppedCopy.includes("- No dropped-frame clusters detected") &&
      /recorded at 1×, display/.test(steppedCopy),
    steppedCopy.match(/## Performance.*|- Dropped-frame clusters: [^\n]*/g)?.join(" | "),
  );
  await mi(() => window.__motionInspector.exitReplay());

  // Finding 5: the header names every speed the take was recorded at.
  await mi(() => window.__motionInspector.startRecording());
  await wait(300);
  await setSpeed(0.1);
  await wait(600);
  await setSpeed(1);
  await wait(300);
  await mi(() => window.__motionInspector.stopRecording());
  const speedCopy = await copyOf();
  check(
    "a take at 1×, then 0.1×, then 1× says both speeds in its header",
    /## Performance \(\w+[^,]*, recorded at 1× and 0\.1×,/.test(speedCopy),
    speedCopy.match(/## Performance.*/)?.[0],
  );
  await mi(() => window.__motionInspector.exitReplay());
  await mi(() => window.__motionInspector.startRecording());
  await wait(300);
  await mi(() => window.__motionInspector.stopRecording());
  const oneSpeed = await copyOf();
  check(
    "a take at one speed names only that speed",
    /recorded at 1×, display/.test(oneSpeed),
    oneSpeed.match(/## Performance.*/)?.[0],
  );
  await mi(() => window.__motionInspector.exitReplay());
});

// ================================================================ nothing throws a take away by mistake (#273)
section("keep-take", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  if ((await state()).mode === "replay") await mi.exitReplay();
  await page.evaluate(() => window.scrollTo(0, 0));
  // A take on the timeline; the click opens the account menu, the next one closes it.
  const take = () => mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  const replaySummary = (st) =>
    JSON.stringify({ mode: st.mode, duration: st.replay?.duration, video: st.video?.status });

  // ⇧V cancelled at the share prompt leaves the take where it was.
  const before = await take();
  await engine(() => {
    window.__realGetDisplayMedia = navigator.mediaDevices.getDisplayMedia;
    navigator.mediaDevices.getDisplayMedia = () =>
      Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await page.keyboard.press("Shift+KeyV");
  await wait(300);
  const refused = await mi.state();
  await engine(() => {
    navigator.mediaDevices.getDisplayMedia = window.__realGetDisplayMedia;
  });
  check(
    "⇧V with the share prompt refused leaves the take on the timeline",
    refused.mode === "replay" && refused.replay.duration === before.replay.duration,
    replaySummary(refused),
  );
  await mi.exitReplay();
  await page.click(".account-trigger"); // close the menu again
  await wait(600);

  // ⇧V twice at once: the second does nothing while the first take's video is processing.
  await page.keyboard.press("Shift+KeyV");
  await until(() => window.__motionInspector.getState().video?.status === "recording", 8000);
  await wait(200);
  await page.click(".account-trigger");
  await wait(600);
  const double = await engine(() => {
    window.__motionInspector.videoShortcut(); // stop: the video is processing
    const s1 = window.__motionInspector.getState();
    window.__motionInspector.videoShortcut(); // at once again
    const s2 = window.__motionInspector.getState();
    return { first: [s1.mode, s1.video?.status], second: [s2.mode, s2.video?.status] };
  });
  check(
    "⇧V while the video is processing does nothing (the video take stays)",
    double.first[0] === "replay" &&
      double.first[1] === "processing" &&
      double.second[0] === "replay" &&
      ["processing", "ready"].includes(double.second[1]),
    JSON.stringify(double),
  );
  await until(() => window.__motionInspector.getState().video?.status === "ready", 8000);
  const afterDouble = await state();
  check(
    "…and the clip still becomes ready on the same take",
    afterDouble.mode === "replay" && afterDouble.video?.status === "ready",
    replaySummary(afterDouble),
  );
  await mi.exitReplay();
  await page.click(".account-trigger");
  await wait(600);

  // A script's command that fails changes nothing.
  const kept = await take();
  const noScope = await mi.startRecording({ scope: [".nope"] }).then(
    () => "no error",
    (e) => e.message.split("\n")[0],
  );
  const afterNoScope = await mi.state();
  check(
    "startRecording with a selector that matches nothing errors and keeps the take",
    /no element matches \.nope/.test(noScope) &&
      afterNoScope.mode === "replay" &&
      afterNoScope.replay.duration === kept.replay.duration,
    `${noScope} | ${replaySummary(afterNoScope)}`,
  );
  const badScope = await mi.call("startRecording", { scope: "x" }).then(
    () => "no error",
    (e) => e.message.split("\n")[0],
  );
  const afterBadScope = await mi.state();
  check(
    "a scope that isn't a list of selectors is an error, and the take stays",
    /scope must be a list of selectors/.test(badScope) && afterBadScope.mode === "replay",
    `${badScope} | ${replaySummary(afterBadScope)}`,
  );
  await mi.play();
  const playingBefore = (await state()).replay.playing;
  const playedOn = await mi.startRecording({ scope: [".nope"] }).then(
    () => "no error",
    async () => (await state()).replay?.playing,
  );
  check(
    "a playing take keeps playing after a startRecording that fails (Greptile, #267)",
    playingBefore && playedOn === true,
    `playing before ${playingBefore}, after ${playedOn}`,
  );
  const playing = (await state()).replay.playing;
  const badSeek = await mi.call("seek", { ms: "abc" }).then(
    () => "no error",
    (e) => e.message.split("\n")[0],
  );
  const afterSeek = await state();
  check(
    "seek with a bad time errors and playback goes on",
    playing && /ms must be a number/.test(badSeek) && afterSeek.replay.playing === true,
    `${badSeek} | playing before ${playing}, after ${afterSeek.replay?.playing}`,
  );
  await mi.pause();
  await mi.exitReplay();
  await page.click(".account-trigger");
  await wait(600);

  // The scope clears when a take ends: a script's, then hold S + click.
  const scoped = await mi.record(() => page.click(".account-trigger"), {
    scope: [".account-trigger"],
    settleMs: 500,
  });
  const afterScoped = await state();
  check(
    "a scoped take is scoped, and its scope is gone when it ends",
    scoped.replay.scoped === 1 &&
      afterScoped.scopeCount === 0 &&
      !(await shadowHas(".scope-box")) &&
      (await shadowText(".btn.rec .badge")) === null,
    `scoped ${scoped.replay.scoped}, scopeCount ${afterScoped.scopeCount}, badge ${await shadowText(".btn.rec .badge")}`,
  );
  await mi.exitReplay();
  check(
    "leaving the timeline after a scoped take: no scope badge",
    (await shadowText(".btn.rec .badge")) === null,
    `badge ${await shadowText(".btn.rec .badge")}`,
  );
  const plain = await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  check(
    "the next take after a scripted scope is the whole page",
    plain.replay.scoped === 0 && plain.scopeCount === 0,
    `scoped ${plain.replay.scoped}`,
  );
  await mi.exitReplay();
  const trigger = await page.locator(".account-trigger").boundingBox();
  await page.keyboard.down("s");
  await page.mouse.move(trigger.x + 5, trigger.y + 5);
  await wait(100);
  await page.mouse.click(trigger.x + 5, trigger.y + 5);
  await page.keyboard.up("s");
  await wait(100);
  const picked = (await state()).scopeCount;
  await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  const afterHold = await state();
  check(
    "a hold-S scope is scoped for its take, then cleared (no badge)",
    picked === 1 &&
      afterHold.replay.scoped === 1 &&
      afterHold.scopeCount === 0 &&
      (await shadowText(".btn.rec .badge")) === null,
    `picked ${picked}, scoped ${afterHold.replay.scoped}, scopeCount ${afterHold.scopeCount}`,
  );
  await mi.exitReplay();
  const plain2 = await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  check(
    "…and the next take is the whole page",
    plain2.replay.scoped === 0,
    `scoped ${plain2.replay.scoped}`,
  );
  await mi.exitReplay();
  // A take that records nothing is thrown away, and the scope waits for the next one.
  const empty = await engine(() => {
    const mi = window.__motionInspector;
    mi.toggleScope(document.querySelector(".feedback-demo"));
    mi.startRecording();
    mi.stopRecording();
    const s = mi.getState();
    mi.toggleScope(document.querySelector(".feedback-demo")); // clear it again
    return { mode: s.mode, scopeCount: s.scopeCount };
  });
  check(
    "a take that records nothing keeps the scope for the next one",
    empty.mode === "idle" && empty.scopeCount === 1,
    JSON.stringify(empty),
  );
  // Leave the account menu closed, whichever way the takes toggled it.
  if (await engine(() => document.querySelector(".account-trigger").ariaExpanded === "true")) {
    await page.click(".account-trigger");
    await wait(600);
  }
  // A scope is found in the page the next take records: the take's end, which leaving
  // the timeline restores, not the playhead's (Greptile on #267). The Feedback click
  // swaps its trigger for a form; on the timeline the playhead starts at 0, trigger shown.
  const feedbackTake = async () => {
    await page.reload();
    await mi.ready();
    await mi.record(() => page.click(".feedback-trigger"), { settleMs: 700 });
  };
  const settle = async () => {
    if ((await state()).mode === "recording") await mi.stopRecording();
    if ((await state()).mode === "replay") await mi.exitReplay();
  };
  await feedbackTake();
  const atStart = await engine(() => !!document.querySelector(".feedback-trigger"));
  const gone = await engine(() =>
    window.__motionInspector.command("startRecording", { scope: [".feedback-trigger"] }).then(
      () => "started",
      (e) => String(e.message ?? e),
    ),
  );
  const stayed = await mi.state();
  check(
    "a scope that is only on the timeline's playhead is an error, and the take stays",
    atStart && /no element matches \.feedback-trigger/.test(gone) && stayed.mode === "replay",
    `trigger at playhead ${atStart}, ${gone}, ${stayed.mode}`,
  );
  await settle();
  await feedbackTake();
  const form = await engine(() =>
    window.__motionInspector.command("startRecording", { scope: [".feedback-form"] }).then(
      (r) => r,
      (e) => ({ error: String(e.message ?? e) }),
    ),
  );
  const scopedTo = await engine(() => {
    const s = window.__motionInspector.getState();
    return { mode: s.mode, scopeCount: s.scopeCount };
  });
  await settle();
  check(
    "a scope on what the take ends with scopes the next take",
    !form?.error && scopedTo.mode === "recording" && scopedTo.scopeCount === 1,
    JSON.stringify({ form, scopedTo }),
  );
  // Close the form again for the sections after this one.
  await page.reload();
  await mi.ready();
});

// ================================================================ a held arrow keeps stepping (#276)
section("held-arrow", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  if ((await state()).mode === "replay") await mi.exitReplay();
  await page.evaluate(() => window.scrollTo(0, 0));
  await mi.record(() => page.click(".account-trigger"), { settleMs: 500 });
  const time = async () => (await state()).replay.time;
  const seekTo = (ms) => engine((t) => window.__motionInspector.seek(t), ms);
  // The first keydown is a press, the six after it have repeat: true (Playwright sets it while the key stays down).
  const hold = async (key, repeats) => {
    for (let i = 0; i <= repeats; i++) await page.keyboard.down(key);
    await page.keyboard.up(key);
  };
  const pressed = async (key, n) => {
    for (let i = 0; i < n; i++) await page.keyboard.press(key);
  };

  await seekTo(0);
  await pressed("ArrowRight", 7);
  const sevenPresses = await time();
  await seekTo(0);
  await hold("ArrowRight", 6);
  const held = await time();
  check(
    "a held → on the timeline steps once per repeat (six repeats after the press = seven steps)",
    sevenPresses > 0 &&
      sevenPresses < (await state()).replay.outPoint - 1 && // not just the end of the take
      Math.abs(held - sevenPresses) < 0.5,
    `held ${held.toFixed(1)}ms, seven presses ${sevenPresses.toFixed(1)}ms`,
  );
  await seekTo(sevenPresses);
  await hold("ArrowLeft", 6);
  const back = await time();
  check("a held ← steps back the same way", back < 0.5, `back at ${back.toFixed(1)}ms`);

  // Other shortcuts keep ignoring repeats: ⇧S held changes the speed once.
  await mi.exitReplay();
  await page.keyboard.down("Shift");
  await page.keyboard.down("KeyS");
  const first = (await state()).speed;
  for (let i = 0; i < 5; i++) await page.keyboard.down("KeyS");
  const afterRepeats = (await state()).speed;
  await page.keyboard.up("KeyS");
  await page.keyboard.up("Shift");
  const once = await engine(() => window.__motionInspector.getState().speed);
  check(
    "a held ⇧S changes the speed once",
    first !== 1 && afterRepeats === first && once === first,
    `1 → ${first} → ${afterRepeats} after five repeats`,
  );
  await engine(() => window.__motionInspector.setSpeed(1));

  // A frozen live page: a held → keeps stepping it too.
  await page.click(".account-trigger"); // close the menu: its fade runs
  await wait(120);
  await page.keyboard.press("Alt+KeyP");
  const opacity = () =>
    engine(() => Number(getComputedStyle(document.querySelector(".menu")).opacity));
  const op0 = await opacity();
  await page.keyboard.press("ArrowRight");
  const op1 = await opacity();
  await hold("ArrowRight", 5);
  const op2 = await opacity();
  check(
    "frozen: a held → keeps stepping the live page",
    op0 - op1 > 0 && op1 - op2 > 2 * (op0 - op1),
    `opacity ${op0.toFixed(4)} → ${op1.toFixed(4)} after one press → ${op2.toFixed(4)} after a hold`,
  );
  await page.keyboard.press("Alt+KeyP");
  await wait(600);
});

// ================================================================ moving between pages inside the app (#274)
section("pages", async () => {
  const mi = motionInspector(page);
  await mi.ready();
  if ((await state()).mode === "replay") await mi.exitReplay();
  const CAPTURES = "motion-inspector:captures:v1:";
  const FLAG = "motion-inspector:page-load-take";
  const captureCount = (path) =>
    engine(
      ([key]) => JSON.parse(localStorage.getItem(key) ?? '{"captures":[]}').captures.length,
      [CAPTURES + path],
    );
  // A router move: the page stays loaded, as a link would leave it.
  const moveTo = async (path) => {
    await engine((path) => window.next.router.push(path), path);
    await page.waitForFunction((path) => location.pathname === path, path, { timeout: 10_000 });
    await wait(500);
  };
  const motionTestBefore = await captureCount("/motion-test");

  // A note made after the move keeps its motion.
  await moveTo("/preview");
  await page.evaluate(() => localStorage.removeItem("feedback-annotations-/preview"));
  await page.evaluate(() => localStorage.removeItem("motion-inspector:captures:v1:/preview"));
  await page.keyboard.press("Shift+KeyA");
  await wait(400);
  await page.locator("h1").first().click();
  await page.waitForSelector("[data-annotation-popup] textarea", { state: "visible" });
  await wait(300);
  await page.keyboard.type("a note after a router move");
  await page.keyboard.press("Enter");
  await wait(600);
  await page.keyboard.press("Shift+KeyA");
  await wait(500);
  check(
    "a note made after a router move is stored under the page it was made on",
    (await captureCount("/preview")) === 1,
    `/preview ${await captureCount("/preview")}`,
  );
  check(
    "…and not under the page the inspector started on",
    (await captureCount("/motion-test")) === motionTestBefore,
    `/motion-test ${await captureCount("/motion-test")}, was ${motionTestBefore}`,
  );
  await page.reload();
  await mi.ready();
  await wait(1500);
  const copy = await engine(() =>
    window.__motionInspector.buildExport(window.__motionInspector.annotations(), "moderate"),
  );
  check(
    "after a reload the note's block has its capture",
    copy.includes("a note after a router move") && !copy.includes("no animation capture"),
    copy.match(/### 1\..*/)?.[0],
  );
  await page.evaluate(() => {
    localStorage.removeItem("feedback-annotations-/preview");
    localStorage.removeItem("motion-inspector:captures:v1:/preview");
  });

  // ⇧L on a page without the inspector's clock does nothing.
  await page.goto(TEST_PAGE);
  await mi.ready();
  await wait(1500);
  await moveTo("/");
  const home = await engine(() => {
    window.__stillHere = true;
    return {
      clock: "__motionInspector" in window,
      bar: !!document.querySelector("[data-motion-inspector]"),
    };
  });
  check(
    "the bar stays after a router move to a page without the clock",
    home.bar,
    JSON.stringify(home),
  );
  await page.keyboard.press("Shift+KeyL");
  await wait(1500);
  const afterL = await engine(
    (flag) => ({
      stillHere: window.__stillHere === true,
      flag: sessionStorage.getItem(flag),
    }),
    FLAG,
  );
  check(
    "⇧L there neither reloads nor sets the page-load flag",
    afterL.stillHere && afterL.flag === null,
    JSON.stringify(afterL),
  );
  await page.goto(TEST_PAGE);
  await mi.ready();
  await wait(1500);
  check(
    "a later load of the test page is idle",
    (await state()).mode === "idle",
    (await state()).mode,
  );

  // A flag older than the limit is ignored on load, and cleared.
  await engine(
    (flag) => sessionStorage.setItem(flag, JSON.stringify({ speed: 1, at: Date.now() - 60_000 })),
    FLAG,
  );
  await page.reload();
  await mi.ready();
  await wait(1500);
  const stale = await engine(
    (flag) => ({
      mode: window.__motionInspector.getState().mode,
      early: !!window.__motionInspectorEarly,
      flag: sessionStorage.getItem(flag),
    }),
    FLAG,
  );
  check(
    "a stale page-load flag is ignored and cleared",
    stale.mode === "idle" && !stale.early && stale.flag === null,
    JSON.stringify(stale),
  );
});

// ================================================================ shortcuts with a choice focused
section("focus", async () => {
  // A focused radio, checkbox or button is no field to type in: the shortcuts still
  // work (a radio checked in #269's exit section left every later ⇧L doing nothing).
  const detail = () => engine(() => window.__motionInspector.getState().detail);
  await page.locator("[data-radio-choice] input[value='b']").check();
  const radioBefore = await detail();
  await page.keyboard.press("Shift+KeyD");
  const radioAfter = await detail();
  check(
    "with a radio focused, ⇧D still changes the detail level",
    radioAfter !== radioBefore,
    `${radioBefore} → ${radioAfter}`,
  );
  await page.locator("[data-radio-choice] input[value='a']").check();
  // A field you type in still keeps them out.
  const field = await engine(() => {
    const input = document.createElement("input");
    input.id = "focus-check-field";
    document.body.append(input);
    input.focus();
    return window.__motionInspector.getState().detail;
  });
  await page.keyboard.press("Shift+KeyD");
  const fieldAfter = await detail();
  await engine(() => document.getElementById("focus-check-field")?.remove());
  check(
    "with a text field focused, ⇧D types instead",
    fieldAfter === field,
    `${field} → ${fieldAfter}`,
  );
  while ((await detail()) !== radioBefore) await page.keyboard.press("Shift+KeyD");
  // A slider or a radio group moves by the arrows: they stay its own while frozen.
  const slider = await engine(() => {
    const input = Object.assign(document.createElement("input"), {
      type: "range",
      id: "focus-check-range",
      value: "50",
    });
    document.body.append(input);
    input.focus();
    window.__motionInspector.freeze();
    return input.value;
  });
  await page.keyboard.press("ArrowRight");
  const slid = await engine(() => {
    const input = document.getElementById("focus-check-range");
    const value = input.value;
    input.remove();
    window.__motionInspector.unfreeze();
    return value;
  });
  check(
    "with a slider focused on a frozen page, → moves the slider",
    Number(slid) > Number(slider),
    `${slider} → ${slid}`,
  );
});

try {
  await runSections();

  // The MCP bridge's checks stay in ~/agentation-motion until the bridge is brought over (README.md).

  check("no page errors or inspector warnings", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  if (ownServer) process.kill(-ownServer.pid);
}

const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
