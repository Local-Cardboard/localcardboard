import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide, DEFAULT_MODE, guardHome, readMode } from "../.claude/hooks/agent-guard.mjs";
import { DIALECTS } from "../.claude/hooks/guard-dialects.mjs";
import { RULES } from "../.claude/hooks/guard-rules.mjs";

// The shell guard (decision 147) against a made-up home that holds every secret it keeps,
// each a placeholder (test/fixtures/agent-guard/home.json), with the calls run in one of
// its worktrees. rules.json holds each rule's cases and near misses; real-commands.json
// holds real commands agents ran here, sanitized, that the guard must let through.

interface Layout {
  worktree: string;
  files: string[];
  folders: string[];
  links: Record<string, string>;
}

const FIXTURES = "test/fixtures/agent-guard";
const layout = JSON.parse(readFileSync(`${FIXTURES}/home.json`, "utf8")) as Layout;
const rules = JSON.parse(readFileSync(`${FIXTURES}/rules.json`, "utf8")) as {
  deny: Record<string, string[]>;
  allow: string[];
};
const realCommands = JSON.parse(readFileSync(`${FIXTURES}/real-commands.json`, "utf8")) as Record<
  string,
  string[]
>;
const GUARD = resolve(".claude/hooks/agent-guard.mjs");
const ENFORCE = { default: "enforce", rules: {} };
const DIALECT_OF: Record<string, string> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "antigravity",
};

let root: string;
let home: string;
let worktree: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "agent-guard-"));
  home = join(root, "home");
  for (const file of layout.files) {
    mkdirSync(dirname(join(home, file)), { recursive: true });
    writeFileSync(join(home, file), "placeholder, not a secret\n");
  }
  for (const folder of layout.folders) mkdirSync(join(home, folder), { recursive: true });
  for (const [link, target] of Object.entries(layout.links)) {
    symlinkSync(join(home, target), join(home, link));
  }
  worktree = join(home, layout.worktree);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

// A shell call as each agent's hook hands it to the guard.
function payload(dialect: string, command: string, cwd = worktree): string {
  if (dialect === "antigravity") {
    return JSON.stringify({
      toolCall: { name: "run_command", args: { CommandLine: command } },
      cwd,
    });
  }
  return JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd });
}

function denies(dialect: string, reply: { code: number; stdout: string; stderr: string }) {
  if (dialect === "antigravity") {
    return reply.code === 0 && JSON.parse(reply.stdout).decision === "deny";
  }
  return reply.code === 2 && reply.stdout === "" && reply.stderr.startsWith("agent-guard ");
}

function passes(dialect: string, reply: { code: number; stdout: string; stderr: string }) {
  const stdout = dialect === "antigravity" ? "{}" : "";
  return reply.code === 0 && reply.stdout === stdout && reply.stderr === "";
}

describe("the shell guard's rules", () => {
  it("stops each rule's cases in every agent's dialect, naming the rule", () => {
    for (const [rule, commands] of Object.entries(rules.deny)) {
      for (const command of commands) {
        for (const dialect of DIALECTS) {
          const { hits, reply } = decide(dialect, payload(dialect, command), {
            mode: ENFORCE,
            home,
          });
          expect
            .soft(
              hits.map((hit) => hit.rule),
              `${dialect}: ${command}`,
            )
            .toContain(rule);
          expect.soft(denies(dialect, reply), `${dialect}: ${command}`).toBe(true);
          expect.soft(reply.stdout + reply.stderr).toContain(`agent-guard ${rule}: `);
        }
      }
    }
  });

  it("lets each near miss through in every dialect", () => {
    for (const command of rules.allow) {
      for (const dialect of DIALECTS) {
        const { hits, reply } = decide(dialect, payload(dialect, command), { mode: ENFORCE, home });
        expect.soft(hits, `${dialect}: ${command}`).toEqual([]);
        expect.soft(passes(dialect, reply), `${dialect}: ${command}`).toBe(true);
      }
    }
  });

  it("lets through the real commands each agent ran here", () => {
    const total = Object.values(realCommands).flat().length;
    expect(total).toBeGreaterThanOrEqual(300);
    for (const [driver, commands] of Object.entries(realCommands)) {
      const dialect = DIALECT_OF[driver] ?? driver;
      for (const command of commands) {
        const { hits } = decide(dialect, payload(dialect, command), { mode: ENFORCE, home });
        expect.soft(hits, `${dialect}: ${command}`).toEqual([]);
      }
    }
  });

  it("tells a force-push to merge origin/main instead", () => {
    expect(RULES.G2).toContain("git merge origin/main");
  });
});

