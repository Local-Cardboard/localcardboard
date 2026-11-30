import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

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
  // under 500 lines.
  it.each(skillNames)("%s fits every loader", (skillName) => {
    const file = join(skillsRoot, skillName, "SKILL.md");
    const [, frontMatter = "", body = ""] =
      /^---\n([\s\S]+?)\n---\n([\s\S]*)$/.exec(readFileSync(file, "utf8")) ?? [];
    const description: unknown = parse(frontMatter)?.description;

    expect(lstatSync(file).isFile()).toBe(true);
    expect(typeof description).toBe("string");
    expect(String(description).length).toBeLessThanOrEqual(1024);
    expect(body.split("\n").length - (body.endsWith("\n") ? 1 : 0)).toBeLessThan(500);
  });

  // Codex and Antigravity look in .agents/skills; Claude Code in .claude/skills.
  it("are the same folder for every model", () => {
    expect(realpathSync(".agents/skills")).toBe(realpathSync(skillsRoot));
  });
});
