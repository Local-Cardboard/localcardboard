import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { TestProject } from "vitest/node";
import { gitFixtureEnv } from "./git-fixture";
import { loadCopy } from "./properties/collected-tests";
import { temporaryFolder } from "./temporary-folder";
import {
  assertSafeTestDatabase,
  chooseTestDatabase,
  databaseName,
  localBaseDatabaseName,
  MIGRATED_TEMPLATE_PREFIX,
  staleTestDatabases,
  type TestDatabaseChoice,
} from "./test-database";
import type * as WorkerDatabases from "./worker-databases";
import {
  cachedTemplateDatabaseName,
  listedCheckouts,
  migrationProofDatabaseUrl,
  migrationsDigest,
} from "./worker-databases";

const refusal = (name: string) => `never point DATABASE_URL at ${name}.`;

describe("assertSafeTestDatabase", () => {
  it("refuses the card database and verify copies however the URL spells them", () => {
    const refused: [url: string, name: string][] = [
      ["postgresql:///localcardboard", "localcardboard"],
      ["postgresql:///localcardboard?host=/var/run/postgresql", "localcardboard"],
      ["postgres://dev@localhost:5432/localcardboard?sslmode=disable", "localcardboard"],
      ["postgresql://%2Fvar%2Frun%2Fpostgresql/localcardboard", "localcardboard"],
      ["postgresql:///%6cocalcardboard", "localcardboard"],
      ["postgresql:///LocalCardboard", "LocalCardboard"],
      ["postgresql:///lcb_verify", "lcb_verify"],
      ["postgresql:///lcb_verify_demo", "lcb_verify_demo"],
      ["postgresql:///lcb_verify_t3_demo?host=/var/run/postgresql", "lcb_verify_t3_demo"],
      ["postgresql:///lcb_test_mine?database=localcardboard", "localcardboard"],
      ["postgresql:///lcb_test_mine?database=lcb_test_x&database=lcb_verify_x", "lcb_verify_x"],
    ];
    for (const [url, name] of refused) {
      expect.soft(() => assertSafeTestDatabase(url), url).toThrow(refusal(name));
    }
  });

  it("refuses a URL naming no database, as Postgres would pick one itself", () => {
    for (const url of ["postgresql://?host=/var/run/postgresql", "postgresql:///?database="]) {
      expect.soft(() => assertSafeTestDatabase(url), url).toThrow("names no database");
    }
  });

  it("allows throwaway databases, even ones named like the card database", () => {
    for (const url of [
      "postgres://ci:ci@localhost:5432/ci",
      "postgresql:///localcardboard_test",
      "postgresql:///my_localcardboard",
      "postgresql:///lcb_verifying",
      "postgresql:///lcb_test_t3_dc707d8f?host=/var/run/postgresql",
      "postgresql:///lcb_test_t3_dc707d8f_w2?host=/var/run/postgresql",
      "postgresql:///lcb_test_localcardboard",
    ]) {
      expect.soft(() => assertSafeTestDatabase(url), url).not.toThrow();
    }
  });
});

