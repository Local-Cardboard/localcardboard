// The skills half of the agent inventory. observeSkills reads what is installed, planSkills lists
// the steps that make it match the inventory, and runSkillStep carries out one step. Steps are
// planned from what exists, so running the plan again after a crash or a second time is safe.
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
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { runCommand } from "../host-files";
import { parseDocument } from "yaml";
import {
  checkedTomlEdit,
  isObject,
  parseJson,
  parseTomlFile,
  readConfig,
  withoutTables,
  writeAtomically,
} from "./files";
import type { Agent, Inventory } from "./inventory";
import { runCli } from "./run";

export const SKILLS_CLI = "skills@1.9.0";

export interface Layout {
  home: string;
  canonical: string;
  lock: string;
  links: Record<LinkAgent, string>;
  codexConfig: string;
  /** Codex's own skill folder: only its built-ins (.system) and per-agent copies belong there. */
  codexSkills: string;
  /** Each T3 Antigravity instance's skill folder, a link to links.antigravity. */
  instanceSkills: string[];
  /** Antigravity's skills.json files, whose exclude list hides skills. */
  skillsJson: string[];
  npmSources: string;
}
export type LinkAgent = Extract<Agent, "claude" | "antigravity">;
const LINK_AGENTS: LinkAgent[] = ["claude", "antigravity"];
/** Entries in Claude's skill folder that Claude itself owns (account skills, its trash). */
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
  };
}

const expand = (home: string, path: string) =>
  path.startsWith("~/") ? join(home, path.slice(2)) : path;
const linkTarget = (paths: Layout, agent: LinkAgent, skill: string) =>
  relative(paths.links[agent], join(paths.canonical, skill));
const skillMd = (paths: Layout, skill: string) => join(paths.canonical, skill, "SKILL.md");

// ── What is installed ──────────────────────────────────────────────────────────────────────

type Entry =
  | { kind: "link"; target: string; resolves: boolean }
  | { kind: "folder"; hasSkillMd: boolean }
  | { kind: "file" };

export interface Installed {
  /** Each file's path inside the skill and a hash of its contents; agents/openai.yaml left out. */
  files: Map<string, string>;
  manualInSkillMd: boolean;
  codexImplicit: boolean | undefined;
}

export interface SkillsState {
  installed: Map<string, Installed>;
  /** Skills installed from a repo whose files changed since the skills CLI wrote them. */
  edited: Set<string>;
  lock: Map<string, { source: string; commit?: string }>;
  /** Folders in ~/.codex/skills besides Codex's built-ins. */
  codexOwn: string[];
  /** Instance skill folders that aren't a link to terminal agy's. */
  instancesApart: string[];
  /** Each skills.json and the folders its exclude list hides. */
  excluded: { file: string; names: string[] }[];
  links: Record<LinkAgent, Map<string, Entry>>;
  /** SKILL.md paths Codex's config.toml switches off. */
  codexOff: Set<string>;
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

const frontMatter = (text: string) => /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";

/** Claude and Antigravity keep a skill from the model when its SKILL.md says so. */
export const saysManual = (text: string) =>
  /^disable-model-invocation:\s*true\s*$/m.test(frontMatter(text));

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

/**
 * The skills whose folder no longer matches the skills CLI's skillFolderHash, the git tree hash
 * of the folder it installed. Codex's agents/openai.yaml, which apply may have added, is tried
 * both ways.
 */
async function editedSince(paths: Layout, skills: { name: string; hash: string }[]) {
  const edited = new Set<string>();
  if (skills.length === 0) return edited;
  const scratch = await mkdtemp(join(tmpdir(), "agent-inventory-tree-"));
  try {
    const git = async (args: string[], extra: Record<string, string> = {}) => {
      const ran = await runCommand("git", args, {
        cwd: scratch,
        env: { ...process.env, ...extra },
        seconds: 30,
      });
      if (ran.status !== 0) throw new Error(`git ${args[0]} failed in ${scratch}`);
      return ran.stdout.trim();
    };
    const store = join(scratch, "git");
    await git(["init", "--bare", "-q", store]);
    for (const { name, hash } of skills) {
      const env = {
        GIT_DIR: store,
        GIT_INDEX_FILE: join(scratch, `index-${name}`),
        GIT_WORK_TREE: join(paths.canonical, name),
      };
      await git(["add", "-A", "."], env);
      if ((await git(["write-tree"], env)) === hash) continue;
      await git(["rm", "-q", "--cached", "--ignore-unmatch", "agents/openai.yaml"], env);
      if ((await git(["write-tree"], env)) !== hash) edited.add(name);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return edited;
}

export async function observeSkills(paths: Layout): Promise<SkillsState> {
  const installed = new Map<string, Installed>();
  for (const name of (await maybe(readdir(paths.canonical))) ?? []) {
    const text = await maybe(readFile(join(paths.canonical, name, "SKILL.md"), "utf8"));
    if (text === undefined) continue;
    const policy = await maybe(
      readFile(join(paths.canonical, name, "agents", "openai.yaml"), "utf8"),
    );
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
        skills?: { config?: { path?: string; enabled?: boolean }[] };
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
  };
}

// ── What to change ─────────────────────────────────────────────────────────────────────────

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
  /** What the script can't change: a person has to. */
  problems: string[];
}

const sameFiles = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a].every(([file, hash]) => b.get(file) === hash);

/** Codex config entries this script owns: those for skills in ~/.agents/skills and per-agent copies. */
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

