import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isTestArgv, isTestCommand } from "../.claude/hooks/card-database-tests.mjs";

describe("isTestCommand", () => {
  it("knows a test command behind settings and wrappers, and nothing else", () => {
    for (const command of [
      "FOO=1 npm test",
      "PGHOST=/x env -i FOO=1 timeout -k 5 600 npx vitest run",
      "npm -s test",
      "npx -y vitest",
      "node node_modules/vitest/vitest.mjs run",
      "/abs/node_modules/.bin/vitest",
    ]) {
      expect.soft(isTestCommand(command), command).toBe(true);
    }
    for (const command of [
      "FOO=1 npm run search -- bolt",
      "echo npm test",
      "cat vitest.config.ts",
      "npx vitest-preview",
      "npm run test:e2e",
    ]) {
      expect.soft(isTestCommand(command), command).toBe(false);
    }
  });
});

describe("isTestArgv", () => {
  it("knows a test command by its words", () => {
    for (const argv of [
      ["npm", "test"],
      ["npm", "t"],
      ["npm", "tst"],
      ["npm", "run", "-s", "test"],
      ["npm", "run-script", "test"],
      ["npm", "test", "--", "test/skills.test.ts"],
      ["/usr/bin/npm", "test"],
      ["npm", "--prefix", "/tmp", "test"],
      ["/usr/bin/npm", "--prefix", "/tmp/Local Cardboard", "test"],
      ["npx", "vitest"],
      ["/usr/local/bin/npx", "vitest", "run"],
      ["npx", "--prefix", "/tmp", "vitest", "run"],
      ["npx", "--package", "vitest", "--", "vitest", "run"],
      ["npx", "vitest", "run"],
      ["vitest"],
      ["./node_modules/.bin/vitest"],
      ["node_modules/.bin/vitest", "run"],
      ["node", "--no-warnings", "node_modules/vitest/vitest.mjs", "run"],
      ["/usr/bin/node", "--import", "tsx", "node_modules/.bin/vitest"],
      ["bun", "test"],
      ["bun", "run", "test"],
      ["pnpm", "test"],
      ["yarn", "test"],
      ["env", "FOO=1", "npm", "test"],
      ["env", "-u", "FOO", "npm", "test"],
      ["env", "--chdir", "/tmp", "npm", "test"],
      ["timeout", "60", "npm", "test"],
      ["timeout", "-k", "5", "600", "npx", "vitest"],
      ["timeout", "--signal", "KILL", "60", "npm", "test"],
      ["timeout", "--kill-after", "5", "60", "npx", "vitest"],
      ["bash", "-c", "npm test"],
      ["bash", "-c", '"/usr/bin/npm" test'],
      ["bash", "-c", '"/usr/bin/npm" --prefix "/tmp/Local Cardboard" test'],
      ["sh", "-ec", "echo hi && npx vitest run"],
      ["bash", "-euo", "pipefail", "-c", "cd x; npm t"],
      ["env", "FOO=1", "/bin/bash", "-lc", "timeout 60 npm test"],
    ]) {
      expect.soft(isTestArgv(argv), argv.join(" ")).toBe(true);
    }
  });

  it("lets every other command through", () => {
    for (const argv of [
      ["npm", "run", "search", "--", "bolt"],
      ["npm", "run", "search", "--", "npm test"],
      ["npm", "run", "-s", "import:shops"],
      ["npm", "run", "-s", "dev-stock"],
      ["npm", "run", "side-by-side", "--", "--ours"],
      ["npm", "run", "db:migrate"],
      ["npm", "t-shirt"],
      ["npm", "run", "t"],
      ["psql", "-c", "SELECT 1"],
      ["echo", "npm", "test"],
      ["echo", "npm test"],
      ["node", "-e", "console.log(1)"],
      ["node", "--no-warnings", "src/tools/prove-search-text.mjs", "--inputs-hash"],
      ["npm", "--prefix", "/tmp", "run", "search", "--", "bolt"],
      ["npx", "--package", "vitest", "--", "node", "--version"],
      ["env", "FOO=1", "npm", "run", "search", "--", "bolt"],
      ["bash", "-c", "echo 'npm test'"],
      ["bash", "test.sh"],
      ["bash", "-c"],
    ]) {
      expect.soft(isTestArgv(argv), argv.join(" ")).toBe(false);
    }
  });
});