describe("chooseTestDatabase", () => {
  it("refuses a conflicting URL before PGlite tests can reset Postgres", () => {
    const both = { DATABASE_URL: "postgresql:///other", TEST_DATABASE: "pglite" };
    for (const socket of [false, true]) {
      expect(() => chooseTestDatabase(both, ".", socket)).toThrow("Unset DATABASE_URL");
      expect(chooseTestDatabase({ ...both, DATABASE_URL: "" }, ".", socket)).toEqual({
        kind: "pglite",
      });
    }
  });
  it("keeps each worktree's base and workers when the config moves into apps/api", () => {
    const dir = realpathSync(temporaryFolder("lcb-databases-"));
    const first = join(dir, "one", "same name");
    const second = join(dir, "two\nlines", "same name");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, env: gitFixtureEnv() });
    git("init", "-q", "--template=", first);
    git("-C", first, "commit", "--allow-empty", "-qm", "start");
    git("-C", first, "worktree", "add", "-q", "--detach", second);
    for (const root of [first, second]) mkdirSync(join(root, "apps/api"), { recursive: true });

    const bases = [first, second].map((root) => {
      const choice = chooseTestDatabase({}, join(root, "apps/api"), true);
      expect(choice).toEqual(chooseTestDatabase({}, root, true));
      const base = localBaseDatabaseName(root);
      expect(base).toMatch(/^lcb_test_same_name_/);
      expect(choice).toEqual({
        kind: "local",
        url: `postgresql:///${base}?host=/var/run/postgresql`,
      });
      return base;
    });
    expect(bases[0]).not.toBe(bases[1]);
    const listed = listedCheckouts(join(first, "apps/api"));
    expect(listed).toEqual([first, second]);
    const databases = bases.flatMap((base) => [base, `${base}_w0`, `${base}_w2`]);
    expect(staleTestDatabases(databases, listed!, "running")).toEqual([]);
    expect(staleTestDatabases(databases, [first], "running")).toEqual(databases.slice(3));
  });
});

describe("staleTestDatabases", () => {
  const checkouts = [
    "/home/dev/localcardboard",
    "/home/dev/.t3/worktrees/localcardboard/t3-LOC-133-stale-test-d-06187bddc1653618",
    "/home/dev/localcardboard/.claude/worktrees/fix-it",
  ];
  const running = "lcb_test_t3_loc_133_stale_test_d_06187bddc1653618";
  const removed = "lcb_test_t3_loc_27_nonbreaking_h_e81f8ccc8c9e7089";

  it("names a removed checkout's databases and nothing that only looks like them", () => {
    const databases = [
      "postgres",
      "template0",
      "template1",
      "localcardboard",
      "localcardboard_test",
      "lcb_migrated",
      "lcb_verify_t3_loc_127_faster_sugge_3e768330f9c6afe6",
      "lcb_verify_t3_loc_27_nonbreaking_h_e81f8ccc8c9e7089",
      removed,
      `${removed}_w5`,
      `${removed}_w6`,
      "lcb_test_localcardboard",
      "lcb_test_localcardboard_w2",
      "lcb_test_localcardboard_old",
      "lcb_test_localcardboard_old_w1",
      running,
      `${running}_w1`,
      "lcb_test_fix_it_w3",
      "lcb_testing_gone",
      "my_lcb_test_gone",
      "lcb_test_Gone",
      "lcb_test_gone-run",
      `lcb_test_${"a".repeat(54)}`,
    ];

    expect(staleTestDatabases(databases, checkouts, running)).toEqual([
      removed,
      `${removed}_w5`,
      `${removed}_w6`,
      "lcb_test_localcardboard_old",
      "lcb_test_localcardboard_old_w1",
    ]);
  });

  it("keeps the active migration template and drops obsolete ones", () => {
    const active = `${MIGRATED_TEMPLATE_PREFIX}${"a".repeat(24)}`;
    const older = `${MIGRATED_TEMPLATE_PREFIX}${"b".repeat(24)}`;
    expect(staleTestDatabases([active, older, running], checkouts, running, active)).toEqual([
      older,
    ]);
  });
});

describe("migrationProofDatabaseUrl", () => {
  it.each(["a".repeat(60), "é".repeat(30)])(
    "keeps the proof separate from workers for the 60-byte base %s",
    (name) => {
      const base = `postgresql:///other?database=${encodeURIComponent(name)}&application_name=test`;
      const url = new URL(migrationProofDatabaseUrl(base));
      expect(databaseName(url)).toBe(name + "_wm");
      expect(Buffer.byteLength(databaseName(url))).toBe(63);
      expect(url.search).toBe("?application_name=test");
      const alternative = migrationProofDatabaseUrl(base, [name + "_wm"]);
      expect(databaseName(new URL(alternative))).toBe(name + "_wp");
      expect(() => migrationProofDatabaseUrl(base, [name + "_wm", name + "_wp"])).toThrow("in use");
    },
  );
});

