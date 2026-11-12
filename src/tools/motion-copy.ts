// The motion inspector's copy, for an agent: records a take of a scripted
// interaction on a page that has the inspector, and prints the text ⇧C would put
// on the clipboard (src/dev/motion-inspector/README.md, "The copy"). The browser
// checks cover the test page only; this shows the copy of a real component, the
// text Ronny pastes. Read it before handing a change to the copy over to him.
//
//   npm run motion:copy -- /preview click:input type:bolt
//   npm run motion:copy -- /preview click:input type:bolt --trim=200-900 --detail=detailed
//   npm run motion:copy -- /preview click:input type:b press:Enter wait:600 --at=900 --filter=all
//   npm run motion:copy -- /preview                     (no steps: a page-load take, ⇧L)
//
// Steps run in order inside one take, each `kind:value`:
//   click:<selector>  hover:<selector>  type:<text>  press:<key>  wait:<ms>
// A selector is CSS, and the first match is used; a key is Playwright's name for it
// (Enter, Escape, Shift+KeyA). Quote a step that has spaces: 'type:lightning bolt'.
//
// Options:
//   --detail=brief|moderate|detailed|granular   the detail level (the page's own: Moderate)
//   --filter=involved|active|all   which animations the interaction didn't start are
//                       listed, as ⇧F cycles: none; script-driven ones and finite ones
//                       running at the playhead (never a loop); or all, loops included
//                       (the page's own: involved)
//   --trim=<in>-<out>   trim the take to these ms before copying, as the handles do
//   --at=<ms>           move the playhead there before copying
//   --settle=<ms>       how long the take runs on after the last step (800; 1500 for
//                       a page-load take)
//   --reduced-motion    the page sees prefers-reduced-motion: reduce
//   --engine=chromium|webkit   WebKit is Playwright's Linux build (CLAUDE.local.md)
//   --density=1|2|3     device pixels per CSS pixel; the default is 2, a Retina
//                       screen like Ronny's Mac
//
// It uses the dev server on 127.0.0.1:3000 (start one first; MOTION_CHECK_URL points
// elsewhere), launched as motion:frames is (src/tools/browser.ts). It has no
// annotations: those need a person's click, or the check script's own steps.

import { motionInspector } from "../dev/motion-inspector/playwright";
import {
  AMBIENT_FILTERS,
  DETAIL_LEVELS,
  type AmbientFilter,
  type DetailLevel,
} from "../dev/motion-inspector/types";
import { launch, open, parseStep, runStep, type Engine, type Step } from "./browser";

export type CopyOptions = {
  path: string;
  steps: Step[];
  at: number | null;
  filter: AmbientFilter | null;
  reducedMotion: boolean;
  engine: Engine;
  detail: DetailLevel | null;
  trim: { in: number; out: number } | null;
  settle: number | null;
  density: number;
};

const USAGE =
  "Usage: npm run motion:copy -- <path> [click:|hover:|type:|press:|wait:<value> ...] [--detail=brief|moderate|detailed|granular] [--filter=involved|active|all] [--trim=in-out] [--at=ms] [--settle=ms] [--reduced-motion] [--engine=chromium|webkit] [--density=1|2|3]";

/** The options a command line asks for, or a message saying what's wrong with it. */
export function parseCopy(argv: string[]): CopyOptions | string {
  const [path, ...rest] = argv;
  if (!path?.startsWith("/")) return "The first argument is the page's path, such as /preview.";
  const o: CopyOptions = {
    path,
    steps: [],
    at: null,
    filter: null,
    reducedMotion: false,
    engine: "chromium",
    detail: null,
    trim: null,
    settle: null,
    density: 2,
  };
  const ms = /^\d+$/;
  for (const arg of rest) {
    const option = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    if (!option) {
      const step = parseStep(arg);
      if (!step) return `Not a step (a wait takes whole ms) or an option: ${arg}`;
      o.steps.push(step);
      continue;
    }
    const [, name, value = ""] = option;
    if (name === "trim") {
      const [, from, to] = /^(\d+)-(\d+)$/.exec(value) ?? [];
      if (!from || Number(from) >= Number(to))
        return "--trim takes two times in ms, the first earlier, such as --trim=200-900.";
      o.trim = { in: Number(from), out: Number(to) };
    } else if (name === "at" && ms.test(value)) o.at = Number(value);
    else if (name === "settle" && ms.test(value)) o.settle = Number(value);
    else if (name === "filter" && AMBIENT_FILTERS.includes(value as AmbientFilter))
      o.filter = value as AmbientFilter;
    else if (name === "detail" && DETAIL_LEVELS.includes(value as DetailLevel))
      o.detail = value as DetailLevel;
    else if (name === "engine" && (value === "chromium" || value === "webkit")) o.engine = value;
    else if (name === "reduced-motion" && arg === "--reduced-motion") o.reducedMotion = true;
    else if (name === "density" && ["1", "2", "3"].includes(value)) o.density = Number(value);
    else return `Not an option, or not a value it takes: ${arg}`;
  }
  return o;
}

async function main() {
  const o = parseCopy(process.argv.slice(2));
  if (typeof o === "string") {
    console.error(`${o}\n${USAGE}`);
    process.exit(2);
  }
  let browser: Awaited<ReturnType<typeof launch>>["browser"] | undefined;
  try {
    const launched = await launch({
      engine: o.engine,
      density: o.density,
      reducedMotion: o.reducedMotion,
    });
    browser = launched.browser;
    const page = launched.page;
    await open(page, o.path);
    const mi = motionInspector(page);
    await mi.ready().catch(() => {
      throw new Error(`${o.path} has no motion inspector (README.md, "Which pages").`);
    });
    await page.waitForTimeout(1500); // let the bar and Agentation mount
    if (o.steps.length === 0) await mi.pageLoadTake({ settleMs: o.settle ?? 1500 });
    else
      await mi.record(
        async () => {
          for (const step of o.steps) await runStep(page, step);
        },
        { settleMs: o.settle ?? 800 },
      );
    if (o.trim) await mi.trim(o.trim);
    if (o.at !== null) await mi.seek(o.at);
    console.log(
      await mi.export({
        ...(o.detail && { detail: o.detail }),
        ...(o.filter && { filter: o.filter }),
      }),
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    await browser?.close();
  }
}

if (process.argv[1]?.endsWith("motion-copy.ts")) await main();
