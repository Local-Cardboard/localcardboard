import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Code, tests, comments and the agents' docs speak GLOSSARY.md: a word it lists under
// _Avoid_ fails here, in prose and in names (landingPage, landing_page, landing-page).
// GLOSSARY.md is the one list. A word avoided there is checked unless UNCHECKED says
// why it can't be; a word that is itself a glossary term (card, slug, art tag) is
// avoided only as the name of another term, which a word match can't tell apart.
const UNCHECKED: Record<string, string> = {
  user: "a dev tool's user, and User-Agent",
  store: "Store access is a term, and code stores things",
  "event type": "a DOM event's type, in the motion inspector",
  "double-faced card": "a real kind of card, as is:dfc reads it",
  expansion: "Scryfall's set type, as st:expansion reads it",
  edition: "in set names, e.g. Fourth Edition",
  normal: "an ordinary word, and Scryfall's layout normal",
  "mana symbol": "the symbols of a mana cost are mana",
  item: "an ordinary word: a list's items",
  listing: "Scryfall's bulk-data listing",
  available: "an ordinary word: a browser feature is available",
  "price on its own": "fine with a qualifier, which a word match can't see",
  "tcgplayer id on its own": "fine with a qualifier, which a word match can't see",
  keyword: "a Magic keyword ability, as kw: reads it",
  "option on its own": "fine with a qualifier, which a word match can't see",
  range: "an ordinary word: a range of values",
  radius: "a border radius, and a circle's",
  location: "window.location, and a file's location",
  history: "browser history, and an import's run history",
  "oracle tag": "Scryfall's name for its file and search word (oracle_tags, oracletag:)",
  tag: "the word for a tag itself; a tagging called a tag is the mistake",
  label: "a form or ARIA label, and a Scryfall tag's label field",
  calendar: "a calendar date",
  job: "the glossary's own word for the command that holds the runs",
  sync: "an ordinary word: a synchronous call",
};

// The folders checked. Scryfall's and MTGJSON's own data (test/fixtures) keeps their
// words, and this file names the unchecked ones.
const ROOTS = ["src", "test", "docs/agents", ".claude/skills"];
const SKIPPED = ["test/fixtures", "test/glossary.test.ts"];

// Each entry is a paragraph: **Term**:, its meaning, and maybe an _Avoid_: line.
const entries = readFileSync("GLOSSARY.md", "utf8")
  .split(/\n\n+/)
  .flatMap((entry) => {
    const term = /^\*\*(.+?)\*\*:\n/.exec(entry)?.[1];
    return term ? [{ term, avoid: /^_Avoid_: (.+)$/m.exec(entry)?.[1] ?? "" }] : [];
  });
const terms = new Set(entries.map(({ term }) => term.toLowerCase()));

// Each avoided word, and the term to say instead.
const avoided = new Map<string, string>();
for (const { term, avoid } of entries) {
  for (const word of avoid.replace(/\([^)]*\)/g, "").split(",")) {
    const lower = word.trim().toLowerCase();
    if (lower && !terms.has(lower)) avoided.set(lower, term);
  }
}

// Names split into words, case and separators dropped, comment marks taken off each line,
// so a term reads the same in prose, in a name and across a wrapped comment.
function asWords(text: string): string {
  return text
    .replace(/^[ \t]*(\/\/+|\/?\*+\/?|#+|>)/gm, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/(?<=[a-z0-9])[_-](?=[a-z0-9])/gi, " ")
    .toLowerCase();
}

function filesUnder(path: string): string[] {
  if (!existsSync(path) || SKIPPED.includes(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
}

describe("the glossary's avoided words", () => {
  it("leaves unchecked only words the glossary avoids", () => {
    expect(Object.keys(UNCHECKED).filter((word) => !avoided.has(word))).toEqual([]);
  });

  it("appear nowhere in code, tests, comments or the agents' docs", () => {
    const checked = [...avoided.keys()].filter((word) => !(word in UNCHECKED));
    const patterns = checked.map((word) => {
      const spaced = asWords(word).replaceAll(" ", "\\s+");
      return { word, pattern: new RegExp(`\\b${spaced}s?\\b`, "g") };
    });
    const found: string[] = [];
    for (const path of ROOTS.flatMap(filesUnder)) {
      const text = asWords(readFileSync(path, "utf8"));
      for (const { word, pattern } of patterns) {
        for (const match of text.matchAll(pattern)) {
          const line = text.slice(0, match.index).split("\n").length;
          found.push(`${path}:${line}: "${word}", say "${avoided.get(word)}" (GLOSSARY.md)`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
