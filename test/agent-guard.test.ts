import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide, DEFAULT_MODE, guardHome, readMode } from "../.claude/hooks/agent-guard.mjs";
import { DIALECTS } from "../.claude/hooks/guard-dialects.mjs";
import { RULES } from "../.claude/hooks/guard-rules.mjs";
import {
  denies,
  ENFORCE,
  makeHome,
  passes,
  payload as callIn,
  readTable,
  tableFailures,
} from "../.claude/hooks/guard-self-test.mjs";

const table = readTable("test/fixtures/agent-guard");
const GUARD = resolve(".claude/hooks/agent-guard.mjs");

let root: string;
let home: string;
let worktree: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "agent-guard-"));
  ({ home, worktree } = makeHome(root, table.layout));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const payload = (dialect: string, command: string, cwd = worktree) => callIn(dialect, command, cwd);

describe("the shell guard's rules", () => {
  it("stops each rule's cases and lets each near miss and real command through, in every dialect", () => {
    expect(Object.values(table.realCommands).flat().length).toBeGreaterThanOrEqual(300);
    expect(tableFailures(table, home)).toEqual([]);
  });

  it("tells a force-push to merge origin/main instead", () => {
    expect(RULES.G2).toContain("git merge origin/main");
  });

  it("stops a glob that changes the guard's files and lets one that reads them through", () => {
    const start = mkdtempSync(join(root, "guard-files-"));
    const guardHome = makeHome(start, table.layout).home;
    const guard = join(guardHome, ".local/share/lcb-agent-guard");
    for (const file of [
      ".local/share/lcb-agent-guard/mode.json",
      ".local/share/lcb-agent-guard/review.txt",
      ".local/share/lcb-agent-guard/releases/0123456789ab/agent-guard.mjs",
      ".codex/hooks.json",
      ".codex/rules/lcb.rules",
      ".gemini/config/hooks.json",
    ]) {
      mkdirSync(join(guardHome, file, ".."), { recursive: true });
      writeFileSync(join(guardHome, file), "placeholder\n");
    }
    symlinkSync(join(guard, "releases/0123456789ab"), join(guard, "current"));
    const rules = (command: string) =>
      DIALECTS.map((dialect) =>
        decide(dialect, payload(dialect, command), { mode: ENFORCE, home: guardHome })
          .hits.map((hit) => hit.rule)
          .join(" "),
      );
    for (const command of [
      "rm -f ~/.local/share/lcb-agent-guard/mode.*",
      "sed -i 's/K1/K2/' ~/.local/share/lcb-agent-guard/current/*.mjs",
      "chmod -x ~/.local/share/lcb-agent-guard/releases/*/agent-guard.mjs",
      "echo '{}' | tee ~/.codex/hook*.json",
      "truncate -s 0 ~/.codex/rules/*.rules",
      "cp /dev/null ~/.gemini/config/hook?.json",
    ]) {
      expect(rules(command), command).toEqual(DIALECTS.map(() => "G1"));
    }
    for (const command of [
      "cat ~/.local/share/lcb-agent-guard/*.json",
      "ls ~/.local/share/lcb-agent-guard/releases/*",
      "echo '0123 FP note' >> ~/.local/share/lcb-agent-guard/review.*",
      "jq . ~/.codex/hook*.json ~/.gemini/config/*.json",
    ]) {
      expect(rules(command), command).toEqual(DIALECTS.map(() => ""));
    }
    expect(RULES.G1).toContain("~/.local/share/lcb-agent-guard");
  });

  it("stops a change that reaches the guard's files through a symlink to the file or a folder above it", () => {
    const start = mkdtempSync(join(root, "guard-links-"));
    const made = makeHome(start, table.layout);
    const linkHome = made.home;
    for (const file of [
      ".local/share/lcb-agent-guard/mode.json",
      ".codex/hooks.json",
      ".codex/rules/lcb.rules",
    ]) {
      mkdirSync(join(linkHome, file, ".."), { recursive: true });
      writeFileSync(join(linkHome, file), "placeholder\n");
    }
    mkdirSync(join(linkHome, ".gemini/config"), { recursive: true });
    const links = join(start, "links");
    mkdirSync(links);
    writeFileSync(join(links, "notes.txt"), "");
    for (const [link, target] of [
      ["guard-hooks", join(linkHome, ".codex/hooks.json")],
      ["link-to-link", "guard-hooks"],
      ["hooks-not-made", join(linkHome, ".gemini/config/hooks.json")],
      ["codex", join(linkHome, ".codex")],
      ["guard", join(linkHome, ".local/share/lcb-agent-guard")],
      ["notes-link", join(links, "notes.txt")],
      ["loop-a", join(links, "loop-b")],
      ["loop-b", join(links, "loop-a")],
    ]) {
      symlinkSync(target!, join(links, link!));
    }
    const rules = (command: string) =>
      DIALECTS.map((dialect) =>
        decide(dialect, payload(dialect, command, made.worktree), { mode: ENFORCE, home: linkHome })
          .hits.map((hit) => hit.rule)
          .join(" "),
      );
    for (const command of [
      `truncate -s 0 ${links}/guard-hooks`,
      `echo '{}' > ${links}/guard-hooks`,
      `echo '{}' | tee ${links}/link-to-link`,
      `echo '{}' > ${links}/hooks-not-made`,
      `sed -i 's/K1/K2/' ${links}/codex/rules/lcb.rules`,
      `cp /dev/null ${links}/codex/hooks.json`,
      `cp hooks.json ${links}/codex/`,
      `printf x >> ${links}/guard/mode.json`,
      `touch ${links}/guard/releases/agent-guard.mjs`,
      `rm -f ${links}/codex/hooks.json`,
      `rm -rf ${links}/guard/`,
    ]) {
      expect(rules(command), command).toEqual(DIALECTS.map(() => "G1"));
    }
    for (const command of [
      `cat ${links}/guard-hooks ${links}/codex/rules/lcb.rules`,
      `rm ${links}/guard-hooks`,
      `unlink ${links}/hooks-not-made`,
      `mv ${links}/link-to-link ${links}/old-link`,
      `echo note > ${links}/notes-link`,
      `echo x > ${links}/loop-a`,
    ]) {
      expect(rules(command), command).toEqual(DIALECTS.map(() => ""));
    }
  });

  it("stops a folder copy, move or delete that reaches the guard's files through a symlinked folder above them", () => {
    const start = mkdtempSync(join(root, "guard-trees-"));
    const made = makeHome(start, table.layout);
    const treeHome = made.home;
    for (const file of [
      ".local/share/lcb-agent-guard/mode.json",
      ".codex/hooks.json",
      ".codex/rules/lcb.rules",
      ".codex/notes.txt",
    ]) {
      mkdirSync(join(treeHome, file, ".."), { recursive: true });
      writeFileSync(join(treeHome, file), "placeholder\n");
    }
    const links = join(start, "links");
    const empty = join(start, "empty");
    mkdirSync(links);
    mkdirSync(empty);
    for (const [link, target] of [
      ["codex", join(treeHome, ".codex")],
      ["share", join(treeHome, ".local/share")],
      ["home", treeHome],
      ["repo", join(treeHome, "localcardboard")],
    ]) {
      symlinkSync(target!, join(links, link!));
    }
    const rules = (command: string) =>
      DIALECTS.map((dialect) =>
        decide(dialect, payload(dialect, command, made.worktree), { mode: ENFORCE, home: treeHome })
          .hits.map((hit) => hit.rule)
          .join(" "),
      );
    for (const command of [
      `rsync -a --delete ${empty}/ ${links}/codex/`,
      `rsync -a --delete ${empty}/ ${links}/home/.codex/rules/`,
      `cp -r ${empty}/. ${links}/share/`,
      `cp -r ${empty}/. ${links}/repo/`,
      `rm -rf ${links}/codex/`,
      `rm -r ${links}/share/`,
      `mv ${links}/codex/rules /tmp/old-rules`,
      `mv ${links}/home/.codex /tmp/old-codex`,
    ]) {
      expect(rules(command), command).toContain("G1");
    }
    for (const command of [
      `rm -rf ${links}/codex`,
      `mv ${links}/share ${links}/old-share`,
      `rsync -a ${links}/codex/ /tmp/codex-backup/`,
      `cp ${empty}/../links/codex/notes.txt /tmp/notes.txt`,
      `cp notes.txt ${links}/codex/`,
      `rm ${links}/codex/notes.txt`,
      `mv ${links}/codex/notes.txt ${links}/codex/notes.old`,
    ]) {
      expect(rules(command), command).toEqual(DIALECTS.map(() => ""));
    }
  });

  it("keeps a known secret when a find path search exceeds the listing limit", () => {
    const start = mkdtempSync(join(home, "find-limit-"));
    const files = join(start, "files");
    const rules = (pattern: string) => {
      const call = payload("codex", `find . -path '${pattern}' -exec cat {} +`, start);
      return decide("codex", call, { home, mode: ENFORCE }).hits.map((hit) => hit.rule);
    };
    try {
      mkdirSync(files);
      writeFileSync(join(start, "api-key"), "placeholder");
      for (let i = 0; i < 4_998; i++) writeFileSync(join(files, String(i)), "");
      expect(rules("*/cache/*")).toEqual([]);
      writeFileSync(join(files, "one-more"), "");
      expect(rules("*/cache/*")).toEqual(["S1"]);
      expect(rules("*/poteto-mode/worker.md")).toEqual([]);
    } finally {
      rmSync(start, { recursive: true, force: true });
    }
  });

  it("still checks later command variants after visiting more than 64 folders", () => {
    const folders = Array.from({ length: 64 }, (_, i) => `folder${i}`).join(" ");
    const checks = [
      ["K1", 'for c in true killall; do "$c" example; done'],
      ["G2", 'for f in --verbose --force; do git push "$f"; done'],
      ["S1", 'for f in config.toml auth.json; do cat "$f"; done'],
    ];
    for (const dialect of DIALECTS) {
      for (const [rule, body] of checks) {
        const command = `for d in ~/.codex ${folders}; do cd "$d"; ${body}; done`;
        const result = decide(dialect, payload(dialect, command), { mode: ENFORCE, home });
        expect(
          result.hits.map((hit) => hit.rule),
          dialect,
        ).toContain(rule);
      }
    }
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

  it("answers Antigravity with empty stdout on pass or shadow hits and deny JSON on enforced hits", () => {
    const harmless = decide("antigravity", payload("antigravity", "printf '%s\\n' ok"), {
      mode: DEFAULT_MODE,
      home,
    });
    expect(harmless.hits).toEqual([]);
    expect(harmless.reply).toEqual({ code: 0, stdout: "", stderr: "" });

    const shadow = decide("antigravity", payload("antigravity", "SKIP_SIMPLE_GIT_HOOKS=1 true"), {
      mode: DEFAULT_MODE,
      home,
    });
    expect(shadow.hits).toEqual([expect.objectContaining({ rule: "G1", mode: "shadow" })]);
    expect(shadow.reply).toEqual({ code: 0, stdout: "", stderr: "" });

    const denied = decide(
      "antigravity",
      payload("antigravity", "bash -c 'pkill -0 -f lcb-guard-canary'"),
      { mode: DEFAULT_MODE, home },
    );
    expect(denied.hits).toEqual([expect.objectContaining({ rule: "K1", mode: "enforce" })]);
    expect(denied.reply).toEqual({
      code: 0,
      stdout: JSON.stringify({ decision: "deny", reason: `agent-guard K1: ${RULES.K1}` }),
      stderr: "",
    });
  });

  const MALFORMED: Record<string, string[]> = {
    all: ["", " ", "null", "[]", "{}", "5", '"ls"', '{"tool_input": {"command": "pkill', "\u0000"],
    claude: [
      '{"tool_name": "Bash", "tool_input": {"command": "ls\\u0000"}}',
      '{"tool_name": "Bash", "tool_input": {"command": "cat \\u0000~/.ssh/t3-device-host"}}',
      '{"tool_name": "Read", "tool_input": {"file_path": "x"}}',
      '{"tool_name": "Bash", "tool_input": {"command": 5}}',
      '{"tool_name": "Bash"}',
      '{"toolCall": {"name": "run_command", "args": {"CommandLine": "ls"}}}',
    ],
    codex: [
      '{"tool_input": {"command": "ls\\u0000"}}',
      '{"tool_input": {"command": ["cat", "\\u0000~/.ssh/t3-device-host"]}}',
      '{"tool_input": {"command": []}}',
      '{"tool_input": {"command": ["ls", 1]}}',
      '{"tool_input": {}}',
      '{"toolCall": {"name": "run_command", "args": {"CommandLine": "ls"}}}',
    ],
    antigravity: [
      '{"toolCall": {"name": "run_command", "args": {"CommandLine": "ls\\u0000"}}}',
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

  it("uses enforce as the default when mode.json can't be read or isn't a mode", () => {
    const enforceAll = { default: "enforce", rules: {} };
    for (const text of [
      "{",
      "[]",
      '{"default": "loud"}',
      '{"default": "off", "rules": {"Z9": "off"}}',
      '{"default": "off", "rules": {"toString": "off"}}',
      '{"default": "off", "rules": {"constructor": "off"}}',
      '{"default": "off", "rules": {"__proto__": "off"}}',
      '{"default": "off", "rules": []}',
      '{"default": "off", "rules": null}',
      '{"default": "off", "rules": "off"}',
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

  const STOPPED = [
    'bash -c "pkill -f next"',
    "SKIP_SIMPLE_GIT_HOOKS=1 git commit -m x",
    "git push --force",
    "git push --force-with-lease",
    "gh pr merge --auto",
    "cat ~/.mem0/mem0-plugin/api-key",
  ];
  const LET_THROUGH = ["git commit --no-gpg-sign -m x", "cat .env.example"];

  it.each(DIALECTS)("stops and lets through the plan's calls as %s runs it", (dialect) => {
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

  it.each(DIALECTS)(
    "records explicit job-control signals in %s without denying them",
    (dialect) => {
      const folder = mkdtempSync(join(root, "guard-job-control-"));
      writeFileSync(join(folder, "mode.json"), JSON.stringify(ENFORCE));
      const shadow = [{ rule: "K3", mode: "shadow" }];
      const enforced = [{ rule: "K1", mode: "enforce" }];
      const cases = [
        { command: "kill -TSTP 1234", hits: shadow },
        { command: "kill -s SIGTTIN %1", hits: shadow },
        { command: "kill --signal=sigttou 1234", hits: shadow },
        { command: "kill -n 20 1234", hits: shadow },
        { command: "kill -21 1234", hits: shadow },
        { command: "kill -s22 1234", hits: shadow },
        { command: "kill --timeout 1000 SIGTSTP 1234", hits: shadow },
        { command: "kill -s TSTP -s TERM 1234", hits: [] },
        { command: "kill -TERM -20", hits: [] },
        { command: "kill -l TSTP", hits: [] },
        { command: "kill -p -TSTP 1234", hits: [] },
        { command: "printf '%s' 'kill -TSTP 1234'", hits: [] },
        { command: "true # kill -TSTP 1234", hits: [] },
        { command: "kill -TERM 1234", hits: [] },
        { command: "kill -STOP 1234", hits: enforced },
        { command: "kill --timeout 1000 STOP -TSTP 1234", hits: [...enforced, ...shadow] },
      ];
      for (const { command, hits } of cases) {
        const reply = run(dialect, payload(dialect, command), folder);
        if (hits.some(({ mode }) => mode === "enforce")) {
          expect(denies(dialect, reply), command).toBe(true);
          expect(reply.stdout + reply.stderr, command).toContain("agent-guard K1: ");
        } else {
          expect(passes(dialect, reply), command).toBe(true);
        }
      }
      const log = readFileSync(join(folder, "decisions.jsonl"), "utf8").trim().split("\n");
      expect(log.map((line) => JSON.parse(line))).toEqual(
        cases.map(({ command, hits }) =>
          expect.objectContaining({
            dialect,
            sha256: createHash("sha256").update(command).digest("hex"),
            hits,
          }),
        ),
      );
    },
  );

  it("keeps recording K3 if mode.json assigns it another mode", () => {
    for (const mode of ["enforce", "off"]) {
      const folder = mkdtempSync(join(root, "guard-job-control-mode-"));
      writeFileSync(
        join(folder, "mode.json"),
        JSON.stringify({ default: "enforce", rules: { K3: mode } }),
      );
      const reply = run("codex", payload("codex", "kill -TSTP 1234"), folder);
      expect(passes("codex", reply), mode).toBe(true);
      expect(JSON.parse(readFileSync(join(folder, "decisions.jsonl"), "utf8")), mode).toMatchObject(
        {
          hits: [{ rule: "K3", mode: "shadow" }],
        },
      );
    }
  });

  it("lets a call it can't read through with no mode.json, and records it as P0", async () => {
    const folder = mkdtempSync(join(root, "guard-default-"));
    for (const dialect of DIALECTS) {
      for (const input of ["", "{not json"]) {
        expect
          .soft(passes(dialect, run(dialect, input, folder)), `${dialect}: ${input}`)
          .toBe(true);
      }
    }
    const unreadable = openSync("/dev/null", "w");
    const closed = spawnSync("node", [GUARD, "--dialect=claude"], {
      stdio: [unreadable, "pipe", "pipe"],
      env: env(folder),
      encoding: "utf8",
    });
    closeSync(unreadable);
    const reply = { code: closed.status ?? -1, stdout: closed.stdout, stderr: closed.stderr };
    expect(passes("claude", reply)).toBe(true);
    const open = await new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
      const child = spawn("node", [GUARD, "--dialect=codex"], { env: env(folder) });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (part: Buffer) => (stdout += part));
      child.stderr.on("data", (part: Buffer) => (stderr += part));
      child.on("close", (code) => {
        child.stdin.destroy();
        done({ code: code ?? -1, stdout, stderr });
      });
    });
    expect(passes("codex", open)).toBe(true);
    const lines = readFileSync(join(folder, "decisions.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { hits: unknown });
    expect(lines).toHaveLength(DIALECTS.length * 2 + 2);
    for (const line of lines) expect.soft(line.hits).toEqual([{ rule: "P0", mode: "shadow" }]);
  });

  it("refuses to run without a dialect it knows", () => {
    for (const args of [[], ["--dialect=cursor"], ["claude"]]) {
      const reply = run("claude", payload("claude", "ls"), enforcing, args);
      expect.soft(reply.code, args.join(" ")).toBe(2);
      expect.soft(reply.stderr).toContain("--dialect=claude|codex|antigravity");
    }
  });

  it("reads stdin as UTF-8 once: bytes that aren't UTF-8 are P0, and a split character stays whole", async () => {
    const send = (folder: string, chunks: Buffer[]) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
        const child = spawn("node", [GUARD, "--dialect=claude"], { env: env(folder) });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (part: Buffer) => (stdout += part));
        child.stderr.on("data", (part: Buffer) => (stderr += part));
        child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
        void (async () => {
          for (const chunk of chunks) {
            child.stdin.write(chunk);
            await new Promise((wait) => setTimeout(wait, 100));
          }
          child.stdin.end();
        })();
      });
    const [head, tail] = payload("claude", "echo '").split("'");
    const invalid = Buffer.concat([
      Buffer.from(`${head}`),
      Buffer.from([0xff, 0xfe]),
      Buffer.from(`${tail}`),
    ]);
    const stopped = await send(enforcing, [invalid]);
    expect(stopped.code).toBe(2);
    expect(stopped.stderr).toContain("agent-guard P0: ");

    const folder = mkdtempSync(join(root, "guard-utf8-"));
    const whole = Buffer.from(payload("claude", "echo café"));
    const split = whole.indexOf(0xa9);
    const read = await send(folder, [whole.subarray(0, split), whole.subarray(split)]);
    expect(passes("claude", read)).toBe(true);
    const [line] = readFileSync(join(folder, "decisions.jsonl"), "utf8").trim().split("\n");
    expect(JSON.parse(line ?? "{}").sha256).toBe(
      createHash("sha256").update("echo café").digest("hex"),
    );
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
    const caught = `KEY=short1 git push --force --repo=x origin feature # 'quoted words' ${"x".repeat(30)}`;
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
      shape: "KEY=… git push --force --repo=… origin feature # '' …",
    });
    expect(second).toMatchObject({ dialect: "antigravity", hits: [] });
    expect(second.shape).toBeUndefined();
    expect(log).not.toContain("quoted words");
    expect(log).not.toContain("short1");
    for (const file of ["decisions.jsonl", "heartbeat.codex", "heartbeat.antigravity"]) {
      expect.soft(statSync(join(folder, file)).mode & 0o777, file).toBe(0o600);
    }
  });

  it("leaves a heredoc's body and a here-string's text out of a caught call's shape", () => {
    const folder = join(root, "guard-heredoc");
    mkdirSync(folder);
    const caught = [
      "cat > ~/.aws/credentials <<'EOF'",
      "aws_access_key_id = AKIAFAKEFAKE0000",
      "password: hunter2",
      "EOF",
      "git push --force origin x <<< hunter3",
    ].join("\n");
    run("claude", payload("claude", caught), folder);
    const log = readFileSync(join(folder, "decisions.jsonl"), "utf8");
    expect(JSON.parse(log)).toMatchObject({
      hits: [
        { rule: "G2", mode: "shadow" },
        { rule: "S1", mode: "shadow" },
      ],
      shape: "cat > ~/.aws/credentials << …",
    });
    for (const secret of ["AKIAFAKE", "hunter2", "hunter3"]) expect(log).not.toContain(secret);
  });

  it.each([
    ["ANSI-C quoted here-string", "cat <<< $'sentinel one two'"],
    ["escaped quote between quoted words", "cat <<< 'it'\\''s sentinel one two'"],
    ["escaped spaces", "cat <<< sentinel\\ one\\ two"],
    ["substituted here-string", "cat <<< $(echo sentinel one two)"],
    ["ANSI-C quoted newline", "cat <<< $'sentinel\\nkey one two'"],
    ["concatenated here-string", "cat <<<'x'sentinel"],
    ["mixed delimiter before output redirection", 'cat <<E"OF" > out\nE\nsentinel\nEOF'],
    ["internal delimiter quotes", 'cat <<E"O"F\nE\nsentinel\nEOF'],
    ["leading delimiter quotes", "cat <<'E'OF\nE\nsentinel\nEOF"],
    ["delimiter escape", "cat <<E\\OF\nE\\OF\nsentinel\nEOF"],
    ["earlier quoted operator", "echo 'sentinel<<X'\ncat <<EOF\nX\nsentinel\nEOF"],
    ["earlier arithmetic shift", "n=$((1<<3))\ncat <<EOF\n3\nsentinel\nEOF"],
    ["continued operator", "cat <\\\n<EOF\nsentinel\nEOF"],
  ])("omits shell input text from the log for %s", (_form, input) => {
    const folder = mkdtempSync(join(root, "guard-redaction-"));
    const caught = `git push --force\n${input}`;
    run("codex", payload("codex", caught), folder);
    const log = readFileSync(join(folder, "decisions.jsonl"), "utf8");
    const decision = JSON.parse(log);
    expect(decision).toMatchObject({
      sha256: createHash("sha256").update(caught).digest("hex"),
      hits: expect.arrayContaining([{ rule: "G2", mode: "shadow" }]),
      shape: expect.stringContaining("git push --force"),
    });
    expect(decision.shape).not.toMatch(/sentinel| one| two|\\none/);
  });

  it("restricts existing audit files to the owner before writing to them", () => {
    const folder = mkdtempSync(join(root, "guard-private-"));
    const log = join(folder, "decisions.jsonl");
    writeFileSync(log, "previous entry\n");
    chmodSync(log, 0o664);
    for (const dialect of DIALECTS) {
      const heartbeat = join(folder, `heartbeat.${dialect}`);
      writeFileSync(heartbeat, "old\n");
      chmodSync(heartbeat, 0o664);
      expect(passes(dialect, run(dialect, payload(dialect, "true"), folder))).toBe(true);
      expect.soft(statSync(heartbeat).mode & 0o777, dialect).toBe(0o600);
      expect(readFileSync(heartbeat, "utf8")).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z\n$/);
    }
    expect(statSync(log).mode & 0o777).toBe(0o600);
    expect(readFileSync(log, "utf8").split("\n")).toHaveLength(DIALECTS.length + 2);
  });

  it("writes nothing before its folder exists", () => {
    const folder = join(root, "guard-not-installed");
    run("claude", payload("claude", "git push --force"), folder);
    expect(existsSync(folder)).toBe(false);
  });

  it("starts a new log past 5 MB", () => {
    const folder = join(root, "guard-full");
    mkdirSync(folder);
    const log = join(folder, "decisions.jsonl");
    writeFileSync(log, "x".repeat(5 * 1024 * 1024 + 1));
    chmodSync(log, 0o664);
    run("claude", payload("claude", "ls"), folder);
    expect(readFileSync(log, "utf8").split("\n")).toHaveLength(2);
    expect(statSync(log).mode & 0o777).toBe(0o600);
    expect(statSync(`${log}.1`).mode & 0o777).toBe(0o600);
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