// The real script, with its run folder in a temporary one and stubs on PATH for every
// tool it would reach a database or a test run with: a psql that says the run's database
// is there (unless `database` is false) and names any other statement it is given, and an
// npm, npx and dropdb that say they ran.
describe("lcb-verify.sh", () => {
  const script = resolve(".claude/skills/verify-localcardboard/scripts/lcb-verify.sh");
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const name = basename(root)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "_");
  const runDatabase = `lcb_verify_${name}`;
  const refusal =
    "lcb-verify: run refuses test commands: tests reset the tables they touch; run npm test outside lcb-verify\n";
  let folder: string;
  let runs: string;
  let bin: string;
  // The fake dev sites a test started, stopped after it whatever cleanup did.
  let sites: number[];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-verify-"));
    runs = join(folder, "runs");
    bin = join(folder, "bin");
    sites = [];
    mkdirSync(bin);
    writeFileSync(
      join(bin, "psql"),
      '#!/bin/sh\ncase "$*" in\n*pg_database*) [ -n "$FAKE_DATABASE" ] && echo 1 ;;\n*) echo "ran psql $*" ;;\nesac\n',
      { mode: 0o755 },
    );
    for (const tool of ["npm", "npx", "dropdb"]) {
      writeFileSync(join(bin, tool), '#!/bin/sh\necho "ran $0 $*"\n', { mode: 0o755 });
    }
  });

  afterEach(() => {
    for (const pid of sites) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // Already stopped.
      }
    }
    rmSync(folder, { recursive: true, force: true });
  });

  const lcbVerify = (args: string[], { database = true } = {}) => {
    const ran = spawnSync("bash", [script, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_DATABASE: database ? "1" : "",
        LCB_VERIFY_HOME: runs,
        PGHOST: join(folder, "no-server"),
      },
      timeout: 30_000,
    });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  const run = (args: string[], options?: { database?: boolean }) =>
    lcbVerify(["run", ...args], options);
  const kept = () =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) =>
      path.startsWith("runs"),
    );
  const runFolder = () => join(runs, name);

  // A process in its own process group, as launch --web starts the dev site, with its
  // folder `cwd`; its parent exits at once, as launch's does.
  const startSite = (cwd: string) => {
    const started = "setsid sleep 60 </dev/null >/dev/null 2>&1 & echo $!";
    const pid = Number(execFileSync("bash", ["-c", started], { cwd, encoding: "utf8" }).trim());
    sites.push(pid);
    return pid;
  };
  // Gone, or a zombie its new parent has yet to collect, is stopped.
  const running = (pid: number) => {
    try {
      return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
      return false;
    }
  };
  // A run folder as launch --web leaves it: state naming the dev site, logs and evidence.
  const launched = (sitePid: number) => {
    mkdirSync(join(runFolder(), "evidence"), { recursive: true });
    writeFileSync(
      join(runFolder(), "state"),
      `MODE=empty\nHEAD=0000000\nWEB_PID=${sitePid}\nWEB_PORT=3100\n`,
    );
    for (const log of ["migrate.log", "seed.log", "web.log"]) {
      writeFileSync(join(runFolder(), log), "");
    }
    writeFileSync(join(runFolder(), "evidence", "01-search.txt"), "kept");
  };

  describe("run", () => {
    it("refuses a test command, runs nothing and keeps no evidence", () => {
      for (const command of [
        ["npm", "test"],
        ["npx", "vitest", "run", "test/skills.test.ts"],
        ["bash", "-c", "npm test"],
      ]) {
        expect(run(["bad", "--", ...command])).toEqual({ code: 1, stdout: "", stderr: refusal });
      }
      expect(kept()).toEqual([]);
    });

    it("refuses a test command before looking for the run's database", () => {
      expect(run(["bad", "--", "npm", "test"], { database: false })).toEqual({
        code: 1,
        stdout: "",
        stderr: refusal,
      });
    });

    it("runs any other command and keeps its evidence", () => {
      expect(run(["ok", "--", "echo", "hello"])).toMatchObject({ code: 0, stdout: "hello\n" });
      const files = kept().filter((path) => path.endsWith(".txt"));
      expect(files).toEqual([expect.stringMatching(/\/evidence\/01-ok\.txt$/)]);
      expect(readFileSync(join(folder, files[0] ?? ""), "utf8")).toMatch(
        /^\$ echo hello\n[\s\S]*--- stdout ---\nhello\n/,
      );
      expect(run(["search", "--", "npm", "run", "-s", "search", "--", "bolt"])).toMatchObject({
        code: 0,
        stdout: `ran ${join(bin, "npm")} run -s search -- bolt\n`,
      });
    });
  });

  it("search runs npm run search on the run's database and keeps it as evidence", () => {
    expect(lcbVerify(["search", "--page", "2", "bolt"])).toMatchObject({
      code: 0,
      stdout: `ran ${join(bin, "npm")} run -s search -- --page 2 bolt\n`,
    });
    expect(readFileSync(join(runFolder(), "evidence", "01-search.txt"), "utf8")).toMatch(
      `database: ${runDatabase}  commit: `,
    );
  });

  it("sql runs one statement on the run's database, and takes nothing else", () => {
    expect(lcbVerify(["sql", "shop-rows", "SELECT slug FROM shop"])).toMatchObject({
      code: 0,
      stdout: `ran psql -X -d ${runDatabase} -v ON_ERROR_STOP=1 -c SELECT slug FROM shop\n`,
    });
    expect(kept().filter((path) => path.endsWith(".txt"))).toEqual([
      expect.stringMatching(/\/evidence\/01-shop-rows\.txt$/),
    ]);
    expect(lcbVerify(["sql", "shop-rows"])).toEqual({
      code: 1,
      stdout: "",
      stderr: "lcb-verify: sql takes a label and one statement\n",
    });
  });

  it("env names the run's database for a shell", () => {
    expect(lcbVerify(["env"])).toEqual({
      code: 0,
      stdout: `export PGHOST=${join(folder, "no-server")} DATABASE_URL=postgresql:///${runDatabase}\n`,
      stderr: "",
    });
  });

  it("doctor says when the run's database is missing", () => {
    expect(lcbVerify(["doctor"], { database: false })).toEqual({
      code: 1,
      stdout: [
        `checkout   ${root}`,
        `run folder ${runFolder()}`,
        `database   MISSING: ${runDatabase} (run 'launch')`,
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  describe("cleanup", () => {
    it("stops the dev site's process group, drops the database and keeps only the evidence", () => {
      const site = startSite(root);
      launched(site);
      expect(lcbVerify(["cleanup"])).toEqual({
        code: 0,
        stdout: [
          `stopped the dev site (process group ${site})`,
          `ran ${join(bin, "dropdb")} ${runDatabase}`,
          `dropped ${runDatabase}`,
          `evidence kept in ${join(runFolder(), "evidence")}`,
          "",
        ].join("\n"),
        stderr: "",
      });
      expect(running(site)).toBe(false);
      expect(readdirSync(runFolder(), { recursive: true })).toEqual([
        "evidence",
        join("evidence", "01-search.txt"),
      ]);
    });

    it("leaves a process that isn't this checkout's running, and drops no database that isn't there", () => {
      const other = startSite(folder);
      launched(other);
      expect(lcbVerify(["cleanup"], { database: false })).toEqual({
        code: 0,
        stdout: `evidence kept in ${join(runFolder(), "evidence")}\n`,
        stderr: "",
      });
      expect(running(other)).toBe(true);
    });
  });
});
