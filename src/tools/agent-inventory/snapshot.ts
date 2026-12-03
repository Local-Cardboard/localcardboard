// Lists, one line each and in a fixed order, everything the agent inventory governs: every file,
// folder and link under the skill and marketplace folders, the names in each plugin cache, and
// the skill, plugin and MCP sections of each agent's config. Two snapshots diff cleanly, so the
// listing taken before a change is the yardstick a rollback must match exactly.
//   npm run agents:snapshot > before.txt
// Secret values print as <secret>; key and token files are never opened.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { parse as parseToml } from "smol-toml";
import { antigravityInstances, secretPaths } from "../host-files";

type Line = string;

interface Walk {
  root: string;
  /** How many folder levels below the root to list; Infinity lists everything. */
  depth: number;
  /** Hash file contents (skill folders), or list names only (caches). */
  hash: boolean;
  /** Folder names listed but not entered: Claude's account skills, Codex's built-ins. */
  skip?: string[];
}

const SECRET_KEY =
  /^(headers|http_headers|env|env_http_headers|bearer_token|authorization|api[-_]?key|token|secret|clientSecret)$/i;

/** Timestamps an agent rewrites on its own (Claude refreshes marketplaces at session start). */
const VOLATILE_KEY = /^(lastUpdated)$/;
/** A command-line flag whose value is a secret: --api-key, --token=…, --auth-header. */
const SECRET_FLAG = /^--?[\w-]*(?:token|key|secret|password|auth|credential)[\w-]*$/i;

/** A string with the secrets it can carry hidden: a URL's user and query values, a secret flag's value. */
function redactText(text: string): string {
  const flag = /^(--?[\w-]+)=/.exec(text);
  if (flag?.[1] && SECRET_FLAG.test(flag[1])) return `${flag[1]}=<secret>`;
  return text
    .replace(/^([a-z][a-z\d+.-]*:\/\/)[^/@\s]*@/i, "$1<secret>@")
    .replace(/([?&][^=&#\s]*=)[^&#\s]+/g, "$1<secret>");
}

/**
 * Keeps a config's shape and names but hides every value under a secret-bearing key, a URL's
 * user and query values, and the argument after a flag that names a secret.
 */
export function redact(value: unknown, secret = false): unknown {
  if (Array.isArray(value))
    return value.map((item, at) => {
      const before = value[at - 1];
      const afterFlag = typeof before === "string" && SECRET_FLAG.test(before);
      return redact(item, secret || afterFlag);
    });
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([key]) => !VOLATILE_KEY.test(key))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(
      entries.map(([key, item]) => [key, redact(item, secret || SECRET_KEY.test(key))]),
    );
  }
  if (secret) return "<secret>";
  return typeof value === "string" ? redactText(value) : value;
}

/** True when redact would hide part of the value: it holds a secret a backup can't keep. */
export function holdsSecret(value: unknown): boolean {
  const sorted = (at: unknown): unknown =>
    Array.isArray(at)
      ? at.map(sorted)
      : typeof at === "object" && at !== null
        ? Object.fromEntries(
            Object.entries(at)
              .filter(([key]) => !VOLATILE_KEY.test(key))
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, item]) => [key, sorted(item)]),
          )
        : at;
  return JSON.stringify(redact(value)) !== JSON.stringify(sorted(value));
}

const sha = (body: Buffer) => createHash("sha256").update(body).digest("hex").slice(0, 16);
const mode = (bits: number) => (bits & 0o7777).toString(8).padStart(4, "0");

