import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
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
import { commit, guardRepo, KILL_CASE, readJson, writeJson } from "./agent-guard-repo";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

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

function setUp({ smallTable = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "guard-install-"));
  roots.push(root);
  const { repo, sha } = guardRepo(root, { smallTable });
  const home = join(root, "home");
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
    const { home, paths, sha, current } = setUp({ smallTable: true });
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
    expect(hook(home, "antigravity", call("antigravity", "git status"))).toEqual({
      code: 0,
      stdout: "",
      stderr: "",
    });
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

  it("refuses to self-test or roll back to a pre-LCB-262 release whose Antigravity hook returns {}", () => {
    const { repo, paths, sha, current } = setUp({ smallTable: true });
    const legacyName = "0000000000a1";
    const legacy = join(paths.guard, "releases", legacyName);
    for (const [path, source] of Object.entries(RELEASE_FILES)) {
      let text = readFileSync(join(repo, source), "utf8");
      if (path === "guard-dialects.mjs") {
        text = text.replace(
          'return { code: 0, stdout: "", stderr: "" };',
          'return { code: 0, stdout: dialect === "antigravity" ? "{}" : "", stderr: "" };',
        );
      } else if (path === "guard-self-test.mjs") {
        text = text.replace(
          'return reply.code === 0 && reply.stdout === "" && reply.stderr === "";',
          'return reply.code === 0 && reply.stdout === (_dialect === "antigravity" ? "{}" : "") && reply.stderr === "";',
        );
      }
      mkdirSync(dirname(join(legacy, path)), { recursive: true });
      writeFileSync(join(legacy, path), text);
    }
    writeJson(join(legacy, "release.json"), {
      sha: legacyName,
      installedAt: "2020-01-01T00:00:00.000Z",
      files: {},
    });
    symlinkSync(join("releases", legacyName), current);

    expect(() => selfTestCurrent(paths)).toThrow(
      /self-test failed 1 times[^]*antigravity: its hook stopped git status \(exit 0, stdout "\{\}"\)/,
    );
    expect(install(paths)[1]).toBe(`current is ${sha.slice(0, 12)}, which passed its self-test`);
    expect(readlinkSync(current)).toBe(`releases/${sha.slice(0, 12)}`);
    expect(() => rollback(paths)).toThrow(
      /self-test failed 1 times[^]*antigravity: its hook stopped git status \(exit 0, stdout "\{\}"\)/,
    );
    expect(readlinkSync(current)).toBe(`releases/${sha.slice(0, 12)}`);
  });

  it("refuses a guard that fails its own table, and changes nothing", () => {
    const { repo, home, paths, sha, current } = setUp({ smallTable: true });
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

const writePrivate = (file: string, text: string) => writeFileSync(file, text, { mode: 0o600 });

function beat(guard: string, hours: Record<string, number>) {
  mkdirSync(guard, { recursive: true });
  for (const [dialect, ago] of Object.entries(hours)) {
    writePrivate(join(guard, `heartbeat.${dialect}`), `${hoursAgo(ago)}\n`);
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
    expect(status(paths, NOW)).toEqual({
      lines: expect.arrayContaining([
        "problem: no release is installed: run npm run guard:install",
        "problem: claude ran no call through the guard in the last 24 h (heartbeat never)",
      ]),
      installed: false,
      problems: [
        { about: "release", text: "no release is installed: run npm run guard:install" },
        ...["claude", "codex", "antigravity"].map((dialect) => ({
          about: "heartbeat",
          dialect,
          text: `${dialect} ran no call through the guard in the last 24 h (heartbeat never)`,
        })),
      ],
    });
    install(paths);
    beat(paths.guard, { claude: 0, codex: 1, antigravity: 2 });
    const { lines, installed, problems } = status(paths, NOW);
    expect(problems).toEqual([]);
    expect(installed).toBe(true);
    expect(lines).toEqual(
      expect.arrayContaining([
        `origin/main ${sha.slice(0, 12)} holds the same guard as ${sha.slice(0, 12)}`,
        "registrations: all in place",
        "mode: default shadow, K1 enforce",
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
        "problem: mode.json: mode.json is not a mode, so all configurable rules are enforced",
        "mode: default enforce, K3 shadow",
      ]),
      installed: true,
      problems: [
        "guard-rules.mjs in the release changed after it was installed",
        `origin/main ${next.slice(0, 12)} changed .claude/hooks/call.mjs: run npm run guard:install`,
        ".t3/userdata/providers/antigravity/a1/config/hooks.json doesn't register the guard",
      ]
        .map((text) => ({ about: "release", text }))
        .concat({
          about: "state",
          text: "mode.json: mode.json is not a mode, so all configurable rules are enforced",
        }),
    });
  });

  it("fails for a missing heartbeat, a disabled rule, or incomplete call analysis", () => {
    const { paths } = setUp({ smallTable: true });
    install(paths);
    const problemLines = (lines: string[]) => lines.filter((line) => line.startsWith("problem"));
    beat(paths.guard, { claude: 0, codex: 25 });
    expect(problemLines(status(paths, NOW).lines)).toEqual([
      "problem: codex ran no call through the guard in the last 24 h (heartbeat 1500 min ago)",
      "problem: antigravity ran no call through the guard in the last 24 h (heartbeat never)",
    ]);

    beat(paths.guard, { claude: 0, codex: 0, antigravity: 0 });
    writeFileSync(join(paths.guard, "mode.json"), JSON.stringify({ default: "off" }));
    expect(problemLines(status(paths, NOW).lines)).toEqual([
      "problem: mode.json turns off P0, K1, K2, G1, G2, S1, R1, B1, which then records nothing",
    ]);
    const killOff = { default: "shadow", rules: { K1: "off" } };
    writeFileSync(join(paths.guard, "mode.json"), JSON.stringify(killOff));
    expect(problemLines(status(paths, NOW).lines)).toEqual([
      "problem: mode.json turns off K1, which then records nothing",
    ]);

    rmSync(join(paths.guard, "mode.json"));
    writePrivate(
      join(paths.guard, "decisions.jsonl"),
      [
        logLine(2, "claude", ["P0 shadow"]),
        logLine(3, "codex", ["G2 shadow"], "a".repeat(64), "git push --force"),
        logLine(4, "codex", []),
        logLine(5, "codex", ["P0 shadow"], "b".repeat(64), "printf"),
        logLine(30, "antigravity", ["P0 shadow"]),
      ].join(""),
    );
    const { lines } = status(paths, NOW);
    expect(lines).toContain(
      "last 24 h: calls claude 1, codex 3, antigravity 0; hits: P0 shadow 2, G2 shadow 1",
    );
    expect(problemLines(lines)).toEqual([
      "problem: the guard couldn't fully analyze 2 of the calls recorded in the last 24 h (P0)",
    ]);
  });

  it("fails a heartbeat or decision log, the old log's too, that others can read", () => {
    const { paths } = setUp();
    install(paths);
    beat(paths.guard, { claude: 0, codex: 0, antigravity: 0 });
    for (const log of ["decisions.jsonl", "decisions.jsonl.1"])
      writePrivate(join(paths.guard, log), "");
    chmodSync(join(paths.guard, "decisions.jsonl.1"), 0o400);
    expect(status(paths, NOW).problems).toEqual([]);

    chmodSync(join(paths.guard, "heartbeat.claude"), 0o700);
    chmodSync(join(paths.guard, "heartbeat.codex"), 0o664);
    const target = join(paths.guard, "elsewhere");
    writePrivate(target, `${hoursAgo(0)}\n`);
    rmSync(join(paths.guard, "heartbeat.antigravity"));
    symlinkSync(target, join(paths.guard, "heartbeat.antigravity"));
    chmodSync(join(paths.guard, "decisions.jsonl"), 0o640);
    chmodSync(join(paths.guard, "decisions.jsonl.1"), 0o604);
    expect(status(paths, NOW).problems).toEqual(
      [
        "heartbeat.claude is 700",
        "heartbeat.codex is 664",
        "heartbeat.antigravity is 777",
        "decisions.jsonl is 640",
        "decisions.jsonl.1 is 604",
      ].map((text) => ({ about: "state", text: `${text}, wider than the guard's 0600` })),
    );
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
      unhashed: 0,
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
        logLine(1, "codex", ["P0 enforce"]),
        logLine(1, "codex", []),
        logLine(24 * 10, "codex", ["G2 shadow"], "d".repeat(64), "git push --mirror"),
        "not a line of JSON\n",
      ].join(""),
    );
    expect(reviewShadow(paths, 7, file, NOW)).toEqual({
      lines: [
        `${A}  G2,B1  2×  unreviewed  git push --force origin feature`,
        `${B}  S1  1×  unreviewed  cat ~/.…`,
        "2 caught calls have no SHA-256 to review: a call the guard couldn't read (P0) has none",
        `2 of 2 commands have no "<sha256> TP|FP <note>" line in ${file}`,
      ],
      unreviewed: 2,
      unhashed: 2,
    });

    writeFileSync(file, `${A} TP a force-push of a shared branch\n${B} FP\nnot a verdict\n`);
    expect(reviewShadow(paths, 7, file, NOW)).toMatchObject({
      lines: expect.arrayContaining([
        `${A}  G2,B1  2×  TP a force-push of a shared branch  git push --force origin feature`,
        `${B}  S1  1×  FP  cat ~/.…`,
      ]),
      unreviewed: 0,
      unhashed: 2,
    });
  });

  it("exits 1 from the command line until every command has a verdict and every caught call a SHA-256", () => {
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
    const unread = { ts: recent, dialect: "claude", hits: [{ rule: "P0", mode: "enforce" }] };
    appendFileSync(join(paths.guard, "decisions.jsonl"), `${JSON.stringify(unread)}\n`);
    const unhashed = run();
    expect(unhashed.status).toBe(1);
    expect(unhashed.stdout).toContain("1 caught calls have no SHA-256 to review");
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
