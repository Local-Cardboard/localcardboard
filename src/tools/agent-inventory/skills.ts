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
  writeFile,
  cp,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parseDocument } from "yaml";
import type { Agent, Inventory } from "./inventory";
import { runCli } from "./run";

export const SKILLS_CLI = "skills@1.9.0";

export interface Layout {
  home: string;
  canonical: string;
  lock: string;
  links: Record<LinkAgent, string>;
  codexConfig: string;
  npmSources: string;
}
export type LinkAgent = Extract<Agent, "claude" | "antigravity">;
const LINK_AGENTS: LinkAgent[] = ["claude", "antigravity"];
/** Entries in Claude's skill folder that Claude itself owns (account skills, its trash). */
const CLAUDE_OWNED = ["synced", ".trash", ".staging"];

export function layout(home: string): Layout {
  return {
    home,
    canonical: join(home, ".agents", "skills"),
    lock: join(home, ".agents", ".skill-lock.json"),
    links: {
      claude: join(home, ".claude", "skills"),
      antigravity: join(home, ".gemini", "config", "skills"),
    },
    codexConfig: join(home, ".codex", "config.toml"),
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
  lock: Map<string, { source: string; commit?: string }>;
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
  const lockFile = await maybe(readFile(paths.lock, "utf8"));
  const lockSkills = (lockFile ? JSON.parse(lockFile).skills : {}) as Record<
    string,
    { source: string; commit?: string }
  >;
  const links = { claude: new Map(), antigravity: new Map() } as SkillsState["links"];
  for (const agent of LINK_AGENTS) {
    for (const name of (await maybe(readdir(paths.links[agent]))) ?? []) {
      links[agent].set(name, await entryAt(join(paths.links[agent], name)));
    }
  }
  const codexText = await maybe(readFile(paths.codexConfig, "utf8"));
  const codexEntries =
    (
      (codexText ? parseToml(codexText) : {}) as {
        skills?: { config?: { path?: string; enabled?: boolean }[] };
      }
    ).skills?.config ?? [];
  return {
    installed,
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
      }
    } else if (source.kind === "folder" || source.kind === "npm") {
      const from =
        source.kind === "folder"
          ? expand(paths.home, source.folder)
          : join(paths.npmSources, source.pkg);
      if (source.kind === "npm" && (await maybe(lstat(from))) === undefined) {
        steps.push({ do: "fetch-npm", pkg: source.pkg, path: source.path, into: from });
      } else if (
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
  const staging = await mkdtemp(join(dirname(dirname(to)), ".inventory-staging-"));
  try {
    await cp(from, join(staging, "skill"), { recursive: true, verbatimSymlinks: true });
    await rm(to, { recursive: true, force: true });
    await rename(join(staging, "skill"), to);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function setCodexPolicy(folder: string, manual: boolean) {
  const file = join(folder, "agents", "openai.yaml");
  const document = parseDocument((await maybe(readFile(file, "utf8"))) ?? "");
  if (manual) document.setIn(["policy", "allow_implicit_invocation"], false);
  else {
    document.deleteIn(["policy", "allow_implicit_invocation"]);
    const policy = document.getIn(["policy"]) as { items?: unknown[] } | undefined;
    if (policy?.items?.length === 0) document.deleteIn(["policy"]);
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, document.toString());
}

/**
 * Rewrites only the [[skills.config]] path entries this script owns. An entry is its header and
 * the key lines under it; comments and blank lines stay, since they introduce the next entry.
 */
export function withCodexOff(
  text: string,
  owned: (path: string) => boolean,
  paths: string[],
): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let at = 0; at < lines.length;) {
    if (lines[at]?.trim() !== "[[skills.config]]") {
      out.push(lines[at++] ?? "");
      continue;
    }
    let end = at + 1;
    while (end < lines.length && /^\s*[\w"-]+\s*=/.test(lines[end] ?? "")) end++;
    const path = /^\s*path\s*=\s*"([^"]*)"/m.exec(lines.slice(at, end).join("\n"))?.[1];
    if (!(path && owned(path))) out.push(...lines.slice(at, end));
    at = end;
  }
  const body = out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n*$/, "\n");
  const added = paths.map(
    (path) => `[[skills.config]]\npath = ${JSON.stringify(path)}\nenabled = false\n`,
  );
  return added.length ? `${body}\n${added.join("\n")}` : body;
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
      return setCodexPolicy(join(paths.canonical, step.skill), step.manual);
    case "codex-off": {
      const text = (await maybe(readFile(paths.codexConfig, "utf8"))) ?? "";
      const next = withCodexOff(text, (path) => ownedCodexPath(paths, inventory, path), step.paths);
      parseToml(next);
      return writeFile(paths.codexConfig, next);
    }
  }
}
