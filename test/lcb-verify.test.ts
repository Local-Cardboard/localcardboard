import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isTestArgv, isTestCommand } from "../src/tools/card-database-tests.mjs";

describe("isTestCommand", () => {
  it("knows a test command behind settings and wrappers, and nothing else", () => {
    for (const command of [
      "FOO=1 npm test",
      "PGHOST=/x env -i FOO=1 timeout -k 5 600 npx vitest run",
      "npm -s test",
      "npx -y vitest",
      "node node_modules/vitest/vitest.mjs run",
      "/abs/node_modules/.bin/vitest",
      "2>/dev/null npm test",
      "npm 2>/dev/null test",
      "npm run 2>/dev/null test",
      'env -S "npm test"',
      "env -iu FOO npm test",
      "timeout -vk 5 60 npm test",
      "xargs -s 100 npm test",
      "busybox sh -c 'npm test'",
      'env --split-string="npm test"',
      'env -S "npm\\_test"',
      "$'n\\x70m' test",
      "cat <<EOF\n$(npm test)\nEOF",
      "cat <<-EOF\n\t`npx vitest run`\n\tEOF",
      "bash -c 'cat <<EOF\n$(npm test)\nEOF'",
    ]) {
      expect.soft(isTestCommand(command), command).toBe(true);
    }
    for (const command of [
      "FOO=1 npm run search -- bolt",
      "echo npm test",
      "cat vitest.config.ts",
      "npx vitest-preview",
      "npm run test:e2e",
      "command -p -v npm test",
      "busybox ls",
      'env --split-string="npm run search bolt"',
      "env --version npm test",
      "cat <<'EOF'\n$(npm test)\nEOF",
      "cat <<EOF\n\\$(npm test)\nEOF",
      "cat <<EOF\nnpm test\nEOF",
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
      ["npm", "test", "--", "test/glossary.test.ts"],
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
      ["timeout", "-vk", "5", "60", "npm", "test"],
      ["env", "-S", "npm test"],
      ["env", "-iu", "FOO", "npm", "test"],
      ["xargs", "-s", "100", "npm", "test"],
      ["bash", "-c", "npm test"],
      ["bash", "-c", '"/usr/bin/npm" test'],
      ["bash", "-c", '"/usr/bin/npm" --prefix "/tmp/Local Cardboard" test'],
      ["sh", "-ec", "echo hi && npx vitest run"],
      ["bash", "-euo", "pipefail", "-c", "cd x; npm t"],
      ["env", "FOO=1", "/bin/bash", "-lc", "timeout 60 npm test"],
      ["busybox", "sh", "-c", "npm test"],
      ["env", "--split-string=npm test"],
      ["env", "-S", "npm\\_test"],
      ["env", "-iS", "FOO=1\\_npm\\_test"],
      ["bash", "-c", "$'n\\x70m' test"],
      ["bash", "-c", "$'n\\160m' test"],
      ["bash", "-c", "$'n\\u0070m' test"],
      ["bash", "-c", "$'n\\U00000070m' test"],
      ["bash", "-c", "$'npm\\x00extra' test"],
      ["bash", "-c", '$"npm" test'],
      ["bash", "-c", "cat <<EOF\n$(npm test)\nEOF"],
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
      ["npm", "run", "suggest", "--", "bolt"],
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
      ["command", "-p", "-v", "npm", "test"],
      ["busybox", "ls"],
      ["env", "--split-string=npm run search bolt"],
      ["env", "--version", "npm", "test"],
      ["env", "--help", "npm", "test"],
      ["env", "-S", "echo hi\\cnpm test"],
      ["env", "-S", "'npm\\_test'"],
      ["bash", "-c", "cat <<'EOF'\n$(npm test)\nEOF"],
    ]) {
      expect.soft(isTestArgv(argv), argv.join(" ")).toBe(false);
    }
  });
});

const script = resolve("src/tools/lcb-verify.sh");
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const name = basename(root)
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "_");
const runDatabase = `lcb_verify_${name}`;
// A run of lcb-verify that printed only `stderr` and exited with 1.
const failed = (stderr: string) => ({ code: 1, stdout: "", stderr });

