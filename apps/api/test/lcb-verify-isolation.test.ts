import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "./git-fixture";
import { onLinux } from "./linux-only";
import { copyVerificationTools, FAST_VERIFY_SLEEP } from "./verify-checkout";

const linux = onLinux("lcb-verify-isolation.test.ts", "lcb-verify.sh");

const FAKES: Record<string, string> = {
  psql: `#!/bin/sh
db=
prev=
for arg; do
  [ "$prev" = -d ] && db=$arg
  prev=$arg
  sql=$arg
done
if [ "$db" != postgres ] && [ ! -d "$FAKE_PG/$db" ]; then
  echo "psql: error: database \\"$db\\" does not exist" >&2
  exit 2
fi
case "$*" in
*concat_ws*) echo 1:42:10; exit 0 ;;
*pg_stat_activity*pg_control_system*)
  case $FAKE_PG in */pg) echo 1 ;; *) echo 2 ;; esac
  exit 0 ;;
*"SELECT system_identifier FROM pg_database"*)
  all="$*"
  name=\${all#*"datname = '"}
  [ ! -d "$FAKE_PG/\${name%%"'"*}" ] || echo 1
  exit 0 ;;
*pg_control_system*)
  name="$*"
  name=\${name#*"datname = '"}
  name=\${name%%"'"*}
  dir="$FAKE_PG/$name"
  case "$*" in
  *'TEMPLATE "busy"'*) echo "is being accessed by other users" >&2; exit 1 ;;
  *"CREATE DATABASE"*)
    mkdir "$dir" || exit 1
    echo 1:42:10 >"$dir/id" ;;
  esac
  [ -d "$dir" ] || exit 0
  id=$(cat "$dir/id") || exit 1
  case "$sql" in
  "DROP DATABASE"*)
    case "$*" in
    *"IS DISTINCT FROM '$id'"*) rm -r "$dir" ;;
    *) echo "database ownership changed" >&2; exit 1 ;;
    esac ;;
  *) echo "$id" ;;
  esac
  exit 0 ;;
esac
case "$sql" in
*"COMMENT ON DATABASE"*) if [ "$INTERRUPT" = yes ]; then exit 1; fi ;;
*"FROM pg_database WHERE datname = '"*)
  name=\${sql#*"datname = '"}
  [ ! -d "$FAKE_PG/\${name%"'"}" ] || echo 1 ;;
*to_regclass*) echo f ;;
*"count(*)"*) echo 0 ;;
esac
exit 0
`,
  pg_dump: `#!/bin/sh
if [ -n "$REPLACE" ]; then echo 1:43:10 >"$FAKE_PG/$REPLACE/id"; fi
exit 1
`,
  createdb: `#!/bin/sh
for name; do :; done
mkdir "$FAKE_PG/$name" || exit 1
echo 1:42:10 >"$FAKE_PG/$name/id"
`,
  dropdb: '#!/bin/sh\nrm -r "$FAKE_PG/$1"\n',
  npm: "#!/bin/sh\npwd -P\n",
  sleep: FAST_VERIFY_SLEEP,
  // These isolation tests always leave drizzle/ empty; avoid booting Node+Drizzle on every launch/doctor.
  node: `#!/bin/sh
if [ "$1" = src/tools/migration-status.ts ] && [ -f "$1" ]; then
  printf 'database   %s (%s), migrations 0 applied of 0 in this checkout\\n' "$2" "$3"
  exit 0
fi
exec "${process.execPath}" "$@"
`,
};

const LINUX_SOCKET_PATH_BYTES = 107;

let root: string;
let pg: string;
let home: string;
let bin: string;
let templateGit: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-verify-")));
  pg = join(root, "pg");
  home = join(root, "runs");
  bin = join(root, "bin");
  mkdirSync(pg);
  mkdirSync(bin);
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }
  const templateRepo = join(root, "_git-template");
  mkdirSync(templateRepo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: templateRepo, env: gitFixtureEnv(), stdio: "ignore" });
  git("init", "-q", "--template=");
  git("commit", "-q", "--allow-empty", "-m", "fixture");
  templateGit = join(templateRepo, ".git");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

