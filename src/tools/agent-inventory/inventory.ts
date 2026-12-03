// Reads the agent inventory (~/.agents/inventory.toml): every skill, plugin and MCP server that
// Claude Code, Codex and Antigravity load on this server. Parsing turns the file's grouped,
// defaulted form into one flat, fully stated model, so nothing downstream applies a default.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { parseTomlFile } from "./files";

export const AGENTS = ["claude", "codex", "antigravity"] as const;
export type Agent = (typeof AGENTS)[number];

export type SkillSource =
  | { kind: "repo"; id: string; repo: string; commit: string }
  | { kind: "folder"; id: string; folder: string }
  | { kind: "npm"; id: string; pkg: string; path: string }
  | { kind: "tool"; id: string; command: string };

export interface Skill {
  name: string;
  source: SkillSource;
  manual: boolean;
  agents: ReadonlySet<Agent>;
}

export type SignIn = "none" | "key" | "oauth";
export type Transport =
  | { kind: "web"; url: string }
  | { kind: "stdio"; command: string; args: string[] };

/** How one agent gets one server. */
export type Route =
  | { via: "t3"; transport: Transport; signIn: SignIn; header?: { name: string; prefix: string } }
  | { via: "own"; transport: Transport; signIn: SignIn };

export interface McpServer {
  name: string;
  /** Workspace folder (~/…) of the T3 project a server is limited to; undefined means every project. */
  project?: string;
  routes: Partial<Record<Agent, Route>>;
}

export interface Plugin {
  name: string;
  ids: Partial<Record<Agent, string>>;
  why: string;
}

export interface Inventory {
  skills: ReadonlyMap<string, Skill>;
  mcp: ReadonlyMap<string, McpServer>;
  plugins: ReadonlyMap<string, Plugin>;
  marketplaces: Partial<Record<Agent, string[]>>;
  perAgentSkills: ReadonlyMap<
    string,
    { paths: Partial<Record<Agent, string>>; manual: boolean; why: string }
  >;
  /** Servers an agent gets from somewhere this file doesn't manage, such as T3's own. */
  serversFromElsewhere: ReadonlySet<string>;
  /** Whether Codex loads ChatGPT's apps (its codex_apps server). */
  codexApps: boolean;
  /** Servers and plugin marketplaces that come with Ronny's claude.ai and ChatGPT accounts. */
  account: {
    servers: Partial<Record<Agent, string[]>>;
    marketplaces: Partial<Record<Agent, string[]>>;
    /** Plugin names or marketplaces whose skills come with the account. */
    skillPrefixes: Partial<Record<Agent, string[]>>;
  };
}

const name = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and hyphens");
const agentList = z.array(z.enum(AGENTS)).nonempty();
const skillLine = z.strictObject({ manual: z.boolean().optional(), agents: agentList.optional() });
const skills = z.record(name, skillLine);
const source = z.union([
  z.strictObject({
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    skills,
  }),
  z.strictObject({ folder: z.string().startsWith("~/"), skills }),
  z.strictObject({ npm: z.string().regex(/^[@\w./-]+@\d+\.\d+\.\d+$/), path: z.string(), skills }),
  z.strictObject({ tool: z.string(), skills }),
]);
const signIn = z.enum(["none", "key", "oauth"]);
const routeName = z.enum(["t3", "own"]);
const agentRoute = z.union([
  routeName,
  z.strictObject({ route: routeName, url: z.url().optional(), sign_in: signIn.optional() }),
]);
const server = z
  .strictObject({
    url: z.url().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).default([]),
    sign_in: signIn,
    header: z.strictObject({ name: z.string(), prefix: z.string().default("") }).optional(),
    project: z.string().startsWith("~/").optional(),
    claude: agentRoute.optional(),
    codex: agentRoute.optional(),
    antigravity: agentRoute.optional(),
  })
  .refine(
    (s) => (s.url === undefined) !== (s.command === undefined),
    "give url or command, not both",
  );
const plugin = z.strictObject({
  claude: z.string().optional(),
  codex: z.string().optional(),
  antigravity: z.string().optional(),
  why: z.string().min(1),
});
const file = z.strictObject({
  version: z.literal(1),
  sources: z.record(name, source).default({}),
  mcp: z.record(name, server).default({}),
  plugins: z.record(name, plugin).default({}),
  marketplaces: z.partialRecord(z.enum(AGENTS), z.array(z.string())).default({}),
  "per-agent-skills": z
    .record(
      name,
      z.strictObject({
        claude: z.string(),
        codex: z.string(),
        antigravity: z.string(),
        manual: z.boolean().default(false),
        why: z.string(),
      }),
    )
    .default({}),
  "servers-from-elsewhere": z
    .strictObject({ t3: z.array(z.string()), why: z.string() })
    .default({ t3: [], why: "" }),
  "codex-apps": z.strictObject({ on: z.boolean(), why: z.string() }).default({ on: true, why: "" }),
  account: z
    .strictObject({
      servers: z.partialRecord(z.enum(AGENTS), z.array(z.string())).default({}),
      marketplaces: z.partialRecord(z.enum(AGENTS), z.array(z.string())).default({}),
      skills: z.partialRecord(z.enum(AGENTS), z.array(z.string())).default({}),
      why: z.string(),
    })
    .default({ servers: {}, marketplaces: {}, skills: {}, why: "" }),
});

