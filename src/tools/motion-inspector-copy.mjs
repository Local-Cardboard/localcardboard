// The motion inspector's copy, for an agent: records a take of a scripted
// interaction on a page that has the inspector, and prints the text ⇧C would put
// on the clipboard (src/dev/motion-inspector/README.md, "The copy"). The browser
// checks cover the test page only; this shows the copy of a real component, the
// text Ronny pastes. Read it before handing a change to the copy over to him.
//
//   npm run motion:copy -- /preview click:input type:bolt
//   npm run motion:copy -- /preview click:input type:bolt --trim=200-900 --detail=detailed
//   npm run motion:copy -- /preview                     (no steps: a page-load take, ⇧L)
//
// Steps run in order inside one take, each `kind:value`:
//   click:<selector>  hover:<selector>  type:<text>  press:<key>  wait:<ms>
// A selector is CSS, and the first match is used; a key is Playwright's name for it
// (Enter, Escape, Shift+KeyA). Quote a step that has spaces: 'type:lightning bolt'.
//
// Options:
//   --detail=brief|moderate|detailed|granular   the detail level (the page's own: Moderate)
//   --trim=<in>-<out>   trim the take to these ms before copying, as the handles do
//   --at=<ms>           move the playhead there before copying
//   --settle=<ms>       how long the take runs on after the last step (800)
//   --density=1         a plain screen; the default is 2, a Retina screen like Ronny's Mac
//
// It uses the dev server on 127.0.0.1:3000 (start one first; MOTION_CHECK_URL points
// elsewhere) and the Chromium the browser checks use (CHROMIUM_PATH). It has no
// annotations: those need a person's click, or the check script's own steps.

import { chromium } from "playwright-core";
import { motionInspector } from "../dev/motion-inspector/playwright.ts";
import { findChromium } from "./chromium.mjs";

const BASE = process.env.MOTION_CHECK_URL ?? "http://127.0.0.1:3000";
const STEP_KINDS = ["click", "hover", "type", "press", "wait"];

function usage(problem) {
  console.error(
    `${problem}\nUsage: npm run motion:copy -- <path> [${STEP_KINDS.join("|")}:<value> ...] [--detail=] [--trim=in-out] [--at=ms] [--settle=ms] [--density=1|2]`,
  );
  process.exit(2);
}

const [path, ...rest] = process.argv.slice(2);
if (!path?.startsWith("/")) usage("The first argument is the page's path, such as /preview.");
const options = {};
const steps = [];
for (const arg of rest) {
  const option = /^--(detail|trim|at|settle|density)=(.+)$/.exec(arg);
  if (option) {
    options[option[1]] = option[2];
    continue;
  }
  const colon = arg.indexOf(":");
  const kind = arg.slice(0, colon);
  if (colon < 1 || !STEP_KINDS.includes(kind)) usage(`Not a step or an option: ${arg}`);
  steps.push({ kind, value: arg.slice(colon + 1) });
}
const density = Number(options.density ?? 2);
const trim = options.trim ? /^(\d+)-(\d+)$/.exec(options.trim) : null;
if (options.trim && !trim) usage("--trim takes two times in ms, such as --trim=200-900.");

const browser = await chromium.launch({
  executablePath: findChromium(),
  // The browser's own scale factor, as in the browser checks: an emulated one
  // doesn't show what a Retina screen reports.
  args: density > 1 ? [`--force-device-scale-factor=${density}`, "--window-size=1200,900"] : [],
});
try {
  const context = await browser.newContext({
    viewport: density > 1 ? null : { width: 1200, height: 900 },
  });
  const page = await context.newPage();
  const response = await page.goto(BASE + path).catch((e) => {
    throw new Error(`No dev server answers at ${BASE} (${e.message.split("\n")[0]}).`);
  });
  if (!response?.ok()) throw new Error(`${BASE + path} answered ${response?.status()}.`);
  const mi = motionInspector(page);
  await mi.ready().catch(() => {
    throw new Error(`${path} has no motion inspector (README.md, "Which pages").`);
  });
  await page.waitForTimeout(1500); // let the bar and Agentation mount

  const settleMs = Number(options.settle ?? 800);
  if (steps.length === 0) await mi.pageLoadTake({ settleMs: Number(options.settle ?? 1500) });
  else
    await mi.record(
      async () => {
        for (const { kind, value } of steps) {
          if (kind === "click") await page.locator(value).first().click();
          else if (kind === "hover") await page.locator(value).first().hover();
          else if (kind === "type") await page.keyboard.type(value, { delay: 60 });
          else if (kind === "press") await page.keyboard.press(value);
          else await page.waitForTimeout(Number(value));
        }
      },
      { settleMs },
    );
  if (trim) await mi.trim({ in: Number(trim[1]), out: Number(trim[2]) });
  if (options.at) await mi.seek(Number(options.at));
  console.log(await mi.export(options.detail ? { detail: options.detail } : {}));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
