import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  install,
  pathsFor,
  RELEASE_FILES,
  reviewShadow,
  rollback,
  selfTestCurrent,
  status,
} from "../src/tools/agent-guard-install";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// The fixture's own git, free of a hook's GIT_DIR and of this host's settings.
const gitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
for (const name of Object.keys(gitEnv)) {
  if (name.startsWith("GIT_") && !name.startsWith("GIT_CONFIG_")) delete gitEnv[name];
}
const git = (repo: string, ...args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: gitEnv,
  });
const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file: string, value: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};
const KILL_CASE: string = readJson("test/fixtures/agent-guard/rules.json").deny.K1[0];

function commit(repo: string, message: string): string {
  git(repo, "add", "-A");
  git(
    repo,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--no-gpg-sign",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
  git(repo, "push", "-q", "origin", "main");
  return git(repo, "rev-parse", "HEAD").trim();
}

const CODEX_HOOKS = {
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }],
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [{ type: "command", command: "node /old/agent-guard.mjs --dialect=codex" }],
      },
      { matcher: "Bash", hooks: [{ type: "command", command: "echo other" }] },
    ],
  },
};
const GEMINI_HOOKS = {
  "other-hook": { PreToolUse: [{ hooks: [{ type: "command", command: "echo" }] }] },
};
const PROVIDER_HOOKS = { "provider-hook": {} };

// A table of one deny case and one near miss, for a test whose releases only need to pass
// their self-test: the full table takes about 0.4 s a run.
const SMALL_TABLE = {
  "test/fixtures/agent-guard/rules.json": { deny: { K1: [KILL_CASE] }, allow: ["git status"] },
  "test/fixtures/agent-guard/real-commands.json": { claudeAgent: [], codex: [], antigravity: [] },
};

