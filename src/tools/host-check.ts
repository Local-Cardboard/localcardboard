// Checks this server's agent setup without changing it: the instruction file every agent
// loads, the modes of key and token files, Claude's settings, Antigravity's state and
// plugins, T3's managed policy, and that Notion's MCP server stays gone while Mem0 stays on.
// Each check prints ok, warn or FAIL, and any FAIL exits 1. Anywhere but this server it
// prints "not this server" and exits 0.
//   npm run host:check             file checks and quick CLI listings, about a second
//   npm run host:check -- --live   also claude mcp list, Codex's first prompt and agy mcp list,
//                                  about 5 seconds
// It reads names, links, sizes, modes, settings keys and log lines. It never opens a key or
// token file or ~/.claude.json, and never prints a setting's value or a CLI's output.
import { execFile } from "node:child_process";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";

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
}

interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

interface Context {
  home: string;
  instances: string[];
  run(command: string, args: string[], seconds?: number): Promise<Ran>;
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

const text = (path: string) => orMissing(readFile(path, "utf8"));
const names = async (folder: string) => (await orMissing(readdir(folder)))?.sort() ?? [];

// JSON.parse's and smol-toml's errors quote the text they read, so a file that doesn't
// parse is named alone.
async function parsedFile(path: string, parse: (body: string) => unknown): Promise<unknown> {
  const body = await text(path);
  if (body === undefined) return undefined;
  try {
    return parse(body);
  } catch {
    throw new Error(`${path} does not parse`);
  }
}
const json = (path: string) => parsedFile(path, JSON.parse);
const toml = (path: string) => parsedFile(path, parseToml);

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
  ".claude/.credentials.json",
  ".claude.json",
  ".gemini/antigravity-cli/mcp_oauth_tokens.json",
  ".gemini/antigravity-cli/antigravity-oauth-token",
  ".t3/service.env",
  ".t3/userdata/secrets",
];
const INSTANCE_OWNER_ONLY = ["antigravity-oauth-token", "acp_token.json", "mcp_oauth_tokens.json"];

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
  "Read(~/.gemini/antigravity-cli/antigravity-oauth-token)",
  "Read(~/.codex/auth.json)",
  "Read(~/.mem0/*/api-key)",
  "Read(~/.claude/plugins/data/*/api-key)",
  "Read(~/.codex/plugins/data/*/api-key)",
  "Read(~/.t3/userdata/secrets/**)",
  "Read(./.env)",
];
const BROAD_DENIES = ["Read(./.env.*)", "Read(~/.config/localcardboard/**)"];

const PLUGINS = [
  { name: "t3-pstack", claude: "t3-pstack@t3-pstack", codexCache: "t3-pstack/t3-pstack" },
  { name: "mem0", claude: "mem0@mem0-plugins", codexCache: "mem0-plugins/mem0" },
];