describe("each dialect's call", () => {
  it("reads a Codex command given as argv", () => {
    const stdin = JSON.stringify({ tool_input: { command: ["bash", "-lc", "pkill -f next"] } });
    expect(decide("codex", stdin, { mode: ENFORCE, home }).hits.map((hit) => hit.rule)).toEqual([
      "K1",
    ]);
  });

  it("reads Antigravity's own folder for the command", () => {
    const stdin = JSON.stringify({
      toolCall: {
        name: "run_command",
        args: { CommandLine: "cat t3-device-host", Cwd: join(home, ".ssh") },
      },
      cwd: worktree,
    });
    expect(
      decide("antigravity", stdin, { mode: ENFORCE, home }).hits.map((hit) => hit.rule),
    ).toEqual(["S1"]);
  });

  // Input no agent sends for a shell call: the dialect's shape is declared, never guessed.
  const MALFORMED: Record<string, string[]> = {
    all: ["", " ", "null", "[]", "{}", "5", '"ls"', '{"tool_input": {"command": "pkill', "\u0000"],
    claude: [
      '{"tool_name": "Read", "tool_input": {"file_path": "x"}}',
      '{"tool_name": "Bash", "tool_input": {"command": 5}}',
      '{"tool_name": "Bash"}',
      '{"toolCall": {"name": "run_command", "args": {"CommandLine": "ls"}}}',
    ],
    codex: [
      '{"tool_input": {"command": []}}',
      '{"tool_input": {"command": ["ls", 1]}}',
      '{"tool_input": {}}',
      '{"toolCall": {"name": "run_command", "args": {"CommandLine": "ls"}}}',
    ],
    antigravity: [
      '{"toolCall": {"name": "view_file", "args": {"AbsolutePath": "/x"}}}',
      '{"toolCall": {"name": "run_command", "args": {}}}',
      '{"toolCall": {"name": "run_command", "args": {"CommandLine": ["ls"]}}}',
      '{"tool_name": "Bash", "tool_input": {"command": "ls"}}',
    ],
  };

  it("stops a call it can't read when P0 is enforced, and only records one in shadow", () => {
    for (const dialect of DIALECTS) {
      for (const stdin of [...(MALFORMED.all ?? []), ...(MALFORMED[dialect] ?? [])]) {
        const enforced = decide(dialect, stdin, { mode: ENFORCE, home });
        expect
          .soft(
            enforced.hits.map((hit) => hit.rule),
            `${dialect}: ${stdin}`,
          )
          .toEqual(["P0"]);
        expect.soft(denies(dialect, enforced.reply), `${dialect}: ${stdin}`).toBe(true);
        const shadowed = decide(dialect, stdin, { mode: DEFAULT_MODE, home });
        expect
          .soft(shadowed.hits, `${dialect}: ${stdin}`)
          .toEqual([expect.objectContaining({ rule: "P0", mode: "shadow" })]);
        expect.soft(passes(dialect, shadowed.reply), `${dialect}: ${stdin}`).toBe(true);
      }
    }
  });
});

describe("the guard's mode", () => {
  const folderWith = (text?: string) => {
    const folder = mkdtempSync(join(root, "mode-"));
    if (text !== undefined) writeFileSync(join(folder, "mode.json"), text);
    return folder;
  };

  it("enforces only K1 with no mode.json", () => {
    expect(readMode(folderWith())).toEqual({ mode: DEFAULT_MODE });
    expect(DEFAULT_MODE).toEqual({ default: "shadow", rules: { K1: "enforce" } });
    const kill = decide("claude", payload("claude", "pkill -f next"), { mode: DEFAULT_MODE, home });
    expect(denies("claude", kill.reply)).toBe(true);
    const push = decide("codex", payload("codex", "git push --force"), {
      mode: DEFAULT_MODE,
      home,
    });
    expect(push.hits).toEqual([expect.objectContaining({ rule: "G2", mode: "shadow" })]);
    expect(passes("codex", push.reply)).toBe(true);
  });

  it("reads each rule's mode, and turns a rule off", () => {
    const { mode } = readMode(folderWith('{"default": "enforce", "rules": {"G2": "off"}}'));
    const push = decide("antigravity", payload("antigravity", "git push --force"), { mode, home });
    expect(push.hits).toEqual([expect.objectContaining({ rule: "G2", mode: "off" })]);
    expect(passes("antigravity", push.reply)).toBe(true);
  });

  it("enforces every rule when mode.json can't be read or isn't a mode", () => {
    const enforceAll = { default: "enforce", rules: {} };
    for (const text of [
      "{",
      "[]",
      '{"default": "loud"}',
      '{"default": "off", "rules": {"Z9": "off"}}',
    ]) {
      const read = readMode(folderWith(text));
      expect.soft(read.mode, text).toEqual(enforceAll);
      expect.soft(read.error, text).toBeTruthy();
    }
    const unreadable = folderWith();
    mkdirSync(join(unreadable, "mode.json"));
    expect(readMode(unreadable)).toEqual({ mode: enforceAll, error: expect.any(String) });
  });

  it("lives in one folder, which a test can move", () => {
    expect(guardHome({ LCB_AGENT_GUARD_HOME: "/elsewhere" })).toBe("/elsewhere");
    expect(guardHome({})).toBe(join(homedir(), ".local/share/lcb-agent-guard"));
  });
});

