import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import fc, { type Arbitrary } from "fast-check";
import { verificationCheckout } from "../verify-checkout";

// Runs the real lcb-verify.sh, one fresh run folder per case, so cases can run side by side.
// Every program that would reach Postgres, npm or a site is a stand-in: none of these laws
// ever touches a verification copy or the card database.

// Each stand-in logs its step, and one named step can fail or be cut off by a kill of the
// whole script, before or after the step does its work.
const STEP = `printf '%s\\n' "$step" >>"$FAKE_PG/steps"
count() {
  nth=0
  while IFS= read -r _s; do [ "$_s" = "$step" ] && nth=$((nth + 1)); done <"$FAKE_PG/steps"
}
stop_at() {
  [ "$STOP_STEP" = "$step" ] && [ "$STOP_HOW" = "$1" ] || return 0
  [ -n "$nth" ] || count
  [ "$STOP_NTH" = "$nth" ] || return 0
  [ "$1" = fail ] || kill -KILL 0
  printf '%s\\n' "$STOP_TEXT" >&2
  exit "$STOP_CODE"
}
nth=
stop_at before
stop_at fail
`;

const PSQL = `#!/bin/sh
all="$*"
named() { rest=\${all#*"$1"}; echo "\${rest%%"$2"*}"; }
db="$FAKE_PG/copy"
case "$all" in
*pg_stat_database*) step="source version" ;;
*"DROP DATABASE IF EXISTS"*) step=keep ;;
*concat_ws*pg_control_system*) step=plan ;;
*pg_stat_activity*pg_control_system*) step=server ;;
*"CREATE DATABASE"*) step="create from $(named 'TEMPLATE "' '"')" ;;
*"DROP DATABASE"*) step=drop ;;
*"SELECT system_identifier FROM pg_database"*) step="look for $(named "datname = '" "'")" ;;
*pg_control_system*) step=identity ;;
*"FROM pg_database WHERE datname"*) step="look for $(named "datname = '" "'")" ;;
*pg_stat_activity*) step=sessions ;;
*"COMMENT ON DATABASE"*) step=comment ;;
*"to_regclass('drizzle"*) step="look for the ledger" ;;
*__drizzle_migrations*) step="read the ledger" ;;
*"to_regclass('"*) step="look for table $(named "to_regclass('" "'")" ;;
*"count(*) FROM "*) table=\${all##*FROM }; step="count $table" ;;
*file_updated_at*) step="card file" ;;
*" -c "*) step=statement ;;
*) step=restore ;;
esac
. "$FAKE_BIN/step"
case "$step" in
"create from "*)
  count
  if [ -f "$FAKE_PG/$step $nth" ]; then cat "$FAKE_PG/$step $nth" >&2; exit 1; fi
  echo 7:8:9 >"$db"; echo 7:8:9 ;;
drop)
  case "$all" in *"IS DISTINCT FROM '$(cat "$db")'"*) rm "$db" ;; *) echo "ownership changed" >&2; exit 1 ;; esac ;;
"source version")
  now=$(cat "$FAKE_PG/version" 2>/dev/null || echo "1 2 3 4")
  if [ "$(cat "$FAKE_PG/kept" 2>/dev/null)" = "$now" ]; then kept=t; else kept=f; fi
  echo "$now|$kept|\${CAN_CLONE:-t}|\${FAKE_HELD:-f}" ;;
keep) named " IS '" "'" >"$FAKE_PG/kept" ;;
plan) echo 7:8:9 ;;
server)
  if [ -n "$FINISH" ]; then echo 7:8:9 >"$db"; fi
  echo "\${SERVER:-7:9}" ;;
identity)
  if [ -f "$db" ]; then cat "$db"; fi
  if [ -n "$SWAP" ]; then echo "$SWAP" >"$db"; fi ;;
"look for lcb_verify_"*) ;;
"look for the ledger") if [ -f "$FAKE_PG/ledger" ]; then echo t; else echo f; fi ;;
"read the ledger") cat "$FAKE_PG/ledger" ;;
"look for table "*) if [ -f "$FAKE_PG/count \${step#look for table }" ]; then echo t; else echo f; fi ;;
"look for "*) echo "\${FAKE_CLUSTER:-1}" ;;
sessions) if [ -f "$FAKE_PG/sessions" ]; then cat "$FAKE_PG/sessions"; fi ;;
"count "*)
  if [ ! -f "$FAKE_PG/$step" ]; then echo "relation \\"$table\\" does not exist" >&2; exit 1; fi
  cat "$FAKE_PG/$step" ;;
restore) cat >/dev/null ;;
esac
stop_at after
`;

