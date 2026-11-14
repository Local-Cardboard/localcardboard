import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Codex loads AGENTS.md at the start of a session and Claude loads CLAUDE.md, so
// the shared rules live in AGENTS.md and CLAUDE.md imports it ("@AGENTS.md" on a
// line of its own; Claude reads the imported file first). A rule only one of
// them loads holds for one vendor only.
describe("what Claude and Codex load at the start of a session", () => {
  const agents = readFileSync("AGENTS.md", "utf8");
  const claude = readFileSync("CLAUDE.md", "utf8");

  // Codex stops reading project instructions at 32 KiB (project_doc_max_bytes),
  // silently: the rest of the file is never loaded.
  it("keeps AGENTS.md under Codex's 32 KiB limit", () => {
    expect(Buffer.byteLength(agents, "utf8")).toBeLessThan(32 * 1024);
  });

  it("gives Claude AGENTS.md first, through CLAUDE.md's import", () => {
    expect(claude.split("\n")[0]).toBe("@AGENTS.md");
  });

  // Claude loads both files, so a rule in both is read twice and, once one copy
  // changes, read two ways. A rule is a line of prose or a list item; headings and
  // short labels repeat harmlessly.
  it("states each rule in one of the two files", () => {
    const rules = (text: string) =>
      text
        .split("\n")
        .map((line) => line.replace(/^\s*[-*\d.]+\s+/, "").trim())
        .filter((line) => line.length >= 40 && !line.startsWith("#"));
    const shared = new Set(rules(agents));

    expect(rules(agents).length).toBeGreaterThan(20);
    expect(rules(claude).filter((rule) => shared.has(rule))).toEqual([]);
  });

  // The graph answers code structure and misses exact text, so a rule that sends
  // agents to it ahead of every search costs a lookup for nothing; and git ignores
  // the graph, so a rule about a committed one describes nothing here. The rule
  // lives in AGENTS.md, where both vendors read it.
  it("states the graph rule once, in AGENTS.md", () => {
    const ruleFiles = [
      "AGENTS.md",
      "CLAUDE.md",
      ...[".agents", "docs/agents"].flatMap((dir) =>
        readdirSync(dir, { recursive: true, encoding: "utf8" })
          .filter((name) => name.endsWith(".md"))
          .map((name) => `${dir}/${name}`),
      ),
    ];
    const text = new Map(ruleFiles.map((file) => [file, readFileSync(file, "utf8")]));
    const saying = (pattern: RegExp) => ruleFiles.filter((file) => pattern.test(text.get(file)!));

    expect(ruleFiles).toContain("docs/agents/builder-brief.md");
    expect(saying(/graphify query/)).toEqual(["AGENTS.md"]);
    expect(saying(/before (your|the|any) first (grep|search)|before any grep/i)).toEqual([]);
    expect(saying(/committed (graph|graphify-out)/i)).toEqual([]);
  });
});

// AGENTS.md and CLAUDE.md send agents to other files instead of repeating them,
// so a file that moves, or a usage comment that falls behind its script, hides
// material from every agent without anything else failing.
describe("what the rule files point to", () => {
  // Backticked names in the rules that look like paths but aren't files here.
  const notFiles = new Map([
    ["Local-Cardboard/localcardboard", "the GitHub repository"],
    ["CLAUDE.local.md", "this server's facts, kept in the main checkout only"],
  ]);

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
    const paths = ["AGENTS.md", "CLAUDE.md"].flatMap(pathsNamedIn);

    expect(paths).toContain("docs/architecture.md");
    expect(paths.filter((path) => !found(path))).toEqual([]);
  });

  // Every doc in docs/agents is a brief or a how-to some agent is pointed at; each
  // sends its reader on to other files, as the rules do.
  const agentDocs = readdirSync("docs/agents")
    .filter((name) => name.endsWith(".md"))
    .map((name) => `docs/agents/${name}`);

  it("covers the PR doc and the reviewers' briefs", () => {
    expect(agentDocs).toEqual(
      expect.arrayContaining([
        "docs/agents/pull-requests.md",
        "docs/agents/sol-review.md",
        "docs/agents/hydrogen-review.md",
      ]),
    );
  });

  // These docs also name a file by its bare name once its folder is known (`words.ts`,
  // a skill's `STANDARDS.md`), so only a name with a folder in it is held to exist.
  it.each(agentDocs)("%s names only files that exist", (file) => {
    const paths = pathsNamedIn(file).filter((path) => path.includes("/"));

    expect(paths.filter((path) => !found(path))).toEqual([]);
  });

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
