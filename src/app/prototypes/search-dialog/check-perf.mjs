// Frame cost of the desktop palette's motion, in Chromium (a trace) and WebKit (frame timing only).
// Usage: npx tsx src/app/prototypes/search-dialog/check-perf.mjs [outFile] [baseUrl] [runs] [browsers] [mode] [cpuRate]
//   outFile: JSON of every run (default /tmp/palette-perf.json); baseUrl: the prototype's address;
//   runs: passes over the five phases (default 7); browsers: "chromium" (the default), "webkit" or
//   both; mode: "frames" (the default) times frames only, "trace" also records a Chromium trace,
//   which slows the page, so its frame counts are not the ones to report; cpuRate: Chromium CPU
//   slowdown (default 1, i.e. none).
// Needs the site running (next dev or next start).
//
// At 1440×900 and 2× pixels, with a mouse, each pass times five phases: open (⌘K, the palette
// scales in), split (the pointer moves onto a name), sweep (down eight names while split, each
// swapping the card), leave (the pointer leaves, the palette joins) and close (Escape).
// Per phase it reports frames from requestAnimationFrame (each vsync an interval skips counts as
// dropped) and, with "trace", main-thread time by kind, plus layouts forced from script.

import { chromium, webkit } from "/home/lcb-claude/.local/lib/node_modules/playwright/index.mjs";
import { writeFileSync } from "node:fs";

process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS ??= "1";
const outFile = process.argv[2] || "/tmp/palette-perf.json";
const base = process.argv[3] || "http://127.0.0.1:3000/prototypes/search-dialog";
const runs = Number(process.argv[4] || 7);
const browsers = (process.argv[5] || "chromium").split(",");
const tracing = process.argv[6] === "trace";
const cpuRate = Number(process.argv[7] || 1);

const CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "blink",
  "cc",
  "toplevel",
];

