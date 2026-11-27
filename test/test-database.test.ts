import { describe, expect, it } from "vitest";
import { chooseTestDatabase, localBaseDatabaseName, staleTestDatabases } from "./test-database";

describe("chooseTestDatabase", () => {
  it("uses DATABASE_URL unchanged when it is set", () => {
    const url = "postgresql:///mine?host=/var/run/postgresql";
    const env = { DATABASE_URL: url, TEST_DATABASE: "pglite" };
    expect(chooseTestDatabase(env, "checkout", true)).toEqual({ kind: "given", url });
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