describe("lcb-verify.sh", () => {
  const refusal =
    "lcb-verify: run refuses test commands: tests reset the tables they touch; run npm test outside lcb-verify\n";
  let folder: string;
  let runs: string;
  let bin: string;
  let sites: number[];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lcb-verify-"));
    runs = join(folder, "runs");
    bin = join(folder, "bin");
    sites = [];
    mkdirSync(bin);
    writeFileSync(
      join(bin, "psql"),
      '#!/bin/sh\ncase "$*" in\n*pg_database*) [ -z "$FAKE_DATABASE" ] || echo 1 ;;\n*) echo "ran psql $*" ;;\nesac\n',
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
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    rmSync(folder, { recursive: true, force: true });
  });

  const lcbVerify = (
    args: string[],
    {
      database = true,
      extraEnv = {},
    }: { database?: boolean; extraEnv?: Record<string, string> } = {},
  ) => {
    const ran = spawnSync("bash", [script, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_DATABASE: database ? "1" : "",
        LCB_VERIFY_HOME: runs,
        PGHOST: join(folder, "no-server"),
        ...extraEnv,
      },
      timeout: 30_000,
    });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  const run = (
    args: string[],
    options?: { database?: boolean; extraEnv?: Record<string, string> },
  ) => lcbVerify(["run", ...args], options);
  const kept = () =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((path) =>
      path.startsWith("runs"),
    );
  const runFolder = () => join(runs, name);

  const startSite = (cwd: string) => {
    const started = [
      "setsid sh -c 'sleep 60 & exec sleep 60' </dev/null >/dev/null 2>&1 &",
      'until [ "$(pgrep -g $! | wc -l)" = 2 ]; do sleep 0.05; done',
      "echo $!",
    ].join("\n");
    const pid = Number(
      execFileSync("bash", ["-c", started], { cwd, encoding: "utf8", timeout: 5000 }),
    );
    sites.push(pid);
    return pid;
  };
  const group = (pgid: number) =>
    spawnSync("pgrep", ["-g", String(pgid)], { encoding: "utf8" })
      .stdout.split("\n")
      .filter(Boolean)
      .map(Number);
  const running = (pid: number) => {
    try {
      return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
      return false;
    }
  };
  const launched = (sitePid: number, more = "") => {
    mkdirSync(join(runFolder(), "evidence"), { recursive: true });
    writeFileSync(
      join(runFolder(), "state"),
      `MODE=empty\nHEAD=0000000\nWEB_PID=${sitePid}\nWEB_PORT=3100\n${more}`,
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
        ["npx", "vitest", "run", "test/glossary.test.ts"],
        ["bash", "-c", "npm test"],
      ]) {
        expect(run(["bad", "--", ...command])).toEqual(failed(refusal));
      }
      expect(kept()).toEqual([]);
    });

    it("refuses a test command before looking for the run's database", () => {
      expect(run(["bad", "--", "npm", "test"], { database: false })).toEqual(failed(refusal));
    });

    it("runs any other command and keeps its evidence", () => {
      expect(run(["ok", "--", "echo", "hello"])).toMatchObject({ code: 0, stdout: "hello\n" });
      const files = kept().filter((path) => path.endsWith(".txt"));
      expect(files).toEqual([expect.stringMatching(/\/evidence\/01-ok\.txt$/)]);
      expect(readFileSync(join(folder, files[0] ?? ""), "utf8")).toMatch(
        /^\$ echo hello\n[\s\S]*\nsearch daemon: none in this run, so Postgres answers every search\n[\s\S]*--- stdout ---\nhello\n/,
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
    expect(lcbVerify(["sql", "shop-rows"])).toEqual(
      failed("lcb-verify: sql takes a label and one statement\n"),
    );
  });

  it("env names the run's database for a shell, and clears LCB_SEARCH_SOCKET on a Postgres-only run", () => {
    expect(lcbVerify(["env"])).toEqual({
      code: 0,
      stdout: `export PGHOST=${join(folder, "no-server")} DATABASE_URL=postgresql:///${runDatabase} LCB_SEARCH_SOCKET=\n`,
      stderr: "",
    });
    expect(
      run(["no-socket", "--", "sh", "-c", 'printf "%s" "$LCB_SEARCH_SOCKET"'], {
        extraEnv: { LCB_SEARCH_SOCKET: "/tmp/other-daemon.sock" },
      }),
    ).toMatchObject({ code: 0, stdout: "" });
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

  describe("with a search daemon", () => {
    const framing = `
      const net = require("node:net");
      const frame = (value) => {
        const body = Buffer.from(JSON.stringify(value));
        const head = Buffer.alloc(4);
        head.writeUInt32LE(body.length);
        return Buffer.concat([head, body]);
      };
      const onFrames = (socket, take) => {
        let got = Buffer.alloc(0);
        socket.on("data", (chunk) => {
          got = Buffer.concat([got, chunk]);
          while (got.length >= 4 && got.length >= 4 + got.readUInt32LE(0)) {
            const length = got.readUInt32LE(0);
            take(JSON.parse(got.toString("utf8", 4, 4 + length)));
            got = got.subarray(4 + length);
          }
        });
      };`;
    const fakeDaemon = `${framing}
      let served = 0;
      net.createServer((socket) =>
        onFrames(socket, ({ id }) => socket.write(frame({ id, ok: true, served: served++ }))),
      ).listen(process.argv[2]);`;
    const fakeClient = `${framing}
      const [path, count] = process.argv.slice(2);
      let left = Number(count);
      const socket = net.connect({ path });
      socket.on("connect", () => {
        for (let id = 1; id <= left; id++) socket.write(frame({ id, op: "search" }));
      });
      onFrames(socket, () => --left === 0 && socket.end());`;
    const socket = () => join(runFolder(), "search.sock");
    const evidence = (file: string) => readFileSync(join(runFolder(), "evidence", file), "utf8");

    beforeEach(() => {
      mkdirSync(runFolder(), { recursive: true });
      writeFileSync(join(runFolder(), "state"), "SEARCH_VIA=daemon\n");
      writeFileSync(join(folder, "daemon.cjs"), fakeDaemon);
      writeFileSync(join(folder, "client.cjs"), fakeClient);
    });

    it("sends commands to its socket, and says so to a shell", () => {
      expect(run(["socket", "--", "sh", "-c", 'echo "$LCB_SEARCH_SOCKET"'])).toMatchObject({
        code: 0,
        stdout: `${socket()}\n`,
      });
      expect(lcbVerify(["env"]).stdout).toBe(
        `export PGHOST=${join(folder, "no-server")} DATABASE_URL=postgresql:///${runDatabase} LCB_SEARCH_SOCKET=${socket()}\n`,
      );
    });

    it("notes in the evidence how many requests the daemon answered during a command, or that it wasn't answering", () => {
      const ask = (requests: number) => [
        process.execPath,
        join(folder, "client.cjs"),
        socket(),
        String(requests),
      ];
      expect(run(["down", "--", "true"]).code).toBe(0);
      expect(evidence("01-down.txt")).toContain(
        `\nsearch daemon: not answering on ${socket()}, so Postgres answered any search`,
      );
      const daemon = spawn(process.execPath, [join(folder, "daemon.cjs"), socket()], {
        detached: true,
        stdio: "ignore",
      });
      sites.push(daemon.pid ?? 0);
      execFileSync("sh", ["-c", 'until [ -S "$1" ]; do sleep 0.05; done', "sh", socket()], {
        timeout: 5000,
      });
      expect(run(["two", "--", ...ask(2)]).code).toBe(0);
      expect(evidence("02-two.txt")).toContain(
        "\nsearch daemon: sent 2 replies during this command (counts busy and error replies too)\n",
      );
      expect(run(["none", "--", "true"]).code).toBe(0);
      expect(evidence("03-none.txt")).toContain(
        "\nsearch daemon: sent 0 replies during this command (counts busy and error replies too)\n",
      );
    });
  });

  describe("cleanup", () => {
    it("stops the dev site's and the daemon's process groups, drops the database and keeps only the evidence", () => {
      const site = startSite(root);
      const daemon = startSite(root);
      const members = [...group(site), ...group(daemon)];
      expect(members).toHaveLength(4);
      launched(site, `SEARCH_VIA=daemon\nDAEMON_PID=${daemon}\n`);
      for (const file of [
        "search.sock",
        "search.sock.lock",
        "search.lcb-snap.bin",
        "search.lcb-snap.bin.lock",
      ]) {
        writeFileSync(join(runFolder(), file), "");
      }
      expect(lcbVerify(["cleanup"])).toEqual({
        code: 0,
        stdout: [
          `stopped the dev site (process group ${site})`,
          `stopped the search daemon (process group ${daemon})`,
          `ran ${join(bin, "dropdb")} ${runDatabase}`,
          `dropped ${runDatabase}`,
          `evidence kept in ${join(runFolder(), "evidence")}`,
          "",
        ].join("\n"),
        stderr: "",
      });
      expect(members.filter(running)).toEqual([]);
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
      expect(group(other).filter(running)).toHaveLength(2);
    });
  });
});

describe("lcb-verify.sh launch", () => {
  const migrations = readdirSync("drizzle", { withFileTypes: true }).filter((entry) =>
    entry.isDirectory(),
  ).length;
  const noFreeSlot =
    'connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  remaining connection slots are reserved for roles with the SUPERUSER attribute';
  const fakePostgres = {
    createdb: `#!/bin/sh
echo "createdb $*" >>"$FAKE_COPIES"
if [ "$1" = -T ]; then
  if [ -n "$FAKE_TEMPLATE_COPY_ERROR" ]; then
    echo "createdb: error: database creation failed: ERROR:  $FAKE_TEMPLATE_COPY_ERROR" >&2
    exit 1
  fi
  tries=$(grep -c '^createdb -T' "$FAKE_COPIES")
  if [ "$FAKE_REFUSED_TEMPLATE_COPIES" = always ] || [ "$tries" -le "\${FAKE_REFUSED_TEMPLATE_COPIES:-0}" ]; then
    echo "createdb: error: source database \\"$2\\" is being accessed by other users" >&2
    exit 1
  fi
  shift 2
fi
touch "$FAKE_SERVER/$1"
[ -z "$FAKE_SLOTS_TAKEN_AFTER_COPY" ] || touch "$FAKE_SLOTS_TAKEN"
`,
    dropdb: `#!/bin/sh
if [ -n "$FAKE_DROP_ERROR" ]; then echo "dropdb: error: $FAKE_DROP_ERROR" >&2; exit 1; fi
rm "$FAKE_SERVER/$1"
`,
    pg_dump: `#!/bin/sh
echo pg_dump >>"$FAKE_COPIES"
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
refuse() { echo 'psql: error: ${noFreeSlot}' >&2; exit 2; }
[ ! -f "$FAKE_SLOTS_TAKEN" ] || refuse
[ -z "$FAKE_REFUSED_SQL" ] || case $sql in $FAKE_REFUSED_SQL) refuse ;; esac
for table in $FAKE_UNMADE_TABLES; do
  case $sql in
  *"to_regclass('$table')"*) echo f; exit 0 ;;
  *"FROM $table"*) echo "ERROR:  relation \\"$table\\" does not exist" >&2; exit 1 ;;
  esac
done
case $sql in
'')
  case $(cat) in
  *'COMMENT ON EXTENSION'*) echo 'ERROR:  must be owner of extension pg_trgm' >&2; exit 3 ;;
  *'COPY public.spatial_ref_sys'*) echo 'ERROR:  permission denied for table spatial_ref_sys' >&2; exit 3 ;;
  esac ;;
*pg_stat_activity*) [ -z "$FAKE_SESSIONS" ] || printf '%s\\n' "$FAKE_SESSIONS" ;;
*'COMMENT ON DATABASE'*)
  name=\${sql#*\\"}; name=\${name%%\\"*}; label=\${sql#*\\'}; label=\${label%\\'}
  printf %s "$label" >"$FAKE_SERVER/$name" ;;
*pg_database*) name=\${sql#*datname = \\'}; [ -f "$FAKE_SERVER/\${name%\\'}" ] && echo 1 ;;
*to_regclass*) echo t ;;
*import_run*) [ -z "$FAKE_CARD_FILE" ] || echo "$FAKE_CARD_FILE" ;;
*__drizzle_migrations*) echo "$FAKE_MIGRATIONS" ;;
*card_printing*) echo "$FAKE_PRINTINGS" ;;
*'FROM shop'*) echo 16 ;;
*'FROM stock_line'*) echo 2400 ;;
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
    for (const [tool, body] of Object.entries(fakePostgres)) {
      writeFileSync(join(bin, tool), body, { mode: 0o755 });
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
        FAKE_COPIES: join(folder, "copies.log"),
        FAKE_SLOTS_TAKEN: join(folder, "slots-taken"),
        FAKE_MIGRATIONS: String(migrations),
        FAKE_PRINTINGS: "110000",
        FAKE_CARD_FILE: "2026-11-04, 23 days old",
        ...fake,
      },
      timeout: 30_000,
    });
    return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  const copies = () => readFileSync(join(folder, "copies.log"), "utf8").split("\n").filter(Boolean);
  const templateCopy = `createdb -T cards ${runDatabase}`;

  it("asks for a template copy again while the source is in use, up to four times", () => {
    expect(lcbVerify(["launch"], { FAKE_REFUSED_TEMPLATE_COPIES: "3" })).toMatchObject({
      code: 0,
      stdout: expect.stringMatching(new RegExp(`^copied cards to ${runDatabase}\n`)),
      stderr: "",
    });
    expect(copies()).toEqual(Array(4).fill(templateCopy));
  });

  it("copies a source still in use with pg_dump, after naming the sessions connected to it", () => {
    const launched = lcbVerify(["launch"], {
      FAKE_REFUSED_TEMPLATE_COPIES: "always",
      FAKE_SESSIONS: [
        "4242|2026-11-27 01:13:05|pg_dump",
        "4317|2026-11-27 01:13:40|",
        "4388|2026-11-27 01:13:52|psql|me",
      ].join("\n"),
    });
    expect(launched).toMatchObject({ code: 0, stderr: "" });
    expect(launched.stdout.split("\n").slice(0, 5)).toEqual([
      "cards is in use, so launch copies it with pg_dump (1 to 1.5 minutes). Connected to it:",
      "  pid 4242  pg_dump  since 2026-11-27 01:13:05",
      "  pid 4317  (no name)  since 2026-11-27 01:13:40",
      "  pid 4388  psql|me  since 2026-11-27 01:13:52",
      `copied cards to ${runDatabase} with pg_dump (the source was in use)`,
    ]);
    expect(copies()).toEqual([
      ...Array(4).fill(templateCopy),
      `createdb ${runDatabase}`,
      "pg_dump",
    ]);
  });

  it("drops a copy pg_dump couldn't finish, so the next launch copies again", () => {
    const failed = lcbVerify(["launch"], {
      FAKE_REFUSED_TEMPLATE_COPIES: "always",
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

  it("stops with createdb's own error when a template copy fails for a reason other than the source being in use", () => {
    expect(
      lcbVerify(["launch"], {
        FAKE_TEMPLATE_COPY_ERROR: 'permission denied to copy database "cards"',
      }),
    ).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        'createdb: error: database creation failed: ERROR:  permission denied to copy database "cards"',
        `lcb-verify: createdb couldn't copy cards to ${runDatabase} (its error is above)`,
        "",
      ].join("\n"),
    });
    expect(copies()).toEqual([templateCopy]);
  });

  it("stops with Postgres's refusal while every connection slot is taken, and calls no database missing", () => {
    const database = join(folder, "server", runDatabase);
    writeFileSync(database, "development");
    writeFileSync(join(folder, "slots-taken"), "");
    for (const command of ["launch", "doctor", "cleanup"]) {
      const refused = lcbVerify([command]);
      expect.soft(refused.code, command).toBe(1);
      expect.soft(refused.stdout, command).not.toMatch(/MISSING|dropped/);
      expect
        .soft(refused.stderr, command)
        .toBe(
          [
            `psql: error: ${noFreeSlot}`,
            `lcb-verify: couldn't ask Postgres whether ${runDatabase} is there (psql's error is above)`,
            "",
          ].join("\n"),
        );
    }
    expect(existsSync(database)).toBe(true);
    rmSync(join(folder, "slots-taken"));
    expect(lcbVerify(["cleanup"])).toMatchObject({
      code: 0,
      stdout: expect.stringContaining(`dropped ${runDatabase}\n`),
    });
    expect(existsSync(database)).toBe(false);
  });

  const refusal = [`psql: error: ${noFreeSlot}`, expect.stringMatching(/^lcb-verify: /), ""];

  it.each([
    ["--empty", "shops", "*FROM shop*"],
    ["--fresh", "printings", "*FROM card_printing*"],
  ])(
    "launch %s stops with Postgres's refusal when it can't count the %s, instead of skipping their import",
    (mode, _, statement) => {
      const refused = lcbVerify(["launch", mode], { FAKE_REFUSED_SQL: statement });
      expect(refused).toMatchObject({
        code: 1,
        stdout: `created the empty database ${runDatabase}\n`,
      });
      expect(refused.stderr.split("\n")).toEqual(refusal);
    },
  );

  it.each([
    ["migrations", "*FROM drizzle.__drizzle_migrations*"],
    ["printings", "*FROM card_printing*"],
    ["shops", "*FROM shop*"],
    ["stock lines", "*FROM stock_line*"],
    ["card file's date", "*FROM import_run*"],
  ])(
    "doctor fails with Postgres's refusal when it can't count the %s, and gives no advice from that count",
    (_, statement) => {
      expect(lcbVerify(["launch"]).code).toBe(0);
      const refused = lcbVerify(["doctor"], { FAKE_REFUSED_SQL: statement });
      expect(refused.code).toBe(1);
      expect(refused.stderr.split("\n")).toEqual(refusal);
      expect(refused.stdout).not.toMatch(/\?|STALE|NO PRINTINGS/);
    },
  );

  it("doctor shows ? for each table no migration has made yet, and says to migrate", () => {
    const unmigrated = {
      FAKE_UNMADE_TABLES: "drizzle.__drizzle_migrations card_printing shop stock_line import_run",
    };
    writeFileSync(join(bin, "npm"), "#!/bin/sh\nexit 1\n");
    expect(lcbVerify(["launch", "--empty"], unmigrated).code).toBe(1);
    const doctor = lcbVerify(["doctor"], unmigrated);
    expect(doctor).toMatchObject({ code: 1, stderr: "" });
    expect(doctor.stdout.split("\n").slice(2, 6)).toEqual([
      `database   ${runDatabase} (empty), migrations ? applied of ${migrations} in this checkout`,
      "           STALE: run 'launch' again to migrate",
      "rows       printings ? shops ? stock lines ?",
      "card file  ?",
    ]);
  });

  it("doctor fails while the run's search daemon is down, and says Postgres answers instead", () => {
    expect(lcbVerify(["launch"]).code).toBe(0);
    const run = join(folder, "runs", name);
    writeFileSync(join(run, "state"), "SEARCH_VIA=daemon\n", { flag: "a" });
    const doctor = lcbVerify(["doctor"]);
    expect(doctor.code).toBe(1);
    expect(doctor.stdout).toContain(
      `\nsearch     daemon DOWN: nothing answers on ${join(run, "search.sock")}, so Postgres answers with a warning ('daemon start' starts it)\n`,
    );
  });

  it("doctor names the date and age of the card file the printings came from, or says none was loaded", () => {
    expect(lcbVerify(["launch"]).code).toBe(0);
    expect(lcbVerify(["doctor"]).stdout).toContain(
      "\ncard file  Scryfall's of 2026-11-04, 23 days old\n",
    );
    expect(lcbVerify(["doctor"], { FAKE_CARD_FILE: "" }).stdout).toContain(
      "\ncard file  none loaded\n",
    );
  });

  it("launch and doctor stop with psql's error for a table missing once every migration has run", () => {
    const missing = [
      'ERROR:  relation "shop" does not exist',
      expect.stringMatching(/^lcb-verify: /),
      "",
    ];
    const launched = lcbVerify(["launch", "--empty"], { FAKE_UNMADE_TABLES: "shop" });
    expect(launched).toMatchObject({
      code: 1,
      stdout: `created the empty database ${runDatabase}\n`,
    });
    expect(launched.stderr.split("\n")).toEqual(missing);
    const doctor = lcbVerify(["doctor"], { FAKE_UNMADE_TABLES: "shop" });
    expect(doctor.code).toBe(1);
    expect(doctor.stderr.split("\n")).toEqual(missing);
    expect(doctor.stdout).not.toMatch(/\?|STALE/);
  });

  it.each([
    ["after a template copy, before its label", { FAKE_SLOTS_TAKEN_AFTER_COPY: "1" }, noFreeSlot],
    [
      "in a pg_dump copy whose drop was refused too",
      {
        FAKE_REFUSED_TEMPLATE_COPIES: "always",
        FAKE_DUMP_ERROR: "connection to server lost",
        FAKE_DROP_ERROR: noFreeSlot,
      },
      "pg_dump: error: connection to server lost",
    ],
  ])("keeps no database whose launch was cut off %s", (_, fake, reason) => {
    const cutOff = lcbVerify(["launch"], fake);
    expect(cutOff.code).not.toBe(0);
    expect(cutOff.stderr).toContain(reason);
    rmSync(join(folder, "slots-taken"), { force: true });
    expect(lcbVerify(["launch"])).toEqual(
      failed(
        `lcb-verify: database ${runDatabase} is there, but the launch that made it didn't finish: run 'cleanup', then 'launch'\n`,
      ),
    );
    expect(lcbVerify(["cleanup"])).toMatchObject({ code: 0 });
    expect(lcbVerify(["launch"])).toMatchObject({
      code: 0,
      stdout: expect.stringContaining(`\ndatabase   ${runDatabase} (clone), migrations `),
    });
    expect(readFileSync(join(folder, "server", runDatabase), "utf8")).toBe("development");
  });
});