function sourceOf(id: string, raw: z.infer<typeof source>): SkillSource {
  if ("repo" in raw) return { kind: "repo", id, repo: raw.repo, commit: raw.commit };
  if ("folder" in raw) return { kind: "folder", id, folder: raw.folder };
  if ("npm" in raw) return { kind: "npm", id, pkg: raw.npm, path: raw.path };
  return { kind: "tool", id, command: raw.tool };
}

export function parseInventory(text: string): Inventory {
  const raw = file.parse(parseTomlFile("the agent inventory", text));
  const problems: string[] = [];

  const skillMap = new Map<string, Skill>();
  for (const [id, entry] of Object.entries(raw.sources)) {
    for (const [skill, line] of Object.entries(entry.skills)) {
      if (skillMap.has(skill)) problems.push(`skill ${skill} is listed under two sources`);
      skillMap.set(skill, {
        name: skill,
        source: sourceOf(id, entry),
        manual: line.manual ?? false,
        agents: new Set(line.agents ?? AGENTS),
      });
    }
  }

  const mcp = new Map<string, McpServer>();
  for (const [server, entry] of Object.entries(raw.mcp)) {
    const routes: McpServer["routes"] = {};
    for (const agent of AGENTS) {
      const given = entry[agent];
      if (given === undefined) continue;
      const spelled = typeof given === "string" ? { route: given } : given;
      const transport: Transport = spelled.url
        ? { kind: "web", url: spelled.url }
        : entry.url
          ? { kind: "web", url: entry.url }
          : { kind: "stdio", command: entry.command ?? "", args: entry.args };
      const agentSignIn = spelled.sign_in ?? entry.sign_in;
      if (agent !== "antigravity" && spelled.route !== "t3") {
        problems.push(`mcp ${server}: Claude and Codex take every server from T3's list`);
      }
      if (spelled.route === "t3") {
        if (agent === "antigravity" && transport.kind === "web") {
          problems.push(`mcp ${server}: Antigravity takes only local (stdio) servers from T3`);
        }
        if (agentSignIn === "key" && !entry.header)
          problems.push(`mcp ${server}: sign_in "key" needs a header`);
        routes[agent] = { via: "t3", transport, signIn: agentSignIn, header: entry.header };
      } else {
        if (agentSignIn === "key") {
          problems.push(`mcp ${server}: ${agent}'s own config can't hold T3's secret; use "oauth"`);
        }
        routes[agent] = { via: "own", transport, signIn: agentSignIn };
      }
    }
    if (Object.keys(routes).length === 0) problems.push(`mcp ${server}: no agent gets it`);
    // T3 sends its list to every agent: web servers reach Claude and Codex, local ones all three.
    const viaT3 = AGENTS.filter((agent) => routes[agent]?.via === "t3");
    const reached: readonly Agent[] = entry.url ? ["claude", "codex"] : AGENTS;
    if (viaT3.length > 0 && reached.some((agent) => routes[agent]?.via !== "t3")) {
      problems.push(
        `mcp ${server}: T3's list reaches ${reached.join(", ")}, so each of them needs t3`,
      );
    }
    const t3Entries = new Set(
      viaT3.map((agent) => {
        const route = routes[agent];
        return JSON.stringify(route?.via === "t3" ? [route.transport, route.signIn] : []);
      }),
    );
    if (t3Entries.size > 1)
      problems.push(
        `mcp ${server}: T3's list holds one entry for it, so its t3 routes need one address and sign-in`,
      );
    mcp.set(server, { name: server, project: entry.project, routes });
  }

  if (problems.length > 0) throw new Error(`inventory: ${problems.join("; ")}`);
  return {
    skills: skillMap,
    mcp,
    plugins: new Map(
      Object.entries(raw.plugins).map(([plugin, { why, ...ids }]) => [
        plugin,
        { name: plugin, ids, why },
      ]),
    ),
    marketplaces: raw.marketplaces,
    perAgentSkills: new Map(
      Object.entries(raw["per-agent-skills"]).map(([skill, { why, manual, ...paths }]) => [
        skill,
        { paths, manual, why },
      ]),
    ),
    serversFromElsewhere: new Set(raw["servers-from-elsewhere"].t3),
    codexApps: raw["codex-apps"].on,
    account: {
      servers: raw.account.servers,
      marketplaces: raw.account.marketplaces,
      skillPrefixes: raw.account.skills,
    },
  };
}

export const inventoryPath = (home = homedir()) => join(home, ".agents", "inventory.toml");

export async function readInventory(path = inventoryPath()): Promise<Inventory> {
  return parseInventory(await readFile(path, "utf8"));
}
