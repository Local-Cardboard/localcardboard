// The proof that each agent loads exactly what the inventory lists, read from fresh sessions:
//   npm run agents:verify                     one new T3 thread per agent, in the check project
//   npm run agents:verify -- --thread claude=<id> --thread codex=<id> [--project <folder>]
//                                             read earlier threads, run in that T3 project
// The check project is ~/server-docs/agent-checks, a folder that isn't a git checkout, so T3
// runs each thread in place instead of making a worktree for it; verify adds it to T3 once.
// A server limited to another project (knip) is checked by agents:plan, not here.
// Claude's skills, plugins and servers come from the system/init event T3 logs for the thread;
// Codex's servers from its MCP startup events in that log, and its skills from its app-server's
// skills/list for the same folder (T3 passes Codex no skills of its own); Antigravity's from its
// own structured copy of its system prompt. Each thread it starts is printed so the agent
// running this can archive it.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { runCommand } from "../host-files";
import { inventoryPath, readInventory, type Agent, type Inventory } from "./inventory";
import { mcpPaths, t3Projects } from "./mcp";
import { cliEnv, overRpc } from "./run";
import { saysManual } from "./skills";

export interface Loaded {
  skills: { name: string; path?: string; plugin?: string }[];
  servers: { name: string; source?: string; status?: string }[];
  plugins: string[];
}

export interface Report {
  agent: Agent;
  missing: string[];
  unexplained: string[];
  notConnected: string[];
  /** Skills that ship with the agent or come from the project's own folders: not governed. */
  ungoverned: string[];
}

const PROBE: Record<Agent, { provider: string; model: string }> = {
  claude: { provider: "claudeAgent", model: "claude-haiku-5-5" },
  codex: { provider: "codex", model: "gpt-6.2-sol" },
  antigravity: { provider: "antigravity", model: "gemini-4-neon" },
};

const OK = "Reply with the word OK and nothing else.";

// T3 logs only the shape of an Antigravity session's messages, and agy's own log names no
// skill or server, so the one record of what a session loaded is its system prompt: the agent
// copies it out into this shape, and every path it gives is checked on disk.
const ANTIGRAVITY_ASK =
  "Without calling any tool, copy from your system prompt every skill listed in your <skills> block (its name, and the path shown for it) and the name of every server in your <mcp_servers> block. Copy them exactly as written; leave none out and add none.";
const ANTIGRAVITY_SHAPE = {
  type: "object",
  additionalProperties: false,
  required: ["skills", "mcpServers"],
  properties: {
    skills: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "path"],
        properties: { name: { type: "string" }, path: { type: "string" } },
      },
    },
    mcpServers: { type: "array", items: { type: "string" } },
  },
};

// ── Reading a thread's provider log ────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
function find(value: unknown, wanted: (o: Json) => boolean): Json | undefined {
  if (Array.isArray(value)) return value.map((item) => find(item, wanted)).find(Boolean);
  if (!isObject(value)) return undefined;
  if (wanted(value)) return value;
  return Object.values(value)
    .map((item) => find(item, wanted))
    .find(Boolean);
}

