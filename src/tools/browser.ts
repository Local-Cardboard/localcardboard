// What the agent's browser tools share (motion:frames, motion:copy): launching
// the Chromium or WebKit this machine has, at a screen density and with reduced
// motion if asked, and the scripted steps a take or a frame runs first.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, webkit, type Browser, type BrowserContext, type Page } from "playwright-core";
import { findChromium } from "./chromium.mjs";

export const BASE = process.env.MOTION_CHECK_URL ?? "http://127.0.0.1:3000";

export type Engine = "chromium" | "webkit";
export type Step = { kind: "click" | "hover" | "type" | "press" | "wait"; value: string };
export const STEP_KINDS: Step["kind"][] = ["click", "hover", "type", "press", "wait"];

/** A `kind:value` step, or null when the word isn't one. */
export function parseStep(arg: string): Step | null {
  const colon = arg.indexOf(":");
  const kind = arg.slice(0, colon) as Step["kind"];
  if (colon < 1 || !STEP_KINDS.includes(kind)) return null;
  return { kind, value: arg.slice(colon + 1) };
}

export async function runStep(page: Page, { kind, value }: Step) {
  if (kind === "click") await page.locator(value).first().click();
  else if (kind === "hover") await page.locator(value).first().hover();
  else if (kind === "type") await page.keyboard.type(value, { delay: 60 });
  else if (kind === "press") await page.keyboard.press(value);
  else await page.waitForTimeout(Number(value));
}

/** The newest WebKit Playwright installed, run through its own launcher script. */
function findWebKit() {
  const root = join(homedir(), ".cache", "ms-playwright");
  const builds = existsSync(root) ? readdirSync(root).filter((d) => /^webkit-\d+$/.test(d)) : [];
  builds.sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  if (!builds.length) throw new Error("No WebKit under ~/.cache/ms-playwright (CLAUDE.local.md).");
  return join(root, builds[0]!, "pw_run.sh");
}

export type Launched = { browser: Browser; context: BrowserContext; page: Page };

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
  let context: BrowserContext;
  if (engine === "webkit") {
    // The libraries WebKit needs are unpacked in the home folder, not installed.
    process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "1";
    browser = await webkit.launch({ executablePath: findWebKit() });
    context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: density,
      ...media,
    });
  } else {
    browser = await chromium.launch({
      executablePath: findChromium(),
      args:
        density > 1
          ? [`--force-device-scale-factor=${density}`, `--window-size=${width},${height}`]
          : [],
    });
    context = await browser.newContext({
      viewport: density > 1 ? null : { width, height },
      ...media,
    });
  }
  return { browser, context, page: await context.newPage() };
}

/** Opens a page of the dev server, with a clear error when there is none. */
export async function open(page: Page, path: string) {
  const response = await page.goto(BASE + path).catch((e: Error) => {
    throw new Error(`No dev server answers at ${BASE} (${e.message.split("\n")[0]}).`);
  });
  if (!response?.ok()) throw new Error(`${BASE + path} answered ${response?.status()}.`);
}
