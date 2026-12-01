// Installs the shell guard (decision 147) for Codex and Antigravity, whose hooks live on
// the host and run an installed copy of it; Claude's run the checkout's own copy
// (.claude/settings.json). Each command takes --home <folder> to work on another home:
//   npm run guard:install                 copy the guard from origin/main, just fetched,
//                                          into ~/.local/share/lcb-agent-guard/releases/
//                                          <sha12>/, run the test table on the copy, point
//                                          current at it, register it, keep 3 releases
//   npm run guard:install -- --rollback   point current back at the release before it
//   npm run guard:install -- --self-test  run the test table on current, changing nothing
//   npm run guard:status                  the release, how it compares to origin/main as
//                                          last fetched, the mode, each registration, each
//                                          dialect's heartbeat and its last 24 h of calls;
//                                          exits 1 when something needs fixing: a dialect
//                                          with no call in 24 h, a rule turned off, a
//                                          heartbeat or decision log wider than 0600, or a
//                                          call the guard couldn't fully analyze (P0) in 24 h
//   npm run guard:review-shadow [-- --days <n>] [-- --review <file>]   each command a
//                                          shadowed rule caught over the last n days (7 by
//                                          default), by SHA-256, with its rules and shape,
//                                          and its line "<sha256> TP|FP <note>" in the
//                                          review file (review.txt in the guard's folder);
//                                          exits 1 while a command has no such line or a
//                                          caught call has no SHA-256
// The registrations: Codex's PreToolUse group in ~/.codex/hooks.json and its kill rules in
// ~/.codex/rules/lcb.rules, and the "lcb-agent-guard" group in Antigravity's
// ~/.gemini/config/hooks.json, linked into each T3 Antigravity provider's config that has
// no hooks.json and merged into each that has one. Other hooks in those files are kept,
// and a file is copied to the guard folder's backups/<time>/ before it is changed.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { modeFromText, ruleMode } from "../../.claude/hooks/agent-guard.mjs";
import { DIALECTS } from "../../.claude/hooks/guard-dialects.mjs";
import { RULES } from "../../.claude/hooks/guard-rules.mjs";
import { denies, passes, payload } from "../../.claude/hooks/guard-self-test.mjs";

/** A file's text, or undefined when it is missing. */
export type ReadText = (file: string) => string | undefined;
type Paths = { home: string; guard: string; repo: string; read: ReadText };
type Hook = { type: string; command: string; timeout?: number };
type HookGroup = { matcher?: string; hooks?: Hook[] };
type CodexHooks = { hooks?: Record<string, HookGroup[] | undefined> };
type AntigravityHooks = Record<string, Record<string, HookGroup[]> | undefined>;
type Write = { file: string; text: string } | { file: string; linkTo: string };
type Release = { sha: string; installedAt: string; files: Record<string, string> };
type Decision = {
  ts: string;
  dialect?: string;
  sha256?: string;
  hits?: { rule: string; mode: string }[];
  shape?: string;
};
type Review = { verdict: string; note: string };
/**
 * A problem guard:status names, by what it is about: the release, origin/main and the
 * registrations; a dialect's heartbeat; or the guard's state, which is mode.json, its
 * logs' modes and the calls it couldn't fully analyze. Until guard:install first runs
 * there is no release, registration or heartbeat, but the state already counts: Claude's
 * hook runs the checkout's guard, which reads mode.json and logs once the folder exists.
 */
export type GuardProblem =
  | { about: "release" | "state"; text: string }
  | { about: "heartbeat"; dialect: string; text: string };
export type GuardStatus = { lines: string[]; installed: boolean; problems: GuardProblem[] };