type Options = { cwd?: string; script?: string; env?: Record<string, string | undefined> };

function checkout(path: string) {
  const folder = join(root, path);
  copyVerificationTools(folder);
  mkdirSync(join(folder, "drizzle"));
  cpSync(templateGit, join(folder, ".git"), { recursive: true });

  function verify(args: string[], options: Options = {}) {
    const result = spawnSync("bash", [options.script ?? "src/tools/lcb-verify.sh", ...args], {
      cwd: options.cwd ?? folder,
      env: {
        ...gitFixtureEnv(),
        PATH: `${bin}:${process.env.PATH}`,
        LCB_VERIFY_HOME: home,
        LCB_VERIFY_LOCKS: join(root, "locks"),
        FAKE_PG: pg,
        ...options.env,
      },
      encoding: "utf8",
    });
    return { code: result.status, out: result.stdout + result.stderr };
  }
  function passes(...args: string[]) {
    const result = verify(args);
    expect(result.code, result.out).toBe(0);
    return result.out;
  }
  function database(options?: Options) {
    const { code, out } = verify(["env"], options);
    expect(code, out).toBe(0);
    return /DATABASE_URL=postgresql:\/\/\/(\S+)/.exec(out)![1]!;
  }
  function runFolder(options?: Options) {
    const { out } = verify(["doctor"], options);
    return /^run folder (.+)$/m.exec(out)![1]!;
  }
  return { folder, verify, passes, database, runFolder };
}

function databases() {
  return readdirSync(pg).sort();
}

