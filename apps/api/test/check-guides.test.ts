import { describe, expect, it } from "vitest";
import { checkGuides } from "../../../tools/check-guides";

const guide = "docs/agents/shops.md";

function example() {
  return new Map([
    ["AGENTS.md", "[Shops](docs/agents/shops.md#shop-links)"],
    ["CLAUDE.md", "@AGENTS.md\n"],
    [guide, "## Shop links"],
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

  it("resolves references and ignores external links, code and nested worktrees", () => {
    const files = example();
    files.set(
      "README.md",
      [
        "[External guide][old]",
        "[old]: https://example.org/guide.md",
        "[Shop guide][SHOPS] and [shops][]",
        "[Shop guide](/docs/agents/shops.md#shop-links)",
        "[External](//example.org/old.md)",
        "[shops]: docs/agents/shops.md#shop-links",
        "Inline `[example](missing.md)`.",
        "```md\n[example](missing.md)\n```",
      ].join("\n"),
    );
    files.set("node_modules/example/AGENTS.md", "Other rules");
    files.set(".claude/worktrees/other/CLAUDE.md", "Other rules");
    expect(checkGuides(files)).toEqual([]);
  });

  it.each([
    [guide, "Run `npm run deck -- --link made-up-id`."],
    [guide, "Run `npm run deck` with `--link made-up-id`."],
    [guide, "Run `npm run deck --\n--link made-up-id`."],
    [guide, "> Run `npm run deck --\n> --link made-up-id`."],
    [guide, "```sh\nnpx tsx command.ts \\\n  --link made-up-id\n```"],
    [guide, "```sh\nbun run deck --link=made-up-id\n```"],
    [".agents/skills/deck/check.sh", 'pnpm run deck -- "--link" made-up-id'],
  ])("rejects a package manager command with --link in %s: %j", (file, text) => {
    expect(checkGuides(example().set(file, `## Shop links\n\n${text}`))).toEqual([
      expect.stringContaining(`${file} names a package manager and --link`),
    ]);
  });

  it.each([
    "Run `./node_modules/.bin/tsx src/lib/deck/command.ts --link made-up-id`.",
    "```sh\nnpm run searchd:build\ntsx command.ts --link made-up-id\n```",
    "Run `npm test`.\nThe `--link` flag can call Moxfield.",
    "`bun install --linker isolated`",
  ])("accepts %j", (text) => {
    expect(checkGuides(example().set(guide, `## Shop links\n\n${text}`))).toEqual([]);
  });

  it.each(["AGENTS.md", "CLAUDE.md"])("requires the tracked entry point %s", (file) => {
    const files = example();
    files.delete(file);
    expect(checkGuides(files)).toContainEqual(expect.stringContaining(`${file} is missing`));
  });

  it("accepts rules for Claude alone below the import", () => {
    const files = example().set("CLAUDE.md", "@AGENTS.md\n\n## Claude only\n\n- One rule\n");
    expect(checkGuides(files)).toEqual([]);
  });

  it("resolves repeated headings but ignores headings inside examples", () => {
    const files = example().set(guide, "## Shop links\n## Shop links\n```\n## Shop links\n```");
    expect(checkGuides(files.set("README.md", `[Second](${guide}#shop-links-1)`))).toEqual([]);
    expect(checkGuides(files.set("README.md", `[Third](${guide}#shop-links-2)`))).toContainEqual(
      expect.stringContaining("#shop-links-2"),
    );
  });

  it("accepts tracked source files and directories but rejects untracked targets", () => {
    const files = example().set(
      guide,
      "## Shop links\n[Route](../../src/shops.ts) in [src](/src/)",
    );
    files.set("src/shops.ts", "");
    expect(checkGuides(files)).toEqual([]);
    files.delete("src/shops.ts");
    expect(checkGuides(files)).toContainEqual(
      expect.stringContaining("src/shops.ts is missing or untracked"),
    );
  });

  it("reports a broken definition once even if several links use it", () => {
    const files = example().set("README.md", "[One][doc] and [Two][doc]\n\n[doc]: gone.md");
    expect(checkGuides(files)).toEqual([expect.stringContaining("gone.md")]);
  });

  it("resolves wrapped labels across paragraphs without joining separate brackets", () => {
    const files = example().set(
      "README.md",
      [
        "[Shops][shop\n guide] and [Shop\nguide][]",
        "[Shop guide][a list]",
        "> [Shops][shop\n> guide]",
        "Example: `[Shop\nguide](gone.md)`",
        "``[Shop\nguide](gone.md)``",
        "> ~~~md\n> [demo]: gone.md\n> ~~~",
        "[shop guide]: docs/agents/shops.md#shop-links",
        "[A\nlist]: docs/agents/shops.md",
        "[unfinished\n \t\ntext](gone.md) and [one][two\n\nthree]",
      ].join("\n\n"),
    );
    expect(checkGuides(files)).toEqual([]);
  });

  it.each([
    ["AGENTS.md", "[Guide](docs/gone.md)", "docs/gone.md"],
    ["AGENTS.md", "[Shop\nguide](docs/gone.md)", "docs/gone.md"],
    ["AGENTS.md", "[Shop\nguide](docs/agents/shops.md#gone)", "#gone"],
    ["AGENTS.md", "[Guide](\n  gone.md)", "gone.md"],
    [guide, "Text `\n## Links\n[Broken](gone.md)\n`", "gone.md"],
    [guide, "[Docs][open\\[bracket]\n\n[open\\[bracket]: gone.md", "gone.md"],
    [guide, "[Go\nhome][missing]", "[missing]"],
    [guide, "[Home][missing\nlabel]", "[missing label]"],
    [guide, "[Go\nhome][]", "[Go home]"],
    [guide, "[Home](/gone.md)", "/gone.md"],
    [guide, "[Home][hom]\n[home]: ../../AGENTS.md", "[hom]"],
    [guide, "[Home][]", "[Home]"],
    ["AGENTS.md", "[Guide][guide]\n[guide]: gone.md", "gone.md"],
    ["AGENTS.md", "[Guide](docs/agents/shops.md#gone)", "#gone"],
    ["CLAUDE.md", "@AGENTS.md\nMore rules", "@AGENTS.md"],
    ["CLAUDE.md", "## Claude only\n\n- More rules\n", "@AGENTS.md"],
    ["CLAUDE.md", "@AGENTS.md\n\n## Claude only\n\n- One rule\n\n ## Shared\n", "## Claude only"],
    ["src/AGENTS.override.md", "Other rules", "AGENTS.override.md"],
    ["test/CLAUDE.md", "Other rules", "CLAUDE.md"],
  ])("reports the source and bad reference in %s for %s", (file, text, reference) => {
    const errors = checkGuides(example().set(file, text));
    expect(errors.some((error) => error.includes(file) && error.includes(reference))).toBe(true);
  });
});
