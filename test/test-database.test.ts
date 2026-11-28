import { afterEach, describe, expect, it, vi } from "vitest";
import { openTestDatabase } from "./db";
import {
  assertSafeTestDatabase,
  chooseTestDatabase,
  localBaseDatabaseName,
  staleTestDatabases,
} from "./test-database";

const refusal = (name: string) => `never point DATABASE_URL at ${name}.`;

describe("assertSafeTestDatabase", () => {
  it("refuses the card database and verify copies however the URL spells them", () => {
    const refused: [url: string, name: string][] = [
      ["postgresql:///localcardboard", "localcardboard"],
      ["postgresql:///localcardboard?host=/var/run/postgresql", "localcardboard"],
      ["postgres://lcb-claude@localhost:5432/localcardboard?sslmode=disable", "localcardboard"],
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

describe("openTestDatabase", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses the card database before connecting, tried on a spelling no database has", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql:///LocalCardboard?host=/var/run/postgresql");
    await expect(openTestDatabase()).rejects.toThrow(refusal("LocalCardboard"));
  });
});

describe("chooseTestDatabase", () => {
  it("uses DATABASE_URL unchanged when it is set", () => {
    const url = "postgresql:///mine?host=/var/run/postgresql";
    const env = { DATABASE_URL: url, TEST_DATABASE: "pglite" };
    expect(chooseTestDatabase(env, "checkout", true)).toEqual({ kind: "given", url });
  });

  it("refuses a DATABASE_URL naming the card database", () => {
    const env = { DATABASE_URL: "postgresql:///localcardboard?host=/var/run/postgresql" };
    expect(() => chooseTestDatabase(env, "checkout", true)).toThrow(refusal("localcardboard"));
  });

  it("uses PGlite when TEST_DATABASE=pglite, though the local socket is there", () => {
    const env = { TEST_DATABASE: "pglite" };
    expect(chooseTestDatabase(env, "checkout", true)).toEqual({ kind: "pglite" });
  });

  it("uses a database named for the checkout through the local socket", () => {
    expect(chooseTestDatabase({}, "t3-dc707d8f", true)).toEqual({
      kind: "local",
      url: "postgresql:///lcb_test_t3_dc707d8f?host=/var/run/postgresql",
    });
  });

  it("uses PGlite with no DATABASE_URL and no local socket", () => {
    expect(chooseTestDatabase({}, "checkout", false)).toEqual({ kind: "pglite" });
  });
});

describe("localBaseDatabaseName", () => {
  it("is never the card database", () => {
    expect(localBaseDatabaseName("localcardboard")).toBe("lcb_test_localcardboard");
  });

  it("leaves room for a worker's suffix inside Postgres's 63 bytes", () => {
    expect(`${localBaseDatabaseName("Very-Long.".repeat(10))}_w8`.length).toBeLessThanOrEqual(63);
  });
});

describe("staleTestDatabases", () => {
  const checkouts = [
    "/home/lcb-claude/localcardboard",
    "/home/lcb-claude/.t3/worktrees/localcardboard/t3-LOC-133-stale-test-d-06187bddc1653618",
    "/home/lcb-claude/localcardboard/.claude/worktrees/fix-it",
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

  it("keeps the running base and its workers when no checkout is named for it", () => {
    const databases = ["lcb_test_mine", "lcb_test_mine_w1", removed];
    expect(staleTestDatabases(databases, checkouts, "lcb_test_mine")).toEqual([removed]);
  });
});
