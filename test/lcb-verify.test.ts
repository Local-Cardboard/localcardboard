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

describe("lcb-verify.sh launch", () => {
  const script = resolve(".claude/skills/verify-localcardboard/scripts/lcb-verify.sh");
  const migrations = readdirSync("drizzle", { withFileTypes: true }).filter((entry) =>
    entry.isDirectory(),
  ).length;
  const fakePostgres = {
    createdb: `#!/bin/sh
if [ "$1" = -T ]; then
  if [ -n "$FAKE_SOURCE_IN_USE" ]; then
    echo "createdb: error: source database \\"$2\\" is being accessed by other users" >&2
    exit 1
  fi
  shift 2
fi
touch "$FAKE_SERVER/$1"
`,
    dropdb: '#!/bin/sh\nrm "$FAKE_SERVER/$1"\n',
    pg_dump: `#!/bin/sh
if [ -n "$FAKE_DUMP_ERROR" ]; then echo "pg_dump: error: $FAKE_DUMP_ERROR" >&2; exit 1; fi
echo 'CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;'
case " $* " in *" --no-comments "*) ;; *) echo "COMMENT ON EXTENSION pg_trgm IS 'text similarity';" ;; esac
echo 'CREATE TABLE public.card_printing (scryfall_id uuid);'
case " $* " in *" --exclude-table-data=public.spatial_ref_sys "*) ;; *) echo 'COPY public.spatial_ref_sys (srid) FROM stdin;' ;; esac
`,
    psql: `#!/bin/sh
sql=
while [ $# -gt 0 ]; do
  case $1 in -c | -Atc) sql=$2; shift ;; esac
  shift
done
case $sql in
'')
  case $(cat) in
  *'COMMENT ON EXTENSION'*) echo 'ERROR:  must be owner of extension pg_trgm' >&2; exit 3 ;;
  *'COPY public.spatial_ref_sys'*) echo 'ERROR:  permission denied for table spatial_ref_sys' >&2; exit 3 ;;
  esac ;;
*pg_database*) name=\${sql#*datname = \\'}; [ -f "$FAKE_SERVER/\${name%\\'}" ] && echo 1 ;;
*__drizzle_migrations*) echo "$FAKE_MIGRATIONS" ;;
*card_printing*) echo "$FAKE_PRINTINGS" ;;
esac
exit 0
`,
  };
  let folder: string;
  let bin: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-verify-"));
    bin = join(folder, "bin");
    mkdirSync(bin);
    for (const [name, body] of Object.entries(fakePostgres)) {
      writeFileSync(join(bin, name), body, { mode: 0o755 });
    }
    writeFileSync(join(bin, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    mkdirSync(join(folder, "server"));
    writeFileSync(join(folder, "server", "cards"), "");
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const lcbVerify = (args: string[], fake: Record<string, string> = {}) => {
    const ran = spawnSync("bash", [script, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        LCB_VERIFY_HOME: join(folder, "runs"),
        LCB_VERIFY_SOURCE_DB: "cards",
        PGHOST: join(folder, "no-server"),
        FAKE_SERVER: join(folder, "server"),
        FAKE_MIGRATIONS: String(migrations),
        FAKE_PRINTINGS: "110000",
        ...fake,
      },
      timeout: 30_000,
    });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };

  it("copies a source in use with pg_dump, leaving out what only the extensions' owner may write", () => {
    const launched = lcbVerify(["launch"], { FAKE_SOURCE_IN_USE: "1" });
    expect(launched).toMatchObject({ code: 0, stderr: "" });
    expect(launched.stdout).toMatch(/^copied cards to lcb_verify_\w+ with pg_dump/);
  });

  it("drops a copy pg_dump couldn't finish, so the next launch copies again", () => {
    const failed = lcbVerify(["launch"], {
      FAKE_SOURCE_IN_USE: "1",
      FAKE_DUMP_ERROR: "connection to server lost",
    });
    expect(failed.code).not.toBe(0);
    expect(failed.stderr).toContain("pg_dump: error: connection to server lost");
    expect(failed.stdout).not.toContain("rows ");
    expect(lcbVerify(["doctor"])).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("database   MISSING"),
    });
    expect(lcbVerify(["launch"])).toMatchObject({
      code: 0,
      stdout: expect.stringMatching(/^copied cards to lcb_verify_\w+\n/),
    });
  });

  it("fails a copy with no printings, and not an --empty database", () => {
    const empty = lcbVerify(["launch"], { FAKE_PRINTINGS: "0" });
    expect(empty.code).toBe(1);
    expect(empty.stdout).toMatch(/\n {11}NO PRINTINGS: /);
    expect(lcbVerify(["cleanup"]).code).toBe(0);
    expect(lcbVerify(["launch", "--empty"], { FAKE_PRINTINGS: "0" }).code).toBe(0);
  });
});
