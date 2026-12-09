import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// docs/agents/search-words.md puts helpers shared by word groups in their own files.
describe("word group files", () => {
  const dir = "src/db/search";
  const files = readdirSync(dir).filter((file) => file.endsWith(".ts"));
  const source = new Map(files.map((file) => [file, readFileSync(`${dir}/${file}`, "utf8")]));
  const groups = files.filter((file) => /: WordGroup = \{/.test(source.get(file)!));

  const allowed = new Map([
    // Extras show when a search names their set (by code, for s:, or by block, for b:), so
    // extras.ts asks the s: and b: words themselves which sets a term names (#98).
    ["extras.ts <- sets.ts", "the s: and b: conditions"],
    // The search command's --every-word checks every land list name against the full
    // card database (#127).
    ["command.ts <- is-words.ts", "the land list name check"],
    ["closed-sql.ts <- printing-words.ts", "illustrationCount for the snapshot"],
    ["closed-sql.ts <- tags.ts", "squashed tag fold for the snapshot"],
    ["daemon-search.ts <- names.ts", "did-you-mean suggestion helpers"],
  ]);

  it("are found", () => {
    expect(groups).toEqual(expect.arrayContaining(["card-words.ts", "is-words.ts", "sets.ts"]));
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
