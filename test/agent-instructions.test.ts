import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  {
    encoding: "utf8",
  },
)
  .split("\0")
  .filter(Boolean);

describe("the agents' instructions", () => {
  // Claude's guidance keeps a memory file under 200 lines; Antigravity cuts its rules at
  // about 24,000 characters and Codex its project docs at 32 KiB.
  it("keep AGENTS.md under 200 lines and 16,000 bytes", () => {
    const bytes = readFileSync("AGENTS.md");
    const text = bytes.toString("utf8");
    expect(text.split("\n").length - (text.endsWith("\n") ? 1 : 0)).toBeLessThanOrEqual(200);
    expect(bytes.length).toBeLessThanOrEqual(16_000);
  });

  it("can follow the relative Markdown links in AGENTS.md and its task guides", () => {
    const guides = files.filter(
      (file) => file === "AGENTS.md" || /^docs\/agents\/.*\.md$/.test(file),
    );
    for (const file of guides) {
      const markdown = readFileSync(file, "utf8");
      for (const [, target] of markdown.matchAll(/\]\(([^#\s)]+)(?:#[^)]*)?\)/g)) {
        if (!target || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(target)) continue;
        expect(existsSync(resolve(dirname(file), target)), `${file} links to ${target}`).toBe(true);
      }
    }
  });

  // Codex reads AGENTS.override.md in place of AGENTS.md, and reads an AGENTS.md in each
  // folder down to where it runs; Claude and Antigravity load nested files of their own.
  it("are the root AGENTS.md and CLAUDE.md alone", () => {
    const instructionFiles = files.filter((file) =>
      /^(AGENTS|CLAUDE|GEMINI)(\.override)?\.md$/.test(basename(file)),
    );
    expect(instructionFiles.sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });

  // A lone carriage return joins two patterns into one, and git keeps a trailing tab in the
  // pattern, so either line matches nothing and what it names gets committed.
  it("ignore files through a .gitignore with no carriage return or trailing whitespace", () => {
    const lines = readFileSync(".gitignore", "utf8").split("\n");
    expect(lines.filter((line) => line.includes("\r") || /\s$/.test(line))).toEqual([]);
  });
});
