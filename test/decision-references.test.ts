import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Code, tests and docs cite decisions by number ("decision 49", "decisions
// 55–76"), and decision N is the file docs/adr/00NN-*.md. A citation whose
// file is missing points at nothing, without anything else failing.
describe("decision citations", () => {
  const adrNumbers = new Set(
    (existsSync("docs/adr") ? readdirSync("docs/adr") : [])
      .map((name) => /^(\d{4})-.+\.md$/.exec(name)?.[1])
      .filter((number) => number !== undefined)
      .map(Number),
  );

  function filesUnder(path: string): string[] {
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
  }

  const files = [
    ...["src", "test", "docs", "drizzle"].flatMap(filesUnder),
    ...readdirSync(".").filter((name) => name.endsWith(".md")),
  ].filter((path) => /\.(ts|tsx|md|sql)$/.test(path));

  it("names only decisions that have an ADR file", () => {
    const missing: string[] = [];
    for (const path of files) {
      const text = readFileSync(path, "utf8");
      for (const match of text.matchAll(/\bdecisions? (\d+(?:(?:, | and |–|-)\d+)*)/gi)) {
        for (const part of match[1]!.split(/, | and /)) {
          const [first, last = first] = part.split(/[–-]/).map(Number) as [number, number?];
          for (let number = first; number <= last; number++) {
            if (!adrNumbers.has(number)) missing.push(`${path}: decision ${number}`);
          }
        }
      }
    }

    expect(files).toContain("src/lib/http-client.ts");
    expect(missing).toEqual([]);
  });
});
