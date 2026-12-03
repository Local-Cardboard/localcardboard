// Backs up everything the apply script may change, and puts it back exactly. A backup is a
// folder (0700) holding files.tar (symlinks and modes kept), manifest.json (which paths existed,
// what apply removes through the agents' CLIs, Claude's and T3's server entries) and
// snapshot.txt (the listing a rollback must reproduce). Secret files are never copied in.
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { runCommand, secretPaths } from "../host-files";
import { isObject, parseJson, readConfig } from "./files";
import { observeMcp, type T3Entry } from "./mcp";
import { runCli } from "./run";
import { holdsSecret, snapshot } from "./snapshot";
import type { Paths } from "./cli";

/** A path under home the apply script may change. `keep` names children it leaves alone. */
interface Governed {
  path: string;
  keep?: string[];
}

/** What apply is about to remove through the agents' own CLIs; a rollback reinstalls it. */
export interface Undo {
  claudePlugins: string[];
  claudeMarketplaces: string[];
  codexPlugins: string[];
  codexMarketplaces: string[];
  antigravityPlugins: string[];
}

type ServerEntry = Record<string, unknown>;
/** t3_mcp_server_update's arguments; a secret value T3 keeps shows as { stored: true }. */
interface T3CallArgs {
  name: string;
  projectId?: string;
  server: Record<string, unknown> | null;
}

interface Manifest {
  home: string;
  present: Governed[];
  absent: string[];
  undo: Undo;
  /** Claude's own servers (~/.claude.json is a secret file, so only these entries are kept). */
  claude: {
    user: Record<string, ServerEntry>;
    projects: Record<string, Record<string, ServerEntry>>;
  };
  /** T3's list, as the t3_mcp_server_update calls that rebuild it. */
  t3: T3CallArgs[];
}

const split = (id: string) => ({
  name: id.slice(0, id.lastIndexOf("@")),
  market: id.slice(id.lastIndexOf("@") + 1),
});

function governed(paths: Paths, undo: Undo): Governed[] {
  const { instances } = paths;
  const rel = (path: string) => relative(paths.home, path);
  const inInstance = (instance: string, ...parts: string[]) => rel(join(instance, ...parts));
  const codexMarkets = new Set([
    ...undo.codexMarketplaces,
    ...undo.codexPlugins.map((id) => split(id).market),
  ]);
  return [
    { path: ".agents/skills" },
    { path: ".agents/.skill-lock.json" },
    { path: ".claude/skills", keep: ["synced", ".trash", ".staging"] },
    { path: ".claude/settings.json" },
    { path: ".claude/plugins/installed_plugins.json" },
    { path: ".claude/plugins/known_marketplaces.json" },
    ...undo.claudePlugins.flatMap((id) => {
      const { name, market } = split(id);
      // Its marketplace goes too once nothing else uses it, which apply finds out a pass later.
      return [
        { path: `.claude/plugins/cache/${market}/${name}` },
        { path: `.claude/plugins/data/${name}-${market}` },
        { path: `.claude/plugins/marketplaces/${market}` },
      ];
    }),
    ...undo.claudeMarketplaces.flatMap((market) => [
      { path: `.claude/plugins/marketplaces/${market}` },
      { path: `.claude/plugins/cache/${market}` },
    ]),
    { path: ".codex/config.toml" },
    ...[...codexMarkets].map((market) => ({ path: `.codex/.tmp/marketplaces/${market}` })),
    { path: ".gemini/config/skills" },
    { path: ".gemini/config/skills.json" },
    { path: ".gemini/config/mcp_config.json" },
    { path: ".gemini/config/config.json" },
    { path: ".gemini/config/import_manifest.json" },
    ...undo.antigravityPlugins.flatMap((name) => [
      { path: `.gemini/config/plugins/${name}` },
      { path: `.gemini/antigravity-cli/plugin_data/${name}` },
    ]),
    { path: "skill-sources" },
    ...instances.flatMap((instance) => [
      { path: inInstance(instance, "config", "skills.json") },
      { path: inInstance(instance, "config", "mcp_config.json") },
      { path: inInstance(instance, "config", "config.json") },
      ...undo.antigravityPlugins.flatMap((name) => [
        { path: inInstance(instance, "config", "plugins", name) },
        { path: inInstance(instance, "antigravity-acp", "plugin_data", name) },
      ]),
    ]),
  ];
}

const exists = async (path: string) => (await lstat(path).catch(() => undefined)) !== undefined;

