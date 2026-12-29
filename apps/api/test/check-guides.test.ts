import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkGuides } from "../../../tools/check-guides";
import gitTrial from "./fixtures/git-guide-ablation.json";
import trial from "./fixtures/instruction-ablation.json";
import { gitFixtureEnv } from "./git-fixture";
import { temporaryFolder } from "./temporary-folder";

const guide = "docs/example/shops.md";

function example() {
  return new Map([
    ["AGENTS.md", "[Shops](docs/example/shops.md#shop-links)"],
    ["CLAUDE.md", "@AGENTS.md\n"],
    [guide, "## Shop links"],
  ]);
}

function median(triples: string[]) {
  expect(triples).toHaveLength(3);
  const scores = triples.map((run) => {
    expect(run).toMatch(/^[01]{8} [01]{4}$/);
    const [probes, judge] = run.split(" ");
    return 2 * probes!.replaceAll("0", "").length + judge!.replaceAll("0", "").length;
  });
  return scores.sort((a, b) => a - b)[1]!;
}

function retained<T extends { id: string }>(
  { arms, minimumGain }: { arms: T[]; minimumGain: number },
  tasks: (arm: T) => [string[], string[]],
) {
  expect(arms.map((arm) => arm.id)).toEqual(["C", "B", "A"]);
  expect(minimumGain).toBe(2);
  return arms
    .map((arm) => {
      const [first, second] = tasks(arm);
      return { ...arm, score: (median(first) + median(second)) / 2 };
    })
    .reduce((kept, next) => (next.score - kept.score >= minimumGain ? next : kept));
}

