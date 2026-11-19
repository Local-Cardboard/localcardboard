import { describe, expect, it } from "vitest";
import { chooseTestDatabase, localBaseDatabaseName } from "./test-database";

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
