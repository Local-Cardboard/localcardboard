import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// DESIGN.md's rules a search can check, so no reviewer has to.
describe("DESIGN.md, phone floor", () => {
  const styled = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(css|tsx?)$/.test(name))
    .map((name) => join("src", name));

  // A phone's `100vh` is taller than what its browser shows while the toolbar is up.
  it("uses dvh or svh, never 100vh", () => {
    expect(styled.length).toBeGreaterThan(0);
    expect(styled.filter((path) => /\b100vh\b/.test(readFileSync(path, "utf8")))).toEqual([]);
  });
});

// Councils and design rounds run as Ronny set them on Nov 13, 2026 (plan #402,
// spec #404): a council only on his word, its rules in our copy of tstack's
// `council` skill, run until both seats agree; prototype rounds are his, with no cap.
describe("councils and design rounds", () => {
  const council = ".claude/skills/council/SKILL.md";

  // Claude Code finds a project skill at .claude/skills/<name>/SKILL.md and offers it
  // by the name and description in its frontmatter; a skill without them doesn't load
  // as `council`, and Ronny's "council" runs no copy of ours.
  it("has a council skill Claude Code loads as `council`", () => {
    expect(existsSync(council)).toBe(true);
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(council, "utf8"))?.[1] ?? "";
    const field = (key: string) => new RegExp(`^${key}: *(.+)$`, "m").exec(frontmatter)?.[1];

    expect(field("name")).toBe("council");
    expect(field("description")).toMatch(/council/i);
  });

  // What an agent is told to follow: the rules files, docs/agents, and the repo's
  // skills. DESIGN.md's dated entries are a record of past rounds, not rules.
  const ruleFiles = [
    "AGENTS.md",
    "CLAUDE.md",
    ...["docs/agents", ".agents", ".claude/skills"].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".md"))
        .map((name) => `${dir}/${name}`),
    ),
  ];

  // A cap sent the Nov 12–13 councils and prototype rounds to a stop Ronny hadn't
  // chosen ("it needs to run until the council agrees"); a rule that counts rounds
  // for either brings one back. `sol-loop`'s own budget is for a ticket's review.
  it("states no limit on council or prototype rounds", () => {
    const count =
      /\b(two|three|four|five|six|seven|eight|nine|ten|\d+)[- ]rounds?\b|\b(up to|at most|max(imum)?( of)?) \w+ rounds?\b|\bround (budget|cap)\b/i;
    const capped = ruleFiles.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => /council|prototype|design round/i.test(line) && count.test(line))
        .map((line) => `${file}: ${line.trim().slice(0, 120)}`),
    );

    expect(ruleFiles).toContain(council);
    expect(capped).toEqual([]);
  });
});
