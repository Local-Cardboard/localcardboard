import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The files an agent is told to follow: the two rules files, the briefs and how-tos
// in docs/agents, and the repo's skills in .claude/skills (Codex gets its skills
// from its plugins).
const ruleFiles = [
  "AGENTS.md",
  "CLAUDE.md",
  ...[".claude/skills", "docs/agents"].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(md|ya?ml)$/.test(name))
      .map((name) => `${dir}/${name}`),
  ),
];
const ruleText = new Map(ruleFiles.map((file) => [file, readFileSync(file, "utf8")]));
const saying = (pattern: RegExp) => ruleFiles.filter((file) => pattern.test(ruleText.get(file)!));

// Two more files state rules: what the boards hold (DESIGN.md), and this server's
// facts (SERVER.local.md), which git ignores and only the main checkout has, so
// it is read from there when a worktree runs the tests and left out in CI. They
// record what was removed and what is missing, so the tests that look for a
// retired name don't read them.
const mainCheckout = dirname(
  resolve(execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim()),
);
const everyRuleText = new Map(ruleText);
everyRuleText.set("DESIGN.md", readFileSync("DESIGN.md", "utf8"));
if (existsSync(join(mainCheckout, "SERVER.local.md"))) {
  everyRuleText.set("SERVER.local.md", readFileSync(join(mainCheckout, "SERVER.local.md"), "utf8"));
}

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

  // An agent loads several of these files in one session, so a rule in two of them
  // is read twice and, once one copy changes, read two ways. A rule is a sentence
  // or a clause of one, compared without its markup; headings and short labels
  // repeat harmlessly. The second file points to the first instead.
  it("states each rule in one file", () => {
    const rules = (text: string) =>
      text
        // A paragraph wrapped over several lines is one line.
        .replace(/\n(?!\s*\n|\s*(?:[-*|>]|#+|\d+\.)\s)/g, " ")
        .split("\n")
        .map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").replace(/[`*_]/g, ""))
        .filter((line) => !line.startsWith("#"))
        .flatMap((line) => line.split(/(?<=[.:;!?)])\s+/))
        .map((rule) => rule.replace(/\s+/g, " ").trim())
        // A clause with no space in it is a path or a command, which pointers share.
        .filter((rule) => rule.length >= 25 && rule.includes(" "))
        .map((rule) => rule.toLowerCase().replace(/["'.,:;()]/g, ""));
    const statedIn = new Map<string, string[]>();
    for (const [file, text] of everyRuleText) {
      for (const rule of new Set(rules(text))) {
        statedIn.set(rule, [...(statedIn.get(rule) ?? []), file]);
      }
    }
    const repeated = [...statedIn]
      .filter(([, files]) => files.length > 1)
      .map(([rule, files]) => `${files.join(" + ")}: ${rule}`);

    expect(everyRuleText.has("DESIGN.md")).toBe(true);
    expect(rules(agents).length).toBeGreaterThan(20);
    expect(repeated).toEqual([]);
  });

  // The graph answers code structure and misses exact text, so a rule that sends
  // agents to it ahead of every search costs a lookup for nothing; and git ignores
  // the graph, so a rule about a committed one describes nothing here. The rule
  // lives in one page, which AGENTS.md sends both vendors to.
  it("states the graph rule once, in the page AGENTS.md points to", () => {
    expect(ruleFiles).toContain("docs/agents/builder-brief.md");
    expect(saying(/graphify query/)).toEqual(["docs/agents/code-graph.md"]);
    expect(agents).toContain("`docs/agents/code-graph.md`");
    expect(saying(/before (your|the|any) first (grep|search)|before any grep/i)).toEqual([]);
    expect(saying(/committed (graph|graphify-out)/i)).toEqual([]);
  });

  // Antigravity (Hydrogen, Argon) and CodeRabbit were uninstalled on Nov 13, 2026
  // (decision 83). A rule that still names one sends an agent to a reviewer that
  // isn't there, or holds a PR for it. Their research notes, a record of the past,
  // are not rule files.
  it("names no reviewer that is no longer installed", () => {
    expect(ruleFiles.length).toBeGreaterThan(10);
    expect(saying(/antigravity|hydrogen|argon|coderabbit/i)).toEqual([]);
  });

  // The readiness check, the findings, reply, body and brief commands, the
  // ticket-size command and two hooks were deleted with decision 83. A rule that
  // still names one sends an agent to a command that isn't there.
  it("names no deleted command or hook", () => {
    const deleted =
      /pr:(ready|findings|reply|body|brief)|ticket:sizes|pr-check|format-on-edit|brief-guard/;
    expect(saying(deleted)).toEqual([]);
  });

  // The motion inspector's browser checks, the /preview page and the old palette
  // files were removed on Nov 17, 2026 (#451): Ronny kept the inspector and dropped
  // its checks as too much overhead. A brief that still names one sends a builder
  // to run a command, or open a page, that isn't there.
  it("names nothing removed with the old look", () => {
    const removed = /motion:check|motion-checks|preview:check|palette\.css|tokens\.css|\/preview\b/;
    expect(saying(removed)).toEqual([]);
  });

  // A builder or reviewer on either vendor gets the same brief, so a brief names
  // the step or the skill ("the `tdd` skill"), not one harness's tool for it.
  it("gives the builders, the reviewer and the tester briefs that name no vendor's tools", () => {
    const briefs = [
      "docs/agents/builder-brief.md",
      "docs/agents/paper-builder-brief.md",
      "docs/agents/review-brief.md",
      "docs/agents/tester-brief.md",
    ];
    const tools =
      /Skill tool|Agent tool|Task tool|\bBash\b|\bMonitor\b|TodoWrite|delegate_task|\bt3_\w+|spawn_agent|apply_patch/;

    expect(briefs.every((brief) => ruleFiles.includes(brief))).toBe(true);
    expect(briefs.filter((brief) => tools.test(ruleText.get(brief)!))).toEqual([]);
  });
});

// AGENTS.md and CLAUDE.md send agents to other files instead of repeating them,
// so a file that moves, or a usage comment that falls behind its script, hides
// material from every agent without anything else failing.
describe("what the rule files point to", () => {
  // Backticked names in the rules that look like paths but aren't files here.
  const notFiles = new Map([
    ["Local-Cardboard/localcardboard", "the GitHub repository"],
    ["SERVER.local.md", "this server's facts, kept in the main checkout only"],
    ["CLAUDE.local.md", "Claude's own notes on this server, kept in the main checkout only"],
  ]);

  // A path has a slash or a file extension; slash commands, script names
  // (`import:*`) and templates (`<name>`) don't count. Nor does the code graph's
  // folder: each checkout builds its own and git ignores it, so CI's clone has none.
  function pathsNamedIn(file: string): string[] {
    const names = [...readFileSync(file, "utf8").matchAll(/`([^`\s]+)`/g)].map(
      (match) => match[1]!,
    );
    return names.filter(
      (name) =>
        !name.startsWith("/") &&
        !/[:<*]/.test(name) &&
        (name.includes("/") || /\.\w+$/.test(name)) &&
        !notFiles.has(name) &&
        !name.startsWith("graphify-out/"),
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

  // The way of working is one page, and a builder, a reviewer and a tester on either
  // vendor each get one brief (decision 83); the four pages it replaced are gone.
  // A builder that changes a Paper board gets a brief of its own.
  it("covers the way-of-working page and the four briefs", () => {
    expect(agentDocs).toEqual(
      expect.arrayContaining([
        "docs/agents/workflow.md",
        "docs/agents/builder-brief.md",
        "docs/agents/paper-builder-brief.md",
        "docs/agents/review-brief.md",
        "docs/agents/tester-brief.md",
      ]),
    );
    for (const gone of ["models", "pull-requests", "sol-review", "hydrogen-review"]) {
      expect(agentDocs).not.toContain(`docs/agents/${gone}.md`);
    }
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