const STAND_INS: Record<string, string> = {
  psql: PSQL,
  git: `#!/bin/sh
case "$*" in *--show-toplevel) printf '%s\\n' "$FAKE_REPO" ;; *HEAD) echo abcdef ;; *) exit 1 ;; esac
`,
  pg_dump: `#!/bin/sh
step=dump
. "$FAKE_BIN/step"
echo "$*" >"$FAKE_PG/dump"
echo "SELECT 1;"
stop_at after
`,
  npm: `#!/bin/sh
step="npm $*"
. "$FAKE_BIN/step"
case "$3" in
db:migrate) cp "$FAKE_PG/journal" "$FAKE_PG/ledger" ;;
import:shops) echo 5 >"$FAKE_PG/count shop" ;;
import:scryfall) echo 9 >"$FAKE_PG/count card_printing" ;;
searchd:snapshot)
  # The daemon the test answers for takes the run's socket now, as the build ends.
  if [ -S "\${6%/*}/next.sock" ]; then mv "\${6%/*}/next.sock" "\${6%/*}/search.sock"; fi ;;
esac
stop_at after
`,
  // Any other program: prints what the test gave it and passes on its exit code.
  tool: `#!/bin/sh
step="tool $*"
. "$FAKE_BIN/step"
env -0 >"$FAKE_PG/env"
if [ -f "$FAKE_PG/out" ]; then cat "$FAKE_PG/out"; cat "$FAKE_PG/err" >&2; fi
exit "\${TOOL_CODE:-0}"
`,
  // Loading Drizzle takes longer than the rest of a launch, so most laws compare the lists here.
  node: `#!/bin/sh
if [ "$1" = src/tools/migration-status.ts ] && [ -z "$REAL_MIGRATIONS" ]; then
  [ "$(cat)" != "$(cat "$FAKE_PG/journal")" ] || exit 0
  echo "STALE"
  [ "$4" = launch ]
  exit
fi
case "$1" in *vitest*) step="node $*"; . "$FAKE_BIN/step"; exit 0 ;; esac
exec "${process.execPath}" "$@"
`,
  // The script waits by the fifth of a second. Its stand-ins answer at once.
  date: `#!/bin/sh
if [ -n "$FAKE_NOW" ]; then exec /bin/date -d "@$FAKE_NOW" "$@"; fi
exec /bin/date "$@"
`,
  npx: `#!/bin/sh
step="npx $*"
. "$FAKE_BIN/step"
exit 1
`,
  sleep: "#!/bin/sh\nexec /bin/sleep 0.005\n",
};

/**
 * Lowercases as tr does in a Turkish locale, where I has no one-byte lowercase. CI and most
 * machines lack that locale, and tr then works as in C.
 */
export const TURKISH_TR = `#!/bin/sh
case "$LC_ALL $1" in tr_TR*"[:upper:]") exec /usr/bin/tr A-HJ-Z a-hj-z ;; esac
exec /usr/bin/tr "$@"
`;

export type Stop = { step: string; nth: number; how: "fail" | "before" | "after" };
type Env = Record<string, string | undefined>;
export interface Result {
  code: number | null;
  /** Standard output, byte for byte. */
  raw: Buffer;
  stdout: string;
  stderr: string;
}
export type Copy = ReturnType<ReturnType<typeof verifier>["copy"]>;