/** Each file of a release, by its path in the release, from its path in the repository. */
export const RELEASE_FILES: Record<string, string> = {
  "agent-guard.mjs": ".claude/hooks/agent-guard.mjs",
  "guard-dialects.mjs": ".claude/hooks/guard-dialects.mjs",
  "guard-rules.mjs": ".claude/hooks/guard-rules.mjs",
  "call.mjs": ".claude/hooks/call.mjs",
  "guard-self-test.mjs": ".claude/hooks/guard-self-test.mjs",
  "self-test/home.json": "test/fixtures/agent-guard/home.json",
  "self-test/rules.json": "test/fixtures/agent-guard/rules.json",
  "self-test/real-commands.json": "test/fixtures/agent-guard/real-commands.json",
  "host/codex-hooks.json": "src/tools/agent-guard/codex-hooks.json",
  "host/antigravity-hooks.json": "src/tools/agent-guard/antigravity-hooks.json",
  "host/lcb.rules": "src/tools/agent-guard/lcb.rules",
};
const KEPT_RELEASES = 3;
const GROUP = "lcb-agent-guard";
const DAY_MS = 24 * 60 * 60 * 1000;
const PLAIN_PATH = /^[\w./-]+$/;
const PRIVATE_FILES = [
  ...DIALECTS.map((dialect) => `heartbeat.${dialect}`),
  "decisions.jsonl",
  "decisions.jsonl.1",
];

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

function textOf(read: ReadText, file: string): string {
  const text = read(file);
  if (text === undefined) throw new Error(`${file} is missing`);
  return text;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function pathsFor(home: string, repo: string, read: ReadText = readText): Paths {
  return { home, guard: join(home, ".local/share/lcb-agent-guard"), repo, read };
}

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const releaseOf = (folder: string, read: ReadText = readText) =>
  JSON.parse(textOf(read, join(folder, "release.json"))) as Release;

// A release already installed with these files is kept as it is, so the hooks that run
// it never see its folder go.
function intact(release: string, files: Record<string, string>): boolean {
  return Object.entries(files).every(([path, hash]) => {
    const file = join(release, path);
    return existsSync(file) && sha256(readFileSync(file, "utf8")) === hash;
  });
}

function currentName(paths: Paths): string | undefined {
  try {
    const target = readlinkSync(join(paths.guard, "current"));
    const name = basename(target);
    if (resolve(paths.guard, target) === join(paths.guard, "releases", name)) return name;
  } catch {
    return undefined;
  }
}

function releases(paths: Paths): { name: string; installedAt: string }[] {
  const folder = join(paths.guard, "releases");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => !name.startsWith("."))
    .map((name) => {
      try {
        return { name, installedAt: releaseOf(join(folder, name)).installedAt };
      } catch {
        return { name, installedAt: "" };
      }
    })
    .sort((a, b) => b.installedAt.localeCompare(a.installedAt));
}

function hostTemplates(release: string, guardFile: string, read: ReadText = readText) {
  if (!PLAIN_PATH.test(guardFile))
    throw new Error(`the guard's path holds a shell character: ${guardFile}`);
  const fill = (name: string): unknown =>
    JSON.parse(textOf(read, join(release, "host", name)), (_key, value) =>
      typeof value === "string" ? value.replaceAll("@GUARD@", guardFile) : value,
    );
  const codex = fill("codex-hooks.json") as CodexHooks;
  const antigravity = fill("antigravity-hooks.json") as AntigravityHooks;
  return {
    codex: codex.hooks?.PreToolUse ?? [],
    antigravity: antigravity[GROUP] ?? {},
    rules: textOf(read, join(release, "host", "lcb.rules")),
  };
}

const isOurs = (group: HookGroup) =>
  group.hooks?.some((hook) => String(hook.command).includes("agent-guard.mjs")) ?? false;

function hostJson(file: string, read: ReadText): Record<string, unknown> {
  const text = read(file);
  if (text === undefined) return {};
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    // JSON.parse's error quotes the text it read, so the file is named alone.
    throw new Error(`${file} isn't JSON, so nothing was changed`);
  }
}