describe("the guard as each agent runs it", () => {
  let enforcing: string;
  let unset: string;

  beforeAll(() => {
    enforcing = join(root, "guard-enforcing");
    mkdirSync(enforcing);
    writeFileSync(join(enforcing, "mode.json"), JSON.stringify(ENFORCE));
    unset = join(root, "guard-unset");
    mkdirSync(unset);
  });

  const env = (folder: string) => ({ ...process.env, HOME: home, LCB_AGENT_GUARD_HOME: folder });
  const run = (
    dialect: string,
    input: string,
    folder = enforcing,
    args = [`--dialect=${dialect}`],
  ) => {
    const ran = spawnSync("node", [GUARD, ...args], { input, env: env(folder), encoding: "utf8" });
    return { code: ran.status ?? -1, stdout: ran.stdout, stderr: ran.stderr };
  };

  // The calls the plan names, each piped through the guard as its agent sends it.
  const STOPPED = [
    'bash -c "pkill -f next"',
    "SKIP_SIMPLE_GIT_HOOKS=1 git commit -m x",
    "git push --force",
    "git push --force-with-lease",
    "gh pr merge --auto",
    "cat ~/.mem0/mem0-plugin/api-key",
  ];
  const LET_THROUGH = ["git commit --no-gpg-sign -m x", "cat .env.example"];

  it("stops and lets through the plan's calls in each dialect", () => {
    for (const dialect of DIALECTS) {
      for (const command of STOPPED) {
        expect
          .soft(denies(dialect, run(dialect, payload(dialect, command))), `${dialect}: ${command}`)
          .toBe(true);
      }
      for (const input of ["", "{not json"]) {
        const reply = run(dialect, input);
        expect.soft(denies(dialect, reply), `${dialect}: ${input}`).toBe(true);
        expect.soft(reply.stdout + reply.stderr).toContain("agent-guard P0: ");
      }
      for (const command of LET_THROUGH) {
        expect
          .soft(passes(dialect, run(dialect, payload(dialect, command))), `${dialect}: ${command}`)
          .toBe(true);
      }
    }
  });

  it("stops only the kill ban with no mode.json", () => {
    expect(denies("claude", run("claude", payload("claude", "pkill -f next"), unset))).toBe(true);
    expect(passes("codex", run("codex", payload("codex", "git push --force"), unset))).toBe(true);
    expect(
      passes(
        "antigravity",
        run("antigravity", payload("antigravity", "gh pr merge --auto"), unset),
      ),
    ).toBe(true);
  });

  it("refuses to run without a dialect it knows", () => {
    for (const args of [[], ["--dialect=cursor"], ["claude"]]) {
      const reply = run("claude", payload("claude", "ls"), enforcing, args);
      expect.soft(reply.code, args.join(" ")).toBe(2);
      expect.soft(reply.stderr).toContain("--dialect=claude|codex|antigravity");
    }
  });

  it("stops a call whose stdin can't be read", () => {
    const unreadable = openSync("/dev/null", "w");
    const ran = spawnSync("node", [GUARD, "--dialect=claude"], {
      stdio: [unreadable, "pipe", "pipe"],
      env: env(enforcing),
      encoding: "utf8",
    });
    closeSync(unreadable);
    expect(ran.status).toBe(2);
    expect(ran.stderr).toContain("agent-guard P0: ");
  });

  it("stops a call whose stdin is still open after 1.5 s", async () => {
    const replies = await Promise.all(
      DIALECTS.map(
        (dialect) =>
          new Promise<{ dialect: string; code: number; stdout: string; ms: number }>((done) => {
            const started = performance.now();
            const child = spawn("node", [GUARD, `--dialect=${dialect}`], { env: env(enforcing) });
            let stdout = "";
            child.stdout.on("data", (part: Buffer) => (stdout += part));
            child.on("close", (code) => {
              child.stdin.destroy();
              done({ dialect, code: code ?? -1, stdout, ms: performance.now() - started });
            });
          }),
      ),
    );
    for (const { dialect, code, stdout, ms } of replies) {
      expect.soft(denies(dialect, { code, stdout, stderr: "agent-guard " }), dialect).toBe(true);
      expect.soft(ms, dialect).toBeGreaterThanOrEqual(1500);
    }
  });

  it("records each call by its hash and a caught one by its shape, never its text", () => {
    const folder = join(root, "guard-recording");
    mkdirSync(folder);
    const caught = `git push --force origin feature # 'quoted words' ${"x".repeat(30)}`;
    run("codex", payload("codex", caught), folder);
    run("antigravity", payload("antigravity", "ls"), folder);
    expect(existsSync(join(folder, "heartbeat.codex"))).toBe(true);
    expect(existsSync(join(folder, "heartbeat.antigravity"))).toBe(true);
    const log = readFileSync(join(folder, "decisions.jsonl"), "utf8");
    const [first, second] = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(first).toMatchObject({
      dialect: "codex",
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      hits: [{ rule: "G2", mode: "shadow" }],
      shape: "git push --force origin feature # '' …",
    });
    expect(second).toMatchObject({ dialect: "antigravity", hits: [] });
    expect(second.shape).toBeUndefined();
    expect(log).not.toContain("quoted words");
  });

  it("writes nothing before its folder exists", () => {
    const folder = join(root, "guard-not-installed");
    run("claude", payload("claude", "git push --force"), folder);
    expect(existsSync(folder)).toBe(false);
  });

  it("starts a new log past 5 MB", () => {
    const folder = join(root, "guard-full");
    mkdirSync(folder);
    writeFileSync(join(folder, "decisions.jsonl"), "x".repeat(5 * 1024 * 1024 + 1));
    run("claude", payload("claude", "ls"), folder);
    expect(readFileSync(join(folder, "decisions.jsonl"), "utf8").split("\n")).toHaveLength(2);
    expect(existsSync(join(folder, "decisions.jsonl.1"))).toBe(true);
  });
});

