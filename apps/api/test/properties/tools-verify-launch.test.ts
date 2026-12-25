import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { migrationStatus } from "@/tools/migration-status";
import { hasRealPostgres } from "../db";
import { onLinux } from "../linux-only";
import { copyVerificationTools } from "../verify-checkout";
import { dropDatabase } from "../worker-databases";
import { runs } from "./runs";
import {
  type Copy,
  each,
  SLOW,
  numbered,
  type Stop,
  together,
  TURKISH_TR,
  verifier,
} from "./tools-verify-copy";

const linux = onLinux("properties/tools-verify-launch.test.ts", "lcb-verify.sh");
const BUSY = 'source database "localcardboard" is being accessed by other users';
const UNFINISHED = "didn't finish: run 'cleanup', then 'launch'";
const FILLS = ["import:scryfall", "import:prices", "import:tags", "dev-stock"];

let tool: ReturnType<typeof verifier>;

beforeAll(() => {
  tool = verifier({ tr: TURKISH_TR });
});

afterAll(() => {
  tool.cleanup();
});

const npmSteps = (copy: Copy) =>
  copy.steps().flatMap((step) => (step.startsWith("npm ") ? [step.split(" ")[3]!] : []));
const refuse = (copy: Copy, times: number, text = BUSY) => {
  for (let nth = 1; nth <= times; nth++) {
    copy.write(`create from localcardboard ${nth}`, `ERROR:  ${text}\n`);
  }
};

