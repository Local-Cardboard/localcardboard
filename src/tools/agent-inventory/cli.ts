// Brings this server's agents in line with the agent inventory (~/.agents/inventory.toml).
//   npm run agents:plan                      what would change, and what needs a person
//   npm run agents:apply                     back up, then change until nothing is left to do
//   npm run agents:rollback -- <backup>      put back everything a backup holds
//   npm run agents:snapshot                  the listing a rollback is checked against
// --part skills|mcp|plugins limits plan and apply to one part (repeat it for more).
// --home <dir> and --inventory <file> point it at a sandbox. It prints no secret and never
// writes inside ~/.codex/plugins/cache. Changes to T3's shared list come back as
// t3_mcp_server_update calls for the agent running apply to make.
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { antigravityInstances } from "../host-files";
import { backup, rollback, type Undo } from "./backup";
import { inventoryPath, readInventory, type Inventory } from "./inventory";
import {
  describeMcpStep,
  forAgent,
  mcpPaths,
  observeMcp,
  planMcp,
  runMcpStep,
  t3Call,
  type McpPaths,
  type McpStep,
} from "./mcp";
import {
  describePluginStep,
  observePlugins,
  planPlugins,
  pluginPaths,
  runPluginStep,
  type PluginPaths,
  type PluginStep,
} from "./plugins";
import {
  describeSkillStep,
  layout,
  observeSkills,
  planSkills,
  runSkillStep,
  type Layout,
  type SkillStep,
} from "./skills";
import { snapshot } from "./snapshot";

export const PARTS = ["skills", "mcp", "plugins"] as const;
export type Part = (typeof PARTS)[number];

export interface Paths {
  home: string;
  /** T3's Antigravity instance folders. */
  instances: string[];
  skills: Layout;
  mcp: McpPaths;
  plugins: PluginPaths;
}

export async function pathsFor(home: string): Promise<Paths> {
  const instances = await antigravityInstances(home);
  return {
    home,
    instances,
    skills: layout(home, instances),
    mcp: mcpPaths(home, instances),
    plugins: pluginPaths(home, instances),
  };
}

export type Step =
  | { part: "skills"; step: SkillStep }
  | { part: "mcp"; step: McpStep }
  | { part: "plugins"; step: PluginStep };

export interface Plan {
  steps: Step[];
  problems: string[];
}

/** Passes allowed before apply gives up: an install can leave a policy file to write next pass. */
const PASSES = 4;

export async function plan(
  paths: Paths,
  inventory: Inventory,
  parts: readonly Part[] = PARTS,
): Promise<Plan> {
  const steps: Step[] = [];
  const problems: string[] = [];
  // Plugins first: a removed plugin can be what still supplies a skill or server.
  if (parts.includes("plugins")) {
    const found = planPlugins(inventory, await observePlugins(paths.plugins));
    steps.push(...found.steps.map((step) => ({ part: "plugins" as const, step })));
    problems.push(...found.problems);
  }
  if (parts.includes("skills")) {
    const found = await planSkills(paths.skills, inventory, await observeSkills(paths.skills));
    steps.push(...found.steps.map((step) => ({ part: "skills" as const, step })));
    problems.push(...found.problems);
  }
  if (parts.includes("mcp")) {
    const found = planMcp(paths.mcp, inventory, await observeMcp(paths.mcp));
    steps.push(...found.steps.map((step) => ({ part: "mcp" as const, step })));
    problems.push(...found.problems);
  }
  return { steps, problems };
}

export const describe = (step: Step) =>
  step.part === "skills"
    ? describeSkillStep(step.step)
    : step.part === "mcp"
      ? describeMcpStep(step.step)
      : describePluginStep(step.step);

const runnable = (step: Step) => !(step.part === "mcp" && forAgent(step.step));

async function run(paths: Paths, inventory: Inventory, step: Step, env: NodeJS.ProcessEnv) {
  if (step.part === "skills") return runSkillStep(paths.skills, inventory, step.step, env);
  if (step.part === "mcp") return runMcpStep(paths.mcp, step.step, env);
  return runPluginStep(paths.plugins, step.step, env);
}

/** Changes the machine until only steps for an agent are left; returns those and the problems. */
export async function apply(
  paths: Paths,
  inventory: Inventory,
  env: NodeJS.ProcessEnv,
  say: (line: string) => void,
  parts: readonly Part[] = PARTS,
) {
  for (let pass = 1; pass <= PASSES; pass++) {
    const found = await plan(paths, inventory, parts);
    const mine = found.steps.filter(runnable);
    if (mine.length === 0)
      return { problems: found.problems, forAgent: found.steps.filter((step) => !runnable(step)) };
    for (const step of mine) {
      say(`  ${describe(step)}`);
      await run(paths, inventory, step, env);
    }
  }
  const { steps } = await plan(paths, inventory, parts);
  const left = steps.map(describe).join("; ");
  throw new Error(`still ${steps.length} steps after ${PASSES} passes: ${left}`);
}

