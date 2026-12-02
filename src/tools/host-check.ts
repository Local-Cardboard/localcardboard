// Checks this server's agent setup: the instruction file every agent loads, the modes of key
// and token files, Claude's settings, Antigravity's state and plugins, the shell guard, T3's
// managed policy, and that Notion stays gone while Mem0 stays on. Each check prints ok, warn
// or FAIL, and any FAIL exits 1. Anywhere but this server it prints "not this server" and
// exits 0. The shell guard's checks are guard:status's findings (agent-guard-install.ts):
// H10 the release against origin/main, the registrations, mode.json and the guard's logs,
// and H11 a heartbeat for each provider that ran a turn in T3 in the last 24 h.
//   npm run host:check             file checks and quick CLI listings, about a second
//   npm run host:check -- --live   also claude mcp list, Codex's first prompt and agy mcp list,
//                                  about 5 seconds
// Its own process opens no key or token file or ~/.claude.json, by its path or through a
// symlink, writes nothing, and prints no setting's value or CLI output. The CLIs it runs read
// their own sign-ins and may refresh them, as claude mcp list does with
// ~/.claude/.credentials.json.
import { execFile } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseSemver, type SemVer } from "semver";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { type GuardStatus, pathsFor, status } from "./agent-guard-install";

const SERVER = "death-machine-server";
const SENTINEL = "<!-- end of SERVER.local.md -->";

type Verdict = "ok" | "warn" | "FAIL";
interface Finding {
  verdict: Verdict;
  text: string;
}
const ok = (text: string): Finding => ({ verdict: "ok", text });
const warn = (text: string): Finding => ({ verdict: "warn", text });
const fail = (text: string): Finding => ({ verdict: "FAIL", text });

export interface Host {
  home: string;
  hostname: string;
  live: boolean;
  env: NodeJS.ProcessEnv;
  /** The checkout whose origin/main the guard's release is checked against: this one. */
  repo?: string;
}

interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

interface Reader {
  text(path: string): Promise<string | undefined>;
  textSync(path: string): string | undefined;
  realSync(path: string): string | undefined;
  json(path: string): Promise<unknown>;
  toml(path: string): Promise<unknown>;
  frontMatter(path: string): Promise<unknown>;
}

interface Context extends Reader {
  home: string;
  instances: string[];
  run(command: string, args: string[], seconds?: number): Promise<Ran>;
  guard(): GuardStatus;
}