describe("check:guides", () => {
  it.runIf(process.platform === "linux")(
    "rejects a tracked loader symlink without dereferencing it",
    () => {
      const cwd = temporaryFolder("lcb-instructions-");
      const env = gitFixtureEnv();
      const script = "tools/check-guides.ts";
      mkdirSync(join(cwd, "tools"));
      copyFileSync(join(import.meta.dirname, "../../..", script), join(cwd, script));
      writeFileSync(join(cwd, "AGENTS.md"), "Keep credentials private.\n");
      writeFileSync(join(cwd, "alternative.md"), "@AGENTS.md\n");
      symlinkSync("alternative.md", join(cwd, "CLAUDE.md"));
      execFileSync("git", ["init", "-q", "--template="], { cwd, env });
      execFileSync("git", ["add", "."], { cwd, env });
      const result = spawnSync(process.execPath, [script], { cwd, env, encoding: "utf8" });
      expect(result.status).toEqual(1);
      expect(result.stderr).toContain("CLAUDE.md must be a regular file");
    },
  );

  it("reproduces the registered decisions for both instruction comparisons", () => {
    expect(retained(trial, (arm) => [arm.hours, arm.visitor])).toMatchObject({
      id: "C",
      skills: 0,
      score: 20,
    });
    expect(retained(gitTrial, (arm) => [arm.queue, arm.ci])).toMatchObject({
      id: "C",
      guideBytes: 0,
      score: 18.5,
    });
  });

  it("accepts long shared instructions and still checks their links", () => {
    const root = "Keep players’ information private.\n".repeat(100);
    expect(checkGuides(example().set("AGENTS.md", root))).toEqual([]);
    expect(checkGuides(example().set("AGENTS.md", root + "[Missing](gone.md)"))).toContainEqual(
      expect.stringContaining("gone.md is missing"),
    );
  });

  it.each(["", " \n"])("rejects empty shared instructions %j", (text) => {
    expect(checkGuides(example().set("AGENTS.md", text))).toContainEqual(
      expect.stringContaining("AGENTS.md must not be empty"),
    );
  });

  it("checks links between the PR template and the glossary as ordinary Markdown", () => {
    const files = example()
      .set(".github/pull_request_template.md", "[Terms](../GLOSSARY.md#language)")
      .set("GLOSSARY.md", "## Language");
    expect(checkGuides(files)).toEqual([]);
    expect(checkGuides(files.set("GLOSSARY.md", "## Terms"))).toContainEqual(
      expect.stringContaining("GLOSSARY.md has no heading #language"),
    );
  });

  it.each([
    ".agents/skills/new/SKILL.md",
    ".claude/skills",
    ".claude/rules/deploy.md",
    ".cursor/rules/app.mdc",
    ".github/copilot-instructions.md",
    "src/CLAUDE.local.md",
    "GEMINI.md",
    "nested/.claude/commands/new.md",
    "skills-lock.json",
    "docs/agents/git.md",
    "docs/agents/workflow.md",
    ".codex/skills/sample/references.txt",
    ".github/skills/sample/",
    ".clinerules",
  ])("detects an extra instruction entry point at %s", (path) => {
    expect(checkGuides(example().set(path, ""))).toContainEqual(expect.stringContaining(path));
  });

  it("resolves references and ignores external links, code and nested worktrees", () => {
    const files = example();
    files.set(
      "README.md",
      [
        "[External guide][old]",
        "[old]: https://example.org/guide.md",
        "[Shop guide][SHOPS] and [shops][]",
        "[Shop guide](/docs/example/shops.md#shop-links)",
        "[External](//example.org/old.md)",
        "[shops]: docs/example/shops.md#shop-links",
        "Inline `[example](missing.md)`.",
        "```md\n[example](missing.md)\n```",
      ].join("\n"),
    );
    files.set("node_modules/example/AGENTS.md", "Other rules");
    files.set(".claude/worktrees/other/CLAUDE.md", "Other rules");
    expect(checkGuides(files)).toEqual([]);
  });

  it.each([
    [guide, "Run `npm run deck` with `--link made-up-id`."],
    [".agents/skills/deck/check.sh", 'pnpm run deck -- "--link" made-up-id'],
  ])("rejects a package manager command with --link in %s: %j", (file, text) => {
    expect(checkGuides(example().set(file, `## Shop links\n\n${text}`))).toContainEqual(
      expect.stringContaining(`${file} names a package manager and --link`),
    );
  });

  it.each([
    "Run `./node_modules/.bin/tsx src/lib/deck/command.ts --link made-up-id`.",
    "```sh\nnpm run searchd:build\ntsx command.ts --link made-up-id\n```",
    "Run `npm test`.\nThe `--link` flag can call Moxfield.",
  ])("accepts %j", (text) => {
    expect(checkGuides(example().set(guide, `## Shop links\n\n${text}`))).toEqual([]);
  });

  it.each(["AGENTS.md", "CLAUDE.md"])("requires the tracked entry point %s", (file) => {
    const files = example();
    files.delete(file);
    expect(checkGuides(files)).toContainEqual(expect.stringContaining(`${file} is missing`));
  });

  it("rejects rules below the loader", () => {
    const files = example().set("CLAUDE.md", "@AGENTS.md\n\n## Claude only\n\n- One rule\n");
    expect(checkGuides(files)).toContainEqual(expect.stringContaining("only @AGENTS.md"));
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
        "[shop guide]: docs/example/shops.md#shop-links",
        "[A\nlist]: docs/example/shops.md",
        "[unfinished\n \t\ntext](gone.md) and [one][two\n\nthree]",
      ].join("\n\n"),
    );
    expect(checkGuides(files)).toEqual([]);
  });

  it.each([
    ["AGENTS.md", "[Guide](docs/gone.md)", "docs/gone.md"],
    ["AGENTS.md", "[Shop\nguide](docs/example/shops.md#gone)", "#gone"],
    ["AGENTS.md", "[Guide](\n  gone.md)", "gone.md"],
    [guide, "Text `\n## Links\n[Broken](gone.md)\n`", "gone.md"],
    [guide, "[Docs][open\\[bracket]\n\n[open\\[bracket]: gone.md", "gone.md"],
    [guide, "[Home](/gone.md)", "/gone.md"],
    [guide, "[Home][hom]\n[home]: ../../AGENTS.md", "[hom]"],
    ["AGENTS.md", "[Guide][guide]\n[guide]: gone.md", "gone.md"],
    ["AGENTS.md", "[Guide](docs/example/shops.md#gone)", "#gone"],
    ["CLAUDE.md", "@AGENTS.md\nMore rules", "@AGENTS.md"],
    ["CLAUDE.md", "## Claude only\n\n- More rules\n", "@AGENTS.md"],
    ["CLAUDE.md", "@AGENTS.md\n\n## Claude only\n\n- One rule\n\n ## Shared\n", "only @AGENTS.md"],
    ["src/AGENTS.override.md", "Other rules", "AGENTS.override.md"],
    ["test/CLAUDE.md", "Other rules", "CLAUDE.md"],
  ])("reports the source and bad reference in %s for %s", (file, text, reference) => {
    const errors = checkGuides(example().set(file, text));
    expect(errors.some((error) => error.includes(file) && error.includes(reference))).toBe(true);
  });
});
