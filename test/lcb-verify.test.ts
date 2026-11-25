import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

// The real script, with its run folder in a temporary one and a psql on PATH that
// says the run's database is there, so `run` goes as far as it would after launch.
// The npm and npx there say they ran, in place of a real test run.
describe("lcb-verify.sh run", () => {
  const script = resolve(".claude/skills/verify-localcardboard/scripts/lcb-verify.sh");
  const refusal =
    "lcb-verify: run refuses test commands: tests reset the tables they touch; run npm test outside lcb-verify\n";
  let folder: string;
  let runs: string;
  let bin: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-verify-"));
    runs = join(folder, "runs");
    bin = join(folder, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "psql"), "#!/bin/sh\necho 1\n", { mode: 0o755 });
    for (const name of ["npm", "npx"]) {
      writeFileSync(join(bin, name), '#!/bin/sh\necho "ran $0 $*"\n', { mode: 0o755 });
    }
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const run = (args: string[], { database = true } = {}) => {
    const PATH = database ? `${bin}:${process.env.PATH}` : process.env.PATH;
    const ran = spawnSync("bash", [script, "run", ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH, LCB_VERIFY_HOME: runs, PGHOST: join(folder, "no-server") },
      timeout: 30_000,
    });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  const kept = () =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) =>
      path.startsWith("runs"),
    );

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