function registrations(paths: Paths, release: string): Write[] {
  const guardFile = join(paths.guard, "current", "agent-guard.mjs");
  const templates = hostTemplates(release, guardFile, paths.read);
  const codexFile = join(paths.home, ".codex/hooks.json");
  const codex = hostJson(codexFile, paths.read) as CodexHooks;
  const groups = codex.hooks?.PreToolUse ?? [];
  const at = groups.findIndex(isOurs);
  const kept = groups.filter((group) => !isOurs(group));
  kept.splice(at === -1 ? kept.length : at, 0, ...templates.codex);
  const writes: Write[] = [
    { file: codexFile, text: jsonText({ ...codex, hooks: { ...codex.hooks, PreToolUse: kept } }) },
    { file: join(paths.home, ".codex/rules/lcb.rules"), text: templates.rules },
  ];
  const geminiFile = join(paths.home, ".gemini/config/hooks.json");
  const merged = (file: string) =>
    jsonText({ ...hostJson(file, paths.read), [GROUP]: templates.antigravity });
  writes.push({ file: geminiFile, text: merged(geminiFile) });
  const gemini = existsSync(geminiFile) ? realpathSync(geminiFile) : geminiFile;
  const providers = join(paths.home, ".t3/userdata/providers/antigravity");
  for (const provider of existsSync(providers) ? readdirSync(providers) : []) {
    const config = join(providers, provider, "config");
    if (!existsSync(config)) continue;
    const file = join(config, "hooks.json");
    if (!lstatSync(file, { throwIfNoEntry: false })) {
      writes.push({ file, linkTo: geminiFile });
    } else if (realpathSync(file) !== gemini) {
      writes.push({ file: realpathSync(file), text: merged(file) });
    }
  }
  return writes;
}

function changesNothing(write: Write, read: ReadText): boolean {
  if ("linkTo" in write) return false;
  const old = read(write.file);
  if (old === undefined) return false;
  if (old === write.text) return true;
  try {
    return isDeepStrictEqual(JSON.parse(old), JSON.parse(write.text));
  } catch {
    return false;
  }
}

function applyWrites(paths: Paths, writes: Write[]): string[] {
  const backups = join(paths.guard, "backups", new Date().toISOString().replaceAll(":", "-"));
  const changed: string[] = [];
  for (const write of writes.filter((each) => !changesNothing(each, paths.read))) {
    const where = relative(paths.home, write.file);
    if (where.startsWith("..")) throw new Error(`${write.file} is outside ${paths.home}`);
    mkdirSync(dirname(write.file), { recursive: true });
    if ("linkTo" in write) {
      symlinkSync(write.linkTo, write.file);
    } else {
      const old = existsSync(write.file) ? statSync(write.file) : undefined;
      if (old) {
        mkdirSync(dirname(join(backups, where)), { recursive: true });
        writeFileSync(join(backups, where), readFileSync(write.file));
      }
      const next = `${write.file}.${process.pid}`;
      writeFileSync(next, write.text);
      if (old) chmodSync(next, old.mode);
      renameSync(next, write.file);
    }
    changed.push(where);
  }
  return changed;
}