describe.runIf(linux)("lcb-verify launch's copy of the card database", SLOW, () => {
  // One refusal used to start the slow dump (#718), any refusal counted as a busy source
  // (#730), and the dump itself stopped at rows only an extension's owner may write (#706).
  it("tries a busy source four times, then dumps it, and stops at once on any other error", async () => {
    const refusal = fc.oneof(
      fc.constantFrom(
        "permission denied to create database",
        "could not extend file: No space left on device",
        'template database "localcardboard" does not exist',
        'database "lcb_verify_x" already exists',
      ),
      fc.string({ minLength: 1, maxLength: 30 }).map((text) => `odd ${text}`),
    );
    const session = fc.tuple(fc.integer({ min: 2, max: 99_999 }), fc.constantFrom("", "psql"));
    await fc.assert(
      together(
        fc.tuple(fc.nat(6), fc.option(refusal), fc.array(session, { maxLength: 3 })),
        async ([busy, error, sessions]) => {
          const copy = tool.copy();
          refuse(copy, busy);
          if (error) copy.write(`create from localcardboard ${busy + 1}`, `ERROR:  ${error}\n`);
          copy.write("sessions", sessions.map(([pid, app]) => `${pid}|since|${app}\n`).join(""));
          const launch = await copy.start(["launch"]);

          const steps = copy.steps();
          const dumps = busy >= 4;
          const tries = steps.filter((step) => step === "create from localcardboard").length;
          expect(tries).toBe(Math.min(busy + 1, 4));
          expect(steps.filter((step) => step === "dump")).toHaveLength(dumps ? 1 : 0);
          if (dumps) {
            const flags = copy.read("dump")!.split(/\s/);
            expect(flags).toContain("--no-comments");
            expect(flags).toContain("--exclude-table-data=public.spatial_ref_sys");
            for (const [pid] of sessions) expect(launch.stdout).toContain(`  pid ${pid}  `);
          }
          const copied = dumps || !error;
          expect(launch.code, launch.stderr).toBe(copied ? 0 : 1);
          expect(copy.database()).toBe(copied ? "7:8:9" : undefined);
          if (!copied) {
            expect(launch.stderr).toContain(error);
            // Nothing was made, so the next launch may ask another server.
            expect(copy.savedState()).toBe("");
            expect(launch.stdout).not.toContain("is in use");
            expect(npmSteps(copy)).toEqual([]);
          }
        },
      ),
      {
        ...runs(3),
        examples: [
          [
            [
              [0, "permission denied to create database", []],
              [1, null, []],
              [3, "could not extend file: No space left on device", []],
              [4, null, [[12, "psql"]]],
            ],
          ],
        ],
      },
    );
  });

  // The dev site is always connected to the card database, so every launch waited for it and
  // then dumped it, about a minute each time.
  it("is made from the copy a dump kept, until the card database changes", async () => {
    const copy = tool.copy();
    refuse(copy, 8);
    const launch = async (env?: Record<string, string>) => {
      copy.clearSteps();
      const result = await copy.start(["launch"], env);
      expect(result.code, result.stderr).toBe(0);
      const steps = copy.steps();
      expect((await copy.start(["cleanup"])).code).toBe(0);
      return steps.filter((step) => /^(create from|dump|keep)/.test(step));
    };
    const tries = Array.from({ length: 4 }, () => "create from localcardboard");
    const dumped = [...tries, "dump", "keep"];
    const kept = [expect.stringMatching(/^create from lcb_verify_kept_[0-9a-f]{16}$/)];

    // The stand-in counts tries since the steps were last cleared, so each launch is refused.
    const dumps = (steps: string[]) => steps.filter((step) => step !== "create from template1");
    expect(dumps(await launch())).toEqual(dumped);
    expect(await launch()).toEqual(kept);
    expect(await launch()).toEqual(kept);
    copy.write("version", "1 2 3 5\n");
    expect(dumps(await launch())).toEqual(dumped);
    expect(await launch()).toEqual(kept);
    // Without clones, a kept copy would cost the disk another whole database.
    copy.write("version", "1 2 3 6\n");
    expect(dumps(await launch({ CAN_CLONE: "f" }))).toEqual([...tries, "dump"]);
  });

  it("is still made when the copy for the next launch can't be", async () => {
    const copy = tool.copy();
    refuse(copy, 4);
    const stop: Stop = { step: "keep", nth: 1, how: "fail" };
    const launch = await copy.start(["launch"], { STOP_CODE: "1", STOP_TEXT: "disk full" }, stop);
    expect(launch.code, launch.stderr).toBe(0);
    expect(launch.stdout).toContain("couldn't keep a copy for the next launch");
    expect(copy.read("kept")).toBeUndefined();
  });

  // Two checkouts with different LCB_VERIFY_HOME folders share KEPT_DB on Postgres, so a lock
  // inside $VERIFY_HOME let one drop KEPT_DB after the other accepted it.
  it("shares the source copy lock across different LCB_VERIFY_HOME folders", async () => {
    const held = verifier({
      pg_dump: `#!/bin/sh
step=dump
. "$FAKE_BIN/step"
echo "$*" >"$FAKE_PG/dump"
echo started >"$FAKE_PG/dump.started"
while [ ! -f "$FAKE_PG/dump.release" ]; do /bin/sleep 0.02; done
echo "SELECT 1;"
stop_at after
`,
    });
    const cluster = `${process.pid}${Date.now()}`;
    const keptDb = `lcb_verify_kept_${createHash("sha256").update("localcardboard").digest("hex").slice(0, 16)}`;
    const lockFile = join(
      `/tmp/localcardboard-verify-locks-${process.getuid!()}`,
      `${cluster}-${keptDb}.lock`,
    );
    try {
      const first = held.copy(join(held.root, "home-a"));
      const second = held.copy(join(held.root, "home-b"));
      // Unset LCB_VERIFY_LOCKS to exercise the real shared /tmp lock directory.
      const sharedEnv = { LCB_VERIFY_LOCKS: "", FAKE_CLUSTER: cluster };
      const firstRun = first.start(["launch"], { ...sharedEnv, FAKE_HELD: "t" });
      for (let i = 0; i < 200 && !existsSync(join(first.pg, "dump.started")); i++) {
        await delay(20);
      }
      expect(existsSync(join(first.pg, "dump.started"))).toBe(true);

      const secondRun = second.start(["launch"], sharedEnv);
      for (let i = 0; i < 100 && !second.steps().includes("look for localcardboard"); i++) {
        await delay(20);
      }
      await delay(100);
      // Still blocked in lock_source: must not inspect source_version until first releases.
      expect(second.steps()).not.toContain("source version");

      writeFileSync(join(first.pg, "dump.release"), "go\n");
      const [a, b] = await Promise.all([firstRun, secondRun]);
      expect(a.code, a.stderr).toBe(0);
      expect(b.code, b.stderr).toBe(0);
      expect(b.stdout).toContain("waiting for another launch to finish copying localcardboard");
      expect(second.steps()).toContain("source version");
    } finally {
      rmSync(lockFile, { force: true });
      held.cleanup();
    }
  });

  it("falls back to the source when a kept copy vanishes before it is cloned", async () => {
    const keptDb = `lcb_verify_kept_${createHash("sha256").update("localcardboard").digest("hex").slice(0, 16)}`;
    for (const held of ["f", "t"] as const) {
      const copy = tool.copy();
      copy.write("kept", "1 2 3 4\n");
      copy.write(
        `create from ${keptDb} 1`,
        `ERROR:  template database "${keptDb}" does not exist\n`,
      );
      const launch = await copy.start(["launch"], { FAKE_HELD: held });
      expect(launch.code, launch.stderr).toBe(0);
      const steps = copy.steps();
      expect(steps).toContain(`create from ${keptDb}`);
      expect(steps).toContain(held === "t" ? "dump" : "create from localcardboard");
      expect(copy.database()).toBe("7:8:9");
    }
  });

  it("skips retrying the source when a long-lived session already holds it", async () => {
    const copy = tool.copy();
    const first = await copy.start(["launch"], { FAKE_HELD: "t" });
    expect(first.code, first.stderr).toBe(0);
    expect(copy.steps().filter((step) => step === "create from localcardboard")).toEqual([]);
    expect(copy.steps()).toContain("dump");
    expect(copy.steps()).toContain("keep");
    expect((await copy.start(["cleanup"])).code).toBe(0);

    copy.clearSteps();
    const second = await copy.start(["launch"], { FAKE_HELD: "t" });
    expect(second.code, second.stderr).toBe(0);
    expect(copy.steps().filter((step) => /^(create from|dump|keep)/.test(step))).toEqual([
      expect.stringMatching(/^create from lcb_verify_kept_[0-9a-f]{16}$/),
    ]);
  });

  const WAYS = {
    clone: { args: ["launch"], busy: 0 },
    dump: { args: ["launch"], busy: 4 },
    empty: { args: ["launch", "--empty"], busy: 0 },
  };
  // A half-made copy was kept as ready by the next launch (#706, #730), and doctor sent the
  // agent back to launch, which refused it (LCB-132). A kill between Postgres making the
  // database and the script saving its ID left a copy that cleanup refused too.
  it("is never kept as ready when launch stopped at any step before it was whole, and cleanup then launch recovers", async () => {
    const stops: { way: keyof typeof WAYS; stop: Stop }[] = [];
    await each(Object.keys(WAYS) as (keyof typeof WAYS)[], async (way) => {
      const copy = tool.copy();
      refuse(copy, WAYS[way].busy);
      expect((await copy.start(WAYS[way].args)).code).toBe(0);
      const steps = numbered(copy.steps());
      const whole = steps.findIndex(({ step }) => step === "comment");
      const made = steps.findLastIndex(({ step }) => step.startsWith("create from"));
      expect(whole).toBeGreaterThan(made);
      for (const [i, step] of steps.slice(0, whole + 1).entries()) {
        // The shell reads a refused try and goes on, which the law above covers.
        const create = step.step.startsWith("create");
        const how = create ? ["before", "after"] : ["fail", "before", "after"];
        for (const one of how as Stop["how"][]) {
          const refused = create && i < made && one === "after";
          if (!refused) stops.push({ way, stop: { ...step, how: one } });
        }
      }
    });
    expect(stops.length).toBeGreaterThan(18);

    await each(stops, async ({ way, stop }) => {
      const label = JSON.stringify({ way, stop });
      const copy = tool.copy();
      refuse(copy, WAYS[way].busy);
      const cut = await copy.start(WAYS[way].args, { STOP_CODE: "1", STOP_TEXT: "cut" }, stop);
      expect(cut.code, label).not.toBe(0);
      // A dump that fails, unlike one that is killed, still lets launch drop the copy.
      if (stop.step === "dump" && stop.how === "fail") expect(copy.database()).toBeUndefined();
      const left = copy.database() !== undefined;
      copy.clearSteps();

      const doctor = await copy.start(["doctor"]);
      expect(doctor.code, label).toBe(1);
      expect(doctor.stdout + doctor.stderr).toContain(left ? UNFINISHED : "MISSING");
      if (left) {
        const again = await copy.start(WAYS[way].args);
        expect(again.code, label).toBe(1);
        expect(again.stderr).toContain(UNFINISHED);
        expect(npmSteps(copy)).toEqual([]);
      }
      await recovers(copy, WAYS[way].args, label);
    });
  });

  /** Cleanup removes all of a run, and launch then makes a whole copy. */
  async function recovers(copy: Copy, launch: string[], label: string) {
    const cleanup = await copy.start(["cleanup"]);
    expect(cleanup.code, label + cleanup.stderr).toBe(0);
    expect({ database: copy.database(), state: copy.savedState() }, label).toEqual({});
    copy.clearSteps();
    const again = await copy.start(launch);
    expect(again.code, label + again.stderr).toBe(0);
    expect((await copy.start(["doctor"])).code, label).toBe(0);
  }

  // A kill right after Postgres dropped the copy left a record of it that no command accepted.
  it("is cleaned up by a second cleanup when the first stopped at any step", async () => {
    const whole = tool.copy();
    whole.launched();
    expect((await whole.start(["cleanup"])).code).toBe(0);
    const stops = numbered(whole.steps()).flatMap((step) =>
      (["fail", "before", "after"] as const).map((how) => ({ ...step, how })),
    );
    expect(stops.map(({ step }) => step)).toContain("drop");
    await each(stops, async (stop) => {
      const label = JSON.stringify(stop);
      const copy = tool.copy();
      copy.launched();
      const cut = await copy.start(["cleanup"], { STOP_CODE: "1", STOP_TEXT: "cut" }, stop);
      expect(cut.code, label).not.toBe(0);
      if (copy.database() === undefined) {
        const [doctor, launch] = [await copy.start(["doctor"]), await copy.start(["launch"])];
        expect(doctor.stdout, label).toContain("(run 'cleanup', then 'launch')");
        expect(launch.stderr, label).toContain("run 'cleanup', then 'launch'");
      }
      await recovers(copy, ["launch"], label);
    });
  });

  it("is left alone while Postgres is still making it for a launch that was stopped", async () => {
    await each([["cleanup"], ["launch"], ["doctor"]], async (args) => {
      const copy = tool.copy();
      copy.launched();
      rmSync(join(copy.pg, "copy"));
      const state = copy.savedState();
      const result = await copy.start(args, { SERVER: "busy" });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Postgres is still making");
      expect(copy.savedState()).toBe(state);
    });
  });

  // Cleanup removed the record of a copy that Postgres finished between its two questions, so
  // no command accepted that copy again.
  it("is dropped by cleanup when Postgres finishes it while cleanup asks", async () => {
    const copy = tool.copy();
    copy.launched();
    rmSync(join(copy.pg, "copy"));
    const cleanup = await copy.start(["cleanup"], { FINISH: "1" });
    expect(cleanup.code, cleanup.stderr).toBe(0);
    expect({ database: copy.database(), state: copy.savedState() }).toEqual({});
  });

  // The second launch wrote its own ID over the first one's, and then no command accepted
  // the copy.
  it("is made once by two launches at the same time", async () => {
    const copy = tool.copy();
    const both = await Promise.all([copy.start(["launch"]), copy.start(["launch"])]);
    expect(both.map(({ code }) => code)).toEqual([0, 0]);
    expect(copy.steps().filter((step) => step.startsWith("create"))).toHaveLength(1);
  });
});