export function verifier(standIns: Record<string, string> = {}) {
  const { checkout, state, cleanup } = verificationCheckout({ psql: "echo 1\n" });
  const root = join(checkout, "../../..");
  const bin = join(root, "bin");
  for (const file of ["call.mjs", "card-database-tests.mjs"]) {
    const source = new URL(`../../src/tools/${file}`, import.meta.url);
    copyFileSync(source, join(checkout, "src/tools", file));
  }
  writeFileSync(join(bin, "step"), STEP);
  for (const [name, body] of Object.entries({ ...STAND_INS, ...standIns })) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  const name = basename(dirname(state));
  let copies = 0;

  /** A run of its own, before launch. */
  function copy(at?: string) {
    copies++;
    const home = at ?? join(root, `runs ${copies}`);
    const pg = join(root, `pg ${copies}`);
    mkdirSync(pg, { recursive: true });
    const run = join(home, name);
    const file = (path: string) => join(pg, path);
    const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
    writeFileSync(file("journal"), "first 1\n");
    for (const table of ["shop", "card_printing", "stock_line", "import_run"]) {
      writeFileSync(file(`count ${table}`), "3\n");
    }

    const script = join(checkout, "src/tools/lcb-verify.sh");
    const start = (args: string[], env?: Env, stop?: Stop) =>
      exec("bash", [script, ...args], env, stop);
    function exec(program: string, args: string[], env: Env = {}, stop?: Stop) {
      const child = spawn(program, args, {
        cwd: checkout,
        // A group of its own, so a step can kill the script and all it started.
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          NODE_ENV: "test",
          PATH: `${bin}:${process.env.PATH}`,
          HOME: root,
          LCB_VERIFY_HOME: home,
          LCB_VERIFY_LOCKS: join(pg, "locks"),
          FAKE_BIN: bin,
          FAKE_PG: pg,
          FAKE_REPO: join(checkout, "../.."),
          ...(stop && { STOP_STEP: stop.step, STOP_NTH: `${stop.nth}`, STOP_HOW: stop.how }),
          ...env,
        },
      });
      const text = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
      child.stdout.on("data", (chunk: Buffer) => text.stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => text.stderr.push(chunk));
      return new Promise<Result>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", (code) =>
          resolve({
            code,
            raw: Buffer.concat(text.stdout),
            stdout: Buffer.concat(text.stdout).toString(),
            stderr: Buffer.concat(text.stderr).toString(),
          }),
        );
      });
    }
    return {
      home,
      run,
      pg,
      state: join(run, "state"),
      socket: join(run, "search.sock"),
      start,
      exec,
      write: (path: string, text: string | Uint8Array) => writeFileSync(file(path), text),
      read: (path: string) => read(file(path)),
      /** The database the stand-in holds: "system:database:owner", or undefined. */
      database: () => read(file("copy"))?.trim(),
      savedState: () => read(join(run, "state")),
      /** Writes the state file of a run whose database is there. */
      launched(fields = "", id = "7:8:9") {
        mkdirSync(run, { recursive: true });
        writeFileSync(join(run, "state"), `DB_ID=${id}\nMODE=clone\nHEAD=abcdef\n${fields}`);
        writeFileSync(file("copy"), `${id}\n`);
        writeFileSync(file("ledger"), "first 1\n");
      },
      steps: () => (read(file("steps")) ?? "").split("\n").filter(Boolean),
      clearSteps: () => writeFileSync(file("steps"), ""),
    };
  }
  const held: ChildProcess[] = [];
  return {
    checkout,
    root,
    bin,
    name,
    copy,
    /** A live process of this checkout, as a daemon or a site of the run would be. */
    hold(env: Env = {}) {
      const child = spawn("/bin/sleep", ["600"], {
        cwd: checkout,
        detached: true,
        stdio: "ignore",
        env: { NODE_ENV: "test", ...env },
      });
      held.push(child);
      return child.pid!;
    },
    cleanup() {
      for (const child of held) child.kill("SIGKILL");
      cleanup();
    },
  };
}

/** Each step with how many times it had come up, to stop at any one of them. */
export function numbered(steps: string[]) {
  return steps.map((step, i) => ({
    step,
    nth: steps.slice(0, i + 1).filter((other) => other === step).length,
  }));
}

/** Each case starts several programs, so shrinking a failure takes far longer than a pass. */
export const SLOW = { timeout: 60_000 };

/** A property whose cases run side by side, four to a run, as each starts several programs. */
export const together = <T>(cases: Arbitrary<T>, check: (value: T) => Promise<void>) =>
  fc.asyncProperty(fc.array(cases, { minLength: 4, maxLength: 4 }), (four) => each(four, check));

/**
 * Runs every case, a few at a time. A failure starts no more, but waits for those still
 * running, which would write into folders that cleanup removes.
 */
export async function each<T>(cases: T[], check: (value: T) => Promise<void>) {
  const queue = [...cases];
  const ends = await Promise.allSettled(
    Array.from({ length: 6 }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        try {
          await check(next);
        } catch (error) {
          queue.length = 0;
          throw error;
        }
      }
    }),
  );
  const failed = ends.find((end) => end.status === "rejected");
  if (failed) throw failed.reason;
}
