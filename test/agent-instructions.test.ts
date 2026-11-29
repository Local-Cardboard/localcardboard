import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";

// Every agent loads AGENTS.md whole, Claude through CLAUDE.md's import. An agent that cuts a
// file too long for it, or reads a second file beside it, follows rules the others never see.

// The checkout's files, untracked ones included, without what .gitignore leaves out.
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
    const text = readFileSync("AGENTS.md");
    expect(text.toString("utf8").trimEnd().split("\n").length).toBeLessThanOrEqual(200);
    expect(text.length).toBeLessThanOrEqual(16_000);
  });

  // Codex reads AGENTS.override.md in place of AGENTS.md, and reads an AGENTS.md in each
  // folder down to where it runs; Claude and Antigravity load nested files of their own.
  it("are the root AGENTS.md and CLAUDE.md alone", () => {
    const instructionFiles = files.filter((file) =>
      /^(AGENTS|CLAUDE|GEMINI)(\.override)?\.md$/.test(basename(file)),
    );
    expect(instructionFiles.sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });

  // A carriage return makes a pattern match nothing, so what it names gets committed.
  it("ignore files through a .gitignore with no carriage return or blank-looking line", () => {
    const lines = readFileSync(".gitignore", "utf8").split("\n");
    expect(lines.filter((line) => line.includes("\r") || /^\s+$/.test(line))).toEqual([]);
  });
});
