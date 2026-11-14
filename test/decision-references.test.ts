import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

// Code, tests and docs cite decisions by number ("decision 49", "decisions
// 55–76"), and decision N is the file docs/adr/00NN-*.md. A citation whose
// file is missing points at nothing, without anything else failing.
describe("decision citations", () => {
  const adrFiles = readdirSync("docs/adr").filter((name) => name.endsWith(".md"));
  const adrNumbers = adrFiles.map((name) => Number(/^(\d{4})-/.exec(name)?.[1]));

  function filesUnder(path: string): string[] {
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
  }

  const files = [
    ...["src", "test", "docs", "drizzle", ".agents"].flatMap(filesUnder),
    ...readdirSync(".").filter((name) => name.endsWith(".md")),
  ].filter((path) => /\.(ts|tsx|md|sql)$/.test(path));

  it("gives every ADR file its own number", () => {
    expect(adrNumbers).not.toContain(NaN);
    expect(new Set(adrNumbers).size).toBe(adrNumbers.length);
  });

  // The layout docs/agents/domain.md describes, so a hand-written ADR keeps it.
  it("lays every ADR out the same way", () => {
    const layout = new RegExp(
      [
        "^---\\n",
        "status: (accepted|withdrawn|superseded by \\d{4})\\n",
        "date: [A-Z][a-z]{2} (\\d{1,2}, )?\\d{4}\\n",
        "---\\n\\n",
        "# .+\\n\\n",
        "[^\\n]+\\n\\n",
        "\\*\\*Why:\\*\\*( |\\n\\n- )",
      ].join(""),
    );
    const misfits = adrFiles.filter(
      (name) => !layout.test(readFileSync(join("docs/adr", name), "utf8")),
    );
    expect(misfits).toEqual([]);
  });

  it("names only decisions that have an ADR file", () => {
    const citations: string[] = [];
    const missing: string[] = [];
    for (const path of files) {
      const text = readFileSync(path, "utf8");
      for (const [, target] of text.matchAll(/\]\(([^)\s]*adr\/\d{4}-[^)\s]*\.md)\)/g)) {
        if (!existsSync(join(dirname(path), target!))) missing.push(`${path}: link to ${target}`);
      }
      // "decisions [60](adr/…), [74](adr/…)" reads as "decisions 60, 74".
      const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
      for (const match of plain.matchAll(/\bdecisions? (\d+(?:(?:, | and |–|-)\d+)*)/gi)) {
        for (const part of match[1]!.split(/, | and /)) {
          const [first, last = first] = part.split(/[–-]/).map(Number) as [number, number?];
          for (let number = first; number <= last; number++) {
            citations.push(`${path}: decision ${number}`);
            if (!adrNumbers.includes(number)) missing.push(`${path}: decision ${number}`);
          }
        }
      }
    }

    expect(citations).toContain("src/lib/http-client.ts: decision 36");
    expect(citations).toContain("docs/architecture.md: decision 74");
    expect(missing).toEqual([]);
  });
});