function setUp({ smallTable = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "guard-install-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  const home = join(root, "home");
  git(root, "init", "-q", "--template=", "--bare", "-b", "main", origin);
  git(root, "init", "-q", "--template=", "-b", "main", repo);
  for (const source of Object.values(RELEASE_FILES)) {
    mkdirSync(dirname(join(repo, source)), { recursive: true });
    writeFileSync(join(repo, source), readFileSync(source));
  }
  if (smallTable) {
    for (const [source, table] of Object.entries(SMALL_TABLE)) writeJson(join(repo, source), table);
  }
  git(repo, "remote", "add", "origin", origin);
  const sha = commit(repo, "the guard");
  const providers = join(home, ".t3/userdata/providers/antigravity");
  writeJson(join(home, ".codex/hooks.json"), CODEX_HOOKS);
  writeJson(join(home, ".gemini/config/hooks.json"), GEMINI_HOOKS);
  mkdirSync(join(providers, "a1/config"), { recursive: true });
  writeJson(join(providers, "a2/config/hooks.json"), PROVIDER_HOOKS);
  mkdirSync(join(providers, "a3"), { recursive: true });
  const paths = pathsFor(home, repo);
  return { repo, home, paths, sha, providers, current: join(paths.guard, "current") };
}

function hook(home: string, dialect: string, input: string) {
  const command =
    dialect === "codex"
      ? readJson(join(home, ".codex/hooks.json")).hooks.PreToolUse[0].hooks[0].command
      : readJson(join(home, ".gemini/config/hooks.json"))["lcb-agent-guard"].PreToolUse[0].hooks[0]
          .command;
  const env = { ...process.env, HOME: home, LCB_AGENT_GUARD_HOME: undefined };
  const done = spawnSync("sh", ["-c", command], { input, env, encoding: "utf8" });
  return { code: done.status, stdout: done.stdout, stderr: done.stderr };
}

describe("guard:install", () => {
  it("installs origin/main's guard and registers it beside the hooks already there", () => {
    const { home, paths, sha, providers, current } = setUp();
    const lines = install(paths);
    expect(lines.slice(0, 2)).toEqual([
      `installed ${sha} from origin/main`,
      `current is ${sha.slice(0, 12)}, which passed its self-test`,
    ]);
    expect(readlinkSync(current)).toBe(`releases/${sha.slice(0, 12)}`);
    for (const path of Object.keys(RELEASE_FILES))
      expect(existsSync(join(current, path)), path).toBe(true);
    expect(readJson(join(current, "release.json")).sha).toBe(sha);

    const guardFile = join(current, "agent-guard.mjs");
    const codex = readJson(join(home, ".codex/hooks.json"));
    expect(codex.hooks.Stop).toEqual(CODEX_HOOKS.hooks.Stop);
    const [ours, ...rest] = codex.hooks.PreToolUse.map(
      (group: { hooks: { command: string }[] }) => group.hooks[0]?.command,
    );
    expect(ours.startsWith(`node "${guardFile}" --dialect=codex || `), ours).toBe(true);
    expect(rest).toEqual(["echo other"]);
    expect(readFileSync(join(home, ".codex/rules/lcb.rules"), "utf8")).toBe(
      readFileSync("src/tools/agent-guard/lcb.rules", "utf8"),
    );
    const gemini = readJson(join(home, ".gemini/config/hooks.json"));
    expect(Object.keys(gemini)).toEqual(["other-hook", "lcb-agent-guard"]);
    const antigravity: string = gemini["lcb-agent-guard"].PreToolUse[0].hooks[0].command;
    expect(
      antigravity.startsWith(`node "${guardFile}" --dialect=antigravity || `),
      antigravity,
    ).toBe(true);
    expect(readlinkSync(join(providers, "a1/config/hooks.json"))).toBe(
      join(home, ".gemini/config/hooks.json"),
    );
    expect(Object.keys(readJson(join(providers, "a2/config/hooks.json")))).toEqual([
      "provider-hook",
      "lcb-agent-guard",
    ]);
    expect(existsSync(join(providers, "a3/config"))).toBe(false);
    expect(existsSync(join(paths.guard, "mode.json"))).toBe(false);

    const [stamp, ...others] = readdirSync(join(paths.guard, "backups"));
    expect(others).toEqual([]);
    const backups = join(paths.guard, "backups", stamp ?? "");
    expect(readJson(join(backups, ".codex/hooks.json"))).toEqual(CODEX_HOOKS);
    expect(readJson(join(backups, ".gemini/config/hooks.json"))).toEqual(GEMINI_HOOKS);
    expect(
      readJson(join(backups, ".t3/userdata/providers/antigravity/a2/config/hooks.json")),
    ).toEqual(PROVIDER_HOOKS);
  });

  it("changes nothing when origin/main's guard is already installed, and mends a changed copy", () => {
    const { home, paths, sha, current } = setUp();
    install(paths);
    const codex = readFileSync(join(home, ".codex/hooks.json"), "utf8");
    const release = readFileSync(join(current, "release.json"), "utf8");
    expect(install(paths).slice(1, 3)).toEqual([
      `current is ${sha.slice(0, 12)}, which passed its self-test`,
      "every registration was in place",
    ]);
    expect(readFileSync(join(current, "release.json"), "utf8")).toBe(release);
    expect(readdirSync(join(paths.guard, "releases"))).toEqual([sha.slice(0, 12)]);
    expect(readdirSync(join(paths.guard, "backups"))).toHaveLength(1);
    expect(readFileSync(join(home, ".codex/hooks.json"), "utf8")).toBe(codex);

    appendFileSync(join(current, "guard-rules.mjs"), "\n");
    install(paths);
    expect(readFileSync(join(current, "guard-rules.mjs"), "utf8")).toBe(
      readFileSync(".claude/hooks/guard-rules.mjs", "utf8"),
    );
    expect(readdirSync(join(paths.guard, "releases"))).toEqual([sha.slice(0, 12)]);
  });

  it("registers hooks that stop a K1 case, and stop every call when the guard can't run", () => {
    const { home, paths, current } = setUp();
    install(paths);
    const call = (dialect: string, command: string) =>
      dialect === "codex"
        ? JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: home })
        : JSON.stringify({
            toolCall: { name: "run_command", args: { CommandLine: command } },
            cwd: home,
          });
    expect(hook(home, "codex", call("codex", KILL_CASE))).toMatchObject({ code: 2, stdout: "" });
    expect(hook(home, "codex", call("codex", "git status"))).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
    expect(
      JSON.parse(hook(home, "antigravity", call("antigravity", KILL_CASE)).stdout).decision,
    ).toBe("deny");
    expect(hook(home, "antigravity", call("antigravity", "git status")).stdout).toBe("{}");
    expect(status(paths).lines).toContain("heartbeat codex: 0 min ago");

    rmSync(current);
    expect(hook(home, "codex", call("codex", "git status"))).toEqual({
      code: 2,
      stdout: "",
      stderr: expect.stringContaining("agent-guard failed (exit 1), so this call is stopped\n"),
    });
    const fallback = hook(home, "antigravity", call("antigravity", "git status"));
    expect(fallback.code).toBe(0);
    expect(JSON.parse(fallback.stdout)).toEqual({
      decision: "deny",
      reason: "agent-guard failed, so this call is stopped",
    });
  });

  it("rolls back to the release before current and keeps the newest three", () => {
    const { repo, paths, sha, current } = setUp({ smallTable: true });
    install(paths);
    for (const [name, day] of [
      ["0000000000f1", 1],
      ["0000000000f2", 2],
    ] as const) {
      writeJson(join(paths.guard, "releases", name, "release.json"), {
        sha: name,
        installedAt: `2020-01-0${day}T00:00:00.000Z`,
        files: {},
      });
    }
    const next = commit(repo, "another");
    expect(install(paths)).toContain("removed 0000000000f1");
    expect(readdirSync(join(paths.guard, "releases")).sort()).toEqual(
      ["0000000000f2", sha.slice(0, 12), next.slice(0, 12)].sort(),
    );
    expect(rollback(paths)[0]).toBe(`current is ${sha.slice(0, 12)}, which passed its self-test`);
    expect(readlinkSync(current)).toBe(`releases/${sha.slice(0, 12)}`);
    expect(() => rollback(paths)).toThrow(/self-test failed/);
    expect(readlinkSync(current)).toBe(`releases/${sha.slice(0, 12)}`);
    expect(selfTestCurrent(paths)).toEqual([`${sha.slice(0, 12)} passed its self-test`]);
  });

  it("refuses a guard that fails its own table, and changes nothing", () => {
    const { repo, home, paths, sha, current } = setUp();
    install(paths);
    const rules = join(repo, "test/fixtures/agent-guard/rules.json");
    const table = readJson(rules);
    table.deny.K1.push("ls -la");
    writeFileSync(rules, JSON.stringify(table));
    const broken = commit(repo, "a K1 case the guard lets through");
    const codex = readFileSync(join(home, ".codex/hooks.json"), "utf8");
    expect(() => install(paths)).toThrow(
      /self-test failed 3 times[^]*claude: K1 let through: ls -la/,
    );
    expect(readlinkSync(current)).toBe(`releases/${sha.slice(0, 12)}`);
    expect(readdirSync(join(paths.guard, "releases"))).toEqual([sha.slice(0, 12)]);
    expect(existsSync(join(paths.guard, "releases", broken.slice(0, 12)))).toBe(false);
    expect(readFileSync(join(home, ".codex/hooks.json"), "utf8")).toBe(codex);
  });

  it("leaves a hooks file that isn't JSON as it is, and current as it was", () => {
    const { home, paths } = setUp();
    writeFileSync(join(home, ".gemini/config/hooks.json"), "{ not json");
    expect(() => install(paths)).toThrow(/hooks\.json isn't JSON, so nothing was changed/);
    expect(existsSync(join(paths.guard, "current"))).toBe(false);
    expect(readJson(join(home, ".codex/hooks.json"))).toEqual(CODEX_HOOKS);
    expect(readFileSync(join(home, ".gemini/config/hooks.json"), "utf8")).toBe("{ not json");
  });
});

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 60 * 60 * 1000).toISOString();

