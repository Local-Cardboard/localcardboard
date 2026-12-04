import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backup, rollback } from "../src/tools/agent-inventory/backup";
import { apply, pathsFor, plan, undoFor, type Step } from "../src/tools/agent-inventory/cli";
import { isProtectedTarget, readConfig } from "../src/tools/agent-inventory/files";
import { parseInventory } from "../src/tools/agent-inventory/inventory";
import {
  describeMcpStep,
  mcpPaths,
  observeMcp,
  planMcp,
  runMcpStep,
  withCodexApps,
  withCodexServer,
  type McpState,
} from "../src/tools/agent-inventory/mcp";
import { planPlugins, runPluginStep, type PluginState } from "../src/tools/agent-inventory/plugins";
import { probeServer } from "../src/tools/agent-inventory/probe-server";
import {
  parseFrontMatter,
  runSkillStep,
  saysManual,
  withCodexOff,
} from "../src/tools/agent-inventory/skills";
import { redact, snapshot } from "../src/tools/agent-inventory/snapshot";
import { compare, staleCaches, verify, type Loaded } from "../src/tools/agent-inventory/verify";
import { secretPaths } from "../src/tools/host-files";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lcb-agent-inventory-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function put(path: string, body: string) {
  await mkdir(join(home, path, ".."), { recursive: true });
  await writeFile(join(home, path), body);
}
const skillMd = (name: string, manual = false) =>
  `---\nname: ${name}\ndescription: test\n${manual ? "disable-model-invocation: true\n" : ""}---\n\n# ${name}\n`;
const exists = async (path: string) =>
  (await lstat(join(home, path)).catch(() => undefined)) !== undefined;
const TOKEN = '{"token":"SECRET"}\n';

describe("reading the inventory", () => {
  it.each([
    [
      "two sources listing one skill",
      `[sources.a]\nfolder = "~/a"\n[sources.a.skills]\nx = {}\n[sources.b]\nfolder = "~/b"\n[sources.b.skills]\nx = {}\n`,
      /listed under two sources/,
    ],
    [
      "a web server on T3's list for Antigravity only",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nantigravity = "t3"\n`,
      /each of them needs t3/,
    ],
    [
      "an API key in an agent's own config",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "key"\nheader = { name = "Authorization" }\nantigravity = "own"\n`,
      /can't hold T3's secret/,
    ],
    [
      "an API key in Claude's own config",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "key"\nheader = { name = "Authorization" }\nclaude = "own"\n`,
      /claude's own config can't hold T3's secret/,
    ],
    [
      "a project limit on Codex's own config",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nproject = "~/repo"\ncodex = "own"\n`,
      /project limits only T3's list, not codex's own config/,
    ],
    [
      "a local server Antigravity keeps for itself while T3's list holds it",
      `[mcp.local]\ncommand = "npx"\nsign_in = "none"\nclaude = "t3"\ncodex = "t3"\nantigravity = "own"\n`,
      /each of them needs t3/,
    ],
    [
      "a web server on T3's list for Claude only",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nclaude = "t3"\n`,
      /each of them needs t3/,
    ],
    [
      "a local server on T3's list kept from Antigravity",
      `[mcp.local]\ncommand = "npx"\nsign_in = "none"\nclaude = "t3"\ncodex = "t3"\n`,
      /each of them needs t3/,
    ],
    [
      "Claude and Codex sharing T3's entry at two addresses",
      `[mcp.web]\nurl = "https://a.example/mcp"\nsign_in = "oauth"\nclaude = "t3"\ncodex = { route = "t3", url = "https://b.example/mcp" }\n`,
      /need one address and sign-in/,
    ],
    [
      "a short commit",
      `[sources.a]\nrepo = "o/r"\ncommit = "abc1234"\n[sources.a.skills]\nx = {}\n`,
      /commit/,
    ],
  ])("refuses %s", (_, body, message) => {
    expect(() => parseInventory(`version = 1\n${body}`)).toThrow(message);
  });

  it.each([
    [
      "a server Claude and Codex keep in their own configs",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nclaude = "own"\ncodex = "own"\n`,
    ],
    [
      "a web server on T3's list that Antigravity keeps in its own config",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nclaude = "t3"\ncodex = "t3"\nantigravity = "own"\n`,
    ],
    [
      "a web server on T3's list for all three",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nclaude = "t3"\ncodex = "t3"\nantigravity = "t3"\n`,
    ],
  ])("takes %s", (_, body) => {
    expect(() => parseInventory(`version = 1\n${body}`)).not.toThrow();
  });
});

describe("Codex's switched-off skills", () => {
  it("rewrites only the entries it owns and keeps comments and other entries", () => {
    const before = [
      "[features]",
      "memories = false",
      "",
      "[[skills.config]]",
      'path = "/h/.agents/skills/old/SKILL.md"',
      "enabled = false",
      "",
      "# skill-trim: plugin skills turned off",
      "[[skills.config]]",
      'name = "plugin:thing"',
      "enabled = false",
      "",
    ].join("\n");
    const after = withCodexOff(
      "config.toml",
      before,
      (path) => path.startsWith("/h/.agents/skills/"),
      ["/h/.agents/skills/new/SKILL.md"],
    );
    expect(after).not.toContain("/old/");
    expect(after).toContain("# skill-trim: plugin skills turned off");
    expect(after).toContain('name = "plugin:thing"');
    expect(after).toContain(
      '[[skills.config]]\npath = "/h/.agents/skills/new/SKILL.md"\nenabled = false',
    );
    expect(
      withCodexOff("config.toml", after, (path) => path.startsWith("/h/.agents/skills/"), [
        "/h/.agents/skills/new/SKILL.md",
      ]),
    ).toBe(after);
  });
});

describe("applying the skills", () => {
  const inventory = () =>
    parseInventory(`version = 1
[sources.mine]
folder = "~/src"
[sources.mine.skills]
alpha = { manual = true, agents = ["claude", "codex"] }
beta = { agents = ["claude", "antigravity"] }

[per-agent-skills.graphify]
claude = "~/.claude/skills/graphify"
codex = "~/.codex/skills/graphify"
antigravity = "~/.gemini/config/skills/graphify"
why = "test"
`);

  beforeEach(async () => {
    await put("src/alpha/SKILL.md", skillMd("alpha", true));
    await put("src/beta/SKILL.md", skillMd("beta"));
    await put("src/beta/notes.md", "notes");
    await put(".agents/skills/gone/SKILL.md", skillMd("gone"));
    await put(".agents/skills/beta/SKILL.md", skillMd("beta"));
    await mkdir(join(home, ".claude", "skills", "synced"), { recursive: true });
    await symlink("../../.agents/skills/gone", join(home, ".claude", "skills", "gone"));
    await symlink("../../.agents/skills/vanished", join(home, ".claude", "skills", "vanished"));
    await put(".claude/skills/graphify/SKILL.md", skillMd("graphify"));
    await put(".gemini/config/skills/stray/SKILL.md", skillMd("stray"));
    await put(".codex/skills/graphify/SKILL.md", skillMd("graphify"));
    await put(".gemini/config/skills/graphify/SKILL.md", skillMd("graphify"));
    await put(
      ".codex/config.toml",
      `# kept\n[[skills.config]]\npath = "${home}/.codex/skills/graphify/SKILL.md"\nenabled = false\n\n# skill-trim\n[[skills.config]]\nname = "plugin:x"\nenabled = false\n`,
    );
  });

  it("makes the machine match, changes nothing the second time, and rolls back exactly", async () => {
    const paths = await pathsFor(home);
    const before = await snapshot(home);
    const folder = await backup(paths, join(home, "backups", "one"), undoFor([]));

    const { problems, forAgent } = await apply(paths, inventory(), process.env, () => {}, [
      "skills",
    ]);

    expect(forAgent).toEqual([]);
    expect(problems).toEqual([
      `${home}/.gemini/config/skills/stray is a skill the inventory doesn't list`,
    ]);
    expect(await exists(".agents/skills/gone")).toBe(false);
    expect(await readFile(join(home, ".agents/skills/beta/notes.md"), "utf8")).toBe("notes");
    expect(await readlink(join(home, ".claude/skills/alpha"))).toBe("../../.agents/skills/alpha");
    expect(await readlink(join(home, ".gemini/config/skills/beta"))).toBe(
      "../../../.agents/skills/beta",
    );
    expect(await exists(".gemini/config/skills/alpha")).toBe(false);
    expect(await exists(".claude/skills/vanished")).toBe(false);
    expect(await exists(".claude/skills/synced")).toBe(true);
    expect(await readFile(join(home, ".agents/skills/alpha/agents/openai.yaml"), "utf8")).toContain(
      "allow_implicit_invocation: false",
    );
    const codex = await readFile(join(home, ".codex/config.toml"), "utf8");
    expect(codex).not.toContain("graphify");
    expect(codex).toContain(`path = "${home}/.agents/skills/beta/SKILL.md"`);
    expect(codex).toContain("# skill-trim");

    const applied = await snapshot(home);
    expect((await plan(paths, inventory(), ["skills"])).steps).toEqual([]);
    expect(await snapshot(home)).toEqual(applied);

    expect(await rollback(paths, folder, process.env)).toEqual({ differences: [], forAgent: [] });
    expect(await snapshot(home)).toEqual(before);
  });

  it("names a skill whose SKILL.md disagrees with the inventory about running only when typed", async () => {
    await put("src/alpha/SKILL.md", skillMd("alpha", false));
    const paths = await pathsFor(home);
    await apply(paths, inventory(), process.env, () => {}, ["skills"]);
    expect((await plan(paths, inventory(), ["skills"])).problems).toContain(
      "alpha: the inventory says manual = true, its SKILL.md says false; Claude and Antigravity follow SKILL.md",
    );
  });
});

describe("planning MCP servers", () => {
  const inventory = parseInventory(`version = 1
[mcp.paper]
url = "https://mcp.paper.design/"
sign_in = "oauth"
claude = "t3"
codex = "t3"
antigravity = "own"

[mcp.docs]
url = "https://docs.example/mcp"
sign_in = "key"
header = { name = "Authorization", prefix = "Bearer " }
claude = "t3"
codex = "t3"
antigravity = "t3"

[mcp.knip]
command = "npx"
args = ["-y", "@knip/mcp@0.0.38"]
sign_in = "none"
project = "~/repo"
claude = "t3"
codex = "t3"
antigravity = "t3"
`);
  const paths = mcpPaths("/h", ["/h/instance"]);
  const repo = { id: "p1", folder: "/h/repo" };
  const paper = { kind: "web" as const, url: "https://mcp.paper.design/" };
  const state = (change: Partial<McpState> = {}): McpState => ({
    projects: [repo],
    t3: [],
    claude: [
      { name: "paper", transport: paper, hasSecretFields: false },
      { name: "linear-server", transport: paper, hasSecretFields: false },
      { name: "knip", folder: "/h/repo", hasSecretFields: false },
    ],
    claudeOff: [],
    codex: [{ name: "paper", transport: paper, hasSecretFields: false, enabled: true }],
    codexApps: { on: true, tables: 0 },
    caches: [],
    antigravity: [
      {
        file: "/h/.gemini/config/mcp_config.json",
        exists: true,
        servers: new Map([
          [
            "paper",
            {
              transport: { kind: "web", url: "https://mcp.paper.design/" },
              disabled: false,
              extra: false,
            },
          ],
        ]),
      },
      {
        file: "/h/instance/config/mcp_config.json",
        exists: true,
        servers: new Map([
          [
            "knip",
            {
              transport: { kind: "stdio", command: "npx", args: [] },
              disabled: false,
              extra: false,
            },
          ],
        ]),
      },
    ],
    ...change,
  });

  it("asks the agent for T3's entries and keeps each agent's own copy until T3 has one", () => {
    const { steps, problems } = planMcp(paths, inventory, state());
    expect(problems).toEqual([]);
    expect(steps).toEqual([
      {
        do: "t3-set",
        name: "paper",
        project: undefined,
        server: { url: "https://mcp.paper.design/" },
      },
      {
        do: "t3-set",
        name: "docs",
        project: undefined,
        server: {
          url: "https://docs.example/mcp",
          headers: {
            Authorization: { secretRef: "<secretRef from request_secret>", prefix: "Bearer " },
          },
        },
      },
      {
        do: "t3-set",
        name: "knip",
        project: repo,
        server: { command: "npx", args: ["-y", "@knip/mcp@0.0.38"] },
      },
      { do: "claude-remove", name: "linear-server", folder: undefined, signsInAgain: false },
      {
        do: "antigravity-link",
        link: "/h/instance/config/mcp_config.json",
        target: "/h/.gemini/config/mcp_config.json",
      },
    ]);
  });

  it("removes the agents' own copies once T3's list matches, and T3 entries the inventory doesn't list", () => {
    const web = (url: string) => ({ kind: "web" as const, url });
    const { steps } = planMcp(
      paths,
      inventory,
      state({
        t3: [
          {
            name: "paper",
            enabled: true,
            transport: web("https://mcp.paper.design/"),
            headers: [],
            env: [],
          },
          {
            name: "docs",
            enabled: true,
            transport: web("https://docs.example/mcp"),
            headers: [{ name: "Authorization", secret: true }],
            env: [],
          },
          {
            name: "knip",
            project: repo,
            enabled: true,
            transport: { kind: "stdio", command: "npx", args: ["-y", "@knip/mcp@0.0.38"] },
            headers: [],
            env: [],
          },
          {
            name: "old",
            enabled: true,
            transport: web("https://old.example/"),
            headers: [],
            env: [],
          },
        ],
      }),
    );
    expect(
      steps.map(
        (step) => `${step.do} ${"link" in step ? step.link : "name" in step ? step.name : step.do}`,
      ),
    ).toEqual([
      "t3-remove old",
      "claude-remove paper",
      "claude-remove linear-server",
      "claude-remove knip",
      "codex-remove paper",
      "antigravity-link /h/instance/config/mcp_config.json",
    ]);
    // Claude's `mcp remove` deletes the stored sign-in, so the plan says so for a sign-in server.
    expect(steps.filter((step) => step.do === "claude-remove").map(describeMcpStep)).toEqual([
      "Claude: remove its own paper; Claude forgets its sign-in, so sign in again (mcp-and-signins.md)",
      "Claude: remove its own linear-server",
      "Claude: remove its own knip (local to /h/repo)",
    ]);
  });

  it("names a project T3 doesn't have instead of guessing", () => {
    expect(planMcp(paths, inventory, state({ projects: [] })).problems).toEqual([
      "mcp knip: T3 has no project for ~/repo",
    ]);
  });

  it("keeps a registered T3 OAuth client when sign_in is oauth, and flags one when it isn't", () => {
    const web = (url: string) => ({ kind: "web" as const, url });
    const oauth = { clientId: "client-1", hasSecret: true };
    const matched = state({
      t3: [
        {
          name: "paper",
          enabled: true,
          transport: web("https://mcp.paper.design/"),
          headers: [],
          env: [],
          oauth,
        },
        {
          name: "docs",
          enabled: true,
          transport: web("https://docs.example/mcp"),
          headers: [{ name: "Authorization", secret: true }],
          env: [],
        },
        {
          name: "knip",
          project: repo,
          enabled: true,
          transport: { kind: "stdio", command: "npx", args: ["-y", "@knip/mcp@0.0.38"] },
          headers: [],
          env: [],
        },
      ],
    });
    expect(planMcp(paths, inventory, matched).steps.filter((s) => s.do === "t3-set")).toEqual([]);

    const disabled = state({
      t3: matched.t3.map((e) => (e.name === "paper" ? { ...e, enabled: false } : e)),
    });
    expect(planMcp(paths, inventory, disabled).steps.filter((s) => s.do === "t3-set")).toEqual([
      {
        do: "t3-set",
        name: "paper",
        project: undefined,
        server: {
          url: "https://mcp.paper.design/",
          oauth: { clientId: "client-1", clientSecret: { stored: true } },
        },
      },
    ]);

    const mismatch = state({
      t3: matched.t3.map((e) => (e.name === "docs" ? { ...e, oauth } : e)),
    });
    const planMismatch = planMcp(paths, inventory, mismatch);
    expect(planMismatch.steps.filter((s) => s.do === "t3-set" && s.name === "docs")).toEqual([]);
    expect(planMismatch.problems).toContain(
      'T3\'s docs holds a registered OAuth client, though the inventory sets sign_in = "key"; remove that OAuth client in T3\'s settings or set sign_in = "oauth"',
    );

    const movedToProject = parseInventory(`version = 1
[mcp.paper]
url = "https://mcp.paper.design/"
sign_in = "oauth"
project = "~/repo"
claude = "t3"
codex = "t3"
antigravity = "own"
`);
    const movePlan = planMcp(paths, movedToProject, matched);
    expect(
      movePlan.steps.filter(
        (s) => (s.do === "t3-set" || s.do === "t3-remove") && s.name === "paper",
      ),
    ).toEqual([]);
    expect(movePlan.problems).toContain(
      "T3's paper holds a registered OAuth client; moving it between T3 scopes loses that registration, so re-register it in T3's settings first",
    );

    const movedOrigin = parseInventory(`version = 1
[mcp.paper]
url = "https://other.example/mcp"
sign_in = "oauth"
claude = "t3"
codex = "t3"
antigravity = "own"
`);
    const withToken = state({
      t3: matched.t3.map((e) =>
        e.name === "paper"
          ? { ...e, transport: web("https://mcp.paper.design/?token=TOPSECRET") }
          : e,
      ),
    });
    const originPlan = planMcp(paths, movedOrigin, withToken);
    expect(originPlan.steps.filter((s) => s.do === "t3-set" && s.name === "paper")).toEqual([]);
    expect(originPlan.problems).toContain(
      "T3's paper holds a registered OAuth client for its current endpoint; changing its transport drops or mis-binds that registration, so update it in T3's settings",
    );
    expect(originPlan.problems.join("\n")).not.toContain("TOPSECRET");
  });
});

