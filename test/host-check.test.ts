import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { checkHost } from "../src/tools/host-check";

const SERVER = "death-machine-server";
const INSTANCE_ID = "0f".repeat(32);
const SENTINEL = "<!-- end of SERVER.local.md -->";
const READ_DENIES = [
  "Read(~/.config/lcb-github/**)",
  "Read(~/.cache/lcb-github/**)",
  "Read(~/.claude/.credentials.json)",
  "Read(//proc/**/environ)",
  "Read(~/.ssh/t3-device-host)",
  "Read(~/.ssh/id_*)",
  "Read(~/.aws/**)",
  "Read(~/.config/localcardboard/anthropic-api-key)",
  "Read(~/.config/localcardboard/mem0.env)",
  "Read(~/.transitions-dev.json)",
  "Read(~/.gemini/antigravity-cli/mcp_oauth_tokens.json)",
  "Read(~/.t3/userdata/providers/antigravity/*/antigravity-acp/mcp_oauth_tokens.json)",
  "Read(~/.gemini/antigravity-cli/antigravity-oauth-token)",
  "Read(~/.codex/auth.json)",
  "Read(~/.mem0/*/api-key)",
  "Read(~/.claude/plugins/data/*/api-key)",
  "Read(~/.codex/plugins/data/*/api-key)",
  "Read(~/.t3/userdata/secrets/**)",
  "Read(./.env)",
];
const KEYS = [
  ".ssh/t3-device-host",
  ".config/localcardboard/anthropic-api-key",
  ".config/localcardboard/mem0.env",
  ".claude/plugins/data/mem0-mem0-plugins/api-key",
  ".codex/plugins/data/mem0-mem0-plugins/api-key",
  ".transitions-dev.json",
  ".codex/auth.json",
  ".claude/.credentials.json",
  ".claude.json",
  ".gemini/antigravity-cli/mcp_oauth_tokens.json",
  ".gemini/antigravity-cli/antigravity-oauth-token",
  ".t3/service.env",
  ".mem0/mem0-plugin/api-key",
  ".mem0/antigravity-plugin/api-key",
];
const POLICY = `Managed by Local Cardboard homelab (/etc/t3code/policy.json, fingerprint 1fb491265521).

Limits:
{
  "connect": false,
  "webhookTasks": false,
  "telemetry": false
}

The running server (pid 50150, started 2026-11-29T22:20:39.178Z) loaded this policy.
`;
const START = "[16:20:39.106] INFO (#598): Listening on http://127.0.0.1:3773";
const DROP = "[16:21:00.000] WARN (#12): Dropped telemetry batch";

let root: string;
let home: string;
let instance: string;

async function write(path: string, content: string, mode = 0o644): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  await chmod(path, mode);
}
const inHome = (path: string, content: string, mode?: number) =>
  write(join(home, path), content, mode);
const inInstance = (path: string, content: string, mode?: number) =>
  write(join(instance, path), content, mode);
const json = (value: unknown) => JSON.stringify(value, null, 2);

async function reply(call: string, output: string, status = 0): Promise<void> {
  await write(join(root, "replies", call), output);
  await write(join(root, "replies", `${call}.status`), String(status));
}

function codexPrompt(namespaces: string[], instructions = `rules\n${SENTINEL}`): string {
  const tools = namespaces.map((name) => `- ${name}: a server`).join("\n");
  return json([{ type: "message", content: [{ text: instructions }, { text: tools }] }]);
}

