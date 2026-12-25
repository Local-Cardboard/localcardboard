import childProcess from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import fc from "fast-check";
import { Client } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as closedSql from "@/db/search/closed-sql";
import * as importCommand from "@/imports/command";
import { buildSnapshot, runSnapshot } from "@/tools/searchd-snapshot";
import { runs } from "./runs";

// import-command.test.ts needs a copy of the command that uses its own fakes.
afterAll(() => vi.resetModules());

let folder: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "lcb-snapshot-command-")));
  mkdirSync(join(folder, "tmp"));
  // The plan's own folder goes here, where nothing else writes.
  vi.stubEnv("TMPDIR", join(folder, "tmp"));
  vi.stubEnv("DATABASE_URL", "postgresql:///lcb_unused");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

/** A stand-in for lcb-search that writes its arguments down and then runs these lines. */
function standIn(lines: string): string {
  const path = join(folder, "lcb-search.sh");
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@" > "${folder}/args"\n${lines}\n`);
  chmodSync(path, 0o755);
  return path;
}

const argsSeen = () => readFileSync(join(folder, "args"), "utf8").trimEnd().split("\n");
const planFolders = (path: string) => readdirSync(path).filter((name) => name.includes("plan"));

describe("npm run searchd:snapshot, when lcb-search stops", () => {
  // Bug: the plan went to its stdin, so one that stopped early failed the command with a
  // broken pipe in place of its own exit code (#905).
  it("gives back its exit code whenever it stops, and leaves no plan behind", () => {
    // More than a pipe holds, so a plan sent through one would still be waiting.
    const plan = { version: 1, padding: "é".repeat(100_000) };
    vi.spyOn(closedSql, "snapshotPlan").mockReturnValue(plan as never);
    vi.spyOn(closedSql, "stockPlan").mockReturnValue(plan as never);
    const MOMENTS = {
      before: "",
      midway: `head -c 5000 "$3" > /dev/null`,
      after: `cp "$3" "${folder}/copy"`,
      killed: "kill -9 $$",
    };
    fc.assert(
      fc.property(
        fc.constantFrom(...(Object.keys(MOMENTS) as (keyof typeof MOMENTS)[])),
        fc.oneof(fc.integer({ min: 0, max: 125 }), fc.constantFrom(0, 1, 2, 7)),
        fc.subarray(["--stock-only", "--socket=s.sock"]),
        (moment, code, options) => {
          const binary = standIn(`${MOMENTS[moment]}\nexit ${code}`);
          const args = [`--binary=${binary}`, `--out=${folder}/out.bin`, ...options];
          expect(runSnapshot(args)).toBe(moment === "killed" ? 1 : code);
          const path = argsSeen()[2]!;
          if (moment === "after") {
            expect(JSON.parse(readFileSync(join(folder, "copy"), "utf8"))).toEqual(plan);
            rmSync(join(folder, "copy"));
          }
          expect(existsSync(path), path).toBe(false);
          expect(planFolders(join(folder, "tmp"))).toEqual([]);
        },
      ),
      {
        ...runs(40),
        examples: [
          ["before", 2, []],
          ["before", 0, ["--stock-only"]],
        ],
      },
    );
  });
});

describe("the readers a snapshot build may use", () => {
  // Bug: a build for a daemon that is serving took every CPU from players' searches (#985).
  // Every combination of what a build is given.
  it("is one exactly for a full build with a socket, however it is started", () => {
    const binary = standIn("exit 0");
    const out = join(folder, "out.bin");
    const lock = openSync(join(folder, "lock"), "w");
    try {
      for (const stockOnly of [false, true])
        for (const socket of [undefined, "@search", join(folder, "s.sock")])
          for (const held of [undefined, lock]) {
            const run = buildSnapshot({ out, socket, binary, "stock-only": stockOnly }, held);
            expect(run.status).toBe(0);
            const args = argsSeen();
            const value = (flag: string) =>
              args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
            expect({
              command: args[0],
              socket: value("--socket"),
              readers: value("--jobs"),
            }).toEqual({
              command: stockOnly ? "update-stock" : "build",
              socket,
              readers: !stockOnly && socket !== undefined ? "1" : undefined,
            });
            expect(args.filter((arg) => arg === "--jobs").length).toBeLessThan(2);
            expect(planFolders(folder).concat(planFolders(join(folder, "tmp")))).toEqual([]);
          }
    } finally {
      closeSync(lock);
    }
  });

  it("honors LCB_SNAPSHOT_JOBS for full builds and rejects invalid values", () => {
    const binary = standIn("exit 0");
    const out = join(folder, "out.bin");
    const value = (args: string[], flag: string) =>
      args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;

    vi.stubEnv("LCB_SNAPSHOT_JOBS", "4");
    for (const stockOnly of [false, true]) {
      for (const socket of [undefined, "@search"]) {
        const run = buildSnapshot({ out, socket, binary, "stock-only": stockOnly });
        expect(run.status).toBe(0);
        expect(value(argsSeen(), "--jobs")).toBe(stockOnly ? undefined : "4");
      }
    }

    vi.stubEnv("LCB_SNAPSHOT_JOBS", "");
    expect(buildSnapshot({ out, socket: "@search", binary, "stock-only": false }).status).toBe(0);
    expect(value(argsSeen(), "--jobs")).toBe("1");

    for (const bad of ["0", "-1", "4.5", "abc"]) {
      vi.stubEnv("LCB_SNAPSHOT_JOBS", bad);
      expect(() => buildSnapshot({ out, socket: "@search", binary, "stock-only": false })).toThrow(
        /LCB_SNAPSHOT_JOBS/,
      );
    }
  });
});

