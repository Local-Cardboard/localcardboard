import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { hasAdrLayout } from "./adr-format";

// docs/domain-modeling/ADR-FORMAT.md leaves the three filing criteria to editorial review.
const ADR_NAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

function decisionCitations(text: string): {
  numbers: number[];
  links: string[];
} {
  const local = text.replace(/\[[^\]]*\]\([a-z][a-z0-9+.-]*:[^)\s]*\)/gi, "");
  const destinations = [
    ...local.matchAll(/\]\(([^)\s]+)\)/g),
    ...local.matchAll(/^ *\[[^\]]+\]:\s+(\S+)/gm),
  ];
  const links = destinations
    .map((match) => match[1]!.split("#")[0]!)
    .filter((target) => /^(?:[^:\s]*?adr\/|(?:\.\/)?)(?:\d{4}-[^/]+\.md)$/.test(target));
  const plain = local
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\r?\n[ \t]*(?:(?:\/\/|--|#|\*)[ \t]+)?/g, " ");
  const numbers: number[] = [];
  for (const [, list] of plain.matchAll(
    /\b(?:decisions? |ADRs?[ -])(\d{1,4}\b(?:(?:, (?:and )?| and |–|-)\d{1,4}\b)*)/gi,
  )) {
    for (const [, first, last] of list!.matchAll(/(\d+)(?:[–-](\d+))?/g)) {
      for (let n = Number(first); n <= Number(last ?? first); n++) numbers.push(n);
    }
  }
  return { numbers, links };
}

describe("an ADR's layout", () => {
  const decision =
    "# Keep the last price\n\nA missing feed can mean an outage, so we keep the dated price.";

  it("accepts the upstream template and its optional sections", () => {
    expect(hasAdrLayout(decision)).toBe(true);
    expect(hasAdrLayout(decision + "\n\n**Consequences:**\n\nAn effect.")).toBe(true);
    expect(
      hasAdrLayout(
        decision + "\n\n## Considered options\n\nAn alternative.\n\n## Consequences\n\nAn effect.",
      ),
    ).toBe(true);
  });

  it.each([
    "---\nstatus: accepted\n---\n\n" + decision,
    "# A title without a decision",
    decision + "\n\n**Why:** a separate reason.",
    decision + "\n\n## Changes\n\nA diary entry.",
    decision + "\n\n## Consequences\n\nAn effect.\n\n## Consequences\n\nAnother effect.",
  ])("rejects a missing decision or the former layout", (text) => {
    expect(hasAdrLayout(text)).toBe(false);
  });
});

describe("a text's decision citations", () => {
  it("reads single numbers, lists and ranges", () => {
    expect(decisionCitations("Per decision 36, and Decisions 40, 41 and 43.").numbers).toEqual([
      36, 40, 41, 43,
    ]);
    expect(decisionCitations("decisions 55–57 and\n// 60-61").numbers).toEqual([
      55, 56, 57, 60, 61,
    ]);
  });

  it("reads a linked number as its text, and checks the link's file", () => {
    expect(decisionCitations("decisions [60](adr/0060-a.md), [74](../adr/0074-b.md#why)")).toEqual({
      numbers: [60, 74],
      links: ["adr/0060-a.md", "../adr/0074-b.md"],
    });
  });

  it("checks sibling links, reference definitions and ADR-number citations", () => {
    expect(
      decisionCitations("ADR-0036 and [a reason](0036-a.md)\n[ref]: ../adr/0036-a.md"),
    ).toEqual({
      numbers: [36],
      links: ["0036-a.md", "../adr/0036-a.md"],
    });
  });

  it("skips a link to a past ADR pinned on GitHub", () => {
    const pinned =
      "https://github.com/Local-Cardboard/localcardboard/blob/8d4a1b8/docs/adr/0074-b.md";
    expect(decisionCitations(`dropped in [decision 74](${pinned}).`)).toEqual({
      numbers: [],
      links: [],
    });
  });
});

describe("the ADRs", () => {
  const adrFiles = readdirSync("docs/adr").filter((name) => name.endsWith(".md"));
  const adrNumbers = adrFiles.map((name) => Number(ADR_NAME.exec(name)?.[1]));

  function filesUnder(path: string): string[] {
    if (!statSync(path).isDirectory()) return [path];
    return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
  }

  // This file's own cases cite numbers no ADR has, on purpose.
  const files = [
    ...["src", "test", "docs", "drizzle", ".claude/skills", ".claude/hooks", ".github"].flatMap(
      filesUnder,
    ),
    ...readdirSync(".").filter((name) => /\.(md|ts|mjs)$/.test(name)),
  ].filter(
    (path) =>
      /\.(ts|tsx|mjs|md|sql|sh|yml|txt)$/.test(path) && path !== "test/decision-references.test.ts",
  );

  it("are each NNNN-slug.md, with a number of their own", () => {
    expect(adrFiles.filter((name) => !ADR_NAME.test(name))).toEqual([]);
    expect(new Set(adrNumbers).size).toBe(adrNumbers.length);
  });

  it("keep the format", () => {
    const misfits = adrFiles.filter(
      (name) => !hasAdrLayout(readFileSync(join("docs/adr", name), "utf8")),
    );
    expect(misfits).toEqual([]);
  });

  it("are there for every decision the repository cites", () => {
    const citations: string[] = [];
    const missing: string[] = [];
    for (const path of files) {
      const { numbers, links } = decisionCitations(readFileSync(path, "utf8"));
      for (const target of links) {
        if (!existsSync(join(dirname(path), target))) missing.push(`${path}: link to ${target}`);
      }
      for (const number of numbers) {
        citations.push(`${path}: decision ${number}`);
        if (!adrNumbers.includes(number)) missing.push(`${path}: decision ${number}`);
      }
    }

    expect(citations).toContain("src/lib/http-client/index.ts: decision 36");
    expect(missing).toEqual([]);
  });
});
