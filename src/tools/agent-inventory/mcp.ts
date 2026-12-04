import { DatabaseSync } from "node:sqlite";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { antigravityInstances, runCommand, secretPaths } from "../host-files";
import { probeServer } from "./probe-server";
import {
  checkedTomlEdit,
  isObject,
  parseJson,
  parseTomlFile,
  readConfig,
  tableEnd,
  tomlHeader,
  tomlHeaderKeys,
  withoutTables,
  withoutTomlMember,
  writeAtomically,
  type Json,
} from "./files";
import type { Inventory, McpServer, SignIn, Transport } from "./inventory";
import { cliEnv, overRpc, runCli } from "./run";

export interface McpPaths {
  home: string;
  t3Settings: string;
  t3State: string;
  claudeJson: string;
  codexConfig: string;
  /** Terminal agy's mcp_config.json first, the one each T3 instance links to. */
  antigravity: string[];
  /** The folders where agy keeps each server's tool list. */
  agyCaches: string[];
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
    agyCaches: [
      join(home, ".gemini", "antigravity-cli", "mcp"),
      ...instances.map((i) => join(i, "antigravity-acp", "mcp")),
    ],
  };
}

export interface T3Project {
  id: string;
  folder: string;
}

export interface T3Entry {
  name: string;
  project?: T3Project;
  enabled: boolean;
  transport?: Transport;
  headers: { name: string; secret: boolean }[];
  env: string[];
  oauth?: { clientId: string; hasSecret: boolean };
}

export interface AgyFile {
  file: string;
  exists: boolean;
  /** Where the file leads when it is a link. */
  link?: string;
  /** Physical directory of this config, used to avoid linking a file onto itself. */
  dir?: string;
  /** Physical path this config resolves to on disk. */
  realPath?: string;
  servers: Map<string, { transport?: Transport; disabled: boolean; extra: boolean }>;
}

/** An agent's own entry for a server. `extra` marks headers, env or a token it holds. */
export interface OwnEntry {
  name: string;
  transport?: Transport;
  extra: boolean;
}

export interface McpState {
  projects: T3Project[];
  t3: T3Entry[];
  claude: (OwnEntry & { folder?: string; unreachable?: string })[];
  /** Servers a Claude project switches off (disabledMcpServers in ~/.claude.json). */
  claudeOff: { name: string; folder: string }[];
  codex: (OwnEntry & { enabled: boolean })[];
  codexApps: { on: boolean; tables: number };
  antigravity: AgyFile[];
  caches: { dir: string; name: string; protected?: boolean }[];
}

async function readJson(home: string, path: string): Promise<Json | undefined> {
  const text = await readConfig(home, path);
  return text === undefined ? undefined : parseJson(path, text);
}