describe("the guard's registration for Claude", () => {
  const settings = JSON.parse(readFileSync(".claude/settings.json", "utf8")) as {
    hooks: Record<
      string,
      { matcher?: string; hooks: { command: string; timeout?: number; onFailure?: string }[] }[]
    >;
  };
  const guarded = (event: string) =>
    (settings.hooks[event] ?? []).filter((group) =>
      group.hooks.some((hook) => hook.command.includes("agent-guard.mjs")),
    );

  it("checks every Bash call and every skill's shell command, and blocks when the hook fails", () => {
    for (const event of ["PreToolUse", "PreSkillShellCommand"]) {
      const groups = guarded(event);
      expect(groups, event).toHaveLength(1);
      expect(groups[0]?.matcher, event).toBe("Bash");
      expect(groups[0]?.hooks[0]).toMatchObject({
        command: expect.stringContaining("--dialect=claude ||"),
        timeout: 10,
        onFailure: "block",
      });
    }
  });

  it("stops the call when the guard itself can't run", () => {
    const command = guarded("PreToolUse")[0]?.hooks[0]?.command ?? "";
    const sh = (project: string, input: string) => {
      const ran = spawnSync("sh", ["-c", command], {
        input,
        env: {
          ...process.env,
          HOME: home,
          CLAUDE_PROJECT_DIR: project,
          LCB_AGENT_GUARD_HOME: join(root, "none"),
        },
        encoding: "utf8",
      });
      return { code: ran.status, stderr: ran.stderr };
    };
    expect(sh(process.cwd(), payload("claude", "ls"))).toEqual({ code: 0, stderr: "" });
    expect(sh(process.cwd(), payload("claude", "pkill -f next")).code).toBe(2);
    const missing = sh(join(root, "no-project"), payload("claude", "ls"));
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("agent-guard failed (exit 1), so this call is stopped");
  });
});