/** What a rollback needs beyond the files: what apply is about to remove through the agents' CLIs. */
export function undoFor(steps: Step[]): Undo {
  const undo: Undo = {
    claudePlugins: [],
    claudeMarketplaces: [],
    codexPlugins: [],
    codexMarketplaces: [],
    antigravityPlugins: [],
  };
  for (const { part, step } of steps) {
    if (part !== "plugins") continue;
    if (step.do === "claude-uninstall") undo.claudePlugins.push(step.id);
    if (step.do === "claude-marketplace-remove") undo.claudeMarketplaces.push(step.name);
    if (step.do === "codex-remove") undo.codexPlugins.push(step.id);
    if (step.do === "codex-marketplace-remove") undo.codexMarketplaces.push(step.name);
    if (step.do === "antigravity-uninstall" || step.do === "antigravity-unlink")
      undo.antigravityPlugins.push(step.name);
  }
  undo.antigravityPlugins = [...new Set(undo.antigravityPlugins)];
  return undo;
}

function stamp(now = new Date()) {
  const local = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Chicago",
    dateStyle: "short",
    timeStyle: "medium",
  }).format(now);
  const [date, time] = local.split(" ");
  return { date: date ?? "", time: (time ?? "").replaceAll(":", "") };
}

function printAgentCalls(steps: Step[], say: (line: string) => void) {
  const calls = steps.flatMap((step) =>
    step.part === "mcp" && forAgent(step.step) ? [t3Call(step.step)] : [],
  );
  if (calls.length === 0) return;
  say(
    "T3's shared list needs these t3_mcp_server_update calls (an agent makes them; a key header first needs request_secret):",
  );
  for (const call of calls) say(`  ${JSON.stringify(call)}`);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      home: { type: "string" },
      inventory: { type: "string" },
      backups: { type: "string" },
      part: { type: "string", multiple: true },
    },
  });
  const [command, argument] = positionals;
  const home = values.home ?? homedir();
  const paths = await pathsFor(home);
  const parts = (values.part ?? [...PARTS]).map((part) => {
    if (!(PARTS as readonly string[]).includes(part))
      throw new Error(`--part takes ${PARTS.join(", ")}`);
    return part as Part;
  });
  const say = (line: string) => console.log(line);

  if (command === "snapshot") return say((await snapshot(home)).join("\n"));
  if (command === "rollback") {
    if (!argument) throw new Error("rollback needs the backup folder");
    const { differences, forAgent } = await rollback(paths, argument, process.env);
    if (forAgent.length)
      say("T3's list needs these t3_mcp_server_update calls to match the backup:");
    for (const call of forAgent) say(`  ${JSON.stringify(call)}`);
    say(
      differences.length
        ? `rollback left ${differences.length} differences:\n${differences.join("\n")}`
        : "rollback matches the backup's snapshot exactly",
    );
    process.exitCode = differences.length ? 1 : 0;
    return;
  }
  const inventory = await readInventory(values.inventory ?? inventoryPath(home));
  if (command === "plan") {
    const { steps, problems } = await plan(paths, inventory, parts);
    say(steps.length ? `${steps.length} steps:` : "nothing to change");
    for (const step of steps) say(`  ${describe(step)}`);
    printAgentCalls(steps, say);
    for (const problem of problems) say(`needs a person: ${problem}`);
    process.exitCode = steps.length || problems.length ? 1 : 0;
    return;
  }
  if (command === "apply") {
    const first = await plan(paths, inventory, parts);
    if (first.steps.length === 0) {
      say("nothing to change");
      for (const problem of first.problems) say(`needs a person: ${problem}`);
      process.exitCode = first.problems.length ? 1 : 0;
      return;
    }
    // Backed up even when only T3's list changes: the manifest holds the calls that rebuild it.
    const { date, time } = stamp();
    const folder = await backup(
      paths,
      join(values.backups ?? join(home, "server-docs", "backups", date), `agents-${time}`),
      undoFor(first.steps),
    );
    say(`backup: ${folder}`);
    const { problems, forAgent } = first.steps.some(runnable)
      ? await apply(paths, inventory, process.env, say, parts)
      : { problems: first.problems, forAgent: first.steps };
    say(
      forAgent.length
        ? "this machine matches the inventory, apart from T3's list"
        : "this machine matches the inventory",
    );
    printAgentCalls(forAgent, say);
    for (const problem of problems) say(`needs a person: ${problem}`);
    say(`undo with: npm run agents:rollback -- ${folder}${values.home ? ` --home ${home}` : ""}`);
    process.exitCode = problems.length ? 1 : 0;
    return;
  }
  throw new Error(
    "usage: agents <plan|apply|rollback <backup>|snapshot> [--part skills|mcp|plugins] [--home dir] [--inventory file]",
  );
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