interface Check {
  id: string;
  live?: true;
  run(context: Context): Promise<Finding[]>;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function orMissing<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

function orMissingSync<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

const names = async (folder: string) => (await orMissing(readdir(folder)))?.sort() ?? [];

function reader(secrets: string[]): Reader {
  const refuseSecret = (path: string, real: string) => {
    if (secrets.some((secret) => real === secret || real.startsWith(`${secret}/`))) {
      throw new Error(`${path} leads to a key or token file, so it is not read`);
    }
  };
  async function text(path: string) {
    const real = await orMissing(realpath(path));
    if (real === undefined) return undefined;
    refuseSecret(path, real);
    return orMissing(readFile(real, "utf8"));
  }
  function realSync(path: string) {
    const real = orMissingSync(() => realpathSync(path));
    if (real !== undefined) refuseSecret(path, real);
    return real;
  }
  function textSync(path: string) {
    const real = realSync(path);
    return real === undefined ? undefined : orMissingSync(() => readFileSync(real, "utf8"));
  }
  // JSON.parse's, smol-toml's and yaml's errors quote the text they read, so a file that
  // doesn't parse is named alone. yaml would also print its warnings, which quote it too.
  async function parsedFile(path: string, parse: (body: string) => unknown) {
    const body = await text(path);
    if (body === undefined) return undefined;
    try {
      return parse(body);
    } catch {
      throw new Error(`${path} does not parse`);
    }
  }
  return {
    text,
    textSync,
    realSync,
    json: (path) => parsedFile(path, JSON.parse),
    toml: (path) => parsedFile(path, parseToml),
    frontMatter: (path) =>
      parsedFile(path, (body) =>
        parseYaml(/^---\n([\s\S]*?)\n---/.exec(body)?.[1] ?? "", { logLevel: "error" }),
      ),
  };
}

function get(value: unknown, ...keys: string[]): unknown {
  let at = value;
  for (const key of keys) {
    at = typeof at === "object" && at !== null ? (at as Record<string, unknown>)[key] : undefined;
  }
  return at;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
const keysOf = (value: unknown): string[] =>
  typeof value === "object" && value !== null ? Object.keys(value) : [];

const problemsOr = (problems: Finding[], allRight: string) =>
  problems.length > 0 ? problems : [ok(allRight)];

function lists(ran: Ran, markers: RegExp[], forbidden: RegExp): boolean {
  const output = ran.stdout + ran.stderr;
  return (
    ran.status === 0 && markers.every((marker) => marker.test(output)) && !forbidden.test(output)
  );
}

const serverFile = (home: string) => join(home, "localcardboard", "SERVER.local.md");
const bootLog = (home: string) => join(home, ".t3", "userdata", "logs", "boot-service.log");
const claudeSettings = (home: string) => join(home, ".claude", "settings.json");
const installedPlugins = (home: string) =>
  join(home, ".claude", "plugins", "installed_plugins.json");

const OWNER_ONLY = [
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
  ".t3/userdata/secrets",
];
const INSTANCE_OWNER_ONLY = ["antigravity-oauth-token", "acp_token.json", "mcp_oauth_tokens.json"];
const PRIVATE_FOLDERS = [
  ".ssh",
  ".aws",
  ".config/lcb-github",
  ".cache/lcb-github",
  ".config/localcardboard",
  ".t3/userdata/secrets",
];

async function privateFiles(home: string, instances: string[]) {
  const mem0Keys = (await names(join(home, ".mem0"))).map((name) =>
    join(home, ".mem0", name, "api-key"),
  );
  const files = [
    ...OWNER_ONLY.map((path) => join(home, path)),
    ...mem0Keys,
    ...instances.flatMap((instance) =>
      INSTANCE_OWNER_ONLY.map((name) => join(instance, "antigravity-acp", name)),
    ),
  ];
  return { files, mem0Keys };
}

async function secretPaths(home: string, instances: string[]): Promise<string[]> {
  const { files } = await privateFiles(home, instances);
  const paths = [...files, ...PRIVATE_FOLDERS.map((folder) => join(home, folder))];
  const real = await Promise.all(paths.map((path) => orMissing(realpath(path))));
  return real.filter((path) => path !== undefined);
}

// Claude applies a Read deny to a Bash command's path arguments too, so ~/.t3/service.env,
// which holds no secret, has none.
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
  "Read(~/.t3/userdata/providers/antigravity/*/antigravity-acp/antigravity-oauth-token)",
  "Read(~/.t3/userdata/providers/antigravity/*/antigravity-acp/acp_token.json)",
  "Read(~/.gemini/antigravity-cli/antigravity-oauth-token)",
  "Read(~/.codex/auth.json)",
  "Read(~/.codex/.credentials.json)",
  "Read(~/.mem0/*/api-key)",
  "Read(~/.claude/plugins/data/*/api-key)",
  "Read(~/.codex/plugins/data/*/api-key)",
  "Read(~/.t3/userdata/secrets/**)",
  "Read(./.env)",
];
const BROAD_DENIES = ["Read(./.env.*)", "Read(~/.config/localcardboard/**)"];

const PLUGINS = [
  { name: "t3-pstack", id: "t3-pstack@t3-pstack", codexCache: "t3-pstack/t3-pstack" },
  { name: "mem0", id: "mem0@mem0-plugins", codexCache: "mem0-plugins/mem0" },
];

const version = (value: unknown) =>
  typeof value === "string" && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(value) ? value : undefined;

const CODEX_MANIFESTS = [".codex-plugin/plugin.json"];
// t3-pstack's Antigravity version is in its .antigravity-plugin manifest, mem0's only in
// plugin-build.json.
const ANTIGRAVITY_MANIFESTS = [".antigravity-plugin/plugin.json", "plugin-build.json"];

async function manifestVersion(
  json: Reader["json"],
  folder: string,
  manifests: string[],
): Promise<string | undefined> {
  for (const manifest of manifests) {
    const found = version(get(await json(join(folder, manifest)), "version"));
    if (found) return found;
  }
  return undefined;
}

async function acpServerRunning(pid: string, instance: string): Promise<boolean> {
  const commandLine = await orMissing(readFile(`/proc/${pid}/cmdline`, "utf8"));
  const args = commandLine?.split("\0") ?? [];
  return args.includes("acp") && args.includes(instance);
}

const shortPath = (home: string, text: string) =>
  text.replaceAll(`${home}/`, "~/").replace(/(antigravity\/[0-9a-f]{8})[0-9a-f]{56}/g, "$1…");

const SAME_START_SECONDS = 5;
const DAY_SECONDS = 86_400;

// The guard's dialect for each T3 driver, whose second instance gets a suffix (antigravity_2).
const DIALECT_OF_DRIVER: Record<string, string> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "antigravity",
};
const T3_INSTANCE = /^(claudeAgent|codex|antigravity)(?:_\w+)?$/;