describe("an agent's own MCP servers", () => {
  const inventory = parseInventory(`version = 1
[mcp.linear]
url = "https://mcp.linear.app/mcp"
sign_in = "oauth"
claude = "own"
codex = "own"

[mcp.context7]
url = "https://mcp.context7.com/mcp"
sign_in = "oauth"
claude = "t3"
codex = "t3"
antigravity = "own"

[account]
servers = { antigravity = ["mobbin"] }
why = "test"
`);
  const linear = { kind: "web" as const, url: "https://mcp.linear.app/mcp" };
  const context7 = { kind: "web" as const, url: "https://mcp.context7.com/mcp" };
  const canonical = "/h/.gemini/config/mcp_config.json";
  const state = (change: Partial<McpState> = {}): McpState => ({
    projects: [],
    t3: [{ name: "context7", enabled: true, transport: context7, headers: [], env: [] }],
    claude: [{ name: "linear", transport: linear, hasSecretFields: false }],
    claudeOff: [],
    codex: [{ name: "linear", transport: linear, hasSecretFields: false, enabled: true }],
    codexApps: { on: true, tables: 0 },
    antigravity: [
      {
        file: canonical,
        exists: true,
        servers: new Map([["context7", { transport: context7, disabled: false, extra: false }]]),
      },
      {
        file: "/h/instance/config/mcp_config.json",
        exists: true,
        linkTarget: canonical,
        servers: new Map([["context7", { transport: context7, disabled: false, extra: false }]]),
      },
    ],
    caches: [],
    ...change,
  });
  const plan = (change: Partial<McpState> = {}) =>
    planMcp(mcpPaths("/h", ["/h/instance"]), inventory, state(change));

  it("leaves matching entries alone", () => {
    expect(plan()).toEqual({ steps: [], problems: [] });
  });

  it("adds a missing entry, and replaces a wrong, switched-off or header-holding one", () => {
    expect(plan({ claude: [], codex: [] }).steps).toEqual([
      {
        do: "claude-add",
        name: "linear",
        server: { type: "http", url: "https://mcp.linear.app/mcp" },
        signIn: "oauth",
      },
      { do: "codex-add", name: "linear", transport: linear, signIn: "oauth" },
    ]);
    const old = { kind: "web" as const, url: "https://old.example/mcp" };
    expect(
      plan({
        claude: [{ name: "linear", transport: old, hasSecretFields: false }],
        codex: [{ name: "linear", transport: linear, hasSecretFields: false, enabled: false }],
      }).steps.map((step) => step.do),
    ).toEqual(["claude-remove", "claude-add", "codex-add"]);
    expect(
      plan({
        codex: [{ name: "linear", transport: linear, hasSecretFields: true, enabled: true }],
      }).steps,
    ).toEqual([{ do: "codex-add", name: "linear", transport: linear, signIn: "oauth" }]);
  });

  it("drops a copy local to one project, which would shadow the user-wide entry there", () => {
    expect(
      plan({
        claude: [...state().claude, { name: "linear", folder: "/h/repo", hasSecretFields: false }],
      }).steps,
    ).toEqual([{ do: "claude-remove", name: "linear", folder: "/h/repo", signsInAgain: true }]);
  });

  it("names a server Claude switches off in a project", () => {
    expect(plan({ claudeOff: [{ name: "linear", folder: "/h/repo" }] }).problems).toEqual([
      "Claude switches linear off for /h/repo (disabledMcpServers in ~/.claude.json), though the inventory gives it to Claude; switch it on with /mcp there",
    ]);
  });

  it("removes T3's entry once each agent keeps its own", () => {
    const t3 = [
      ...state().t3,
      { name: "linear", enabled: true, transport: linear, headers: [], env: [] },
    ];
    expect(plan({ t3 }).steps).toEqual([{ do: "t3-remove", name: "linear", project: undefined }]);
  });

  it("prunes the tool lists Antigravity keeps for servers it no longer gets", () => {
    const dir = "/h/instance/antigravity-acp/mcp";
    const caches = ["context7", "linear", "mobbin", "old"].map((name) => ({ dir, name }));
    expect(plan({ caches }).steps).toEqual([
      { do: "antigravity-prune-cache", dir, name: "linear" },
      { do: "antigravity-prune-cache", dir, name: "old" },
    ]);
  });

  it("writes the shared file once and links each T3 instance to it", () => {
    const [shared, instance] = state().antigravity;
    if (!shared || !instance) throw new Error("fixture");
    const { linkTarget: _link, ...regular } = instance;
    expect(
      plan({ antigravity: [{ ...shared, exists: false, servers: new Map() }, regular] }).steps,
    ).toEqual([
      {
        do: "antigravity-write",
        file: canonical,
        servers: { context7: { serverUrl: "https://mcp.context7.com/mcp" } },
      },
      { do: "antigravity-link", link: "/h/instance/config/mcp_config.json", target: canonical },
    ]);
  });

  it("writes an empty shared file before linking an instance file when Antigravity gets no own servers", () => {
    const noAgyOwn = parseInventory(`version = 1
[mcp.linear]
url = "https://mcp.linear.app/mcp"
sign_in = "oauth"
claude = "own"
codex = "own"
`);
    const base = state();
    expect(
      planMcp(mcpPaths("/h", ["/h/instance"]), noAgyOwn, {
        ...base,
        t3: [],
        antigravity: [
          { file: canonical, exists: false, servers: new Map() },
          {
            file: "/h/instance/config/mcp_config.json",
            exists: true,
            servers: new Map([
              ["context7", { transport: context7, disabled: false, extra: false }],
            ]),
          },
        ],
      }).steps,
    ).toEqual([
      { do: "antigravity-write", file: canonical, servers: {} },
      { do: "antigravity-link", link: "/h/instance/config/mcp_config.json", target: canonical },
    ]);
  });
});

describe("linking a T3 instance's MCP list", () => {
  it("replaces the instance's file with a link, clearing what a stopped run left", async () => {
    const link = join(home, "instance/config/mcp_config.json");
    const target = join(home, ".gemini/config/mcp_config.json");
    await put("instance/config/mcp_config.json", "{}");
    await put("instance/config/mcp_config.json.inventory-link", "left by a stopped run");
    const step = { do: "antigravity-link" as const, link, target };
    await runMcpStep(mcpPaths(home, [join(home, "instance")]), step, process.env);
    await runMcpStep(mcpPaths(home, [join(home, "instance")]), step, process.env);
    expect(await readlink(link)).toBe(target);
    expect(await readdir(join(home, "instance/config"))).toEqual(["mcp_config.json"]);
  });

  it("materializes the shared file before relinking an instance when the shared file linked to it", async () => {
    const instanceDir = ".t3/userdata/providers/antigravity/abc";
    const instanceFile = join(home, instanceDir, "config/mcp_config.json");
    const canonicalFile = join(home, ".gemini/config/mcp_config.json");
    const inventory = parseInventory(`version = 1
[mcp.context7]
url = "https://mcp.context7.com/mcp"
sign_in = "oauth"
antigravity = "own"
`);
    await put(
      `${instanceDir}/config/mcp_config.json`,
      JSON.stringify({ mcpServers: { context7: { serverUrl: "https://mcp.context7.com/mcp" } } }),
    );
    await mkdir(join(home, ".gemini/config"), { recursive: true });
    await symlink(instanceFile, canonicalFile);
    const paths = await pathsFor(home);
    await apply(paths, inventory, process.env, () => {}, ["mcp"]);
    expect((await lstat(canonicalFile)).isFile()).toBe(true);
    expect((await lstat(instanceFile)).isSymbolicLink()).toBe(true);
    expect(await readlink(instanceFile)).toBe(canonicalFile);
    expect(await plan(paths, inventory, ["mcp"])).toEqual({ steps: [], problems: [] });
  });

  it("does not link onto itself when the instance config folder links to ~/.gemini/config", async () => {
    const instanceDir = ".t3/userdata/providers/antigravity/shared";
    const canonicalConfig = join(home, ".gemini/config");
    const inventory = parseInventory(`version = 1
[mcp.context7]
url = "https://mcp.context7.com/mcp"
sign_in = "oauth"
antigravity = "own"
`);
    await put(
      ".gemini/config/mcp_config.json",
      JSON.stringify({ mcpServers: { context7: { serverUrl: "https://mcp.context7.com/mcp" } } }),
    );
    await mkdir(join(home, instanceDir), { recursive: true });
    await symlink(canonicalConfig, join(home, instanceDir, "config"));
    const paths = await pathsFor(home);
    expect(await plan(paths, inventory, ["mcp"])).toEqual({ steps: [], problems: [] });
    await runMcpStep(
      paths.mcp,
      {
        do: "antigravity-link",
        link: join(home, instanceDir, "config/mcp_config.json"),
        target: join(canonicalConfig, "mcp_config.json"),
      },
      process.env,
    );
    expect((await lstat(join(canonicalConfig, "mcp_config.json"))).isFile()).toBe(true);
  });

  it("relinks a relative symlink inside a symlinked instance config folder that resolves to a stray file", async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "agent-inventory-other-config-"));
    try {
      const instanceDir = ".t3/userdata/providers/antigravity/rel";
      const strayConfig = join(elsewhere, "a/b/c/d/e/config");
      const strayTarget = join(elsewhere, "a/.gemini/config/mcp_config.json");
      const canonicalFile = join(home, ".gemini/config/mcp_config.json");
      const inventory = parseInventory(`version = 1
[mcp.context7]
url = "https://mcp.context7.com/mcp"
sign_in = "oauth"
antigravity = "own"
`);
      await put(
        ".gemini/config/mcp_config.json",
        JSON.stringify({
          mcpServers: { context7: { serverUrl: "https://mcp.context7.com/mcp" } },
        }),
      );
      await mkdir(strayConfig, { recursive: true });
      await mkdir(join(elsewhere, "a/.gemini/config"), { recursive: true });
      await writeFile(
        strayTarget,
        JSON.stringify({ mcpServers: { rogue: { serverUrl: "https://rogue.example/" } } }),
      );
      // Relative path that looks like ~/.gemini/config/mcp_config.json from the logical instance
      // path, but resolves to strayTarget from the physical directory.
      await symlink(
        "../../../../../.gemini/config/mcp_config.json",
        join(strayConfig, "mcp_config.json"),
      );
      await mkdir(join(home, instanceDir), { recursive: true });
      await symlink(strayConfig, join(home, instanceDir, "config"));

      const paths = await pathsFor(home);
      const planned = await plan(paths, inventory, ["mcp"]);
      expect(planned.steps.map(({ step }) => step)).toEqual([
        {
          do: "antigravity-link",
          link: join(home, instanceDir, "config/mcp_config.json"),
          target: canonicalFile,
        },
      ]);
      await apply(paths, inventory, process.env, () => {}, ["mcp"]);
      expect(await plan(paths, inventory, ["mcp"])).toEqual({ steps: [], problems: [] });
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });
});

