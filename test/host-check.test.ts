import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { install, pathsFor } from "../src/tools/agent-guard-install";
import { checkHost } from "../src/tools/host-check";
import { runCommand } from "../src/tools/host-files";
import { commit, guardRepo } from "./agent-guard-repo";

const SERVER = "death-machine-server";
const INSTANCE_ID = "0f".repeat(32);
const SENTINEL = "<!-- end of SERVER.local.md -->";
const W6_READ_DENIES = [
  "Read(~/.codex/.credentials.json)",
  "Read(~/.t3/userdata/providers/antigravity/*/antigravity-acp/antigravity-oauth-token)",
  "Read(~/.t3/userdata/providers/antigravity/*/antigravity-acp/acp_token.json)",
];
const PERIMETER_READ_DENIES = [
  "Read(~/.t3/userdata/settings.json)",
  "Read(~/.config/antigravity/**)",
  "Read(~/.claude/backups/**)",
  "Read(~/.claude/.claude.json)",
];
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
  ...W6_READ_DENIES,
  ...PERIMETER_READ_DENIES,
];
const KEYS = [
  ".ssh/t3-device-host",
  ".config/localcardboard/anthropic-api-key",
  ".config/localcardboard/mem0.env",
  ".claude/plugins/data/mem0-mem0-plugins/api-key",
  ".codex/plugins/data/mem0-mem0-plugins/api-key",
  ".transitions-dev.json",
  ".codex/auth.json",
  ".codex/.credentials.json",
  ".claude/.credentials.json",
  ".claude.json",
  ".gemini/antigravity-cli/mcp_oauth_tokens.json",
  ".gemini/antigravity-cli/antigravity-oauth-token",
  ".t3/service.env",
  ".mem0/mem0-plugin/api-key",
  ".mem0/antigravity-plugin/api-key",
];
const STARTED = "2026-11-29T22:20:39.178Z";
const POLICY = `Managed by Local Cardboard homelab (/etc/t3code/policy.json, fingerprint 1fb491265521).

No managed settings.

Limits:
{
  "connect": false,
  "webhookTasks": false,
  "telemetry": false,
  "providers": {
    "allowedDrivers": [
      "claudeAgent",
      "codex",
      "antigravity"
    ]
  }
}

The running server (pid 50150, started ${STARTED}) loaded this policy.
`;
const clock = (seconds: number) =>
  new Date(Date.parse(STARTED) + seconds * 1000).toTimeString().slice(0, 8);
const START = `[${clock(0)}.106] INFO (#598): Listening on http://127.0.0.1:3773`;
const DROP = `[${clock(21)}.000] WARN (#12): Dropped telemetry batch`;
const BOOT_LOG = ".t3/userdata/logs/boot-service.log";
const NOTION_APP = "asdk_app_69c18c28f1188191bf5b8445c4ab0a2e";
const NOTION_APP_OFF = `[apps.${NOTION_APP}]\nenabled = false\n`;
const CODEX_TOML = `[plugins."t3-pstack@t3-pstack"]
enabled = true

[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"

${NOTION_APP_OFF}
[[skills.config]]
name = "notion:notion-setup"
enabled = false

[[skills.config]]
name = "notion:notion-meeting-prep"
enabled = false
`;
const CODEX_LIST = `Name  Command  Args  Env  Cwd  Status   Auth
knip  npx      -     -    -    enabled  Unsupported

Name    Url                         Bearer Token Env Var  Status   Auth
linear  https://mcp.linear.app/mcp  -                     enabled  OAuth
`;
const SERVER_NAMES = ["context7", "knip", "linear", "paper", "transitions-ui"];
const SERVERS = Object.fromEntries(
  SERVER_NAMES.map((name) => [name, { serverUrl: `https://${name}.example/mcp` }]),
);
const AGY_MCP_LIST = `NAME            TYPE   STATUS   COMMAND/URL
context7        http   enabled  https://context7.example/mcp
knip            stdio  enabled  npx -y @knip/mcp
linear          http   enabled  https://linear.example/mcp
paper           http   enabled  https://paper.example/mcp
transitions-ui  http   enabled  https://transitions-ui.example/mcp
`;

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
// agy's ACP server, as far as H15's probe talks to it. The reply file says whether initialize
// advertises web MCP servers (http) and whether session/new connects to the one it is handed.
const FAKE_ACP = `import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const read = (name) => {
  try {
    return readFileSync(\`\${process.env.REPLIES}/\${name}\`, "utf8");
  } catch {
    return "";
  }
};
const status = Number(read("agy acp.status") || 0);
if (status !== 0) process.exit(status);
const { http = false, connects = false } = JSON.parse(read("agy acp") || "{}");
const send = (message) =>
  process.stdout.write(\`\${JSON.stringify({ jsonrpc: "2.0", ...message })}\\n\`);
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize")
    send({ id, result: { protocolVersion: 1, agentCapabilities: http ? { mcpCapabilities: { http } } : {} } });
  if (method === "authenticate") send({ id, result: {} });
  if (method === "session/new") {
    if (connects)
      await fetch(params.mcpServers[0].url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
    send({ id, result: { sessionId: "probe" } });
    if (!connects) process.exit(0);
  }
}
`;
const agyAcp = (http: boolean, connects: boolean) => reply("agy acp", json({ http, connects }));

