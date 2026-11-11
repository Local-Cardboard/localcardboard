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
// The checks are in named sections, one file each in motion-checks/sections/
// (`section("touch", …)` in touch.mjs). A new section is a new file there: the
// run picks up every file in the folder. Every section starts from a fresh load
// of the test page, in a full run too, so a section that passes alone passes in
// a full run. MOTION_CHECK_ONLY=touch,zoom runs just those sections, in seconds.
// Use it while working on one part, then run the whole thing once before
// committing; the run ends by printing how long it took. A section that throws
// is a failed check that names the section and the last check it reached, and
// the run goes on; one that hangs ends the run.
//
// The code must hold still for the run. A run that ends on a different commit,
// or with different uncommitted changes under src/, fails with "the code
// changed during the run": the dev server served some checks one version and
// some another. Merge and edit after it finishes.
//
// A check that fails now and then: MOTION_CHECK_REPEAT=20 runs everything asked
// for that many times and prints how often each check failed, with its last
// failure text. Pair it with MOTION_CHECK_ONLY.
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

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { BASE, DENSITY, IS_RUN, REPEAT, SERIAL, TEST_PAGE, VERBOSE } from "./motion-checks/env.mjs";

// The code as it stands: the commit, and the uncommitted changes under src/.
function codeState() {
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  try {
    // New files show in no diff, so each counts by its size and the time it was last written.
    const added = git("ls-files", "--others", "--exclude-standard", "--", "src")
      .split("\n")
      .filter(Boolean)
      .map((path) => {
        const { size, mtimeMs } = statSync(path);
        return `${path} ${size} ${mtimeMs}`;
      });
    const changes = git("diff", "HEAD", "--", "src") + added.join("\n");
    const hash = createHash("sha1").update(changes).digest("hex").slice(0, 8);
    return `${git("rev-parse", "--short", "HEAD").trim()}+${hash}`;
  } catch {
    return null; // no git here: nothing to compare
  }
}
const startedAt = Date.now();
const codeAtStart = IS_RUN ? null : codeState();
// Ends the whole run: says how long it took, and fails it if the code moved under it.
function finish(code) {
  if (IS_RUN) process.exit(code);
  const codeAtEnd = codeState();
  if (codeAtEnd !== codeAtStart) {
    console.log(
      `FAIL the code changed during the run  — ${codeAtStart} → ${codeAtEnd} (commit+changes under src/): run it again and leave the folder alone until it ends`,
    );
    code = 1;
  }
  const s = Math.round((Date.now() - startedAt) / 1000);
  console.log(`Took ${Math.floor(s / 60)}m ${s % 60}s.`);
  process.exit(code);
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
  finish(codes.some((code) => code !== 0) ? 1 : 0);
}

// A run: the browser and helpers, then every section file in the folder.
const { browser, check, errors, page, results, sections } =
  await import("./motion-checks/harness.mjs");
const sectionsFolder = new URL("./motion-checks/sections/", import.meta.url);
for (const file of readdirSync(sectionsFolder).sort())
  if (file.endsWith(".mjs")) await import(new URL(file, sectionsFolder).href);

const ONLY = process.env.MOTION_CHECK_ONLY?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// The slowest section, "bar", takes about 40s.
const SECTION_LIMIT_MS = 90_000;

// A fresh load of the test page, with nothing kept from the section before.
async function freshPage() {
  await page.goto(TEST_PAGE);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector("[data-motion-inspector]", { state: "attached" });
  await page.waitForTimeout(1500); // let Agentation mount and the 1s patch check run
}

// Runs the sections, each from a fresh page. A section that throws is a failed check
// naming it and the last check it reached; one that outlasts SECTION_LIMIT_MS is too,
// and ends the run, since it is still running on the page.
async function runSections() {
  const names = sections.map((s) => s.name);
  const unknown = (ONLY ?? []).filter((n) => !names.includes(n));
  if (unknown.length)
    throw new Error(`No section ${unknown.join(", ")}. Sections: ${names.join(", ")}.`);
  for (const s of sections) {
    if (ONLY && !ONLY.includes(s.name)) continue;
    const started = Date.now();
    let timer;
    const problem = await Promise.race([
      freshPage()
        .then(s.run)
        .then(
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
      if (problem.startsWith("still running")) return;
    }
  }
}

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
finish(failed.length ? 1 : 0);