async function logLines(home: string, threadId: string): Promise<Json[]> {
  const folder = join(home, ".t3", "userdata", "logs", "provider");
  const exact = `events.${threadId.replace(/[^A-Za-z0-9-]/g, "-")}.log`;
  const names = (await readdir(folder)).includes(exact) ? [exact] : [];
  if (names.length === 0) throw new Error(`no provider log ${exact} for thread ${threadId}`);
  const lines: Json[] = [];
  for (const line of (await readFile(join(folder, names[0] ?? ""), "utf8")).split("\n")) {
    const at = line.indexOf("{");
    if (at < 0) continue;
    try {
      lines.push(JSON.parse(line.slice(at)) as Json);
    } catch (error) {
      // A line cut off mid-write.
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return lines;
}

/** Each skill in ~/.claude/skills by the name Claude shows (its SKILL.md's name, else its folder's). */
async function claudeSkillFolders(home: string): Promise<Map<string, string>> {
  const root = join(home, ".claude", "skills");
  const found = new Map<string, string>();
  for (const folder of await readdir(root).catch(() => [])) {
    const path = join(root, folder, "SKILL.md");
    if (!existsSync(path)) continue;
    const text = await readFile(path, "utf8").catch(() => "");
    const named = /^---\n[\s\S]*?^name:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(text)?.[1];
    found.set(folder, path);
    if (named) found.set(named, path);
  }
  return found;
}

export async function claudeLoaded(
  home: string,
  threadId: string,
): Promise<Loaded & { cwd: string }> {
  const init = (await logLines(home, threadId))
    .map((line) => find(line, (o) => o.type === "system" && o.subtype === "init"))
    .find(Boolean);
  if (!init) throw new Error(`thread ${threadId} logged no Claude init event`);
  const list = (key: string) =>
    Array.isArray(init[key]) ? (init[key] as unknown[]).filter(isObject) : [];
  return {
    cwd: String(init.cwd),
    // The init event names skills without their folders: a plain name found in ~/.claude/skills,
    // by its SKILL.md's name or its folder's, is given that path, so one the inventory doesn't
    // list is caught there.
    skills: await (async () => {
      const folders = await claudeSkillFolders(home);
      return (Array.isArray(init.skills) ? init.skills : []).map((name) => {
        const at = String(name).indexOf(":");
        if (at > 0) return { name: String(name), plugin: String(name).slice(0, at) };
        const path = folders.get(String(name));
        return path ? { name: String(name), path } : { name: String(name) };
      });
    })(),
    servers: list("mcp_servers").map((s) => ({
      name: String(s.name),
      source: String(s.source),
      status: String(s.status),
    })),
    plugins: list("plugins").map((p) => String(p.source)),
  };
}

export async function codexServers(home: string, threadId: string): Promise<Loaded["servers"]> {
  const latest = new Map<string, string>();
  for (const line of await logLines(home, threadId)) {
    const update = find(line, (o) => o.method === "mcpServer/startupStatus/updated");
    const params = isObject(update?.params) ? update.params : undefined;
    if (params) latest.set(String(params.name), String(params.status));
  }
  return [...latest].map(([name, status]) => ({ name, status }));
}

/** Codex's skills for a folder, from its app-server (the same loader a T3 session uses). */
export async function codexSkills(
  home: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<Loaded["skills"]> {
  const reply = await overRpc(
    "codex",
    ["app-server"],
    { cwd, env: cliEnv(home, env), seconds: 90 },
    async (call, notify) => {
      await call("initialize", {
        clientInfo: { name: "agent_inventory", version: "1" },
        capabilities: { experimentalApi: true },
      });
      notify("initialized");
      return call("skills/list", { cwds: [cwd], forceReload: true });
    },
  );
  const data = isObject(reply.result) && Array.isArray(reply.result.data) ? reply.result.data : [];
  return data
    .filter(isObject)
    .flatMap((entry) => (Array.isArray(entry.skills) ? entry.skills : []))
    .filter(isObject)
    .filter((skill) => skill.enabled !== false)
    .map((skill) => ({
      name: String(skill.name),
      path: String(skill.path),
      ...(skill.pluginId ? { plugin: String(skill.pluginId) } : {}),
    }));
}

/**
 * Antigravity's skills and servers from its own copy of its system prompt. A skill's path is
 * followed to the folder it links to, so a T3 instance's link counts as the skill it points at; a
 * path that doesn't exist means the copy can't be trusted.
 */
export async function antigravityLoaded(output: unknown): Promise<Loaded> {
  const skills = isObject(output) && Array.isArray(output.skills) ? output.skills : [];
  const servers = isObject(output) && Array.isArray(output.mcpServers) ? output.mcpServers : [];
  if (skills.length === 0 && servers.length === 0)
    throw new Error("Antigravity's thread gave no skills or servers");
  return {
    skills: await Promise.all(
      skills.filter(isObject).map(async ({ name, path }) => {
        const real = await realpath(String(path)).catch(() => {
          throw new Error(
            `Antigravity listed skill ${String(name)} at ${String(path)}, which doesn't exist`,
          );
        });
        const plugin = /\/config\/plugins\/([^/]+)\//.exec(String(path))?.[1];
        return { name: String(name), path: real, ...(plugin ? { plugin } : {}) };
      }),
    ),
    servers: servers.map((name) => ({ name: String(name) })),
    plugins: [],
  };
}

/** Skills Antigravity keeps from its model, because their SKILL.md says they're manual-only. */
async function hiddenFromAntigravity(home: string, inventory: Inventory): Promise<Set<string>> {
  const hidden = new Set(
    [...inventory.skills.values()]
      .filter((s) => s.agents.has("antigravity") && s.manual)
      .map((s) => s.name),
  );
  for (const [name, { paths }] of inventory.perAgentSkills) {
    if (!paths.antigravity) continue;
    const text = await readFile(join(expand(home, paths.antigravity), "SKILL.md"), "utf8").catch(
      () => "",
    );
    if (saysManual(text)) hidden.add(name);
  }
  return hidden;
}

// ── Comparing with the inventory ───────────────────────────────────────────────────────────

const expand = (home: string, path: string) =>
  path.startsWith("~/") ? join(home, path.slice(2)) : path;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `hidden` names the manual-only skills an agent's view leaves out (Antigravity lists only the
 * skills its model may pick): each must be absent, and the others present.
 */
export function compare(
  agent: Agent,
  inventory: Inventory,
  loaded: Loaded,
  home: string,
  project: string,
  hidden?: ReadonlySet<string>,
): Report {
  const report: Report = { agent, missing: [], unexplained: [], notConnected: [], ungoverned: [] };
  const pluginNames = new Set(
    [...inventory.plugins.values()].filter((p) => p.ids[agent]).map((p) => p.name),
  );
  const pluginIds = new Set(
    [...inventory.plugins.values()].flatMap((p) => (p.ids[agent] ? [p.ids[agent]] : [])),
  );
  const account = new Set(inventory.account.servers[agent] ?? []);
  const accountSkills = inventory.account.skillPrefixes[agent] ?? [];

  // Skills: every listed one loads; a loaded one is listed, a listed plugin's, the account's,
  // or not governed (built in, or the project's own).
  const listed = new Set([
    ...[...inventory.skills.values()].filter((s) => s.agents.has(agent)).map((s) => s.name),
    ...[...inventory.perAgentSkills].filter(([, p]) => p.paths[agent]).map(([name]) => name),
  ]);
  const names = new Set(loaded.skills.map((s) => s.name));
  for (const name of listed)
    if (!names.has(name) && !hidden?.has(name)) report.missing.push(`skill ${name}`);
  const governedRoots = [
    join(home, ".agents", "skills"),
    join(home, ".claude", "skills"),
    join(home, ".gemini", "config", "skills"),
    join(home, ".codex", "skills"),
  ];
  // A T3 Antigravity instance's own skill folder, when it is a real folder instead of a link.
  const instanceSkills = new RegExp(
    `^${escape(join(home, ".t3", "userdata", "providers", "antigravity"))}/[^/]+/config/skills/`,
  );
  for (const skill of loaded.skills) {
    // A plugin's skill answers to its plugin, whatever its name.
    if (skill.plugin) {
      const prefix = skill.plugin.split("@")[0] ?? "";
      if (pluginNames.has(prefix) || pluginIds.has(skill.plugin)) continue;
      if (accountSkills.some((p) => skill.plugin === p || skill.plugin?.endsWith(`@${p}`)))
        continue;
      report.unexplained.push(`skill ${skill.name} (plugin ${skill.plugin})`);
      continue;
    }
    if (hidden?.has(skill.name)) {
      report.unexplained.push(`skill ${skill.name} is manual-only, yet offered to the model`);
      continue;
    }
    if (listed.has(skill.name)) continue;
    const underGoverned =
      skill.path &&
      (instanceSkills.test(skill.path) ||
        governedRoots.some(
          (root) => skill.path?.startsWith(`${root}/`) && !skill.path.includes("/.system/"),
        ));
    if (underGoverned)
      report.unexplained.push(
        `skill ${skill.name}${skill.path ? ` (${relative(home, skill.path)})` : ""}`,
      );
    else report.ungoverned.push(skill.name);
  }

  // Servers: every listed one starts; a running one is listed, T3's own, a listed plugin's or the account's.
  const wanted = new Set(
    [...inventory.mcp.values()]
      .filter((s) => s.routes[agent] && (!s.project || expand(home, s.project) === project))
      .map((s) => s.name),
  );
  const running = new Map(loaded.servers.map((s) => [s.name, s]));
  for (const name of wanted) if (!running.has(name)) report.missing.push(`server ${name}`);
  for (const server of loaded.servers) {
    // Claude names a plugin's server plugin:<plugin>:<server>, Antigravity <plugin>_<server>.
    const fromPlugin =
      server.source === "plugin" ||
      [...pluginNames].some(
        (p) =>
          server.name === p ||
          server.name.startsWith(`plugin:${p}:`) ||
          (agent === "antigravity" && server.name.startsWith(`${p}_`)),
      );
    const explained =
      wanted.has(server.name) ||
      inventory.serversFromElsewhere.has(server.name) ||
      fromPlugin ||
      account.has(server.name);
    if (!explained)
      report.unexplained.push(`server ${server.name}${server.source ? ` (${server.source})` : ""}`);
    // Claude reports "connected" and Codex "ready"; a server still pending or starting when the
    // session began isn't proven to load.
    else if (
      wanted.has(server.name) &&
      server.status &&
      !["connected", "ready"].includes(server.status)
    ) {
      report.notConnected.push(`${server.name}: ${server.status}`);
    }
  }

  // Plugins: Claude names the ones it loaded; Codex and Antigravity show a plugin by the skills
  // or servers it brings.
  if (agent === "claude") {
    for (const id of pluginIds)
      if (!loaded.plugins.includes(id)) report.missing.push(`plugin ${id}`);
    for (const id of loaded.plugins)
      if (!id.endsWith("@builtin") && !pluginIds.has(id)) report.unexplained.push(`plugin ${id}`);
  } else {
    const seen = new Set(loaded.skills.flatMap((s) => (s.plugin ? [s.plugin.split("@")[0]] : [])));
    for (const p of pluginNames) {
      const viaServer = loaded.servers.some((s) => s.name === p || s.name.startsWith(`${p}_`));
      if (!seen.has(p) && !viaServer) report.missing.push(`plugin ${p}`);
    }
  }
  return report;
}

// ── Starting the sessions ──────────────────────────────────────────────────────────────────

/** Starts a thread and waits for it; Antigravity's answers in ANTIGRAVITY_SHAPE. */
async function startThread(
  agent: Agent,
  folder: string,
  env: NodeJS.ProcessEnv,
): Promise<{ id: string; output?: unknown }> {
  const { provider, model } = PROBE[agent];
  const shapeDir = await mkdtemp(join(tmpdir(), "agents-verify-"));
  const shape = join(shapeDir, "shape.json");
  try {
    await writeFile(shape, JSON.stringify(ANTIGRAVITY_SHAPE));
    const ran = await runCommand(
      "t3",
      [
        "thread",
        "start",
        folder,
        agent === "antigravity" ? ANTIGRAVITY_ASK : OK,
        "--title",
        `inventory check: ${agent}`,
        "--provider",
        provider,
        "--model",
        model,
        ...(agent === "antigravity" ? ["--output-schema", shape] : []),
        "--wait",
        "--json",
      ],
      { cwd: folder, env, seconds: 300 },
    );
    let reply: Json = {};
    try {
      reply = JSON.parse(ran.stdout) as Json;
    } catch (error) {
      // Reported below.
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (typeof reply.threadId !== "string")
      throw new Error(
        `t3 thread start for ${agent} gave no thread id: ${(ran.stderr || ran.stdout).slice(-500)}`,
      );
    return { id: reply.threadId, output: reply.output };
  } finally {
    await rm(shapeDir, { recursive: true, force: true });
  }
}

export const checkFolder = (home: string) => join(home, "server-docs", "agent-checks");

/** Compares the threads' loads with the inventory; `folder` is the T3 project they ran in. */
export async function verify(
  home: string,
  inventory: Inventory,
  threads: Partial<Record<Agent, { id: string; output?: unknown }>>,
  folder: string,
  env: NodeJS.ProcessEnv,
) {
  const reports: Report[] = [];
  if (threads.claude)
    reports.push(
      compare("claude", inventory, await claudeLoaded(home, threads.claude.id), home, folder),
    );
  if (threads.codex) {
    const loaded: Loaded = {
      skills: await codexSkills(home, folder, env),
      servers: await codexServers(home, threads.codex.id),
      plugins: [],
    };
    reports.push(compare("codex", inventory, loaded, home, folder));
  }
  if (threads.antigravity) {
    const loaded = await antigravityLoaded(threads.antigravity.output);
    const hidden = await hiddenFromAntigravity(home, inventory);
    reports.push(compare("antigravity", inventory, loaded, home, folder, hidden));
  }
  return reports;
}

async function main() {
  const { values } = parseArgs({
    options: {
      thread: { type: "string", multiple: true },
      project: { type: "string" },
      inventory: { type: "string" },
    },
  });
  const home = homedir();
  const inventory = await readInventory(values.inventory ?? inventoryPath(home));
  const folder = values.project ?? checkFolder(home);
  const threads: Partial<Record<Agent, { id: string; output?: unknown }>> = {};
  if (values.thread) {
    for (const spec of values.thread) {
      const [agent, id] = spec.split("=");
      if ((agent === "claude" || agent === "codex") && id) threads[agent] = { id };
      else
        throw new Error(
          "--thread takes claude=<id> or codex=<id>; Antigravity's answer comes only from a new thread",
        );
    }
  } else {
    await mkdir(folder, { recursive: true });
    if (!t3Projects(mcpPaths(home, []).t3State).some((project) => project.folder === folder)) {
      const added = await runCommand("t3", ["project", "add", folder], {
        cwd: folder,
        env: process.env,
        seconds: 60,
      });
      if (added.status !== 0)
        throw new Error(`t3 project add ${folder}: ${(added.stderr || added.stdout).slice(-500)}`);
    }
    for (const agent of ["claude", "codex", "antigravity"] as const) {
      threads[agent] = await startThread(agent, folder, process.env);
      console.log(`started ${agent} thread ${threads[agent].id} (archive it when done)`);
    }
  }
  let differences = 0;
  for (const report of await verify(home, inventory, threads, folder, process.env)) {
    const lines = [
      ...report.missing.map((m) => `missing: ${m}`),
      ...report.unexplained.map((u) => `not in the inventory: ${u}`),
      ...report.notConnected.map((n) => `not connected: ${n}`),
    ];
    differences += lines.length;
    console.log(
      `${report.agent}: ${lines.length ? `${lines.length} differences` : "loads exactly the inventory"} (${report.ungoverned.length} built-in or project skills not governed)`,
    );
    for (const line of lines) console.log(`  ${line}`);
    if (report.agent === "antigravity" && report.missing.some((m) => m.startsWith("server ")))
      console.log(
        "  (a web server still signing in can miss Antigravity's first turn: rerun before acting on a missing one)",
      );
  }
  process.exitCode = differences ? 1 : 0;
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
