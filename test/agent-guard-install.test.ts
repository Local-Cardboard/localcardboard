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

function setUp() {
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
    const { repo, paths, sha, current } = setUp();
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

describe("guard:status", () => {
  it("says what is installed, and names each problem", () => {
    const { repo, paths, sha, providers, current } = setUp();
    expect(status(paths)).toMatchObject({
      lines: expect.arrayContaining([
        "problem: no release is installed: run npm run guard:install",
      ]),
      problems: 1,
    });
    install(paths);
    const { lines, problems } = status(paths);
    expect(problems).toBe(0);
    expect(lines).toEqual(
      expect.arrayContaining([
        `origin/main ${sha.slice(0, 12)} holds the same guard as ${sha.slice(0, 12)}`,
        "registrations: all in place",
        "mode: every rule shadow, K1 enforce",
        "heartbeat antigravity: never",
      ]),
    );

    appendFileSync(join(current, "guard-rules.mjs"), "\n");
    rmSync(join(providers, "a1/config/hooks.json"));
    appendFileSync(join(repo, ".claude/hooks/call.mjs"), "\n");
    const next = commit(repo, "a change to the parser");
    writeFileSync(join(paths.guard, "mode.json"), "{}");
    expect(status(paths)).toEqual({
      lines: expect.arrayContaining([
        "problem: guard-rules.mjs in the release changed after it was installed",
        `problem: origin/main ${next.slice(0, 12)} changed .claude/hooks/call.mjs: run npm run guard:install`,
        "problem: .t3/userdata/providers/antigravity/a1/config/hooks.json doesn't register the guard",
        "problem: mode.json: mode.json is not a mode, so every rule is enforced",
      ]),
      problems: 4,
    });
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
  it("counts each shadowed rule's hits in the days asked for, with its commonest shapes", () => {
    const { paths } = setUp();
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    const at = (hours: number) => new Date(now - hours * 60 * 60 * 1000).toISOString();
    const line = (hours: number, rule: string, mode: string, shape?: string) =>
      `${JSON.stringify({ ts: at(hours), dialect: "codex", hits: [{ rule, mode }], shape })}\n`;
    mkdirSync(paths.guard, { recursive: true });
    expect(reviewShadow(paths, 7, now)).toEqual(["no shadowed hits in the last 7 days"]);
    writeFileSync(join(paths.guard, "decisions.jsonl.1"), line(30, "S1", "shadow", "cat ''"));
    writeFileSync(
      join(paths.guard, "decisions.jsonl"),
      [
        line(1, "G2", "shadow", "git push --force origin feature"),
        line(2, "G2", "shadow", "git push --force origin feature"),
        line(3, "G2", "shadow", "git push -f"),
        line(1, "K1", "enforce", "a kill by name"),
        line(24 * 10, "G2", "shadow", "git push --mirror"),
        "not a line of JSON\n",
      ].join(""),
    );
    expect(reviewShadow(paths, 7, now)).toEqual([
      "G2: 3 hits",
      "  2× git push --force origin feature",
      "  1× git push -f",
      "S1: 1 hits",
      "  1× cat ''",
    ]);
    expect(status(paths, now).lines).toContain(
      "last 24 h: 4 calls; hits: G2 shadow 3, K1 enforce 1",
    );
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