describe.runIf(linux)("lcb-verify and an error from Postgres", SLOW, () => {
  // A refused question read as "no such database", "not empty" or "?" (#730, #740), so
  // cleanup and doctor passed and launch skipped filling the copy.
  it("stops every command at whichever question failed, and shows the error", async () => {
    const fresh = () => tool.copy();
    const ready = () => {
      const copy = tool.copy();
      copy.launched();
      return copy;
    };
    const behind = () => {
      const copy = ready();
      copy.write("ledger", "");
      return copy;
    };
    const commands: { args: string[]; from: () => Copy }[] = [
      { args: ["launch"], from: fresh },
      { args: ["launch", "--empty"], from: fresh },
      { args: ["doctor"], from: ready },
      { args: ["doctor"], from: behind },
      { args: ["cleanup"], from: ready },
    ];
    const cases: { args: string[]; from: () => Copy; stop: Stop; before: string[] }[] = [];
    await each(commands, async ({ args, from }) => {
      const copy = from();
      const { code } = await copy.start(args);
      expect(code).toBe(from === behind ? 1 : 0);
      const steps = copy.steps();
      for (const [i, step] of numbered(steps).entries()) {
        if (step.step.startsWith("npm")) continue;
        // After a refused CREATE DATABASE, launch asks whether it left a database.
        const asked = step.step.startsWith("create") ? ["identity"] : [];
        cases.push({
          args,
          from,
          stop: { ...step, how: "fail" },
          before: [...steps.slice(0, i + 1), ...asked],
        });
      }
    });
    expect(cases.length).toBeGreaterThan(40);
    const texts = fc.sample(fc.string({ minLength: 1, maxLength: 20 }), cases.length);
    await each([...cases.entries()], async ([i, { args, from, stop, before }]) => {
      const label = `${args.join(" ")} at ${JSON.stringify(stop)}`;
      const error = `psql: error: ${texts[i]!}.`;
      const copy = from();
      const database = copy.database();
      const env = { STOP_CODE: String([1, 2, 3, 127][i % 4]), STOP_TEXT: error };
      const result = await copy.start(args, env, stop);
      expect(result.code, label).toBeGreaterThan(0);
      expect(result.stderr, label).toContain(error);
      expect(result.stdout, label).not.toMatch(/MISSING|\?/);
      expect(copy.steps(), label).toEqual(before);
      if (database) expect(copy.database(), label).toBe(database);
    });
  });

  // Every row count here decides which steps run. An empty copy once passed doctor (#706).
  it("fills a copy exactly when its count reads zero, and passes only one with printings", async () => {
    const counts = ["0", "104223"];
    const cases = ["clone", "empty", "fresh"].flatMap((mode) =>
      counts.flatMap((shops) => counts.map((printings) => ({ mode, shops, printings }))),
    );
    await each(cases, async ({ mode, shops, printings }) => {
      const label = JSON.stringify({ mode, shops, printings });
      const copy = tool.copy();
      copy.write("count shop", `${shops}\n`);
      copy.write("count card_printing", `${printings}\n`);
      const launch = await copy.start(["launch", ...(mode === "clone" ? [] : [`--${mode}`])]);
      const fills = mode === "fresh" && printings === "0";
      expect(npmSteps(copy), label).toEqual([
        "db:migrate",
        ...(mode !== "clone" && shops === "0" ? ["import:shops"] : []),
        ...(fills ? FILLS : []),
      ]);
      const nothing = mode === "clone" && printings === "0";
      expect(launch.code, label).toBe(nothing ? 1 : 0);
      expect(launch.stdout.includes("NO PRINTINGS: nothing to search"), label).toBe(nothing);
      const count = fills ? "9" : printings;
      expect(launch.stdout).toContain(`rows       printings ${count} shops `);

      if (mode === "fresh") {
        copy.write("count card_printing", "0\n");
        const doctor = await copy.start(["doctor"]);
        expect(doctor.code, label).toBe(1);
        expect(doctor.stdout).toContain("NO PRINTINGS");
      }
    });
  });
});

