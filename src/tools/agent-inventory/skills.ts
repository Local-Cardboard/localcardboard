import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  cp,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { parseDocument } from "yaml";
import { antigravityInstances, secretPaths } from "../host-files";
import {
  checkedTomlEdit,
  isObject,
  isProtectedTarget,
  parseJson,
  parseTomlFile,
  readConfig,
  tomlHeaderKeys,
  withoutTables,
  withoutTomlMember,
  writeAtomically,
  type Json,
} from "./files";
import type { Agent, Inventory } from "./inventory";
import { t3Projects } from "./mcp";
import { runCli } from "./run";

export const SKILLS_CLI = "skills@1.9.0";

export interface Layout {
  home: string;
  canonical: string;
  lock: string;
  links: Record<LinkAgent, string>;
  codexConfig: string;
  codexSkills: string;
  instanceSkills: string[];
  skillsJson: string[];
  npmSources: string;
  t3Settings: string;
  t3State: string;
}
export type LinkAgent = Extract<Agent, "claude" | "antigravity">;
const LINK_AGENTS: LinkAgent[] = ["claude", "antigravity"];
const CLAUDE_OWNED = ["synced", ".trash", ".staging"];

export function layout(home: string, instances: string[] = []): Layout {
  return {
    home,
    canonical: join(home, ".agents", "skills"),
    lock: join(home, ".agents", ".skill-lock.json"),
    links: {
      claude: join(home, ".claude", "skills"),
      antigravity: join(home, ".gemini", "config", "skills"),
    },
    codexConfig: join(home, ".codex", "config.toml"),
    codexSkills: join(home, ".codex", "skills"),
    instanceSkills: instances.map((instance) => join(instance, "config", "skills")),
    skillsJson: [
      join(home, ".gemini", "config", "skills.json"),
      ...instances.map((instance) => join(instance, "config", "skills.json")),
    ],
    npmSources: join(home, "skill-sources", "npm"),
    t3Settings: join(home, ".t3", "userdata", "settings.json"),
    t3State: join(home, ".t3", "userdata", "statev2.sqlite"),
  };
}

const expand = (home: string, path: string) =>
  path.startsWith("~/") ? join(home, path.slice(2)) : path;
const linkTarget = (paths: Layout, agent: LinkAgent, skill: string) =>
  relative(paths.links[agent], join(paths.canonical, skill));
const skillMd = (paths: Layout, skill: string) => join(paths.canonical, skill, "SKILL.md");

type Entry =
  | { kind: "link"; target: string; resolves: boolean }
  | { kind: "folder"; hasSkillMd: boolean }
  | { kind: "file" };

export interface Installed {
  files: Map<string, string>;
  manualInSkillMd: boolean;
  codexImplicit: boolean | undefined;
}

export interface SkillsState {
  installed: Map<string, Installed>;
  edited: Set<string>;
  lock: Map<string, { source: string; commit?: string }>;
  codexOwn: string[];
  instancesApart: string[];
  excluded: { file: string; names: string[] }[];
  links: Record<LinkAgent, Map<string, Entry>>;
  codexOff: Set<string>;
  codexOffNames: Set<string>;
  t3Off: { where?: string; names: string[] }[];
  orphans: string[];
  protectedSkills?: Set<string>;
}

const missing = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
async function maybe<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

async function filesOf(folder: string, inside = ""): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const name of ((await maybe(readdir(join(folder, inside)))) ?? []).sort()) {
    const path = inside ? `${inside}/${name}` : name;
    const stats = await lstat(join(folder, path));
    if (stats.isDirectory())
      for (const [file, hash] of await filesOf(folder, path)) files.set(file, hash);
    else if (path !== "agents/openai.yaml") {
      const body = stats.isSymbolicLink()
        ? `link:${await readlink(join(folder, path))}`
        : await readFile(join(folder, path));
      files.set(path, createHash("sha256").update(body).digest("hex"));
    }
  }
  return files;
}

