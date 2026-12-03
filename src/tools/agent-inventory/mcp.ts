// The MCP half of the agent inventory. Claude and Codex take every server from T3's shared list;
// Antigravity takes local servers from it and web servers from its own mcp_config.json files.
// observeMcp reads all four places, planMcp lists the steps that make them match, runMcpStep
// carries out one. A script can't change T3's list (only an agent's t3_mcp_server_update can),
// so those steps come back as calls for the agent running apply to make.
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runCommand } from "../host-files";
import {
  checkedTomlEdit,
  isObject,
  parseJson,
  parseTomlFile,
  readConfig,
  tableEnd,
  tomlHeader,
  withoutTables,
  writeAtomically,
  type Json,
} from "./files";
import type { Inventory, McpServer, Transport } from "./inventory";
import { cliEnv, overRpc, runCli } from "./run";

export interface McpPaths {
  home: string;
  t3Settings: string;
  t3State: string;
  claudeJson: string;
  codexConfig: string;
  /** Antigravity's own server files: terminal agy's, then each T3 instance's. */
  antigravity: string[];
}

export function mcpPaths(home: string, instances: string[]): McpPaths {
  return {
    home,
    t3Settings: join(home, ".t3", "userdata", "settings.json"),
    t3State: join(home, ".t3", "userdata", "statev2.sqlite"),
    claudeJson: join(home, ".claude.json"),
    codexConfig: join(home, ".codex", "config.toml"),
    antigravity: [
      join(home, ".gemini", "config", "mcp_config.json"),
      ...instances.map((i) => join(i, "config", "mcp_config.json")),
    ],
  };
}

// ── What each place holds ──────────────────────────────────────────────────────────────────

/** A T3 project the list can be limited to. */
export interface T3Project {
  id: string;
  folder: string;
}

/** One entry of T3's list, with header and env values left out: only their names and whether T3 keeps them as secrets. */
export interface T3Entry {
  name: string;
  project?: T3Project;
  enabled: boolean;
  transport?: Transport;
  headers: { name: string; secret: boolean }[];
  env: string[];
}

export interface AgyFile {
  file: string;
  exists: boolean;
  /** `extra`: the entry holds more than its address or command, such as headers or env values. */
  servers: Map<string, { transport?: Transport; disabled: boolean; extra: boolean }>;
}

export interface McpState {
  projects: T3Project[];
  t3: T3Entry[];
  /** `unreachable` says why Claude's CLI can't reach a folder's entry to remove it. */
  claude: { name: string; folder?: string; unreachable?: string }[];
  codex: string[];
  /** Codex's ChatGPT apps: whether [features] leaves them on, and its [apps.<id>] tables. */
  codexApps: { on: boolean; tables: number };
  antigravity: AgyFile[];
}

async function readJson(home: string, path: string): Promise<Json | undefined> {
  const text = await readConfig(home, path);
  return text === undefined ? undefined : parseJson(path, text);
}

function t3Transport(raw: unknown): Pick<T3Entry, "transport" | "headers" | "env"> {
  if (!isObject(raw)) return { headers: [], env: [] };
  const variables = (list: unknown) =>
    (Array.isArray(list) ? list : [])
      .filter(isObject)
      .map((v) => ({ name: String(v.name), secret: v.sensitive === true }));
  if (typeof raw.url === "string") {
    return {
      transport: { kind: "web", url: String(raw.url) },
      headers: variables(raw.headers),
      env: [],
    };
  }
  const args = Array.isArray(raw.args) ? raw.args.map(String) : [];
  return {
    transport: { kind: "stdio", command: String(raw.command), args },
    headers: [],
    env: variables(raw.env).map((v) => v.name),
  };
}

function t3Entries(servers: unknown, project?: T3Project): T3Entry[] {
  if (!isObject(servers)) return [];
  return Object.entries(servers).map(([name, entry]) => {
    const server = isObject(entry) ? entry : {};
    return { name, project, enabled: server.enabled !== false, ...t3Transport(server.transport) };
  });
}