describe.runIf(linux)("lcb-verify launch --fresh stopped while it fills the copy", SLOW, () => {
  // Once cards were in, the next launch skipped the prices, tags and stock that hadn't been
  // loaded, and doctor passed the copy.
  it("goes on from the step that stopped, and doctor refuses the copy until then", async () => {
    const stops = FILLS.flatMap((script, at) =>
      (["fail", "before", "after"] as const).map((how) => ({ script, at, how })),
    );
    await each(stops, async ({ script, at, how }) => {
      const label = `${how} at ${script}`;
      const copy = tool.copy();
      copy.write("count card_printing", "0\n");
      const stop = { step: `npm run -s ${script}`, nth: 1, how };
      const cut = await copy.start(["launch", "--fresh"], { STOP_CODE: "1" }, stop);
      expect(cut.code, label).not.toBe(0);
      const doctor = await copy.start(["doctor"]);
      expect(doctor.code, label).toBe(1);
      const left = FILLS.slice(at).join(" ");
      expect(doctor.stdout, label).toContain(`still to run: ${left} (`);

      copy.clearSteps();
      const again = await copy.start(["launch", "--fresh"]);
      expect(again.code, label + again.stderr).toBe(0);
      // The stand-in loads the cards before a kill after that step, so they are loaded twice.
      expect(npmSteps(copy), label).toEqual(["db:migrate", ...FILLS.slice(at)]);
      copy.clearSteps();
      expect((await copy.start(["launch", "--fresh"])).code, label).toBe(0);
      expect(npmSteps(copy), label).toEqual(["db:migrate"]);
    });
  });
});

describe.runIf(linux)("lcb-verify's record of the copy", SLOW, () => {
  // Between taking the old line out and adding the new one, a kill lost the copy's ID, so every
  // command refused it, or the steps still to run, so doctor passed a half-filled copy.
  it("survives a stop at any command that writes it", async () => {
    const trap = join(tool.root, "stop in set_state");
    writeFileSync(
      trap,
      `set -T
trap 'case " \${FUNCNAME[*]} " in *" set_state "*) step=record sh "$FAKE_BIN/step" ;; esac' DEBUG
`,
    );
    const start = (stop?: Stop) => {
      const copy = tool.copy();
      copy.write("count card_printing", "0\n");
      return { copy, launch: copy.start(["launch", "--fresh"], { BASH_ENV: trap }, stop) };
    };
    const { copy: whole, launch } = start();
    expect((await launch).code).toBe(0);
    const stops = numbered(whole.steps()).filter(({ step }) => step === "record");
    expect(stops.length).toBeGreaterThan(25);
    const all = ["db:migrate", ...FILLS];
    await each(stops, async (at) => {
      const label = `at command ${at.nth} of ${stops.length}`;
      const { copy, launch: cut } = start({ ...at, how: "before" });
      expect((await cut).code, label).toBeNull();
      const doctor = await copy.start(["doctor"]);
      if (doctor.code === 0) expect(npmSteps(copy), label).toEqual(all);

      const again = await copy.start(["launch", "--fresh"]);
      if (again.code === 0) expect([...new Set(npmSteps(copy))], label).toEqual(all);
      else expect(again.stderr, label).toContain("run 'cleanup', then 'launch'");
      const cleanup = await copy.start(["cleanup"]);
      expect(cleanup.code, label + cleanup.stderr).toBe(0);
      expect(copy.database(), label).toBeUndefined();
      expect(readdirSync(copy.run), label).toEqual(["evidence"]);
    });
  });
});

describe("lcb-verify's comparison of migrations", SLOW, () => {
  const files = readMigrationFiles({ migrationsFolder: "drizzle" }).map(({ name, hash }) => ({
    name,
    hash,
  }));
  type Entry = { name: string | null; hash: string };
  const other = files.at(-1)!;
  /** The checkout's list with nothing, or one entry, changed. */
  const change = fc
    .record({
      here: fc.subarray(files.slice(0, 6)),
      applied: fc.nat(6),
      at: fc.nat(5),
      kind: fc.constantFrom("none", "edited", "renamed", "swapped", "dropped", "added", "unnamed"),
    })
    .map(({ here, applied, at, kind }) => {
      const list: Entry[] = here.slice(0, applied);
      const i = at % Math.max(list.length, 1);
      const entry = list[i];
      if (kind === "added") list.splice(i, 0, other);
      else if (entry && kind === "edited") list[i] = { ...entry, hash: other.hash };
      else if (entry && kind === "renamed") list[i] = { ...entry, name: `${entry.name}-other` };
      else if (entry && kind === "unnamed") list[i] = { ...entry, name: null };
      else if (entry && kind === "dropped") list.splice(i, 1);
      else if (entry && kind === "swapped") list.push(...list.splice(i, 1));
      return { here, list };
    });

  // Equal counts passed a copy that had applied other SQL (LCB-321).
  it("passes only the same list, and calls only a list cut short stale", () => {
    fc.assert(
      fc.property(change, ({ here, list }) => {
        const tracked = new Set(here.map(({ name }) => `drizzle/${name}/migration.sql`));
        const { state, detail } = migrationStatus(list, tracked);
        const same = list.every(
          (entry, i) => entry.name === here[i]?.name && entry.hash === here[i].hash,
        );
        if (same && list.length === here.length) expect(state).toBe("OK");
        else if (same) {
          expect({ state, detail }).toEqual({
            state: "STALE",
            detail: `${here.length - list.length} to apply`,
          });
        } else expect(state).toMatch(/^(CHANGED|DIVERGED|AHEAD)$/);
      }),
      runs(120),
    );
  });

  // Doctor asked for tables that later migrations make, and printed Postgres's errors (#740).
  it.runIf(linux)(
    "lets doctor count what is there on a copy that is behind, and launch migrate only that",
    async () => {
      const folder = join(tool.checkout, "drizzle");
      const names = ["20260101000000_a", "20260102000000_b", "20260103000000_c"];
      for (const [i, name] of names.entries()) {
        mkdirSync(join(folder, name), { recursive: true });
        writeFileSync(join(folder, name, "migration.sql"), `CREATE TABLE t${i} ();\n`);
      }
      const lines = readMigrationFiles({ migrationsFolder: folder }).map(
        ({ name, hash }) => `${name} ${hash}`,
      );
      const tables = ["card_printing", "shop", "stock_line", "import_run"];
      try {
        await fc.assert(
          together(
            fc.tuple(
              fc.constantFrom(0, 1, 2, 3),
              fc.option(fc.subarray(tables), { freq: 6 }),
              fc.boolean(),
            ),
            async ([applied, some, edited]) => {
              const copy = tool.copy();
              copy.launched();
              const there = applied === 3 && !edited ? tables : (some ?? []);
              for (const table of tables) {
                if (!there.includes(table)) rmSync(join(copy.pg, `count ${table}`));
              }
              const list = lines.slice(0, applied);
              if (edited) list.splice(0, 1, `${names[0]} ${"0".repeat(64)}`);
              const ledger = list.map((line) => `${line}\n`).join("");
              copy.write("ledger", ledger);
              if (!list.length && some) rmSync(join(copy.pg, "ledger"));

              const doctor = await copy.start(["doctor"], { REAL_MIGRATIONS: "yes" });
              const all = !edited && applied === 3;
              expect(doctor.code, doctor.stderr).toBe(all ? 0 : 1);
              expect(doctor.stderr).not.toContain("does not exist");
              expect(doctor.stdout).toContain(`migrations ${list.length} applied of 3`);
              expect(doctor.stdout.includes(`STALE: ${3 - applied} to apply`)).toBe(
                !edited && !all,
              );
              const [printings, shops, stock] = tables.map((t) => (there.includes(t) ? "3" : "?"));
              expect(doctor.stdout).toContain(
                `rows       printings ${printings} shops ${shops} stock lines ${stock}`,
              );
              if (!edited) return;
              const launch = await copy.start(["launch"], { REAL_MIGRATIONS: "yes" });
              expect(launch.code).toBe(1);
              expect(npmSteps(copy)).toEqual([]);
            },
          ),
          runs(2),
        );
      } finally {
        rmSync(folder, { recursive: true });
      }
    },
  );
});

