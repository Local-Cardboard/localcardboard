import { constants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { antigravityInstances, orMissing, runCommand, secretPaths } from "../host-files";
import { isObject, parseJson, readConfig, writeAtomically } from "./files";
import { mcpPaths, observeT3Mcp, SECRET_PLACEHOLDER, type McpPaths, type T3Entry } from "./mcp";
import { runCli } from "./run";
import { holdsSecret, snapshot } from "./snapshot";
import type { Paths } from "./cli";

interface Governed {
  path: string;
  keep?: string[];
}

export interface Undo {
  claudePlugins: string[];
  claudeMarketplaces: string[];
  codexPlugins: string[];
  codexMarketplaces: string[];
  antigravityPlugins: string[];
  /** Cached tool lists Antigravity keeps per server, which apply prunes for servers it lost. */
  antigravityCaches: string[];
}

type ServerEntry = Record<string, unknown>;
/** t3_mcp_server_update's arguments; a secret value T3 keeps shows as { stored: true }. */
interface T3CallArgs {
  name: string;
  projectId?: string;
  server: Record<string, unknown> | null;
}

interface LinkedTarget {
  target: string;
  saved: string;
  mode: number;
}

interface ExternalDir {
  target: string;
  saved: string;
}

interface Manifest {
  home: string;
  present: Governed[];
  absent: string[];
  linked?: LinkedTarget[];
  externalCaches?: ExternalDir[];
  undo: Undo;
  claude: {
    user: Record<string, ServerEntry>;
    projects: Record<string, Record<string, ServerEntry>>;
  };
  t3: T3CallArgs[];
}

const split = (id: string) => ({
  name: id.slice(0, id.lastIndexOf("@")),
  market: id.slice(id.lastIndexOf("@") + 1),
});

function governed(home: string, instances: string[], undo: Undo): Governed[] {
  const rel = (path: string) => relative(home, path);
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
    ...undo.antigravityCaches.map((cache) => ({ path: rel(cache) })),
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

async function tar(home: string, args: string[]): Promise<string> {
  const ran = await runCommand("tar", args, { cwd: home, env: process.env, seconds: 300 });
  if (ran.status !== 0) throw new Error(`tar ${args.join(" ")}: ${ran.stderr.slice(-1000)}`);
  return ran.stdout;
}

async function claudeServers(home: string, mcp: McpPaths): Promise<Manifest["claude"]> {
  const file = mcp.claudeJson;
  const parsed = parseJson(file, (await readConfig(home, file)) ?? "{}");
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
            ...(entry.oauth
              ? {
                  oauth: {
                    clientId: entry.oauth.clientId,
                    ...(entry.oauth.hasSecret ? { clientSecret: { stored: true } } : {}),
                  },
                }
              : {}),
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

/**
 * Moves a finished backup to `folder`, or to `folder-2` and on when that is taken, so a backup
 * folder either holds every file or doesn't exist.
 */
async function moveIntoPlace(staging: string, folder: string): Promise<string> {
  for (let n = 1; ; n++) {
    const at = n === 1 ? folder : `${folder}-${n}`;
    if (await exists(at)) continue;
    try {
      await rename(staging, at);
      return at;
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
    }
  }
}

const ARCHIVE = "files.tar.zst";
const LEGACY_ARCHIVE = "files.tar";

/** The backup's archive and the tar flags that read it. Backups made before zstd hold a plain tar. */
async function archiveIn(folder: string): Promise<{ file: string; flags: string[] }> {
  if (await exists(join(folder, ARCHIVE)))
    return { file: join(folder, ARCHIVE), flags: ["--zstd"] };
  return { file: join(folder, LEGACY_ARCHIVE), flags: [] };
}

async function realpathOrLoop(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return undefined;
    throw error;
  }
}

async function clearExcept(at: string, keep: string[]) {
  if (await isInsideProtected(at, keep)) return;
  const stats = await lstat(at).catch(() => undefined);
  if (!stats) return;
  const realAt = !stats.isSymbolicLink() ? await realpathOrLoop(at) : undefined;
  if (realAt !== undefined && isSecretOrInside(keep, realAt)) return;
  const inside = keep.flatMap((path) => {
    if (path === at || path.startsWith(`${at}/`)) return [path];
    if (realAt !== undefined && realAt !== at) {
      if (path === realAt) return [at];
      if (path.startsWith(`${realAt}/`)) return [join(at, relative(realAt, path))];
    }
    return [];
  });
  if (inside.includes(at)) return;
  if (inside.length === 0 || !stats.isDirectory()) return rm(at, { recursive: true, force: true });
  for (const child of await readdir(at)) await clearExcept(join(at, child), inside);
}

const isSecretOrInside = (secrets: string[], candidate: string) =>
  secrets.some((secret) => candidate === secret || candidate.startsWith(`${secret}/`));

export async function backup(paths: Paths, wanted: string, undo: Undo): Promise<string> {
  const home = await realpath(paths.home);
  const instances = await antigravityInstances(home);
  const mcp = mcpPaths(home, instances);
  const secrets = await secretPaths(home, instances);
  const inHomeCaches: string[] = [];
  const externalCacheTargets: string[] = [];
  for (const cache of undo.antigravityCaches) {
    const logical = join(home, relative(paths.home, cache));
    const realCache = await orMissing(realpath(cache));
    if (
      isSecretOrInside(secrets, logical) ||
      (realCache !== undefined && isSecretOrInside(secrets, realCache))
    )
      throw new Error(`${cache} is a secret path`);
    if (realCache !== undefined && realCache.startsWith(`${home}/`)) inHomeCaches.push(realCache);
    else if (realCache !== undefined) externalCacheTargets.push(realCache);
    else if (logical.startsWith(`${home}/`)) inHomeCaches.push(logical);
  }
  const normalizedUndo: Undo = { ...undo, antigravityCaches: inHomeCaches };
  const claude = await claudeServers(home, mcp);
  const t3 = t3Rebuild(await observeT3Mcp(mcp));
  for (const call of t3)
    if (holdsSecret({ url: call.server?.url, args: call.server?.args }))
      throw new Error(
        `T3's ${call.name} holds a URL credential or secret argument; back it up by hand first`,
      );
  const present: Governed[] = [];
  const absent: string[] = [];
  for (const each of governed(home, instances, normalizedUndo)) {
    const at = join(home, each.path);
    const realAt = await orMissing(realpath(at));
    if (
      isSecretOrInside(secrets, at) ||
      (realAt !== undefined && isSecretOrInside(secrets, realAt))
    )
      throw new Error(`${each.path} is a secret path`);
    if (await exists(at)) present.push(each);
    else absent.push(each.path);
  }
  const excludes = (
    await Promise.all(
      present.map(async (each) => {
        const at = join(home, each.path);
        const realAt = await orMissing(realpath(at));
        const secretFlags = new Set<string>();
        for (const secret of secrets) {
          if (secret.startsWith(`${at}/`)) secretFlags.add(`--exclude=./${relative(home, secret)}`);
          else if (realAt !== undefined && secret.startsWith(`${realAt}/`))
            secretFlags.add(`--exclude=./${each.path}/${relative(realAt, secret)}`);
        }
        return [
          ...(each.keep ?? []).map((child) => `--exclude=./${each.path}/${child}`),
          ...secretFlags,
        ];
      }),
    )
  ).flat();
  await mkdir(dirname(wanted), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(dirname(wanted), `.staging-${process.pid}-`));
  try {
    const archivedEntries: Governed[] = [];
    for (const each of present) {
      const at = join(home, each.path);
      const stats = await lstat(at).catch(() => undefined);
      const realAt = stats && !stats.isSymbolicLink() ? await orMissing(realpath(at)) : undefined;
      if (realAt === at) archivedEntries.push(each);
    }
    const linked: LinkedTarget[] = [];
    for (const each of present) {
      const at = join(home, each.path);
      const stats = await lstat(at).catch(() => undefined);
      if (!stats?.isSymbolicLink()) continue;
      const realAt = await orMissing(realpath(at));
      if (!realAt) continue;
      const covered = archivedEntries.some((item) => {
        const itemAt = join(home, item.path);
        if (realAt !== itemAt && !realAt.startsWith(`${itemAt}/`)) return false;
        return !(item.keep ?? []).some((child) => {
          const kept = join(itemAt, child);
          return realAt === kept || realAt.startsWith(`${kept}/`);
        });
      });
      if (covered) continue;
      const targetStats = await stat(realAt).catch(() => undefined);
      if (!targetStats?.isFile()) continue;
      const saved = join("linked", `${linked.length}`);
      await mkdir(join(staging, "linked"), { recursive: true, mode: 0o700 });
      await copyFile(realAt, join(staging, saved));
      await chmod(join(staging, saved), 0o600);
      linked.push({ target: realAt, saved, mode: targetStats.mode & 0o777 });
    }
    const externalCaches: ExternalDir[] = [];
    for (const target of externalCacheTargets) {
      const saved = join("caches", `${externalCaches.length}`);
      await mkdir(join(staging, "caches"), { recursive: true, mode: 0o700 });
      await cp(target, join(staging, saved), {
        recursive: true,
        verbatimSymlinks: true,
        filter: (source) => !isSecretOrInside(secrets, source),
      });
      externalCaches.push({ target, saved });
    }
    const archive = join(staging, ARCHIVE);
    // tar refuses to make an empty archive from no names, so an empty list comes from /dev/null.
    await tar(home, [
      "--zstd",
      "-cpf",
      archive,
      "--no-wildcards",
      ...excludes,
      ...(present.length ? present.map((each) => `./${each.path}`) : ["--files-from=/dev/null"]),
    ]);
    await chmod(archive, 0o600);
    const manifest: Manifest = {
      home,
      present,
      absent,
      ...(linked.length ? { linked } : {}),
      ...(externalCaches.length ? { externalCaches } : {}),
      undo: normalizedUndo,
      claude,
      t3,
    };
    await writeFile(join(staging, "manifest.json"), JSON.stringify(manifest, null, 2), {
      mode: 0o600,
    });
    const listing = (await snapshot(home)).join("\n");
    await writeFile(join(staging, "snapshot.txt"), `${listing}\n`, { mode: 0o600 });
    return await moveIntoPlace(staging, wanted);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function restoreT3Call(call: T3CallArgs, live: T3Entry | undefined): T3CallArgs {
  if (!call.server) return call;
  const next: Record<string, unknown> = { ...call.server };
  if (
    isObject(call.server.oauth) &&
    isObject(call.server.oauth.clientSecret) &&
    call.server.oauth.clientSecret.stored === true &&
    !(live?.oauth?.hasSecret && live.oauth.clientId === call.server.oauth.clientId)
  ) {
    next.oauth = { ...call.server.oauth, clientSecret: { secretRef: SECRET_PLACEHOLDER } };
  }
  if (isObject(call.server.headers)) {
    const liveHeaders = new Set((live?.headers ?? []).map((h) => h.name));
    next.headers = Object.fromEntries(
      Object.entries(call.server.headers).map(([name, value]) => [
        name,
        isObject(value) && value.stored === true && !liveHeaders.has(name)
          ? { secretRef: SECRET_PLACEHOLDER }
          : value,
      ]),
    );
  }
  if (isObject(call.server.env)) {
    const liveEnv = new Set(live?.env ?? []);
    next.env = Object.fromEntries(
      Object.entries(call.server.env).map(([name, value]) => [
        name,
        isObject(value) && value.stored === true && !liveEnv.has(name)
          ? { secretRef: SECRET_PLACEHOLDER }
          : value,
      ]),
    );
  }
  return { ...call, server: next };
}

async function isEmptyLockedDir(dir: string): Promise<boolean> {
  const stats = await orMissing(lstat(dir));
  if (!stats?.isDirectory()) return false;
  try {
    return (await readdir(dir)).length === 0;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      (code !== "EACCES" && code !== "EPERM") ||
      stats.nlink > 2 ||
      (process.getuid !== undefined && stats.uid !== process.getuid())
    )
      return false;
    const origMode = stats.mode & 0o7777;
    try {
      await chmod(dir, origMode | 0o400);
    } catch {
      return false;
    }
    try {
      return (await readdir(dir)).length === 0;
    } catch {
      return false;
    } finally {
      await chmod(dir, origMode).catch(() => {});
    }
  }
}

type ClearableCheck = (logicalDir: string, physicalDir: string) => boolean;

async function resolveThroughExisting(
  path: string,
  secrets: string[],
  clearable?: ClearableCheck,
): Promise<{ full: string; blockedByEmpty: boolean } | undefined> {
  const tail: string[] = [];
  let cur = path;
  let blocked: unknown;
  for (;;) {
    let resolved: string;
    try {
      resolved = await realpath(cur);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ELOOP") {
        if (blocked !== undefined) throw blocked;
        return undefined;
      }
      if (code === "EACCES" || code === "EPERM") {
        blocked ??= error;
      } else if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
      const parent = dirname(cur);
      if (parent === cur) {
        if (blocked !== undefined) throw blocked;
        return undefined;
      }
      tail.push(basename(cur));
      cur = parent;
      continue;
    }
    const full = tail.length ? join(resolved, ...tail.reverse()) : resolved;
    if (blocked !== undefined && !isSecretOrInside(secrets, full)) {
      if (clearable?.(cur, resolved) && (await isEmptyLockedDir(resolved)))
        return { full, blockedByEmpty: true };
      throw blocked;
    }
    return { full, blockedByEmpty: false };
  }
}

async function isInsideProtected(at: string, keep: string[]): Promise<boolean> {
  if (isSecretOrInside(keep, at)) return true;
  const parent = await resolveThroughExisting(dirname(at), keep);
  return parent !== undefined && isSecretOrInside(keep, join(parent.full, basename(at)));
}

async function isProtectedDest(
  secrets: string[],
  dest: string,
  clearable?: ClearableCheck,
): Promise<boolean> {
  if (isSecretOrInside(secrets, dest)) return true;
  const parent = await resolveThroughExisting(dirname(dest), secrets, clearable);
  if (parent !== undefined && isSecretOrInside(secrets, join(parent.full, basename(dest))))
    return true;
  if (parent?.blockedByEmpty) return false;
  try {
    const realDest = await realpathOrLoop(dest);
    return realDest !== undefined && isSecretOrInside(secrets, realDest);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      (code === "EACCES" || code === "EPERM") &&
      parent !== undefined &&
      clearable?.(dirname(dest), parent.full) &&
      (await isEmptyLockedDir(parent.full))
    )
      return false;
    throw error;
  }
}

async function preflightWriteParent(path: string) {
  let cur = dirname(path);
  for (;;) {
    const stats = await orMissing(lstat(cur));
    if (stats) {
      const resolved = stats.isSymbolicLink() ? await stat(cur) : stats;
      if (!resolved.isDirectory()) {
        throw Object.assign(new Error(`${cur} is not a directory`), { code: "ENOTDIR" });
      }
      await access(cur, constants.W_OK | constants.X_OK);
      return;
    }
    const parent = dirname(cur);
    if (parent === cur) return;
    cur = parent;
  }
}

async function preflightClear(at: string, keep: string[]) {
  if (await isInsideProtected(at, keep)) return;
  const stats = await orMissing(lstat(at));
  if (!stats) return;
  const realAt = !stats.isSymbolicLink() ? await realpathOrLoop(at) : undefined;
  if (realAt !== undefined && isSecretOrInside(keep, realAt)) return;
  const inside = keep.flatMap((path) => {
    if (path === at || path.startsWith(`${at}/`)) return [path];
    if (realAt !== undefined && realAt !== at) {
      if (path === realAt) return [at];
      if (path.startsWith(`${realAt}/`)) return [join(at, relative(realAt, path))];
    }
    return [];
  });
  if (inside.includes(at)) return;
  if (inside.length === 0 || !stats.isDirectory()) {
    await access(dirname(at), constants.W_OK | constants.X_OK);
  }
  if (!stats.isDirectory()) return;
  let children: string[];
  try {
    children = await readdir(at);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (
      (code === "EACCES" || code === "EPERM") &&
      inside.length === 0 &&
      (await isEmptyLockedDir(at))
    )
      return;
    throw error;
  }
  if (
    children.some((child) => {
      const childPath = join(at, child);
      return !inside.some((kept) => kept === childPath || kept.startsWith(`${childPath}/`));
    })
  ) {
    await access(at, constants.W_OK | constants.X_OK);
  }
  for (const child of children) await preflightClear(join(at, child), inside);
}

const isProtectedPath = (secrets: string[], dest: string, resolvedDest: string | undefined) =>
  isSecretOrInside(secrets, dest) ||
  (resolvedDest !== undefined && isSecretOrInside(secrets, resolvedDest));

const hasProtectedChild = (secrets: string[], dest: string, resolvedDest: string | undefined) =>
  secrets.some(
    (secret) =>
      secret.startsWith(`${dest}/`) ||
      (resolvedDest !== undefined && secret.startsWith(`${resolvedDest}/`)),
  );

async function preflightCopy(
  savedAt: string,
  dest: string,
  resolvedDest: string | undefined,
  secrets: string[],
  destKept = false,
) {
  if (isProtectedPath(secrets, dest, resolvedDest)) return;
  const stats = await lstat(savedAt);
  const liveDestStats = destKept ? await orMissing(lstat(dest)) : undefined;
  const isKeptDir = Boolean(
    liveDestStats?.isDirectory() && hasProtectedChild(secrets, dest, resolvedDest),
  );
  if (!stats.isDirectory() && isKeptDir) {
    throw Object.assign(new Error(`cannot replace retained directory ${dest} with ${savedAt}`), {
      code: "EISDIR",
    });
  }
  if (stats.isDirectory()) {
    const children = await readdir(savedAt);
    let needsWrite = false;
    for (const child of children) {
      const childSaved = join(savedAt, child);
      const childDest = join(dest, child);
      const childResolved = resolvedDest === undefined ? undefined : join(resolvedDest, child);
      if (isProtectedPath(secrets, childDest, childResolved)) continue;
      const childSavedStats = await lstat(childSaved);
      const childLiveStats = isKeptDir ? await orMissing(lstat(childDest)) : undefined;
      const childLiveKeptDir = Boolean(
        childLiveStats?.isDirectory() && hasProtectedChild(secrets, childDest, childResolved),
      );
      const childKeptDir = childSavedStats.isDirectory() && childLiveKeptDir;
      if (isKeptDir && !childKeptDir) needsWrite = true;
      await preflightCopy(childSaved, childDest, childResolved, secrets, childLiveKeptDir);
    }
    if (needsWrite) await access(dest, constants.W_OK | constants.X_OK);
    return;
  }
  if (stats.isFile()) {
    const handle = await open(savedAt, "r");
    await handle.close();
    return;
  }
  if (stats.isSymbolicLink()) await readlink(savedAt);
}

export async function rollback(paths: Paths, folder: string, env: NodeJS.ProcessEnv) {
  const home = await realpath(paths.home);
  const manifest = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8")) as Manifest;
  const manifestHome = (await orMissing(realpath(manifest.home))) ?? manifest.home;
  if (manifestHome !== home)
    throw new Error(`backup was made for ${manifest.home}, not ${paths.home}`);
  const { file: files, flags } = await archiveIn(folder);
  const members = (await tar(home, [...flags, "-tf", files, "--quoting-style=literal"]))
    .split("\n")
    .filter((line) => line.length > 0);

  const instances = await antigravityInstances(home);
  const mcp = mcpPaths(home, instances);
  const secrets = await secretPaths(home, instances);
  const homeRoots = [
    ...manifest.absent.map((path) => ({ at: join(home, path), keep: secrets })),
    ...manifest.present.map((each) => {
      const at = join(home, each.path);
      return {
        at,
        keep: [...secrets, ...(each.keep ?? []).map((child) => join(at, child))],
      };
    }),
  ];
  const overlapsKeep = (keep: string[], candidate: string) =>
    keep.some(
      (kept) =>
        kept === candidate || kept.startsWith(`${candidate}/`) || candidate.startsWith(`${kept}/`),
    );
  const isClearableDir: ClearableCheck = (logicalDir, physicalDir) =>
    homeRoots.some(
      ({ at, keep }) =>
        (logicalDir === at || logicalDir.startsWith(`${at}/`)) &&
        !overlapsKeep(keep, logicalDir) &&
        !overlapsKeep(keep, physicalDir),
    );
  const willClearEntry = (logical: string, physical: string, isDirectory: boolean) =>
    homeRoots.some(
      ({ at, keep }) =>
        (logical === at || logical.startsWith(`${at}/`)) &&
        !isSecretOrInside(keep, logical) &&
        !isSecretOrInside(keep, physical) &&
        (!isDirectory || (!overlapsKeep(keep, logical) && !overlapsKeep(keep, physical))),
    );
  const hasClearedNonDirAncestor = async (path: string): Promise<boolean> => {
    const rel = relative(home, path);
    if (!rel || rel.startsWith("..")) return false;
    const parts = rel.split("/").slice(0, -1);
    let cur = home;
    for (const part of parts) {
      cur = join(cur, part);
      const stats = await lstat(cur).catch(() => undefined);
      if (!stats) return false;
      if (!stats.isDirectory()) {
        const parentReal = await realpathOrLoop(dirname(cur));
        const resolved = parentReal ? join(parentReal, basename(cur)) : cur;
        if (willClearEntry(cur, resolved, false)) return true;
        if (!stats.isSymbolicLink()) return false;
      }
    }
    return false;
  };
  const isClearedSymlink = async (path: string): Promise<boolean> => {
    const stats = await lstat(path).catch(() => undefined);
    if (!stats?.isSymbolicLink()) return false;
    const parentReal = await realpathOrLoop(dirname(path));
    const resolved = parentReal ? join(parentReal, basename(path)) : path;
    return willClearEntry(path, resolved, false);
  };
  const excludedPrefixes = new Set(
    secrets
      .filter((secret) => secret.startsWith(`${home}/`))
      .map((secret) => relative(home, secret)),
  );
  const excludeFlags = new Set([...excludedPrefixes].map((relPath) => `--exclude=./${relPath}`));
  for (const member of members) {
    const raw = member.replace(/\/$/, "");
    const relPath = raw.replace(/^\.\//, "");
    if (!relPath) continue;
    const dest = join(home, relPath);
    if ((await hasClearedNonDirAncestor(dest)) || (await isClearedSymlink(dest))) continue;
    if (await isProtectedDest(secrets, dest, isClearableDir)) {
      excludedPrefixes.add(relPath);
      excludeFlags.add(`--exclude=./${relPath}`);
      excludeFlags.add(`--exclude=${raw}`);
    }
  }
  const isExcludedMember = (relPath: string) =>
    [...excludedPrefixes].some((prefix) => relPath === prefix || relPath.startsWith(`${prefix}/`));

  // Check every live cleanup, archive destination, linked target, and saved external cache
  // before deleting any live file, so a permission or type conflict aborts rollback cleanly.
  await observeT3Mcp(mcp);
  for (const { target, saved } of manifest.linked ?? []) {
    if (await isProtectedDest(secrets, target)) continue;
    const targetStats = await orMissing(lstat(target));
    if (targetStats?.isDirectory()) {
      throw Object.assign(new Error(`cannot restore linked file over directory ${target}`), {
        code: "EISDIR",
      });
    }
    await preflightWriteParent(target);
    await readFile(join(folder, saved), "utf8");
  }
  for (const { target, saved } of manifest.externalCaches ?? []) {
    if (await isProtectedDest(secrets, target)) continue;
    if (!(await orMissing(lstat(target)))) await preflightWriteParent(target);
    await preflightClear(target, secrets);
    const parent = await resolveThroughExisting(dirname(target), secrets);
    const resolvedTarget = parent ? join(parent.full, basename(target)) : undefined;
    await preflightCopy(join(folder, saved), target, resolvedTarget, secrets, true);
  }
  for (const { at, keep } of homeRoots) await preflightClear(at, keep);
  const lstatMaybeCleared = async (path: string) => {
    if (await hasClearedNonDirAncestor(path)) return undefined;
    try {
      return await orMissing(lstat(path));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ELOOP") {
        let cur = dirname(path);
        for (;;) {
          const parent = dirname(cur);
          if (parent === cur) throw error;
          try {
            const stats = await lstat(cur);
            if (willClearEntry(cur, cur, stats.isDirectory())) return undefined;
            throw error;
          } catch (inner) {
            if ((inner as NodeJS.ErrnoException).code === "ELOOP") {
              cur = parent;
              continue;
            }
            throw error;
          }
        }
      }
      if (code !== "EACCES" && code !== "EPERM") throw error;
      const resolved = await resolveThroughExisting(dirname(path), secrets, isClearableDir);
      if (resolved?.blockedByEmpty) return undefined;
      if (
        resolved !== undefined &&
        isClearableDir(dirname(path), resolved.full) &&
        (await isEmptyLockedDir(resolved.full))
      )
        return undefined;
      throw error;
    }
  };
  for (const member of members) {
    const isDir = member.endsWith("/");
    const relPath = member.replace(/\/$/, "").replace(/^\.\//, "");
    if (!relPath || isExcludedMember(relPath)) continue;
    const dest = join(home, relPath);
    const destStats = await lstatMaybeCleared(dest);
    const destPhysical =
      destStats && !destStats.isSymbolicLink() ? ((await realpathOrLoop(dest)) ?? dest) : dest;
    const destClearable = willClearEntry(dest, destPhysical, destStats?.isDirectory() ?? true);
    if (!destClearable && destStats?.isDirectory()) {
      if (isDir) continue;
      throw Object.assign(new Error(`cannot extract ${relPath} over directory ${dest}`), {
        code: "EISDIR",
      });
    }
    let cur = dirname(dest);
    for (;;) {
      const curStats = await lstatMaybeCleared(cur);
      if (curStats) {
        const curPhysical = !curStats.isSymbolicLink() ? ((await realpathOrLoop(cur)) ?? cur) : cur;
        if (!willClearEntry(cur, curPhysical, curStats.isDirectory())) {
          const resolved = curStats.isSymbolicLink() ? await stat(cur) : curStats;
          if (!resolved.isDirectory()) {
            throw Object.assign(new Error(`${cur} is not a directory`), { code: "ENOTDIR" });
          }
          await access(cur, constants.W_OK | constants.X_OK);
          break;
        }
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  const secretExcludes = [...excludeFlags];
  for (const path of manifest.absent) await clearExcept(join(home, path), secrets);
  for (const each of manifest.present) {
    const at = join(home, each.path);
    await clearExcept(at, [...secrets, ...(each.keep ?? []).map((child) => join(at, child))]);
  }
  await tar(home, [...flags, "-xpf", files, "--no-wildcards", ...secretExcludes]);
  const restoreLinked = async () => {
    for (const { target, saved, mode } of manifest.linked ?? []) {
      if (await isProtectedDest(secrets, target)) continue;
      await mkdir(dirname(target), { recursive: true });
      await writeAtomically(target, await readFile(join(folder, saved), "utf8"), {
        followLink: false,
      });
      await chmod(target, mode);
    }
  };
  await restoreLinked();
  for (const { target, saved } of manifest.externalCaches ?? []) {
    if (await isProtectedDest(secrets, target)) continue;
    await clearExcept(target, secrets);
    await mkdir(dirname(target), { recursive: true });
    const savedRoot = join(folder, saved);
    await cp(savedRoot, target, {
      recursive: true,
      verbatimSymlinks: true,
      filter: async (source) => {
        const rel = relative(savedRoot, source);
        return !(await isProtectedDest(secrets, rel ? join(target, rel) : target));
      },
    });
  }

  // Codex's plugin cache is Codex's to write: reinstall through its CLI from the restored
  // marketplace copy, then put config.toml back, since an install switches the plugin on.
  for (const id of manifest.undo.codexPlugins)
    await runCli(home, env, "codex", ["plugin", "add", id, "--json"]);
  if (manifest.undo.codexPlugins.length) {
    await tar(home, [
      ...flags,
      "-xpf",
      files,
      "--no-wildcards",
      ...secretExcludes,
      "./.codex/config.toml",
    ]);
    await restoreLinked();
  }

  // Claude's own servers, through its CLI: ~/.claude.json also holds its sign-in state.
  const now = await claudeServers(home, mcp);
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
  const currentEntries = await observeT3Mcp(mcp);
  const current = t3Rebuild(currentEntries);
  const key = (call: T3CallArgs) => `${call.projectId ?? ""}/${call.name}`;
  const liveByKey = new Map(
    currentEntries.map((entry) => [`${entry.project?.id ?? ""}/${entry.name}`, entry]),
  );
  const wanted = new Map(manifest.t3.map((call) => [key(call), call]));
  const forAgent: T3CallArgs[] = [
    ...current.filter((call) => !wanted.has(key(call))).map((call) => ({ ...call, server: null })),
    ...manifest.t3
      .filter(
        (call) =>
          !same(
            current.find((c) => key(c) === key(call)),
            call,
          ),
      )
      .map((call) => restoreT3Call(call, liveByKey.get(key(call)))),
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