async function ranInT3({ home, realSync }: Context): Promise<string[] | undefined> {
  const path = realSync(join(home, ".t3/userdata/statev2.sqlite"));
  if (!path) return undefined;
  for (const suffix of ["-wal", "-shm", "-journal"]) realSync(path + suffix);
  const { DatabaseSync } = await import("node:sqlite");
  const since = new Date(Date.now() - DAY_SECONDS * 1000).toISOString();
  try {
    using db = new DatabaseSync(path, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT DISTINCT attempt.provider
       FROM orchestration_v2_projection_provider_turns AS turn
       JOIN orchestration_v2_projection_run_attempts AS attempt
         ON attempt.attempt_id = turn.run_attempt_id
       WHERE turn.started_at >= ? OR turn.completed_at >= ?`,
      )
      .all(since, since);
    const dialects = new Set<string>();
    for (const { provider } of rows) {
      const driver = typeof provider === "string" ? T3_INSTANCE.exec(provider)?.[1] : undefined;
      const dialect = driver && DIALECT_OF_DRIVER[driver];
      if (dialect) dialects.add(dialect);
    }
    return [...dialects].sort();
  } catch {
    return undefined;
  }
}

// T3's log lines carry only a local clock time, so the running server's start is the last
// listen line near the start t3 policy show reports. With no start or no such line, every
// line counts.
function sinceStart(bootLines: string[], started: Date | undefined): string[] {
  if (!started || Number.isNaN(started.getTime())) return bootLines;
  const startedAt = started.getHours() * 3600 + started.getMinutes() * 60 + started.getSeconds();
  const start = bootLines.findLastIndex((line) => {
    const clock = /^\[(\d\d):(\d\d):(\d\d)[.\]]/.exec(line);
    if (!clock || !line.includes("Listening on ")) return false;
    const at = Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    const apart = Math.abs(at - startedAt);
    return Math.min(apart, DAY_SECONDS - apart) <= SAME_START_SECONDS;
  });
  return bootLines.slice(start + 1);
}

const CODEX_PROMPT = ["--no-daemon", "debug", "prompt-input", "probe"];

const POLICY = {
  connect: false,
  webhookTasks: false,
  telemetry: false,
  providers: { allowedDrivers: ["antigravity", "claudeAgent", "codex"] },
};

function limitsWithSortedDrivers(output: string): unknown {
  const block = /^Limits:\n(\{\n[\s\S]*?\n\})$/m.exec(output)?.[1];
  const limits = block === undefined ? undefined : parsed(block);
  const drivers = get(limits, "providers", "allowedDrivers");
  if (Array.isArray(drivers)) drivers.sort();
  return limits;
}

const ANTIGRAVITY_SERVERS = ["context7", "knip", "linear", "paper", "transitions-ui"];

const isNotion = (name: string, server: unknown) =>
  /notion/i.test(name) || /notion/i.test(JSON.stringify(server) ?? "");

async function claudeNotionAndMem0({ home, json }: Context): Promise<Finding[]> {
  const problems: Finding[] = [];
  const settings = await json(claudeSettings(home));
  const deniedServers = get(settings, "deniedMcpServers");
  const denied = Array.isArray(deniedServers)
    ? deniedServers.map((entry) => get(entry, "serverName"))
    : [];
  if (!denied.includes("claude.ai Notion")) {
    problems.push(fail("~/.claude/settings.json does not deny the claude.ai Notion connector"));
  }
  const mem0 =
    get(settings, "enabledPlugins", "mem0@mem0-plugins") === true &&
    get(await json(installedPlugins(home)), "plugins", "mem0@mem0-plugins") !== undefined;
  if (!mem0) problems.push(fail("Claude does not have the mem0 plugin installed and on"));
  return problems;
}

// The ID ChatGPT's Notion app had when Codex's config turned it off on Nov 29, 2026, for a
// home whose plugin cache is gone.
const KNOWN_NOTION_APP = "asdk_app_69c18c28f1188191bf5b8445c4ab0a2e";

function codexPluginOn(config: unknown, id: string): boolean {
  const plugin = get(config, "plugins", id);
  const enabled = get(plugin, "enabled");
  return (
    typeof plugin === "object" &&
    plugin !== null &&
    !Array.isArray(plugin) &&
    (enabled === undefined || enabled === true)
  );
}

type NotionRelease = { version: SemVer; app: string };

function newestNotionApps(releases: NotionRelease[]): string[] {
  const newest = releases.toSorted((a, b) => b.version.compare(a.version))[0]?.version;
  return newest
    ? releases.filter(({ version }) => version.compare(newest) === 0).map(({ app }) => app)
    : [];
}

// Codex's Notion plugin, once installed, names its ChatGPT app in .app.json and ships its
// skills, so config.toml must keep that app and each skill off.
async function codexNotionPlugin({ home, json }: Context, codex: unknown) {
  const cache = join(home, ".codex", "plugins", "cache");
  const apps: string[] = [];
  const cached: NotionRelease[] = [];
  const active: string[] = [];
  const skills: string[] = [];
  for (const marketplace of await names(cache)) {
    const plugin = join(cache, marketplace, "notion");
    const marketplaceApps: string[] = [];
    const releases: NotionRelease[] = [];
    let local: string | undefined;
    for (const release of await names(plugin)) {
      const app = get(await json(join(plugin, release, ".app.json")), "apps", "notion", "id");
      if (typeof app === "string") {
        marketplaceApps.push(app);
        const version = parseSemver(release);
        if (version) releases.push({ version, app });
        if (release === "local") local = app;
      }
      const shipped = await names(join(plugin, release, "skills"));
      skills.push(...shipped.map((skill) => `notion:${skill}`));
    }
    if (codexPluginOn(codex, `notion@${marketplace}`)) {
      const newest = newestNotionApps(releases);
      if (local !== undefined) active.push(local);
      else active.push(...(newest.length > 0 ? newest : marketplaceApps));
    }
    apps.push(...marketplaceApps);
    cached.push(...releases);
  }
  const newest = newestNotionApps(cached);
  const current = [active, newest, apps].find((ids) => ids.length > 0) ?? [KNOWN_NOTION_APP];
  return { apps, current, skills };
}

async function codexNotionAndMem0(context: Context): Promise<Finding[]> {
  const { home, run, toml } = context;
  const problems: Finding[] = [];
  const codex = await toml(join(home, ".codex", "config.toml"));
  if (keysOf(get(codex, "mcp_servers")).some((name) => /notion/i.test(name))) {
    problems.push(fail("~/.codex/config.toml configures a Notion MCP server"));
  }
  const notion = await codexNotionPlugin(context, codex);
  const appEnabled = (app: string) => get(codex, "apps", app, "enabled");
  if (
    [KNOWN_NOTION_APP, ...notion.apps].some((app) => appEnabled(app) === true) ||
    notion.current.some((app) => appEnabled(app) !== false)
  ) {
    problems.push(fail("~/.codex/config.toml leaves ChatGPT's Notion app on"));
  }
  const configured = get(codex, "skills", "config");
  const entries = Array.isArray(configured) ? configured : [];
  const off = new Set(
    entries.filter((entry) => get(entry, "enabled") === false).map((entry) => get(entry, "name")),
  );
  const named = strings(entries.map((entry) => get(entry, "name")));
  const notionSkills = new Set([
    ...notion.skills,
    ...named.filter((name) => name.startsWith("notion:")),
  ]);
  const on = [...notionSkills].filter((skill) => !off.has(skill));
  if (on.length > 0) {
    const skills = on.length === 1 ? "a Notion skill" : `${on.length} Notion skills`;
    problems.push(fail(`~/.codex/config.toml leaves ${skills} on`));
  }
  if (!codexPluginOn(codex, "mem0@mem0-plugins")) {
    problems.push(fail("~/.codex/config.toml does not turn the mem0 plugin on"));
  }
  const listing = await run("codex", ["mcp", "list"]);
  if (!lists(listing, [/^mem0\s.*\senabled\s/m, /^linear\s.*\senabled\s/m], /notion/i)) {
    problems.push(fail("codex mcp list does not show mem0 and linear enabled without Notion"));
  }
  return problems;
}

async function antigravityNotionAndMem0({
  home,
  instances,
  run,
  json,
}: Context): Promise<Finding[]> {
  const problems: Finding[] = [];
  const configs = [
    join(home, ".gemini", "config", "mcp_config.json"),
    ...instances.map((instance) => join(instance, "config", "mcp_config.json")),
  ];
  for (const config of configs) {
    const servers = get(await json(config), "mcpServers");
    const off = ANTIGRAVITY_SERVERS.filter((name) => {
      const server = get(servers, name);
      return (
        typeof server !== "object" ||
        server === null ||
        Array.isArray(server) ||
        Object.entries(server).some(
          ([key, value]) => key.toLowerCase() === "disabled" && value !== false,
        )
      );
    });
    if (off.length > 0) {
      problems.push(
        fail(`${shortPath(home, config)} lacks or turns off the MCP servers ${off.join(", ")}`),
      );
    }
    if (keysOf(servers).some((name) => isNotion(name, get(servers, name)))) {
      problems.push(fail(`${shortPath(home, config)} configures a Notion MCP server`));
    }
  }
  const caches = [
    join(home, ".gemini", "antigravity-cli", "mcp"),
    ...instances.map((instance) => join(instance, "antigravity-acp", "mcp")),
  ];
  for (const cache of caches) {
    if ((await names(cache)).some((name) => /notion/i.test(name))) {
      problems.push(fail(`${shortPath(home, cache)} still holds a cached Notion server`));
    }
  }
  for (const instance of instances) {
    const folder = join(instance, "config");
    const config = await json(join(folder, "config.json"));
    if (!(await antigravityPlugin({ folder, config, name: "mem0", json })).on) {
      problems.push(fail(`${shortPath(home, instance)} does not load the mem0 plugin`));
    }
  }
  if (!(await agyPluginOn(run, "mem0"))) {
    problems.push(fail("agy plugin list does not show the mem0 plugin on"));
  }
  return problems;
}

const CHECKS: Check[] = [
  {
    id: "H1",
    async run({ home, text }) {
      const body = await text(serverFile(home));
      if (body === undefined) return [fail("~/localcardboard/SERVER.local.md is missing")];
      const bytes = Buffer.byteLength(body);
      const size = `SERVER.local.md is ${bytes.toLocaleString("en-US")} B`;
      return [
        bytes >= 20_000
          ? fail(`${size}: Antigravity cuts its rules at about 24,000 characters`)
          : bytes > 16_000
            ? warn(`${size}, past the 16,000 B it keeps under`)
            : ok(`${size}, under 16,000 B`),
        body.trimEnd().split("\n").at(-1) === SENTINEL
          ? ok("SERVER.local.md ends with its sentinel line")
          : fail(`SERVER.local.md does not end with ${SENTINEL}`),
      ];
    },
  },
  {
    id: "H2",
    async run({ home, instances, text }) {
      const target = await orMissing(realpath(serverFile(home)));
      if (target === undefined) return [fail("~/localcardboard/SERVER.local.md is missing")];
      const links = [
        join(home, ".codex", "AGENTS.md"),
        join(home, ".gemini", "AGENTS.md"),
        ...instances.map((instance) => join(instance, "AGENTS.md")),
      ];
      const problems: Finding[] = [];
      if (instances.length === 0) {
        problems.push(fail("no T3 Antigravity instance in ~/.t3/userdata/providers/antigravity"));
      }
      for (const link of links) {
        if ((await orMissing(realpath(link))) !== target) {
          problems.push(fail(`${shortPath(home, link)} does not lead to SERVER.local.md`));
        }
      }
      const claude = (await text(join(home, ".claude", "CLAUDE.md")))?.trimEnd().split("\n") ?? [];
      if (claude.slice(-2).join("\n") !== `# This server\n@${serverFile(home)}`) {
        problems.push(fail("~/.claude/CLAUDE.md does not end with the SERVER.local.md import"));
      }
      return problemsOr(
        problems,
        `${links.length} AGENTS.md links lead to SERVER.local.md, and ~/.claude/CLAUDE.md imports it`,
      );
    },
  },
  {
    id: "H3",
    async run({ home, instances }) {
      const { files, mem0Keys } = await privateFiles(home, instances);
      const problems: Finding[] = [];
      let checked = 0;
      for (const file of files) {
        const mode = (await orMissing(stat(file)))?.mode;
        if (mode === undefined) {
          if (!mem0Keys.includes(file)) problems.push(warn(`${shortPath(home, file)} is missing`));
          continue;
        }
        checked++;
        if ((mode & 0o077) !== 0) {
          problems.push(
            fail(
              `${shortPath(home, file)} is ${(mode & 0o777).toString(8)}, not its owner's alone`,
            ),
          );
        }
      }
      const homeMode = (await stat(home)).mode & 0o777;
      if ((homeMode & 0o027) !== 0) {
        problems.push(
          fail(`~ is ${homeMode.toString(8)}: another account can enter it or write in it`),
        );
      }
      return problemsOr(
        problems,
        `${checked} private files are their owner's alone, and ~ is ${homeMode.toString(8)}`,
      );
    },
  },
  {
    id: "H4",
    async run({ home, instances, text }) {
      if (instances.length === 0) return [fail("no T3 Antigravity instance, so no log to read")];
      const findings: Finding[] = [];
      for (const instance of instances) {
        const folder = join(instance, "antigravity-acp", "log");
        const logs = (await names(folder))
          .flatMap((name) => {
            const parts = /^acp-server-(\d{8}_\d{6})-(\d+)\.log$/.exec(name);
            return parts?.[1] && parts[2] ? [{ name, started: parts[1], pid: parts[2] }] : [];
          })
          .sort((a, b) => b.started.localeCompare(a.started));
        let newest: (typeof logs)[number] | undefined;
        for (const log of logs) {
          if (await acpServerRunning(log.pid, instance)) continue;
          newest = log;
          break;
        }
        if (!newest) {
          findings.push(
            warn(`${shortPath(home, folder)} has no log of a finished Antigravity server yet`),
          );
          continue;
        }
        const body = await text(join(folder, newest.name));
        if (body === undefined) {
          findings.push(fail(`${newest.name} went away before it could be read`));
          continue;
        }
        const cuts = body.split("\n").filter((line) => line.includes("Global rule truncated"));
        findings.push(
          cuts.length > 0
            ? fail(`${newest.name} has ${cuts.length} "Global rule truncated" lines`)
            : ok(`${newest.name}, the newest finished Antigravity log, cut no rule`),
        );
      }
      return findings;
    },
  },
  {
    id: "H5",
    async run({ home, instances, run, json }) {
      const folders = [
        join(home, ".gemini", "config"),
        ...instances.map((instance) => join(instance, "config")),
      ];
      const problems: Finding[] = [];
      for (const folder of folders) {
        const config = await json(join(folder, "config.json"));
        if (get(config, "plugins", "swarm", "enabled") !== false) {
          problems.push(fail(`${shortPath(home, folder)} does not turn the swarm plugin off`));
        }
        const mobbin = await orMissing(stat(join(folder, "plugins", "mobbin")));
        if (!mobbin || get(config, "plugins", "mobbin", "enabled") === false) {
          problems.push(fail(`${shortPath(home, folder)} does not load the Mobbin plugin`));
        }
      }
      if (!(await agyPluginOn(run, "mobbin"))) {
        problems.push(fail("agy plugin list does not show the Mobbin plugin on"));
      }
      return problemsOr(
        problems,
        `${folders.length} Antigravity configs turn the swarm plugin off and keep Mobbin on`,
      );
    },
  },
  {
    id: "H6",
    async run({ home, json }) {
      const settings = await json(claudeSettings(home));
      if (settings === undefined) return [fail("~/.claude/settings.json is missing")];
      const deny = strings(get(settings, "permissions", "deny"));
      const lacking = READ_DENIES.filter((rule) => !deny.includes(rule));
      const broad = BROAD_DENIES.filter((rule) => deny.includes(rule));
      const problems: Finding[] = [];
      if (get(settings, "subagentPromptCacheTtl") !== "5m") {
        problems.push(fail("~/.claude/settings.json does not set subagentPromptCacheTtl to 5m"));
      }
      if (get(settings, "autoMemoryEnabled") !== false) {
        problems.push(fail("~/.claude/settings.json does not turn autoMemoryEnabled off"));
      }
      if (lacking.length > 0) {
        problems.push(fail(`~/.claude/settings.json lacks the denies ${lacking.join(", ")}`));
      }
      if (broad.length > 0) {
        problems.push(
          fail(
            `~/.claude/settings.json denies ${broad.join(", ")}, hiding .env.example or runbooks`,
          ),
        );
      }
      return problemsOr(
        problems,
        `Claude's settings keep the 5m subagent cache, native memory off and ${READ_DENIES.length} narrow Read denies`,
      );
    },
  },
  {
    id: "H7",
    async run({ home, instances, run, json, toml }) {
      const findings: Finding[] = [];
      const installed = await json(installedPlugins(home));
      const claude = await json(claudeSettings(home));
      const codex = await toml(join(home, ".codex", "config.toml"));
      const antigravity = await Promise.all(
        instances.map(async (instance) => {
          const folder = join(instance, "config");
          return { folder, config: await json(join(folder, "config.json")) };
        }),
      );
      for (const plugin of PLUGINS) {
        const claudeEntries = get(installed, "plugins", plugin.id);
        const codexCache = join(home, ".codex", "plugins", "cache", plugin.codexCache);
        const off: string[] = [];
        if (get(claude, "enabledPlugins", plugin.id) !== true) off.push("Claude");
        if (!codexPluginOn(codex, plugin.id)) off.push("Codex");
        if (plugin.name === "mem0" && !(await agyPluginOn(run, plugin.name))) {
          off.push("standalone Antigravity");
        }
        const antigravityVersions = await Promise.all(
          antigravity.map(async ({ folder, config }) => {
            const provider = `Antigravity (${shortPath(home, folder)})`;
            const { manifest, on } = await antigravityPlugin({
              folder,
              config,
              name: plugin.name,
              json,
            });
            const found =
              version(get(manifest, "version")) ??
              (await manifestVersion(
                json,
                join(folder, "plugins", plugin.name),
                ANTIGRAVITY_MANIFESTS,
              ));
            return {
              provider,
              found,
              on,
            };
          }),
        );
        for (const { provider, on, found } of antigravityVersions) {
          if (found && !on) off.push(provider);
        }
        const versions = {
          Claude: Array.isArray(claudeEntries)
            ? claudeEntries.map((entry) => version(get(entry, "version")))
            : [],
          Codex: await Promise.all(
            (await names(codexCache)).map((folder) =>
              manifestVersion(json, join(codexCache, folder), CODEX_MANIFESTS),
            ),
          ),
          Antigravity: antigravityVersions.map(({ found }) => found),
        };
        const each = Object.entries(versions).map(
          ([provider, found]) =>
            `${provider} ${[...new Set(found.map((one) => one ?? "none"))].join(" and ") || "none"}`,
        );
        const all = new Set(Object.values(versions).flat());
        const [only] = all;
        if (off.length > 0)
          findings.push(fail(`${plugin.name} is not enabled in ${off.join(", ")}`));
        if (
          all.size !== 1 ||
          !only ||
          Object.values(versions).some((found) => found.length === 0)
        ) {
          const missing = antigravityVersions
            .filter(({ found }) => !found)
            .map(({ provider }) => provider);
          const detail = missing.length > 0 ? `; no readable version in ${missing.join(", ")}` : "";
          findings.push(fail(`${plugin.name} versions differ: ${each.join(", ")}${detail}`));
        } else if (off.length === 0) {
          findings.push(ok(`${plugin.name} ${only} on Claude, Codex and Antigravity`));
        }
      }
      const plugins: { name: string; path: string }[] = [];
      for (const instance of instances) {
        const folder = join(instance, "config", "plugins");
        for (const name of await names(folder)) plugins.push({ name, path: join(folder, name) });
      }
      if (plugins.length === 0) return [...findings, fail("no Antigravity plugin to validate")];
      const problems: Finding[] = [];
      const valid: string[] = [];
      for (const { name, path } of plugins) {
        const ran = await run("agy", ["plugin", "validate", path, "--json"]);
        if (ran.status === 0 && validates(ran.stdout)) valid.push(name);
        else problems.push(fail(`agy plugin validate fails on Antigravity's ${name} plugin`));
      }
      return [
        ...findings,
        ...problemsOr(problems, `Antigravity's plugins validate: ${valid.join(", ")}`),
      ];
    },
  },
  {
    id: "H8",
    async run({ home, frontMatter }) {
      const skill = join(home, ".gemini", "config", "skills", "graphify", "SKILL.md");
      const flags = await frontMatter(skill);
      if (flags === undefined) return [warn("Antigravity has no graphify skill")];
      return [
        get(flags, "disable-model-invocation") === true
          ? ok("Antigravity runs the graphify skill only when it is typed")
          : fail("Antigravity's graphify skill lacks disable-model-invocation: true"),
      ];
    },
  },
  {
    id: "H9",
    async run({ home, text }) {
      const log = await text(bootLog(home));
      if (log === undefined) return [warn("T3 has no boot-service.log")];
      const locks = log.split("\n").filter((line) => line.includes("index.lock")).length;
      return [
        locks > 0
          ? warn(`boot-service.log has ${locks} index.lock lines: git found a lock left behind`)
          : ok("boot-service.log has no index.lock line"),
      ];
    },
  },
  {
    id: "H10",
    async run({ home, guard }) {
      const { installed, problems } = guard();
      const found = problems
        .filter(({ about }) => about !== "heartbeat")
        .map(({ about, text }) =>
          (installed || about === "state" ? fail : warn)(shortPath(home, text)),
        );
      return problemsOr(
        found,
        "the installed guard matches origin/main, its registrations and lcb.rules are in place, mode.json turns no rule off, and its logs are 0600 with every call in the last 24 h read",
      );
    },
  },
  {
    id: "H11",
    async run(context) {
      const { installed, problems } = context.guard();
      const stale = problems.flatMap((problem) => (problem.about === "heartbeat" ? [problem] : []));
      if (stale.length === 0) {
        return [ok("every dialect ran a call through the guard in the last 24 h")];
      }
      const verdict = installed ? fail : warn;
      const ran = await ranInT3(context);
      if (ran === undefined) {
        return [verdict("T3 activity could not be read, so the providers that ran are unknown")];
      }
      const found = stale
        .filter(({ dialect }) => ran.includes(dialect))
        .map(({ text }) => verdict(text));
      return problemsOr(
        found,
        ran.length > 0
          ? `${ran.join(", ")} ran in T3 in the last 24 h, each with a heartbeat in that time`
          : "no provider ran a turn in T3 in the last 24 h",
      );
    },
  },
  {
    id: "H12",
    async run({ home, run, text }) {
      const policy = await run("t3", ["policy", "show"]);
      const started =
        policy.status === 0
          ? /The running server \(pid \d+, started ([^)]+)\) loaded this policy/.exec(
              policy.stdout,
            )?.[1]
          : undefined;
      const loaded =
        started !== undefined &&
        policy.stdout.includes("/etc/t3code/policy.json") &&
        isDeepStrictEqual(limitsWithSortedDrivers(policy.stdout), POLICY);
      const log = await text(bootLog(home));
      const startedAt = started === undefined ? undefined : new Date(started);
      const drops = sinceStart(log?.split("\n") ?? [], startedAt).filter((line) =>
        line.includes("Dropped telemetry batch"),
      ).length;
      return [
        loaded
          ? ok(
              "T3's running server holds the managed policy: telemetry, Connect and webhook tasks off, and only Claude, Codex and Antigravity",
            )
          : fail(
              "t3 policy show does not show the running server holding exactly the managed policy: telemetry, Connect and webhook tasks off, and only Claude, Codex and Antigravity",
            ),
        log === undefined
          ? fail("T3 has no boot-service.log, so dropped telemetry can't be counted")
          : drops > 0
            ? fail(
                `boot-service.log has ${drops} "Dropped telemetry batch" lines since T3 last started`,
              )
            : ok('boot-service.log has no "Dropped telemetry batch" line since T3 last started'),
      ];
    },
  },
  {
    id: "H14",
    async run(context) {
      const problems = [
        ...(await claudeNotionAndMem0(context)),
        ...(await codexNotionAndMem0(context)),
        ...(await antigravityNotionAndMem0(context)),
      ];
      return problemsOr(
        problems,
        "Claude denies the claude.ai Notion connector (--live reads its MCP list), Codex and Antigravity have no Notion server, app or skill on, Antigravity keeps its five MCP servers on, and Mem0 is on in all three",
      );
    },
  },
  {
    id: "H2",
    live: true,
    async run({ run }) {
      const prompt = await run("codex", CODEX_PROMPT, 120);
      const ends = promptText(prompt.stdout).split("end of SERVER.local.md").length - 1;
      return [
        prompt.status === 0 && ends === 1
          ? ok("Codex's first prompt holds SERVER.local.md to its sentinel line")
          : fail("Codex's first prompt does not hold SERVER.local.md's sentinel line exactly once"),
      ];
    },
  },
  {
    id: "H14",
    live: true,
    async run({ run }) {
      const listings = [
        {
          shows: "claude mcp list run in ~ shows linear-server and mem0 connected, and no Notion",
          passes: lists(
            await run("claude", ["mcp", "list"], 120),
            [/^linear-server: .* - ✔ Connected$/m, /^plugin:mem0:mem0: .* - ✔ Connected$/m],
            /notion/i,
          ),
        },
        {
          shows:
            "Codex's first prompt lists mcp__linear and mcp__mem0, and no Notion namespace or skill",
          passes: lists(
            await codexPrompt(run),
            [/^- mcp__linear\b/m, /^- mcp__mem0\b/m],
            /^- (?:mcp__\S*notion|notion:)/im,
          ),
        },
        {
          shows: `agy mcp list shows ${ANTIGRAVITY_SERVERS.join(", ")} enabled, and no Notion`,
          passes: lists(
            await run("agy", ["mcp", "list"], 60),
            ANTIGRAVITY_SERVERS.map(
              (name) => new RegExp(`^${name}[ \\t]+\\S+[ \\t]+enabled(?:[ \\t]|\\r?$)`, "m"),
            ),
            /notion/i,
          ),
        },
      ];
      return listings.map(({ shows, passes }) => (passes ? ok(shows) : fail(`not so: ${shows}`)));
    },
  },
];