async function tar(home: string, args: string[]) {
  const ran = await runCommand("tar", args, { cwd: home, env: process.env, seconds: 300 });
  if (ran.status !== 0) throw new Error(`tar ${args.join(" ")}: ${ran.stderr.slice(-1000)}`);
}

/** Claude's own server entries. One holding a header or env value can't be kept without copying a secret. */
async function claudeServers(paths: Paths): Promise<Manifest["claude"]> {
  const file = paths.mcp.claudeJson;
  const parsed = parseJson(file, (await readConfig(paths.home, file)) ?? "{}");
  const clean = (servers: unknown, where: string) => {
    const kept: Record<string, ServerEntry> = {};
    for (const [name, entry] of Object.entries(isObject(servers) ? servers : {})) {
      if (holdsSecret(entry))
        throw new Error(
          `Claude's ${name} (${where}) holds a header, env value, URL credential or secret argument; back it up by hand first`,
        );
      kept[name] = isObject(entry) ? entry : {};
    }
    return kept;
  };
  const projects = isObject(parsed.projects) ? parsed.projects : {};
  return {
    user: clean(parsed.mcpServers, "user"),
    projects: Object.fromEntries(
      Object.entries(projects)
        .map(
          ([folder, project]) =>
            [folder, clean(isObject(project) ? project.mcpServers : undefined, folder)] as const,
        )
        .filter(([, servers]) => Object.keys(servers).length > 0),
    ),
  };
}

/** The calls that rebuild T3's list; a project's entry that only switches a server keeps just that. */
const t3Rebuild = (entries: T3Entry[]): T3CallArgs[] =>
  entries.map((entry) => {
    const where = entry.project ? { projectId: entry.project.id } : {};
    if (!entry.transport) return { name: entry.name, ...where, server: { enabled: entry.enabled } };
    const stored = (names: string[]) =>
      Object.fromEntries(names.map((name) => [name, { stored: true }]));
    const server =
      entry.transport.kind === "web"
        ? {
            url: entry.transport.url,
            ...(entry.headers.length ? { headers: stored(entry.headers.map((h) => h.name)) } : {}),
          }
        : {
            command: entry.transport.command,
            args: entry.transport.args,
            ...(entry.env.length ? { env: stored(entry.env) } : {}),
          };
    return {
      name: entry.name,
      ...where,
      server: { ...server, ...(entry.enabled ? {} : { enabled: false }) },
    };
  });