// An Antigravity plugin's version: t3-pstack's is in its .antigravity-plugin manifest,
// mem0's only in plugin-build.json.
async function antigravityVersion(folder: string): Promise<string | undefined> {
  for (const manifest of [".antigravity-plugin/plugin.json", "plugin-build.json"]) {
    const version = get(await json(join(folder, manifest)), "version");
    if (typeof version === "string") return version;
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

function sinceLastStart(bootLines: string[]): string[] {
  return bootLines.slice(bootLines.findLastIndex((line) => line.includes("Listening on ")) + 1);
}

const CODEX_PROMPT = ["--no-daemon", "debug", "prompt-input", "probe"];

const CHECKS: Check[] = [
  {
    id: "H1",
    async run({ home }) {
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
    async run({ home, instances }) {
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
      if ((homeMode & 0o007) !== 0) {
        problems.push(fail(`~ is ${homeMode.toString(8)}: other accounts can enter it`));
      }
      return problemsOr(
        problems,
        `${checked} private files are their owner's alone, and ~ is ${homeMode.toString(8)}`,
      );
    },
  },
  {
    id: "H4",
    async run({ home, instances }) {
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
        const body = (await text(join(folder, newest.name))) ?? "";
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
    async run({ home, instances }) {
      const configs = [
        join(home, ".gemini", "config", "config.json"),
        ...instances.map((instance) => join(instance, "config", "config.json")),
      ];
      const problems: Finding[] = [];
      for (const config of configs) {
        if (get(await json(config), "plugins", "swarm", "enabled") !== false) {
          problems.push(fail(`${shortPath(home, config)} does not turn the swarm plugin off`));
        }
      }
      return problemsOr(
        problems,
        `${configs.length} Antigravity configs turn the swarm plugin off`,
      );
    },
  },
  {
    id: "H6",
    async run({ home }) {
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
    async run({ home, instances, run }) {
      const findings: Finding[] = [];
      const installed = await json(installedPlugins(home));
      for (const plugin of PLUGINS) {
        const claudeEntries = get(installed, "plugins", plugin.claude);
        const versions = {
          Claude: Array.isArray(claudeEntries)
            ? strings(claudeEntries.map((entry) => get(entry, "version")))
            : [],
          Codex: await names(join(home, ".codex", "plugins", "cache", plugin.codexCache)),
          Antigravity: (
            await Promise.all(
              instances.map((instance) =>
                antigravityVersion(join(instance, "config", "plugins", plugin.name)),
              ),
            )
          ).filter((version) => version !== undefined),
        };
        const each = Object.entries(versions).map(
          ([provider, found]) => `${provider} ${[...new Set(found)].join(" and ") || "none"}`,
        );
        const all = new Set(Object.values(versions).flat());
        const [only] = all;
        findings.push(
          all.size === 1 && Object.values(versions).every((found) => found.length > 0)
            ? ok(`${plugin.name} ${only} on Claude, Codex and Antigravity`)
            : fail(`${plugin.name} versions differ: ${each.join(", ")}`),
        );
      }
      const problems: Finding[] = [];
      const valid: string[] = [];
      for (const instance of instances) {
        const folder = join(instance, "config", "plugins");
        for (const name of await names(folder)) {
          const ran = await run("agy", ["plugin", "validate", join(folder, name), "--json"]);
          if (ran.status === 0 && validates(ran.stdout)) valid.push(name);
          else problems.push(fail(`agy plugin validate fails on Antigravity's ${name} plugin`));
        }
      }
      return [
        ...findings,
        ...problemsOr(problems, `Antigravity's plugins validate: ${valid.join(", ")}`),
      ];
    },
  },
  {
    id: "H8",
    async run({ home }) {
      const skill = await text(join(home, ".gemini", "config", "skills", "graphify", "SKILL.md"));
      if (skill === undefined) return [warn("Antigravity has no graphify skill")];
      const frontMatter = /^---\n([\s\S]*?)\n---/.exec(skill)?.[1] ?? "";
      return [
        /^disable-model-invocation: true$/m.test(frontMatter)
          ? ok("Antigravity runs the graphify skill only when it is typed")
          : fail("Antigravity's graphify skill lacks disable-model-invocation: true"),
      ];
    },
  },
  {
    id: "H9",
    async run({ home }) {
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
    id: "H12",
    async run({ home, run }) {
      const policy = await run("t3", ["policy", "show"]);
      const loaded =
        policy.status === 0 &&
        policy.stdout.includes("/etc/t3code/policy.json") &&
        /The running server \(pid \d+, started [^)]+\) loaded this policy/.test(policy.stdout) &&
        ['"telemetry": false', '"connect": false', '"webhookTasks": false'].every((lock) =>
          policy.stdout.includes(lock),
        );
      const log = await text(bootLog(home));
      const drops = sinceLastStart(log?.split("\n") ?? []).filter((line) =>
        line.includes("Dropped telemetry batch"),
      ).length;
      return [
        loaded
          ? ok(
              "T3's running server holds the managed policy: telemetry, Connect and webhook tasks off",
            )
          : fail(
              "t3 policy show does not show the running server holding the managed policy with telemetry, Connect and webhook tasks off",
            ),
        log === undefined
          ? warn("T3 has no boot-service.log")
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
    async run({ home, instances, run }) {
      const problems: Finding[] = [];
      const settings = await json(claudeSettings(home));
      const deniedServers = get(settings, "deniedMcpServers");
      const denied = Array.isArray(deniedServers)
        ? deniedServers.map((entry) => get(entry, "serverName"))
        : [];
      if (!denied.includes("claude.ai Notion")) {
        problems.push(fail("~/.claude/settings.json does not deny the claude.ai Notion connector"));
      }
      const claudeMem0 =
        get(settings, "enabledPlugins", "mem0@mem0-plugins") === true &&
        get(await json(installedPlugins(home)), "plugins", "mem0@mem0-plugins") !== undefined;
      if (!claudeMem0) problems.push(fail("Claude does not have the mem0 plugin installed and on"));

      const codex = await toml(join(home, ".codex", "config.toml"));
      if (keysOf(get(codex, "mcp_servers")).some((name) => /notion/i.test(name))) {
        problems.push(fail("~/.codex/config.toml configures a Notion MCP server"));
      }
      if (get(codex, "plugins", "mem0@mem0-plugins", "enabled") !== true) {
        problems.push(fail("~/.codex/config.toml does not turn the mem0 plugin on"));
      }
      if (!lists(await run("codex", ["mcp", "list"]), [/^mem0\s/m, /^linear\s/m], /notion/i)) {
        problems.push(fail("codex mcp list does not list mem0 and linear without Notion"));
      }

      const mcpConfigs = [
        join(home, ".gemini", "config", "mcp_config.json"),
        ...instances.map((instance) => join(instance, "config", "mcp_config.json")),
      ];
      for (const config of mcpConfigs) {
        const servers = get(await json(config), "mcpServers");
        if (typeof servers !== "object" || servers === null) {
          problems.push(fail(`${shortPath(home, config)} lists no MCP servers`));
        } else if (Object.keys(servers).some((name) => /notion/i.test(name))) {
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
        const manifest = await orMissing(
          stat(join(instance, "config", "plugins", "mem0", "plugin.json")),
        );
        const off =
          get(await json(join(instance, "config", "config.json")), "plugins", "mem0", "enabled") ===
          false;
        if (!manifest || off)
          problems.push(fail(`${shortPath(home, instance)} does not load the mem0 plugin`));
      }
      const plugins = await run("agy", ["plugin", "list", "--json"]);
      if (plugins.status !== 0 || !mem0Enabled(plugins.stdout)) {
        problems.push(fail("agy plugin list does not show the mem0 plugin on"));
      }
      return problemsOr(
        problems,
        "no Notion MCP server in Claude's, Codex's or Antigravity's configs and caches, and Mem0 on in all three",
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
          shows: "claude mcp list shows linear-server and a connected mem0, and no Notion",
          passes: lists(
            await run("claude", ["mcp", "list"], 120),
            [/^linear-server: /m, /^plugin:mem0:mem0: .*Connected/m],
            /notion/i,
          ),
        },
        {
          shows: "Codex's first prompt lists mcp__linear and mcp__mem0, and no Notion namespace",
          passes: lists(
            await codexPrompt(run),
            [/^- mcp__linear\b/m, /^- mcp__mem0\b/m],
            /^- mcp__\S*notion/im,
          ),
        },
        {
          shows: "agy mcp list shows linear and no Notion",
          passes: lists(await run("agy", ["mcp", "list"], 60), [/^linear\s/m], /notion/i),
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

function mem0Enabled(output: string): boolean {
  const plugins = parsed(output);
  return (
    Array.isArray(plugins) &&
    plugins.some((plugin) => get(plugin, "name") === "mem0" && get(plugin, "enabled") === true)
  );
}

function memoizedRun(home: string, env: NodeJS.ProcessEnv): Context["run"] {
  const runs = new Map<string, Promise<Ran>>();
  return (command, args, seconds = 30) => {
    const key = [command, ...args].join("\0");
    const known = runs.get(key);
    if (known) return known;
    const ran = new Promise<Ran>((resolve) => {
      const child = execFile(
        command,
        args,
        {
          cwd: home,
          env: { ...env, HOME: home },
          timeout: seconds * 1000,
          maxBuffer: 64 * 1024 * 1024,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          const status = error ? (typeof error.code === "number" ? error.code : -1) : 0;
          resolve({ status, stdout, stderr });
        },
      );
      // A CLI that reads stdin, as codex exec does, would otherwise wait out its timeout.
      child.stdin?.end();
    });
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
  const context: Context = {
    home,
    instances: await antigravityInstances(home),
    run: memoizedRun(home, host.env),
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
