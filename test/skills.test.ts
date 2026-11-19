import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const skillsRoot = ".claude/skills";
const skillNames = readdirSync(skillsRoot);
const emilSkillsRoot = "/home/lcb-claude/claude-marketplaces/ronny/emil/skills";

describe("the repository's skills", () => {
  it.each(skillNames)("%s is named for its folder and says when to use it", (skillName) => {
    const text = readFileSync(join(skillsRoot, skillName, "SKILL.md"), "utf8");
    const frontMatter = /^---\n([\s\S]+?)\n---\n/.exec(text)?.[1] ?? "";

    expect(frontMatter).toMatch(new RegExp(`^name: ${skillName}$`, "m"));
    expect(frontMatter).toMatch(/^description: \S.{40,}$/m);
  });

  // Codex and Antigravity look in .agents/skills; Claude Code in .claude/skills.
  it("are the same folder for every model", () => {
    expect(realpathSync(".agents/skills")).toBe(realpathSync(skillsRoot));
  });
});

describe("the design router", () => {
  const router = readFileSync(join(skillsRoot, "design-router/SKILL.md"), "utf8");
  const tableRows = router.split("\n").filter((line) => /^\| [A-Z]/.test(line));
  const routedSkills = tableRows.flatMap((row) =>
    [...(row.split("|")[2] ?? "").matchAll(/`([a-z-]+)`/g)].map((match) => match[1] ?? ""),
  );
  const emilSkills = routedSkills.filter((name) => name !== "paper");

  it("routes every step to at least one skill", () => {
    expect(tableRows.length).toBeGreaterThan(10);
    expect(emilSkills.length).toBeGreaterThanOrEqual(tableRows.length - 1);
  });

  // Emil's skills live outside the repository, on the development server only.
  it.skipIf(!existsSync(emilSkillsRoot))("names only skills that exist", () => {
    const missing = emilSkills.filter(
      (name) => !existsSync(join(emilSkillsRoot, name, "SKILL.md")),
    );
    expect(missing).toEqual([]);
  });
});