  for (const skill of inventory.skills.values()) {
    const have = state.installed.get(skill.name);
    const { source } = skill;
    if (source.kind === "repo") {
      const locked = state.lock.get(skill.name);
      if (!have || locked?.source !== source.repo || locked.commit !== source.commit) {
        const key = `${source.repo}#${source.commit}`;
        const group = installs.get(key) ?? { repo: source.repo, commit: source.commit, skills: [] };
        group.skills.push(skill.name);
        installs.set(key, group);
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
      if (source.kind === "npm" && (await maybe(lstat(from))) === undefined) {
        // The copy waits for the next pass, once the package is there.
        if (!fetching.has(from))
          steps.push({ do: "fetch-npm", pkg: source.pkg, path: source.path, into: from });
        fetching.add(from);
        continue;
      }
      if (
        (await maybe(lstat(join(from, skill.name, "SKILL.md")))) === undefined &&
        (await maybe(lstat(join(from, "SKILL.md")))) === undefined
      ) {
        problems.push(`${skill.name}: ${from} has no ${skill.name}/SKILL.md`);
        continue;
      }
      const folder = (await maybe(lstat(join(from, skill.name)))) ? join(from, skill.name) : from;
      if (!have || !sameFiles(have.files, await filesOf(folder)))
        steps.push({ do: "copy", skill: skill.name, from: folder });
    } else if (!have) {
      problems.push(`${skill.name} is missing; it comes from a signed-in tool: ${source.command}`);
    }
    if (have && have.manualInSkillMd !== skill.manual) {
      problems.push(
        `${skill.name}: the inventory says manual = ${skill.manual}, its SKILL.md says ${have.manualInSkillMd}; Claude and Antigravity follow SKILL.md`,
      );
    }
    if (have && (skill.manual ? have.codexImplicit !== false : have.codexImplicit === false)) {
      steps.push({ do: "codex-policy", skill: skill.name, manual: skill.manual });
    }
  }
  steps.unshift(...[...installs.values()].map((group) => ({ do: "install" as const, ...group })));

  for (const name of new Set([...state.installed.keys(), ...state.lock.keys()])) {
    if (!inventory.skills.has(name))
      steps.push({ do: "remove", skill: name, tracked: state.lock.has(name) });
  }

  const perAgentNames = new Set(inventory.perAgentSkills.keys());
  for (const agent of LINK_AGENTS) {
    const want = new Set(
      [...inventory.skills.values()]
        .filter((skill) => skill.agents.has(agent))
        .map((skill) => skill.name),
    );
    for (const name of want) {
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

  // Per-agent copies: each agent's own installer wrote them, so a person reinstalls a missing one.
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

// ── Carrying a step out ────────────────────────────────────────────────────────────────────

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

/** Copies a folder into place through a sibling staging folder outside every skill root. */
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

/** A path with every link along it resolved, including the part that doesn't exist yet. */
async function realOf(path: string): Promise<string> {
  const real = await maybe(realpath(path));
  if (real !== undefined || path === dirname(path)) return real ?? path;
  return join(await realOf(dirname(path)), basename(path));
}

async function setCodexPolicy(paths: Layout, skill: string, manual: boolean) {
  const file = join(paths.canonical, skill, "agents", "openai.yaml");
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

const CONFIG_PATH = /^\s*path\s*=\s*(?:"([^"\\]*)"|'([^']*)')/;

/**
 * Rewrites only the [[skills.config]] path entries this script owns, then adds one switching
 * off each of `paths`. Every other line of config.toml stays as written.
 */
export function withCodexOff(
  file: string,
  text: string,
  owned: (path: string) => boolean,
  paths: string[],
): string {
  const lines = withoutTables(text.split("\n"), (header, body) => {
    if (!header.array || header.name !== "skills.config") return false;
    const path = body.map((line) => CONFIG_PATH.exec(line)).find(Boolean);
    const value = path?.[1] ?? path?.[2];
    return value !== undefined && owned(value);
  });
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  for (const path of paths)
    lines.push(
      ...(lines.length > 0 ? [""] : []),
      "[[skills.config]]",
      `path = ${JSON.stringify(path)}`,
      "enabled = false",
    );
  return checkedTomlEdit(file, text, `${lines.join("\n")}\n`, (document) => {
    const skills = isObject(document.skills) ? document.skills : {};
    const kept = (Array.isArray(skills.config) ? skills.config : []).filter(
      (entry) => !(isObject(entry) && typeof entry.path === "string" && owned(entry.path)),
    );
    skills.config = [...kept, ...paths.map((path) => ({ path, enabled: false }))];
    document.skills = skills;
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
    case "copy":
      return replaceFolder(step.from, join(paths.canonical, step.skill));
    case "remove":
      if (step.tracked)
        return run(paths, env, "npx", ["--yes", SKILLS_CLI, "remove", "-g", step.skill, "-y"]);
      return rm(join(paths.canonical, step.skill), { recursive: true, force: true });
    case "link": {
      // An earlier step in the same pass (a skills CLI install) may have made it already.
      const at = join(paths.links[step.agent], step.skill);
      const target = linkTarget(paths, step.agent, step.skill);
      if ((await maybe(readlink(at))) === target) return;
      await mkdir(paths.links[step.agent], { recursive: true });
      await rm(at, { force: true });
      return symlink(target, at);
    }
    case "unlink":
      // force: a skills CLI remove earlier in the pass may have taken the link already.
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