function selfTest(release: string) {
  const failures: string[] = [];
  const table = spawnSync(
    process.execPath,
    [join(release, "guard-self-test.mjs"), join(release, "self-test")],
    { encoding: "utf8", timeout: 120_000 },
  );
  if (table.status !== 0) {
    const found = table.stdout?.trim();
    failures.push(
      ...(found ? found.split("\n") : [`the table didn't run: ${table.stderr || table.error}`]),
    );
  }
  const root = mkdtempSync(join(tmpdir(), "guard-hooks-"));
  try {
    const { deny } = readJson(join(release, "self-test", "rules.json")) as {
      deny: Record<string, string[]>;
    };
    const killCase = deny.K1?.[0] ?? "";
    const templates = hostTemplates(release, join(release, "agent-guard.mjs"));
    const commands = {
      codex: templates.codex[0]?.hooks?.[0]?.command,
      antigravity: templates.antigravity.PreToolUse?.[0]?.hooks?.[0]?.command,
    };
    const guardFolder = join(root, "guard");
    mkdirSync(guardFolder);
    writeFileSync(
      join(guardFolder, "mode.json"),
      JSON.stringify({ default: "enforce", rules: {} }),
    );
    const env = { ...process.env, HOME: root, LCB_AGENT_GUARD_HOME: guardFolder };
    for (const [dialect, command] of Object.entries(commands)) {
      if (!command) {
        failures.push(`${dialect}: the release registers no hook command`);
        continue;
      }
      const run = (call: string) => {
        const input = payload(dialect, call, root);
        const done = spawnSync("sh", ["-c", command], {
          input,
          env,
          encoding: "utf8",
          timeout: 10_000,
        });
        return { code: done.status ?? -1, stdout: done.stdout, stderr: done.stderr };
      };
      if (!denies(dialect, run(killCase)))
        failures.push(`${dialect}: its hook let through ${killCase}`);
      const pass = run("git status");
      if (!passes(dialect, pass)) {
        const reply = `exit ${pass.code}, stdout ${JSON.stringify(pass.stdout)}`;
        failures.push(`${dialect}: its hook stopped git status (${reply})`);
      }
    }
  } catch (error) {
    failures.push(`its hooks couldn't run: ${messageOf(error)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  if (failures.length) {
    const shown = failures.slice(0, 20).join("\n");
    throw new Error(`the self-test failed ${failures.length} times, so nothing changed:\n${shown}`);
  }
}

function activate(paths: Paths, name: string): string[] {
  const writes = registrations(paths, join(paths.guard, "releases", name));
  const link = join(paths.guard, "current");
  const next = `${link}.${process.pid}`;
  rmSync(next, { force: true });
  symlinkSync(join("releases", name), next);
  renameSync(next, link);
  const changed = applyWrites(paths, writes);
  const pruned = releases(paths)
    .slice(KEPT_RELEASES)
    .map((release) => release.name)
    .filter((old) => old !== name);
  for (const old of pruned)
    rmSync(join(paths.guard, "releases", old), { recursive: true, force: true });
  const changes = changed.length
    ? `changed ${changed.join(", ")}`
    : "every registration was in place";
  const removed = pruned.length ? [`removed ${pruned.join(", ")}`] : [];
  return [`current is ${name}, which passed its self-test`, changes, ...removed];
}

export function install(paths: Paths): string[] {
  git(paths.repo, ["remote", "update", "origin"]);
  const sha = git(paths.repo, ["rev-parse", "--verify", "origin/main^{commit}"]).trim();
  const name = sha.slice(0, 12);
  const folder = join(paths.guard, "releases");
  mkdirSync(folder, { recursive: true });
  const building = mkdtempSync(join(folder, `.${name}-`));
  try {
    const files: Record<string, string> = {};
    for (const [path, source] of Object.entries(RELEASE_FILES)) {
      const text = git(paths.repo, ["show", `${sha}:${source}`]);
      mkdirSync(dirname(join(building, path)), { recursive: true });
      writeFileSync(join(building, path), text);
      files[path] = sha256(text);
    }
    const release: Release = { sha, installedAt: new Date().toISOString(), files };
    writeFileSync(join(building, "release.json"), jsonText(release));
    selfTest(building);
    const target = join(folder, name);
    if (!intact(target, files)) {
      if (existsSync(target)) renameSync(target, `${building}.old`);
      renameSync(building, target);
    }
  } finally {
    rmSync(building, { recursive: true, force: true });
    rmSync(`${building}.old`, { recursive: true, force: true });
  }
  return [`installed ${sha} from origin/main`, ...activate(paths, name)];
}

export function rollback(paths: Paths): string[] {
  const current = currentName(paths);
  const installed = releases(paths);
  const at = installed.findIndex((release) => release.name === current);
  const before = at === -1 ? undefined : installed[at + 1];
  if (!before) throw new Error(`no release was installed before ${current ?? "current"}`);
  selfTest(join(paths.guard, "releases", before.name));
  return activate(paths, before.name);
}

export function selfTestCurrent(paths: Paths): string[] {
  const current = currentName(paths);
  if (!current) throw new Error("no release is installed: run npm run guard:install");
  selfTest(join(paths.guard, "releases", current));
  return [`${current} passed its self-test`];
}

function decisions(paths: Paths, since: number): Decision[] {
  const lines = ["decisions.jsonl.1", "decisions.jsonl"].flatMap(
    (name) => paths.read(join(paths.guard, name))?.split("\n") ?? [],
  );
  return lines.flatMap((line) => {
    try {
      const decision = JSON.parse(line) as Decision;
      return Date.parse(decision.ts) >= since ? [decision] : [];
    } catch {
      return [];
    }
  });
}

function releaseProblems(paths: Paths, release: string, lines: string[]): string[] {
  const problems: string[] = [];
  const { sha, installedAt, files } = releaseOf(release, paths.read);
  lines.push(`release: ${basename(release)}, installed ${installedAt}`);
  for (const [path, hash] of Object.entries(files)) {
    const text = paths.read(join(release, path)) ?? "";
    if (sha256(text) !== hash)
      problems.push(`${path} in the release changed after it was installed`);
  }
  try {
    const main = git(paths.repo, ["rev-parse", "--verify", "origin/main^{commit}"]).trim();
    const changed = Object.entries(RELEASE_FILES)
      .filter(
        ([path, source]) => sha256(git(paths.repo, ["show", `${main}:${source}`])) !== files[path],
      )
      .map(([, source]) => source);
    const list = changed.join(", ");
    if (changed.length)
      problems.push(`origin/main ${main.slice(0, 12)} changed ${list}: run npm run guard:install`);
    else lines.push(`origin/main ${main.slice(0, 12)} holds the same guard as ${sha.slice(0, 12)}`);
  } catch (error) {
    problems.push(`origin/main couldn't be read: ${messageOf(error)}`);
  }
  try {
    const missing = registrations(paths, release).filter(
      (write) => !changesNothing(write, paths.read),
    );
    for (const write of missing)
      problems.push(`${relative(paths.home, write.file)} doesn't register the guard`);
    if (!missing.length) lines.push("registrations: all in place");
  } catch (error) {
    problems.push(messageOf(error));
  }
  return problems;
}

/** What guard:status prints, whether guard:install has run, and each problem it names. */
export function status(paths: Paths, now = Date.now()): GuardStatus {
  const lines: string[] = [];
  const problems: GuardProblem[] = [];
  const state = (text: string) => problems.push({ about: "state", text });
  const current = currentName(paths);
  const installed = ["current", "releases"].some((name) =>
    lstatSync(join(paths.guard, name), { throwIfNoEntry: false }),
  );
  const release = current ? join(paths.guard, "releases", current) : undefined;
  const found =
    release && paths.read(join(release, "release.json")) !== undefined
      ? releaseProblems(paths, release, lines)
      : ["no release is installed: run npm run guard:install"];
  problems.push(...found.map((text) => ({ about: "release" as const, text })));
  const { mode, error } = modeFromText(paths.read(join(paths.guard, "mode.json")));
  if (error) state(`mode.json: ${error}, so all configurable rules are enforced`);
  const effectiveModes = Object.keys(RULES).map((rule) => ({ rule, value: ruleMode(mode, rule) }));
  const ruleModes = effectiveModes
    .filter(({ rule, value }) => Object.hasOwn(mode.rules, rule) || value !== mode.default)
    .map(({ rule, value }) => `${rule} ${value}`);
  const modes = [`default ${mode.default}`, ...ruleModes].join(", ");
  lines.push(`mode: ${modes}`);
  const off = effectiveModes.filter(({ value }) => value === "off").map(({ rule }) => rule);
  if (off.length) state(`mode.json turns off ${off.join(", ")}, which then records nothing`);
  for (const dialect of DIALECTS) {
    const beat = paths.read(join(paths.guard, `heartbeat.${dialect}`));
    const last = beat === undefined ? Number.NaN : Date.parse(beat.trim());
    const ago = Number.isNaN(last) ? "never" : `${Math.round((now - last) / 60_000)} min ago`;
    lines.push(`heartbeat ${dialect}: ${ago}`);
    if (Number.isNaN(last) || now - last > DAY_MS) {
      const text = `${dialect} ran no call through the guard in the last 24 h (heartbeat ${ago})`;
      problems.push({ about: "heartbeat", dialect, text });
    }
  }
  for (const name of PRIVATE_FILES) {
    const bits = lstatSync(join(paths.guard, name), { throwIfNoEntry: false })?.mode;
    if (bits !== undefined && (bits & 0o7177) !== 0)
      state(`${name} is ${(bits & 0o7777).toString(8)}, wider than the guard's 0600`);
  }
  const day = decisions(paths, now - DAY_MS);
  const calls = DIALECTS.map(
    (dialect) => `${dialect} ${day.filter((decision) => decision.dialect === dialect).length}`,
  );
  const counts = new Map<string, number>();
  for (const hit of day.flatMap((decision) => decision.hits ?? [])) {
    const key = `${hit.rule} ${hit.mode}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const hits = [...counts].map(([key, count]) => `${key} ${count}`);
  const caught = hits.length ? `; hits: ${hits.join(", ")}` : "";
  lines.push(`last 24 h: calls ${calls.join(", ")}${caught}`);
  const incomplete = day.filter((decision) => decision.hits?.some((hit) => hit.rule === "P0"));
  if (incomplete.length)
    state(
      `the guard couldn't fully analyze ${incomplete.length} of the calls recorded in the last 24 h (P0)`,
    );
  lines.push(...problems.map((problem) => `problem: ${problem.text}`));
  return { lines, installed, problems };
}

/** The review file's verdicts, by command SHA-256: lines of `<sha256> TP|FP <note>`. */
export function readReviews(file: string): Map<string, Review> {
  const reviews = new Map<string, Review>();
  if (!existsSync(file)) return reviews;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [, sha, verdict, note = ""] =
      /^([0-9a-f]{64})\s+(TP|FP)(?:\s+(.*))?$/.exec(line.trim()) ?? [];
    if (sha && verdict) reviews.set(sha, { verdict, note });
  }
  return reviews;
}