/** T3's projects, from its state database, opened read-only. */
export function t3Projects(path: string): T3Project[] {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch {
    return [];
  }
  try {
    const rows = db
      .prepare(
        "select project_id, workspace_root from projection_projects where deleted_at is null",
      )
      .all();
    return rows.map((row) => ({ id: String(row.project_id), folder: String(row.workspace_root) }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/**
 * Whether agy's ACP server takes web servers in the session T3 starts. agy 1.5.20 reports no
 * mcpCapabilities, so it drops T3's web servers, which is why Antigravity keeps its own
 * mcp_config.json for them. Asked of a throwaway home: nothing of the real one is read or written.
 */
export async function agyTakesWebServers(env: NodeJS.ProcessEnv): Promise<boolean> {
  const dir = await mkdtemp(join(tmpdir(), "agy-capabilities-"));
  try {
    const reply = await overRpc(
      "agy",
      ["acp", "--gemini-dir", join(dir, "gemini"), "--app-data-dir", "antigravity-acp"],
      { cwd: dir, env: cliEnv(dir, env), jsonrpc: true, seconds: 30 },
      (call) =>
        call("initialize", {
          protocolVersion: 1,
          clientInfo: { name: "agent-inventory", version: "1" },
          clientCapabilities: {},
        }),
    );
    if (!isObject(reply.result))
      throw new Error(`agy acp refused initialize: ${JSON.stringify(reply.error)}`);
    const capabilities = isObject(reply.result.agentCapabilities)
      ? reply.result.agentCapabilities
      : {};
    const mcp = isObject(capabilities.mcpCapabilities) ? capabilities.mcpCapabilities : {};
    return mcp.http === true;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function agyTransport(raw: Json): Transport | undefined {
  if (typeof raw.serverUrl === "string") return { kind: "web", url: raw.serverUrl };
  if (typeof raw.command === "string")
    return {
      kind: "stdio",
      command: raw.command,
      args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    };
  return undefined;
}

/**
 * Why `claude mcp remove -s local`, run in `folder`, can't reach the entry kept under that
 * folder's name, or undefined when it can. Claude files a local server under the checkout's main
 * folder: a subfolder or a worktree resolves to it.
 */
async function claudeCantReach(folder: string): Promise<string | undefined> {
  if (!(await stat(folder).catch(() => undefined))?.isDirectory()) return "the folder is gone";
  const git = await runCommand(
    "git",
    ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: folder, env: process.env, seconds: 10 },
  );
  if (git.status !== 0) return undefined;
  const common = git.stdout.trim();
  const main = basename(common) === ".git" ? dirname(common) : folder;
  const same = (await realpath(main).catch(() => main)) === (await realpath(folder));
  return same ? undefined : `Claude files that folder's servers under ${main}`;
}

export async function observeMcp(paths: McpPaths): Promise<McpState> {
  const projects = t3Projects(paths.t3State);
  // settings.json also holds a GitHub token: only the two MCP keys are kept.
  const settings = (await readJson(paths.home, paths.t3Settings)) ?? {};
  const overrides = isObject(settings.projectSettingsOverrides)
    ? settings.projectSettingsOverrides
    : {};
  const t3 = [
    ...t3Entries(settings.mcpServers),
    ...Object.entries(overrides).flatMap(([id, override]) =>
      t3Entries(
        isObject(override) ? override.mcpServers : undefined,
        projects.find((p) => p.id === id) ?? { id, folder: "" },
      ),
    ),
  ];

  // ~/.claude.json holds sign-in state as well; only server names are kept.
  const claudeJson = (await readJson(paths.home, paths.claudeJson)) ?? {};
  const claudeProjects = isObject(claudeJson.projects) ? claudeJson.projects : {};
  const claude: McpState["claude"] = Object.keys(
    isObject(claudeJson.mcpServers) ? claudeJson.mcpServers : {},
  ).map((name) => ({ name }));
  for (const [folder, project] of Object.entries(claudeProjects)) {
    const names = Object.keys(
      isObject(project) && isObject(project.mcpServers) ? project.mcpServers : {},
    );
    if (names.length === 0) continue;
    const unreachable = await claudeCantReach(folder);
    claude.push(
      ...names.map((name) => ({ name, folder, ...(unreachable ? { unreachable } : {}) })),
    );
  }

  const codexText = (await readConfig(paths.home, paths.codexConfig)) ?? "";
  const codexToml = parseTomlFile(paths.codexConfig, codexText);
  const codex = Object.keys(isObject(codexToml.mcp_servers) ? codexToml.mcp_servers : {});
  const codexApps = {
    on: !isObject(codexToml.features) || codexToml.features.apps !== false,
    tables: Object.keys(isObject(codexToml.apps) ? codexToml.apps : {}).length,
  };

  const antigravity: AgyFile[] = [];
  for (const file of paths.antigravity) {
    const config = await readJson(paths.home, file);
    const servers: AgyFile["servers"] = new Map();
    for (const [name, raw] of Object.entries(
      isObject(config?.mcpServers) ? config.mcpServers : {},
    )) {
      const server = isObject(raw) ? raw : {};
      // agy reads the key case-blind; anything but false or none counts as switched off.
      const disabled = Object.entries(server).some(
        ([key, value]) => key.toLowerCase() === "disabled" && value !== false,
      );
      const extra = Object.keys(server).some(
        (key) => !["serverurl", "command", "args", "disabled"].includes(key.toLowerCase()),
      );
      servers.set(name, { transport: agyTransport(server), disabled, extra });
    }
    antigravity.push({ file, exists: config !== undefined, servers });
  }
  return { projects, t3, claude, codex, codexApps, antigravity };
}

// ── The steps ──────────────────────────────────────────────────────────────────────────────

/** The `server` argument of t3_mcp_server_update. A key header is filled in through request_secret. */
export type T3Server =
  | { url: string; headers?: Record<string, { secretRef: string; prefix: string }> }
  | { command: string; args: string[] };

export type AgyServer = { serverUrl: string } | { command: string; args: string[] };

export type McpStep =
  | { do: "t3-set"; name: string; project?: T3Project; server: T3Server }
  | { do: "t3-remove"; name: string; project?: T3Project }
  | { do: "claude-remove"; name: string; folder?: string; signsInAgain: boolean }
  | { do: "codex-remove"; name: string }
  | { do: "codex-apps"; on: boolean }
  | { do: "antigravity-write"; file: string; servers: Record<string, AgyServer> };

/** Steps only an agent can make: a call to T3's t3_mcp_server_update tool. */
export const forAgent = (step: McpStep): step is Extract<McpStep, { do: "t3-set" | "t3-remove" }> =>
  step.do === "t3-set" || step.do === "t3-remove";

export interface McpPlan {
  steps: McpStep[];
  problems: string[];
}

const SECRET_PLACEHOLDER = "<secretRef from request_secret>";
const sameTransport = (a: Transport | undefined, b: Transport) =>
  a?.kind === b.kind &&
  (a.kind === "web"
    ? a.url === (b as typeof a).url
    : a.command === (b as typeof a).command &&
      a.args.join("\0") === (b as typeof a).args.join("\0"));
const expand = (home: string, path: string) =>
  path.startsWith("~/") ? join(home, path.slice(2)) : path;

/** The T3 entry a server needs, or undefined when no agent takes it from T3. */
function t3Want(
  server: McpServer,
): { transport: Transport; key?: { name: string; prefix: string } } | undefined {
  const route = Object.values(server.routes).find((r) => r.via === "t3");
  if (!route || route.via !== "t3") return undefined;
  return { transport: route.transport, key: route.signIn === "key" ? route.header : undefined };
}

function t3Matches(entry: T3Entry, want: NonNullable<ReturnType<typeof t3Want>>): boolean {
  if (!entry.enabled || !sameTransport(entry.transport, want.transport) || entry.env.length > 0)
    return false;
  const headers = entry.headers
    .map((h) => `${h.name}:${h.secret}`)
    .sort()
    .join(",");
  return headers === (want.key ? `${want.key.name}:true` : "");
}

const t3Server = (want: NonNullable<ReturnType<typeof t3Want>>): T3Server =>
  want.transport.kind === "web"
    ? {
        url: want.transport.url,
        ...(want.key
          ? {
              headers: {
                [want.key.name]: { secretRef: SECRET_PLACEHOLDER, prefix: want.key.prefix },
              },
            }
          : {}),
      }
    : { command: want.transport.command, args: want.transport.args };

const agyServer = (transport: Transport): AgyServer =>
  transport.kind === "web"
    ? { serverUrl: transport.url }
    : { command: transport.command, args: transport.args };

export function planMcp(paths: McpPaths, inventory: Inventory, state: McpState): McpPlan {
  const steps: McpStep[] = [];
  const problems: string[] = [];
  const sameProject = (a?: T3Project, b?: T3Project) => a?.id === b?.id;

  // T3's list: one entry per server some agent takes from it, at the right scope.
  const wanted = new Map<
    string,
    { project?: T3Project; want: NonNullable<ReturnType<typeof t3Want>> }
  >();
  // A server whose project T3 can't name is left alone, so a failed lookup removes nothing.
  const unresolved = new Set<string>();
  for (const server of inventory.mcp.values()) {
    const want = t3Want(server);
    if (!want) continue;
    let project: T3Project | undefined;
    if (server.project) {
      const folder = expand(paths.home, server.project);
      project = state.projects.find((p) => p.folder === folder);
      if (!project) {
        problems.push(`mcp ${server.name}: T3 has no project for ${server.project}`);
        unresolved.add(server.name);
        continue;
      }
    }
    wanted.set(server.name, { project, want });
  }
  for (const [name, { project, want }] of wanted) {
    const entry = state.t3.find((e) => e.name === name && sameProject(e.project, project));
    if (!entry || !t3Matches(entry, want))
      steps.push({ do: "t3-set", name, project, server: t3Server(want) });
  }
  for (const entry of state.t3) {
    const keep = wanted.get(entry.name);
    if (unresolved.has(entry.name)) continue;
    if (!keep || !sameProject(keep.project, entry.project))
      steps.push({ do: "t3-remove", name: entry.name, project: entry.project });
  }
  /**
   * True once T3's list holds the server, so the agent keeps it when its own copy goes. Codex keeps
   * its sign-in too; Claude's `mcp remove` deletes the stored sign-in with the entry.
   */
  const inT3 = (name: string) => {
    const keep = wanted.get(name);
    return keep !== undefined && !steps.some((s) => forAgent(s) && s.name === name);
  };

  // Claude and Codex keep no servers of their own. One they take from T3 waits for T3's copy.
  const ownGoes = (agent: "claude" | "codex", name: string) =>
    !inventory.mcp.get(name)?.routes[agent] || inT3(name);
  for (const { name, folder, unreachable } of state.claude) {
    if (!ownGoes("claude", name)) continue;
    if (unreachable)
      problems.push(
        `Claude keeps its own ${name} for ${folder}, which its CLI can't reach (${unreachable}); remove that entry from ~/.claude.json's projects with Claude closed`,
      );
    else
      steps.push({
        do: "claude-remove",
        name,
        folder,
        signsInAgain: inventory.mcp.get(name)?.routes.claude?.signIn === "oauth",
      });
  }
  for (const name of state.codex) {
    if (ownGoes("codex", name)) steps.push({ do: "codex-remove", name });
  }

  // ChatGPT's apps reach Codex through the account's codex_apps server. Switched off, they leave
  // no [apps.<id>] table behind either, since one would say nothing.
  if (inventory.codexApps ? !state.codexApps.on : state.codexApps.on || state.codexApps.tables > 0)
    steps.push({ do: "codex-apps", on: inventory.codexApps });

  // Antigravity's own files hold exactly the servers routed "own" to it.
  const own: Record<string, AgyServer> = {};
  for (const server of [...inventory.mcp.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const route = server.routes.antigravity;
    if (route?.via === "own") own[server.name] = agyServer(route.transport);
  }
  for (const file of state.antigravity) {
    const matches =
      file.servers.size === Object.keys(own).length &&
      [...file.servers].every(([name, s]) => {
        const want = inventory.mcp.get(name)?.routes.antigravity;
        return (
          !s.disabled &&
          !s.extra &&
          want?.via === "own" &&
          sameTransport(s.transport, want.transport)
        );
      });
    if (!matches && (file.exists || Object.keys(own).length > 0))
      steps.push({ do: "antigravity-write", file: file.file, servers: own });
  }
  return { steps, problems };
}

export function describeMcpStep(step: McpStep): string {
  const where = (project?: T3Project) =>
    project ? ` for project ${project.folder || project.id}` : "";
  switch (step.do) {
    case "t3-set":
      return `T3's list: set ${step.name}${where(step.project)}`;
    case "t3-remove":
      return `T3's list: remove ${step.name}${where(step.project)}`;
    case "claude-remove":
      return `Claude: remove its own ${step.name}${step.folder ? ` (local to ${step.folder})` : ""}${
        step.signsInAgain
          ? "; Claude forgets its sign-in, so sign in again (mcp-and-signins.md)"
          : ""
      }`;
    case "codex-remove":
      return `Codex: remove its own ${step.name}`;
    case "codex-apps":
      return `Codex: switch ChatGPT's apps ${step.on ? "back on" : "off"}`;
    case "antigravity-write":
      return `Antigravity: ${step.file} gets ${Object.keys(step.servers).join(", ") || "no servers"}`;
  }
}

/** The t3_mcp_server_update arguments for a step only an agent can make. */
export function t3Call(step: Extract<McpStep, { do: "t3-set" | "t3-remove" }>) {
  return {
    name: step.name,
    ...(step.project ? { projectId: step.project.id } : {}),
    server: step.do === "t3-set" ? step.server : null,
  };
}

const APPS_MARK = "# ChatGPT's apps stay off on this server (agent inventory)";

/**
 * Switches ChatGPT's apps on or off for Codex with `apps` in config.toml's [features] table.
 * Switching them off also drops every [apps.<id>] table. Every other line stays.
 */
export function withCodexApps(file: string, text: string, on: boolean): string {
  let lines = text.split("\n").filter((line) => line !== APPS_MARK);
  if (!on) lines = withoutTables(lines, ({ name }) => name === "apps" || name.startsWith("apps."));
  const features = lines.findIndex((line) => {
    const header = tomlHeader(line);
    return header?.name === "features" && !header.array;
  });
  if (features >= 0) {
    const end = tableEnd(lines, features);
    lines = [
      ...lines.slice(0, features + 1),
      ...(on ? [] : [APPS_MARK, "apps = false"]),
      ...lines.slice(features + 1, end).filter((line) => !/^\s*apps\s*=/.test(line)),
      ...lines.slice(end),
    ];
  } else if (!on) {
    while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
    lines.push(...(lines.length > 0 ? [""] : []), "[features]", APPS_MARK, "apps = false", "");
  }
  return checkedTomlEdit(file, text, lines.join("\n"), (document) => {
    const table = isObject(document.features) ? document.features : {};
    if (on) delete table.apps;
    else {
      delete document.apps;
      document.features = { ...table, apps: false };
    }
  });
}

export async function runMcpStep(paths: McpPaths, step: McpStep, env: NodeJS.ProcessEnv) {
  switch (step.do) {
    case "t3-set":
    case "t3-remove":
      throw new Error(`only an agent can change T3's list: ${describeMcpStep(step)}`);
    case "claude-remove":
      await runCli(
        paths.home,
        env,
        "claude",
        ["mcp", "remove", step.name, "-s", step.folder ? "local" : "user"],
        step.folder ?? paths.home,
      );
      return;
    case "codex-remove":
      await runCli(paths.home, env, "codex", ["mcp", "remove", step.name]);
      return;
    case "codex-apps": {
      const text = (await readConfig(paths.home, paths.codexConfig)) ?? "";
      await mkdir(dirname(paths.codexConfig), { recursive: true });
      await writeAtomically(paths.codexConfig, withCodexApps(paths.codexConfig, text, step.on));
      return;
    }
    case "antigravity-write": {
      const config = (await readJson(paths.home, step.file)) ?? {};
      const next = { ...config, mcpServers: step.servers };
      await mkdir(dirname(step.file), { recursive: true });
      await writeAtomically(step.file, `${JSON.stringify(next, null, 2)}\n`);
      return;
    }
  }
}
