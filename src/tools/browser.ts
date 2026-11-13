// What the agent's browser tools share (motion:frames and motion:copy): launching
// the Chromium or WebKit this machine has, at a screen density and with reduced
// motion if asked, and the scripted steps a take or a frame runs first.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  chromium,
  errors,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core";
import { chromiumEnv, findChromium } from "./chromium.mjs";

export const BASE = process.env.MOTION_CHECK_URL ?? "http://127.0.0.1:3000";

export type Engine = "chromium" | "webkit";
export type Step = { kind: "click" | "hover" | "type" | "press" | "wait"; value: string };
export const STEP_KINDS: Step["kind"][] = ["click", "hover", "type", "press", "wait"];

/** A `kind:value` step, or null when the word isn't one. */
export function parseStep(arg: string): Step | null {
  const colon = arg.indexOf(":");
  const kind = arg.slice(0, colon) as Step["kind"];
  if (colon < 1 || !STEP_KINDS.includes(kind)) return null;
  const value = arg.slice(colon + 1);
  if (kind === "wait" && !/^\d+$/.test(value)) return null;
  return { kind, value };
}

export async function runStep(page: Page, { kind, value }: Step) {
  if (kind === "click") await page.locator(value).first().click();
  else if (kind === "hover") await page.locator(value).first().hover();
  else if (kind === "type") await page.keyboard.type(value, { delay: 60 });
  else if (kind === "press") await page.keyboard.press(value);
  else await page.waitForTimeout(Number(value));
}

/**
 * The newest WebKit Playwright installed, run through its own launcher script.
 * It may be a build from an older Playwright than playwright-core's (2370,
 * from 1.64.1, works with 1.65's client, Nov 12, 2026).
 */
function findWebKit() {
  const root = join(homedir(), ".cache", "ms-playwright");
  const builds = existsSync(root) ? readdirSync(root).filter((d) => /^webkit-\d+$/.test(d)) : [];
  builds.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  if (!builds.length) throw new Error("No WebKit under ~/.cache/ms-playwright (CLAUDE.local.md).");
  return join(root, builds[0]!, "pw_run.sh");
}

export type Launched = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  /** A new context and page with the same screen, sharing nothing with the first. */
  fresh: () => Promise<{ context: BrowserContext; page: Page }>;
};

/**
 * A browser with one page. Chromium takes the density as its own scale factor,
 * as the browser checks do (an emulated one doesn't show what a Retina screen
 * reports); WebKit can only emulate it.
 */
export async function launch({
  engine = "chromium",
  density = 2,
  reducedMotion = false,
  width = 1200,
  height = 900,
}: {
  engine?: Engine;
  density?: number;
  reducedMotion?: boolean;
  width?: number;
  height?: number;
} = {}): Promise<Launched> {
  const media = { reducedMotion: reducedMotion ? ("reduce" as const) : ("no-preference" as const) };
  let browser: Browser;
  let contextOptions: Parameters<Browser["newContext"]>[0];
  if (engine === "webkit") {
    // The libraries WebKit needs are unpacked in the home folder, not installed.
    process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "1";
    browser = await webkit.launch({ executablePath: findWebKit() });
    contextOptions = { viewport: { width, height }, deviceScaleFactor: density, ...media };
  } else {
    browser = await chromium.launch({
      executablePath: findChromium(),
      env: chromiumEnv(), // a short TMPDIR for its socket (chromium.mjs)
      args:
        density > 1
          ? [`--force-device-scale-factor=${density}`, `--window-size=${width},${height}`]
          : [],
    });
    contextOptions = { viewport: density > 1 ? null : { width, height }, ...media };
  }
  const fresh = async () => {
    const context = await browser.newContext(contextOptions);
    return { context, page: await context.newPage() };
  };
  try {
    return { browser, ...(await fresh()), fresh };
  } catch (e) {
    await browser.close(); // a browser left running keeps the command from ending
    throw e;
  }
}

/** Opens a page of the dev server, with a clear error when there is none. */
export async function open(page: Page, path: string) {
  // A dev server's first compile of a route can take over Playwright's 30 s.
  const timeout = 90_000;
  const response = await page.goto(BASE + path, { timeout }).catch((e: Error) => {
    if (e instanceof errors.TimeoutError)
      throw new Error(`${BASE + path} didn't finish loading within ${timeout / 1000} s.`);
    throw new Error(`No dev server answers at ${BASE} (${e.message.split("\n")[0]}).`);
  });
  if (!response?.ok()) throw new Error(`${BASE + path} answered ${response?.status()}.`);
}
