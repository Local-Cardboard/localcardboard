// Browser check for the motion inspector (src/dev/motion-inspector/README.md):
// it loads, stays off the site's pages, and slows, freezes, records and exports
// a real transition on a design page. Run it after changing the inspector or
// its wiring (src/instrumentation-client.ts, the root layout).
//
//   npx next dev -H 127.0.0.1           # in another shell, or tmux
//   npm run motion:check
//
// MOTION_CHECK_URL points it at another dev server (default http://127.0.0.1:3000).
// CHROMIUM_PATH picks the browser; otherwise the newest Chromium under
// ~/.cache/ms-playwright. Prints one line per check and exits 1 on any failure.
// It runs no part of `npm test` or CI: it needs a dev server and a browser.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";

const BASE = process.env.MOTION_CHECK_URL ?? "http://127.0.0.1:3000";

function chromiumPath(): string {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const cache = join(homedir(), ".cache/ms-playwright");
  const dirs = existsSync(cache)
    ? readdirSync(cache)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
    : [];
  const newest = dirs.at(-1);
  const path = newest && join(cache, newest, "chrome-linux64/chrome");
  if (!path || !existsSync(path)) throw new Error("no Chromium found; set CHROMIUM_PATH");
  return path;
}

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? `: ${detail}` : ""}`);
}

/** Call the inspector's command set (commands.ts) in the page. */
function command(page: Page, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  return page.evaluate(
    ([n, a]) =>
      (
        window as unknown as {
          __motionInspector: { command(n: string, a: unknown): Promise<unknown> };
        }
      ).__motionInspector.command(n, a),
    [name, args] as const,
  );
}

const hasEngine = (page: Page) => page.evaluate(() => "__motionInspector" in window);
const hasBar = (page: Page) =>
  page.evaluate(() => document.querySelector("[data-motion-inspector]") !== null);

/** Add a box with a 500ms opacity transition, like a menu fading out. */
async function addFadingBox(page: Page): Promise<void> {
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.id = "motion-check-box";
    box.style.cssText =
      "width:120px;height:80px;background:#888;opacity:1;transition:opacity 500ms linear";
    document.body.appendChild(box);
  });
}
const fadeBox = (page: Page) =>
  page.evaluate(() => {
    document.getElementById("motion-check-box")!.style.opacity = "0";
  });

async function main(): Promise<void> {
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // The site's own pages stay untouched.
    await page.goto(`${BASE}/`);
    await page.waitForLoadState("load");
    check("home page: no inspector", !(await hasEngine(page)) && !(await hasBar(page)));

    // A design page gets it.
    await page.goto(`${BASE}/preview`);
    await page.waitForLoadState("load");
    await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
    check("/preview: engine and bar", (await hasEngine(page)) && (await hasBar(page)));

    // Slow-motion reaches a CSS transition.
    await addFadingBox(page);
    await command(page, "setSpeed", { speed: 0.25 });
    await fadeBox(page);
    await page.waitForTimeout(100);
    const rate = await page.evaluate(
      () => document.getElementById("motion-check-box")!.getAnimations()[0]?.playbackRate ?? null,
    );
    check("speed 0.25× slows a transition", rate === 0.25, `playbackRate ${rate}`);

    // Freeze holds it mid-fade, and the export describes it.
    await command(page, "freeze", { frozen: true });
    const held = await page.evaluate(
      () => getComputedStyle(document.getElementById("motion-check-box")!).opacity,
    );
    await page.waitForTimeout(300);
    const later = await page.evaluate(
      () => getComputedStyle(document.getElementById("motion-check-box")!).opacity,
    );
    check(
      "freeze holds the frame",
      held === later && Number(held) > 0 && Number(held) < 1,
      `${held} → ${later}`,
    );
    const frozenExport = String(await command(page, "export", { detail: "moderate" }));
    check("export names the fading property", /opacity/.test(frozenExport), frozenExport);
    await command(page, "freeze", { frozen: false });
    await command(page, "setSpeed", { speed: 1 });

    // Record a take, scrub it, export a frame.
    await page.evaluate(() => {
      document.getElementById("motion-check-box")!.style.opacity = "1";
    });
    await page.waitForTimeout(600);
    await command(page, "startRecording");
    await fadeBox(page);
    await page.waitForTimeout(700);
    const stopped = (await command(page, "stopRecording")) as { mode?: string };
    await command(page, "seek", { ms: 150 });
    const takeExport = String(await command(page, "export", { detail: "moderate" }));
    check("record → timeline", stopped.mode === "replay", JSON.stringify(stopped));
    check("take export at 150ms shows the fade", /opacity/.test(takeExport), takeExport);
    await command(page, "exitReplay");

    // ?motion turns it on anywhere.
    await page.goto(`${BASE}/?motion`);
    await page.waitForLoadState("load");
    await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
    check("?motion on the home page", await hasEngine(page));

    // Page-load take (⇧L): the early script records from the top of <head>.
    await page.goto(`${BASE}/preview`);
    await page.waitForLoadState("load");
    await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
    await command(page, "pageLoadTake");
    await page.waitForEvent("load");
    // The take records from the reload until it's stopped (⇧R). Poll from Node:
    // Playwright's own waits run on the page's timers, which the inspector controls.
    const modeNow = () =>
      page
        .evaluate(
          () =>
            (
              window as unknown as { __motionInspector?: { getState(): { mode: string } } }
            ).__motionInspector?.getState().mode ?? "",
        )
        .catch(() => "");
    let mode = "";
    for (let i = 0; i < 50 && mode !== "recording"; i++) {
      await new Promise((r) => setTimeout(r, 200));
      mode = await modeNow();
    }
    const early = await page.evaluate(() => "__motionInspectorEarly" in window);
    check(
      "page-load take: early script ran, recording from the reload",
      early && mode === "recording",
      `early ${early}, mode ${mode}`,
    );
    await command(page, "stopRecording");
    check("page-load take: stops onto the timeline", (await modeNow()) === "replay");

    check("no page errors", errors.length === 0, errors.join(" | "));
  } finally {
    await browser.close();
  }
  if (failures) {
    console.log(`${failures} check(s) failed`);
    process.exit(1);
  }
}

await main();
