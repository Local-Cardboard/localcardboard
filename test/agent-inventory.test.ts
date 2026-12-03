import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backup, rollback } from "../src/tools/agent-inventory/backup";
import { apply, pathsFor, plan, undoFor } from "../src/tools/agent-inventory/cli";
import { parseInventory } from "../src/tools/agent-inventory/inventory";
import {
  describeMcpStep,
  mcpPaths,
  planMcp,
  withCodexApps,
  type McpState,
} from "../src/tools/agent-inventory/mcp";
import { planPlugins, type PluginState } from "../src/tools/agent-inventory/plugins";
import { withCodexOff } from "../src/tools/agent-inventory/skills";
import { snapshot } from "../src/tools/agent-inventory/snapshot";
import { verify } from "../src/tools/agent-inventory/verify";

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

describe("reading the inventory", () => {
  it.each([
    [
      "two sources listing one skill",
      `[sources.a]\nfolder = "~/a"\n[sources.a.skills]\nx = {}\n[sources.b]\nfolder = "~/b"\n[sources.b.skills]\nx = {}\n`,
      /listed under two sources/,
    ],
    [
      "a web server sent to Antigravity over T3",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nantigravity = "t3"\n`,
      /only local \(stdio\) servers from T3/,
    ],
    [
      "an API key in an agent's own config",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "key"\nheader = { name = "Authorization" }\nantigravity = "own"\n`,
      /can't hold T3's secret/,
    ],
    [
      "Claude keeping a server of its own",
      `[mcp.web]\nurl = "https://example.com/mcp"\nsign_in = "oauth"\nclaude = "own"\n`,
      /Claude and Codex take every server from T3's list/,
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
      "a short commit",
      `[sources.a]\nrepo = "o/r"\ncommit = "abc1234"\n[sources.a.skills]\nx = {}\n`,
      /commit/,
    ],
  ])("refuses %s", (_, body, message) => {
    expect(() => parseInventory(`version = 1\n${body}`)).toThrow(message);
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
    const after = withCodexOff(before, (path) => path.startsWith("/h/.agents/skills/"), [
      "/h/.agents/skills/new/SKILL.md",
    ]);
    expect(after).not.toContain("/old/");
    expect(after).toContain("# skill-trim: plugin skills turned off");
    expect(after).toContain('name = "plugin:thing"');
    expect(after).toContain(
      '[[skills.config]]\npath = "/h/.agents/skills/new/SKILL.md"\nenabled = false',
    );
    expect(
      withCodexOff(after, (path) => path.startsWith("/h/.agents/skills/"), [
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
  const state = (change: Partial<McpState> = {}): McpState => ({
    projects: [repo],
    t3: [],
    claude: [{ name: "paper" }, { name: "linear-server" }, { name: "knip", folder: "/h/repo" }],
    codex: ["paper"],
    codexApps: { on: true, tables: 0 },
    antigravity: [
      {
        file: "/h/.gemini/config/mcp_config.json",
        exists: true,
        servers: new Map([
          [
            "paper",
            { transport: { kind: "web", url: "https://mcp.paper.design/" }, disabled: false },
          ],
        ]),
      },
      {
        file: "/h/instance/config/mcp_config.json",
        exists: true,
        servers: new Map([
          ["knip", { transport: { kind: "stdio", command: "npx", args: [] }, disabled: false }],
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
        do: "antigravity-write",
        file: "/h/instance/config/mcp_config.json",
        servers: { paper: { serverUrl: "https://mcp.paper.design/" } },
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
        (step) => `${step.do} ${"file" in step ? step.file : "name" in step ? step.name : step.on}`,
      ),
    ).toEqual([
      "t3-remove old",
      "claude-remove paper",
      "claude-remove linear-server",
      "claude-remove knip",
      "codex-remove paper",
      "antigravity-write /h/instance/config/mcp_config.json",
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
});

describe("Codex's ChatGPT apps", () => {
  const plan = (on: boolean, codexApps: McpState["codexApps"]) =>
    planMcp(
      mcpPaths("/h", []),
      parseInventory(`version = 1\n[codex-apps]\non = ${on}\nwhy = "test"\n`),
      { projects: [], t3: [], claude: [], codex: [], codexApps, antigravity: [] },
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
    const off = withCodexApps(text, false);
    expect(off).toBe(
      `# kept\n[features]\n# ChatGPT's apps stay off on this server (agent inventory)\napps = false\nmemories = false\n\n[[skills.config]]\nname = "x"\nenabled = false\n`,
    );
    expect(withCodexApps(off, false)).toBe(off);
    expect(withCodexApps(off, true)).toBe(
      `# kept\n[features]\nmemories = false\n\n[[skills.config]]\nname = "x"\nenabled = false\n`,
    );
    expect(withCodexApps("model = 1\n", false)).toBe(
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
      installed: new Set(["mem0@mem0-plugins", "lsp@official"]),
      enabled: new Map([
        ["mem0@mem0-plugins", true],
        ["lsp@official", true],
        ["gone@ronny", true],
      ]),
      marketplaces: new Set(["mem0-plugins", "official", "ronny"]),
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
      },
      {
        folder: "/h/instance/config/plugins",
        plugins: new Map([
          ["mem0", "link"],
          ["mobbin", "link"],
        ]),
      },
    ],
  });

  it("removes a plugin before its marketplace, and never installs one", () => {
    const { steps, problems } = planPlugins(inventory, state());
    expect(problems).toEqual([]);
    expect(steps).toEqual([
      { do: "claude-uninstall", id: "lsp@official" },
      { do: "claude-forget", id: "gone@ronny" },
      { do: "claude-marketplace-remove", name: "ronny" },
      { do: "codex-remove", id: "skills@matt" },
      { do: "antigravity-uninstall", name: "mobbin" },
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
  const instance = ".t3/userdata/providers/antigravity/abc";
  const at = (path: string) => join(home, instance, path);
  const report = (output: unknown) =>
    verify(
      home,
      inventory,
      { antigravity: { id: "t", output } },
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
  const listing = () => ({
    skills: [
      skill("beta", "config/skills/beta/SKILL.md"),
      skill("status", "config/plugins/mem0/skills/status/SKILL.md"),
      skill("guide", "antigravity-acp/builtin/skills/guide/SKILL.md"),
    ],
    mcpServers: ["paper", "mem0_mem0", "t3-code"],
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
      skills: [...listing().skills, skill("alpha", "config/skills/alpha/SKILL.md")],
      mcpServers: ["mem0_mem0", "t3-code"],
    });
    expect(found).toMatchObject({
      missing: ["server paper"],
      unexplained: ["skill alpha is manual-only, yet offered to the model"],
    });
  });

  it("refuses a report naming a skill that isn't there", async () => {
    await expect(
      report({ ...listing(), skills: [skill("ghost", "config/skills/ghost/SKILL.md")] }),
    ).rejects.toThrow("Antigravity listed skill ghost at");
  });
});
