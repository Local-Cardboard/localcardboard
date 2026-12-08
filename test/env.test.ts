import { describe, expect, it } from "vitest";
import { getDatabasePoolMax, getDatabaseUrl } from "@/lib/env";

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