export async function snapshot(home: string): Promise<Line[]> {
  const instances = await antigravityInstances(home);
  const secrets = await secretPaths(home, instances);
  const isSecret = (real: string) =>
    secrets.some((secret) => real === secret || real.startsWith(`${secret}/`));
  const show = (path: string) => `~/${relative(home, path)}`;
  const lines: Line[] = [];

  async function entry(path: string, hash: boolean): Promise<"dir" | "other" | undefined> {
    const stats = await lstat(path).catch(() => undefined);
    if (!stats) return undefined;
    if (stats.isSymbolicLink()) {
      const target = await readlink(path);
      const resolves = await realpath(path).then(
        () => "",
        () => " (dangling)",
      );
      lines.push(`${show(path)}\tlink\t${target}${resolves}`);
      return "other";
    }
    if (stats.isDirectory()) {
      lines.push(`${show(path)}\tdir\t${mode(stats.mode)}`);
      return "dir";
    }
    const real = await realpath(path);
    const body = !hash
      ? ""
      : isSecret(real)
        ? " secret, not read"
        : ` ${sha(await readFile(real))}`;
    lines.push(`${show(path)}\tfile\t${mode(stats.mode)}${body}`);
    return "other";
  }

  async function walk({ root, depth, hash, skip = [] }: Walk, level = 0, at = root) {
    const kind = await entry(at, hash);
    if (kind !== "dir" || level >= depth) return;
    if (level > 0 && skip.includes(at.slice(root.length + 1))) return;
    const children = (await readdir(at)).sort();
    for (const child of children)
      await walk({ root, depth, hash, skip }, level + 1, join(at, child));
  }

  async function section(
    file: string,
    parse: (body: string) => unknown,
    keys: string[][],
    skipEmpty = false,
  ) {
    const real = await realpath(file).catch(() => undefined);
    if (!real) return lines.push(`${show(file)}\tmissing`);
    if (isSecret(real) && !file.endsWith(".claude.json")) {
      return lines.push(`${show(file)}\tsecret, not read`);
    }
    const parsed = parse(await readFile(real, "utf8"));
    for (const path of keys) {
      let at: unknown = parsed;
      for (const key of path) {
        at =
          typeof at === "object" && at !== null ? (at as Record<string, unknown>)[key] : undefined;
      }
      const empty = typeof at === "object" && at !== null && Object.keys(at).length === 0;
      if (at !== undefined && !(skipEmpty && empty)) {
        const label = path.length ? `${show(file)}#${path.join(".")}` : show(file);
        lines.push(`${label}\tconfig\t${JSON.stringify(redact(at))}`);
      }
    }
  }

  const h = (...parts: string[]) => join(home, ...parts);
  const walks: Walk[] = [
    { root: h(".agents"), depth: Infinity, hash: true },
    {
      root: h(".claude", "skills"),
      depth: Infinity,
      hash: true,
      skip: ["synced", ".trash", ".staging"],
    },
    { root: h(".gemini", "config", "skills"), depth: Infinity, hash: true },
    { root: h(".gemini", "config", "skills.json"), depth: 0, hash: true },
    { root: h(".codex", "skills"), depth: Infinity, hash: true, skip: [".system"] },
    { root: h("claude-marketplaces"), depth: Infinity, hash: true },
    { root: h("skill-sources"), depth: Infinity, hash: true },
    { root: h(".claude", "plugins", "cache"), depth: 3, hash: false },
    { root: h(".claude", "plugins", "marketplaces"), depth: 1, hash: false },
    { root: h(".claude", "plugins", "data"), depth: 1, hash: false },
    { root: h(".codex", ".tmp", "marketplaces"), depth: 1, hash: false },
    { root: h(".codex", "plugins", "cache"), depth: 3, hash: false },
    { root: h(".gemini", "config", "plugins"), depth: 2, hash: false },
    { root: h(".gemini", "antigravity-cli", "mcp"), depth: 1, hash: false },
    { root: h(".gemini", "antigravity-cli", "plugin_data"), depth: 1, hash: false },
    ...instances.flatMap((instance) => [
      { root: join(instance, "config", "skills"), depth: 0, hash: false },
      { root: join(instance, "config", "skills.json"), depth: 0, hash: true },
      { root: join(instance, "config", "plugins"), depth: 2, hash: false },
      { root: join(instance, "antigravity-acp", "mcp"), depth: 1, hash: false },
      { root: join(instance, "antigravity-acp", "plugin_data"), depth: 1, hash: false },
    ]),
  ];
  for (const each of walks) await walk(each);

  const wholeFiles = [
    h(".claude", "settings.json"),
    h(".gemini", "config", "config.json"),
    h(".gemini", "config", "import_manifest.json"),
    h(".gemini", "config", "mcp_config.json"),
    ...instances.flatMap((instance) =>
      ["config.json", "mcp_config.json", "hooks.json"].map((name) =>
        join(instance, "config", name),
      ),
    ),
  ];
  for (const file of wholeFiles) await entry(file, true);

  // ~/.claude.json and config.toml change on every session (counters, trusted projects), so
  // only their skill, plugin and MCP sections are listed.
  const claudeJson = h(".claude.json");
  const claudeText = await readFile(claudeJson, "utf8").catch(() => "{}");
  const claude = JSON.parse(claudeText) as { projects?: Record<string, Record<string, unknown>> };
  const projectKeys = [
    "mcpServers",
    "enabledMcpjsonServers",
    "disabledMcpjsonServers",
    "disabledMcpServers",
  ];
  const claudeSections = [
    ["mcpServers"],
    ...Object.keys(claude.projects ?? {})
      .sort()
      .flatMap((project) => projectKeys.map((key) => ["projects", project, key])),
  ];
  await section(claudeJson, JSON.parse, claudeSections);
  await section(h(".claude", "plugins", "installed_plugins.json"), JSON.parse, [["plugins"]]);
  await section(h(".claude", "plugins", "known_marketplaces.json"), JSON.parse, [[]]);
  await section(h(".claude", "settings.json"), JSON.parse, [
    ["enabledPlugins"],
    ["extraKnownMarketplaces"],
    ["deniedMcpServers"],
    ["skillListingBudgetFraction"],
  ]);
  await section(h(".codex", "config.toml"), parseToml, [
    ["mcp_servers"],
    ["plugins"],
    ["marketplaces"],
    ["skills"],
    ["apps"],
    ["features"],
  ]);
  // T3's settings.json also holds a GitHub token: only its MCP lists are read. An empty list
  // reads the same as none, since T3 can leave one behind when its last server goes.
  const t3Settings = h(".t3", "userdata", "settings.json");
  const overrides = (
    JSON.parse((await readFile(t3Settings, "utf8").catch(() => "{}")) || "{}") as {
      projectSettingsOverrides?: Record<string, unknown>;
    }
  ).projectSettingsOverrides;
  await section(
    t3Settings,
    JSON.parse,
    [
      ["mcpServers"],
      ...Object.keys(overrides ?? {})
        .sort()
        .map((id) => ["projectSettingsOverrides", id, "mcpServers"]),
    ],
    true,
  );
  for (const file of [
    h(".gemini", "config", "mcp_config.json"),
    ...instances.map((i) => join(i, "config", "mcp_config.json")),
  ]) {
    await section(file, JSON.parse, [["mcpServers"]]);
  }
  for (const file of [
    h(".gemini", "config", "config.json"),
    ...instances.map((i) => join(i, "config", "config.json")),
  ]) {
    await section(file, JSON.parse, [["plugins"], ["skills"]]);
  }
  return lines;
}

if (import.meta.main) {
  console.log((await snapshot(homedir())).join("\n"));
}