describe("cachedTemplateDatabaseName", () => {
  it("changes when a migration is added, edited or renamed, and fits Postgres's name limit", () => {
    const root = temporaryFolder("lcb-tpl-digest-");
    expect(migrationsDigest(join(root, "drizzle"))).toBeUndefined();
    expect(cachedTemplateDatabaseName(root)).toBeUndefined();
    const first = join(root, "drizzle/20260101000000_init");
    mkdirSync(first, { recursive: true });
    writeFileSync(join(first, "migration.sql"), "CREATE TABLE a (id int);\n");
    const name1 = cachedTemplateDatabaseName(root)!;
    expect(name1).toMatch(new RegExp(`^${MIGRATED_TEMPLATE_PREFIX}[0-9a-f]{24}$`));
    expect(Buffer.byteLength(name1)).toBeLessThanOrEqual(63);

    writeFileSync(join(first, "migration.sql"), "CREATE TABLE a (id bigint);\n");
    const name2 = cachedTemplateDatabaseName(root)!;
    expect(name2).not.toBe(name1);

    const second = join(root, "drizzle/20260102000000_next");
    mkdirSync(second, { recursive: true });
    writeFileSync(join(second, "migration.sql"), "CREATE TABLE b (id int);\n");
    const name3 = cachedTemplateDatabaseName(root)!;
    expect(name3).not.toBe(name2);
  });

  it("caches the migrated template on a cold miss, skips migration on a warm hit, and cleans up on migration failure", async () => {
    const root = temporaryFolder("lcb-tpl-setup-");
    const firstMigration = join(root, "drizzle/20260101000000_init");
    mkdirSync(firstMigration, { recursive: true });
    writeFileSync(join(firstMigration, "migration.sql"), "CREATE TABLE a (id int);\n");

    const databases = new Set<string>(["postgres", "template1"]);
    const marked = new Set<string>();
    let migrations = 0;
    let failMigration = false;
    let renameError = "";
    const pretend = () => {
      const query = async (text: TemplateStringsArray, ...values: string[]) => {
        const sqlText = text.join("?").replaceAll(/\s+/g, " ").trim();
        if (sqlText.startsWith("SELECT 1 FROM pg_database WHERE datname =")) {
          const name = values[0]!;
          if (sqlText.includes("shobj_description") && !marked.has(name)) return [];
          return databases.has(name) ? [{ "?column?": 1 }] : [];
        }
        if (sqlText.startsWith("SELECT datname FROM pg_database WHERE starts_with")) {
          return [...databases]
            .filter((name) => name.startsWith(values[0]!))
            .map((datname) => ({ datname }));
        }
        if (sqlText.startsWith("SELECT datname FROM pg_database WHERE pg_get_userbyid")) {
          return [...databases].map((datname) => ({ datname }));
        }
        if (sqlText.startsWith("CREATE DATABASE")) {
          databases.add(values[0]!);
          return [];
        }
        if (sqlText.startsWith("ALTER DATABASE") && sqlText.includes("RENAME TO")) {
          if (renameError) {
            databases.add(values[1]!);
            throw Object.assign(new Error("already exists"), { code: renameError });
          }
          databases.delete(values[0]!);
          databases.add(values[1]!);
          return [];
        }
        if (sqlText.startsWith("DROP DATABASE IF EXISTS")) {
          databases.delete(values[0]!);
          marked.delete(values[0]!);
          return [];
        }
        return [];
      };
      return Object.assign(query, { identifier: (name: string) => name, end: async () => {} });
    };

    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const { default: setup } = await loadCopy<typeof WorkerDatabases>("../worker-databases.ts", {
        postgres: { default: pretend },
        "drizzle-orm/postgres-js": { drizzle: () => ({}) },
        "drizzle-orm/postgres-js/migrator": {
          migrate: async () => {
            migrations++;
            if (failMigration) throw new Error("bad migration");
          },
        },
        "./local-postgres-lock.js": {
          needsLocalPostgresLock: (choice: TestDatabaseChoice) => choice.kind === "local",
          acquireLocalPostgresLock: async () => ({ held: true, release: async () => {} }),
          parallelTestRuns: () => 1,
        },
      });
      const base = "postgresql:///lcb_test_cache_check?host=/var/run/postgresql";
      const testProject = {
        getProvidedContext: () => ({
          testDatabase: {
            kind: "local",
            url: base,
          } satisfies TestDatabaseChoice,
          allowedLocalWorkers: 4,
        }),
        config: { maxWorkers: 2, root },
      } as unknown as TestProject;

      const cached1 = cachedTemplateDatabaseName(root)!;
      const beforeEnv = process.env.LCB_TEST_TEMPLATE_DB;

      // Cold miss: migrates once, renames _w0 to the cached template, exposes it to workers.
      const teardown1 = await setup(testProject);
      expect(migrations).toBe(1);
      expect(databases.has(cached1)).toBe(true);
      expect(databases.has("lcb_test_cache_check_w0")).toBe(false);
      expect(process.env.LCB_TEST_TEMPLATE_DB).toBe(cached1);
      await teardown1?.();
      expect(process.env.LCB_TEST_TEMPLATE_DB).toBe(beforeEnv);
      expect(databases.has(cached1)).toBe(true);

      // A killed proof can leave its database behind. The next run must
      // reclaim it even when it reuses the cached template.
      const proof = databaseName(new URL(migrationProofDatabaseUrl(base)));
      expect(proof).toBe("lcb_test_cache_check_w00");
      databases.add(proof);
      const teardown2 = await setup(testProject);
      expect(databases.has(proof)).toBe(false);
      expect(migrations).toBe(1);
      expect(process.env.LCB_TEST_TEMPLATE_DB).toBe(cached1);
      await teardown2?.();
      expect(process.env.LCB_TEST_TEMPLATE_DB).toBe(beforeEnv);

      // The proof and a pre-existing database share the worker prefix.
      // Repeated setup and teardown must clean up only the marked one.
      for (const name of ["a".repeat(60), "é".repeat(30)]) {
        const url = "postgresql:///" + encodeURIComponent(name);
        const project = {
          ...testProject,
          getProvidedContext: () => ({ testDatabase: { kind: "given", url } }),
        } as unknown as TestProject;
        const existing = name + "_wm";
        databases.add(existing);
        const proof = databaseName(new URL(migrationProofDatabaseUrl(url, [...databases])));
        for (let attempt = 0; attempt < 2; attempt++) {
          databases.add(proof);
          marked.add(proof);
          const teardown = await setup(project);
          expect(databases.has(proof)).toBe(false);
          databases.add(proof);
          marked.add(proof);
          await teardown?.();
          expect(databases.has(proof)).toBe(false);
          expect(databases.has(existing)).toBe(true);
        }
      }

      // Another run made the same template first: this one uses it and drops its own copy.
      for (renameError of ["42P04", "23505"]) {
        databases.delete(cached1);
        const teardown = await setup(testProject);
        expect(process.env.LCB_TEST_TEMPLATE_DB).toBe(cached1);
        await teardown?.();
        expect([...databases].filter((name) => name.startsWith("lcb_test_"))).toEqual([cached1]);
      }
      renameError = "";
      migrations = 1;

      // Failed migration on a new hash: does not create the cached template and cleans up staging.
      writeFileSync(join(firstMigration, "migration.sql"), "CREATE TABLE a (id bigint);\n");
      const cached2 = cachedTemplateDatabaseName(root)!;
      expect(cached2).not.toBe(cached1);
      failMigration = true;
      await expect(setup(testProject)).rejects.toThrow("bad migration");
      expect(migrations).toBe(2);
      expect(databases.has(cached2)).toBe(false);
      expect(databases.has("lcb_test_cache_check_w0")).toBe(false);
      expect(databases.has("lcb_test_cache_check")).toBe(false);
      expect(process.env.LCB_TEST_TEMPLATE_DB).toBe(beforeEnv);
    } finally {
      stderr.mockRestore();
    }
  });
});