function beat(guard: string, hours: Record<string, number>) {
  mkdirSync(guard, { recursive: true });
  for (const [dialect, ago] of Object.entries(hours)) {
    writeFileSync(join(guard, `heartbeat.${dialect}`), `${hoursAgo(ago)}\n`);
  }
}

function logLine(hours: number, dialect: string, hits: string[], sha256?: string, shape?: string) {
  const caught = hits.map((hit) => {
    const [rule, mode] = hit.split(" ");
    return { rule, mode };
  });
  return `${JSON.stringify({ ts: hoursAgo(hours), dialect, sha256, hits: caught, shape })}\n`;
}

describe("guard:status", () => {
  it("says what is installed, and names each problem", () => {
    const { repo, paths, sha, providers, current } = setUp();
    expect(status(paths, NOW)).toMatchObject({
      lines: expect.arrayContaining([
        "problem: no release is installed: run npm run guard:install",
        "problem: claude ran no call through the guard in the last 24 h (heartbeat never)",
      ]),
      problems: 4,
    });
    install(paths);
    beat(paths.guard, { claude: 0, codex: 1, antigravity: 2 });
    const { lines, problems } = status(paths, NOW);
    expect(problems).toBe(0);
    expect(lines).toEqual(
      expect.arrayContaining([
        `origin/main ${sha.slice(0, 12)} holds the same guard as ${sha.slice(0, 12)}`,
        "registrations: all in place",
        "mode: every rule shadow, K1 enforce",
        "heartbeat antigravity: 120 min ago",
        "last 24 h: calls claude 0, codex 0, antigravity 0",
      ]),
    );

    appendFileSync(join(current, "guard-rules.mjs"), "\n");
    rmSync(join(providers, "a1/config/hooks.json"));
    appendFileSync(join(repo, ".claude/hooks/call.mjs"), "\n");
    const next = commit(repo, "a change to the parser");
    writeFileSync(join(paths.guard, "mode.json"), "{}");
    expect(status(paths, NOW)).toEqual({
      lines: expect.arrayContaining([
        "problem: guard-rules.mjs in the release changed after it was installed",
        `problem: origin/main ${next.slice(0, 12)} changed .claude/hooks/call.mjs: run npm run guard:install`,
        "problem: .t3/userdata/providers/antigravity/a1/config/hooks.json doesn't register the guard",
        "problem: mode.json: mode.json is not a mode, so every rule is enforced",
      ]),
      problems: 4,
    });
  });

  it("fails while a dialect has run no call in a day, a rule is off, or a call was unreadable", () => {
    const { paths } = setUp();
    install(paths);
    const problemsOf = () => status(paths, NOW).lines.filter((line) => line.startsWith("problem"));
    beat(paths.guard, { claude: 0, codex: 25 });
    expect(problemsOf()).toEqual([
      "problem: codex ran no call through the guard in the last 24 h (heartbeat 1500 min ago)",
      "problem: antigravity ran no call through the guard in the last 24 h (heartbeat never)",
    ]);

    beat(paths.guard, { claude: 0, codex: 0, antigravity: 0 });
    writeFileSync(join(paths.guard, "mode.json"), JSON.stringify({ default: "off" }));
    expect(problemsOf()).toEqual([
      "problem: mode.json turns off P0, K1, K2, G1, G2, S1, R1, B1, which then records nothing",
    ]);
    const killOff = { default: "shadow", rules: { K1: "off" } };
    writeFileSync(join(paths.guard, "mode.json"), JSON.stringify(killOff));
    expect(problemsOf()).toEqual(["problem: mode.json turns off K1, which then records nothing"]);

    rmSync(join(paths.guard, "mode.json"));
    writeFileSync(
      join(paths.guard, "decisions.jsonl"),
      [
        logLine(2, "claude", ["P0 shadow"]),
        logLine(3, "codex", ["G2 shadow"], "a".repeat(64), "git push --force"),
        logLine(4, "codex", []),
        logLine(30, "antigravity", ["P0 shadow"]),
      ].join(""),
    );
    const { lines } = status(paths, NOW);
    expect(lines).toContain(
      "last 24 h: calls claude 1, codex 2, antigravity 0; hits: P0 shadow 1, G2 shadow 1",
    );
    expect(problemsOf()).toEqual([
      "problem: 1 calls in the last 24 h the guard couldn't read (P0)",
    ]);
  });

  it("exits 1 from the command line when there is a problem", () => {
    const { home, repo } = setUp();
    const done = spawnSync(
      "node_modules/.bin/tsx",
      ["src/tools/agent-guard-install.ts", "status", "--home", home, "--repo", repo],
      { encoding: "utf8" },
    );
    expect(done.status).toBe(1);
    expect(done.stdout).toContain("problem: no release is installed");
  });
});

