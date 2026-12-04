import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { RULES } from "../.claude/hooks/guard-rules.mjs";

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

  it("can follow the relative Markdown links in AGENTS.md, README.md and the task guides", () => {
    const guides = files.filter(
      (file) => file === "AGENTS.md" || file === "README.md" || /^docs\/agents\/.*\.md$/.test(file),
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

  // Claude reads CLAUDE.md, Codex and Antigravity AGENTS.md: one import keeps them one text.
  it("give Claude AGENTS.md through a CLAUDE.md that only imports it", () => {
    expect(readFileSync("CLAUDE.md", "utf8")).toBe("@AGENTS.md\n");
  });

  it("are documented for every rule the shell guard has", () => {
    const guide = "docs/agents/agent-guard.md";
    if (!existsSync(guide)) return;
    const documented = [...readFileSync(guide, "utf8").matchAll(/^\| ([A-Z]\d) \|/gm)].map(
      ([, rule]) => rule,
    );
    expect(Object.keys(RULES).filter((rule) => !documented.includes(rule))).toEqual([]);
  });
});

describe("the agents' settings", () => {
  const json = <T>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;

  // Greptile reviews only when asked, never a draft, and approves nothing.
  it("keep Greptile from reviewing on its own or approving", () => {
    expect(json<object>(".greptile/config.json")).toMatchObject({
      autoReview: [],
      triggerOnDrafts: false,
      autoApprove: { enabled: false },
    });
  });

  it("give Greptile only files that exist", () => {
    const { files: context } = json<{ files: { path: string }[] }>(".greptile/files.json");
    expect(context.map(({ path }) => path).filter((path) => !existsSync(path))).toEqual([]);
  });

  // Claude's own memory would split what agents know from Mem0's (docs/agents/memory.md);
  // the denials keep keys, the GitHub App's sign-in and the guard's own files out of reach.
  it("keep Claude's memory off and its denials in place", () => {
    const settings = json<{ autoMemoryEnabled?: boolean; permissions: { deny: string[] } }>(
      ".claude/settings.json",
    );
    expect(settings.autoMemoryEnabled).toBe(false);
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining([
        "Bash(gh auth *)",
        "Read(./.env)",
        "Read(./.env.local)",
        "Read(./secrets/**)",
        "Edit(~/.local/share/lcb-agent-guard/**)",
        "Write(~/.local/share/lcb-agent-guard/**)",
      ]),
    );
  });

  // A .mwgrc unlocks Modern Web Guidance's guides to features not every browser ships,
  // which is Ronny's call (the modern-web-guidance skill).
  it("have no .mwgrc", () => {
    expect(existsSync(".mwgrc")).toBe(false);
  });

  // On the shared server a site listens on 127.0.0.1, never on every address (0.0.0.0).
  it("start the site on 127.0.0.1 alone", () => {
    const { scripts } = json<{ scripts: Record<string, string> }>("package.json");
    expect(scripts.dev).toMatch(/^next dev .*-H 127\.0\.0\.1(?: |$)/);
    expect(scripts.start).toMatch(/^next start .*-H 127\.0\.0\.1(?: |$)/);
  });

  // A lone carriage return joins two patterns into one, and git keeps a trailing tab in the
  // pattern, so either line matches nothing and what it names gets committed.
  it("ignore files through a .gitignore with no carriage return or trailing whitespace", () => {
    const lines = readFileSync(".gitignore", "utf8").split("\n");
    expect(lines.filter((line) => line.includes("\r") || /\s$/.test(line))).toEqual([]);
  });
});