function t3Transport(raw: unknown): Pick<T3Entry, "transport" | "headers" | "env" | "oauth"> {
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
      ...(isObject(raw.oauth)
        ? {
            oauth: {
              clientId: String(raw.oauth.clientId),
              hasSecret: raw.oauth.clientSecret !== undefined,
            },
          }
        : {}),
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

export interface AgyWebServers {
  /** agy's initialize reports mcpCapabilities.http. */
  advertised: boolean;
  /** agy connected to a web server handed it in session/new, as T3 hands its list over. */
  accepted: boolean;
}

/**
 * Whether agy's ACP server takes web MCP servers in the session T3 starts. T3 sends them since
 * 20261203 even though agy 1.5.22 advertises no mcpCapabilities, so this hands agy a loopback
 * server and watches for it to connect. It runs in a throwaway home with a made-up API key: nothing
 * of the real one is read or written.
 */
export async function agyTakesWebServers(env: NodeJS.ProcessEnv): Promise<AgyWebServers> {
  const dir = await mkdtemp(join(tmpdir(), "agy-capabilities-"));
  const probe = await probeServer();
  try {
    return await overRpc(
      "agy",
      ["acp", "--gemini-dir", join(dir, "gemini"), "--app-data-dir", "antigravity-acp"],
      {
        cwd: dir,
        env: { ...cliEnv(dir, env), GEMINI_API_KEY: "inventory-probe-not-a-key" },
        jsonrpc: true,
        seconds: 30,
      },
      async (call, _notify, closed) => {
        const answer = async (method: string, params: unknown) => {
          const reply = await call(method, params);
          if (reply.error !== undefined)
            throw new Error(`agy acp refused ${method}: ${JSON.stringify(reply.error)}`);
          return isObject(reply.result) ? reply.result : {};
        };
        const init = await answer("initialize", {
          protocolVersion: 1,
          clientInfo: { name: "agent-inventory", version: "1" },
          clientCapabilities: {},
        });
        const capabilities = isObject(init.agentCapabilities) ? init.agentCapabilities : {};
        const mcp = isObject(capabilities.mcpCapabilities) ? capabilities.mcpCapabilities : {};
        await answer("authenticate", { methodId: "gemini-api-key" });
        await answer("session/new", {
          cwd: dir,
          mcpServers: [{ type: "http", name: "inventory-probe", url: probe.url, headers: [] }],
        });
        // An agy that has exited can no longer connect.
        const gone = closed.then(() => false);
        return {
          advertised: mcp.http === true,
          accepted: await Promise.race([probe.reached(10), gone]),
        };
      },
    );
  } finally {
    await probe.close();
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

const SECRET_FIELDS = [
  "headers",
  "env",
  "http_headers",
  "env_http_headers",
  "bearer_token_env_var",
];
const holdsExtra = (entry: Json) =>
  SECRET_FIELDS.some(
    (key) =>
      entry[key] !== undefined && !(isObject(entry[key]) && Object.keys(entry[key]).length === 0),
  );
const argsOf = (raw: unknown) => (Array.isArray(raw) ? raw.map(String) : []);

function claudeTransport(raw: Json): Transport | undefined {
  const type = raw.type ?? (typeof raw.command === "string" ? "stdio" : undefined);
  if (type === "http" && typeof raw.url === "string") return { kind: "web", url: raw.url };
  if (type === "stdio" && typeof raw.command === "string")
    return { kind: "stdio", command: raw.command, args: argsOf(raw.args) };
  return undefined;
}

function codexTransport(raw: Json): Transport | undefined {
  if (typeof raw.url === "string") return { kind: "web", url: raw.url };
  if (typeof raw.command === "string")
    return { kind: "stdio", command: raw.command, args: argsOf(raw.args) };
  return undefined;
}

async function linkOf(file: string): Promise<string | undefined> {
  const stats = await lstat(file).catch(() => undefined);
  if (!stats?.isSymbolicLink()) return undefined;
  const parent = await realpath(dirname(file)).catch(() => dirname(file));
  return resolve(parent, await readlink(file));
}

function holdsProtectedPath(secrets: string[], target: string, realTarget?: string): boolean {
  const overlaps = (path: string) =>
    secrets.some(
      (secret) => secret === path || secret.startsWith(`${path}/`) || path.startsWith(`${secret}/`),
    );
  return overlaps(target) || (realTarget !== undefined && overlaps(realTarget));
}

export async function observeMcp(paths: McpPaths): Promise<McpState> {
  const projects = t3Projects(paths.t3State);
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

  const claudeJson = (await readJson(paths.home, paths.claudeJson)) ?? {};
  const claudeProjects = isObject(claudeJson.projects) ? claudeJson.projects : {};
  const claudeEntry = ([name, raw]: [string, unknown]): OwnEntry => {
    const entry = isObject(raw) ? raw : {};
    return { name, transport: claudeTransport(entry), extra: holdsExtra(entry) };
  };
  const claude: McpState["claude"] = Object.entries(
    isObject(claudeJson.mcpServers) ? claudeJson.mcpServers : {},
  ).map(claudeEntry);
  const claudeOff: McpState["claudeOff"] = [];
  for (const [folder, project] of Object.entries(claudeProjects)) {
    if (!isObject(project)) continue;
    const off = Array.isArray(project.disabledMcpServers) ? project.disabledMcpServers : [];
    claudeOff.push(...off.map((name) => ({ name: String(name), folder })));
    const entries = Object.entries(isObject(project.mcpServers) ? project.mcpServers : {});
    if (entries.length === 0) continue;
    const unreachable = await claudeCantReach(folder);
    claude.push(
      ...entries.map((entry) => ({
        ...claudeEntry(entry),
        folder,
        ...(unreachable ? { unreachable } : {}),
      })),
    );
  }

  const codexText = (await readConfig(paths.home, paths.codexConfig)) ?? "";
  const codexToml = parseTomlFile(paths.codexConfig, codexText);
  const codex = Object.entries(isObject(codexToml.mcp_servers) ? codexToml.mcp_servers : {}).map(
    ([name, raw]) => {
      const entry = isObject(raw) ? raw : {};
      return {
        name,
        transport: codexTransport(entry),
        extra: holdsExtra(entry),
        enabled: entry.enabled !== false,
      };
    },
  );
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
    const link = await linkOf(file);
    const dir = await realpath(dirname(file)).catch(() => undefined);
    const realPath = await realpath(file).catch(() => undefined);
    antigravity.push({
      file,
      exists: config !== undefined,
      ...(link ? { link } : {}),
      ...(dir ? { dir } : {}),
      ...(realPath ? { realPath } : {}),
      servers,
    });
  }

  const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
  const caches: McpState["caches"] = [];
  for (const dir of paths.agyCaches) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const at = join(dir, entry.name);
      const realAt = await realpath(at).catch(() => undefined);
      caches.push({
        dir,
        name: entry.name,
        ...(holdsProtectedPath(secrets, at, realAt) ? { protected: true } : {}),
      });
    }
  }
  return { projects, t3, claude, claudeOff, codex, codexApps, antigravity, caches };
}