// Codex prints its first prompt as JSON; the prompt's text is every string in it.
function promptText(output: string): string {
  const said: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") said.push(value);
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(walk);
  };
  walk(parsed(output));
  return said.join("\n");
}

async function codexPrompt(run: Context["run"]): Promise<Ran> {
  const ran = await run("codex", CODEX_PROMPT, 120);
  return { ...ran, stdout: promptText(ran.stdout) };
}

function parsed(output: string): unknown {
  try {
    return JSON.parse(output) as unknown;
  } catch {
    return undefined;
  }
}

function validates(output: string): boolean {
  const report = parsed(output);
  const findings = get(report, "findings");
  return (
    typeof get(report, "name") === "string" &&
    Array.isArray(findings) &&
    !findings.some((finding) => get(finding, "severity") === "error")
  );
}

async function antigravityPlugin({
  folder,
  config,
  name,
  json,
}: {
  folder: string;
  config: unknown;
  name: string;
  json: Reader["json"];
}): Promise<{ manifest: unknown; on: boolean }> {
  const preference = get(config, "plugins", name);
  const validPreference =
    preference === undefined ||
    (typeof preference === "object" && preference !== null && !Array.isArray(preference));
  const enabled = get(preference, "enabled");
  for (const file of [
    "plugin.json",
    ".antigravity-plugin/plugin.json",
    ".gemini-plugin/plugin.json",
  ]) {
    const path = join(folder, "plugins", name, file);
    if (!(await orMissing(stat(path)))?.isFile()) continue;
    const manifest = await json(path);
    const disabled = get(manifest, "disabled");
    const on =
      validPreference &&
      (enabled === undefined ? disabled === undefined || disabled === false : enabled === true);
    return { manifest, on };
  }
  return { manifest: undefined, on: false };
}

