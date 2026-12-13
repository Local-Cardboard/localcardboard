import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../src/tools/lcb-verify.sh", import.meta.url));
const NAMES = ["20260101000000_first", "20260102000000_second", "20260103000000_third"] as const;

// Postgres as the script sees it. The lines of `applied` are the copy's migrations in the
// order Drizzle recorded them, and a missing file is a copy with no migrations table.
// db:migrate records what Drizzle would for the checkout's migrations.
const FAKES: Record<string, string> = {
  git: '#!/bin/sh\ncase "$*" in *--show-toplevel) pwd ;; *HEAD) echo abcdef ;; *) exit 1 ;; esac\n',
  psql: `#!/bin/sh
case "$*" in
*to_regclass*__drizzle_migrations*) if [ -f "$FAKE_PG/applied" ]; then echo t; else echo f; fi ;;
*__drizzle_migrations*)
  if [ -f "$FAKE_PG/fails" ]; then echo "server closed the connection unexpectedly" >&2; exit 2; fi
  cat "$FAKE_PG/applied" ;;
*to_regclass*) echo t ;;
*) echo 1 ;;
esac
`,
  npm: `#!/bin/sh
echo "npm $*" >>"$FAKE_PG/calls"
case "$*" in *db:migrate*) cp "$FAKE_PG/journal" "$FAKE_PG/applied" ;; esac
`,
  dropdb: '#!/bin/sh\necho "dropdb $*" >>"$FAKE_PG/calls"\n',
};

let root: string;
let checkout: string;
let pg: string;

function verify(...args: string[]) {
  const result = spawnSync("bash", [join(checkout, "src/tools/lcb-verify.sh"), ...args], {
    cwd: checkout,
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      LCB_VERIFY_HOME: join(root, "runs"),
      FAKE_PG: pg,
    },
    encoding: "utf8",
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

function folder(name: string) {
  return join(checkout, "drizzle", name);
}

// What Drizzle records for the checkout's migrations, read with Drizzle's own reader.
function journal() {
  return readMigrationFiles({ migrationsFolder: join(checkout, "drizzle") }).map(
    ({ name, hash }) => `${name} ${hash}`,
  );
}

function copyApplied(lines: string[]) {
  writeFileSync(join(pg, "applied"), lines.map((line) => `${line}\n`).join(""));
}

function calls() {
  try {
    return readFileSync(join(pg, "calls"), "utf8");
  } catch {
    return "";
  }
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "lcb-verify-migrations-")));
  checkout = join(root, "checkout");
  pg = join(root, "pg");
  mkdirSync(join(checkout, "src/tools"), { recursive: true });
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "runs/checkout"), { recursive: true });
  copyFileSync(SCRIPT, join(checkout, "src/tools/lcb-verify.sh"));
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(root, "bin", name), body);
    chmodSync(join(root, "bin", name), 0o755);
  }
});

beforeEach(() => {
  rmSync(join(checkout, "drizzle"), { recursive: true, force: true });
  for (const [i, name] of NAMES.entries()) {
    mkdirSync(folder(name), { recursive: true });
    writeFileSync(join(folder(name), "migration.sql"), `CREATE TABLE t${i} ();\n`);
  }
  rmSync(pg, { recursive: true, force: true });
  mkdirSync(pg);
  writeFileSync(join(pg, "journal"), journal().join("\n") + "\n");
  writeFileSync(join(root, "runs/checkout/state"), "MODE=clone\nHEAD=abcdef\n");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function sendsToLaunch(toApply: number) {
  const doctor = verify("doctor");
  expect(doctor.code, doctor.out).toBe(1);
  expect(doctor.out).toContain(`STALE: ${toApply} to apply: run 'launch' again to migrate`);
  const launch = verify("launch");
  expect(launch.code, launch.out).toBe(0);
  expect(calls()).toBe("npm run -s db:migrate\n");
  expect(launch.out).toContain(`migrations ${NAMES.length} applied of ${NAMES.length}`);
}

// Launch must neither migrate nor drop a copy whose migrations differ from the checkout's.
function refuses(reason: string) {
  writeFileSync(join(root, "runs/checkout/state"), "MODE=clone\nHEAD=other-branch\n");
  const doctor = verify("doctor");
  expect(doctor.code, doctor.out).toBe(1);
  expect(doctor.out).toContain(reason);
  expect(doctor.out).not.toContain("run 'launch' again");
  expect(doctor.out).toContain("'cleanup', then 'launch'");
  const launch = verify("launch");
  expect(launch.code, launch.out).toBe(1);
  expect(launch.out).toContain(reason);
  expect(calls()).toBe("");
}

describe("lcb-verify's migration check", () => {
  it("passes a copy that applied this checkout's migrations", () => {
    copyApplied(journal());
    const doctor = verify("doctor");
    expect(doctor.code, doctor.out).toBe(0);
    expect(doctor.out).toContain("migrations 3 applied of 3 in this checkout");
  });

  it("uses Drizzle's order for migrations made in the same second", () => {
    const extra = folder("20260103000000_Z");
    mkdirSync(extra);
    writeFileSync(join(extra, "migration.sql"), "CREATE TABLE z ();\n");
    copyApplied(journal());
    const doctor = verify("doctor");
    expect(doctor.code, doctor.out).toBe(0);
    expect(doctor.out).toContain("migrations 4 applied of 4");
  });

  it("sends a copy that applied the first migrations to launch, which migrates it", () => {
    copyApplied(journal().slice(0, 1));
    sendsToLaunch(2);
  });

  it("sends a copy with no migrations table to launch", () => {
    sendsToLaunch(3);
  });

  it("refuses a copy that applied other SQL under the same name", () => {
    copyApplied(journal());
    appendFileSync(join(folder(NAMES[2]), "migration.sql"), "-- edited\n");
    refuses(`CHANGED: ${NAMES[2]} isn't the SQL this copy applied`);
  });

  it("refuses a copy whose migration folder was renamed here", () => {
    copyApplied(journal());
    renameSync(folder(NAMES[2]), `${folder(NAMES[2])}-other`);
    refuses(`DIVERGED: migration 3 is ${NAMES[2]} in this copy but ${NAMES[2]}-other here`);
  });

  it("refuses a copy migrated on another branch", () => {
    copyApplied([...journal().slice(0, 2), `20260103000000_elsewhere ${"0".repeat(64)}`]);
    refuses(`DIVERGED: migration 3 is 20260103000000_elsewhere in this copy but ${NAMES[2]} here`);
  });

  it("refuses a copy with more migrations than this checkout", () => {
    copyApplied(journal());
    rmSync(folder(NAMES[2]), { recursive: true });
    refuses(`AHEAD: this copy applied 1 that this checkout lacks, from ${NAMES[2]}`);
  });

  it("stops when psql can't read the applied migrations", () => {
    copyApplied(journal());
    writeFileSync(join(pg, "fails"), "");
    for (const command of ["doctor", "launch"]) {
      const result = verify(command);
      expect(result.code, result.out).toBe(1);
      expect(result.out).toContain("server closed the connection unexpectedly");
      expect(result.out).toContain("couldn't read the applied migrations");
    }
    expect(calls()).toBe("");
  });

  it("gives the same recovery for an interrupted launch in both commands", () => {
    writeFileSync(join(root, "runs/checkout/state"), "");
    for (const command of ["doctor", "launch"]) {
      const result = verify(command);
      expect(result.code, result.out).toBe(1);
      expect(result.out).toContain("didn't finish: run 'cleanup', then 'launch'");
    }
    expect(calls()).toBe("");
  });
});