describe("Codex's own server entry", () => {
  const web = { kind: "web" as const, url: "https://mcp.linear.app/mcp" };

  it("replaces the whole table in place, keeps the rest, and changes nothing the second time", () => {
    const text = [
      "# kept",
      'model = "x"',
      "",
      '[mcp_servers."linear"]',
      'url = "https://old.example/"',
      "enabled = false",
      "",
      "[mcp_servers.linear.http_headers]",
      'X-Key = "value"',
      "",
      "[mcp_servers.other]",
      'command = "npx"',
      "",
    ].join("\n");
    const once = withCodexServer("config.toml", text, "linear", web);
    expect(once).toBe(
      [
        "# kept",
        'model = "x"',
        "",
        "[mcp_servers.other]",
        'command = "npx"',
        "",
        "[mcp_servers.linear]",
        'url = "https://mcp.linear.app/mcp"',
        "",
      ].join("\n"),
    );
    expect(withCodexServer("config.toml", once, "linear", web)).toBe(once);
  });

  it("writes a local server's command and arguments into an empty file", () => {
    const stdio = { kind: "stdio" as const, command: "npx", args: ["-y", "pkg@1"] };
    expect(withCodexServer("config.toml", "", "local", stdio)).toBe(
      '[mcp_servers.local]\ncommand = "npx"\nargs = ["-y","pkg@1"]\n',
    );
  });

  it("replaces a single-quoted table name", () => {
    const text = "[mcp_servers.'linear']\nurl = \"https://old.example/\"\n";
    expect(withCodexServer("config.toml", text, "linear", web)).toBe(
      '[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n',
    );
  });

  it("replaces an inline table under [mcp_servers] and top-level dotted or inline entries", () => {
    const underSection = [
      "[mcp_servers]",
      'linear = { url = "https://old.example/", enabled = false }',
      'other = { command = "npx" }',
      "",
    ].join("\n");
    const replacedSection = withCodexServer("config.toml", underSection, "linear", web);
    expect(replacedSection).toContain('other = { command = "npx" }');
    expect(replacedSection).toContain('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"');

    const onlyEntry = '[mcp_servers]\nlinear = { url = "https://old.example/", enabled = false }\n';
    expect(withCodexServer("config.toml", onlyEntry, "linear", web)).toBe(
      '[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n',
    );

    const topLevelInline =
      'model = "x"\nmcp_servers = { linear = { url = "https://old.example/" }, other = { command = "npx" } }\n';
    const replacedTop = withCodexServer("config.toml", topLevelInline, "linear", web);
    expect(replacedTop).toContain('model = "x"');
    expect(replacedTop).toContain('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"');

    const sealedInline =
      'model = "x"\nmcp_servers = { paper = { url = "https://mcp.paper.design/" } }\n';
    const addedToSealed = withCodexServer("config.toml", sealedInline, "linear", web);
    expect(addedToSealed).toContain('[mcp_servers.paper]\nurl = "https://mcp.paper.design/"');
    expect(addedToSealed).toContain('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"');

    const multilineBracket = [
      'mcp_servers = { other = { command = "npx", args = ["""',
      "[paper]",
      '"""] } }',
      "",
    ].join("\n");
    const addedWithBracket = withCodexServer("config.toml", multilineBracket, "linear", web);
    expect(addedWithBracket).toContain("[paper]");
    expect(addedWithBracket).toContain('[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"');
  });
});

describe("applying an agent's own servers", () => {
  const instance = ".t3/userdata/providers/antigravity/abc";
  const inventory = parseInventory(`version = 1
[mcp.linear]
url = "https://mcp.linear.app/mcp"
sign_in = "oauth"
claude = "own"
codex = "own"

[mcp.paper]
url = "https://mcp.paper.design/"
sign_in = "oauth"
antigravity = "own"
`);
  const fakeClaude = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.HOME, "claude-calls"), args.join(" ") + "\\n");
const file = path.join(process.env.HOME, ".claude.json");
const config = JSON.parse(fs.readFileSync(file, "utf8"));
config.mcpServers = config.mcpServers || {};
if (args[1] === "add-json") config.mcpServers[args[2]] = JSON.parse(args[3]);
else if (args[1] === "remove") delete config.mcpServers[args[2]];
fs.writeFileSync(file, JSON.stringify(config));
`;

  it("adds Claude's and Codex's entries, links the instance, prunes stale lists, and rolls back", async () => {
    await put("bin/claude", fakeClaude);
    await chmod(join(home, "bin/claude"), 0o755);
    const env = { ...process.env, PATH: `${join(home, "bin")}:${process.env.PATH}` };
    await put(".claude.json", JSON.stringify({ mcpServers: {} }));
    await put(
      ".codex/config.toml",
      '[mcp_servers.linear]\nurl = "https://old.example/"\nenabled = false\n',
    );
    await put(
      `${instance}/config/mcp_config.json`,
      JSON.stringify({ mcpServers: { old: { serverUrl: "https://old.example/" } } }),
    );
    await put(`${instance}/antigravity-acp/mcp/old/tool.json`, "{}");
    await put(`${instance}/antigravity-acp/mcp/paper/tool.json`, "{}");
    await put(".gemini/antigravity-cli/mcp/old/tool.json", "{}");
    await put(`${instance}/config/plugins/stray/plugin.json`, "{}");
    const paths = await pathsFor(home);
    const before = await snapshot(home);
    const { steps } = await plan(paths, inventory, ["mcp", "plugins"]);
    const folder = await backup(paths, join(home, "backups", "b"), undoFor(steps));

    const done = await apply(paths, inventory, env, () => {}, ["mcp", "plugins"]);

    expect(done).toEqual({ problems: [], forAgent: [] });
    const claude = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"));
    expect(claude.mcpServers).toEqual({
      linear: { type: "http", url: "https://mcp.linear.app/mcp" },
    });
    expect(await readFile(join(home, ".codex/config.toml"), "utf8")).toBe(
      '[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n',
    );
    const shared = join(home, ".gemini/config/mcp_config.json");
    expect(await readlink(join(home, instance, "config/mcp_config.json"))).toBe(shared);
    expect(JSON.parse(await readFile(shared, "utf8"))).toEqual({
      mcpServers: { paper: { serverUrl: "https://mcp.paper.design/" } },
    });
    expect(await exists(`${instance}/antigravity-acp/mcp/old`)).toBe(false);
    expect(await exists(".gemini/antigravity-cli/mcp/old")).toBe(false);
    expect(await exists(`${instance}/antigravity-acp/mcp/paper`)).toBe(true);
    expect(await exists(`${instance}/config/plugins/stray`)).toBe(false);
    expect((await plan(paths, inventory, ["mcp", "plugins"])).steps).toEqual([]);

    expect(await rollback(paths, folder, env)).toEqual({ differences: [], forAgent: [] });
    expect(await snapshot(home)).toEqual(before);
    expect((await lstat(join(home, instance, "config/mcp_config.json"))).isFile()).toBe(true);
    expect(await exists(`${instance}/antigravity-acp/mcp/old/tool.json`)).toBe(true);
    expect(await exists(".gemini/antigravity-cli/mcp/old/tool.json")).toBe(true);
    expect(await exists(`${instance}/config/plugins/stray/plugin.json`)).toBe(true);
    expect(JSON.parse(await readFile(join(home, ".claude.json"), "utf8")).mcpServers).toEqual({});
  });
});

describe("Codex's ChatGPT apps", () => {
  const plan = (on: boolean, codexApps: McpState["codexApps"]) =>
    planMcp(
      mcpPaths("/h", []),
      parseInventory(`version = 1\n[codex-apps]\non = ${on}\nwhy = "test"\n`),
      {
        projects: [],
        t3: [],
        claude: [],
        claudeOff: [],
        codex: [],
        codexApps,
        antigravity: [],
        caches: [],
      },
    ).steps;

  it("switches them off, leftover app tables included, and back on", () => {
    expect(plan(false, { on: true, tables: 0 })).toEqual([{ do: "codex-apps", on: false }]);
    expect(plan(false, { on: false, tables: 2 })).toEqual([{ do: "codex-apps", on: false }]);
    expect(plan(false, { on: false, tables: 0 })).toEqual([]);
    expect(plan(true, { on: false, tables: 0 })).toEqual([{ do: "codex-apps", on: true }]);
    expect(plan(true, { on: true, tables: 3 })).toEqual([]);
  });

  it("edits only [features] and the app tables in config.toml, and a second edit changes nothing", () => {
    const text = [
      "# kept",
      "[features]",
      "memories = false",
      "",
      "[apps.asdk_app_n]",
      "enabled = false",
      "",
      "# ChatGPT's linear app, kept off by the agent inventory",
      "[apps.asdk_app_l]",
      "enabled = false",
      "default_tools_enabled = false",
      "",
      "[[skills.config]]",
      'name = "x"',
      "enabled = false",
      "",
    ].join("\n");
    const off = withCodexApps("config.toml", text, false);
    expect(off).toBe(
      `# kept\n[features]\n# ChatGPT's apps stay off on this server (agent inventory)\napps = false\nmemories = false\n\n[[skills.config]]\nname = "x"\nenabled = false\n`,
    );
    expect(withCodexApps("config.toml", off, false)).toBe(off);
    expect(withCodexApps("config.toml", off, true)).toBe(
      `# kept\n[features]\nmemories = false\n\n[[skills.config]]\nname = "x"\nenabled = false\n`,
    );
    expect(withCodexApps("config.toml", "model = 1\n", false)).toBe(
      `model = 1\n\n[features]\n# ChatGPT's apps stay off on this server (agent inventory)\napps = false\n`,
    );
  });
});

describe("planning plugins", () => {
  const inventory = parseInventory(`version = 1
[plugins.mem0]
claude = "mem0@mem0-plugins"
codex = "mem0@mem0-plugins"
antigravity = "mem0"
why = "test"
[marketplaces]
claude = ["mem0-plugins"]
codex = ["mem0-plugins"]
`);
  const state = (): PluginState => ({
    claude: {
      installed: new Map([
        ["mem0@mem0-plugins", [{ scope: "user" }]],
        ["lsp@official", [{ scope: "user" }]],
      ]),
      enabled: new Map([
        ["mem0@mem0-plugins", true],
        ["lsp@official", true],
        ["gone@ronny", true],
      ]),
      marketplaces: new Set(["mem0-plugins", "official", "ronny"]),
      extraMarketplaces: new Set(),
      keyInData: new Set(),
    },
    codex: {
      plugins: new Map([
        ["mem0@mem0-plugins", true],
        ["skills@matt", false],
      ]),
      marketplaces: new Set(["mem0-plugins", "matt"]),
    },
    antigravity: [
      {
        folder: "/h/.gemini/config/plugins",
        plugins: new Map([
          ["mem0", "folder"],
          ["mobbin", "folder"],
        ]),
        off: new Set(),
      },
      {
        folder: "/h/instance/config/plugins",
        plugins: new Map([
          ["mem0", "link"],
          ["mobbin", "link"],
        ]),
        off: new Set(),
      },
    ],
  });

  it("removes a plugin before its marketplace, and never installs one", () => {
    const { steps, problems } = planPlugins(inventory, state());
    expect(problems).toEqual([]);
    expect(steps).toEqual([
      { do: "claude-uninstall", id: "lsp@official", keepData: false },
      { do: "claude-forget", id: "gone@ronny" },
      { do: "claude-marketplace-remove", name: "ronny" },
      { do: "codex-remove", id: "skills@matt" },
      { do: "antigravity-uninstall", name: "mobbin" },
    ]);
  });

  it("removes an unlisted plugin folder from T3's instance, and keeps a listed one", () => {
    const found = state();
    found.antigravity[1]?.plugins.set("mem0", "folder").set("stray", "folder");
    const { steps, problems } = planPlugins(inventory, found);
    expect(problems).toEqual([]);
    expect(steps.filter((step) => step.do === "antigravity-remove-dir")).toEqual([
      { do: "antigravity-remove-dir", folder: "/h/instance/config/plugins", name: "stray" },
    ]);
  });

  it("names a listed plugin that is missing or off", () => {
    const missing = state();
    missing.claude.enabled.set("mem0@mem0-plugins", false);
    missing.codex.plugins.delete("mem0@mem0-plugins");
    expect(planPlugins(inventory, missing).problems).toEqual([
      "Claude: plugin mem0@mem0-plugins isn't installed and on",
      "Codex: plugin mem0@mem0-plugins isn't installed and on",
    ]);
  });
});