async function agyPluginOn(run: Context["run"], name: string): Promise<boolean> {
  const listed = await run("agy", ["plugin", "list", "--json"]);
  const plugins = parsed(listed.stdout);
  return (
    listed.status === 0 &&
    Array.isArray(plugins) &&
    plugins.some((plugin) => get(plugin, "name") === name && get(plugin, "enabled") === true)
  );
}

export function runCommand(
  command: string,
  args: string[],
  { cwd, env, seconds }: { cwd: string; env: NodeJS.ProcessEnv; seconds: number },
): Promise<Ran> {
  const begun = performance.now();
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        env,
        timeout: seconds * 1000,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        // At the deadline execFile closes the CLI's output, so one that exited but left a
        // child holding that output open reports exit 0.
        const late = performance.now() - begun >= seconds * 1000;
        const code = typeof error?.code === "number" ? error.code : -1;
        resolve({ status: late || error ? code : 0, stdout, stderr });
      },
    );
    // A CLI that reads stdin, as codex exec does, would otherwise wait out its timeout.
    child.stdin?.end();
  });
}

function memoizedRun(home: string, env: NodeJS.ProcessEnv): Context["run"] {
  const runs = new Map<string, Promise<Ran>>();
  return (command, args, seconds = 30) => {
    const key = [command, ...args].join("\0");
    const known = runs.get(key);
    if (known) return known;
    const ran = runCommand(command, args, { cwd: home, env: { ...env, HOME: home }, seconds });
    runs.set(key, ran);
    return ran;
  };
}