/** Makes a new folder at `folder`, or beside it with -2, -3… when that name is taken; returns it. */
async function freshFolder(folder: string): Promise<string> {
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 });
  for (let n = 1; ; n++) {
    const at = n === 1 ? folder : `${folder}-${n}`;
    try {
      await mkdir(at, { mode: 0o700 });
      return at;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

/** Removes `at` and everything in it except the paths in `keep`, and the folders that hold them. */
async function clearExcept(at: string, keep: string[]) {
  const inside = keep.filter((path) => path === at || path.startsWith(`${at}/`));
  if (inside.includes(at)) return;
  const stats = await lstat(at).catch(() => undefined);
  if (!stats) return;
  if (inside.length === 0 || !stats.isDirectory()) return rm(at, { recursive: true, force: true });
  for (const child of await readdir(at)) await clearExcept(join(at, child), inside);
}

/** Backs up into a new folder at `wanted` (or beside it, when that name is taken); returns the folder. */
export async function backup(paths: Paths, wanted: string, undo: Undo): Promise<string> {
  const { home, instances } = paths;
  const secrets = await secretPaths(home, instances);
  // Everything that can refuse comes first, so a refused backup leaves no folder behind.
  const claude = await claudeServers(paths);
  const t3 = t3Rebuild((await observeMcp(paths.mcp)).t3);
  for (const call of t3)
    if (holdsSecret({ url: call.server?.url, args: call.server?.args }))
      throw new Error(
        `T3's ${call.name} holds a URL credential or secret argument; back it up by hand first`,
      );
  const present: Governed[] = [];
  const absent: string[] = [];
  for (const each of governed(paths, undo)) {
    const at = join(home, each.path);
    if (secrets.some((secret) => at === secret || at.startsWith(`${secret}/`)))
      throw new Error(`${each.path} is a secret path`);
    if (await exists(at)) present.push(each);
    else absent.push(each.path);
  }
  const inside = (each: Governed) => (secret: string) =>
    secret.startsWith(`${join(home, each.path)}/`);
  const excludes = present.flatMap((each) => [
    ...(each.keep ?? []).map((child) => `--exclude=./${each.path}/${child}`),
    ...secrets.filter(inside(each)).map((secret) => `--exclude=./${relative(home, secret)}`),
  ]);
  const folder = await freshFolder(wanted);
  // tar refuses to make an empty archive from no names, so an empty list comes from /dev/null.
  await tar(home, [
    "-cpf",
    join(folder, "files.tar"),
    ...excludes,
    ...(present.length ? present.map((each) => `./${each.path}`) : ["--files-from=/dev/null"]),
  ]);
  const manifest: Manifest = { home, present, absent, undo, claude, t3 };
  await writeFile(join(folder, "manifest.json"), JSON.stringify(manifest, null, 2), {
    mode: 0o600,
  });
  const listing = (await snapshot(home)).join("\n");
  await writeFile(join(folder, "snapshot.txt"), `${listing}\n`, { mode: 0o600 });
  return folder;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Puts every governed path back as the backup found it; returns the snapshot's differences and T3 calls still to make. */
export async function rollback(paths: Paths, folder: string, env: NodeJS.ProcessEnv) {
  const { home } = paths;
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8")) as Manifest;
  if (manifest.home !== home) throw new Error(`backup was made for ${manifest.home}, not ${home}`);
  const files = join(folder, "files.tar");
  // Nothing is removed until the archive reads to its end.
  await tar(home, ["-tf", files]);

  // Key files were never copied in, so they stay where they are, as do the children a path keeps.
  const secrets = await secretPaths(home, paths.instances);
  for (const path of manifest.absent) await clearExcept(join(home, path), secrets);
  for (const each of manifest.present) {
    const at = join(home, each.path);
    await clearExcept(at, [...secrets, ...(each.keep ?? []).map((child) => join(at, child))]);
  }
  await tar(home, ["-xpf", files]);

  // Codex's plugin cache is Codex's to write: reinstall through its CLI from the restored
  // marketplace copy, then put config.toml back, since an install switches the plugin on.
  for (const id of manifest.undo.codexPlugins)
    await runCli(home, env, "codex", ["plugin", "add", id, "--json"]);
  if (manifest.undo.codexPlugins.length) await tar(home, ["-xpf", files, "./.codex/config.toml"]);

  // Claude's own servers, through its CLI: ~/.claude.json also holds its sign-in state.
  const now = await claudeServers(paths);
  const restore = async (
    wanted: Record<string, ServerEntry>,
    have: Record<string, ServerEntry>,
    folder?: string,
  ) => {
    const scope = folder ? ["-s", "local"] : ["-s", "user"];
    const cwd = folder ?? home;
    for (const name of Object.keys(have)) {
      if (!same(have[name], wanted[name]))
        await runCli(home, env, "claude", ["mcp", "remove", name, ...scope], cwd);
    }
    for (const [name, entry] of Object.entries(wanted)) {
      if (!same(have[name], entry))
        await runCli(
          home,
          env,
          "claude",
          ["mcp", "add-json", name, JSON.stringify(entry), ...scope],
          cwd,
        );
    }
  };
  await restore(manifest.claude.user, now.user);
  for (const folder of new Set([
    ...Object.keys(manifest.claude.projects),
    ...Object.keys(now.projects),
  ])) {
    if (await exists(folder))
      await restore(manifest.claude.projects[folder] ?? {}, now.projects[folder] ?? {}, folder);
  }

  // T3's list: only an agent can change it, so the calls come back.
  const current = t3Rebuild((await observeMcp(paths.mcp)).t3);
  const key = (call: T3CallArgs) => `${call.projectId ?? ""}/${call.name}`;
  const wanted = new Map(manifest.t3.map((call) => [key(call), call]));
  const forAgent: T3CallArgs[] = [
    ...current.filter((call) => !wanted.has(key(call))).map((call) => ({ ...call, server: null })),
    ...manifest.t3.filter(
      (call) =>
        !same(
          current.find((c) => key(c) === key(call)),
          call,
        ),
    ),
  ];

  const before = (await readFile(join(folder, "snapshot.txt"), "utf8")).trimEnd().split("\n");
  const after = await snapshot(home);
  const afterSet = new Set(after);
  const beforeSet = new Set(before);
  const differences = [
    ...before.filter((line) => !afterSet.has(line)).map((line) => `- ${line}`),
    ...after.filter((line) => !beforeSet.has(line)).map((line) => `+ ${line}`),
  ];
  return { differences, forAgent };
}