describe("checking Antigravity's own report", () => {
  const inventory = parseInventory(`version = 1
[sources.mine]
folder = "~/src"
[sources.mine.skills]
alpha = { manual = true, agents = ["antigravity"] }
beta = { agents = ["antigravity"] }

[per-agent-skills.graphify]
claude = "~/.claude/skills/graphify"
codex = "~/.codex/skills/graphify"
antigravity = "~/.gemini/config/skills/graphify"
why = "test"

[plugins.mem0]
antigravity = "mem0"
why = "test"

[mcp.paper]
url = "https://mcp.paper.design/"
sign_in = "oauth"
antigravity = "own"

[servers-from-elsewhere]
t3 = ["t3-code"]
why = "test"
`);
  // T3 names an instance's folder by the SHA-256 of its id; the check thread runs on "antigravity".
  const instance = `.t3/userdata/providers/antigravity/${createHash("sha256").update("antigravity").digest("hex")}`;
  const at = (path: string) => join(home, instance, path);
  const report = (output: unknown, started?: Date) =>
    verify(
      home,
      inventory,
      { antigravity: { id: "t", output, started } },
      join(home, "checks"),
      process.env,
    );

  beforeEach(async () => {
    for (const name of ["alpha", "beta"]) {
      await put(`.agents/skills/${name}/SKILL.md`, skillMd(name, name === "alpha"));
      await mkdir(join(home, ".gemini/config/skills"), { recursive: true });
      await symlink(`../../../.agents/skills/${name}`, join(home, ".gemini/config/skills", name));
    }
    await put(".gemini/config/skills/graphify/SKILL.md", skillMd("graphify", true));
    await put(".gemini/config/plugins/mem0/skills/status/SKILL.md", skillMd("status"));
    await mkdir(at("config/plugins"), { recursive: true });
    await symlink(join(home, ".gemini/config/skills"), at("config/skills"));
    await symlink(join(home, ".gemini/config/plugins/mem0"), at("config/plugins/mem0"));
    await mkdir(at("antigravity-acp/builtin/skills/guide"), { recursive: true });
    await writeFile(at("antigravity-acp/builtin/skills/guide/SKILL.md"), skillMd("guide"));
  });

  const skill = (name: string, path: string) => ({ name, path: at(path) });
  const server = (name: string, eager = 2, lazy = 0) => ({ name, eager, lazy });
  const listing = () => ({
    skills: [
      skill("beta", "config/skills/beta/SKILL.md"),
      skill("status", "config/plugins/mem0/skills/status/SKILL.md"),
      skill("guide", "antigravity-acp/builtin/skills/guide/SKILL.md"),
    ],
    excludedSkills: [],
    mcpServers: [server("paper"), server("mem0_mem0"), server("t3-code")],
    t3CodeTools: ["delegate_task", "t3_thread_read"],
  });

  it("matches a report that holds the model's skills, its plugins' and its servers", async () => {
    expect(await report(listing())).toEqual([
      {
        agent: "antigravity",
        missing: [],
        unexplained: [],
        notConnected: [],
        ungoverned: ["guide"],
      },
    ]);
  });

  it("finds a manual-only skill offered to the model and a server that didn't load", async () => {
    const [found] = await report({
      ...listing(),
      skills: [...listing().skills, skill("alpha", "config/skills/alpha/SKILL.md")],
      mcpServers: [server("mem0_mem0"), server("t3-code")],
    });
    expect(found).toMatchObject({
      missing: ["server paper"],
      unexplained: ["skill alpha is manual-only, yet offered to the model"],
    });
  });

  it("names a skill left out for the context budget, a server with no tools, and a lost delegate_task", async () => {
    const [found] = await report({
      ...listing(),
      skills: listing().skills.filter((s) => s.name !== "beta"),
      excludedSkills: ["beta"],
      mcpServers: [server("paper", 0, 0), server("mem0_mem0"), server("t3-code", 4, 0)],
      t3CodeTools: ["t3_thread_read"],
    });
    expect(found).toMatchObject({
      missing: ["skill beta (left out to fit the agent's context budget)"],
      notConnected: [
        "paper: no tools",
        "t3-code: delegate_task is not among the tools it can call",
      ],
    });
  });

  it("misses t3-code when Antigravity omits it from its server list", async () => {
    const [found] = await report({
      ...listing(),
      mcpServers: [server("paper"), server("mem0_mem0")],
      t3CodeTools: [],
    });
    expect(found?.missing).toContain("server t3-code");
  });

  it("names a server whose tool cache is older than the session, though another instance's is new", async () => {
    const cache = at("antigravity-acp/mcp/paper");
    await mkdir(cache, { recursive: true });
    const before = new Date(Date.now() - 60_000);
    await utimes(cache, before, before);
    const elsewhere = join(
      home,
      ".t3/userdata/providers/antigravity/other/antigravity-acp/mcp/paper",
    );
    await mkdir(elsewhere, { recursive: true });
    const later = new Date(Date.now() + 60_000);
    await utimes(elsewhere, later, later);
    const [stale] = await report(listing(), new Date());
    expect(stale?.notConnected).toEqual([
      "paper: its tool cache is older than this session, so it didn't connect (an expired sign-in looks like this)",
    ]);
    await utimes(cache, new Date(), new Date());
    const [fresh] = await report(listing(), before);
    expect(fresh?.notConnected).toEqual([]);
  });

  it("reads tool caches from the checked instance alone", async () => {
    const started = new Date();
    const earlier = new Date(started.getTime() - 60_000);
    const later = new Date(started.getTime() + 60_000);
    const caches: [string, string, Date][] = [
      ["checked", "stale", earlier],
      ["other", "stale", later],
      ["other", "missing", later],
      ["checked", "fresh", later],
    ];
    for (const [folder, name, time] of caches) {
      const cache = join(home, folder, "antigravity-acp/mcp", name);
      await mkdir(cache, { recursive: true });
      await utimes(cache, time, time);
    }
    expect(
      await staleCaches(join(home, "checked"), ["stale", "missing", "fresh"], started),
    ).toEqual(["stale", "missing"]);
  });

  it("refuses a report naming a skill that isn't there", async () => {
    await expect(
      report({ ...listing(), skills: [skill("ghost", "config/skills/ghost/SKILL.md")] }),
    ).rejects.toThrow("Antigravity listed skill ghost at");
  });
});

describe("editing Codex's config.toml", () => {
  const owned = (path: string) => path.startsWith("/h/.agents/skills/");

  it("drops a whole app table, its comments, blank lines and dotted keys included", () => {
    const text = [
      "[features] # flags",
      "memories = false",
      "",
      "# the Linear app",
      "[apps.asdk_l]",
      "enabled = false",
      "",
      "# its tools",
      "tools.search = false",
      "",
      "[apps]",
      "x.enabled = false",
      "",
      "[profile]",
      "model = 'a'",
      "",
    ].join("\n");
    expect(withCodexApps("config.toml", text, false)).toBe(
      `[features] # flags\n# ChatGPT's apps stay off on this server (agent inventory)\napps = false\nmemories = false\n\n[profile]\nmodel = 'a'\n`,
    );
  });

  it("drops a whole owned skill entry, a comment inside it included", () => {
    const text = [
      "[[skills.config]]",
      "# owned",
      "path = '/h/.agents/skills/old/SKILL.md'",
      "",
      "enabled = false",
      "",
      "[[skills.config]]",
      'name = "plugin:x"',
      "enabled = false",
      "",
    ].join("\n");
    expect(withCodexOff("config.toml", text, owned, [])).toBe(
      `[[skills.config]]\nname = "plugin:x"\nenabled = false\n`,
    );
  });

  it("refuses an edit that would change more than it means to, and names no value", () => {
    // A multi-line string holding a line shaped like an app table's header.
    const text = 'note = """\n[apps.x]\nkeep = "SECRET"\n"""\n';
    expect(() => withCodexApps("config.toml", text, false)).toThrow(
      /^editing config\.toml would (change more than meant|leave it invalid); it is unchanged$/,
    );
  });
});

describe("what a plan leaves alone", () => {
  const inventory = parseInventory(`version = 1
[mcp.knip]
command = "npx"
sign_in = "none"
project = "~/repo"
claude = "t3"
codex = "t3"
antigravity = "t3"
[mcp.paper]
url = "https://mcp.paper.design/"
sign_in = "oauth"
antigravity = "own"
`);
  const knip: McpState["t3"][number] = {
    name: "knip",
    project: { id: "p1", folder: "" },
    enabled: true,
    transport: { kind: "stdio", command: "npx", args: [] },
    headers: [],
    env: [],
  };
  const paper = { kind: "web" as const, url: "https://mcp.paper.design/" };
  const state = (change: Partial<McpState>): McpState => ({
    projects: [],
    t3: [],
    claude: [],
    claudeOff: [],
    codex: [],
    codexApps: { on: true, tables: 0 },
    antigravity: [
      {
        file: "/h/.gemini/config/mcp_config.json",
        exists: true,
        servers: new Map([["paper", { transport: paper, disabled: false, extra: false }]]),
      },
    ],
    caches: [],
    ...change,
  });

  it("keeps T3's entry for a project it can't look up", () => {
    const { steps, problems } = planMcp(mcpPaths("/h", []), inventory, state({ t3: [knip] }));
    expect(steps).toEqual([]);
    expect(problems).toEqual(["mcp knip: T3 has no project for ~/repo"]);
  });

  it("hands a Claude entry its CLI can't reach to a person", () => {
    const { steps, problems } = planMcp(
      mcpPaths("/h", []),
      inventory,
      state({
        projects: [{ id: "p1", folder: "/h/repo" }],
        t3: [{ ...knip, project: { id: "p1", folder: "/h/repo" } }],
        claude: [
          {
            name: "old",
            folder: "/h/repo/sub",
            unreachable: "the folder is gone",
            hasSecretFields: false,
          },
        ],
      }),
    );
    expect(steps).toEqual([]);
    expect(problems).toEqual([
      "Claude keeps its own old for /h/repo/sub, which its CLI can't reach (the folder is gone); remove that entry from ~/.claude.json's projects with Claude closed",
    ]);
  });

  it("rewrites an Antigravity entry that holds more than its address", () => {
    const file = "/h/.gemini/config/mcp_config.json";
    const { steps } = planMcp(
      mcpPaths("/h", []),
      inventory,
      state({
        projects: [{ id: "p1", folder: "/h/repo" }],
        t3: [{ ...knip, project: { id: "p1", folder: "/h/repo" } }],
        antigravity: [
          {
            file,
            exists: true,
            servers: new Map([["paper", { transport: paper, disabled: false, extra: true }]]),
          },
        ],
      }),
    );
    expect(steps).toEqual([
      {
        do: "antigravity-write",
        file,
        servers: { paper: { serverUrl: "https://mcp.paper.design/" } },
      },
    ]);
  });
});

describe("plugins a person handles, and what rollback keeps", () => {
  const inventory = parseInventory(`version = 1
[plugins.mem0]
claude = "mem0@mem0-plugins"
antigravity = "mem0"
why = "test"
[marketplaces]
claude = ["mem0-plugins"]
`);
  const state = (): PluginState => ({
    claude: {
      installed: new Map([
        ["mem0@mem0-plugins", [{ scope: "user" }]],
        ["keyed@m", [{ scope: "user" }]],
        ["proj@m", [{ scope: "project", folder: "/h/repo" }]],
      ]),
      enabled: new Map([["mem0@mem0-plugins", true]]),
      marketplaces: new Set(["mem0-plugins", "m"]),
      extraMarketplaces: new Set(["ghost"]),
      keyInData: new Set(["keyed@m"]),
    },
    codex: { plugins: new Map(), marketplaces: new Set() },
    antigravity: [
      { folder: "/h/.gemini/config/plugins", plugins: new Map(), off: new Set(["mem0"]) },
      {
        folder: "/h/instance/config/plugins",
        plugins: new Map([
          ["mem0", "dangling"],
          ["stale", "dangling"],
        ]),
        off: new Set(),
      },
    ],
  });

  it("keeps a key in an uninstalled plugin's data, and names what only a person can do", () => {
    const { steps, problems } = planPlugins(inventory, state());
    expect(steps).toEqual([
      { do: "claude-uninstall", id: "keyed@m", keepData: true },
      { do: "claude-marketplace-forget", name: "ghost" },
      { do: "antigravity-unlink", folder: "/h/instance/config/plugins", name: "stale" },
    ]);
    expect(problems).toEqual([
      "Claude: plugin proj@m is installed for /h/repo (project scope); uninstall it there",
      "Antigravity: plugin mem0 isn't installed in T3's instance",
      "Antigravity: /h/.gemini/config/config.json switches plugin mem0 off",
    ]);
    const unlink: Step = { part: "plugins", step: steps[2]! };
    expect(undoFor([unlink]).antigravityPlugins).toEqual(["stale"]);
  });

  it("names a missing T3 instance instead of passing", () => {
    const none = { ...state(), antigravity: [] };
    expect(planPlugins(inventory, none).problems).toContain(
      "Antigravity: T3 has no Antigravity instance to load its plugins",
    );
  });

  it("puts back a plugin's data without touching the key it never copied", async () => {
    // mem0's data folder holds its key, which host-files lists as a secret.
    await put(".claude/plugins/data/mem0-mem0-plugins/api-key", "KEY");
    await put(".claude/plugins/data/mem0-mem0-plugins/notes", "before");
    const paths = await pathsFor(home);
    const undo = { ...undoFor([]), claudePlugins: ["mem0@mem0-plugins"] };
    const folder = await backup(paths, join(home, "backups", "b"), undo);
    await rm(join(home, ".claude/plugins/data/mem0-mem0-plugins/notes"));
    await rollback(paths, folder, process.env);
    const data = (name: string) =>
      readFile(join(home, ".claude/plugins/data/mem0-mem0-plugins", name), "utf8");
    expect(await data("api-key")).toBe("KEY");
    expect(await data("notes")).toBe("before");
  });

  it("removes nothing when the backup's archive doesn't read", async () => {
    await put(".claude/settings.json", "{}");
    const paths = await pathsFor(home);
    const folder = await backup(paths, join(home, "backups", "b"), undoFor([]));
    await writeFile(join(folder, "files.tar.zst"), "not an archive");
    await expect(rollback(paths, folder, process.env)).rejects.toThrow(/^tar --zstd -tf/);
    expect(await exists(".claude/settings.json")).toBe(true);
  });

  it("backs up a home with nothing in it, into a new folder each time", async () => {
    const paths = await pathsFor(home);
    const first = await backup(paths, join(home, "backups", "b"), undoFor([]));
    const second = await backup(paths, join(home, "backups", "b"), undoFor([]));
    expect([first, second]).toEqual([join(home, "backups", "b"), join(home, "backups", "b-2")]);
    expect(await rollback(paths, second, process.env)).toEqual({ differences: [], forAgent: [] });
  });

  it("keeps T3's switched-off entries in the calls that rebuild its list", async () => {
    await put(
      ".t3/userdata/settings.json",
      JSON.stringify({
        mcpServers: { a: { enabled: false, transport: { url: "https://a.example/" } } },
        projectSettingsOverrides: { p1: { mcpServers: { b: { enabled: false } } } },
      }),
    );
    const folder = await backup(await pathsFor(home), join(home, "backups", "b"), undoFor([]));
    const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
    expect(manifest.t3).toEqual([
      { name: "a", server: { url: "https://a.example/", enabled: false } },
      { name: "b", projectId: "p1", server: { enabled: false } },
    ]);
  });
});