// Main-thread event names, grouped the way DevTools' summary groups them.
const KIND = {
  UpdateLayoutTree: "style",
  Layout: "layout",
  PrePaint: "paint",
  Paint: "paint",
  Layerize: "paint",
  Commit: "paint",
  EventDispatch: "script",
  FunctionCall: "script",
  FireAnimationFrame: "script",
  TimerFire: "script",
  RunMicrotasks: "script",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The renderer main thread with the most work, its events in the window, summed by kind. Nested
// events of one kind (a FunctionCall inside an EventDispatch) count once, by their outermost.
function summarise(trace) {
  const events = JSON.parse(trace).traceEvents;
  const names = new Map();
  for (const e of events)
    if (e.ph === "M" && e.name === "thread_name") names.set(`${e.pid}:${e.tid}`, e.args.name);
  const byThread = new Map();
  for (const e of events) {
    if (e.ph !== "X" || names.get(`${e.pid}:${e.tid}`) !== "CrRendererMain") continue;
    const key = `${e.pid}:${e.tid}`;
    if (!byThread.has(key)) byThread.set(key, []);
    byThread.get(key).push(e);
  }
  let main = [];
  for (const list of byThread.values()) if (list.length > main.length) main = list;
  main.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const raster = events
    .filter((e) => e.ph === "X" && e.name === "RasterTask")
    .reduce((s, e) => s + (e.dur ?? 0), 0);

  const sums = { task: 0, style: 0, layout: 0, paint: 0, script: 0 };
  let longestTask = 0;
  let over8 = 0;
  let over16 = 0;
  let layouts = 0;
  let forcedLayouts = 0;
  let forcedLayoutMs = 0;
  const enclosing = [];
  for (const e of main) {
    while (enclosing.length && enclosing.at(-1)[0] <= e.ts) enclosing.pop();
    const dur = (e.dur ?? 0) / 1000;
    if (e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask") {
      if (!enclosing.some(([, k]) => k === "task")) {
        sums.task += dur;
        longestTask = Math.max(longestTask, dur);
        if (dur > 8.3) over8++;
        if (dur > 16.7) over16++;
      }
      enclosing.push([e.ts + (e.dur ?? 0), "task"]);
      continue;
    }
    const kind = KIND[e.name];
    if (!kind) continue;
    if (e.name === "Layout") {
      layouts++;
      if (enclosing.some(([, k]) => k === "script")) {
        forcedLayouts++;
        forcedLayoutMs += dur;
      }
    }
    if (!enclosing.some(([, k]) => k === kind)) sums[kind] += dur;
    enclosing.push([e.ts + (e.dur ?? 0), kind]);
  }
  return {
    ...Object.fromEntries(Object.entries(sums).map(([k, v]) => [`${k}Ms`, round(v)])),
    longestTaskMs: round(longestTask),
    // Tasks too long for one frame at 120 Hz (a MacBook Pro's display) and at 60 Hz.
    tasksOver8ms: over8,
    tasksOver16ms: over16,
    layouts,
    forcedLayouts,
    forcedLayoutMs: round(forcedLayoutMs),
    rasterMs: round(raster / 1000),
  };
}

const round = (n) => Math.round(n * 10) / 10;

async function frameStart(page) {
  await page.evaluate(() => {
    window.__frames = [];
    window.__framing = true;
    const tick = (t) => {
      window.__frames.push(t);
      if (window.__framing) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
async function frameStop(page) {
  return page.evaluate(() => {
    window.__framing = false;
    const f = window.__frames;
    const gaps = f.slice(1).map((t, i) => t - f[i]);
    const vsync = 1000 / 60;
    return {
      frames: f.length,
      dropped: gaps.reduce((n, g) => n + Math.max(0, Math.round(g / vsync) - 1), 0),
      worstFrameMs: Math.round(Math.max(0, ...gaps) * 10) / 10,
    };
  });
}

// Moves the mouse like a hand: one event per frame, not a burst.
async function glide(page, from, to, steps) {
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
    await sleep(16);
  }
}

async function runBrowser(name) {
  const type = name === "webkit" ? webkit : chromium;
  const browser = await type.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  if (name === "webkit") {
    const { fulfilFromScryfall } = await import("./webkit-images.ts");
    await context.route("https://cards.scryfall.io/**", fulfilFromScryfall);
  }
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  if (name === "chromium" && cpuRate > 1) {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
  }
  await page.goto(base, { waitUntil: "networkidle" });
  await page.locator('[data-demo="bar"]').waitFor();

  const row = async (i) => {
    const b = await page.locator(`[data-palette-item="${i}"]`).boundingBox();
    return { x: b.x + 40, y: b.y + b.height / 2 };
  };
  const state = () =>
    page.evaluate(() => ({
      open: !!document.querySelector("[data-palette]:not([data-ending-style])"),
      split: document.querySelector("[data-palette]")?.hasAttribute("data-split") ?? false,
      instant: document.querySelector("[data-palette]")?.hasAttribute("data-instant") ?? false,
      card: document.querySelector("[data-card-caption] p")?.textContent ?? null,
    }));

  const phase = async (label, act, expect) => {
    await sleep(150);
    const trace = tracing && name === "chromium";
    if (trace) await browser.startTracing(page, { categories: CATEGORIES });
    await frameStart(page);
    await act();
    const frames = await frameStop(page);
    const work = trace ? summarise((await browser.stopTracing()).toString()) : {};
    const s = await state();
    const ok = expect(s);
    return { label, ok, ...frames, ...work, state: s };
  };

  const passes = [];
  // A warm-up pass, untimed, so every card picture is cached and dev compilation is done.
  for (let pass = -1; pass < runs; pass++) {
    const out = [];
    await page.mouse.move(10, 10);
    out.push(
      await phase(
        "open",
        async () => {
          await page.keyboard.press("ControlOrMeta+k");
          await sleep(600);
        },
        (s) => s.open,
      ),
    );
    const input = page.locator("[data-palette] input");
    await input.pressSequentially("light", { delay: 30 });
    await sleep(400);
    const r1 = await row(1);
    out.push(
      await phase(
        "split",
        async () => {
          await glide(page, { x: r1.x - 300, y: r1.y + 40 }, r1, 8);
          await sleep(550);
        },
        (s) => s.split && !s.instant,
      ),
    );
    const r9 = await row(9);
    out.push(
      await phase(
        "sweep",
        async () => {
          await glide(page, r1, r9, 24);
          await sleep(200);
        },
        (s) => s.split,
      ),
    );
    out.push(
      await phase(
        "leave",
        async () => {
          await glide(page, r9, { x: 10, y: r9.y }, 6);
          await sleep(450);
        },
        (s) => !s.split,
      ),
    );
    out.push(
      await phase(
        "close",
        async () => {
          await page.keyboard.press("Escape");
          await sleep(450);
        },
        (s) => !s.open,
      ),
    );
    await sleep(300);
    if (pass >= 0) passes.push(out);
  }
  await browser.close();
  return { browser: name, tracing, cpuRate, passes, errors };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

const all = [];
for (const name of browsers) all.push(await runBrowser(name));
writeFileSync(outFile, JSON.stringify(all, null, 2));

for (const { browser, passes, errors } of all) {
  console.log(
    `\n${browser}${tracing ? ", traced" : ""} (cpu ×${cpuRate}), ${passes.length} passes, page errors: ${errors.length}`,
  );
  const keys = Object.keys(passes[0][0]).filter((k) => typeof passes[0][0][k] === "number");
  console.log(["phase", "ok", ...keys].join("\t"));
  for (let p = 0; p < passes[0].length; p++) {
    const rows = passes.map((pass) => pass[p]);
    const cells = keys.map((k) => {
      const v = rows.map((r) => r[k]);
      return `${median(v)} [${Math.min(...v)}–${Math.max(...v)}]`;
    });
    console.log(
      [rows[0].label, `${rows.filter((r) => r.ok).length}/${rows.length}`, ...cells].join("\t"),
    );
  }
}