describe.runIf(linux)("lcb-verify's names for a checkout", SLOW, () => {
  const letter = fc.constantFrom(..."aZ9_-. é'ß");
  const folder = fc.oneof(
    fc.string({ unit: letter, minLength: 1, maxLength: 8 }),
    fc
      .tuple(fc.constantFrom(23, 24, 25, 36, 60, 200), fc.string({ unit: letter, maxLength: 3 }))
      .map(([length, end]) => "Long-Name".repeat(23).slice(0, length) + end),
  );
  const clean = (name: string) => (/^\.{1,2}$/.test(name) ? "dots" : name);
  /** Two checkouts that a name made of the folder alone, or cut short, would mix up. */
  const pair: fc.Arbitrary<readonly [string, string]> = folder.chain((raw) => {
    const name = clean(raw);
    return fc
      .constantFrom(
        [`/a/${name}`, `/b/${name}`],
        [`/a/${name}`, `/a/${name.toUpperCase()}x`],
        [`/a/${name}-1`, `/a/${name}-2`],
        [`/a/${name}.x`, `/a/${name}_x`],
        [`/a/${name}é`, `/a/${name}è`],
      )
      .map(([a, b]) => [a!, b!] as const);
  });
  const locale = fc.constantFrom("C", "C.UTF-8", "en_US.UTF-8", "tr_TR.UTF-8");

  // Two worktrees with one folder name shared a database, and one's cleanup dropped the
  // other's. A long name was cut by Postgres, so two met there as well (LCB-325).
  it("differ for every two paths, fit Postgres, and are the same in every locale", async () => {
    const home = join(tool.root, "names");
    const named = async (path: string, LC_ALL: string) => {
      const { stdout } = await tool.copy(home).start(["doctor"], { FAKE_REPO: path, LC_ALL });
      return {
        database: /^database {3}MISSING: (\S+) /m.exec(stdout)![1]!,
        run: /^run folder (.+)$/m.exec(stdout)![1]!,
      };
    };
    await fc.assert(
      together(fc.tuple(pair, locale, locale), async ([[a, b], one, two]) => {
        const [first, again, second] = await Promise.all([
          named(a, one),
          named(a, two),
          named(b, one),
        ]);
        expect(again).toEqual(first);
        expect(second.database).not.toBe(first.database);
        expect(second.run).not.toBe(first.run);
        for (const { database, run } of [first, second]) {
          expect(database).toMatch(/^lcb_verify_[a-z0-9_-]+$/);
          expect(database.length).toBeLessThanOrEqual(63);
          expect(run).toBe(join(home, database.slice("lcb_verify_".length)));
        }
      }),
      {
        ...runs(5),
        examples: [
          [
            [
              [["/a/SIDE", "/b/SIDE"], "C", "tr_TR.UTF-8"],
              [["/a/Same.Name", "/a/same_name"], "C", "C"],
              [[`/a/${"x".repeat(200)}1`, `/a/${"x".repeat(200)}2`], "C", "C"],
              [["/a/ÉTÉ", "/a/été"], "C.UTF-8", "C"],
            ],
          ],
        ],
      },
    );
  });

  // The daemon found out only after minutes of copying that its path was too long (#993).
  it("make a socket path Linux can hold, or launch --daemon stops before it asks Postgres", async () => {
    const cases = Array.from({ length: 12 }, (_, i) => 102 + i).flatMap((bytes) =>
      ["x", "é"].flatMap((unit) => [true, false].map((daemon) => ({ bytes, unit, daemon }))),
    );
    await each(cases, async ({ bytes, unit, daemon }) => {
      const label = JSON.stringify({ bytes, unit, daemon });
      const rest = join("/", tool.name, "search.sock");
      const length = bytes - Buffer.byteLength(`${tool.root}/${rest}`);
      expect(length).toBeGreaterThan(1);
      const first = daemon ? "d" : "n";
      const filler = first + unit.repeat(Math.floor((length - 1) / Buffer.byteLength(unit)));
      const home = `${tool.root}/${filler}${"y".repeat(length - Buffer.byteLength(filler))}`;
      const copy = tool.copy(home);
      expect(Buffer.byteLength(join(copy.run, "search.sock"))).toBe(bytes);
      const { stderr } = await copy.start(
        ["launch", "--empty", ...(daemon ? ["--daemon"] : [])],
        { STOP_CODE: "1", STOP_TEXT: "asked" },
        { step: "identity", nth: 1, how: "fail" },
      );
      const tooLong = daemon && bytes > 107;
      expect(stderr.includes("shorter LCB_VERIFY_HOME"), label).toBe(tooLong);
      expect(copy.steps(), label).toEqual(tooLong ? [] : ["identity"]);
      if (tooLong) expect(existsSync(copy.run), label).toBe(false);
    });
  });
});