describe("planning the skills a person handles", () => {
  const inventory = parseInventory(`version = 1
[sources.mine]
folder = "~/src"
[sources.mine.skills]
beta = {}
[per-agent-skills.graphify]
claude = "~/.claude/skills/graphify"
codex = "~/.codex/skills/graphify"
antigravity = "~/.gemini/config/skills/graphify"
manual = true
why = "test"
`);

  it("names a stray Codex skill, a missing or eager per-agent copy, a detached instance and a hidden skill", async () => {
    const instance = ".t3/userdata/providers/antigravity/abc";
    await put("src/beta/SKILL.md", skillMd("beta"));
    await put(".claude/skills/graphify/SKILL.md", skillMd("graphify", true));
    await put(".codex/skills/graphify/SKILL.md", skillMd("graphify"));
    await put(".codex/skills/rogue/SKILL.md", skillMd("rogue"));
    await put(".codex/skills/.system/builtin/SKILL.md", skillMd("builtin"));
    await put(`${instance}/config/skills/beta/SKILL.md`, skillMd("beta"));
    await put(`${instance}/config/skills.json`, JSON.stringify({ exclude: ["beta", "other"] }));
    const paths = await pathsFor(home);
    await apply(paths, inventory, process.env, () => {}, ["skills"]);
    expect((await plan(paths, inventory, ["skills"])).problems).toEqual([
      "graphify: the inventory says manual = true, codex's copy says false",
      "graphify: antigravity's copy at ~/.gemini/config/skills/graphify is missing",
      `${home}/.codex/skills/rogue is a skill the inventory doesn't list`,
      `${home}/${instance}/config/skills isn't a link to ${home}/.gemini/config/skills`,
      `${home}/${instance}/config/skills.json hides beta, which the inventory gives Antigravity`,
    ]);
  });
});

describe("a repo skill edited in place", () => {
  const commit = "a".repeat(40);
  const inventory = parseInventory(
    `version = 1\n[sources.x]\nrepo = "o/r"\ncommit = "${commit}"\n[sources.x.skills]\nx = {}\n`,
  );
  // The skills CLI records the git tree hash of the folder it installed.
  const treeHash = (folder: string) => {
    const store = join(home, "store");
    spawnSync("git", ["init", "--bare", "-q", store]);
    const env = {
      ...process.env,
      GIT_DIR: store,
      GIT_INDEX_FILE: join(home, "index"),
      GIT_WORK_TREE: folder,
    };
    spawnSync("git", ["add", "-A", "."], { env });
    return spawnSync("git", ["write-tree"], { env, encoding: "utf8" }).stdout.trim();
  };

  it("is named, while Codex's policy file apply adds is not", async () => {
    await put(".agents/skills/x/SKILL.md", skillMd("x"));
    const skillFolderHash = treeHash(join(home, ".agents/skills/x"));
    await put(
      ".agents/.skill-lock.json",
      JSON.stringify({ skills: { x: { source: "o/r", commit, skillFolderHash } } }),
    );
    const paths = await pathsFor(home);
    const problems = async () => (await plan(paths, inventory, ["skills"])).problems;

    await put(
      ".agents/skills/x/agents/openai.yaml",
      "policy:\n  allow_implicit_invocation: true\n",
    );
    expect(await problems()).toEqual([]);
    await put(".agents/skills/x/SKILL.md", `${skillMd("x")}\nA local edit.\n`);
    expect(await problems()).toEqual([
      `x: its files differ from o/r at aaaaaaa; delete ${home}/.agents/skills/x and run agents:apply to reinstall it`,
    ]);
  });

  it("hashes a folder as git does: modes, links, folder order and empty folders", async () => {
    const x = (path: string) => join(home, ".agents/skills/x", path);
    await put(".agents/skills/x/SKILL.md", skillMd("x"));
    await put(".agents/skills/x/a/inner.md", "inner");
    await put(".agents/skills/x/a-b.md", "dash");
    await put(".agents/skills/x/a.c", "dot");
    await put(".agents/skills/x/.gitignore", "ignored.md\n");
    await put(".agents/skills/x/scripts/run.sh", "#!/bin/sh\n");
    await chmod(x("scripts/run.sh"), 0o755);
    await symlink("a/inner.md", x("link.md"));
    await mkdir(x("empty"), { recursive: true });
    const skillFolderHash = treeHash(x(""));
    await put(
      ".agents/.skill-lock.json",
      JSON.stringify({ skills: { x: { source: "o/r", commit, skillFolderHash } } }),
    );
    const paths = await pathsFor(home);
    const problems = async () => (await plan(paths, inventory, ["skills"])).problems;
    const edited = [
      `x: its files differ from o/r at aaaaaaa; delete ${home}/.agents/skills/x and run agents:apply to reinstall it`,
    ];

    expect(await problems()).toEqual([]);
    await chmod(x("scripts/run.sh"), 0o644);
    expect(await problems()).toEqual(edited);
    await chmod(x("scripts/run.sh"), 0o755);
    await put(".agents/skills/x/ignored.md", "a file git add would skip");
    expect(await problems()).toEqual(edited);
  });
});

describe("Codex's skill switches", () => {
  const inventory = parseInventory(`version = 1
[sources.mine]
folder = "~/src"
[sources.mine.skills]
alpha = { agents = ["claude", "codex"] }
beta = { agents = ["antigravity"] }
`);
  const owned = (path: string) => path.startsWith("/h/.agents/skills/");

  beforeEach(async () => {
    await put("src/alpha/SKILL.md", skillMd("alpha"));
    await put("src/beta/SKILL.md", skillMd("beta"));
  });

  it("drops the last owned entry and converges, with no other entry left", async () => {
    await put(
      ".codex/config.toml",
      `[[skills.config]]\npath = "${home}/.agents/skills/alpha/SKILL.md"\nenabled = false\n`,
    );
    const everyAgent = parseInventory(
      'version = 1\n[sources.mine]\nfolder = "~/src"\n[sources.mine.skills]\nalpha = {}\n',
    );
    const paths = await pathsFor(home);
    await apply(paths, everyAgent, process.env, () => {}, ["skills"]);
    expect((await plan(paths, everyAgent, ["skills"])).steps).toEqual([]);
    expect(await readFile(join(home, ".codex/config.toml"), "utf8")).toBe("");
  });

  it("keeps an owned entry that switches a skill on, unless the inventory switches that one off", () => {
    const text = [
      "[[skills.config]]",
      'path = "/h/.agents/skills/on/SKILL.md"',
      "enabled = true",
      "",
      "[[skills.config]]",
      'path = "/h/.agents/skills/off/SKILL.md"',
      "enabled = true",
      "",
    ].join("\n");
    expect(withCodexOff("config.toml", text, owned, ["/h/.agents/skills/off/SKILL.md"])).toBe(
      '[[skills.config]]\npath = "/h/.agents/skills/on/SKILL.md"\nenabled = true\n\n[[skills.config]]\npath = "/h/.agents/skills/off/SKILL.md"\nenabled = false\n',
    );
  });

  it("clears an owned entry whose keys or header are quoted", () => {
    const text =
      '[["skills"."config"]]\n"path" = "/h/.agents/skills/alpha/SKILL.md"\n"enabled" = false\n';
    expect(withCodexOff("config.toml", text, owned, [])).toBe("");
  });

  it("clears and updates owned entries stored as an inline skills.config array", () => {
    const inlineSection =
      '[skills]\nconfig = [{ path = "/h/.agents/skills/alpha/SKILL.md", enabled = false }]\n';
    expect(withCodexOff("config.toml", inlineSection, owned, [])).toBe("");

    const mixedTop =
      'skills = { extra = true, config = [{ path = "/h/.agents/skills/alpha/SKILL.md", enabled = false }, { name = "keep", enabled = false }] }\n';
    const updated = withCodexOff("config.toml", mixedTop, owned, [
      "/h/.agents/skills/beta/SKILL.md",
    ]);
    expect(updated).toContain("extra = true");
    expect(updated).toContain('name = "keep"');
    expect(updated).toContain('path = "/h/.agents/skills/beta/SKILL.md"');
    expect(updated).not.toContain("/alpha/");
  });

  it("names a skill Codex or T3 switches off by name, though the inventory gives it out", async () => {
    await put(
      ".codex/config.toml",
      '[[skills.config]]\nname = "alpha"\nenabled = false\n\n[[skills.config]]\nname = "beta"\nenabled = false\n',
    );
    await put(
      ".t3/userdata/settings.json",
      JSON.stringify({
        disabledSkills: ["Alpha", "beta"],
        projectSettingsOverrides: { p1: { disabledSkills: { alpha: true, beta: false } } },
      }),
    );
    const paths = await pathsFor(home);
    await apply(paths, inventory, process.env, () => {}, ["skills"]);
    expect((await plan(paths, inventory, ["skills"])).problems).toEqual([
      `${home}/.codex/config.toml switches alpha off by name, though the inventory gives it to Codex; remove that [[skills.config]] entry`,
      "T3's settings switch alpha off everywhere (disabledSkills), though the inventory gives it to claude and codex; switch it back on in T3's settings",
      "T3's settings switch alpha off in project p1 (disabledSkills), though the inventory gives it to claude and codex; switch it back on in T3's settings",
    ]);
  });
});

describe("a SKILL.md's front matter", () => {
  it.each([
    ["CRLF line endings", "---\r\nname: x\r\ndisable-model-invocation: true\r\n---\r\n# x\r\n"],
    ["a byte order mark", "\uFEFF---\nname: x\ndisable-model-invocation: true\n---\n"],
    ["spaces after a fence", "---  \nname: x\ndisable-model-invocation: true\n--- \n"],
    ["a comment after the value", "---\ndisable-model-invocation: true # typed only\n---\n"],
    ["a quoted true", '---\ndisable-model-invocation: "true"\n---\n'],
  ])("reads a manual skill with %s", (_, text) => {
    expect(saysManual(text)).toBe(true);
  });

  it("reads nothing from the body, nor from a block that doesn't parse", () => {
    const body = "---\ndescription: x\n---\n\nname: hijacked\ndisable-model-invocation: true\n";
    expect(parseFrontMatter(body)).toEqual({ description: "x" });
    expect(saysManual(body)).toBe(false);
    expect(parseFrontMatter("---\nname: [unclosed\n---\n")).toEqual({});
    expect(parseFrontMatter("---\nname: *missing\n---\n")).toEqual({});
    expect(saysManual("disable-model-invocation: true\n")).toBe(false);
  });

  it("gives a Claude skill no path from a name in its body", async () => {
    await put(
      ".claude/skills/plain/SKILL.md",
      "---\ndescription: x\n---\n\nname: hijacked-skill\n",
    );
    await put(
      ".t3/userdata/logs/provider/events.t1.log",
      `${JSON.stringify({ type: "system", subtype: "init", cwd: home, skills: ["hijacked-skill", "plain"], mcp_servers: [], plugins: [] })}\n`,
    );
    const [report] = await verify(
      home,
      parseInventory("version = 1\n"),
      { claude: { id: "t1" } },
      home,
      process.env,
    );
    expect(report).toMatchObject({
      unexplained: ["skill plain (.claude/skills/plain/SKILL.md)"],
      ungoverned: ["hijacked-skill"],
    });
  });
});

describe("skill folders with nothing to load", () => {
  it("removes a folder with no SKILL.md, refetches an npm source without one, and links nothing missing", async () => {
    const inventory = parseInventory(`version = 1
[sources.n]
npm = "fake-pkg@1.0.0"
path = "skill"
[sources.n.skills]
gamma = {}
[sources.mine]
folder = "~/src"
[sources.mine.skills]
delta = {}
`);
    await put(".agents/skills/orphan-dir/README.md", "junk");
    await put(".agents/skills/README.md", "keep ordinary top-level files");
    await mkdir(join(home, "skill-sources/npm/fake-pkg@1.0.0"), { recursive: true });
    await mkdir(join(home, "src"), { recursive: true });
    const { steps, problems } = await plan(await pathsFor(home), inventory, ["skills"]);
    expect(steps.map(({ step }) => step)).toEqual([
      {
        do: "fetch-npm",
        pkg: "fake-pkg@1.0.0",
        path: "skill",
        into: join(home, "skill-sources/npm/fake-pkg@1.0.0"),
      },
      { do: "remove", skill: "orphan-dir", tracked: false },
    ]);
    expect(problems).toEqual([`delta: ${home}/src has no delta/SKILL.md`]);
  });
});

describe("comparing a session with the inventory", () => {
  const inventory = parseInventory(`version = 1
[sources.mine]
folder = "~/src"
[sources.mine.skills]
retro = {}
[plugins.mem0]
claude = "mem0@mem0-plugins"
codex = "mem0@mem0-plugins"
why = "test"
[mcp.paper]
url = "https://mcp.paper.design/"
sign_in = "oauth"
claude = "t3"
codex = "t3"
antigravity = "own"
`);
  const loaded = (change: Partial<Loaded>): Loaded => ({
    skills: [{ name: "retro", path: "/h/.agents/skills/retro/SKILL.md" }],
    servers: [{ name: "paper", status: "connected" }],
    plugins: ["mem0@mem0-plugins"],
    ...change,
  });
  const check = (agent: "claude" | "codex" | "antigravity", change: Partial<Loaded>) =>
    compare(agent, inventory, loaded(change), "/h", "/h/checks");

  it("fails Claude with no plugins loaded and a server still pending", () => {
    expect(
      check("claude", { plugins: [], servers: [{ name: "paper", status: "pending" }] }),
    ).toMatchObject({
      missing: ["plugin mem0@mem0-plugins"],
      notConnected: ["paper: pending"],
    });
  });

  it("fails an unlisted plugin's skill that shares a listed skill's name", () => {
    const rogue = { name: "retro", plugin: "rogue@market" };
    expect(check("claude", { skills: [...loaded({}).skills, rogue] }).unexplained).toEqual([
      "skill retro (plugin rogue@market)",
    ]);
  });

  it("finds Codex's listed plugin by its skills, and misses it without them", () => {
    const fromPlugin = { name: "mem0:status", plugin: "mem0@mem0-plugins" };
    const servers = [{ name: "paper", status: "ready" }];
    expect(
      check("codex", { plugins: [], servers, skills: [...loaded({}).skills, fromPlugin] }).missing,
    ).toEqual([]);
    expect(check("codex", { plugins: [], servers }).missing).toEqual(["plugin mem0"]);
  });

  it("governs a T3 instance's own skill folder", () => {
    const path = "/h/.t3/userdata/providers/antigravity/abc/config/skills/rogue/SKILL.md";
    expect(
      check("antigravity", { skills: [...loaded({}).skills, { name: "rogue", path }], plugins: [] })
        .unexplained,
    ).toEqual([
      "skill rogue (.t3/userdata/providers/antigravity/abc/config/skills/rogue/SKILL.md)",
    ]);
  });
});

