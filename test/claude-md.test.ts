import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// CLAUDE.md sends agents to other files instead of repeating them, so a file
// that moves, or a usage comment that falls behind its script, hides material
// from every agent without anything else failing.
describe("what CLAUDE.md and the other agents' files point to", () => {
  // Backticked names in CLAUDE.md that look like paths but aren't files here.
  const notFiles = new Map([["Local-Cardboard/localcardboard", "the GitHub repository"]]);

  // A path has a slash or a file extension; slash commands, script names
  // (`import:*`) and templates (`<name>`) don't count.
  function pathsNamedIn(file: string): string[] {
    const names = [...readFileSync(file, "utf8").matchAll(/`([^`\s]+)`/g)].map(
      (match) => match[1]!,
    );
    return names.filter(
      (name) =>
        !name.startsWith("/") &&
        !/[:<*]/.test(name) &&
        (name.includes("/") || /\.\w+$/.test(name)) &&
        !notFiles.has(name),
    );
  }

  it("names only files that exist", () => {
    const paths = pathsNamedIn("CLAUDE.md");

    expect(paths).toContain("docs/architecture.md");
    expect(paths.filter((path) => !found(path))).toEqual([]);
  });

  // Reviewers that are not Claude read AGENTS.md, and Sol and Hydrogen are each pointed
  // at a brief; all three send the reader on to other files, as CLAUDE.md does.
  it.each(["AGENTS.md", "docs/agents/sol-review.md", "docs/agents/hydrogen-review.md"])(
    "%s names only files that exist",
    (file) => {
      const paths = pathsNamedIn(file);

      expect(paths).toContain("CLAUDE.md");
      expect(paths.filter((path) => !found(path))).toEqual([]);
    },
  );

  // A worktree in .claude/worktrees may have no node_modules of its own and use the
  // main folder's, as Node does, so a node_modules path is looked for upwards too.
  function found(path: string): boolean {
    if (!path.startsWith("node_modules/")) return existsSync(path);
    for (let dir = resolve("."); ; dir = dirname(dir)) {
      if (existsSync(join(dir, path))) return true;
      if (dirname(dir) === dir) return false;
    }
  }

  it("gives every import script a usage comment that names the flags it takes", () => {
    const scripts: Record<string, string> = JSON.parse(
      readFileSync("package.json", "utf8"),
    ).scripts;
    // The flags runImportCommand parses for a nightly import, read from its options so a
    // new one is caught. A file loaded by hand (one with no check step) takes none.
    const commandSource = readFileSync("src/imports/command.ts", "utf8");
    const sharedFlags = [...commandSource.matchAll(/^\s*"?([\w-]+)"?: \{ type: "/gm)].map(
      (match) => `--${match[1]}`,
    );
    expect(sharedFlags).toContain("--check");

    const imports = Object.keys(scripts).filter((script) => script.startsWith("import:"));
    expect(imports.length).toBeGreaterThan(0);
    for (const script of imports) {
      const path = `src/imports/${script.slice("import:".length)}.ts`;
      expect(scripts[script], script).toContain(path);

      const source = readFileSync(path, "utf8");
      const lines = source.split("\n");
      const code = lines.findIndex((line) => !line.startsWith("//"));
      const usage = lines.slice(0, code === -1 ? lines.length : code).join("\n");
      expect(usage, `${path} opens with a usage comment`).not.toBe("");
      if (source.includes("runImportCommand(") && /^\s+check: /m.test(source)) {
        for (const flag of sharedFlags) expect(usage, `${path} names ${flag}`).toContain(flag);
      }
    }
  });
});