describe.runIf(linux)("lcb-verify and a database it may not own", SLOW, () => {
  const ID = "7:8:9";
  // Another server can hold a database of the same name, and OIDs repeat between servers (#1047).
  const RECORDS: Record<string, string | undefined> = {
    "the same": `DB_ID=${ID}\nMODE=clone\n`,
    "no file": undefined,
    "an empty file": "",
    "no ID": "MODE=clone\n",
    "an empty ID": "DB_ID=\nMODE=clone\n",
    "another server": "DB_ID=6:8:9\nMODE=clone\n",
    "another database": "DB_ID=7:6:9\nMODE=clone\n",
    "another owner": "DB_ID=7:8:6\nMODE=clone\n",
    "two IDs": `DB_ID=${ID}\nDB_ID=${ID}\nMODE=clone\n`,
    letters: "DB_ID=7:8:x\nMODE=clone\n",
    "an extra field": `DB_ID=${ID}:1\nMODE=clone\n`,
  };
  const ACTUAL = [ID, undefined, "7:8:x"];
  const COMMANDS = [["cleanup"], ["launch"]];

  it("uses or drops it only when server, database and owner all match the record", async () => {
    const cases = Object.entries(RECORDS).flatMap(([record, text]) =>
      ACTUAL.flatMap((actual) => COMMANDS.map((args) => ({ record, text, actual, args }))),
    );
    await each(cases, async ({ record, text, actual, args }) => {
      const label = `${args[0]} with ${record} for ${actual}`;
      const copy = tool.copy();
      copy.launched();
      if (text === undefined) rmSync(copy.state);
      else writeFileSync(copy.state, text);
      if (actual) copy.write("copy", `${actual}\n`);
      else rmSync(join(copy.pg, "copy"));
      const result = await copy.start(args);

      const ours = record === "the same" && actual === ID;
      // With neither a record nor a database there is nothing to protect.
      if (!actual && !text) return;
      // The server that had the recorded copy has no database of its name now, so cleanup
      // can finish. On any other server the copy may still be where it was made, and another
      // role can't see whether Postgres is still making it.
      if (!actual && /^DB_ID=7:\d+:9\nMODE/.test(text!)) {
        expect(result.code, label + result.stderr).toBe(args[0] === "cleanup" ? 0 : 1);
        expect(result.stderr, label).not.toContain("ownership");
        expect(copy.savedState(), label).toBe(args[0] === "cleanup" ? undefined : text);
        expect(copy.database(), label).toBeUndefined();
        return;
      }
      expect(result.code, label + result.stderr).toBe(ours ? 0 : 1);
      if (ours) return;
      expect(result.stderr, label).toContain("can't verify ownership");
      expect(copy.steps()[0], label).toBe("identity");
      expect(copy.steps().slice(1), label).toEqual(
        !actual && /^another (?:server|owner)$/.test(record) ? ["server", "identity"] : [],
      );
      expect(copy.database(), label).toBe(actual);
      expect(copy.savedState(), label).toBe(text);
    });
  });

  it("keeps a database that took the copy's place after the check", async () => {
    await each(["8:8:9", "7:9:9", "7:8:10"], async (other) => {
      const copy = tool.copy();
      copy.launched();
      const state = copy.savedState();
      // The stand-in swaps the database right after answering the first question.
      const swap = await copy.start(["cleanup"], { SWAP: other });
      expect(swap.code).toBe(1);
      expect(copy.steps()).toEqual(["identity", "drop"]);
      expect(copy.database()).toBe(other);
      expect(copy.savedState()).toContain(state!.split("\n")[0]);
    });
  });
});

function pgEnvFromUrl(raw: string): Record<string, string> {
  const url = new URL(raw);
  const host = url.searchParams.get("host") || url.hostname;
  const env: Record<string, string> = {};
  if (host) env.PGHOST = host;
  if (url.port) env.PGPORT = url.port;
  if (url.username) env.PGUSER = decodeURIComponent(url.username);
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  return env;
}

function pgToolSupport(serverMajor: number): { psql: boolean; pgDump: boolean } {
  const psql = spawnSync("sh", ["-c", "psql --version"], { encoding: "utf8" }).status === 0;
  const dump = spawnSync("sh", ["-c", "pg_dump --version"], { encoding: "utf8" });
  const match = dump.status === 0 ? /(\d+)(?:\.\d+)?/.exec(dump.stdout) : null;
  return { psql, pgDump: match !== null && Number(match[1]) >= serverMajor };
}

/**
 * Real-SQL runners used only when the host lacks psql or a pg_dump matching the Postgres
 * server version (e.g. an older client talking to Postgres 18 in CI). Every SQL statement
 * from lcb-verify.sh still executes verbatim on the real Postgres server.
 */
function installRealPgShims(bin: string, need: { psql: boolean; pgDump: boolean }) {
  const postgresHref = JSON.stringify(
    pathToFileURL(createRequire(import.meta.url).resolve("postgres")).href,
  );
  if (need.psql) {
    const psqlScript = `#!${process.execPath}
import { readFileSync } from "node:fs";
import postgres from ${postgresHref};

const args = process.argv.slice(2);
let db = process.env.PGDATABASE || "postgres";
let sep = "|";
const commands = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "-d") db = args[++i];
  else if (arg === "-F") sep = args[++i];
  else if (arg === "-v") i++;
  else if (arg === "-c") commands.push(args[++i]);
  else if (/^-[A-Za-z]+c$/.test(arg)) commands.push(args[++i]);
}
const client = postgres({
  host: process.env.PGHOST || "/var/run/postgresql",
  port: process.env.PGPORT ? Number(process.env.PGPORT) : 5432,
  username: process.env.PGUSER || undefined,
  password: process.env.PGPASSWORD || undefined,
  database: db,
  max: 1,
  fetch_types: false,
  onnotice: () => {},
});
const format = (v) =>
  v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "t" : "f") : String(v);
try {
  const conn = await client.reserve();
  try {
    if (commands.length > 0) {
      for (const stmt of commands) {
        const result = await conn.unsafe(stmt).values();
        for (const row of result) console.log(row.map(format).join(sep));
      }
    } else {
      const stdin = readFileSync(0, "utf8");
      if (stdin.trim()) await conn.unsafe(stdin).simple();
    }
  } finally {
    conn.release();
  }
} catch (error) {
  console.error("ERROR:  " + (error?.message ?? String(error)));
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 0 });
}
`;
    writeFileSync(join(bin, "psql"), psqlScript);
    chmodSync(join(bin, "psql"), 0o755);
  }
  if (need.pgDump) {
    const pgDumpScript = `#!${process.execPath}
import postgres from ${postgresHref};

const args = process.argv.slice(2);
let db = process.env.PGDATABASE || "postgres";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "-d") db = args[++i];
}
const client = postgres({
  host: process.env.PGHOST || "/var/run/postgresql",
  port: process.env.PGPORT ? Number(process.env.PGPORT) : 5432,
  username: process.env.PGUSER || undefined,
  password: process.env.PGPASSWORD || undefined,
  database: db,
  max: 1,
  fetch_types: false,
  onnotice: () => {},
});
const ident = (name) => '"' + name.replaceAll('"', '""') + '"';
const literal = (v) => {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v instanceof Date) return "'" + v.toISOString().replaceAll("'", "''") + "'::timestamptz";
  return "'" + String(v).replaceAll("'", "''") + "'";
};
try {
  const tables = await client\`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> 'spatial_ref_sys'
    ORDER BY tablename\`;
  for (const { tablename } of tables) {
    const cols = await client\`
      SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
        pg_get_expr(d.adbin, d.adrelid) AS def, a.attnotnull AS notnull
      FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = ('public.' || quote_ident(\${tablename}))::regclass
        AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum\`;
    const defs = cols.map(
      (c) =>
        ident(c.name) + " " + c.type + (c.def ? " DEFAULT " + c.def : "") + (c.notnull ? " NOT NULL" : ""),
    );
    console.log("CREATE TABLE public." + ident(tablename) + " (" + defs.join(", ") + ");");
    const rows = await client.unsafe("SELECT * FROM public." + ident(tablename)).values();
    for (const row of rows) {
      console.log(
        "INSERT INTO public." + ident(tablename) + " VALUES (" + row.map(literal).join(", ") + ");",
      );
    }
  }
} catch (error) {
  console.error("pg_dump: error: " + (error?.message ?? String(error)));
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 0 });
}
`;
    writeFileSync(join(bin, "pg_dump"), pgDumpScript);
    chmodSync(join(bin, "pg_dump"), 0o755);
  }
}