describe("the files a command reads when none is named", () => {
  const API = join(import.meta.dirname, "../..");
  const REPOSITORY = join(API, "../..");
  const cwd = process.cwd();
  let imports = 0;

  afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });

  /** A copy of a module that is loaded here and now, as a command started here would. */
  const load = async (path: string) =>
    (await import(new URL(`../../src/${path}.ts?from=${++imports}`, import.meta.url).href)) as {
      runSnapshot: typeof runSnapshot;
    };

  // Bug: an import run from the repository's root saved its stock, then found no lcb-search
  // to publish it with (#1109).
  it("are the API's own from any folder, and a file the user names is read from theirs", async () => {
    let started: { command: string; args: string[]; cwd: string }[] = [];
    vi.spyOn(childProcess, "spawnSync").mockImplementation(((
      command: string,
      args: string[],
      options?: { cwd?: string },
    ) => {
      started.push({ command, args, cwd: options?.cwd ?? process.cwd() });
      return { status: 0 };
    }) as typeof childProcess.spawnSync);
    syncBuiltinESMExports();
    let shopFile = "";
    vi.spyOn(importCommand, "runImportCommand").mockImplementation((_name, steps: object) => {
      if ("defaultFile" in steps) shopFile = String(steps.defaultFile);
      return Promise.resolve();
    });

    symlinkSync(REPOSITORY, join(folder, "checkout"));
    const real = ["", "apps", "apps/api", "apps/api/src/tools", "apps/web", "docs"];
    const made = fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 8 }).map((name) => {
      const path = join(folder, "made", encodeURIComponent(name).replace(/^\.+/, "_"));
      mkdirSync(path, { recursive: true });
      return path;
    });
    const anywhere = fc.oneof(
      fc.constantFrom(...real).map((path) => join(REPOSITORY, path)),
      fc.constantFrom(...real).map((path) => join(folder, "checkout", path)),
      fc.constantFrom("/", tmpdir(), folder),
      made,
    );
    await fc.assert(
      fc.asyncProperty(anywhere, async (from) => {
        process.chdir(from);
        started = [];
        const snapshot = await load("tools/searchd-snapshot");
        snapshot.runSnapshot([]);
        snapshot.runSnapshot(["--binary", "./own/lcb-search", "--out", "own.bin"]);
        await load("imports/shops");

        const [build, own] = started.map(({ command, args }) => ({
          binary: resolve(from, command),
          out: resolve(from, args[args.indexOf("--out") + 1]!),
        }));
        expect(build).toEqual({
          binary: join(API, "searchd/target/release/lcb-search"),
          out: join(API, "searchd/target/search.lcb-snap.bin"),
        });
        expect(own).toEqual({
          binary: resolve(from, "own/lcb-search"),
          out: resolve(from, "own.bin"),
        });
        expect(realpathSync(resolve(shopFile))).toBe(join(API, "data/shops.json"));
      }),
      { ...runs(25), examples: [[REPOSITORY], [API], [tmpdir()]] },
    );
  });

  it("are the API's own migrations and drizzle-kit from any folder", async () => {
    const exitCode = process.exitCode;
    const argv = process.argv;
    const started: { command: string; cwd: string }[] = [];
    vi.spyOn(childProcess, "spawnSync").mockImplementation(((
      command: string,
      _args: string[],
      options?: { cwd?: string },
    ) => {
      started.push({ command: resolve(command), cwd: resolve(options?.cwd ?? ".") });
      return { status: 9 };
    }) as typeof childProcess.spawnSync);
    syncBuiltinESMExports();
    // It asks the database for its locale before it starts drizzle-kit.
    vi.spyOn(Client.prototype, "connect").mockReturnValue();
    vi.spyOn(Client.prototype, "query").mockReturnValue({ rows: [{ lowers: true }] } as never);
    const folders = [REPOSITORY, API, join(REPOSITORY, "apps/web"), folder, "/"];
    try {
      process.argv = argv.slice(0, 2);
      for (const from of folders) {
        process.chdir(from);
        await load("db/migrate");
      }
    } finally {
      process.exitCode = exitCode;
      process.argv = argv;
    }
    expect(started).toHaveLength(folders.length);
    for (const run of started) {
      expect(run.cwd).toBe(API);
      expect(run.command).toBe(started[0]!.command);
      expect(existsSync(run.command)).toBe(true);
    }
  });
});
