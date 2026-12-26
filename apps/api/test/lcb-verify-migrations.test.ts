import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { onLinux } from "./linux-only";
import { verificationCheckout } from "./verify-checkout";

const linux = onLinux("lcb-verify-migrations.test.ts", "lcb-verify.sh");

const NAMES = ["20260101000000_first", "20260102000000_second", "20260103000000_third"] as const;

const FAKES: Record<string, string> = {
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

let copy: ReturnType<typeof verificationCheckout>;

function folder(name: string) {
  return join(copy.checkout, "drizzle", name);
}

function journal() {
  return readMigrationFiles({ migrationsFolder: join(copy.checkout, "drizzle") }).map(
    ({ name, hash }) => `${name} ${hash}`,
  );
}

function copyApplied(lines: string[]) {
  writeFileSync(join(copy.pg, "applied"), lines.map((line) => `${line}\n`).join(""));
}

function calls() {
  try {
    return readFileSync(join(copy.pg, "calls"), "utf8");
  } catch {
    return "";
  }
}

beforeAll(() => {
  copy = verificationCheckout(FAKES);
});

beforeEach(() => {
  rmSync(join(copy.checkout, "drizzle"), { recursive: true, force: true });
  for (const [i, name] of NAMES.entries()) {
    mkdirSync(folder(name), { recursive: true });
    writeFileSync(join(folder(name), "migration.sql"), `CREATE TABLE t${i} ();\n`);
  }
  rmSync(copy.pg, { recursive: true, force: true });
  mkdirSync(copy.pg);
  writeFileSync(join(copy.pg, "journal"), journal().join("\n") + "\n");
  copy.writeState("MODE=clone\nHEAD=abcdef\n");
});

afterAll(() => {
  copy.cleanup();
});

function sendsToLaunch(toApply: number) {
  const doctor = copy.verify("doctor");
  expect(doctor.code, doctor.out).toBe(1);
  expect(doctor.out).toContain(`STALE: ${toApply} to apply: run 'launch' again to migrate`);
  const launch = copy.verify("launch");
  expect(launch.code, launch.out).toBe(0);
  expect(calls()).toBe("npm run -s db:migrate\n");
  expect(launch.out).toContain(`migrations ${NAMES.length} applied of ${NAMES.length}`);
}

function refuses(reason: string) {
  copy.writeState("MODE=clone\nHEAD=other-branch\n");
  const doctor = copy.verify("doctor");
  expect(doctor.code, doctor.out).toBe(1);
  expect(doctor.out).toContain(reason);
  expect(doctor.out).not.toContain("run 'launch' again");
  expect(doctor.out).toContain("'cleanup', then 'launch'");
  const launch = copy.verify("launch");
  expect(launch.code, launch.out).toBe(1);
  expect(launch.out).toContain(reason);
  expect(calls()).toBe("");
}

describe.runIf(linux)("lcb-verify's migration check", () => {
  it("passes a copy that applied this checkout's migrations", () => {
    copyApplied(journal());
    const doctor = copy.verify("doctor");
    expect(doctor.code, doctor.out).toBe(0);
    expect(doctor.out).toContain("migrations 3 applied of 3 in this checkout");
  });

  it("uses Drizzle's order for migrations made in the same second", () => {
    const extra = folder("20260103000000_Z");
    mkdirSync(extra);
    writeFileSync(join(extra, "migration.sql"), "CREATE TABLE z ();\n");
    copyApplied(journal());
    const doctor = copy.verify("doctor");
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

  it.each(["empty", "fresh"])("keeps --%s in the recovery command", (mode) => {
    copy.writeState(`MODE=${mode}\nHEAD=abcdef\n`);
    copyApplied([...journal().slice(0, 2), ` ${"0".repeat(64)}`]);
    const result = copy.verify("doctor");
    expect(result.code, result.out).toBe(1);
    expect(result.out).toContain(`'cleanup', then 'launch --${mode}'`);
    expect(result.out).toContain("DIVERGED: migration 3 has no recorded name");
  });

  it("stops when psql can't read the applied migrations", () => {
    copyApplied(journal());
    writeFileSync(join(copy.pg, "fails"), "");
    for (const command of ["doctor", "launch"]) {
      const result = copy.verify(command);
      expect(result.code, result.out).toBe(1);
      expect(result.out).toContain("server closed the connection unexpectedly");
      expect(result.out).toContain("couldn't read the applied migrations");
    }
    expect(calls()).toBe("");
  });

  it("gives the same recovery for an interrupted launch in both commands", () => {
    copy.writeState("");
    for (const command of ["doctor", "launch"]) {
      const result = copy.verify(command);
      expect(result.code, result.out).toBe(1);
      expect(result.out).toContain("didn't finish: run 'cleanup', then 'launch'");
    }
    expect(calls()).toBe("");
  });
});