async function antigravityInstances(home: string): Promise<string[]> {
  const root = join(home, ".t3", "userdata", "providers", "antigravity");
  const entries = (await orMissing(readdir(root, { withFileTypes: true }))) ?? [];
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name));
}

export async function checkHost(host: Host): Promise<{ lines: string[]; failed: boolean }> {
  if (host.hostname !== SERVER) {
    return { lines: ["host:check: not this server, so nothing to check"], failed: false };
  }
  const { home } = host;
  const instances = await antigravityInstances(home);
  const files = reader(await secretPaths(home, instances));
  const repo = host.repo ?? join(import.meta.dirname, "..", "..");
  let guardStatus: GuardStatus | undefined;
  const context: Context = {
    home,
    instances,
    run: memoizedRun(home, host.env),
    ...files,
    guard: () => (guardStatus ??= status(pathsFor(home, repo, files.textSync))),
  };
  const lines: string[] = [];
  const counts: Record<Verdict, number> = { ok: 0, warn: 0, FAIL: 0 };
  for (const check of CHECKS) {
    if (check.live && !host.live) continue;
    let findings: Finding[];
    try {
      findings = await check.run(context);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      findings = [fail(`could not run: ${shortPath(home, message)}`)];
    }
    for (const { verdict, text: said } of findings) {
      counts[verdict]++;
      lines.push(`${verdict.padEnd(4)}  ${check.id.padEnd(3)}  ${said}`);
    }
  }
  lines.push(`${counts.ok} ok, ${counts.warn} warn, ${counts.FAIL} FAIL`);
  if (!host.live) {
    lines.push("--live adds claude mcp list, Codex's first prompt and agy mcp list");
  }
  return { lines, failed: counts.FAIL > 0 };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--live")) {
    console.error("Usage: npm run host:check [-- --live]");
    process.exitCode = 2;
  } else {
    const { lines, failed } = await checkHost({
      home: homedir(),
      hostname: hostname(),
      live: args.includes("--live"),
      env: process.env,
    });
    console.log(lines.join("\n"));
    process.exitCode = failed ? 1 : 0;
  }
}