/** A SKILL.md's YAML front matter, or nothing when it has none that parses. */
export function parseFrontMatter(text: string): Json {
  const body = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const block = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(body)?.[1];
  if (block === undefined) return {};
  const document = parseDocument(block);
  if (document.errors.length > 0) return {};
  try {
    const value: unknown = document.toJS();
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

/** Claude and Antigravity keep a skill from the model when its SKILL.md says so. */
export const saysManual = (text: string) => {
  const value = parseFrontMatter(text)["disable-model-invocation"];
  return value === true || value === "true";
};

async function entryAt(path: string): Promise<Entry> {
  const stats = await lstat(path);
  if (stats.isSymbolicLink()) {
    const resolves = (await maybe(realpath(path))) !== undefined;
    return { kind: "link", target: await readlink(path), resolves };
  }
  if (stats.isDirectory())
    return {
      kind: "folder",
      hasSkillMd: (await maybe(lstat(join(path, "SKILL.md")))) !== undefined,
    };
  return { kind: "file" };
}

const gitObject = (kind: "blob" | "tree", body: Buffer) =>
  createHash("sha1").update(`${kind} ${body.length}\0`).update(body).digest();

/**
 * The tree hash git write-tree gives a folder after git add -A, worked out without git. Every file
 * counts, ignored ones too. `skip` leaves out one file by its path in the folder.
 */
async function treeHash(folder: string, skip?: string, inside = ""): Promise<Buffer | undefined> {
  const entries: { mode: string; name: string; key: Buffer; hash: Buffer }[] = [];
  for (const name of (await maybe(readdir(join(folder, inside)))) ?? []) {
    const path = inside ? `${inside}/${name}` : name;
    if (name === ".git" || path === skip) continue;
    const at = join(folder, path);
    const stats = await lstat(at);
    const key = Buffer.from(stats.isDirectory() ? `${name}/` : name);
    if (stats.isDirectory()) {
      const hash = await treeHash(folder, skip, path);
      if (hash) entries.push({ mode: "40000", name, key, hash });
    } else if (stats.isSymbolicLink()) {
      const target = await readlink(at, { encoding: "buffer" });
      entries.push({ mode: "120000", name, key, hash: gitObject("blob", target) });
    } else if (stats.isFile()) {
      const mode = stats.mode & 0o100 ? "100755" : "100644";
      entries.push({ mode, name, key, hash: gitObject("blob", await readFile(at)) });
    }
  }
  // git leaves an empty folder out of its parent's tree.
  if (entries.length === 0 && inside) return undefined;
  entries.sort((a, b) => Buffer.compare(a.key, b.key));
  const body = entries.flatMap(({ mode, name, hash }) => [Buffer.from(`${mode} ${name}\0`), hash]);
  return gitObject("tree", Buffer.concat(body));
}

/**
 * The skills whose folder no longer matches the skills CLI's skillFolderHash, the git tree hash
 * of the folder it installed. Codex's agents/openai.yaml, which apply may have added, is tried
 * both ways.
 */
async function editedSince(paths: Layout, skills: { name: string; hash: string }[]) {
  const edited = new Set<string>();
  for (const { name, hash } of skills) {
    const folder = join(paths.canonical, name);
    if ((await treeHash(folder))?.toString("hex") === hash) continue;
    if ((await treeHash(folder, "agents/openai.yaml"))?.toString("hex") !== hash) edited.add(name);
  }
  return edited;
}

async function t3SwitchedOff(paths: Layout): Promise<SkillsState["t3Off"]> {
  const text = await readConfig(paths.home, paths.t3Settings);
  if (text === undefined) return [];
  const settings = parseJson(paths.t3Settings, text);
  const global = Array.isArray(settings.disabledSkills) ? settings.disabledSkills.map(String) : [];
  const overrides = isObject(settings.projectSettingsOverrides)
    ? settings.projectSettingsOverrides
    : {};
  const projects = t3Projects(paths.t3State);
  const off: SkillsState["t3Off"] = global.length ? [{ names: global }] : [];
  for (const [id, override] of Object.entries(overrides)) {
    const switches =
      isObject(override) && isObject(override.disabledSkills) ? override.disabledSkills : {};
    const names = Object.entries(switches).flatMap(([name, on]) => (on === true ? [name] : []));
    const where = projects.find((project) => project.id === id)?.folder || id;
    if (names.length) off.push({ where, names });
  }
  return off;
}

export async function observeSkills(paths: Layout): Promise<SkillsState> {
  const installed = new Map<string, Installed>();
  const orphans: string[] = [];
  const protectedSkills = new Set<string>();
  const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
  for (const entry of (await maybe(readdir(paths.canonical, { withFileTypes: true }))) ?? []) {
    const { name } = entry;
    const at = join(paths.canonical, name);
    const policyFile = join(at, "agents", "openai.yaml");
    const policyProtected = await isProtectedTarget(secrets, policyFile);
    if (policyProtected || (await isProtectedTarget(secrets, at))) protectedSkills.add(name);
    const text = await maybe(readFile(join(paths.canonical, name, "SKILL.md"), "utf8"));
    if (text === undefined) {
      if (!name.startsWith(".") && entry.isDirectory()) orphans.push(name);
      continue;
    }
    const policy = policyProtected ? undefined : await maybe(readFile(policyFile, "utf8"));
    const implicit = policy
      ? parseDocument(policy).getIn(["policy", "allow_implicit_invocation"])
      : undefined;
    installed.set(name, {
      files: await filesOf(join(paths.canonical, name)),
      manualInSkillMd: saysManual(text),
      codexImplicit: typeof implicit === "boolean" ? implicit : undefined,
    });
  }
  const lockFile = await readConfig(paths.home, paths.lock);
  const lockSkills = (lockFile ? parseJson(paths.lock, lockFile).skills : {}) as Record<
    string,
    { source: string; commit?: string; skillFolderHash?: string }
  >;
  const edited = await editedSince(
    paths,
    Object.entries(lockSkills).flatMap(([name, { skillFolderHash }]) =>
      skillFolderHash && installed.has(name) ? [{ name, hash: skillFolderHash }] : [],
    ),
  );
  const links = { claude: new Map(), antigravity: new Map() } as SkillsState["links"];
  for (const agent of LINK_AGENTS) {
    for (const name of (await maybe(readdir(paths.links[agent]))) ?? []) {
      links[agent].set(name, await entryAt(join(paths.links[agent], name)));
    }
  }
  const codexText = await readConfig(paths.home, paths.codexConfig);
  const codexEntries =
    (
      (codexText ? parseTomlFile(paths.codexConfig, codexText) : {}) as {
        skills?: { config?: { path?: string; name?: string; enabled?: boolean }[] };
      }
    ).skills?.config ?? [];
  const antigravityReal = await maybe(realpath(paths.links.antigravity));
  const instancesApart: string[] = [];
  for (const folder of paths.instanceSkills) {
    const real = await maybe(realpath(folder));
    if (real === undefined || real !== antigravityReal) instancesApart.push(folder);
  }
  const excluded: SkillsState["excluded"] = [];
  for (const file of paths.skillsJson) {
    const text = await readConfig(paths.home, file);
    const names = text === undefined ? [] : parseJson(file, text).exclude;
    if (Array.isArray(names) && names.length) excluded.push({ file, names: names.map(String) });
  }
  return {
    installed,
    edited,
    codexOwn: ((await maybe(readdir(paths.codexSkills))) ?? []).filter((n) => n !== ".system"),
    instancesApart,
    excluded,
    lock: new Map(
      Object.entries(lockSkills).map(([name, { source, commit }]) => [name, { source, commit }]),
    ),
    links,
    codexOff: new Set(
      codexEntries
        .filter((entry) => entry.path && entry.enabled === false)
        .map((entry) => entry.path!),
    ),
    codexOffNames: new Set(
      codexEntries
        .filter((entry) => entry.name && entry.enabled === false)
        .map((entry) => entry.name!),
    ),
    t3Off: await t3SwitchedOff(paths),
    orphans,
    ...(protectedSkills.size ? { protectedSkills } : {}),
  };
}

export type SkillStep =
  | { do: "install"; repo: string; commit: string; skills: string[] }
  | { do: "fetch-npm"; pkg: string; path: string; into: string }
  | { do: "copy"; skill: string; from: string }
  | { do: "remove"; skill: string; tracked: boolean }
  | { do: "link"; agent: LinkAgent; skill: string }
  | { do: "unlink"; agent: LinkAgent; entry: string }
  | { do: "codex-policy"; skill: string; manual: boolean }
  | { do: "codex-off"; paths: string[] };

export interface SkillsPlan {
  steps: SkillStep[];
  problems: string[];
}

const sameFiles = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a].every(([file, hash]) => b.get(file) === hash);

function ownedCodexPath(paths: Layout, inventory: Inventory, path: string) {
  const perAgent = [...inventory.perAgentSkills.values()].map((skill) => skill.paths.codex);
  return (
    path.startsWith(`${paths.canonical}/`) ||
    perAgent.some((codex) => codex && expand(paths.home, codex) === dirname(path))
  );
}

export async function planSkills(
  paths: Layout,
  inventory: Inventory,
  state: SkillsState,
): Promise<SkillsPlan> {
  const steps: SkillStep[] = [];
  const problems: string[] = [];
  const installs = new Map<string, { repo: string; commit: string; skills: string[] }>();
  const fetching = new Set<string>();
  const protectedNpmReported = new Set<string>();
  let secretsPromise: Promise<string[]> | undefined;
  const secretsForPlan = () =>
    (secretsPromise ??= antigravityInstances(paths.home).then((instances) =>
      secretPaths(paths.home, instances),
    ));
  const unlinkable = new Set<string>();

  for (const skill of inventory.skills.values()) {
    const have = state.installed.get(skill.name);
    const { source } = skill;
    if (source.kind === "repo") {
      const locked = state.lock.get(skill.name);
      if (!have || locked?.source !== source.repo || locked.commit !== source.commit) {
        if (state.protectedSkills?.has(skill.name)) {
          problems.push(
            `${join(paths.canonical, skill.name)} holds a protected key or secret; move it out before installing ${skill.name}`,
          );
          if (!have) unlinkable.add(skill.name);
        } else {
          const key = `${source.repo}#${source.commit}`;
          const group = installs.get(key) ?? {
            repo: source.repo,
            commit: source.commit,
            skills: [],
          };
          group.skills.push(skill.name);
          installs.set(key, group);
        }
      } else if (state.edited.has(skill.name)) {
        problems.push(
          `${skill.name}: its files differ from ${source.repo} at ${source.commit.slice(0, 7)}; delete ${paths.canonical}/${skill.name} and run agents:apply to reinstall it`,
        );
      }
    } else if (source.kind === "folder" || source.kind === "npm") {
      const from =
        source.kind === "folder"
          ? expand(paths.home, source.folder)
          : join(paths.npmSources, source.pkg);
      const hasSkillMd =
        (await maybe(lstat(join(from, skill.name, "SKILL.md")))) !== undefined ||
        (await maybe(lstat(join(from, "SKILL.md")))) !== undefined;
      if (source.kind === "npm" && !hasSkillMd) {
        if (await isProtectedTarget(await secretsForPlan(), from)) {
          if (!protectedNpmReported.has(from)) {
            problems.push(
              `${from} holds a protected key or secret; move it out before fetching ${source.pkg}`,
            );
            protectedNpmReported.add(from);
          }
          if (!have) unlinkable.add(skill.name);
          continue;
        }
        if (!fetching.has(from))
          steps.push({ do: "fetch-npm", pkg: source.pkg, path: source.path, into: from });
        fetching.add(from);
        if (!have) unlinkable.add(skill.name);
        continue;
      }
      if (!hasSkillMd) {
        problems.push(`${skill.name}: ${from} has no ${skill.name}/SKILL.md`);
        if (!have) unlinkable.add(skill.name);
        continue;
      }
      const folder = (await maybe(lstat(join(from, skill.name)))) ? join(from, skill.name) : from;
      if (!have || !sameFiles(have.files, await filesOf(folder))) {
        if (state.protectedSkills?.has(skill.name)) {
          problems.push(
            `${join(paths.canonical, skill.name)} holds a protected key or secret; move it out before updating ${skill.name}`,
          );
          if (!have) unlinkable.add(skill.name);
        } else {
          steps.push({ do: "copy", skill: skill.name, from: folder });
        }
      }
    } else if (!have) {
      problems.push(`${skill.name} is missing; it comes from a signed-in tool: ${source.command}`);
      unlinkable.add(skill.name);
    }
    if (skill.agents.has("codex") && state.codexOffNames.has(skill.name)) {
      problems.push(
        `${paths.codexConfig} switches ${skill.name} off by name, though the inventory gives it to Codex; remove that [[skills.config]] entry`,
      );
    }
    const gets = (["claude", "codex"] as const).filter((agent) => skill.agents.has(agent));
    for (const { where, names } of state.t3Off) {
      if (gets.length === 0 || !names.some((n) => n.toLowerCase() === skill.name.toLowerCase()))
        continue;
      problems.push(
        `T3's settings switch ${skill.name} off ${where ? `in project ${where}` : "everywhere"} (disabledSkills), though the inventory gives it to ${gets.join(" and ")}; switch it back on in T3's settings`,
      );
    }
    if (have && have.manualInSkillMd !== skill.manual) {
      problems.push(
        `${skill.name}: the inventory says manual = ${skill.manual}, its SKILL.md says ${have.manualInSkillMd}; Claude and Antigravity follow SKILL.md`,
      );
    }
    if (have && (skill.manual ? have.codexImplicit !== false : have.codexImplicit === false)) {
      if (state.protectedSkills?.has(skill.name))
        problems.push(
          `${join(paths.canonical, skill.name)} holds a protected key or secret; move it out before changing Codex's rule for ${skill.name}`,
        );
      else steps.push({ do: "codex-policy", skill: skill.name, manual: skill.manual });
    }
  }
  steps.unshift(...[...installs.values()].map((group) => ({ do: "install" as const, ...group })));

  for (const name of new Set([...state.installed.keys(), ...state.lock.keys(), ...state.orphans])) {
    if (!inventory.skills.has(name)) {
      if (state.protectedSkills?.has(name))
        problems.push(
          `${join(paths.canonical, name)} holds a protected key or secret; move it out before removing ${name}`,
        );
      else steps.push({ do: "remove", skill: name, tracked: state.lock.has(name) });
    }
  }

  const perAgentNames = new Set(inventory.perAgentSkills.keys());
  for (const agent of LINK_AGENTS) {
    const want = new Set(
      [...inventory.skills.values()]
        .filter((skill) => skill.agents.has(agent))
        .map((skill) => skill.name),
    );
    for (const name of want) {
      if (unlinkable.has(name)) continue;
      const entry = state.links[agent].get(name);
      if (entry?.kind === "link" && entry.target === linkTarget(paths, agent, name)) continue;
      if (entry?.kind === "link") steps.push({ do: "unlink", agent, entry: name });
      else if (entry) {
        problems.push(
          `${paths.links[agent]}/${name} is a real ${entry.kind}, not a link; move it away`,
        );
        continue;
      }
      steps.push({ do: "link", agent, skill: name });
    }
    for (const [name, entry] of state.links[agent]) {
      if (want.has(name) || perAgentNames.has(name)) continue;
      if (agent === "claude" && CLAUDE_OWNED.includes(name)) continue;
      if (entry.kind === "link") steps.push({ do: "unlink", agent, entry: name });
      else if (entry.kind === "folder" && entry.hasSkillMd)
        problems.push(`${paths.links[agent]}/${name} is a skill the inventory doesn't list`);
    }
  }

  for (const [name, { paths: at, manual }] of inventory.perAgentSkills) {
    for (const [agent, path] of Object.entries(at)) {
      const folder = expand(paths.home, path);
      const text = await maybe(readFile(join(folder, "SKILL.md"), "utf8"));
      if (text === undefined) {
        problems.push(`${name}: ${agent}'s copy at ${path} is missing`);
        continue;
      }
      const policy = await maybe(readFile(join(folder, "agents", "openai.yaml"), "utf8"));
      const implicit = policy
        ? parseDocument(policy).getIn(["policy", "allow_implicit_invocation"])
        : undefined;
      const says = agent === "codex" ? implicit === false : saysManual(text);
      if (says !== manual)
        problems.push(
          `${name}: the inventory says manual = ${manual}, ${agent}'s copy says ${says}`,
        );
    }
  }
  const codexCopies = new Set(
    [...inventory.perAgentSkills.values()].flatMap(({ paths: at }) =>
      at.codex ? [expand(paths.home, at.codex)] : [],
    ),
  );
  for (const name of state.codexOwn)
    if (!codexCopies.has(join(paths.codexSkills, name)))
      problems.push(`${paths.codexSkills}/${name} is a skill the inventory doesn't list`);
  for (const folder of state.instancesApart)
    problems.push(`${folder} isn't a link to ${paths.links.antigravity}`);
  const forAntigravity = new Set([
    ...[...inventory.skills.values()]
      .filter((skill) => skill.agents.has("antigravity"))
      .map((skill) => skill.name),
    ...[...inventory.perAgentSkills].filter(([, p]) => p.paths.antigravity).map(([n]) => n),
  ]);
  for (const { file, names } of state.excluded)
    for (const name of names.filter((n) => forAntigravity.has(n)))
      problems.push(`${file} hides ${name}, which the inventory gives Antigravity`);

  const wantOff = [...inventory.skills.values()]
    .filter((skill) => !skill.agents.has("codex"))
    .map((skill) => skillMd(paths, skill.name));
  const haveOff = [...state.codexOff].filter((path) => ownedCodexPath(paths, inventory, path));
  if (wantOff.length !== haveOff.length || wantOff.some((path) => !state.codexOff.has(path))) {
    steps.push({ do: "codex-off", paths: wantOff.sort() });
  }
  return { steps, problems };
}

export function describeSkillStep(step: SkillStep): string {
  switch (step.do) {
    case "install":
      return `install ${step.skills.join(", ")} from ${step.repo} at ${step.commit.slice(0, 7)}`;
    case "fetch-npm":
      return `fetch ${step.path}/ from ${step.pkg}`;
    case "copy":
      return `copy ${step.skill} in from ${step.from}`;
    case "remove":
      return `remove ${step.skill}${step.tracked ? "" : " (not in the skills lock)"}`;
    case "link":
      return `link ${step.skill} for ${step.agent}`;
    case "unlink":
      return `remove ${step.agent}'s link ${step.entry}`;
    case "codex-policy":
      return `${step.manual ? "set" : "clear"} Codex's run-only-when-typed rule for ${step.skill}`;
    case "codex-off":
      return `Codex switches off: ${step.paths.length ? step.paths.join(", ") : "nothing"}`;
  }
}

async function run(paths: Layout, env: NodeJS.ProcessEnv, command: string, args: string[]) {
  await runCli(paths.home, env, command, args);
}

async function replaceFolder(from: string, to: string) {
  await mkdir(dirname(to), { recursive: true });
  const staging = await mkdtemp(join(dirname(dirname(to)), ".inventory-staging-"));
  try {
    await cp(from, join(staging, "skill"), { recursive: true, verbatimSymlinks: true });
    await rm(to, { recursive: true, force: true });
    await rename(join(staging, "skill"), to);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function realOf(path: string): Promise<string> {
  const real = await maybe(realpath(path));
  if (real !== undefined || path === dirname(path)) return real ?? path;
  return join(await realOf(dirname(path)), basename(path));
}

async function setCodexPolicy(paths: Layout, skill: string, manual: boolean) {
  const folder = join(paths.canonical, skill);
  const file = join(folder, "agents", "openai.yaml");
  const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
  for (const target of [folder, file])
    if (await isProtectedTarget(secrets, target))
      throw new Error(`${target} holds a key or token path, so it is not changed`);
  const cache = await realOf(join(paths.home, ".codex", "plugins", "cache"));
  if ((await realOf(file)).startsWith(`${cache}/`))
    throw new Error(
      `${skill}: its folder leads into ~/.codex/plugins/cache, which only Codex writes`,
    );
  const document = parseDocument((await maybe(readFile(file, "utf8"))) ?? "");
  if (manual) document.setIn(["policy", "allow_implicit_invocation"], false);
  else {
    document.deleteIn(["policy", "allow_implicit_invocation"]);
    const policy = document.getIn(["policy"]) as { items?: unknown[] } | undefined;
    if (policy?.items?.length === 0) document.deleteIn(["policy"]);
  }
  await mkdir(dirname(file), { recursive: true });
  await writeAtomically(file, document.toString());
}

/**
 * Sets the owned [[skills.config]] entries that switch skills off to `paths`. An owned entry that
 * switches a skill on stays, unless it names one of `paths`, and every name entry stays.
 */
export function withCodexOff(
  file: string,
  text: string,
  owned: (path: string) => boolean,
  paths: string[],
): string {
  const wanted = new Set(paths);
  const replaced = (path: string | undefined, enabled: boolean | undefined) =>
    path !== undefined && owned(path) && (enabled === false || wanted.has(path));
  const stripped = withoutTables(
    text.split("\n"),
    (header, body) => {
      const keys = header.array ? tomlHeaderKeys(header.name) : [];
      if (keys.length !== 2 || keys[0] !== "skills" || keys[1] !== "config") return false;
      let entry: Json;
      try {
        entry = parseToml(body.join("\n"));
      } catch {
        return false;
      }
      return replaced(
        typeof entry.path === "string" ? entry.path : undefined,
        typeof entry.enabled === "boolean" ? entry.enabled : undefined,
      );
    },
    { multilineAware: true },
  );
  const { lines, displaced, removed } = withoutTomlMember(stripped, "skills", "config", {
    array: true,
    adding: paths.length > 0,
  });
  const keptInline = removed
    .flatMap((value) => (Array.isArray(value) ? value : []))
    .filter(
      (entry) =>
        !(
          isObject(entry) &&
          typeof entry.path === "string" &&
          replaced(entry.path, typeof entry.enabled === "boolean" ? entry.enabled : undefined)
        ),
    );
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  if (displaced.length > 0) lines.push(...(lines.length > 0 ? [""] : []), ...displaced);
  if (keptInline.length > 0)
    lines.push(
      ...(lines.length > 0 ? [""] : []),
      ...stringifyToml({ skills: { config: keptInline } })
        .trimEnd()
        .split("\n"),
    );
  for (const path of paths)
    lines.push(
      ...(lines.length > 0 ? [""] : []),
      "[[skills.config]]",
      `path = ${JSON.stringify(path)}`,
      "enabled = false",
    );
  const after = lines.length > 0 ? `${lines.join("\n")}\n` : "";
  return checkedTomlEdit(file, text, after, (document) => {
    const skills = isObject(document.skills) ? document.skills : {};
    const kept = (Array.isArray(skills.config) ? skills.config : []).filter(
      (entry) =>
        !(
          isObject(entry) &&
          typeof entry.path === "string" &&
          replaced(entry.path, typeof entry.enabled === "boolean" ? entry.enabled : undefined)
        ),
    );
    const config = [...kept, ...paths.map((path) => ({ path, enabled: false }))];
    if (config.length > 0) skills.config = config;
    else delete skills.config;
    if (Object.keys(skills).length > 0) document.skills = skills;
    else delete document.skills;
  });
}

export async function runSkillStep(
  paths: Layout,
  inventory: Inventory,
  step: SkillStep,
  env: NodeJS.ProcessEnv,
) {
  switch (step.do) {
    case "install": {
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      for (const skill of step.skills) {
        const target = join(paths.canonical, skill);
        if (await isProtectedTarget(secrets, target))
          throw new Error(`${target} holds a key or token path, so it is not replaced`);
      }
      const picks = step.skills.flatMap((skill) => ["-s", skill]);
      // Codex reads ~/.agents/skills itself, so "-a codex" installs the folder and no agent link;
      // the link steps make every link from the inventory.
      return run(paths, env, "npx", [
        "--yes",
        SKILLS_CLI,
        "add",
        `${step.repo}#${step.commit}`,
        "-g",
        ...picks,
        "-a",
        "codex",
        "-y",
      ]);
    }
    case "fetch-npm": {
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      if (await isProtectedTarget(secrets, step.into))
        throw new Error(`${step.into} holds a key or token path, so it is not replaced`);
      const scratch = await mkdtemp(join(paths.home, ".inventory-npm-"));
      try {
        await run(paths, env, "npm", [
          "pack",
          step.pkg,
          "--ignore-scripts",
          "--pack-destination",
          scratch,
          "--silent",
        ]);
        const tarball = (await readdir(scratch)).find((name) => name.endsWith(".tgz"));
        if (!tarball) throw new Error(`npm pack ${step.pkg} wrote no tarball`);
        await run(paths, env, "tar", ["-xzf", join(scratch, tarball), "-C", scratch]);
        await mkdir(dirname(step.into), { recursive: true });
        await replaceFolder(join(scratch, "package", step.path), step.into);
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
      return;
    }
    case "copy": {
      const target = join(paths.canonical, step.skill);
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      if (await isProtectedTarget(secrets, target))
        throw new Error(`${target} holds a key or token path, so it is not replaced`);
      return replaceFolder(step.from, target);
    }
    case "remove": {
      const target = join(paths.canonical, step.skill);
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      if (await isProtectedTarget(secrets, target))
        throw new Error(`${target} holds a key or token path, so it is not removed`);
      if (step.tracked)
        return run(paths, env, "npx", ["--yes", SKILLS_CLI, "remove", "-g", step.skill, "-y"]);
      return rm(target, { recursive: true, force: true });
    }
    case "link": {
      const at = join(paths.links[step.agent], step.skill);
      const target = linkTarget(paths, step.agent, step.skill);
      if ((await maybe(readlink(at))) === target) return;
      await mkdir(paths.links[step.agent], { recursive: true });
      await rm(at, { force: true });
      return symlink(target, at);
    }
    case "unlink":
      return rm(join(paths.links[step.agent], step.entry), { force: true });
    case "codex-policy":
      return setCodexPolicy(paths, step.skill, step.manual);
    case "codex-off": {
      const text = (await readConfig(paths.home, paths.codexConfig)) ?? "";
      const owned = (path: string) => ownedCodexPath(paths, inventory, path);
      const next = withCodexOff(paths.codexConfig, text, owned, step.paths);
      await mkdir(dirname(paths.codexConfig), { recursive: true });
      return writeAtomically(paths.codexConfig, next);
    }
  }
}