export type T3Server =
  | {
      url: string;
      headers?: Record<string, { secretRef: string; prefix: string }>;
      oauth?: { clientId: string; clientSecret?: { stored: true } | { secretRef: string } };
    }
  | { command: string; args: string[] };

export type AgyServer = { serverUrl: string } | { command: string; args: string[] };

/** The JSON `claude mcp add-json` takes. */
export type ClaudeServer =
  | { type: "http"; url: string }
  | { type: "stdio"; command: string; args: string[] };

export type McpStep =
  | { do: "t3-set"; name: string; project?: T3Project; server: T3Server }
  | { do: "t3-remove"; name: string; project?: T3Project }
  | { do: "claude-add"; name: string; server: ClaudeServer; signIn: SignIn }
  | { do: "claude-remove"; name: string; folder?: string; signsInAgain: boolean }
  | { do: "codex-add"; name: string; transport: Transport; signIn: SignIn }
  | { do: "codex-remove"; name: string }
  | { do: "codex-apps"; on: boolean }
  | { do: "antigravity-write"; file: string; servers: Record<string, AgyServer> }
  | { do: "antigravity-link"; link: string; target: string }
  | { do: "antigravity-prune-cache"; dir: string; name: string };

export const forAgent = (step: McpStep): step is Extract<McpStep, { do: "t3-set" | "t3-remove" }> =>
  step.do === "t3-set" || step.do === "t3-remove";

export interface McpPlan {
  steps: McpStep[];
  problems: string[];
}

export const SECRET_PLACEHOLDER = "<secretRef from request_secret>";
const sameTransport = (a: Transport | undefined, b: Transport) =>
  a?.kind === b.kind &&
  (a.kind === "web"
    ? a.url === (b as typeof a).url
    : a.command === (b as typeof a).command &&
      a.args.join("\0") === (b as typeof a).args.join("\0"));
const expand = (home: string, path: string) =>
  path.startsWith("~/") ? join(home, path.slice(2)) : path;

function t3Want(
  server: McpServer,
): { transport: Transport; signIn: SignIn; key?: { name: string; prefix: string } } | undefined {
  const route = Object.values(server.routes).find((r) => r.via === "t3");
  if (!route || route.via !== "t3") return undefined;
  return {
    transport: route.transport,
    signIn: route.signIn,
    key: route.signIn === "key" ? route.header : undefined,
  };
}

function t3Matches(entry: T3Entry, want: NonNullable<ReturnType<typeof t3Want>>): boolean {
  if (
    !entry.enabled ||
    !sameTransport(entry.transport, want.transport) ||
    entry.env.length > 0 ||
    (want.signIn !== "oauth" && entry.oauth !== undefined)
  )
    return false;
  const headers = entry.headers
    .map((h) => `${h.name}:${h.secret}`)
    .sort()
    .join(",");
  return headers === (want.key ? `${want.key.name}:true` : "");
}

const t3Server = (
  want: NonNullable<ReturnType<typeof t3Want>>,
  oauth?: T3Entry["oauth"],
): T3Server =>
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
        ...(want.signIn === "oauth" && oauth
          ? {
              oauth: {
                clientId: oauth.clientId,
                ...(oauth.hasSecret ? { clientSecret: { stored: true as const } } : {}),
              },
            }
          : {}),
      }
    : { command: want.transport.command, args: want.transport.args };