describe.runIf(linux && hasRealPostgres)(
  "lcb-verify launch's kept copy on real Postgres",
  SLOW,
  () => {
    const given = inject("testDatabase");
    const base = given.kind === "pglite" ? "" : given.url;
    const urlOf = (database: string) => {
      const url = new URL(base);
      url.searchParams.delete("database");
      url.pathname = `/${encodeURIComponent(database)}`;
      return url.href;
    };

    const suffix = `${process.pid}_${Date.now().toString(36)}`;
    const srcDb = `lcb_test_vsrc_${suffix}`;
    const keptDb = `lcb_verify_kept_${createHash("sha256").update(srcDb).digest("hex").slice(0, 16)}`;

    let admin: postgres.Sql;
    let holder: postgres.Sql;
    let root: string;
    let bin: string;
    let homeA: string;
    let homeB: string;
    let repoA: string;
    let repoB: string;
    let scriptA: string;
    let scriptB: string;
    let dbA: string;
    let dbB: string;
    let clusterId: string;
    let canClone = false;
    let canResetStats = false;
    let pgEnv: Record<string, string>;

    const runVerify = (
      checkoutDir: string,
      script: string,
      home: string,
      repo: string,
      args: string[],
    ) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const env: NodeJS.ProcessEnv = {
          NODE_ENV: "test",
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          HOME: root,
          LCB_VERIFY_HOME: home,
          LCB_VERIFY_SOURCE_DB: srcDb,
          FAKE_REPO: repo,
          ...pgEnv,
        };
        if (process.env.NODE_OPTIONS) env.NODE_OPTIONS = process.env.NODE_OPTIONS;
        const child = spawn("bash", [script, ...args], {
          cwd: checkoutDir,
          stdio: ["ignore", "pipe", "pipe"],
          env,
        });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
        child.on("error", reject);
        child.on("close", (code) =>
          resolve({
            code,
            stdout: Buffer.concat(out).toString(),
            stderr: Buffer.concat(err).toString(),
          }),
        );
      });

    const makeCheckout = (label: string) => {
      const repo = join(root, label);
      const api = join(repo, "apps/api");
      const script = copyVerificationTools(api);
      mkdirSync(join(api, "drizzle"), { recursive: true });
      return { repo, api, script };
    };

    const mutateSource = async (...statements: string[]) => {
      const writer = postgres(urlOf(srcDb), { max: 1, onnotice: () => {} });
      try {
        await writer`SELECT pg_stat_force_next_flush()`;
        for (const stmt of statements) await writer.unsafe(stmt);
        await writer`SELECT pg_stat_force_next_flush()`;
      } finally {
        await writer.end();
      }
    };

    const queryCopy = async <T extends object>(
      database: string,
      statement: string,
    ): Promise<T[]> => {
      const client = postgres(urlOf(database), { max: 1, onnotice: () => {} });
      try {
        return await client.unsafe<T[]>(statement);
      } finally {
        await client.end();
      }
    };

    beforeAll(async () => {
      pgEnv = pgEnvFromUrl(base);
      admin = postgres(urlOf("postgres"), { max: 1, onnotice: () => {} });
      const [caps] = await admin<
        {
          can_clone: boolean;
          can_reset: boolean;
          major: number;
          cluster: string;
        }[]
      >`
      SELECT EXISTS (
          SELECT FROM pg_settings WHERE name = 'file_copy_method' AND 'clone' = ANY (enumvals)
        ) AS can_clone,
        has_function_privilege('pg_stat_reset()', 'EXECUTE') AS can_reset,
        current_setting('server_version_num')::int / 10000 AS major,
        system_identifier::text AS cluster
      FROM pg_control_system()`;
      canClone = caps!.can_clone;
      canResetStats = caps!.can_reset;
      clusterId = caps!.cluster;

      root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-verify-realpg-")));
      bin = join(root, "bin");
      homeA = join(root, "home-a");
      homeB = join(root, "home-b");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "git"),
        '#!/bin/sh\ncase "$*" in *--show-toplevel) printf "%s\\n" "$FAKE_REPO" ;; *HEAD) echo abcdef ;; *) exit 1 ;; esac\n',
      );
      chmodSync(join(bin, "git"), 0o755);
      writeFileSync(join(bin, "npm"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, "npm"), 0o755);
      const support = pgToolSupport(caps!.major);
      if (!support.psql || !support.pgDump) {
        installRealPgShims(bin, { psql: !support.psql, pgDump: !support.pgDump });
      }

      const a = makeCheckout("checkout-a");
      const b = makeCheckout("checkout-b");
      repoA = a.repo;
      repoB = b.repo;
      scriptA = a.script;
      scriptB = b.script;

      const envA = await runVerify(a.api, scriptA, homeA, repoA, ["env"]);
      const envB = await runVerify(b.api, scriptB, homeB, repoB, ["env"]);
      dbA = /DATABASE_URL=postgresql:\/\/\/(\S+)/.exec(envA.stdout)![1]!;
      dbB = /DATABASE_URL=postgresql:\/\/\/(\S+)/.exec(envB.stdout)![1]!;

      await admin`CREATE DATABASE ${admin.identifier(srcDb)}`;
      await mutateSource(
        "CREATE TABLE card_printing (id int primary key, name text not null)",
        "CREATE TABLE shop (id int primary key, name text not null)",
        "CREATE TABLE stock_line (id int primary key)",
        "CREATE TABLE import_run (id int primary key, source text, status text, file_updated_at timestamptz)",
        "INSERT INTO card_printing VALUES (1, 'Lightning Bolt')",
        "INSERT INTO shop VALUES (1, 'Pilot Shop')",
      );
      // Hold the source database open like the local dev API so launch takes the pg_dump + kept-copy path.
      holder = postgres(urlOf(srcDb), {
        max: 1,
        onnotice: () => {},
        connection: { application_name: "localcardboard-health" },
      });
      await holder`SELECT 1`;
    });

    afterAll(async () => {
      try {
        await holder?.end({ timeout: 0 });
      } finally {
        if (admin) {
          for (const name of [dbA, dbB, keptDb, srcDb].filter(Boolean)) {
            await dropDatabase(admin, name).catch(() => {});
          }
          await admin.end({ timeout: 0 });
        }
        if (clusterId) {
          rmSync(
            join(
              `/tmp/localcardboard-verify-locks-${process.getuid!()}`,
              `${clusterId}-${keptDb}.lock`,
            ),
            { force: true },
          );
        }
        if (root) rmSync(root, { recursive: true, force: true });
      }
    });

    it("reuses a kept copy until writes or table changes invalidate it, and shares its lock across verify homes", async (context) => {
      context.skip(!canClone, "Keeping a clone needs Postgres 18 file_copy_method = clone");
      // Drop any kept copy from a shuffled sibling test so step 1 always exercises a cold miss.
      await dropDatabase(admin, keptDb);
      const apiA = join(repoA, "apps/api");
      const apiB = join(repoB, "apps/api");
      const fromKept = `(from ${keptDb}, as ${srcDb} hasn't changed since that was made)`;

      // 1. Cold miss saves the kept copy.
      const first = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(first.code, first.stderr + first.stdout).toBe(0);
      expect(first.stdout).toContain(`copied ${srcDb} to ${dbA} with pg_dump`);
      expect(first.stdout).not.toContain("couldn't keep a copy");
      expect(
        await queryCopy<{ id: number; name: string }>(
          dbA,
          "SELECT id, name FROM card_printing ORDER BY id",
        ),
      ).toEqual([{ id: 1, name: "Lightning Bolt" }]);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      // 2. A second checkout with a different LCB_VERIFY_HOME reuses the kept copy without dumping.
      const warm = await runVerify(apiB, scriptB, homeB, repoB, ["launch"]);
      expect(warm.code, warm.stderr + warm.stdout).toBe(0);
      expect(warm.stdout).toContain(fromKept);
      expect(warm.stdout).not.toContain("with pg_dump");
      expect((await runVerify(apiB, scriptB, homeB, repoB, ["cleanup"])).code).toBe(0);

      // 3. ANALYZE and VACUUM do not invalidate the kept copy.
      await mutateSource("ANALYZE card_printing", "VACUUM card_printing");
      const afterAnalyze = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(afterAnalyze.code, afterAnalyze.stderr + afterAnalyze.stdout).toBe(0);
      expect(afterAnalyze.stdout).toContain(fromKept);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      // 4. Row writes (INSERT, UPDATE, DELETE) invalidate the kept copy and reach the new copy.
      await mutateSource(
        "INSERT INTO card_printing VALUES (2, 'Counterspell')",
        "UPDATE card_printing SET name = 'Lightning Bolt (LEA)' WHERE id = 1",
      );
      const afterWrite = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(afterWrite.code, afterWrite.stderr + afterWrite.stdout).toBe(0);
      expect(afterWrite.stdout).toContain(`copied ${srcDb} to ${dbA} with pg_dump`);
      expect(
        await queryCopy<{ id: number; name: string }>(
          dbA,
          "SELECT id, name FROM card_printing ORDER BY id",
        ),
      ).toEqual([
        { id: 1, name: "Lightning Bolt (LEA)" },
        { id: 2, name: "Counterspell" },
      ]);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      await mutateSource("DELETE FROM card_printing WHERE id = 2");
      const afterDelete = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(afterDelete.code, afterDelete.stderr + afterDelete.stdout).toBe(0);
      expect(afterDelete.stdout).toContain(`copied ${srcDb} to ${dbA} with pg_dump`);
      expect(
        await queryCopy<{ id: number; name: string }>(
          dbA,
          "SELECT id, name FROM card_printing ORDER BY id",
        ),
      ).toEqual([{ id: 1, name: "Lightning Bolt (LEA)" }]);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      // 5. Table changes (DDL and TRUNCATE) invalidate the kept copy and reach the new copy.
      await mutateSource(
        "ALTER TABLE card_printing ADD COLUMN set_code text NOT NULL DEFAULT 'lea'",
        "CREATE TABLE extra_check (label text not null)",
        "INSERT INTO extra_check VALUES ('from-ddl')",
        "TRUNCATE shop",
      );
      const afterDdl = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(afterDdl.code, afterDdl.stderr + afterDdl.stdout).toBe(0);
      expect(afterDdl.stdout).toContain(`copied ${srcDb} to ${dbA} with pg_dump`);
      expect(
        await queryCopy<{ id: number; set_code: string }>(
          dbA,
          "SELECT id, set_code FROM card_printing",
        ),
      ).toEqual([{ id: 1, set_code: "lea" }]);
      expect(await queryCopy<{ label: string }>(dbA, "SELECT label FROM extra_check")).toEqual([
        { label: "from-ddl" },
      ]);
      expect(await queryCopy<{ n: string }>(dbA, "SELECT count(*)::text AS n FROM shop")).toEqual([
        { n: "0" },
      ]);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      // 6. Concurrent launches from different LCB_VERIFY_HOME folders serialize cleanly when refreshing KEPT_DB.
      await mutateSource("INSERT INTO extra_check VALUES ('concurrent')");
      const [concurrentA, concurrentB] = await Promise.all([
        runVerify(apiA, scriptA, homeA, repoA, ["launch"]),
        runVerify(apiB, scriptB, homeB, repoB, ["launch"]),
      ]);
      expect(concurrentA.code, concurrentA.stderr + concurrentA.stdout).toBe(0);
      expect(concurrentB.code, concurrentB.stderr + concurrentB.stdout).toBe(0);
      const outputs = [concurrentA.stdout, concurrentB.stdout];
      expect(outputs.filter((text) => text.includes("with pg_dump"))).toHaveLength(1);
      expect(outputs.filter((text) => text.includes(fromKept))).toHaveLength(1);
      for (const db of [dbA, dbB]) {
        expect(
          await queryCopy<{ label: string }>(db, "SELECT label FROM extra_check ORDER BY label"),
        ).toEqual([{ label: "concurrent" }, { label: "from-ddl" }]);
      }
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);
      expect((await runVerify(apiB, scriptB, homeB, repoB, ["cleanup"])).code).toBe(0);
    });

    it("invalidates the kept copy after pg_stat_reset()", async (context) => {
      context.skip(!canClone, "Keeping a clone needs Postgres 18 file_copy_method = clone");
      context.skip(!canResetStats, "pg_stat_reset() needs a Postgres superuser");
      const apiA = join(repoA, "apps/api");
      const fromKept = `(from ${keptDb}, as ${srcDb} hasn't changed since that was made)`;

      // Ensure a matching kept copy exists first (even if this test runs before the one above).
      const seed = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(seed.code, seed.stderr + seed.stdout).toBe(0);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      const beforeReset = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(beforeReset.code, beforeReset.stderr + beforeReset.stdout).toBe(0);
      expect(beforeReset.stdout).toContain(fromKept);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      await mutateSource("SELECT pg_stat_reset()");
      const afterReset = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(afterReset.code, afterReset.stderr + afterReset.stdout).toBe(0);
      expect(afterReset.stdout).toContain(`copied ${srcDb} to ${dbA} with pg_dump`);
      expect(afterReset.stdout).not.toContain(fromKept);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);

      const refreshed = await runVerify(apiA, scriptA, homeA, repoA, ["launch"]);
      expect(refreshed.code, refreshed.stderr + refreshed.stdout).toBe(0);
      expect(refreshed.stdout).toContain(fromKept);
      expect((await runVerify(apiA, scriptA, homeA, repoA, ["cleanup"])).code).toBe(0);
    });
  },
);
