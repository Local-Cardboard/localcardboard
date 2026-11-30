import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkGuardChange, checkRepoGuardChange } from "./guard-change";
import { thisChange } from "./pr-change";

describe("checkGuardChange", () => {
  it("leaves alone a change that touches no guard file", () => {
    const changedFiles = [
      "src/app/page.tsx",
      ".claude/skills/council/SKILL.md",
      ".claude/settings.local.json",
      "test/version-bump.test.ts",
      "docs/agents/agent-guard.md",
    ];
    expect(checkGuardChange({ changedFiles, text: "" })).toEqual({ kind: "not-triggered" });
  });

  it.each([
    ".claude/hooks/agent-guard.mjs",
    ".claude/hooks/graph-update.mjs",
    ".claude/settings.json",
    ".codex/hooks.json",
    "src/tools/agent-guard-install.ts",
    "src/tools/agent-guard/codex-hooks.json",
    "test/agent-guard.test.ts",
    "test/agent-guard-install.test.ts",
    "test/fixtures/agent-guard/rules.json",
    "test/guard-change.ts",
    "test/process-kill-fence.test.ts",
    "test/scryfall-fences.test.ts",
    "test/pre-push.test.ts",
  ])("asks for a Guard change line when %s changes", (file) => {
    expect(checkGuardChange({ changedFiles: [file, "src/app/page.tsx"], text: "" })).toEqual({
      kind: "unsaid",
      files: [file],
    });
  });

  it.each([
    ["Guard change: K1 also stops killall -r.", "Guard change: K1 also stops killall -r."],
    ["Why\n\n- **Guard change:** shadows S1.\n", "- **Guard change:** shadows S1."],
    [
      "guard change: none of the rules, only the parser",
      "guard change: none of the rules, only the parser",
    ],
  ])("passes a change whose words say %j", (text, line) => {
    expect(checkGuardChange({ changedFiles: [".claude/hooks/call.mjs"], text })).toEqual({
      kind: "said",
      line,
    });
  });

  it.each([
    "Guard change:",
    "Guard change:   \nnext line",
    "This is a guard change: K1.",
    "Guard changes: K1",
  ])("fails a change whose only mention is %j", (text) => {
    expect(checkGuardChange({ changedFiles: [".claude/hooks/call.mjs"], text }).kind).toBe(
      "unsaid",
    );
  });
});

describe("checkRepoGuardChange", () => {
  // A git hook that runs the tests sets GIT_DIR and the like, which would point git at
  // this repository instead of the fixture.
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("GIT_")) delete env[name];
  }
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_CONFIG_NOSYSTEM = "1";
  let cwd: string;
  let base: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  const commit = (message: string) => {
    git("add", "-A");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "commit",
      "--no-gpg-sign",
      "-qm",
      message,
    );
  };

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "lcb-guard-change-"));
    git("init", "-q", "--template=");
    git("config", "diff.renames", "true");
    write(".claude/hooks/guard-rules.mjs", "export const RULES = {};\n");
    commit("start");
    base = git("rev-parse", "HEAD");
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("counts a file moved out of .claude/hooks/ under its old path", () => {
    git("mv", ".claude/hooks/guard-rules.mjs", "guard-rules.mjs");
    commit("move the rules");
    expect(checkRepoGuardChange({ cwd, env, base, head: "HEAD" })).toEqual({
      kind: "unsaid",
      files: [".claude/hooks/guard-rules.mjs"],
    });
  });

  it("passes when a commit message or the PR body says what changed", () => {
    write(".claude/hooks/guard-rules.mjs", "export const RULES = { K1: '' };\n");
    commit("add K1");
    const prBody = "Why\n\nGuard change: adds K1.";
    expect(checkRepoGuardChange({ cwd, env, base, head: "HEAD", prBody }).kind).toBe("said");
    write(".codex/hooks.json", "{}\n");
    commit("register it\n\nGuard change: registers the guard for Codex.");
    expect(checkRepoGuardChange({ cwd, env, base, head: "HEAD" })).toEqual({
      kind: "said",
      line: "Guard change: registers the guard for Codex.",
    });
  });

  it("reads the working tree, new files included, when given no head", () => {
    write("test/agent-guard.test.ts", "// a new test\n");
    expect(checkRepoGuardChange({ cwd, env, base })).toEqual({
      kind: "unsaid",
      files: ["test/agent-guard.test.ts"],
    });
  });
});

describe("this change", () => {
  it.skipIf(process.env.GITHUB_EVENT_NAME === "push")(
    "says what it changes in the shell guard in a Guard change line (decision 147)",
    ({ skip }) => {
      const comparison = thisChange();
      if (!comparison) return skip("no main to compare with");
      const result = checkRepoGuardChange(comparison);
      const advice =
        result.kind === "unsaid"
          ? `${result.files.join(", ")} changed: say what this does to the shell guard in a "Guard change: …" line in the PR body before the push, or in a commit message (decision 147)`
          : "";
      expect(result.kind, advice).not.toBe("unsaid");
    },
  );
});
