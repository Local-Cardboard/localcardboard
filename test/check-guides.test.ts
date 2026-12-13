import { describe, expect, it } from "vitest";
import { checkGuides } from "@/tools/check-guides";

const index = "docs/adr/README.md";
const first = "docs/adr/0001-first.md";
const third = "docs/adr/0003-third.md";
const guide = "docs/agents/shops.md";
const entries = [
  "| [1](0001-first.md) | **Replaced** by [3](0003-third.md). |",
  "| [3](0003-third.md) | Current. |",
];

function example() {
  return new Map([
    ["AGENTS.md", "[Shops](docs/agents/shops.md#shop-links)"],
    ["CLAUDE.md", "@AGENTS.md\n"],
    [guide, "## Shop links\nRead decisions [1](../adr/0001-first.md) and 3."],
    [index, entries.join("\n")],
    [first, "**Replaced by decision [3](0003-third.md).**"],
    [third, "Replaces [decision 1](0001-first.md)."],
  ]);
}

describe("check:guides", () => {
  describe("verification recipes", () => {
    const folder = ".agents/skills/verify-localcardboard/features";
    const path = `${folder}/shops.md`;
    const recipe = [
      "# Shops",
      "Players find shops nearby.",
      "## Sub-features",
      "- `shops-area` limits the list to nearby shops.",
      "## How to get to it (user POV)",
      "Open /api/shops.",
      "## Driving it with lcb-verify",
      "Preconditions:",
      "Start the site.",
      "```sh\n## A shell comment\n$V doctor\n```",
      "## Gotchas",
      "Keep the same search area.",
    ].join("\n\n");

    it("ignores the index and headings in shell examples", () => {
      const files = example().set(`${folder}/README.md`, "# Recipes").set(path, recipe);
      expect(checkGuides(files)).toEqual([]);
    });

    it.each([
      ["# Shops", "Shops", "title"],
      ["Players find shops nearby.", "", "paragraph"],
      ["Players find shops nearby.", "One.\n\nTwo.", "paragraph"],
      ["## Gotchas", "## Notes", "Gotchas"],
      ["## Gotchas", "## More\n\n## Gotchas", "Gotchas"],
      ["## Sub-features", "## Gotchas", "Sub-features"],
      ["- `shops-area`", "-", "ID"],
      ["Open /api/shops.", "", "How to get to it"],
      ["Preconditions:", "Launch first.", "Preconditions:"],
    ])("reports a malformed recipe after replacing %s", (before, after, hint) => {
      const errors = checkGuides(example().set(path, recipe.replace(before, after)));
      expect(errors.some((error) => error.includes(path) && error.includes(hint))).toBe(true);
    });
  });

  it("allows gaps, pinned history and examples that are not instructions", () => {
    const files = example();
    files.set(
      "README.md",
      [
        "[decision 2](https://example.org/blob/abc/docs/adr/0002-old.md)",
        "[Shop guide][SHOPS] and [shops][]",
        "[Shop guide](/docs/agents/shops.md#shop-links)",
        "[External](//example.org/old.md)",
        "[shops]: docs/agents/shops.md#shop-links",
        "Inline `[example](missing.md)` and ADR-0003.",
        "```md\n[example](missing.md) and decision 2\n```",
      ].join("\n"),
    );
    files.set("node_modules/example/AGENTS.md", "decision 2");
    files.set(".claude/worktrees/other/CLAUDE.md", "decision 2");
    expect(checkGuides(files)).toEqual([]);
  });

  it.each(["AGENTS.md", "CLAUDE.md", index])("requires the tracked entry point %s", (file) => {
    const files = example();
    files.delete(file);
    expect(checkGuides(files)).toContainEqual(expect.stringContaining(`${file} is missing`));
  });

  it("resolves repeated headings but ignores headings inside examples", () => {
    const files = example().set(guide, "## Shop links\n## Shop links\n```\n## Shop links\n```");
    expect(checkGuides(files.set("README.md", `[Second](${guide}#shop-links-1)`))).toEqual([]);
    expect(checkGuides(files.set("README.md", `[Third](${guide}#shop-links-2)`))).toContainEqual(
      expect.stringContaining("#shop-links-2"),
    );
  });

  it("accepts pinned historical decisions in reference links", () => {
    const files = example().set(
      guide,
      "## Shop links\nSee [decision 2][old].\n\n[old]: https://example.org/blob/abc/docs/adr/0002-old.md",
    );
    expect(checkGuides(files)).toEqual([]);
  });

  it("reports a broken definition once even if several links use it", () => {
    const files = example().set("README.md", "[One][doc] and [Two][doc]\n\n[doc]: gone.md");
    expect(checkGuides(files)).toEqual([expect.stringContaining("gone.md")]);
  });

  it("uses the same paths for guide links, index entries and replacements", () => {
    const files = example();
    files.set(first, `Replaced by decision [3](/${third}).`);
    files.set(
      index,
      `| [1](/${first}) | Replaced by [3][current]. |\n| [3][current] | Current. |\n\n[current]: /${third}`,
    );
    expect(checkGuides(files)).toEqual([]);
  });

  it.each([
    ["AGENTS.md", "[Guide](docs/gone.md)", "docs/gone.md"],
    [guide, "[Home](/gone.md)", "/gone.md"],
    [guide, "[Home][hom]\n[home]: ../../AGENTS.md", "[hom]"],
    [guide, "[Home][]", "[Home]"],
    ["AGENTS.md", "[Guide][guide]\n[guide]: gone.md", "gone.md"],
    ["AGENTS.md", "[Guide](docs/agents/shops.md#gone)", "#gone"],
    [guide, "Read decisions 1 and 2.", "decision 2"],
    [guide, "See ADR-0002.", "decision 2"],
    [guide, "Read decisions 1–3.", "decision 2"],
    [guide, "Read decisions 3–1.", "3–1"],
    ["src/shops.ts", "// See decisions 1,\n// 2 and 3.", "decision 2"],
    [guide, "See [decision 1](../adr/0003-third.md).", "0003-third.md"],
    [guide, "See [decision 1][card].\n\n[Card]: ../adr/0003-third.md", "0003-third.md"],
    [guide, "See [decision 1][].\n\n[decision 1]: /docs/adr/0003-third.md", "0003-third.md"],
    ["CLAUDE.md", "@AGENTS.md\nMore rules", "@AGENTS.md"],
    ["src/AGENTS.override.md", "Other rules", "AGENTS.override.md"],
    ["test/CLAUDE.md", "Other rules", "CLAUDE.md"],
    ["docs/adr/0003-twin.md", "Another decision", "0003-twin.md"],
    [index, entries[0]!, "0003-third.md"],
    [index, [...entries, entries[1]].join("\n"), "0003-third.md"],
    [first, "**Replaced by decision [2](0002-missing.md).**", "0002-missing.md"],
    [first, "**Replaced by decision [3](README.md).**", "README.md"],
    [first, "There is no replacement.", "3"],
  ])("reports the source and bad reference in %s for %s", (file, text, reference) => {
    const errors = checkGuides(example().set(file, text));
    expect(errors.some((error) => error.includes(file) && error.includes(reference))).toBe(true);
  });

  it.each(["Replaced by", "**Replaced** by", "**Replaced by**", "Superseded by"])(
    "rejects a cycle marked %s in both the index and the records",
    (marker) => {
      const files = example();
      files.set(third, `${marker} decision [1](0001-first.md).`);
      files.set(index, entries.join("\n").replace("Current.", `${marker} [1](0001-first.md).`));
      expect(checkGuides(files).join("\n")).toMatch(/cycle.*1.*3.*1/i);
    },
  );
});
