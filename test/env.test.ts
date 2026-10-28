import { describe, expect, it } from "vitest";
import { getDatabaseUrl } from "@/lib/env";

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
