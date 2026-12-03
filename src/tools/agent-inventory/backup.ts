// Backs up everything the apply script may change, and puts it back exactly. A backup is a
// folder (0700) holding files.tar (symlinks and modes kept), manifest.json (which paths existed,
// what apply removes through the agents' CLIs, Claude's and T3's server entries) and
// snapshot.txt (the listing a rollback must reproduce). Secret files are never copied in.
import { lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { runCommand, secretPaths } from "../host-files";
import { observeMcp, type T3Entry } from "./mcp";
import { runCli } from "./run";
import { snapshot } from "./snapshot";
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
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function tar(home: string, args: string[]) {
  const ran = await runCommand("tar", args, { cwd: home, env: process.env, seconds: 300 });
  if (ran.status !== 0) throw new Error(`tar ${args.join(" ")}: ${ran.stderr.slice(-1000)}`);
}

/** Claude's own server entries. One holding a header or env value can't be kept without copying a secret. */
async function claudeServers(paths: Paths): Promise<Manifest["claude"]> {
  const text = await readFile(paths.mcp.claudeJson, "utf8").catch(() => "{}");
  const parsed = JSON.parse(text) as Json;
  const clean = (servers: unknown, where: string) => {
    const kept: Record<string, ServerEntry> = {};
    for (const [name, entry] of Object.entries(isObject(servers) ? servers : {})) {
      const holdsValues =
        isObject(entry) &&
        [entry.headers, entry.env].some((v) => isObject(v) && Object.keys(v).length > 0);
      if (holdsValues)
        throw new Error(
          `Claude's ${name} (${where}) has header or env values; back it up by hand first`,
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

const t3Rebuild = (entries: T3Entry[]): T3CallArgs[] =>
  entries.flatMap((entry) => {
    if (!entry.transport) return [];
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
    return [
      { name: entry.name, ...(entry.project ? { projectId: entry.project.id } : {}), server },
    ];
  });

export async function backup(paths: Paths, folder: string, undo: Undo): Promise<string> {
  const { home, instances } = paths;
  const secrets = await secretPaths(home, instances);
  await mkdir(folder, { recursive: true, mode: 0o700 });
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
  await tar(home, [
    "-cpf",
    join(folder, "files.tar"),
    ...excludes,
    ...present.map((each) => `./${each.path}`),
  ]);
  const manifest: Manifest = {
    home,
    present,
    absent,
    undo,
    claude: await claudeServers(paths),
    t3: t3Rebuild((await observeMcp(paths.mcp)).t3),
  };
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

  for (const path of manifest.absent) await rm(join(home, path), { recursive: true, force: true });
  for (const each of manifest.present) {
    const at = join(home, each.path);
    if (!each.keep) await rm(at, { recursive: true, force: true });
    else
      for (const child of (await readdir(at).catch(() => [])).filter(
        (name) => !each.keep?.includes(name),
      )) {
        await rm(join(at, child), { recursive: true, force: true });
      }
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