const agyServer = (transport: Transport): AgyServer =>
  transport.kind === "web"
    ? { serverUrl: transport.url }
    : { command: transport.command, args: transport.args };

const claudeServer = (transport: Transport): ClaudeServer =>
  transport.kind === "web"
    ? { type: "http", url: transport.url }
    : { type: "stdio", command: transport.command, args: transport.args };

export function planMcp(paths: McpPaths, inventory: Inventory, state: McpState): McpPlan {
  const steps: McpStep[] = [];
  const problems: string[] = [];
  const sameProject = (a?: T3Project, b?: T3Project) => a?.id === b?.id;

  const wanted = new Map<
    string,
    { project?: T3Project; want: NonNullable<ReturnType<typeof t3Want>> }
  >();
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
  const blockedT3 = new Set<string>();
  const oauthElsewhere = new Map<string, T3Entry>();
  for (const entry of state.t3) {
    if (!entry.oauth) continue;
    const keep = wanted.get(entry.name);
    if (keep && !sameProject(keep.project, entry.project)) oauthElsewhere.set(entry.name, entry);
  }
  for (const [name, { project, want }] of wanted) {
    const elsewhere = oauthElsewhere.get(name);
    if (elsewhere) {
      problems.push(
        `T3's ${name} holds a registered OAuth client${elsewhere.project ? ` for ${elsewhere.project.folder || elsewhere.project.id}` : ""}; moving it between T3 scopes loses that registration, so re-register it in T3's settings first`,
      );
      blockedT3.add(name);
      continue;
    }
    const entry = state.t3.find((e) => e.name === name && sameProject(e.project, project));
    if (entry?.oauth && want.signIn !== "oauth") {
      problems.push(
        `T3's ${name} holds a registered OAuth client, though the inventory sets sign_in = "${want.signIn}"; remove that OAuth client in T3's settings or set sign_in = "oauth"`,
      );
      blockedT3.add(name);
      continue;
    }
    if (entry?.oauth && !sameTransport(entry.transport, want.transport)) {
      problems.push(
        `T3's ${name} holds a registered OAuth client for its current endpoint; changing its transport drops or mis-binds that registration, so update it in T3's settings`,
      );
      blockedT3.add(name);
      continue;
    }
    if (!entry || !t3Matches(entry, want))
      steps.push({ do: "t3-set", name, project, server: t3Server(want, entry?.oauth) });
  }
  for (const entry of state.t3) {
    const keep = wanted.get(entry.name);
    if (unresolved.has(entry.name) || oauthElsewhere.has(entry.name)) continue;
    if (!keep || !sameProject(keep.project, entry.project))
      steps.push({ do: "t3-remove", name: entry.name, project: entry.project });
  }
  /**
   * True once T3's list holds the server, so the agent keeps it when its own copy goes. Codex keeps
   * its sign-in too; Claude's `mcp remove` deletes the stored sign-in with the entry.
   */
  const inT3 = (name: string) => {
    const keep = wanted.get(name);
    return (
      keep !== undefined &&
      !blockedT3.has(name) &&
      !steps.some((s) => forAgent(s) && s.name === name)
    );
  };
  const matches = (entry: OwnEntry | undefined, transport: Transport) =>
    entry !== undefined && !entry.extra && sameTransport(entry.transport, transport);

  // An own route keeps one user-wide entry per agent: a wrong one is replaced, a missing one added.
  for (const server of inventory.mcp.values()) {
    const { name } = server;
    const claude = server.routes.claude;
    if (claude?.via === "own") {
      const have = state.claude.find((entry) => entry.name === name && !entry.folder);
      if (have && !matches(have, claude.transport))
        steps.push({ do: "claude-remove", name, signsInAgain: claude.signIn === "oauth" });
      if (!matches(have, claude.transport))
        steps.push({
          do: "claude-add",
          name,
          server: claudeServer(claude.transport),
          signIn: claude.signIn,
        });
    }
    const codex = server.routes.codex;
    if (codex?.via === "own") {
      const have = state.codex.find((entry) => entry.name === name);
      if (!matches(have, codex.transport) || !have?.enabled)
        steps.push({ do: "codex-add", name, transport: codex.transport, signIn: codex.signIn });
    }
  }

  const ownGoes = (agent: "claude" | "codex", name: string, local = false) => {
    const route = inventory.mcp.get(name)?.routes[agent];
    if (route?.via === "own") return local;
    return !route || inT3(name);
  };
  for (const { name, folder, unreachable } of state.claude) {
    if (!ownGoes("claude", name, folder !== undefined)) continue;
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
  for (const { name } of state.codex) {
    if (ownGoes("codex", name)) steps.push({ do: "codex-remove", name });
  }
  for (const { name, folder } of state.claudeOff) {
    if (inventory.mcp.get(name)?.routes.claude)
      problems.push(
        `Claude switches ${name} off for ${folder} (disabledMcpServers in ~/.claude.json), though the inventory gives it to Claude; switch it on with /mcp there`,
      );
  }

  if (inventory.codexApps ? !state.codexApps.on : state.codexApps.on || state.codexApps.tables > 0)
    steps.push({ do: "codex-apps", on: inventory.codexApps });

  // Terminal agy reads ~/.gemini/config/mcp_config.json. Each T3 instance's file links to it, so
  // both read one list.
  const own: Record<string, AgyServer> = {};
  for (const server of [...inventory.mcp.values()].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const route = server.routes.antigravity;
    if (route?.via === "own") own[server.name] = agyServer(route.transport);
  }
  const [canonicalPath, ...linkPaths] = paths.antigravity;
  const canonical = state.antigravity.find((file) => file.file === canonicalPath);
  const instanceFiles = state.antigravity.filter((file) => linkPaths.includes(file.file));
  const needed =
    Object.keys(own).length > 0 ||
    canonical?.exists === true ||
    instanceFiles.some((file) => file.exists);
  const written =
    canonical?.exists === true &&
    canonical.link === undefined &&
    canonical.servers.size === Object.keys(own).length &&
    [...canonical.servers].every(([name, s]) => {
      const want = inventory.mcp.get(name)?.routes.antigravity;
      return (
        !s.disabled && !s.extra && want?.via === "own" && sameTransport(s.transport, want.transport)
      );
    });
  if (canonicalPath && needed) {
    if (!written) steps.push({ do: "antigravity-write", file: canonicalPath, servers: own });
    for (const file of instanceFiles) {
      const sameEntry =
        canonical?.dir !== undefined &&
        file.dir === canonical.dir &&
        basename(file.file) === basename(canonicalPath);
      const linksToCanonical =
        file.link !== undefined &&
        (canonical?.realPath !== undefined
          ? file.realPath === canonical.realPath
          : file.link === canonicalPath);
      if (!sameEntry && !linksToCanonical)
        steps.push({ do: "antigravity-link", link: file.file, target: canonicalPath });
    }
  }

  // agy keeps a server's tool list after the server goes; a stale one would pass for loaded.
  const plugins = [...inventory.plugins.values()]
    .filter((p) => p.ids.antigravity)
    .map((p) => p.name);
  const keeps = (name: string) =>
    inventory.mcp.get(name)?.routes.antigravity !== undefined ||
    inventory.serversFromElsewhere.has(name) ||
    (inventory.account.servers.antigravity ?? []).includes(name) ||
    plugins.some((plugin) => name.startsWith(`${plugin}_`));
  for (const { dir, name, protected: isProtected } of state.caches) {
    if (keeps(name)) continue;
    if (isProtected)
      problems.push(
        `Antigravity: ${join(dir, name)} holds a key or token path, so it is not removed`,
      );
    else steps.push({ do: "antigravity-prune-cache", dir, name });
  }
  return { steps, problems };
}

export function describeMcpStep(step: McpStep): string {
  const where = (project?: T3Project) =>
    project ? ` for project ${project.folder || project.id}` : "";
  const address = (transport: Transport) =>
    transport.kind === "web" ? transport.url : [transport.command, ...transport.args].join(" ");
  switch (step.do) {
    case "t3-set":
      return `T3's list: set ${step.name}${where(step.project)}`;
    case "t3-remove":
      return `T3's list: remove ${step.name}${where(step.project)}`;
    case "claude-add":
      return `Claude: add its own ${step.name} (${step.server.type === "http" ? step.server.url : step.server.command})${
        step.signIn === "oauth" ? "; sign in with /mcp when Claude asks" : ""
      }`;
    case "claude-remove":
      return `Claude: remove its own ${step.name}${step.folder ? ` (local to ${step.folder})` : ""}${
        step.signsInAgain
          ? "; Claude forgets its sign-in, so sign in again (mcp-and-signins.md)"
          : ""
      }`;
    case "codex-add":
      return `Codex: set its own ${step.name} (${address(step.transport)})${
        step.signIn === "oauth" ? `; sign in with codex mcp login ${step.name} if Codex asks` : ""
      }`;
    case "codex-remove":
      return `Codex: remove its own ${step.name}`;
    case "codex-apps":
      return `Codex: switch ChatGPT's apps ${step.on ? "back on" : "off"}`;
    case "antigravity-write":
      return `Antigravity: ${step.file} gets ${Object.keys(step.servers).join(", ") || "no servers"}`;
    case "antigravity-link":
      return `Antigravity: link ${step.link} to ${step.target}`;
    case "antigravity-prune-cache":
      return `Antigravity: remove the tool list it keeps for ${step.name} in ${step.dir}`;
  }
}

export function t3Call(step: Extract<McpStep, { do: "t3-set" | "t3-remove" }>) {
  return {
    name: step.name,
    ...(step.project ? { projectId: step.project.id } : {}),
    server: step.do === "t3-set" ? step.server : null,
  };
}

const APPS_MARK = "# ChatGPT's apps stay off on this server (agent inventory)";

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

/**
 * Sets Codex's own entry for a server to what `codex mcp add` writes. The CLI isn't used: given a
 * URL, it also starts an OAuth sign-in that waits on a browser.
 */
export function withCodexServer(file: string, text: string, name: string, transport: Transport) {
  const table = `mcp_servers.${name}`;
  const stripped = withoutTables(
    text.split("\n"),
    (header) => {
      const keys = header.array ? [] : tomlHeaderKeys(header.name);
      return keys[0] === "mcp_servers" && keys[1] === name;
    },
    { multilineAware: true },
  );
  const { lines, displaced } = withoutTomlMember(stripped, "mcp_servers", name);
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  if (displaced.length > 0) lines.push(...(lines.length > 0 ? [""] : []), ...displaced);
  const entry =
    transport.kind === "web"
      ? { url: transport.url }
      : { command: transport.command, args: transport.args };
  lines.push(
    ...(lines.length > 0 ? [""] : []),
    `[${table}]`,
    ...Object.entries(entry).map(([key, value]) => `${key} = ${JSON.stringify(value)}`),
    "",
  );
  return checkedTomlEdit(file, text, lines.join("\n"), (document) => {
    const servers = isObject(document.mcp_servers) ? document.mcp_servers : {};
    servers[name] = entry;
    document.mcp_servers = servers;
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
    case "claude-add":
      await runCli(paths.home, env, "claude", [
        "mcp",
        "add-json",
        step.name,
        JSON.stringify(step.server),
        "-s",
        "user",
      ]);
      return;
    case "codex-add": {
      const text = (await readConfig(paths.home, paths.codexConfig)) ?? "";
      await mkdir(dirname(paths.codexConfig), { recursive: true });
      await writeAtomically(
        paths.codexConfig,
        withCodexServer(paths.codexConfig, text, step.name, step.transport),
      );
      return;
    }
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
      await writeAtomically(step.file, `${JSON.stringify(next, null, 2)}\n`, { followLink: false });
      return;
    }
    case "antigravity-link": {
      await mkdir(dirname(step.link), { recursive: true });
      const [linkDir, targetDir] = await Promise.all([
        realpath(dirname(step.link)).catch(() => undefined),
        realpath(dirname(step.target)).catch(() => undefined),
      ]);
      if (
        linkDir !== undefined &&
        linkDir === targetDir &&
        basename(step.link) === basename(step.target)
      )
        return;
      // One fixed name, so a run that stopped midway leaves nothing the next run won't clear.
      const staging = `${step.link}.inventory-link`;
      await rm(staging, { force: true });
      await symlink(step.target, staging);
      await rename(staging, step.link);
      return;
    }
    case "antigravity-prune-cache": {
      const target = join(step.dir, step.name);
      const realTarget = await realpath(target).catch(() => undefined);
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      if (holdsProtectedPath(secrets, target, realTarget))
        throw new Error(`${target} holds a key or token path, so it is not removed`);
      await rm(target, { recursive: true, force: true });
      return;
    }
  }
}
