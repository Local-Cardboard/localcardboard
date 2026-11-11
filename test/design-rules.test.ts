import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// DESIGN.md's rules a search can check, so no reviewer has to.
describe("DESIGN.md, phone floor", () => {
  const styled = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(css|tsx?)$/.test(name))
    .map((name) => join("src", name));

  // A phone's `100vh` is taller than what its browser shows while the toolbar is up.
  it("uses dvh or svh, never 100vh", () => {
    expect(styled.length).toBeGreaterThan(0);
    expect(styled.filter((path) => /\b100vh\b/.test(readFileSync(path, "utf8")))).toEqual([]);
  });
});