describe("guard:review-shadow", () => {
  const A = "a".repeat(64);
  const B = "b".repeat(64);

  it("lists each command a shadowed rule caught, by SHA-256, and counts those with no verdict", () => {
    const { paths } = setUp();
    const file = join(paths.guard, "review.txt");
    mkdirSync(paths.guard, { recursive: true });
    expect(reviewShadow(paths, 7, file, NOW)).toEqual({
      lines: ["no shadowed hits in the last 7 days"],
      unreviewed: 0,
    });
    writeFileSync(
      join(paths.guard, "decisions.jsonl.1"),
      logLine(30, "codex", ["S1 shadow"], B, "cat ~/.…"),
    );
    writeFileSync(
      join(paths.guard, "decisions.jsonl"),
      [
        logLine(1, "claude", ["G2 shadow"], A, "git push --force origin feature"),
        logLine(2, "codex", ["G2 shadow", "B1 shadow"], A, "git push --force origin feature"),
        logLine(1, "claude", ["G1 enforce"], "c".repeat(64), "git commit --no-verify -m ''"),
        logLine(1, "claude", ["P0 shadow"]),
        logLine(24 * 10, "codex", ["G2 shadow"], "d".repeat(64), "git push --mirror"),
        "not a line of JSON\n",
      ].join(""),
    );
    expect(reviewShadow(paths, 7, file, NOW)).toEqual({
      lines: [
        `${A}  G2,B1  2×  unreviewed  git push --force origin feature`,
        `${B}  S1  1×  unreviewed  cat ~/.…`,
        "1 calls the guard couldn't read have no command to review (P0)",
        `2 of 2 commands have no "<sha256> TP|FP <note>" line in ${file}`,
      ],
      unreviewed: 2,
    });

    writeFileSync(file, `${A} TP a force-push of a shared branch\n${B} FP\nnot a verdict\n`);
    expect(reviewShadow(paths, 7, file, NOW)).toMatchObject({
      lines: expect.arrayContaining([
        `${A}  G2,B1  2×  TP a force-push of a shared branch  git push --force origin feature`,
        `${B}  S1  1×  FP  cat ~/.…`,
      ]),
      unreviewed: 0,
    });
  });

  it("exits 1 from the command line until every command has a verdict", () => {
    const { home, repo, paths } = setUp();
    const file = join(home, "verdicts.txt");
    mkdirSync(paths.guard, { recursive: true });
    const recent = new Date(Date.now() - 60_000).toISOString();
    const line = {
      ts: recent,
      dialect: "codex",
      sha256: A,
      hits: [{ rule: "G2", mode: "shadow" }],
    };
    writeFileSync(join(paths.guard, "decisions.jsonl"), `${JSON.stringify(line)}\n`);
    const run = () =>
      spawnSync(
        "node_modules/.bin/tsx",
        [
          "src/tools/agent-guard-install.ts",
          "review-shadow",
          "--home",
          home,
          "--repo",
          repo,
          "--review",
          file,
        ],
        { encoding: "utf8" },
      );
    const before = run();
    expect(before.status).toBe(1);
    expect(before.stdout).toContain(`${A}  G2  1×  unreviewed`);
    writeFileSync(file, `${A} TP\n`);
    const after = run();
    expect(after.status).toBe(0);
    expect(after.stdout).toContain(`0 of 1 commands have no`);
  });
});

const hasCodex = spawnSync("codex", ["--version"]).status === 0;

describe("Codex's kill rules", () => {
  it.skipIf(!hasCodex)("forbid each program lcb.rules names, and nothing else", () => {
    const file = "src/tools/agent-guard/lcb.rules";
    const programs = [...readFileSync(file, "utf8").matchAll(/pattern = \["(\w+)"\]/g)].map(
      (match) => match[1],
    );
    expect(programs.length).toBeGreaterThan(0);
    const codexHome = mkdtempSync(join(tmpdir(), "codex-home-"));
    roots.push(codexHome);
    const check = (...command: string[]) =>
      JSON.parse(
        execFileSync("codex", ["execpolicy", "check", "--rules", file, ...command], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, CODEX_HOME: codexHome },
        }),
      ).decision;
    for (const program of programs)
      expect(check(program ?? "", "-f", "next"), program).toBe("forbidden");
    expect(check("kill", "123")).toBeUndefined();
  });
});
