import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CLAUDE.md sends agents to other files instead of repeating them, so a file
// that moves, or a usage comment that falls behind its script, hides material
// from every agent without anything else failing.
describe("what CLAUDE.md points to", () => {
  // Backticked names in CLAUDE.md that look like paths but aren't files here.
  const notFiles = new Map([
    ["healingpro/localcardboard", "the GitHub repository"],
    ["docs/adr/", "named to say decisions live in the decision log instead"],
  ]);

  it("names only files that exist", () => {
    const names = [...readFileSync("CLAUDE.md", "utf8").matchAll(/`([^`\s]+)`/g)].map(
      (match) => match[1]!,
    );
    // A path has a slash or a file extension; slash commands, script names
    // (`import:*`) and templates (`<name>`) don't count.
    const paths = names.filter(
      (name) =>
        !name.startsWith("/") &&
        !/[:<*]/.test(name) &&
        (name.includes("/") || /\.\w+$/.test(name)) &&
        !notFiles.has(name),
    );

    expect(paths).toContain("docs/architecture.md");
    expect(paths.filter((path) => !existsSync(path))).toEqual([]);
  });

  it("gives every import script a usage comment that names the flags it takes", () => {
    const scripts: Record<string, string> = JSON.parse(
      readFileSync("package.json", "utf8"),
    ).scripts;
    // The flags runImportCommand parses, read from its options so a new one is caught.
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

      const lines = readFileSync(path, "utf8").split("\n");
      const code = lines.findIndex((line) => !line.startsWith("//"));
      const usage = lines.slice(0, code === -1 ? lines.length : code).join("\n");
      expect(usage, `${path} opens with a usage comment`).not.toBe("");
      if (lines.some((line) => line.includes("runImportCommand("))) {
        for (const flag of sharedFlags) expect(usage, `${path} names ${flag}`).toContain(flag);
      }
    }
  });
});