async function settings(change: (value: Record<string, unknown>) => void = () => {}) {
  const value: Record<string, unknown> = {
    subagentPromptCacheTtl: "5m",
    autoMemoryEnabled: false,
    permissions: { deny: [...READ_DENIES, "Bash(git push --force*)"] },
    deniedMcpServers: [{ serverName: "claude.ai Gmail" }, { serverName: "claude.ai Notion" }],
    enabledPlugins: { "t3-pstack@t3-pstack": true, "mem0@mem0-plugins": true },
  };
  change(value);
  await inHome(".claude/settings.json", json(value));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lcb-host-check-"));
  home = join(root, "home");
  instance = join(home, ".t3/userdata/providers/antigravity", INSTANCE_ID);
  const server = join(home, "localcardboard/SERVER.local.md");
  await mkdir(home, { mode: 0o750 });
  await inHome("localcardboard/SERVER.local.md", `# This server\n\nRules.\n${SENTINEL}\n`);
  await mkdir(join(home, ".codex"), { recursive: true });
  await mkdir(instance, { recursive: true });
  await mkdir(join(home, ".gemini"), { recursive: true });
  await symlink(server, join(home, ".codex/AGENTS.md"));
  await symlink(server, join(home, ".gemini/AGENTS.md"));
  await symlink(join(home, ".gemini/AGENTS.md"), join(instance, "AGENTS.md"));
  await inHome(".claude/CLAUDE.md", `# graphify\n- a skill\n\n# This server\n@${server}\n`);

  for (const key of KEYS) await inHome(key, "x", 0o600);
  await mkdir(join(home, ".t3/userdata/secrets"), { mode: 0o700 });
  await inInstance("antigravity-acp/antigravity-oauth-token", "x", 0o600);
  await inInstance("antigravity-acp/acp_token.json", "x", 0o600);
  await symlink(
    join(home, ".gemini/antigravity-cli/mcp_oauth_tokens.json"),
    join(instance, "antigravity-acp/mcp_oauth_tokens.json"),
  );

  await inInstance("antigravity-acp/log/acp-server-20261129_150000-999991.log", "I1129 ready\n");
  const swarmOff = json({ plugins: { swarm: { enabled: false } } });
  await inHome(".gemini/config/config.json", swarmOff, 0o600);
  await inInstance("config/config.json", swarmOff, 0o600);
  await settings();

  await inHome(
    ".claude/plugins/installed_plugins.json",
    json({
      plugins: {
        "t3-pstack@t3-pstack": [{ scope: "user", version: "2.8.1" }],
        "mem0@mem0-plugins": [{ scope: "user", version: "0.3.3" }],
      },
    }),
  );
  await mkdir(join(home, ".codex/plugins/cache/t3-pstack/t3-pstack/2.8.1"), { recursive: true });
  await mkdir(join(home, ".codex/plugins/cache/mem0-plugins/mem0/0.3.3"), { recursive: true });
  await inInstance(
    "config/plugins/t3-pstack/.antigravity-plugin/plugin.json",
    json({ name: "t3-pstack", version: "2.8.1" }),
  );
  await inInstance("config/plugins/mem0/plugin.json", json({ name: "mem0" }));
  await inInstance("config/plugins/mem0/plugin-build.json", json({ id: "mem0", version: "0.3.3" }));

  await inHome(
    ".gemini/config/skills/graphify/SKILL.md",
    "---\ndisable-model-invocation: true\nname: graphify\n---\n\n# /graphify\n",
  );
  await inHome(".t3/userdata/logs/boot-service.log", `${START}\nT3 Code server is ready.\n`);
  await inHome(
    ".codex/config.toml",
    '[plugins."mem0@mem0-plugins"]\nenabled = true\n\n[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n',
  );
  const servers = json({ mcpServers: { linear: { serverUrl: "https://mcp.linear.app/mcp" } } });
  await inHome(".gemini/config/mcp_config.json", servers);
  await inInstance("config/mcp_config.json", servers, 0o600);
  await mkdir(join(home, ".gemini/antigravity-cli/mcp/linear"), { recursive: true });
  await mkdir(join(instance, "antigravity-acp/mcp/linear"), { recursive: true });

  for (const command of ["t3", "codex", "agy", "claude"]) {
    await write(
      join(root, "bin", command),
      [
        "#!/bin/sh",
        'reply="$REPLIES/$(basename "$0") $1 $2"',
        'cat "$reply" 2>/dev/null',
        'exit "$(cat "$reply.status" 2>/dev/null || echo 0)"',
      ].join("\n"),
      0o755,
    );
  }
  await reply("t3 policy show", POLICY);
  await reply(
    "codex mcp list",
    "Name  Command\nknip  npx\nmem0  python3\n\nName  Url\nlinear  https://mcp.linear.app/mcp\n",
  );
  await reply(
    "codex --no-daemon debug",
    codexPrompt(["mcp__context7", "mcp__linear", "mcp__mem0"]),
  );
  await reply(
    "agy plugin validate",
    json({ name: "a-plugin", findings: [{ severity: "warning" }] }),
  );
  await reply("agy plugin list", json([{ name: "mem0", enabled: true }]));
  await reply("agy mcp list", "NAME    TYPE  STATUS\nlinear  http  enabled\n");
  await reply(
    "claude mcp list",
    "Checking MCP server health…\n\nplugin:mem0:mem0: python3 mcp_server.py - ✔ Connected\nlinear-server: https://mcp.linear.app/mcp (HTTP) - ✔ Connected\n",
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function check({ live = false } = {}) {
  return checkHost({
    home,
    hostname: SERVER,
    live,
    env: {
      ...process.env,
      PATH: `${join(root, "bin")}:/usr/bin:/bin`,
      REPLIES: join(root, "replies"),
    },
  });
}

async function findings(options?: { live?: boolean }) {
  const { lines, failed } = await check(options);
  const parsed = lines.flatMap((line) => {
    const [, verdict, id, text] = /^(ok|warn|FAIL)\s+(H\d+)\s+(.*)$/.exec(line) ?? [];
    return verdict && id && text ? [{ verdict, id, text }] : [];
  });
  return { failed, all: parsed, problems: parsed.filter(({ verdict }) => verdict !== "ok") };
}

describe("host:check", () => {
  it("passes a home set up as this server is, and runs every check", async () => {
    const { failed, all, problems } = await findings();
    expect(problems).toEqual([]);
    expect(failed).toBe(false);
    expect([...new Set(all.map(({ id }) => id))]).toEqual([
      "H1",
      "H2",
      "H3",
      "H4",
      "H5",
      "H6",
      "H7",
      "H8",
      "H9",
      "H12",
      "H14",
    ]);
  });

  it("passes the live listings of a healthy home", async () => {
    const { failed, problems, all } = await findings({ live: true });
    expect(problems).toEqual([]);
    expect(failed).toBe(false);
    expect(
      all.filter(({ text }) => /^(Codex's first prompt|\w+ mcp list shows)/.test(text)),
    ).toHaveLength(4);
  });

  it("checks nothing anywhere but this server, and passes", async () => {
    const result = await checkHost({
      home: join(root, "no-such-home"),
      hostname: "elsewhere",
      live: true,
      env: process.env,
    });
    expect(result).toEqual({
      lines: ["host:check: not this server, so nothing to check"],
      failed: false,
    });
  });

  it("fails SERVER.local.md without its sentinel, and over 20,000 B, and warns over 16,000 B", async () => {
    await inHome("localcardboard/SERVER.local.md", "# This server\n\nRules, cut off here.\n");
    expect((await findings()).problems).toMatchObject([
      { verdict: "FAIL", id: "H1", text: expect.stringContaining("does not end with") },
    ]);

    await inHome("localcardboard/SERVER.local.md", `${"r".repeat(16_500)}\n${SENTINEL}\n`);
    expect((await findings()).problems).toMatchObject([{ verdict: "warn", id: "H1" }]);
    await inHome("localcardboard/SERVER.local.md", `${"r".repeat(20_000)}\n${SENTINEL}\n`);
    const { failed, problems } = await findings();
    expect(problems).toMatchObject([{ verdict: "FAIL", id: "H1" }]);
    expect(failed).toBe(true);
  });

  it("fails an agent's instruction link that leads elsewhere, and CLAUDE.md without the import", async () => {
    await rm(join(home, ".codex/AGENTS.md"));
    await inHome(".codex/AGENTS.md", "a copy that drifts\n");
    await inHome(".claude/CLAUDE.md", "# graphify\n- a skill\n");
    expect((await findings()).problems).toMatchObject([
      { verdict: "FAIL", id: "H2", text: "~/.codex/AGENTS.md does not lead to SERVER.local.md" },
      { verdict: "FAIL", id: "H2", text: expect.stringContaining("CLAUDE.md") },
    ]);
  });

  it("fails a key others can read and a home they can enter, and warns on a missing key", async () => {
    await chmod(join(home, ".mem0/antigravity-plugin/api-key"), 0o640);
    await chmod(join(instance, "antigravity-acp/acp_token.json"), 0o604);
    await rm(join(home, ".codex/auth.json"));
    await chmod(home, 0o755);
    expect((await findings()).problems).toMatchObject([
      { verdict: "warn", id: "H3", text: "~/.codex/auth.json is missing" },
      {
        verdict: "FAIL",
        id: "H3",
        text: expect.stringMatching(/^~\/\.mem0\/antigravity-plugin\/api-key is 640/),
      },
      {
        verdict: "FAIL",
        id: "H3",
        text: expect.stringMatching(/0f0f0f0f…\/antigravity-acp\/acp_token\.json is 604/),
      },
      { verdict: "FAIL", id: "H3", text: expect.stringMatching(/^~ is 755/) },
    ]);
  });

  describe("reads the newest finished Antigravity log by the time in its name", () => {
    const cut =
      "E1129 rules.go:595] Global rule truncated from 24622 characters to 23945 characters\n";

    it("so a long session's older log, written last, doesn't count", async () => {
      await inInstance("antigravity-acp/log/acp-server-20261128_090000-999990.log", cut);
      expect((await findings()).problems).toEqual([]);
    });

    it("and fails when that log cut a rule", async () => {
      await inInstance("antigravity-acp/log/acp-server-20261129_160000-999992.log", cut);
      expect((await findings()).problems).toMatchObject([
        { verdict: "FAIL", id: "H4", text: expect.stringContaining("acp-server-20261129_160000") },
      ]);
    });

    it("skipping the log of a server still running", async () => {
      const server = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)", "acp", "--gemini-dir", instance],
        { stdio: "ignore" },
      );
      onTestFinished(() => {
        server.kill();
      });
      await once(server, "spawn");
      await inInstance(`antigravity-acp/log/acp-server-20261129_170000-${server.pid}.log`, cut);
      const { all, problems } = await findings();
      expect(problems).toEqual([]);
      expect(all.find(({ id }) => id === "H4")?.text).toContain("acp-server-20261129_150000");
    });
  });

  it("fails an Antigravity config that leaves the swarm plugin on", async () => {
    await inInstance("config/config.json", json({ plugins: { swarm: { enabled: true } } }));
    expect((await findings()).problems).toMatchObject([
      { verdict: "FAIL", id: "H5", text: expect.stringContaining("0f0f0f0f…/config/config.json") },
    ]);
  });

  it("fails Claude's settings without a narrow deny or with a broad one back", async () => {
    await settings((value) => {
      value.permissions = {
        deny: [
          ...READ_DENIES.filter((rule) => rule !== "Read(~/.mem0/*/api-key)"),
          "Read(./.env.*)",
        ],
      };
    });
    expect((await findings()).problems).toMatchObject([
      { verdict: "FAIL", id: "H6", text: expect.stringContaining("Read(~/.mem0/*/api-key)") },
      { verdict: "FAIL", id: "H6", text: expect.stringContaining("Read(./.env.*)") },
    ]);
  });

  it("fails plugin versions that differ, and a plugin agy can't validate", async () => {
    await rm(join(home, ".codex/plugins/cache/t3-pstack/t3-pstack/2.8.1"), { recursive: true });
    await mkdir(join(home, ".codex/plugins/cache/t3-pstack/t3-pstack/2.8.0"));
    await reply("agy plugin validate", json({ findings: [{ severity: "error" }] }), 1);
    expect((await findings()).problems).toMatchObject([
      {
        verdict: "FAIL",
        id: "H7",
        text: "t3-pstack versions differ: Claude 2.8.1, Codex 2.8.0, Antigravity 2.8.1",
      },
      { verdict: "FAIL", id: "H7", text: expect.stringContaining("mem0") },
      { verdict: "FAIL", id: "H7", text: expect.stringContaining("t3-pstack") },
    ]);
  });

  it("fails a graphify skill any model may start", async () => {
    await inHome(".gemini/config/skills/graphify/SKILL.md", "---\nname: graphify\n---\n");
    expect((await findings()).problems).toMatchObject([{ verdict: "FAIL", id: "H8" }]);
  });

  it("warns on an index.lock line in T3's log", async () => {
    await inHome(
      ".t3/userdata/logs/boot-service.log",
      `${START}\nfatal: Unable to create '.git/index.lock'\n`,
    );
    expect((await findings()).problems).toMatchObject([{ verdict: "warn", id: "H9" }]);
  });

  it("counts dropped telemetry only since T3 last started", async () => {
    await inHome(".t3/userdata/logs/boot-service.log", `${DROP}\n${START}\nready\n`);
    expect((await findings()).problems).toEqual([]);

    await inHome(".t3/userdata/logs/boot-service.log", `${START}\n${DROP}\n`);
    expect((await findings()).problems).toMatchObject([
      {
        verdict: "FAIL",
        id: "H12",
        text: expect.stringContaining('1 "Dropped telemetry batch" lines'),
      },
    ]);
  });

  it("fails when t3 policy show fails or shows no loaded policy", async () => {
    await reply("t3 policy show", "", 1);
    expect((await findings()).problems).toMatchObject([{ verdict: "FAIL", id: "H12" }]);
    await reply("t3 policy show", POLICY.replace('"telemetry": false', '"telemetry": true'));
    expect((await findings()).problems).toMatchObject([{ verdict: "FAIL", id: "H12" }]);
  });

  describe("fails a Notion MCP server", () => {
    it.each([
      ["a table", '[mcp_servers.notion]\nurl = "https://mcp.notion.com/mcp"\n'],
      ["a quoted table", '[mcp_servers."notion"]\nurl = "https://mcp.notion.com/mcp"\n'],
      ["a dotted key", 'mcp_servers.notion.url = "https://mcp.notion.com/mcp"\n'],
    ])("in Codex's config.toml as %s", async (_, server) => {
      await inHome(
        ".codex/config.toml",
        `${server}\n[plugins."mem0@mem0-plugins"]\nenabled = true\n`,
      );
      expect((await findings()).problems).toMatchObject([
        { verdict: "FAIL", id: "H14", text: "~/.codex/config.toml configures a Notion MCP server" },
      ]);
    });

    it("in an Antigravity config or cache", async () => {
      await inInstance(
        "config/mcp_config.json",
        json({ mcpServers: { notion: { serverUrl: "x" } } }),
      );
      await mkdir(join(home, ".gemini/antigravity-cli/mcp/notion"));
      expect((await findings()).problems).toMatchObject([
        {
          verdict: "FAIL",
          id: "H14",
          text: expect.stringContaining("0f0f0f0f…/config/mcp_config.json"),
        },
        {
          verdict: "FAIL",
          id: "H14",
          text: "~/.gemini/antigravity-cli/mcp still holds a cached Notion server",
        },
      ]);
    });

    it("in a listing, and fails a listing that fails or shows nothing rather than passing its silence", async () => {
      const listed = "Name  Url\nlinear  x\nmem0  y\n";
      for (const [output, status] of [
        [`${listed}notion  https://mcp.notion.com/mcp\n`, 0],
        [listed, 1],
        ["", 0],
      ] as const) {
        await reply("codex mcp list", output, status);
        expect((await findings()).problems).toMatchObject([
          { verdict: "FAIL", id: "H14", text: expect.stringContaining("codex mcp list") },
        ]);
      }
    });
  });

  it.each([
    [".codex/config.toml", 'token = "sekrit-value\n'],
    [".claude/settings.json", '{"token": sekrit-value'],
  ])("names %s when it doesn't parse, without quoting what it holds", async (file, body) => {
    await inHome(file, body);
    const { lines, failed } = await check();
    expect(lines.join("\n")).not.toContain("sekrit");
    expect(lines).toContainEqual(expect.stringMatching(`^FAIL .*~/${file} does not parse$`));
    expect(failed).toBe(true);
  });

  it("fails Mem0 off in Claude, Codex or Antigravity", async () => {
    await settings((value) => {
      value.enabledPlugins = { "mem0@mem0-plugins": false };
    });
    await inHome(".codex/config.toml", '[plugins."mem0@mem0-plugins"]\nenabled = false\n');
    await rm(join(instance, "config/plugins/mem0/plugin.json"));
    expect((await findings()).problems.map(({ id, text }) => [id, text])).toEqual([
      ["H14", "Claude does not have the mem0 plugin installed and on"],
      ["H14", "~/.codex/config.toml does not turn the mem0 plugin on"],
      ["H14", expect.stringContaining("0f0f0f0f… does not load the mem0 plugin")],
    ]);
  });

  describe("live", () => {
    it("fails a claude mcp list that shows Notion, or that fails with nothing to show", async () => {
      await reply(
        "claude mcp list",
        "plugin:mem0:mem0: x - ✔ Connected\nlinear-server: y - ✔ Connected\nnotion: z - ✔ Connected\n",
      );
      expect((await findings({ live: true })).problems).toMatchObject([
        { verdict: "FAIL", id: "H14", text: expect.stringContaining("claude mcp list") },
      ]);
      await reply("claude mcp list", "", 1);
      expect((await findings({ live: true })).problems).toMatchObject([
        { verdict: "FAIL", id: "H14", text: expect.stringContaining("claude mcp list") },
      ]);
    });

    it("fails a Codex prompt with a Notion namespace, and one that cuts SERVER.local.md", async () => {
      await reply(
        "codex --no-daemon debug",
        codexPrompt(["mcp__linear", "mcp__mem0", "mcp__codex_apps__notion"], "rules, cut off"),
      );
      expect((await findings({ live: true })).problems).toMatchObject([
        { verdict: "FAIL", id: "H2", text: expect.stringContaining("sentinel") },
        { verdict: "FAIL", id: "H14", text: expect.stringContaining("Codex's first prompt") },
      ]);
    });
  });
});
