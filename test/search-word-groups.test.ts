import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// docs/agents/search-words.md, "One file per word group": a piece two groups need goes
// in a file both import, not in either group's file. So a group's file is imported by
// engine.ts, which routes to it, and by nothing else in src/db/search.
describe("word group files", () => {
  const dir = "src/db/search";
  const files = readdirSync(dir).filter((file) => file.endsWith(".ts"));
  const source = new Map(files.map((file) => [file, readFileSync(`${dir}/${file}`, "utf8")]));
  const groups = files.filter((file) => /: WordGroup = \{/.test(source.get(file)!));

  // Imports that cross groups on purpose, each with its reason.
  const allowed = new Map([
    // Extras show when a search names their set (by code, for s:), so extras.ts asks the s:
    // and b: words themselves which sets a term names (#98).
    ["extras.ts <- sets.ts", "the s: condition"],
    ["extras.ts <- blocks.ts", "the b: condition"],
    // The search command's --every-word checks every land list name against the full
    // card database (#127).
    ["command.ts <- land-lists.ts", "the land list name check"],
  ]);

  it("are found", () => {
    expect(groups).toEqual(expect.arrayContaining(["layouts.ts", "default.ts", "sets.ts"]));
  });

  it("are imported only by engine.ts", () => {
    const crossings = files.flatMap((importer) =>
      groups
        .filter((group) => group !== importer && importer !== "engine.ts")
        .filter((group) => source.get(importer)!.includes(`from "./${group.slice(0, -3)}"`))
        .map((group) => `${importer} <- ${group}`),
    );
    expect(crossings.filter((crossing) => !allowed.has(crossing))).toEqual([]);
    expect([...allowed.keys()].filter((crossing) => !crossings.includes(crossing))).toEqual([]);
  });
});