describe.runIf(linux)("lcb-verify's run for each checkout", () => {
  it("keeps the run identity but migrates and runs commands in the moved API", () => {
    const copy = checkout("moved");
    const name = copy.database();
    const folder = copy.runFolder();
    const api = join(copy.folder, "apps/api");
    mkdirSync(api, { recursive: true });
    for (const path of ["src", "drizzle"]) renameSync(join(copy.folder, path), join(api, path));
    symlinkSync(
      new URL("../src/tools/card-database-tests.mjs", import.meta.url),
      join(api, "src/tools/card-database-tests.mjs"),
    );
    const options = { script: join(api, "src/tools/lcb-verify.sh") };
    expect(copy.database(options)).toBe(name);
    expect(copy.runFolder(options)).toBe(folder);
    const launch = copy.verify(["launch", "--empty"], options);
    expect(launch.code, launch.out).toBe(0);
    expect(readFileSync(join(folder, "migrate.log"), "utf8").trim()).toBe(api);
    const run = copy.verify(["run", "build", "--", "pwd"], options);
    expect(run.code, run.out).toBe(0);
    expect(run.out.split("\n")[0]).toBe(api);
    expect(copy.verify(["cleanup"], options).code).toBe(0);
    expect(databases()).toEqual([]);
  });

  it("keeps two checkouts with the same folder name apart through launch, doctor and cleanup", () => {
    const first = checkout("primary/Same-name");
    const second = checkout("sibling/Same-name");

    first.passes("launch", "--empty");
    const firstDb = first.database();
    const firstRun = first.runFolder();
    writeFileSync(join(pg, firstDb, "marker"), "keep me");

    const before = second.verify(["doctor"]);
    expect(before.code, before.out).toBe(1);
    expect(before.out).toContain("MISSING");
    expect(second.runFolder()).not.toBe(firstRun);

    second.passes("launch", "--empty");
    const secondDb = second.database();
    expect(secondDb).not.toBe(firstDb);
    expect(existsSync(join(pg, secondDb, "marker"))).toBe(false);

    second.passes("cleanup");
    expect(existsSync(join(pg, firstDb, "marker"))).toBe(true);
    expect(existsSync(join(firstRun, "state"))).toBe(true);
    expect(existsSync(join(firstRun, "migrate.log"))).toBe(true);
    expect(first.passes("doctor")).toContain(`database   ${firstDb} (empty)`);

    first.passes("cleanup");
    expect(databases()).toEqual([]);
  });

  it.each([
    "missing state",
    "old state",
    "duplicate identity",
    "failed identity query",
    "changed owner",
    "replaced database",
  ])("refuses cleanup and relaunch with %s", (problem) => {
    const copy = checkout(problem);
    const target = join(pg, copy.database());
    const run = copy.runFolder();
    const state = join(run, "state");
    const log = join(run, "migrate.log");
    copy.passes("launch", "--empty");
    const original = readFileSync(state, "utf8");
    if (problem === "missing state") rmSync(state);
    if (problem === "old state") writeFileSync(state, "MODE=empty\nHEAD=abcdef\n");
    if (problem === "duplicate identity") writeFileSync(state, original + original);
    if (problem === "failed identity query") rmSync(join(target, "id"));
    if (problem === "changed owner") writeFileSync(join(target, "id"), "1:42:99");
    if (problem === "replaced database") {
      rmSync(target, { recursive: true });
      mkdirSync(target);
      writeFileSync(join(target, "id"), "1:43:10");
    }
    const saved = () => existsSync(state) && readFileSync(state, "utf8");
    const before = saved();
    writeFileSync(log, "recovery");
    try {
      for (const args of [["cleanup"], ["launch", "--empty"], ["doctor"]]) {
        const result = copy.verify(args);
        expect(result.code, result.out).toBe(1);
        expect(result.out).toContain("ownership");
        expect(existsSync(target)).toBe(true);
        expect(saved()).toBe(before);
        expect(readFileSync(log, "utf8")).toBe("recovery");
      }
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });

  it("keeps recovery files when an older run has no DB_ID and another server has no copy", () => {
    const copy = checkout("old-state-other-server");
    const run = copy.runFolder();
    const other = join(root, "empty-server");
    mkdirSync(other);
    copy.passes("launch", "--empty");
    const state = join(run, "state");
    const original = readFileSync(state, "utf8");
    const older = original.replace(/^DB_ID=.*\n/m, "");
    writeFileSync(state, older);
    writeFileSync(join(run, "migrate.log"), "recovery");
    writeFileSync(join(run, "search.lcb-snap.bin"), "snapshot");
    try {
      for (const args of [["cleanup"], ["launch", "--empty"]]) {
        const result = copy.verify(args, { env: { FAKE_PG: other } });
        expect(existsSync(state), result.out).toBe(true);
        expect(result.code, result.out).toBe(1);
        expect(result.out).toContain("ownership");
        expect(readFileSync(state, "utf8")).toBe(older);
        expect(readFileSync(join(run, "migrate.log"), "utf8")).toBe("recovery");
        expect(readFileSync(join(run, "search.lcb-snap.bin"), "utf8")).toBe("snapshot");
        expect(readdirSync(other)).toEqual([]);
      }
    } finally {
      writeFileSync(state, original);
      copy.passes("cleanup");
    }
  });

  it("leaves a genuinely unused checkout alone on cleanup", () => {
    const copy = checkout("unused");
    copy.passes("cleanup");
    expect(existsSync(copy.runFolder())).toBe(false);
    expect(databases()).toEqual([]);
  });

  it("keeps the original run when another server has the same name, database OID and owner", () => {
    const copy = checkout("other-server");
    const other = join(root, "other");
    const name = copy.database();
    const state = join(copy.runFolder(), "state");
    copy.passes("launch", "--empty");
    const original = readFileSync(state, "utf8");
    mkdirSync(other);
    for (const present of [false, true]) {
      if (present) {
        mkdirSync(join(other, name));
        writeFileSync(join(other, name, "id"), "2:42:10");
      }
      for (const args of [["cleanup"], ["launch", "--empty"]]) {
        const result = copy.verify(args, { env: { FAKE_PG: other } });
        expect(result.code, result.out).toBe(1);
        expect(result.out).toContain("ownership");
        expect(existsSync(join(other, name))).toBe(present);
        expect(readFileSync(state, "utf8")).toBe(original);
      }
    }
    copy.passes("cleanup");
    expect(existsSync(join(pg, name))).toBe(false);
    expect(existsSync(state)).toBe(false);
    expect(existsSync(join(other, name))).toBe(true);
  });

  it("cleans up a copy interrupted before its launch mode was recorded", () => {
    const copy = checkout("interrupted");
    const state = join(copy.runFolder(), "state");
    const interrupted = copy.verify(["launch", "--empty"], { env: { INTERRUPT: "yes" } });
    expect(interrupted.code, interrupted.out).toBe(1);
    expect(readFileSync(state, "utf8")).toBe("DB_ID=1:42:10\n");
    const result = copy.verify(["launch"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("didn't finish");
    copy.passes("cleanup");
    expect(existsSync(join(pg, copy.database()))).toBe(false);
    expect(existsSync(state)).toBe(false);
  });

  it.each([false, true])(
    "checks the unfinished copy after pg_dump fails (replaced: %s)",
    (replace) => {
      const copy = checkout("dump-" + replace);
      const name = copy.database();
      const state = join(copy.runFolder(), "state");
      mkdirSync(join(pg, "busy"));
      try {
        const result = copy.verify(["launch"], {
          env: { LCB_VERIFY_SOURCE_DB: "busy", REPLACE: replace ? name : "" },
        });
        expect(result.code, result.out).toBe(1);
        expect(result.out).toContain(replace ? "ownership changed" : "dropped the unfinished");
        expect(existsSync(join(pg, name))).toBe(replace);
        if (replace) {
          expect(readFileSync(state, "utf8")).toBe("DB_ID=1:42:10\n");
          expect(copy.verify(["cleanup"]).code).toBe(1);
        } else {
          copy.passes("launch", "--empty");
          copy.passes("cleanup");
        }
      } finally {
        rmSync(join(pg, "busy"), { recursive: true });
        rmSync(join(pg, name), { recursive: true, force: true });
      }
    },
  );

  it("names each copy and run folder for the whole path, case and punctuation included", () => {
    const long = "Long-Checkout-Name".repeat(11);
    const checkouts = [
      "a/Same-name",
      "b/Same-name",
      "a/same_name",
      "a/same-name",
      "a/SAME.NAME",
      "a/same name",
      `a/${long}-1`,
      `a/${long}-2`,
    ].map(checkout);
    const names = checkouts.map((copy) => copy.database());
    const folders = checkouts.map((copy) => copy.runFolder());

    expect(new Set(names).size).toBe(checkouts.length);
    expect(new Set(folders).size).toBe(checkouts.length);
    for (const name of names) {
      expect(name).toMatch(/^lcb_verify_[a-z0-9_-]+$/);
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(63);
    }
    for (const folder of folders) {
      expect(dirname(folder)).toBe(home);
      expect(folder.slice(home.length + 1)).toMatch(/^[a-z0-9_-]+$/);
    }
    expect(names[0]).toMatch(/^lcb_verify_same_name/);
  });

  it("never adopts a legacy run, even if the older checkout was named after this run", () => {
    const copy = checkout("mix/my-api");
    const legacyName = copy
      .runFolder()
      .slice(home.length + 1)
      .replace(/[^a-z0-9_]/g, "_");
    const legacyDb = join(pg, `lcb_verify_${legacyName}`);
    const legacyRun = join(home, legacyName);
    mkdirSync(legacyDb);
    mkdirSync(legacyRun, { recursive: true });
    writeFileSync(join(legacyRun, "state"), "MODE=empty\nHEAD=abcdef\n");

    try {
      copy.passes("cleanup");
      expect(existsSync(legacyDb)).toBe(true);
      expect(existsSync(join(legacyRun, "state"))).toBe(true);
    } finally {
      rmSync(legacyDb, { recursive: true, force: true });
      rmSync(legacyRun, { recursive: true, force: true });
    }
  });

  it("keeps the daemon's socket path within Linux's limit for a long name under a long home", () => {
    const copy = checkout(`c/${"x".repeat(200)}`);
    const longHome = { LCB_VERIFY_HOME: undefined, HOME: `/home/${"u".repeat(36)}` };
    const folder = copy.runFolder({ env: longHome });
    expect(folder.startsWith(`${longHome.HOME}/lcb-verify/`), folder).toBe(true);
    expect(Buffer.byteLength(`${folder}/search.sock`)).toBeLessThanOrEqual(LINUX_SOCKET_PATH_BYTES);
  });

  it("refuses a long socket before launch creates a copy, while Postgres alone still works", () => {
    const copy = checkout("long-socket");
    const options = { env: { LCB_VERIFY_HOME: join(home, "é".repeat(24)) } };
    const run = copy.runFolder(options);
    expect(Buffer.byteLength(join(run, "search.sock"))).toBeGreaterThan(LINUX_SOCKET_PATH_BYTES);

    try {
      const launch = copy.verify(["launch", "--empty", "--daemon"], options);
      expect(launch.code).toBe(1);
      expect(launch.out).toContain("shorter LCB_VERIFY_HOME");
      expect(databases()).toEqual([]);
      expect(existsSync(run)).toBe(false);

      const plain = copy.verify(["launch", "--empty"], options);
      expect(plain.code, plain.out).toBe(0);
      const start = copy.verify(["daemon", "start"], options);
      expect(start.code).toBe(1);
      expect(start.out).toContain("shorter LCB_VERIFY_HOME");
      expect(databases()).toEqual([copy.database(options)]);
      expect(copy.verify(["doctor"], options).code).toBe(0);
    } finally {
      copy.verify(["cleanup"], options);
    }
  });

  it("finds the same run from any folder, link and locale, and launches it again in place", () => {
    const copy = checkout("d/Mixed-Case.Name");
    const link = join(root, "d/link");
    symlinkSync(copy.folder, link);
    const name = copy.database();
    const elsewhere: Options[] = [
      { cwd: join(copy.folder, "src"), script: "tools/lcb-verify.sh" },
      { cwd: "/", script: join(copy.folder, "src/tools/lcb-verify.sh") },
      { cwd: link, script: join(link, "src/tools/lcb-verify.sh") },
      { env: { LC_ALL: "C" } },
      { env: { LC_ALL: "C.UTF-8" } },
      { env: { LC_ALL: "tr_TR.UTF-8" } },
    ];
    for (const options of elsewhere)
      expect(copy.database(options), JSON.stringify(options)).toBe(name);

    copy.passes("launch", "--empty");
    const folder = copy.runFolder();
    writeFileSync(join(pg, name, "marker"), "keep me");
    expect(copy.passes("launch", "--empty")).toContain(`database ${name} is already there`);
    expect(existsSync(join(pg, name, "marker"))).toBe(true);
    expect(copy.runFolder()).toBe(folder);
    copy.passes("cleanup");
  });

  it.each([
    ["e/Same-name", "same_name"],
    [`f/${"Old-Run".repeat(9)}`, "old_run".repeat(9)],
  ])(
    "leaves a run the older folder-only naming made for %s alone, and says where it is",
    (path, folder) => {
      const oldDb = `lcb_verify_${folder}`.slice(0, 63);
      const oldRun = join(home, folder);
      mkdirSync(join(pg, oldDb));
      writeFileSync(join(pg, oldDb, "marker"), "keep me");
      mkdirSync(join(oldRun, "evidence"), { recursive: true });
      writeFileSync(join(oldRun, "state"), "MODE=empty\nHEAD=abcdef\n");
      writeFileSync(join(oldRun, "evidence/01-search.txt"), "kept");
      const copy = checkout(path);
      const other = checkout(join(dirname(path), "Other-name"));

      const before = copy.verify(["doctor"]);
      expect(before.code, before.out).toBe(1);
      expect(before.out).toContain("MISSING");
      expect(before.out).toContain(oldDb);
      expect(before.out).toContain(join(oldRun, "state"));
      expect(other.verify(["doctor"]).out).not.toContain(oldDb);

      const launch = copy.passes("launch", "--empty");
      expect(copy.database()).not.toBe(oldDb);
      expect(launch).toContain(oldDb);
      copy.passes("cleanup");

      expect(existsSync(join(pg, oldDb, "marker"))).toBe(true);
      expect(existsSync(join(oldRun, "state"))).toBe(true);
      expect(existsSync(join(oldRun, "evidence/01-search.txt"))).toBe(true);
      rmSync(join(pg, oldDb), { recursive: true });
      rmSync(oldRun, { recursive: true });
    },
  );
});
