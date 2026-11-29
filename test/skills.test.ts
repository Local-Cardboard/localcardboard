import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const skillsRoot = ".claude/skills";
const skillNames = readdirSync(skillsRoot);

describe("the repository's skills", () => {
  it.each(skillNames)("%s is named for its folder and says when to use it", (skillName) => {
    const text = readFileSync(join(skillsRoot, skillName, "SKILL.md"), "utf8");
    const frontMatter = /^---\n([\s\S]+?)\n---\n/.exec(text)?.[1] ?? "";

    expect(frontMatter).toMatch(new RegExp(`^name: ${skillName}$`, "m"));
    expect(frontMatter).toMatch(/^description: \S.{40,}$/m);
  });

  // The Agent Skills spec's limits: a description of at most 1,024 characters, and a body
  // under 500 lines. SKILL.md is a file, not a link, as a loader may not follow one.
  it.each(skillNames)("%s fits every loader", (skillName) => {
    const file = join(skillsRoot, skillName, "SKILL.md");
    const [, frontMatter = "", body = ""] =
      /^---\n([\s\S]+?)\n---\n([\s\S]*)$/.exec(readFileSync(file, "utf8")) ?? [];
    const description = /^description: (.*)$/m.exec(frontMatter)?.[1] ?? "";

    expect(lstatSync(file).isFile()).toBe(true);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(body.trimEnd().split("\n").length).toBeLessThan(500);
  });

  // Codex and Antigravity look in .agents/skills; Claude Code in .claude/skills.
  it("are the same folder for every model", () => {
    expect(realpathSync(".agents/skills")).toBe(realpathSync(skillsRoot));
  });
});
