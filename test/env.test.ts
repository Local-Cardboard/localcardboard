import { describe, expect, it } from "vitest";
import { getDatabasePoolMax, getDatabaseUrl, getSearchDaemon } from "@/lib/env";

describe("getDatabaseUrl", () => {
  it("names the variable when it is missing", () => {
    expect(() => getDatabaseUrl({})).toThrow("DATABASE_URL is missing");
  });

  it("rejects a value that is not a Postgres URL", () => {
    expect(() => getDatabaseUrl({ DATABASE_URL: "mysql://example" })).toThrow(
      "DATABASE_URL must start with postgres:// or postgresql://",
    );
  });

  it("returns a valid URL", () => {
    const url = "postgres://user:pass@localhost:5432/db";
    expect(getDatabaseUrl({ DATABASE_URL: url })).toBe(url);
  });
});

describe("getDatabasePoolMax", () => {
  it("opens up to 10 connections when unset", () => {
    expect(getDatabasePoolMax({})).toBe(10);
  });

  it("returns a size from 1 to 50", () => {
    expect(getDatabasePoolMax({ DATABASE_POOL_MAX: "1" })).toBe(1);
    expect(getDatabasePoolMax({ DATABASE_POOL_MAX: "50" })).toBe(50);
  });

  it.each(["0", "51", "2.5", "-3", "ten", ""])("rejects %j", (value) => {
    expect(() => getDatabasePoolMax({ DATABASE_POOL_MAX: value })).toThrow(
      "DATABASE_POOL_MAX must be a whole number from 1 to 50",
    );
  });
});

describe("getSearchDaemon", () => {
  it.each([{}, { LCB_SEARCH_SOCKET: "" }, { LCB_SEARCH_FALLBACK: "off" }])(
    "leaves searches to Postgres with no socket: %j",
    (env) => {
      expect(getSearchDaemon(env)).toBeUndefined();
    },
  );

  it("falls back to Postgres unless told not to", () => {
    expect(getSearchDaemon({ LCB_SEARCH_SOCKET: "@lcb-search" })).toEqual({
      socket: "@lcb-search",
      fallback: "postgres",
    });
    expect(
      getSearchDaemon({ LCB_SEARCH_SOCKET: "/run/lcb.sock", LCB_SEARCH_FALLBACK: "" }),
    ).toEqual({ socket: "/run/lcb.sock", fallback: "postgres" });
    expect(
      getSearchDaemon({ LCB_SEARCH_SOCKET: "/run/lcb.sock", LCB_SEARCH_FALLBACK: "off" }),
    ).toEqual({ socket: "/run/lcb.sock", fallback: "off" });
  });

  it.each(["Postgres", "on", "none"])("rejects a fallback of %j", (value) => {
    expect(() => getSearchDaemon({ LCB_SEARCH_SOCKET: "@s", LCB_SEARCH_FALLBACK: value })).toThrow(
      "LCB_SEARCH_FALLBACK must be postgres or off",
    );
  });
});