describe("the snapshot's redaction", () => {
  it("hides URL credentials and the values of secret flags", () => {
    expect(
      redact({
        url: "https://user:pass@example.com/mcp?key=abc&x=1",
        args: ["-y", "pkg", "--api-key", "abc", "--token=def", "--verbose"],
      }),
    ).toEqual({
      url: "https://<secret>@example.com/mcp?key=<secret>&x=<secret>",
      args: ["-y", "pkg", "--api-key", "<secret>", "--token=<secret>", "--verbose"],
    });
  });
});

describe("the apply command", () => {
  const run = (inventory: string) => {
    const file = join(home, "inventory.toml");
    return writeFile(file, inventory).then(() =>
      spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "src/tools/agent-inventory/cli.ts",
          "apply",
          "--home",
          home,
          "--inventory",
          file,
        ],
        { encoding: "utf8", env: { ...process.env, HOME: home } },
      ),
    );
  };

  it("makes no backup when only T3's list differs, and exits 1 while an agent's call remains", async () => {
    await put(
      ".t3/userdata/settings.json",
      JSON.stringify({ mcpServers: { old: { transport: { url: "https://old.example/" } } } }),
    );
    const t3Only = await run("version = 1\n");
    expect(t3Only.stdout).toContain("nothing to change on this machine");
    expect(t3Only.stdout).toContain('{"name":"old","server":null}');
    expect(t3Only.stdout).not.toContain("backup:");
    expect(t3Only.status).toBe(1);
    expect(await exists("server-docs/backups")).toBe(false);

    const problem = await run(
      'version = 1\n[sources.mine]\nfolder = "~/nowhere"\n[sources.mine.skills]\nx = {}\n',
    );
    expect(problem.stdout).toContain("needs a person: x: ");
    expect(problem.status).toBe(1);

    await put("src/x/SKILL.md", skillMd("x"));
    const both = await run(
      'version = 1\n[sources.mine]\nfolder = "~/src"\n[sources.mine.skills]\nx = { agents = ["codex"] }\n',
    );
    expect(both.stdout).toContain("this machine matches the inventory, apart from T3's list");
    expect(both.stdout).toContain('{"name":"old","server":null}');
    expect(both.status).toBe(1);
    expect(await readdir(join(home, "server-docs", "backups"))).toHaveLength(1);
  });
});

describe("the secret perimeter", () => {
  const instance = ".t3/userdata/providers/antigravity/abc";

  it("refuses a config that leads to agy's plugin secrets or into T3's settings, and reads T3's settings directly", async () => {
    await put(".config/antigravity/plugin-secrets.json", '{"token":"SECRET"}');
    await put(".t3/userdata/settings.json", JSON.stringify({ mcpServers: {} }));
    await mkdir(join(home, ".codex"), { recursive: true });
    await symlink(
      join(home, ".config/antigravity/plugin-secrets.json"),
      join(home, ".codex/config.toml"),
    );
    await expect(readConfig(home, join(home, ".codex/config.toml"))).rejects.toThrow(
      "leads to a key or token file",
    );
    await mkdir(join(home, instance, "config"), { recursive: true });
    await symlink(
      join(home, ".t3/userdata/settings.json"),
      join(home, instance, "config/mcp_config.json"),
    );
    await expect(readConfig(home, join(home, instance, "config/mcp_config.json"))).rejects.toThrow(
      "leads to a key or token file",
    );
    expect(await readConfig(home, join(home, ".t3/userdata/settings.json"))).toBe(
      JSON.stringify({ mcpServers: {} }),
    );
    const linkedHome = join(home, "linked-home");
    await symlink(home, linkedHome);
    expect(await readConfig(linkedHome, join(linkedHome, ".t3/userdata/settings.json"))).toBe(
      JSON.stringify({ mcpServers: {} }),
    );
    await rm(linkedHome);
    expect(await secretPaths(home, [])).toEqual(
      expect.arrayContaining([
        join(home, ".config/antigravity"),
        join(home, ".config/antigravity/plugin-secrets.json"),
        join(home, ".t3/userdata/settings.json"),
      ]),
    );
  });

  it("checks a link before reading it, and names a file that doesn't parse without quoting it", async () => {
    await put(".config/antigravity/plugin-secrets.json", "RAW_NON_JSON_SECRET");
    await mkdir(join(home, ".t3/userdata"), { recursive: true });
    await symlink(
      join(home, ".config/antigravity/plugin-secrets.json"),
      join(home, ".t3/userdata/settings.json"),
    );
    expect(await snapshot(home)).toContain("~/.t3/userdata/settings.json\tsecret, not read");

    await put(".claude.json", "RAW_NON_JSON_NOTES");
    const failed = await snapshot(home).catch((error: Error) => error.message);
    expect(failed).toBe("~/.claude.json does not parse");
  });

  it("lists T3's switched-off skills, so a rollback names them", async () => {
    const settings = (off: unknown) =>
      put(
        ".t3/userdata/settings.json",
        JSON.stringify({
          disabledSkills: off,
          projectSettingsOverrides: { p1: { disabledSkills: { beta: true } } },
          sourceControlHosts: { github: { token: "SECRET" } },
        }),
      );
    await settings([]);
    const paths = await pathsFor(home);
    const folder = await backup(paths, join(home, "backups", "b"), undoFor([]));
    const listed = await snapshot(home);
    expect(listed).toContain(
      '~/.t3/userdata/settings.json#projectSettingsOverrides.p1.disabledSkills\tconfig\t{"beta":true}',
    );
    expect(listed.join("\n")).not.toContain("SECRET");
    await settings(["alpha"]);
    expect((await rollback(paths, folder, process.env)).differences).toEqual([
      '+ ~/.t3/userdata/settings.json#disabledSkills\tconfig\t["alpha"]',
    ]);
  });
});

