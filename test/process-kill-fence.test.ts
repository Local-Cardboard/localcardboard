import ts from "typescript";
import { describe, expect, it } from "vitest";
import { checkCommand } from "../.claude/hooks/guard-rules.mjs";
import { readRepoFile as read, repoFiles as files } from "./repo-files";

const THIS_FILE = "test/process-kill-fence.test.ts";
const QUOTES_UNSAFE_KILLS = new Set([
  THIS_FILE,
  ".claude/hooks/guard-rules.mjs",
  "test/agent-guard.test.ts",
]);

// Whether a shell line kills by name or pattern, or pauses a process: the guard's rule K1.
function isUnsafeKill(line: string): boolean {
  return checkCommand({ command: line, cwd: undefined, home: "/home/fence" }).some(
    (hit) => hit.rule === "K1",
  );
}

const CODE = /\.[cm]?[jt]sx?$/;
const SCRIPT = /\.(?:ba)?sh$/;
const SHEBANG = /^#!\S*(?:\/|env\s+)(?:ba|da|z)?sh\b/;
const MAY_KILL = /\b(?:p?kill|killall)\b/;

function kindOf(path: string, source: string): "code" | "script" | undefined {
  if (CODE.test(path)) return "code";
  if (SCRIPT.test(path) || SHEBANG.test(source)) return "script";
  return undefined;
}

function unsafeKills(path: string, source: string): string[] {
  if (QUOTES_UNSAFE_KILLS.has(path) || !MAY_KILL.test(source)) return [];
  const kind = kindOf(path, source);
  if (kind === "code") return literalKills(path, source);
  if (kind === "script") return firstScriptKill(path, source);
  return [];
}

function literalKills(path: string, source: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      MAY_KILL.test(node.text) &&
      isUnsafeKill(node.text)
    ) {
      found.push(
        `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.text}`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function firstScriptKill(path: string, source: string): string[] {
  if (!isUnsafeKill(source)) return [];
  const lines = source.split("\n");
  const line = lines.findIndex((_, i) => isUnsafeKill(lines.slice(0, i + 1).join("\n")));
  return [`${path}:${line + 1}: ${lines[line]?.trim()}`];
}

function packageKills(source: string): string[] {
  const manifest = JSON.parse(source);
  return [manifest.scripts, manifest["simple-git-hooks"]]
    .flatMap((commands) => Object.entries(commands ?? {}))
    .filter(([, command]) => typeof command === "string" && isUnsafeKill(command))
    .map(([name, command]) => `package.json "${name}": ${command}`);
}

describe("the process kill fence", () => {
  it("reads the code and the shell scripts", () => {
    const kinds = Object.fromEntries(files.map((path) => [path, kindOf(path, read(path))]));
    expect(kinds).toMatchObject({
      ".claude/skills/verify-localcardboard/scripts/lcb-verify.sh": "script",
      ".claude/hooks/card-database-tests.mjs": "code",
      "src/tools/machine-lock.ts": "code",
      "vitest.config.ts": "code",
    });
    expect(kindOf("scripts/stop", "#!/bin/sh -e\n")).toBe("script");
    expect(kindOf("src/tools/build.py", "#!/usr/bin/env -S uv run --script\n")).toBeUndefined();
  });

  it("reads package.json's scripts and git hooks", () => {
    const manifest = JSON.stringify({
      scripts: { "pre-push": "pkill -f next", dev: "next dev" },
      "simple-git-hooks": { "pre-push": "kill -STOP $PPID" },
    });
    expect(packageKills(manifest)).toEqual([
      'package.json "pre-push": pkill -f next',
      'package.json "pre-push": kill -STOP $PPID',
    ]);
  });

  it("finds no kill by name, by pattern or by pause in the repo", () => {
    const found = files.flatMap((path) => unsafeKills(path, read(path)));
    expect([...found, ...packageKills(read("package.json"))]).toEqual([]);
  });

  it.each([
    'execFileSync("pkill", ["-f", "next dev"]);',
    'spawn("killall", ["node"]);',
    "execSync(`pkill -f ${pattern}`);",
    'exec("kill -STOP " + pid);',
    'spawnSync("bash", ["-c", "kill $(pgrep -f vitest)"]);',
    "execSync('kill \"$(pgrep -f vitest)\"');",
  ])("find an unsafe kill run from code: %s", (code) => {
    expect(unsafeKills("src/tools/new-tool.ts", `\n${code}`)).toEqual([
      expect.stringMatching(/^src\/tools\/new-tool\.ts:2: /),
    ]);
  });

  it("don't count code that only mentions or comments on a kill", () => {
    const code = [
      "// pkill -f next would reach other sessions",
      'const tip = "never use pkill or killall";',
      'execFileSync("pgrep", ["-f", "next dev"]);',
      "process.kill(pid, 'SIGTERM');",
    ].join("\n");
    expect(unsafeKills("src/tools/new-tool.ts", code)).toEqual([]);
  });

  it("find an unsafe kill in a script by its line, and not one in a comment, a string or a heredoc", () => {
    const script = "#!/usr/bin/env bash\npkill -f 'prove-search-text[.]mjs --deep'\n";
    expect(unsafeKills("scripts/stop.sh", script)).toEqual([
      "scripts/stop.sh:2: pkill -f 'prove-search-text[.]mjs --deep'",
    ]);
    expect(unsafeKills("scripts/stop", script)).toEqual([
      "scripts/stop:2: pkill -f 'prove-search-text[.]mjs --deep'",
    ]);
    const words = [
      "#!/usr/bin/env bash",
      "# pkill -f next would reach other sessions",
      'echo "never pkill"',
      "cat <<'EOF'",
      "killall node",
      "EOF",
      'kill -TERM -- "-$pid"',
    ].join("\n");
    expect(unsafeKills("scripts/stop.sh", words)).toEqual([]);
  });
});