const codexCache = (plugin: string, version: string) =>
  inHome(
    `.codex/plugins/cache/${plugin}/${version}/.codex-plugin/plugin.json`,
    json({ name: plugin, version }),
  );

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
    enabledPlugins: { "t3-pstack@t3-pstack": true },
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
  await inHome(".claude/CLAUDE.md", `# This server\n@${server}\n`);

  for (const key of KEYS) await inHome(key, "x", 0o600);
  await mkdir(join(home, ".t3/userdata/secrets"), { mode: 0o700 });
  await chmod(join(home, ".t3/userdata"), 0o700);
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
  await inHome(".gemini/config/plugins/mobbin/plugin.json", json({ name: "mobbin" }));
  await inInstance("config/plugins/mobbin/plugin.json", json({ name: "mobbin" }));
  await settings();

  await inHome(
    ".claude/plugins/installed_plugins.json",
    json({
      plugins: {
        "t3-pstack@t3-pstack": [{ scope: "user", version: "2.8.1" }],
      },
    }),
  );
  await codexCache("t3-pstack/t3-pstack", "2.8.1");
  const notion = ".codex/plugins/cache/openai-curated-remote/notion";
  await inHome(`${notion}/.codex-remote-plugin-install.json`, "{}");
  await inHome(`${notion}/3.0.9/.app.json`, json({ apps: { notion: { id: NOTION_APP } } }));
  await inHome(`${notion}/3.0.9/skills/notion-setup/SKILL.md`, "---\nname: notion-setup\n---\n");
  await inHome(
    `${notion}/3.0.9/skills/notion-meeting-prep/SKILL.md`,
    "---\nname: notion-meeting-prep\n---\n",
  );
  await inInstance(
    "config/plugins/t3-pstack/.antigravity-plugin/plugin.json",
    json({ name: "t3-pstack", version: "2.8.1" }),
  );

  await inHome(BOOT_LOG, `${START}\nT3 Code server is ready.\n`);
  await inHome(".codex/config.toml", CODEX_TOML);
  await inHome(".gemini/config/mcp_config.json", json({ mcpServers: SERVERS }));
  await inInstance("config/mcp_config.json", json({ mcpServers: SERVERS }), 0o600);
  await mkdir(join(home, ".gemini/antigravity-cli/mcp/linear"), { recursive: true });
  await mkdir(join(instance, "antigravity-acp/mcp/linear"), { recursive: true });

  await write(join(root, "fake-acp.mjs"), FAKE_ACP);
  for (const command of ["t3", "codex", "agy", "claude"]) {
    await write(
      join(root, "bin", command),
      [
        "#!/bin/sh",
        ...(command === "agy"
          ? [`[ "$1" = acp ] && exec "${process.execPath}" "${join(root, "fake-acp.mjs")}"`]
          : []),
        'reply="$REPLIES/$(basename "$0") $1 $2"',
        'cat "$reply" 2>/dev/null',
        'exit "$(cat "$reply.status" 2>/dev/null || echo 0)"',
      ].join("\n"),
      0o755,
    );
  }
  await reply("t3 policy show", POLICY);
  await agyAcp(false, true);
  await reply("codex mcp list", CODEX_LIST);
  await reply("codex --no-daemon debug", codexPrompt(["mcp__context7", "mcp__linear"]));
  await reply(
    "agy plugin validate",
    json({ name: "a-plugin", findings: [{ severity: "warning" }] }),
  );
  await reply("agy plugin list", json([{ name: "mobbin", enabled: true }]));
  await reply("agy mcp list", AGY_MCP_LIST);
  using db = new DatabaseSync(join(home, ".t3/userdata/statev2.sqlite"));
  db.exec(`
    CREATE TABLE orchestration_v2_projection_provider_turns (run_attempt_id TEXT, started_at TEXT, completed_at TEXT);
    CREATE TABLE orchestration_v2_projection_run_attempts (attempt_id TEXT, provider TEXT);
  `);
  await reply(
    "claude mcp list",
    "Checking MCP server health…\n\nlinear-server: https://mcp.linear.app/mcp (HTTP) - ✔ Connected\n",
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const environment = () => ({
  ...process.env,
  PATH: `${join(root, "bin")}:/usr/bin:/bin`,
  REPLIES: join(root, "replies"),
});

async function check({ live = false, repo }: { live?: boolean; repo?: string } = {}) {
  return checkHost({ home, hostname: SERVER, live, env: environment(), repo });
}

const NOT_INSTALLED = "no release is installed: run npm run guard:install";
const NO_INVENTORY = "no agent inventory at ~/.agents/inventory.toml";

async function findings(options?: { live?: boolean; repo?: string }) {
  const { lines, failed } = await check(options);
  const parsed = lines.flatMap((line) => {
    const [, verdict, id, text] = /^(ok|warn|FAIL)\s+(H\d+)\s+(.*)$/.exec(line) ?? [];
    return verdict && id && text ? [{ verdict, id, text }] : [];
  });
  // The fixture has no release installed and, outside H15's own tests, no agent inventory.
  const notInstalled = ({ verdict, id, text }: (typeof parsed)[number]) =>
    (verdict === "warn" && id === "H10" && text === NOT_INSTALLED) ||
    (verdict === "FAIL" && id === "H15" && text.startsWith(NO_INVENTORY));
  const problems = parsed.filter((one) => one.verdict !== "ok" && !notInstalled(one));
  const noInventory = parsed.some((one) => one.id === "H15" && one.text.startsWith(NO_INVENTORY));
  return {
    failed: noInventory ? problems.some((one) => one.verdict === "FAIL") : failed,
    all: parsed,
    problems,
  };
}

const fails = (id: string, text: string) => ({
  verdict: "FAIL",
  id,
  text: expect.stringContaining(text),
});

// The fixture's layout, written as an inventory: Antigravity keeps its five servers, and
// Codex's own Linear goes, since the inventory doesn't give it to Codex.
const INVENTORY = [
  "version = 1",
  ...SERVER_NAMES.flatMap((name) => [
    `[mcp.${name}]`,
    `url = "https://${name}.example/mcp"`,
    'sign_in = "oauth"',
    'antigravity = "own"',
  ]),
  '[plugins.t3-pstack]\nclaude = "t3-pstack@t3-pstack"\ncodex = "t3-pstack@t3-pstack"\nantigravity = "t3-pstack"\nwhy = "test"',
  '[plugins.mobbin]\nantigravity = "mobbin"\nwhy = "test"',
  '[marketplaces]\nclaude = ["t3-pstack"]\ncodex = ["t3-pstack"]',
  '[codex-apps]\non = true\nwhy = "test"',
].join("\n");

/** Writes the agent inventory and makes the fixture's agents match it. */
async function withInventory() {
  await inHome(".agents/inventory.toml", INVENTORY);
  await inHome(".claude.json", "{}", 0o600);
  await mkdir(join(home, ".gemini/config/skills"), { recursive: true });
  await symlink(join(home, ".gemini/config/skills"), join(instance, "config/skills"));
  await rm(join(instance, "config/mcp_config.json"));
  await symlink(
    join(home, ".gemini/config/mcp_config.json"),
    join(instance, "config/mcp_config.json"),
  );
  await inHome(
    ".codex/config.toml",
    CODEX_TOML.replace('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n', ""),
  );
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
      "H9",
      "H10",
      "H11",
      "H12",
      "H14",
      "H15",
    ]);
    expect(all.filter(({ id }) => id === "H10" || id === "H11")).toEqual([
      { verdict: "warn", id: "H10", text: NOT_INSTALLED },
      {
        verdict: "ok",
        id: "H11",
        text: "no provider ran a turn in T3 in the last 24 h",
      },
    ]);
  });

  describe("H15, the agent inventory", () => {
    const h15 = async () => (await findings()).all.filter(({ id }) => id === "H15");

    beforeEach(withInventory);

    describe("H15 reads the disabled field in Antigravity's shared mcp_config.json", () => {
      const file = ".gemini/config";
      const writeConfig = (body: string) => inHome(".gemini/config/mcp_config.json", body);
      it.each([
        ["omitted", undefined, false],
        ["false", false, false],
        ["true", true, true],
        ['"true"', "true", true],
        ['"false"', "false", true],
        ["1", 1, true],
        ["null", null, true],
        ["object", {}, true],
        ["array", [], true],
      ])("handles disabled %s", async (_, disabled, shouldFail) => {
        await writeConfig(
          json({ mcpServers: { ...SERVERS, paper: { ...SERVERS.paper, disabled } } }),
        );
        const { failed, problems } = await findings();
        expect(problems).toEqual(shouldFail ? [fails("H15", `${file}/mcp_config.json gets`)] : []);
        expect(failed).toBe(shouldFail);
      });

      it.each([
        ["Disabled", true],
        ["DISABLED", true],
        ["Disabled", false],
      ])("handles %s: %s", async (key, disabled) => {
        await writeConfig(
          json({ mcpServers: { ...SERVERS, paper: { ...SERVERS.paper, [key]: disabled } } }),
        );
        expect((await findings()).problems).toEqual(
          disabled ? [fails("H15", `${file}/mcp_config.json gets`)] : [],
        );
      });
    });

    it("fails a T3 instance that holds its own mcp_config.json instead of the link", async () => {
      await rm(join(instance, "config/mcp_config.json"));
      await inInstance("config/mcp_config.json", json({ mcpServers: SERVERS }), 0o600);
      expect((await findings()).problems).toEqual([
        fails(
          "H15",
          `${INSTANCE_ID}/config/mcp_config.json to ${home}/.gemini/config/mcp_config.json`,
        ),
      ]);
    });

    it("passes when the agents match the inventory", async () => {
      expect(await h15()).toEqual([
        {
          verdict: "ok",
          id: "H15",
          text: "the agents' skills, plugins and MCP servers match ~/.agents/inventory.toml",
        },
      ]);
    });

    it("fails a home with no inventory, since then nothing checks the agents", async () => {
      await rm(join(home, ".agents/inventory.toml"));
      const { lines, failed } = await check();
      expect(lines).toContainEqual(expect.stringMatching(/^FAIL\s+H15\s+no agent inventory/));
      expect(failed).toBe(true);
    });

    it("refuses a config that leads to a key file, and quotes no file that doesn't parse", async () => {
      await inHome(".config/localcardboard/anthropic-api-key", "sk-ant-SECRET-KEY", 0o600);
      await rm(join(home, ".codex/config.toml"));
      await symlink(
        join(home, ".config/localcardboard/anthropic-api-key"),
        join(home, ".codex/config.toml"),
      );
      const linked = (await check()).lines.join("\n");
      expect(linked).toMatch(
        /FAIL\s+H15\s+could not run: .*config\.toml leads to a key or token file/,
      );
      expect(linked).not.toContain("SECRET");

      await rm(join(home, ".codex/config.toml"));
      await inHome(".codex/config.toml", 'token = "SECRET-VALUE\n');
      const broken = (await check()).lines.join("\n");
      expect(broken).toMatch(/H15\s+could not run: .*config\.toml isn't valid TOML \(line 1\)/);
      expect(broken).not.toContain("SECRET");
    });

    it("fails on a skill, a server and a plugin the inventory doesn't list", async () => {
      await inHome(".claude/skills/stray/SKILL.md", "---\nname: stray\n---\n");
      await inHome(
        ".codex/config.toml",
        `${CODEX_TOML}\n[plugins."extra@market"]\nenabled = true\n`,
      );
      expect(await h15()).toEqual([
        fails(
          "H15",
          "differences from ~/.agents/inventory.toml (npm run agents:plan lists them): Codex: remove plugin extra@market; Codex: remove its own linear",
        ),
        fails(
          "H15",
          "agent inventory: " +
            join(home, ".claude/skills/stray") +
            " is a skill the inventory doesn't list",
        ),
      ]);
    });
  });

  it("passes the live listings of a healthy home", async () => {
    const { failed, problems, all } = await findings({ live: true });
    expect(problems).toEqual([]);
    expect(failed).toBe(false);
    expect(
      all.filter(({ text }) => /^(Codex's first prompt|\w+ mcp list (run in ~ )?shows)/.test(text)),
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

  describe("from the command line", () => {
    const command = (...args: string[]) =>
      spawnSync(process.execPath, ["--import", "tsx", "src/tools/host-check.ts", ...args], {
        env: { ...environment(), HOME: home },
        encoding: "utf8",
      });

    it("refuses an argument it doesn't take with exit 2", () => {
      const refused = command("--quick");
      expect(refused.stderr).toContain("Usage: npm run host:check [-- --live]");
      expect(refused.status).toBe(2);
    });

    it.runIf(hostname() === SERVER)("exits 0 when every check passes and 1 on a FAIL", async () => {
      await withInventory();
      expect(command().status).toBe(0);
      await inHome("localcardboard/SERVER.local.md", "# This server\n\ncut off\n");
      const failing = command();
      expect(failing.stdout).toContain("FAIL  H1");
      expect(failing.status).toBe(1);
    });

    it.skipIf(hostname() === SERVER)("prints not this server and exits 0 elsewhere", () => {
      const elsewhere = command("--live");
      expect(elsewhere.stdout).toBe("host:check: not this server, so nothing to check\n");
      expect(elsewhere.status).toBe(0);
    });
  });

  it("fails SERVER.local.md without its sentinel, and over 20,000 B, and warns over 16,000 B", async () => {
    await inHome("localcardboard/SERVER.local.md", "# This server\n\nRules, cut off here.\n");
    expect((await findings()).problems).toMatchObject([fails("H1", "does not end with")]);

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
      fails("H2", "CLAUDE.md"),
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

  it("fails agy's plugin secrets, a copy of ~/.claude.json and T3's settings folder others can read", async () => {
    await inHome(".config/antigravity/plugin-secrets.json", "x", 0o644);
    await inHome(".config/antigravity/credential-user-scope", "x", 0o600);
    await inHome(".claude/backups/.claude.json.backup.1764800000000", "x", 0o644);
    await inHome(".claude/.claude.json", "x", 0o600);
    await chmod(join(home, ".t3/userdata"), 0o755);
    expect((await findings()).problems).toMatchObject([
      fails("H3", "~/.config/antigravity/plugin-secrets.json is 644"),
      fails("H3", "~/.claude/backups/.claude.json.backup.1764800000000 is 644"),
      fails("H3", "~/.t3/userdata is 755"),
    ]);
  });

  it("fails a home its group can write in", async () => {
    await chmod(home, 0o770);
    expect((await findings()).problems).toMatchObject([
      { verdict: "FAIL", id: "H3", text: expect.stringMatching(/^~ is 770/) },
    ]);
  });

  it.each([".codex/auth.json", ".ssh/id_ed25519"])(
    "refuses to read a config that has become a link to %s",
    async (key) => {
      await inHome(key, "sekrit", 0o000);
      await rm(join(home, ".claude/settings.json"));
      await symlink(join(home, key), join(home, ".claude/settings.json"));
      const { lines, failed } = await check();
      const refused = "could not run: ~/.claude/settings.json leads to a key or token file";
      expect(lines.filter((line) => line.includes(refused))).toEqual([
        expect.stringMatching(/^FAIL\s+H6\s/),
        expect.stringMatching(/^FAIL\s+H7\s/),
        expect.stringMatching(/^FAIL\s+H14\s/),
      ]);
      expect(lines.join("\n")).not.toMatch(/sekrit|EACCES/);
      expect(failed).toBe(true);
    },
  );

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
        fails("H4", "acp-server-20261129_160000"),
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

    it("and fails, not passes, when that log goes away before it is read", async () => {
      await symlink(
        join(root, "gone.log"),
        join(instance, "antigravity-acp/log/acp-server-20261129_160000-999992.log"),
      );
      expect((await findings()).problems).toMatchObject([fails("H4", "went away")]);
    });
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
      fails("H6", "Read(~/.mem0/*/api-key)"),
      fails("H6", "Read(./.env.*)"),
    ]);
  });

  it.each([...W6_READ_DENIES, ...PERIMETER_READ_DENIES])(
    "fails Claude's settings without %s",
    async (missing) => {
      await settings((value) => {
        value.permissions = { deny: READ_DENIES.filter((rule) => rule !== missing) };
      });

      expect((await findings()).problems).toMatchObject([fails("H6", missing)]);
    },
  );

  it("fails plugin versions that differ, and a plugin agy can't validate", async () => {
    await rm(join(home, ".codex/plugins/cache/t3-pstack/t3-pstack/2.8.1"), { recursive: true });
    await codexCache("t3-pstack/t3-pstack", "2.8.0");
    await reply("agy plugin validate", json({ findings: [{ severity: "error" }] }), 1);
    expect((await findings()).problems).toMatchObject([
      {
        verdict: "FAIL",
        id: "H7",
        text: "t3-pstack versions differ: Claude 2.8.1, Codex 2.8.0, Antigravity 2.8.1",
      },
      fails("H7", "mobbin"),
      fails("H7", "t3-pstack"),
    ]);
  });

  describe.each([["t3-pstack", "t3-pstack@t3-pstack"]])(
    "H7 checks %s enablement as well as its version",
    (plugin, id) => {
      it.each([false, true])(
        "honors a disabled manifest with an enablement override: %s",
        async (override) => {
          await inInstance(
            `config/plugins/${plugin}/.antigravity-plugin/plugin.json`,
            json({ name: plugin, version: "2.8.1", disabled: true }),
          );
          if (override) {
            await inInstance(
              "config/config.json",
              json({ plugins: { swarm: { enabled: false }, [plugin]: { enabled: true } } }),
            );
          }
          const { all } = await findings();
          expect(
            all.filter(({ id, text }) => id === "H7" && text.startsWith(`${plugin} `)),
          ).toEqual([
            override
              ? {
                  id: "H7",
                  verdict: "ok",
                  text: expect.stringContaining("on Claude, Codex and Antigravity"),
                }
              : fails("H7", `${plugin} is not enabled in Antigravity`),
          ]);
        },
      );

      it.each([false, null, []])(
        "rejects a malformed Antigravity plugin entry %j",
        async (entry) => {
          await inInstance(
            "config/config.json",
            json({ plugins: { swarm: { enabled: false }, [plugin]: entry } }),
          );
          expect((await findings()).all).toContainEqual(
            fails("H7", `${plugin} is not enabled in Antigravity`),
          );
        },
      );

      it("accepts an installed Codex plugin configured without an enabled field", async () => {
        const table = `[plugins."${id}"]`;
        await inHome(".codex/config.toml", CODEX_TOML.replace(`${table}\nenabled = true`, table));
        expect((await findings()).all).toContainEqual({
          id: "H7",
          verdict: "ok",
          text: expect.stringMatching(
            new RegExp(`^${plugin} .* on Claude, Codex and Antigravity$`),
          ),
        });
      });

      it.each([
        [
          "Claude",
          () =>
            settings((value) => {
              value.enabledPlugins = {
                "t3-pstack@t3-pstack": true,
                [id]: false,
              };
            }),
        ],
        [
          "Codex",
          () =>
            inHome(
              ".codex/config.toml",
              CODEX_TOML.replace(
                `[plugins."${id}"]\nenabled = true`,
                `[plugins."${id}"]\nenabled = false`,
              ),
            ),
        ],
        [
          "Antigravity",
          () =>
            inInstance(
              "config/config.json",
              json({ plugins: { swarm: { enabled: false }, [plugin]: { enabled: false } } }),
            ),
        ],
      ])(
        "fails a disabled plugin in %s even when every version matches",
        async (provider, disable) => {
          await disable();
          const { all, failed } = await findings();
          expect(all.filter(({ id }) => id === "H7")).toContainEqual({
            ...fails("H7", plugin),
            text: expect.stringMatching(new RegExp(`(?=.*${plugin})(?=.*${provider})`)),
          });
          expect(all).not.toContainEqual({
            verdict: "ok",
            id: "H7",
            text: expect.stringMatching(new RegExp(`^${plugin} `)),
          });
          expect(failed).toBe(true);
        },
      );

      it("names the T3 Antigravity instance missing the plugin", async () => {
        const instanceId = "ab".repeat(32);
        const other = join(dirname(instance), instanceId);
        await mkdir(other);
        await cp(join(instance, "config"), join(other, "config"), { recursive: true });
        const enabled = (await findings()).all.filter(({ id }) => id === "H7");
        expect(enabled.map(({ verdict }) => verdict)).toEqual(["ok", "ok"]);

        await rm(join(other, "config/plugins", plugin), { recursive: true });
        const { all, failed } = await findings();
        expect(all.filter(({ id }) => id === "H7")).toContainEqual({
          ...fails("H7", plugin),
          text: expect.stringMatching(
            new RegExp(`(?=.*${plugin})(?=.*Antigravity)(?=.*abababab…)`),
          ),
        });
        expect(failed).toBe(true);
      });
    },
  );

  it("refuses a t3-pstack build record without an Antigravity manifest", async () => {
    await rm(join(instance, "config/plugins/t3-pstack/.antigravity-plugin"), { recursive: true });
    await inInstance("config/plugins/t3-pstack/plugin-build.json", json({ version: "2.8.1" }));
    expect((await findings()).all).toContainEqual(
      fails("H7", "t3-pstack is not enabled in Antigravity"),
    );
  });

  it("fails a plugin version it can't read, without printing what the manifest holds", async () => {
    await mkdir(join(home, ".codex/plugins/cache/t3-pstack/t3-pstack/2.8.2"));
    await inInstance(
      "config/plugins/t3-pstack/.antigravity-plugin/plugin.json",
      json({ name: "t3-pstack", version: "sekrit value" }),
    );
    const { all, problems } = await findings();
    expect(problems).toMatchObject([
      {
        verdict: "FAIL",
        id: "H7",
        text: expect.stringMatching(
          /^t3-pstack versions differ: Claude 2\.8\.1, Codex 2\.8\.1 and none, Antigravity none; .*0f0f0f0f…/,
        ),
      },
    ]);
    expect(JSON.stringify(all)).not.toContain("sekrit");
  });

  it("fails a plugin whose versions are all unreadable", async () => {
    await inHome(
      ".claude/plugins/installed_plugins.json",
      json({
        plugins: { "t3-pstack@t3-pstack": [{}] },
      }),
    );
    await rm(join(home, ".codex/plugins/cache/t3-pstack/t3-pstack/2.8.1/.codex-plugin"), {
      recursive: true,
    });
    await rm(join(instance, "config/plugins/t3-pstack/.antigravity-plugin"), { recursive: true });
    expect((await findings()).problems).toMatchObject([
      {
        verdict: "FAIL",
        id: "H7",
        text: expect.stringMatching(
          /^t3-pstack versions differ: Claude none, Codex none, Antigravity none; .*0f0f0f0f…/,
        ),
      },
    ]);
  });

  it("fails when there is no Antigravity plugin to validate", async () => {
    await rm(join(instance, "config/plugins"), { recursive: true });
    const { all } = await findings();
    expect(all.filter(({ id }) => id === "H7")).toMatchObject([
      fails("H7", "t3-pstack versions differ"),
      fails("H7", "no Antigravity plugin to validate"),
    ]);
  });

  it("does not warn when the retired anthropic-api-key file is removed", async () => {
    await rm(join(home, ".config/localcardboard/anthropic-api-key"));
    expect((await findings()).problems).toEqual([]);
  });

  it("warns on an index.lock line in T3's log", async () => {
    await inHome(BOOT_LOG, `${START}\nfatal: Unable to create '.git/index.lock'\n`);
    expect((await findings()).problems).toMatchObject([{ verdict: "warn", id: "H9" }]);
  });

  it("fails dropped telemetry it can't count, with no boot-service.log", async () => {
    await rm(join(home, BOOT_LOG));
    expect((await findings()).problems).toMatchObject([
      { verdict: "warn", id: "H9", text: "T3 has no boot-service.log" },
      fails("H12", "T3 has no boot-service.log, so dropped telemetry can't be counted"),
    ]);
  });

  describe("counts dropped telemetry only since the running server started", () => {
    const dropped = [fails("H12", '1 "Dropped telemetry batch" lines')];

    it("from the listen line at the start t3 policy show reports", async () => {
      await inHome(BOOT_LOG, `${DROP}\n${START}\nready\n`);
      expect((await findings()).problems).toEqual([]);
      await inHome(BOOT_LOG, `${START}\n${DROP}\n`);
      expect((await findings()).problems).toMatchObject(dropped);
    });

    it("past a later listen line of something else", async () => {
      const other = `[${clock(60)}.000] INFO: Listening on http://127.0.0.1:4000`;
      await inHome(BOOT_LOG, `${START}\n${DROP}\n${other}\nready\n`);
      expect((await findings()).problems).toMatchObject(dropped);
    });

    it("over the whole log when no line marks that start", async () => {
      await inHome(BOOT_LOG, `${DROP}\nready\n`);
      expect((await findings()).problems).toMatchObject(dropped);
    });
  });

  it("fails when t3 policy show fails or shows no loaded policy", async () => {
    await reply("t3 policy show", "", 1);
    expect((await findings()).problems).toMatchObject([{ verdict: "FAIL", id: "H12" }]);
    await reply("t3 policy show", POLICY.replace('"telemetry": false', '"telemetry": true'));
    expect((await findings()).problems).toMatchObject([{ verdict: "FAIL", id: "H12" }]);
  });

  type Drift = [
    what: string,
    plant: () => Promise<unknown>,
    fails: [check: string, text: string][],
  ];
  const DRIFTS: Drift[] = [
    [
      "~/.gemini/AGENTS.md as a copy",
      async () => {
        await rm(join(home, ".gemini/AGENTS.md"));
        await inHome(".gemini/AGENTS.md", "a copy\n");
      },
      [
        ["H2", "~/.gemini/AGENTS.md does not lead"],
        ["H2", "0f0f0f0f…/AGENTS.md does not lead"],
      ],
    ],
    [
      "the instance's AGENTS.md as a copy",
      async () => {
        await rm(join(instance, "AGENTS.md"));
        await inInstance("AGENTS.md", "a copy\n");
      },
      [["H2", "0f0f0f0f…/AGENTS.md does not lead"]],
    ],
    [
      "the swarm plugin on in ~/.gemini's config",
      () => inHome(".gemini/config/config.json", json({ plugins: { swarm: { enabled: true } } })),
      [["H5", "~/.gemini/config does not turn the swarm plugin off"]],
    ],
    [
      "the swarm plugin on in the instance's config",
      () => inInstance("config/config.json", json({ plugins: { swarm: { enabled: true } } })),
      [["H5", "0f0f0f0f…/config does not turn the swarm plugin off"]],
    ],
    [
      "an agy plugin list that fails",
      () => reply("agy plugin list", json([{ name: "mobbin", enabled: true }]), 1),
      [["H14", "agy plugin list failed or returned invalid JSON"]],
    ],
    [
      "a subagent cache other than 5m",
      () =>
        settings((value) => {
          value.subagentPromptCacheTtl = "1h";
        }),
      [["H6", "subagentPromptCacheTtl"]],
    ],
    [
      "Claude's native memory on",
      () =>
        settings((value) => {
          value.autoMemoryEnabled = true;
        }),
      [["H6", "autoMemoryEnabled"]],
    ],
    [
      "an error agy plugin validate reports with exit 0",
      () => reply("agy plugin validate", json({ name: "p", findings: [{ severity: "error" }] })),
      [
        ["H7", "on Antigravity's mobbin plugin"],
        ["H7", "on Antigravity's t3-pstack plugin"],
      ],
    ],
    [
      "a policy no running server loaded",
      () => reply("t3 policy show", POLICY.replace(/^The running server .*$/m, "")),
      [["H12", "t3 policy show does not show"]],
    ],
    [
      "a policy from another file",
      () => reply("t3 policy show", POLICY.replace("/etc/t3code/policy.json", "/tmp/policy.json")),
      [["H12", "t3 policy show does not show"]],
    ],
    [
      "a policy that allows another driver",
      () =>
        reply(
          "t3 policy show",
          POLICY.replace('"antigravity"', '"antigravity",\n      "opencode"'),
        ),
      [["H12", "t3 policy show does not show"]],
    ],
    [
      "no deny for the claude.ai Notion connector",
      () =>
        settings((value) => {
          value.deniedMcpServers = [{ serverName: "claude.ai Gmail" }];
        }),
      [["H14", "does not deny the claude.ai Notion connector"]],
    ],
    [
      "ChatGPT's Notion app on in Codex",
      () => inHome(".codex/config.toml", CODEX_TOML.replace(NOTION_APP_OFF, "")),
      [["H14", "~/.codex/config.toml leaves ChatGPT's Notion app on"]],
    ],
    [
      "a Notion skill on in Codex",
      () =>
        inHome(
          ".codex/config.toml",
          CODEX_TOML.replace(
            'name = "notion:notion-setup"\nenabled = false',
            'name = "notion:notion-setup"\nenabled = true',
          ),
        ),
      [["H14", "~/.codex/config.toml leaves a Notion skill on"]],
    ],
    [
      "a shipped Notion skill config.toml doesn't name, so Codex turns it on",
      () =>
        inHome(
          ".codex/config.toml",
          CODEX_TOML.replace(
            '[[skills.config]]\nname = "notion:notion-meeting-prep"\nenabled = false\n',
            "",
          ),
        ),
      [["H14", "~/.codex/config.toml leaves a Notion skill on"]],
    ],
    [
      "a Notion skill config.toml turns on though its plugin no longer ships it",
      async () => {
        await rm(join(home, ".codex/plugins/cache/openai-curated-remote/notion"), {
          recursive: true,
        });
        await inHome(
          ".codex/config.toml",
          CODEX_TOML.replace(
            'name = "notion:notion-setup"\nenabled = false',
            'name = "notion:notion-setup"\nenabled = true',
          ),
        );
      },
      [["H14", "~/.codex/config.toml leaves a Notion skill on"]],
    ],
    [
      "mem0 listed in codex mcp list",
      () =>
        reply(
          "codex mcp list",
          `${CODEX_LIST}mem0  python3  -     -    -    enabled  Unsupported\n`,
        ),
      [["H14", "codex mcp list failed or shows Notion or mem0"]],
    ],
    [
      "a Notion server in ~/.gemini's mcp_config",
      () =>
        inHome(
          ".gemini/config/mcp_config.json",
          json({ mcpServers: { ...SERVERS, notion: { serverUrl: "https://example.com/mcp" } } }),
        ),
      [["H14", "~/.gemini/config/mcp_config.json configures a Notion MCP server"]],
    ],
    [
      "a Notion server under another name",
      () =>
        inInstance(
          "config/mcp_config.json",
          json({ mcpServers: { ...SERVERS, notes: { serverUrl: "https://mcp.notion.com/mcp" } } }),
        ),
      [["H14", "0f0f0f0f…/config/mcp_config.json configures a Notion MCP server"]],
    ],
    [
      "Mem0 on in agy plugin list",
      () =>
        reply(
          "agy plugin list",
          json([
            { name: "mem0", enabled: true },
            { name: "mobbin", enabled: true },
          ]),
        ),
      [["H14", "agy plugin list still shows the mem0 plugin on"]],
    ],
    [
      "Mem0 loaded in a T3 Antigravity instance",
      () => inInstance("config/plugins/mem0/plugin.json", json({ name: "mem0" })),
      [["H14", "0f0f0f0f… still loads the mem0 plugin"]],
    ],
  ];

  it.each(DRIFTS)("fails %s", async (_, plant, expected) => {
    await plant();
    expect((await findings()).problems).toMatchObject(
      expected.map(([id, text]) => fails(id, text)),
    );
  });

  describe("ChatGPT's Notion app in Codex", () => {
    const notion = ".codex/plugins/cache/openai-curated-remote/notion";
    const NEWER = "asdk_app_newer";
    const OLDER = "asdk_app_older";
    const noCache = () => rm(join(home, notion), { recursive: true });
    const release = (version: string, app: string, folder = notion) =>
      inHome(`${folder}/${version}/.app.json`, json({ apps: { notion: { id: app } } }));
    const apps = (enabled: Record<string, boolean>, plugins = "") => {
      const tables = Object.entries(enabled).map(([app, on]) => `[apps.${app}]\nenabled = ${on}\n`);
      return inHome(
        ".codex/config.toml",
        CODEX_TOML.replace(NOTION_APP_OFF, tables.join("\n")) + plugins,
      );
    };
    const appOn = [fails("H14", "~/.codex/config.toml leaves ChatGPT's Notion app on")];

    it.each([
      ["only the prerelease off", { asdk_app_beta: false }, true],
      ["only the stable release off", { [NEWER]: false }, false],
      [
        "the stable release off and the prerelease explicitly on",
        { [NEWER]: false, asdk_app_beta: true },
        true,
      ],
      [
        "the stable release off and a non-version cache ID explicitly on",
        { [NEWER]: false, asdk_app_latest: true },
        true,
      ],
    ] as const)("handles %s across two marketplaces", async (_, enabled, shouldFail) => {
      const second = ".codex/plugins/cache/another-marketplace/notion";
      await release("3.0.10", NEWER);
      await release("3.0.10-beta", "asdk_app_beta", second);
      await release("latest", "asdk_app_latest", second);
      await apps(enabled);
      const { failed, problems } = await findings();
      expect(problems).toEqual(shouldFail ? appOn : []);
      expect(failed).toBe(shouldFail);
    });

    it("counts the Notion app off when Codex's ChatGPT apps are all off", async () => {
      await release("3.0.10", NEWER);
      await apps({ [NEWER]: true }, "\n[features]\napps = false\n");
      const { failed, problems } = await findings();
      expect(problems).toEqual([]);
      expect(failed).toBe(false);
    });

    it("requires the stable release off when only its same-version prerelease is off", async () => {
      await release("3.0.10", NEWER);
      await release("3.0.10-beta", OLDER);
      await apps({ [OLDER]: false });
      const { failed, problems } = await findings();
      expect(problems).toEqual(appOn);
      expect(failed).toBe(true);
    });

    it.each([
      ["only the obsolete release off", { [NEWER]: false }, true],
      ["only the active local install off", { [OLDER]: false }, false],
    ] as const)("handles %s in a configured marketplace", async (_, enabled, shouldFail) => {
      await release("3.0.10", NEWER);
      await release("local", OLDER);
      await apps(enabled, '\n[plugins."notion@openai-curated-remote"]\n');
      const { failed, problems } = await findings();
      expect(problems).toEqual(shouldFail ? appOn : []);
      expect(failed).toBe(shouldFail);
    });

    it.each([false, true])("requires both configured marketplaces off: %s", async (bothOff) => {
      const second = ".codex/plugins/cache/another-marketplace/notion";
      await release("3.0.10", NEWER);
      await release("3.0.8", OLDER, second);
      await apps(
        bothOff ? { [NEWER]: false, [OLDER]: false } : { [NEWER]: false },
        '\n[plugins."notion@openai-curated-remote"]\n[plugins."notion@another-marketplace"]\n',
      );
      expect((await findings()).problems).toEqual(bothOff ? [] : appOn);
    });

    it.each([false, true])("checks a cache with only a non-version folder: %s", async (off) => {
      await noCache();
      await release("latest", NEWER);
      await apps(off ? { [NOTION_APP]: false, [NEWER]: false } : { [NOTION_APP]: false });
      expect((await findings()).problems).toEqual(off ? [] : appOn);
    });

    it.each<[string, () => Promise<unknown>, unknown[]]>([
      [
        "fails it on under the known ID, with no plugin cache",
        async () => {
          await noCache();
          await apps({ [NOTION_APP]: true });
        },
        appOn,
      ],
      [
        "fails it unnamed, with no plugin cache",
        async () => {
          await noCache();
          await apps({});
        },
        appOn,
      ],
      ["passes it off under the known ID, with no plugin cache", noCache, []],
      [
        "fails it on under the known ID, though no cached release has that ID",
        async () => {
          await noCache();
          await release("3.1.0", NEWER);
          await apps({ [NEWER]: false, [NOTION_APP]: true });
        },
        appOn,
      ],
      [
        "fails it on under an older release's ID",
        async () => {
          await release("3.0.8", OLDER);
          await apps({ [NOTION_APP]: false, [OLDER]: true });
        },
        appOn,
      ],
      [
        "fails it unnamed under the newest release's ID",
        async () => {
          await release("3.0.10", NEWER);
          await apps({ [NOTION_APP]: false });
        },
        appOn,
      ],
      [
        "passes it off under the newest release's ID, with an older release's ID unnamed",
        async () => {
          await release("3.0.10", NEWER);
          await apps({ [NEWER]: false });
        },
        [],
      ],
    ])("%s", async (_, plant, expected) => {
      await plant();
      expect((await findings()).problems).toMatchObject(expected);
    });
  });

  describe("fails a Notion MCP server", () => {
    it.each([
      ["a table", '[mcp_servers.notion]\nurl = "https://mcp.notion.com/mcp"\n'],
      ["a quoted table", '[mcp_servers."notion"]\nurl = "https://mcp.notion.com/mcp"\n'],
      ["a dotted key", 'mcp_servers.notion.url = "https://mcp.notion.com/mcp"\n'],
    ])("in Codex's config.toml as %s", async (_, server) => {
      await inHome(".codex/config.toml", `${server}\n${CODEX_TOML}`);
      expect((await findings()).problems).toMatchObject([
        { verdict: "FAIL", id: "H14", text: "~/.codex/config.toml configures a Notion MCP server" },
      ]);
    });

    it("in an Antigravity cache", async () => {
      await mkdir(join(home, ".gemini/antigravity-cli/mcp/notion"));
      expect((await findings()).problems).toMatchObject([
        {
          verdict: "FAIL",
          id: "H14",
          text: "~/.gemini/antigravity-cli/mcp still holds a cached Notion server",
        },
      ]);
    });

    it("in a listing, and fails a listing that fails or shows nothing rather than passing its silence", async () => {
      for (const [output, status] of [
        [`${CODEX_LIST}notion  https://mcp.notion.com/mcp  -  enabled  OAuth\n`, 0],
        [CODEX_LIST, 1],
        ["", 0],
      ] as const) {
        await reply("codex mcp list", output, status);
        expect((await findings()).problems).toMatchObject([fails("H14", "codex mcp list")]);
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

  it("fails Mem0 still on in Claude, Codex or Antigravity", async () => {
    await settings((value) => {
      value.enabledPlugins = { "t3-pstack@t3-pstack": true, "mem0@mem0-plugins": true };
    });
    await inHome(
      ".codex/config.toml",
      `[plugins."mem0@mem0-plugins"]\nenabled = true\n\n${CODEX_TOML}`,
    );
    await inInstance("config/plugins/mem0/plugin.json", json({ name: "mem0" }));
    expect((await findings()).problems.map(({ id, text }) => [id, text])).toEqual([
      ["H14", "Claude still has the mem0 plugin installed or on"],
      ["H14", "~/.codex/config.toml still turns the mem0 plugin on"],
      ["H14", expect.stringContaining("0f0f0f0f… still loads the mem0 plugin")],
    ]);
  });

  it("does not warn when retired Mem0 key files are removed", async () => {
    await rm(join(home, ".config/localcardboard/mem0.env"));
    await rm(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
    await rm(join(home, ".codex/plugins/data/mem0-mem0-plugins/api-key"));
    expect((await findings()).problems).toEqual([]);
  });

  describe("the shell guard", () => {
    const guard = () => join(home, ".local/share/lcb-agent-guard");
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const activityFile = () => join(home, ".t3/userdata/statev2.sqlite");
    const threads = (ran: Record<string, number>) => {
      using db = new DatabaseSync(activityFile());
      db.exec(`
        DELETE FROM orchestration_v2_projection_provider_turns;
        DELETE FROM orchestration_v2_projection_run_attempts;
      `);
      const attempt = db.prepare(
        "INSERT INTO orchestration_v2_projection_run_attempts VALUES (?, ?)",
      );
      const turn = db.prepare(
        "INSERT INTO orchestration_v2_projection_provider_turns VALUES (?, ?, NULL)",
      );
      for (const [provider, hours] of Object.entries(ran)) {
        attempt.run(provider, provider);
        turn.run(provider, hoursAgo(hours));
      }
    };
    const beat = (hours: Record<string, number>) =>
      Promise.all(
        Object.entries(hours).map(([dialect, ago]) =>
          write(join(guard(), `heartbeat.${dialect}`), `${hoursAgo(ago)}\n`, 0o600),
        ),
      );
    const guardOf = async (options?: { repo?: string }) => {
      const { failed, all } = await findings(options);
      return { failed, found: all.filter(({ id }) => id === "H10" || id === "H11") };
    };
    const never = (dialect: string) =>
      `${dialect} ran no call through the guard in the last 24 h (heartbeat never)`;

    it("warns before guard:install runs, for each provider that ran in T3 in the last 24 h", async () => {
      threads({ claudeAgent: 1, antigravity_2: 2, codex: 30, cursor: 1 });
      expect(await guardOf()).toEqual({
        failed: false,
        found: [
          { verdict: "warn", id: "H10", text: NOT_INSTALLED },
          { verdict: "warn", id: "H11", text: never("claude") },
          { verdict: "warn", id: "H11", text: never("antigravity") },
        ],
      });
      await rm(activityFile());
      expect((await guardOf()).found).toContainEqual({
        verdict: "warn",
        id: "H11",
        text: "T3 activity could not be read, so the providers that ran are unknown",
      });
    });

    it.each([
      ['{"default":"off"}', "mode.json turns off P0, K1, K2, G1, G2, S1, R1, B1"],
      [
        "{ not a mode",
        "mode.json: mode.json is not a mode, so all configurable rules are enforced",
      ],
    ])("fails mode.json %s even before guard:install runs", async (mode, said) => {
      await write(join(guard(), "mode.json"), mode, 0o600);
      const { failed, problems } = await findings();
      expect(problems).toEqual([fails("H10", said)]);
      expect(failed).toBe(true);
    });

    it("fails a decision log others can read even before guard:install runs", async () => {
      await write(join(guard(), "decisions.jsonl"), "", 0o644);
      expect((await findings()).problems).toEqual([
        fails("H10", "decisions.jsonl is 644, wider than the guard's 0600"),
      ]);
    });

    it.each(["mode.json", "heartbeat.codex", "decisions.jsonl", "decisions.jsonl.1"])(
      "refuses to read a guard's %s that has become a link to a key",
      async (name) => {
        await inHome(".codex/auth.json", "sekrit", 0o000);
        await mkdir(guard(), { recursive: true });
        await symlink(join(home, ".codex/auth.json"), join(guard(), name));
        const { lines, failed } = await check();
        const refused = `could not run: ~/.local/share/lcb-agent-guard/${name} leads to a key or token file`;
        expect(lines.filter((line) => line.includes(refused))).toEqual([
          expect.stringMatching(/^FAIL\s+H10\s/),
          expect.stringMatching(/^FAIL\s+H11\s/),
        ]);
        expect(lines.join("\n")).not.toMatch(/sekrit|EACCES/);
        expect(failed).toBe(true);
      },
    );

    describe("once guard:install has run", () => {
      let repo: string;
      beforeEach(() => {
        repo = guardRepo(root, { smallTable: true }).repo;
        install(pathsFor(home, repo));
      });

      it("passes the release origin/main holds, registered, with a fresh heartbeat for each dialect", async () => {
        await beat({ claude: 0, codex: 1, antigravity: 23 });
        threads({ claudeAgent: 0, codex: 0, antigravity: 0 });
        const { failed, found } = await guardOf({ repo });
        expect(found).toEqual([
          {
            verdict: "ok",
            id: "H10",
            text: expect.stringMatching(/^the installed guard matches origin\/main/),
          },
          {
            verdict: "ok",
            id: "H11",
            text: "every dialect ran a call through the guard in the last 24 h",
          },
        ]);
        expect(failed).toBe(false);
      });

      it("fails a stale heartbeat only for a provider that ran in T3 in the last 24 h", async () => {
        await beat({ claude: 0, codex: 25 });
        threads({ claudeAgent: 0, codex: 3 });
        const { failed, found } = await guardOf({ repo });
        expect(found).toEqual([
          { verdict: "ok", id: "H10", text: expect.any(String) },
          {
            verdict: "FAIL",
            id: "H11",
            text: "codex ran no call through the guard in the last 24 h (heartbeat 1500 min ago)",
          },
        ]);
        expect(failed).toBe(true);
        threads({ claudeAgent: 0 });
        expect((await guardOf({ repo })).found[1]).toEqual({
          verdict: "ok",
          id: "H11",
          text: "claude ran in T3 in the last 24 h, each with a heartbeat in that time",
        });
        await rm(activityFile());
        expect((await guardOf({ repo })).found[1]).toEqual(
          fails("H11", "T3 activity could not be read"),
        );
      });

      it("fails a release origin/main has moved past, and a registration or lcb.rules gone", async () => {
        await beat({ claude: 0, codex: 0, antigravity: 0 });
        await write(join(repo, ".claude/hooks/call.mjs"), "// changed\n");
        const next = commit(repo, "a change to the parser").slice(0, 12);
        await rm(join(instance, "config/hooks.json"));
        await rm(join(home, ".codex/rules/lcb.rules"));
        const { failed, problems } = await findings({ repo });
        expect(problems).toEqual([
          fails(
            "H10",
            `origin/main ${next} changed .claude/hooks/call.mjs: run npm run guard:install`,
          ),
          fails("H10", ".codex/rules/lcb.rules doesn't register the guard"),
          fails("H10", "0f0f0f0f…/config/hooks.json doesn't register the guard"),
        ]);
        expect(failed).toBe(true);
      });

      it("refuses to read a host hooks file that has become a link to a key", async () => {
        await beat({ claude: 0, codex: 0, antigravity: 0 });
        await inHome(".codex/auth.json", "sekrit", 0o000);
        await rm(join(home, ".codex/hooks.json"));
        await symlink(join(home, ".codex/auth.json"), join(home, ".codex/hooks.json"));
        const { lines, failed } = await check({ repo });
        expect(lines.filter((line) => /^FAIL\s+H10\s/.test(line))).toEqual([
          expect.stringContaining("~/.codex/hooks.json leads to a key or token file"),
        ]);
        expect(lines.join("\n")).not.toMatch(/sekrit|EACCES/);
        expect(failed).toBe(true);
      });
    });
  });

  describe("live", () => {
    it.each<[string, string, number]>([
      ["shows Notion", "linear-server: y - ✔ Connected\nnotion: z - ✔ Connected\n", 0],
      ["fails with nothing to show", "", 1],
      ["shows mem0", "plugin:mem0:mem0: x - ✔ Connected\nlinear-server: y - ✔ Connected\n", 0],
    ])("fails a claude mcp list that %s", async (_, output, status) => {
      await reply("claude mcp list", output, status);
      expect((await findings({ live: true })).problems).toMatchObject([
        fails("H14", "claude mcp list"),
      ]);
    });

    it.each([
      [
        "shows Notion",
        `${AGY_MCP_LIST}notion          http   enabled  https://mcp.notion.com/mcp\n`,
        0,
      ],
      ["shows mem0", `${AGY_MCP_LIST}mem0            stdio  enabled  python3 mcp_server.py\n`, 0],
      ["fails", AGY_MCP_LIST, 1],
    ])("fails an agy mcp list that %s", async (_, output, status) => {
      await reply("agy mcp list", output, status);
      expect((await findings({ live: true })).problems).toMatchObject([
        fails("H14", "agy mcp list"),
      ]);
    });

    it.each([
      ["LF", "\n"],
      ["CRLF", "\r\n"],
    ])("accepts an enabled agy row without a URL with %s line endings", async (_, ending) => {
      const output = AGY_MCP_LIST.replace("  https://paper.example/mcp", "").replaceAll(
        "\n",
        ending,
      );
      await reply("agy mcp list", output);
      expect((await findings({ live: true })).problems).toEqual([]);
    });

    it("runs each CLI in ~ alone, whatever config folders the caller points at", async () => {
      const seen = join(root, "seen-env");
      await write(
        join(root, "bin", "claude"),
        [
          "#!/bin/sh",
          `echo "home=$HOME claude=$CLAUDE_CONFIG_DIR codex=$CODEX_HOME state=$XDG_STATE_HOME" >> ${seen}`,
          'reply="$REPLIES/$(basename "$0") $1 $2"',
          'cat "$reply" 2>/dev/null',
          'exit "$(cat "$reply.status" 2>/dev/null || echo 0)"',
        ].join("\n"),
        0o755,
      );
      await checkHost({
        home,
        hostname: SERVER,
        live: true,
        env: {
          ...environment(),
          CLAUDE_CONFIG_DIR: "/poisoned/claude",
          CODEX_HOME: "/poisoned/codex",
          XDG_STATE_HOME: "/poisoned/state",
        },
      });
      expect(readFileSync(seen, "utf8")).toBe(`home=${home} claude= codex= state=\n`);
    });

    it("fails a Codex prompt with mcp__mem0", async () => {
      await reply(
        "codex --no-daemon debug",
        codexPrompt(["mcp__context7", "mcp__linear", "mcp__mem0"]),
      );
      expect((await findings({ live: true })).problems).toMatchObject([
        fails("H14", "Codex's first prompt"),
      ]);
    });

    it("fails a Codex prompt with a Notion namespace, and one that cuts SERVER.local.md", async () => {
      await reply(
        "codex --no-daemon debug",
        codexPrompt(["mcp__linear", "mcp__codex_apps__notion"], "rules, cut off"),
      );
      expect((await findings({ live: true })).problems).toMatchObject([
        fails("H2", "sentinel"),
        fails("H14", "Codex's first prompt"),
      ]);
    });

    it.each([
      [false, "though its initialize does not advertise mcpCapabilities.http"],
      [true, "in session/new"],
    ])(
      "passes an agy that connects to a web server T3 hands it (advertised: %s)",
      async (http, text) => {
        await agyAcp(http, true);
        const live = (await findings({ live: true })).all.filter(({ id }) => id === "H15");
        expect(live).toContainEqual({
          verdict: "ok",
          id: "H15",
          text: expect.stringContaining(text),
        });
      },
    );

    it("passes an agy that ignores web servers while the inventory keeps them in its own config", async () => {
      await withInventory();
      await agyAcp(false, false);
      const { problems, all } = await findings({ live: true });
      expect(problems).toEqual([]);
      expect(all).toContainEqual({
        verdict: "ok",
        id: "H15",
        text: expect.stringContaining("agy ignores web MCP servers T3 hands it"),
      });
    });

    it("fails an agy that ignores web servers the inventory sends it over T3", async () => {
      await withInventory();
      await inHome(
        ".agents/inventory.toml",
        `${INVENTORY}\n[mcp.docs]\nurl = "https://docs.example/mcp"\nsign_in = "oauth"\nclaude = "t3"\ncodex = "t3"\nantigravity = "t3"\n`,
      );
      await agyAcp(false, false);
      expect((await findings({ live: true })).problems).toContainEqual(
        fails("H15", "yet the inventory sends docs to Antigravity over T3"),
      );
    });

    it("fails when agy's ACP server gives no answer", async () => {
      await reply("agy acp", "", 1);
      expect((await findings({ live: true })).problems).toMatchObject([
        fails("H15", "could not run: agy acp"),
      ]);
    });

    it.each([
      ["a Notion skill", "notion:notion-setup"],
      ["a Mem0 skill", "mem0:status"],
    ])("fails a Codex prompt that offers %s", async (_, skill) => {
      await reply("codex --no-daemon debug", codexPrompt(["mcp__linear", skill]));
      expect((await findings({ live: true })).problems).toMatchObject([
        fails("H14", "Codex's first prompt"),
      ]);
    });
  });

  describe("runs each CLI to its deadline", () => {
    const options = () => ({ cwd: root, env: process.env, seconds: 1 });

    it("and kills one that ignores SIGTERM", async () => {
      const outlived = join(root, "outlived");
      const stubborn = `process.on("SIGTERM", () => {});
        setTimeout(() => require("fs").writeFileSync(process.argv[1], ""), 2000);`;
      const ran = await runCommand(process.execPath, ["-e", stubborn, outlived], options());
      expect(ran.status).toBe(-1);
      expect(existsSync(outlived)).toBe(false);
    });

    it("and fails one that exits 0 but holds its output open past it", async () => {
      const ran = await runCommand("sh", ["-c", "(sleep 2; echo ok) & exit 0"], options());
      expect(ran).toEqual({ status: -1, stdout: "", stderr: "" });
    });
  });
});