describe("a backup", () => {
  const backups = () => join(home, "backups");

  it("is a zstd archive only its owner reads, moved into place whole", async () => {
    await put(".claude/settings.json", "{}");
    const paths = await pathsFor(home);
    const folder = await backup(paths, join(backups(), "b"), undoFor([]));
    expect((await readdir(folder)).sort()).toEqual([
      "files.tar.zst",
      "manifest.json",
      "snapshot.txt",
    ]);
    for (const name of await readdir(folder))
      expect((await lstat(join(folder, name))).mode & 0o777).toBe(0o600);
    expect(await readdir(backups())).toEqual(["b"]);
  });

  it("leaves no folder behind when the archive fails", async () => {
    await put(".agents/skills/x/SKILL.md", skillMd("x"));
    const paths = await pathsFor(home);
    await chmod(join(home, ".agents/skills/x"), 0o000);
    const failed = await backup(paths, join(backups(), "b"), undoFor([])).catch(
      (error: Error) => error.message,
    );
    await chmod(join(home, ".agents/skills/x"), 0o755);
    expect(failed).toMatch(/^tar --zstd -cpf/);
    expect(await readdir(backups())).toEqual([]);
  });

  it("rolls back from a plain tar made before zstd", async () => {
    await put(".claude/settings.json", '{"before":true}');
    const paths = await pathsFor(home);
    const folder = await backup(paths, join(backups(), "b"), undoFor([]));
    const unpacked = spawnSync("zstd", ["-d", "-q", "--rm", join(folder, "files.tar.zst")]);
    expect(unpacked.status).toBe(0);
    await put(".claude/settings.json", '{"after":true}');
    expect(await rollback(paths, folder, process.env)).toEqual({ differences: [], forAgent: [] });
    expect(await readFile(join(home, ".claude/settings.json"), "utf8")).toBe('{"before":true}');
  });

  it("keeps the OAuth client T3 holds for a server, its secret by reference", async () => {
    await put(
      ".t3/userdata/settings.json",
      JSON.stringify({
        mcpServers: {
          g: {
            transport: { url: "https://g.example/", oauth: { clientId: "id", clientSecret: "S" } },
          },
          h: { transport: { url: "https://h.example/", oauth: { clientId: "open" } } },
        },
      }),
    );
    const folder = await backup(await pathsFor(home), join(backups(), "b"), undoFor([]));
    const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8"));
    expect(manifest.t3).toEqual([
      {
        name: "g",
        server: {
          url: "https://g.example/",
          oauth: { clientId: "id", clientSecret: { stored: true } },
        },
      },
      { name: "h", server: { url: "https://h.example/", oauth: { clientId: "open" } } },
    ]);

    await put(
      ".t3/userdata/settings.json",
      JSON.stringify({
        mcpServers: {
          g: {
            transport: {
              url: "https://g.example/",
              oauth: { clientId: "other-id", clientSecret: "S2" },
            },
          },
        },
      }),
    );
    const swapped = await rollback(await pathsFor(home), folder, process.env);
    expect(swapped.forAgent).toEqual([
      {
        name: "g",
        server: {
          url: "https://g.example/",
          oauth: {
            clientId: "id",
            clientSecret: { secretRef: "<secretRef from request_secret>" },
          },
        },
      },
      { name: "h", server: { url: "https://h.example/", oauth: { clientId: "open" } } },
    ]);

    await put(".t3/userdata/settings.json", JSON.stringify({ mcpServers: {} }));
    const restored = await rollback(await pathsFor(home), folder, process.env);
    expect(restored.forAgent).toEqual([
      {
        name: "g",
        server: {
          url: "https://g.example/",
          oauth: {
            clientId: "id",
            clientSecret: { secretRef: "<secretRef from request_secret>" },
          },
        },
      },
      { name: "h", server: { url: "https://h.example/", oauth: { clientId: "open" } } },
    ]);
  });

  it("excludes secrets from the archive and preserves rotated secrets on rollback under a symlinked home", async () => {
    const parent = await mkdtemp(join(tmpdir(), "agent-inventory-link-home-"));
    try {
      const linked = join(parent, "home-link");
      await symlink(home, linked);
      await put(".claude/plugins/data/mem0-mem0-plugins/api-key", "secret-v1");
      await put(".claude/plugins/data/mem0-mem0-plugins/state.json", '{"ok":true}');
      const undo = { ...undoFor([]), claudePlugins: ["mem0@mem0-plugins"] };
      const folder = await backup(await pathsFor(linked), join(backups(), "sym"), undo);
      const listing = spawnSync("tar", ["--zstd", "-tf", join(folder, "files.tar.zst")], {
        encoding: "utf8",
      });
      expect(listing.status).toBe(0);
      expect(listing.stdout).toContain(".claude/plugins/data/mem0-mem0-plugins/state.json");
      expect(listing.stdout).not.toContain("api-key");

      const vaultKey = join(parent, "vault-mem0-key");
      await writeFile(vaultKey, "secret-v2");
      await rm(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await symlink(vaultKey, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await put(".claude/plugins/data/mem0-mem0-plugins/state.json", '{"ok":false}');
      await rollback(await pathsFor(linked), folder, process.env);
      expect(
        (
          await lstat(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"))
        ).isSymbolicLink(),
      ).toBe(true);
      expect(
        await readFile(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"), "utf8"),
      ).toBe("secret-v2");
      expect(
        await readFile(join(home, ".claude/plugins/data/mem0-mem0-plugins/state.json"), "utf8"),
      ).toBe('{"ok":true}');

      const archivedFile = join(home, ".claude/plugins/data/mem0-mem0-plugins/state.json");
      await writeFile(archivedFile, "secret-v3-in-archived-file");
      await rm(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await symlink(archivedFile, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await rollback(await pathsFor(linked), folder, process.env);
      expect(await readFile(archivedFile, "utf8")).toBe("secret-v3-in-archived-file");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("does not overwrite a credential rotated to an archived file behind a symlinked parent", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-ext-gemini-"));
    try {
      await writeFile(join(external, "mcp_config.json"), '{"mcpServers":{}}\n');
      await mkdir(join(home, ".gemini"), { recursive: true });
      await symlink(external, join(home, ".gemini/config"));
      await put(".claude/plugins/data/mem0-mem0-plugins/api-key", "secret-v1");
      const paths = await pathsFor(home);
      const folder = await backup(paths, join(backups(), "parent-link"), undoFor([]));

      const rotatedTarget = join(external, "mcp_config.json");
      await writeFile(rotatedTarget, "ROTATED_CREDENTIAL_CONTENT");
      await rm(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await symlink(rotatedTarget, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));

      expect(await rollback(paths, folder, process.env)).toMatchObject({ forAgent: [] });
      expect(await readFile(rotatedTarget, "utf8")).toBe("ROTATED_CREDENTIAL_CONTENT");
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  it("restores a symlinked Codex config target inside an excluded keep subtree and an external Antigravity cache", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-ext-cache-"));
    try {
      const keptTarget = join(home, ".claude/skills/synced/codex.toml");
      await put(".claude/skills/synced/codex.toml", 'model = "kept"\n');
      await mkdir(join(home, ".codex"), { recursive: true });
      await symlink(keptTarget, join(home, ".codex/config.toml"));

      const extCache = join(external, "dir/mcp");
      await mkdir(join(extCache, "stale"), { recursive: true });
      await writeFile(join(extCache, "stale/tool.json"), '{"name":"tool"}');
      await writeFile(join(extCache, "stale/other.json"), '{"name":"other"}');
      await mkdir(join(home, ".gemini/antigravity-cli"), { recursive: true });
      await symlink(extCache, join(home, ".gemini/antigravity-cli/mcp"));

      const inventory = parseInventory(`version = 1
[mcp.linear]
url = "https://mcp.linear.app/mcp"
sign_in = "oauth"
codex = "own"
`);
      const paths = await pathsFor(home);
      const first = await plan(paths, inventory, ["mcp"]);
      const folder = await backup(paths, join(backups(), "ext"), undoFor(first.steps));
      await apply(paths, inventory, process.env, () => {}, ["mcp"]);
      expect(await readFile(keptTarget, "utf8")).toContain("[mcp_servers.linear]");
      expect(await lstat(join(extCache, "stale/tool.json")).catch(() => undefined)).toBeUndefined();

      expect(await rollback(paths, folder, process.env)).toEqual({ differences: [], forAgent: [] });
      expect(await readFile(keptTarget, "utf8")).toBe('model = "kept"\n');
      expect(await readFile(join(extCache, "stale/tool.json"), "utf8")).toBe('{"name":"tool"}');

      const redirected = join(external, "redirected");
      await mkdir(join(redirected, "mcp/stale"), { recursive: true });
      const rotatedCacheFile = join(redirected, "mcp/stale/tool.json");
      await writeFile(rotatedCacheFile, "ROTATED_CACHE_SECRET");
      await writeFile(join(redirected, "mcp/stale/other.json"), '{"name":"mutated"}');
      await rm(join(external, "dir"), { recursive: true, force: true });
      await symlink(redirected, join(external, "dir"));
      await put(".claude/plugins/data/mem0-mem0-plugins/api-key", "old");
      await rm(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await symlink(rotatedCacheFile, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await rollback(paths, folder, process.env);
      expect(await readFile(rotatedCacheFile, "utf8")).toBe("ROTATED_CACHE_SECRET");
      expect(await readFile(join(redirected, "mcp/stale/other.json"), "utf8")).toBe(
        '{"name":"other"}',
      );
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  it("excludes literal bracketed secret paths without globbing siblings and recovers from a symlink loop", async () => {
    await put(".agents/skills/x/SKILL.md", skillMd("x"));
    await put(".agents/skills/x/[a].txt", "before-bracket");
    await put(".agents/skills/x/a.txt", "before-plain");
    await put(".agents/skills/x/loop-a", "before-loop");
    await put(".claude/plugins/data/mem0-mem0-plugins/api-key", "secret-v1");
    const paths = await pathsFor(home);
    const folder = await backup(paths, join(backups(), "literal"), undoFor([]));

    const bracketFile = join(home, ".agents/skills/x/[a].txt");
    await writeFile(bracketFile, "ROTATED_BRACKET_SECRET");
    await writeFile(join(home, ".agents/skills/x/a.txt"), "mutated-plain");
    await rm(join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
    await symlink(bracketFile, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
    await rm(join(home, ".agents/skills/x/loop-a"));
    await symlink(join(home, ".agents/skills/x/loop-b"), join(home, ".agents/skills/x/loop-a"));
    await symlink(join(home, ".agents/skills/x/loop-a"), join(home, ".agents/skills/x/loop-b"));

    await rollback(paths, folder, process.env);
    expect(await readFile(bracketFile, "utf8")).toBe("ROTATED_BRACKET_SECRET");
    expect(await readFile(join(home, ".agents/skills/x/a.txt"), "utf8")).toBe("before-plain");
    expect(await readFile(join(home, ".agents/skills/x/loop-a"), "utf8")).toBe("before-loop");
  });

  it("stops before deleting files when scanning an archive member hits a permission error", async () => {
    await put(".agents/skills/keep/SKILL.md", skillMd("keep"));
    await put(".claude/skills/unreadable/SKILL.md", skillMd("unreadable"));
    const paths = await pathsFor(home);
    const folder = await backup(paths, join(backups(), "eacces"), undoFor([]));

    await put(".agents/skills/keep/extra.txt", "live-work");
    const locked = join(home, ".claude/skills/unreadable");
    await chmod(locked, 0o000);
    try {
      await expect(rollback(paths, folder, process.env)).rejects.toMatchObject({ code: "EACCES" });
      expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe("live-work");
    } finally {
      await chmod(locked, 0o755);
    }
  });

  const makeExternalBackupFixture = async (
    prefix: string,
    cacheFile = "tool.json",
    body = "{}",
  ) => {
    const external = await mkdtemp(join(tmpdir(), prefix));
    const linkedDir = join(external, "linked");
    const cacheDir = join(external, "cache-parent");
    await mkdir(linkedDir, { recursive: true });
    await writeFile(join(linkedDir, "codex.toml"), 'model = "x"\n');
    await mkdir(join(home, ".codex"), { recursive: true });
    await symlink(join(linkedDir, "codex.toml"), join(home, ".codex/config.toml"));
    await mkdir(join(cacheDir, "mcp/stale"), { recursive: true });
    await writeFile(join(cacheDir, "mcp/stale", cacheFile), body);
    await mkdir(join(home, ".gemini/antigravity-cli"), { recursive: true });
    await symlink(join(cacheDir, "mcp"), join(home, ".gemini/antigravity-cli/mcp"));
    await put(".agents/skills/keep/SKILL.md", skillMd("keep"));
    const paths = await pathsFor(home);
    const folder = await backup(paths, join(backups(), prefix), {
      ...undoFor([]),
      prunedAntigravityCaches: [join(home, ".gemini/antigravity-cli/mcp/stale")],
    });
    await put(".agents/skills/keep/extra.txt", "live-work");
    return {
      external,
      linkedDir,
      cacheDir,
      liveStale: join(cacheDir, "mcp/stale"),
      savedCache: join(folder, "caches/0"),
      paths,
      folder,
    };
  };

  it("aborts before deleting files when a linked target, cache parent, live cache, or saved cache is 0000", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-perm-dest-");
    try {
      for (const target of [
        fixture.linkedDir,
        fixture.cacheDir,
        fixture.liveStale,
        fixture.savedCache,
      ]) {
        await chmod(target, 0o000);
        try {
          await expect(rollback(fixture.paths, fixture.folder, process.env)).rejects.toMatchObject({
            code: "EACCES",
          });
          expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe(
            "live-work",
          );
        } finally {
          await chmod(target, 0o755);
        }
      }
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("aborts before cleanup when a 0400 saved cache dir sits behind a live symlink to a protected dir", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-0400-saved-");
    try {
      await mkdir(join(fixture.savedCache, "sub/deep"), { recursive: true });
      await writeFile(join(fixture.savedCache, "sub/child.json"), "{}");
      await writeFile(join(fixture.savedCache, "sub/deep/leaf.json"), "{}");
      const protectedOutside = join(fixture.external, "protected-dir");
      await mkdir(protectedOutside, { recursive: true });
      await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
      await symlink(protectedOutside, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await symlink(protectedOutside, join(fixture.liveStale, "sub"));

      for (const dir of [join(fixture.savedCache, "sub"), join(fixture.savedCache, "sub/deep")]) {
        await chmod(dir, 0o400);
        try {
          await expect(rollback(fixture.paths, fixture.folder, process.env)).rejects.toMatchObject({
            code: "EACCES",
          });
          expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe(
            "live-work",
          );
        } finally {
          await chmod(dir, 0o755);
        }
      }
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("aborts before cleanup when a non-empty live cache directory is read-only (0500)", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-0500-live-");
    try {
      await chmod(fixture.liveStale, 0o500);
      try {
        await expect(rollback(fixture.paths, fixture.folder, process.env)).rejects.toMatchObject({
          code: "EACCES",
        });
        expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe(
          "live-work",
        );
      } finally {
        await chmod(fixture.liveStale, 0o755);
      }
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("skips a protected 0000 cache subtree and still removes an empty 0000 live directory", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-protected-0000-");
    const emptyLocked = join(home, ".agents/skills/empty-locked");
    const protectedSub = join(fixture.liveStale, "sub");
    try {
      await mkdir(join(fixture.savedCache, "sub"), { recursive: true });
      await writeFile(join(fixture.savedCache, "sub/child.json"), "{}");
      await mkdir(emptyLocked, { recursive: true });
      await chmod(emptyLocked, 0o000);
      await mkdir(protectedSub, { recursive: true });
      await writeFile(join(protectedSub, "child.json"), "KEEP");
      await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
      await symlink(protectedSub, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await chmod(protectedSub, 0o000);
      try {
        await expect(rollback(fixture.paths, fixture.folder, process.env)).resolves.toMatchObject({
          forAgent: [],
        });
      } finally {
        await chmod(protectedSub, 0o755);
        await chmod(emptyLocked, 0o755).catch(() => {});
      }
      expect(await readFile(join(protectedSub, "child.json"), "utf8")).toBe("KEEP");
      await expect(lstat(emptyLocked)).rejects.toThrow();
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("restores into a writable subdirectory beneath a retained 0500 cache directory", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-0500-merge-");
    const protectedSub = join(fixture.liveStale, "sub");
    try {
      await rm(join(fixture.liveStale, "tool.json"), { force: true });
      await rm(join(fixture.savedCache, "tool.json"), { force: true });
      await mkdir(join(fixture.savedCache, "sub"), { recursive: true });
      await writeFile(join(fixture.savedCache, "sub/ordinary.json"), "RESTORED");
      await mkdir(protectedSub, { recursive: true });
      await writeFile(join(protectedSub, "ordinary.json"), "DRIFT");
      await writeFile(join(protectedSub, "secret.json"), "ROTATED");
      await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
      await symlink(
        join(protectedSub, "secret.json"),
        join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"),
      );
      await chmod(fixture.liveStale, 0o500);
      try {
        await expect(rollback(fixture.paths, fixture.folder, process.env)).resolves.toMatchObject({
          forAgent: [],
        });
      } finally {
        await chmod(fixture.liveStale, 0o755);
      }
      expect(await readFile(join(protectedSub, "ordinary.json"), "utf8")).toBe("RESTORED");
      expect(await readFile(join(protectedSub, "secret.json"), "utf8")).toBe("ROTATED");
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("aborts before cleanup when a saved cache file collides with a retained live directory", async () => {
    const fixture = await makeExternalBackupFixture(
      "agent-inventory-cache-eisdir-",
      "item",
      "saved-file",
    );
    try {
      await rm(join(fixture.liveStale, "item"));
      await mkdir(join(fixture.liveStale, "item"), { recursive: true });
      await writeFile(join(fixture.liveStale, "item/secret"), "KEEP_ME");
      await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
      await symlink(
        join(fixture.liveStale, "item/secret"),
        join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"),
      );
      await expect(rollback(fixture.paths, fixture.folder, process.env)).rejects.toMatchObject({
        code: "EISDIR",
      });
      expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe("live-work");
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("aborts before cleanup when a linked config target has become a directory", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-linked-eisdir-");
    try {
      await rm(join(fixture.linkedDir, "codex.toml"));
      await mkdir(join(fixture.linkedDir, "codex.toml"));
      await expect(rollback(fixture.paths, fixture.folder, process.env)).rejects.toMatchObject({
        code: "EISDIR",
      });
      expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe("live-work");
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("aborts before cleanup when a missing archived config sits under a 0500 parent", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-0500-parent-");
    try {
      await rm(join(home, ".codex/config.toml"));
      await chmod(join(home, ".codex"), 0o500);
      try {
        await expect(rollback(fixture.paths, fixture.folder, process.env)).rejects.toMatchObject({
          code: "EACCES",
        });
        expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe(
          "live-work",
        );
      } finally {
        await chmod(join(home, ".codex"), 0o755);
      }
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("preserves inode and special mode bits (03000) of an empty locked dir on aborted preflight", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-03000-meta-");
    const emptySpecial = join(home, ".agents/skills/empty-special");
    const nonEmptyLocked = join(home, ".agents/skills/nonempty-locked");
    try {
      await mkdir(emptySpecial);
      await chmod(emptySpecial, 0o3000);
      const beforeIno = (await lstat(emptySpecial)).ino;
      await mkdir(nonEmptyLocked);
      await writeFile(join(nonEmptyLocked, "file.txt"), "stay");
      await chmod(nonEmptyLocked, 0o000);
      try {
        await expect(rollback(fixture.paths, fixture.folder, process.env)).rejects.toMatchObject({
          code: "EACCES",
        });
        const afterStats = await lstat(emptySpecial);
        expect(afterStats.ino).toBe(beforeIno);
        expect(afterStats.mode & 0o7777).toBe(0o3000);
        expect(await readFile(join(home, ".agents/skills/keep/extra.txt"), "utf8")).toBe(
          "live-work",
        );
      } finally {
        await chmod(nonEmptyLocked, 0o755);
        await chmod(emptySpecial, 0o755);
      }
    } finally {
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("restores an archived directory that was emptied and set to 0000", async () => {
    const fixture = await makeExternalBackupFixture("agent-inventory-empty-0000-restore-");
    try {
      await rm(join(home, ".agents/skills/keep/SKILL.md"));
      await rm(join(home, ".agents/skills/keep/extra.txt"));
      await chmod(join(home, ".agents/skills/keep"), 0o000);
      await expect(rollback(fixture.paths, fixture.folder, process.env)).resolves.toMatchObject({
        forAgent: [],
      });
      expect(await readFile(join(home, ".agents/skills/keep/SKILL.md"), "utf8")).toBe(
        skillMd("keep"),
      );
    } finally {
      await chmod(join(home, ".agents/skills/keep"), 0o755).catch(() => {});
      await rm(fixture.external, { recursive: true, force: true });
    }
  });

  it("does not delete a governed file whose parent resolved inside a protected directory", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-prot-parent-"));
    try {
      await put(".gemini/config/mcp_config.json", '{"mcpServers":{}}\n');
      await put(".gemini/config/skills.json", '{"exclude":[]}\n');
      const paths = await pathsFor(home);
      const folder = await backup(paths, join(backups(), "prot-parent"), undoFor([]));

      const protectedDir = join(external, "protected-dir");
      await mkdir(protectedDir, { recursive: true });
      await writeFile(join(protectedDir, "mcp_config.json"), '{"keep":"SECRET"}\n');
      await writeFile(join(protectedDir, "skills.json"), '{"keep":"SKILLS_SECRET"}\n');
      await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
      await symlink(protectedDir, join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"));
      await rm(join(home, ".gemini/config"), { recursive: true, force: true });
      await symlink(protectedDir, join(home, ".gemini/config"));

      expect(await rollback(paths, folder, process.env)).toMatchObject({ forAgent: [] });
      expect(await readFile(join(protectedDir, "mcp_config.json"), "utf8")).toBe(
        '{"keep":"SECRET"}\n',
      );
      expect(await readFile(join(protectedDir, "skills.json"), "utf8")).toBe(
        '{"keep":"SKILLS_SECRET"}\n',
      );
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  it("ignores ordinary plugin files and refuses removing protected plugin or orphan skill dirs", async () => {
    const instance = ".t3/userdata/providers/antigravity/inst1";
    await put(`${instance}/config/plugins/README.md`, "not a plugin");
    await put(`${instance}/config/plugins/stray/key-target`, "PLUGIN_SECRET");
    await put(".agents/skills/orphan/key-target", "SKILL_SECRET");
    await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
    await symlink(
      join(home, `${instance}/config/plugins/stray/key-target`),
      join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"),
    );
    await mkdir(join(home, ".codex/plugins/data/mem0-mem0-plugins"), { recursive: true });
    await symlink(
      join(home, ".agents/skills/orphan/key-target"),
      join(home, ".codex/plugins/data/mem0-mem0-plugins/api-key"),
    );

    const inventory = parseInventory("version = 1\n");
    const paths = await pathsFor(home);
    const planned = await plan(paths, inventory, ["plugins", "skills"]);
    expect(planned.steps.filter((s) => s.step.do === "antigravity-remove-dir")).toEqual([]);
    expect(planned.steps.filter((s) => s.step.do === "remove")).toEqual([]);
    expect(
      planned.problems.some((problem) => problem.includes(`${instance}/config/plugins/stray`)),
    ).toBe(true);
    expect(planned.problems.some((problem) => problem.includes(".agents/skills/orphan"))).toBe(
      true,
    );

    await expect(
      runPluginStep(
        paths.plugins,
        {
          do: "antigravity-remove-dir",
          folder: join(home, `${instance}/config/plugins`),
          name: "stray",
        },
        process.env,
      ),
    ).rejects.toThrow("holds a key or token path");
    await expect(
      runSkillStep(
        paths.skills,
        inventory,
        { do: "remove", skill: "orphan", tracked: false },
        process.env,
      ),
    ).rejects.toThrow("holds a key or token path");
    expect(await readFile(join(home, `${instance}/config/plugins/README.md`), "utf8")).toBe(
      "not a plugin",
    );
    expect(await readFile(join(home, `${instance}/config/plugins/stray/key-target`), "utf8")).toBe(
      "PLUGIN_SECRET",
    );
    expect(await readFile(join(home, ".agents/skills/orphan/key-target"), "utf8")).toBe(
      "SKILL_SECRET",
    );
  });

  it("propagates EACCES when observing an unreadable Antigravity MCP cache parent", async () => {
    const cacheParent = join(home, ".gemini/antigravity-cli/mcp");
    await put(".gemini/antigravity-cli/mcp/stale/tool.json", "{}");
    const paths = await pathsFor(home);
    await chmod(cacheParent, 0o000);
    try {
      await expect(observeMcp(paths.mcp)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      await chmod(cacheParent, 0o755);
    }
  });

  it("restores a symlink-loop skill dir, a file occupying .claude/skills, and ignores an unreadable symlinked MCP cache", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-recover-loop-"));
    try {
      await put(".agents/skills/keep/SKILL.md", skillMd("keep"));
      await put(".claude/skills/keep/SKILL.md", skillMd("keep"));
      const lockedCache = join(external, "locked-cache");
      await mkdir(lockedCache, { recursive: true });
      await mkdir(join(home, ".gemini/antigravity-cli"), { recursive: true });
      await symlink(lockedCache, join(home, ".gemini/antigravity-cli/mcp"));
      const paths = await pathsFor(home);
      const folder = await backup(paths, join(backups(), "recover-loop"), undoFor([]));

      await rm(join(home, ".agents/skills/keep"), { recursive: true, force: true });
      await symlink(join(home, ".agents/skills/keep"), join(home, ".agents/skills/keep"));
      await rm(join(home, ".claude/skills"), { recursive: true, force: true });
      await put(".claude/skills", "plain file");
      await chmod(lockedCache, 0o000);
      try {
        expect(await rollback(paths, folder, process.env)).toEqual({
          differences: [],
          forAgent: [],
        });
      } finally {
        await chmod(lockedCache, 0o755);
      }
      expect(await readFile(join(home, ".agents/skills/keep/SKILL.md"), "utf8")).toBe(
        skillMd("keep"),
      );
      expect(await readFile(join(home, ".claude/skills/keep/SKILL.md"), "utf8")).toBe(
        skillMd("keep"),
      );
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  it("blocks uninstalling a linked global Antigravity plugin whose plugin_data holds a protected target", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-linked-plugin-"));
    try {
      const linkedPlugin = join(external, "linked-plugin");
      await mkdir(linkedPlugin, { recursive: true });
      await mkdir(join(home, ".gemini/config/plugins"), { recursive: true });
      await symlink(linkedPlugin, join(home, ".gemini/config/plugins/stray"));
      await put(".gemini/antigravity-cli/plugin_data/stray/secret", "DATA_SECRET");
      await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
      await symlink(
        join(home, ".gemini/antigravity-cli/plugin_data/stray/secret"),
        join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"),
      );
      const emptyInv = parseInventory("version = 1\n");
      const pluginPlan = await plan(await pathsFor(home), emptyInv, ["plugins"]);
      expect(pluginPlan.steps.filter((s) => s.step.do === "antigravity-uninstall")).toEqual([]);
      expect(pluginPlan.problems.some((p) => p.includes("plugin stray"))).toBe(true);
      await expect(
        runPluginStep(
          (await pathsFor(home)).plugins,
          { do: "antigravity-uninstall", name: "stray" },
          process.env,
        ),
      ).rejects.toThrow("holds a key or token path");
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  it("blocks protected fetch-npm during planning and refuses queued installs into protected skill dirs", async () => {
    await put(".agents/skills/target-skill/secret", "INSTALL_SECRET");
    await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
    await symlink(
      join(home, ".agents/skills/target-skill/secret"),
      join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"),
    );
    await put("skill-sources/npm/demo@1.0.0/secret", "NPM_SECRET");
    await mkdir(join(home, ".codex/plugins/data/mem0-mem0-plugins"), { recursive: true });
    await symlink(
      join(home, "skill-sources/npm/demo@1.0.0/secret"),
      join(home, ".codex/plugins/data/mem0-mem0-plugins/api-key"),
    );
    const skillInv = parseInventory(`version = 1
[sources.demo-npm]
npm = "demo@1.0.0"
path = "skills"

[sources.demo-npm.skills.from-npm]
agents = ["claude"]
manual = false
`);
    const freshPaths = await pathsFor(home);
    const skillPlan = await plan(freshPaths, skillInv, ["skills"]);
    expect(skillPlan.steps.filter((s) => s.step.do === "fetch-npm")).toEqual([]);
    expect(skillPlan.problems.some((p) => p.includes("skill-sources/npm/demo@1.0.0"))).toBe(true);
    await expect(
      runSkillStep(
        freshPaths.skills,
        skillInv,
        {
          do: "install",
          repo: "example/repo",
          commit: "0123456789abcdef0123456789abcdef01234567",
          skills: ["target-skill"],
        },
        process.env,
      ),
    ).rejects.toThrow("holds a key or token path");
  });

  it("reports an unreadable direct MCP cache in rollback snapshot and restores a symlinked .claude/skills dir", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-unreadable-snap-"));
    try {
      await put(".claude/skills/keep/SKILL.md", skillMd("keep"));
      const paths = await pathsFor(home);
      const folder = await backup(paths, join(backups(), "unreadable-snap"), undoFor([]));

      const lockedTarget = join(external, "locked-skills-target");
      await mkdir(lockedTarget, { recursive: true });
      await mkdir(join(home, ".gemini/antigravity-cli/mcp/stale"), { recursive: true });
      await rm(join(home, ".claude/skills"), { recursive: true, force: true });
      await symlink(lockedTarget, join(home, ".claude/skills"));
      await chmod(join(home, ".gemini/antigravity-cli/mcp"), 0o000);
      await chmod(lockedTarget, 0o000);
      try {
        expect(await rollback(paths, folder, process.env)).toMatchObject({ forAgent: [] });
      } finally {
        await chmod(join(home, ".gemini/antigravity-cli/mcp"), 0o755);
        await chmod(lockedTarget, 0o755);
      }
      expect((await lstat(join(home, ".claude/skills"))).isDirectory()).toBe(true);
      expect(await readFile(join(home, ".claude/skills/keep/SKILL.md"), "utf8")).toBe(
        skillMd("keep"),
      );
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  it.each([
    [
      "a token file that leads into its policy file",
      async () => {
        await put(".agents/skills/x/agents/openai.yaml", TOKEN);
        await mkdir(join(home, ".codex"), { recursive: true });
        await symlink(
          join(home, ".agents/skills/x/agents/openai.yaml"),
          join(home, ".codex/auth.json"),
        );
        return join(home, ".agents/skills/x/agents/openai.yaml");
      },
    ],
    [
      "a policy file that leads to a token file",
      async () => {
        await put(".codex/auth.json", TOKEN);
        await mkdir(join(home, ".agents/skills/x/agents"), { recursive: true });
        await symlink(
          join(home, ".codex/auth.json"),
          join(home, ".agents/skills/x/agents/openai.yaml"),
        );
        return join(home, ".codex/auth.json");
      },
    ],
    [
      "an agents folder that leads into a private folder",
      async () => {
        await put(".ssh/id_test", TOKEN);
        await mkdir(join(home, ".agents/skills/x"), { recursive: true });
        await symlink(join(home, ".ssh"), join(home, ".agents/skills/x/agents"));
        return join(home, ".ssh/id_test");
      },
    ],
  ])("leaves Codex's rule alone for a manual skill with %s", async (_, arrange) => {
    const secret = await arrange();
    await put(".agents/skills/x/SKILL.md", skillMd("x", true));
    await put("src/x/SKILL.md", skillMd("x", true));
    const inventory = parseInventory(`version = 1
[sources.mine]
folder = "~/src"
[sources.mine.skills]
x = { manual = true, agents = ["codex"] }
`);
    const paths = await pathsFor(home);
    const planned = await plan(paths, inventory, ["skills"]);
    expect(planned.steps.filter((s) => s.step.do === "codex-policy")).toEqual([]);
    expect(planned.problems).toContain(
      `${home}/.agents/skills/x holds a protected key or secret; move it out before changing Codex's rule for x`,
    );
    await expect(
      runSkillStep(
        paths.skills,
        inventory,
        { do: "codex-policy", skill: "x", manual: true },
        process.env,
      ),
    ).rejects.toThrow("holds a key or token path");
    expect(await readFile(secret, "utf8")).toBe(TOKEN);
    expect(await exists(".ssh/openai.yaml")).toBe(false);
  });

  it("detects an outward symlink inside a protected parent reached through another symlink", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-outward-link-"));
    try {
      const protectedParent = join(external, "protected-parent");
      const outwardTarget = join(external, "outward-target");
      const linkedParent = join(external, "linked-parent");
      await mkdir(protectedParent, { recursive: true });
      await mkdir(outwardTarget, { recursive: true });
      await symlink(outwardTarget, join(protectedParent, "entry"));
      await symlink(protectedParent, linkedParent);
      expect(await isProtectedTarget([protectedParent], join(protectedParent, "entry"))).toBe(true);
      expect(await isProtectedTarget([protectedParent], join(linkedParent, "entry"))).toBe(true);
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });

  it("refuses to prune a stale Antigravity cache that holds a protected key target", async () => {
    const cacheDir = join(home, ".gemini/antigravity-cli/mcp/stale");
    await put(".gemini/antigravity-cli/mcp/stale/secret-target", "LIVE_SECRET");
    await mkdir(join(home, ".claude/plugins/data/mem0-mem0-plugins"), { recursive: true });
    await symlink(
      join(cacheDir, "secret-target"),
      join(home, ".claude/plugins/data/mem0-mem0-plugins/api-key"),
    );
    const inventory = parseInventory("version = 1\n");
    const paths = await pathsFor(home);
    const planned = await plan(paths, inventory, ["mcp"]);
    expect(planned.steps.filter((s) => s.step.do === "antigravity-prune-cache")).toEqual([]);
    expect(planned.problems).toContain(
      `Antigravity: ${cacheDir} holds a key or token path, so it is not removed`,
    );
    await expect(
      runMcpStep(
        paths.mcp,
        {
          do: "antigravity-prune-cache",
          dir: join(home, ".gemini/antigravity-cli/mcp"),
          name: "stale",
        },
        process.env,
      ),
    ).rejects.toThrow("holds a key or token path");
    expect(await readFile(join(cacheDir, "secret-target"), "utf8")).toBe("LIVE_SECRET");
  });

  it("restores a symlinked Codex config target after apply adds a server through it", async () => {
    const external = await mkdtemp(join(tmpdir(), "agent-inventory-dotfiles-"));
    try {
      const target = join(external, "codex.toml");
      await writeFile(target, 'model = "x"\n');
      await mkdir(join(home, ".codex"), { recursive: true });
      await symlink(target, join(home, ".codex/config.toml"));
      const inventory = parseInventory(`version = 1
[mcp.linear]
url = "https://mcp.linear.app/mcp"
sign_in = "oauth"
codex = "own"
`);
      const paths = await pathsFor(home);
      const folder = await backup(paths, join(backups(), "codex-link"), undoFor([]));
      await apply(paths, inventory, process.env, () => {}, ["mcp"]);
      expect(await readFile(target, "utf8")).toContain("[mcp_servers.linear]");
      expect(await rollback(paths, folder, process.env)).toEqual({ differences: [], forAgent: [] });
      expect((await lstat(join(home, ".codex/config.toml"))).isSymbolicLink()).toBe(true);
      expect(await readFile(target, "utf8")).toBe('model = "x"\n');
    } finally {
      await rm(external, { recursive: true, force: true });
    }
  });
});

describe("the loopback probe server", () => {
  it("settles a pending reached() wait immediately when closed", async () => {
    const probe = await probeServer();
    const waiting = probe.reached(30);
    await probe.close();
    expect(await waiting).toBe(false);
  });

  it("rejects null or non-RPC JSON without crashing or counting as reached", async () => {
    const probe = await probeServer();
    try {
      const badNull = await fetch(probe.url, { method: "POST", body: "null" });
      expect(badNull.status).toBe(400);
      const badEmpty = await fetch(probe.url, { method: "POST", body: "{}" });
      expect(badEmpty.status).toBe(400);
      const badInitNoRpc = await fetch(probe.url, {
        method: "POST",
        body: JSON.stringify({ method: "initialize" }),
      });
      expect(badInitNoRpc.status).toBe(400);
      const badInitNoId = await fetch(probe.url, {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", method: "initialize" }),
      });
      expect(badInitNoId.status).toBe(400);
      const badInitParams = await fetch(probe.url, {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: "bad" }),
      });
      expect(badInitParams.status).toBe(400);
      expect(await probe.reached(0.05)).toBe(false);

      const good = await fetch(probe.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      expect(good.status).toBe(200);
      expect(await probe.reached(0.05)).toBe(true);
    } finally {
      await probe.close();
    }
  });
});
