import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import {
  countsSearchVisitors,
  getDatabaseIdleConnections,
  getDatabasePoolMax,
  getDatabaseUrl,
  getPhotonUrl,
  getSearchDaemon,
  InvalidSetting,
} from "@/lib/env";

it("ships a disabled example whose settings the API accepts without trusting visitors or supplying secrets", () => {
  const text = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  expect(parseEnv(text)).toEqual({});
  const example = parseEnv(text.replace(/^# (?=[A-Z_]+=)/gm, ""));
  expect(example).toMatchObject({
    MOXFIELD_USER_AGENT: "",
    LCB_DECK_CLIENT_SOURCE: "",
    LCB_SEARCH_CLIENT_SOURCE: "",
    LCB_SEARCH_SNAPSHOT: expect.stringMatching(/^\//),
  });
  expect(countsSearchVisitors(example)).toBe(false);
  const db = new URL(getDatabaseUrl(example));
  expect([db.username, db.password, db.host]).toEqual(["", "", ""]);
  expect(db.searchParams.get("host")).toBe("/var/run/postgresql");
  expect(getDatabasePoolMax(example)).toBeGreaterThan(0);
  expect(getDatabaseIdleConnections(example)).toBe("close");
  expect(getSearchDaemon(example)).toMatchObject({
    socket: expect.stringMatching(/^\//),
    standby: expect.stringMatching(/^\//),
    fallback: "postgres",
  });
  expect(getPhotonUrl(example)).toBeDefined();
});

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
  it("opens four connections when unset", () => {
    expect(getDatabasePoolMax({})).toBe(4);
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

describe("getDatabaseIdleConnections", () => {
  it("closes idle connections when unset or empty", () => {
    expect(getDatabaseIdleConnections({})).toBe("close");
    expect(getDatabaseIdleConnections({ LCB_DB_IDLE_CONNECTIONS: "" })).toBe("close");
    expect(getDatabaseIdleConnections({ LCB_DB_IDLE_CONNECTIONS: "close" })).toBe("close");
  });

  it("keeps idle connections open when set to keep", () => {
    expect(getDatabaseIdleConnections({ LCB_DB_IDLE_CONNECTIONS: "keep" })).toBe("keep");
  });

  it.each(["Keep", "on", "off", "0", "true"])("rejects %j", (value) => {
    expect(() => getDatabaseIdleConnections({ LCB_DB_IDLE_CONNECTIONS: value })).toThrow(
      "LCB_DB_IDLE_CONNECTIONS must be close or keep",
    );
  });
});

describe("getSearchDaemon", () => {
  it("uses a standby only with a separate primary", () => {
    const standby = { LCB_SEARCH_STANDBY_SOCKET: "@second" };
    expect(getSearchDaemon(standby)).toBeUndefined();
    expect(getSearchDaemon({ ...standby, LCB_SEARCH_SOCKET: "@first" })).toEqual({
      socket: "@first",
      standby: "@second",
      fallback: "postgres",
    });
    expect(() => getSearchDaemon({ ...standby, LCB_SEARCH_SOCKET: "@second" })).toThrow(
      "LCB_SEARCH_STANDBY_SOCKET must differ from LCB_SEARCH_SOCKET",
    );
  });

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

it("counts search visitors only when told where addresses come from", () => {
  expect(countsSearchVisitors({})).toBe(false);
  expect(countsSearchVisitors({ LCB_SEARCH_CLIENT_SOURCE: "" })).toBe(false);
  expect(countsSearchVisitors({ LCB_SEARCH_CLIENT_SOURCE: "cloudflare-tunnel" })).toBe(true);
});

it("throws InvalidSetting for each bad setting, so search can answer 503", () => {
  expect(() => getDatabaseUrl({ DATABASE_URL: "" })).toThrow(InvalidSetting);
  expect(() => getDatabasePoolMax({ DATABASE_POOL_MAX: "0" })).toThrow(InvalidSetting);
  expect(() => getDatabaseIdleConnections({ LCB_DB_IDLE_CONNECTIONS: "on" })).toThrow(
    InvalidSetting,
  );
  expect(() => getSearchDaemon({ LCB_SEARCH_SOCKET: "@s", LCB_SEARCH_FALLBACK: "of" })).toThrow(
    InvalidSetting,
  );
  expect(() => countsSearchVisitors({ LCB_SEARCH_CLIENT_SOURCE: "on" })).toThrow(InvalidSetting);
});
