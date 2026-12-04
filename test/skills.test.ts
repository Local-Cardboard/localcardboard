import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const skillsRoot = ".claude/skills";
const skillNames = existsSync(skillsRoot) ? readdirSync(skillsRoot) : [];

// Each `/name` a skill's text names whose name ends in -skill, as a command that keeps a
// skill current does (/maintain-verification-skill), and no skill here has. A Tailwind
// modifier (`/leading`) or a page's path ends otherwise.
function deadSkillCommands(text: string, skills: readonly string[]): string[] {
  return [...text.matchAll(/`\/([a-z][a-z0-9-]*-skill)`/g)]
    .map(([, name]) => name!)
    .filter((name) => !skills.includes(name));
}

// Named before this check, in skills a later change brings back in line: drop each entry
// once its skill no longer names the command.
const NAMED_BEFORE: readonly string[] = [
  "prove-search-text: /maintain-formal-verification-skill",
  "verify-localcardboard: /maintain-verification-skill",
];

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

  it("name no command that keeps a skill current unless a skill here is it", () => {
    const dead = skillNames.flatMap((skillName) =>
      deadSkillCommands(readFileSync(join(skillsRoot, skillName, "SKILL.md"), "utf8"), skillNames)
        .map((name) => `${skillName}: /${name}`)
        .filter((named) => !NAMED_BEFORE.includes(named)),
    );
    expect(dead).toEqual([]);
  });

  // Codex and Antigravity look in .agents/skills; Claude Code in .claude/skills.
  it.skipIf(!existsSync(skillsRoot))("are the same folder for every model", () => {
    expect(realpathSync(".agents/skills")).toBe(realpathSync(skillsRoot));
  });
});

describe("a skill's dead commands", () => {
  it("are the -skill commands no skill here is", () => {
    const text =
      "Keep it current with `/maintain-verification-skill`, or `/verify-localcardboard-skill`. " +
      "No `/leading` modifier, no `/no-such-page`, and `/create-verification-skill` is dead.";
    expect(deadSkillCommands(text, ["verify-localcardboard-skill"])).toEqual([
      "maintain-verification-skill",
      "create-verification-skill",
    ]);
  });
});
