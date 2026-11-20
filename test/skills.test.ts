import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const skillsRoot = ".claude/skills";
const skillNames = readdirSync(skillsRoot);

describe("the repository's skills", () => {
  it.each(skillNames)("%s is named for its folder and says when to use it", (skillName) => {
    const text = readFileSync(join(skillsRoot, skillName, "SKILL.md"), "utf8");
    const frontMatter = /^---\n([\s\S]+?)\n---\n/.exec(text)?.[1] ?? "";

    expect(frontMatter).toMatch(new RegExp(`^name: ${skillName}$`, "m"));
    expect(frontMatter).toMatch(/^description: \S.{20,}$/m);
  });

  // Codex and Antigravity look in .agents/skills; Claude Code in .claude/skills.
  it("are the same folder for every model", () => {
    expect(realpathSync(".agents/skills")).toBe(realpathSync(skillsRoot));
  });
});