/**
 * Each command a shadowed rule caught since `days` ago, most often first: its SHA-256,
 * rules, count, verdict from `reviewFile` and shape; how many have no verdict; and how
 * many calls a rule caught, in any mode, have no SHA-256 to review.
 */
export function reviewShadow(
  paths: Paths,
  days: number,
  reviewFile: string,
  now = Date.now(),
): { lines: string[]; unreviewed: number; unhashed: number } {
  const reviews = readReviews(reviewFile);
  const caught = new Map<string, { rules: Set<string>; count: number; shape: string }>();
  let unhashed = 0;
  for (const decision of decisions(paths, now - days * DAY_MS)) {
    const hits = (decision.hits ?? []).filter((hit) => hit.mode !== "off");
    if (!hits.length) continue;
    if (!decision.sha256) {
      unhashed++;
      continue;
    }
    const rules = hits.filter((hit) => hit.mode === "shadow");
    if (!rules.length) continue;
    const command = caught.get(decision.sha256) ?? {
      rules: new Set<string>(),
      count: 0,
      shape: decision.shape ?? "(no shape)",
    };
    for (const { rule } of rules) command.rules.add(rule);
    command.count++;
    caught.set(decision.sha256, command);
  }
  const lines = [...caught]
    .sort(([, a], [, b]) => b.count - a.count)
    .map(([sha, { rules, count, shape }]) => {
      const review = reviews.get(sha);
      const verdict = review ? `${review.verdict} ${review.note}`.trim() : "unreviewed";
      const ruleList = [...rules].join(",");
      return `${sha}  ${ruleList}  ${count}×  ${verdict}  ${shape}`;
    });
  const unreviewed = [...caught.keys()].filter((sha) => !reviews.has(sha)).length;
  if (unhashed)
    lines.push(
      `${unhashed} caught calls have no SHA-256 to review: a call the guard couldn't read (P0) has none`,
    );
  lines.push(
    caught.size
      ? `${unreviewed} of ${caught.size} commands have no "<sha256> TP|FP <note>" line in ${reviewFile}`
      : `no shadowed hits in the last ${days} days`,
  );
  return { lines, unreviewed, unhashed };
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      home: { type: "string" },
      repo: { type: "string" },
      rollback: { type: "boolean" },
      "self-test": { type: "boolean" },
      days: { type: "string", default: "7" },
      review: { type: "string" },
    },
  });
  const repo = resolve(values.repo ?? join(import.meta.dirname, "../.."));
  const paths = pathsFor(resolve(values.home ?? homedir()), repo);
  const command = positionals[0];
  if (command === "status") {
    const { lines, problems } = status(paths);
    console.log(lines.join("\n"));
    process.exitCode = problems.length ? 1 : 0;
  } else if (command === "review-shadow") {
    const days = Number(values.days);
    if (!(days > 0)) throw new Error(`--days takes a number of days, not ${values.days}`);
    const file = resolve(values.review ?? join(paths.guard, "review.txt"));
    const { lines, unreviewed, unhashed } = reviewShadow(paths, days, file);
    console.log(lines.join("\n"));
    process.exitCode = unreviewed || unhashed ? 1 : 0;
  } else if (command === "install") {
    const run = values.rollback ? rollback : values["self-test"] ? selfTestCurrent : install;
    console.log(run(paths).join("\n"));
  } else {
    throw new Error("give install, status or review-shadow");
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`guard: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
