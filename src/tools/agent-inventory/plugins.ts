// The plugin half of the agent inventory. Plugins are exceptions: the apply script never
// installs one, it only removes plugins and marketplaces the inventory doesn't list, each
// through the agent's own CLI. It never touches ~/.codex/plugins/cache itself; `codex plugin
// remove` deletes the removed plugin's folder there.
import { lstat, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { Agent, Inventory } from "./inventory";
import { runCli } from "./run";

export interface PluginPaths {
  home: string;
  claudeInstalled: string;
  claudeMarketplaces: string;
  claudeSettings: string;
  codexConfig: string;
  /** Antigravity's plugin folders: terminal agy's, then each T3 instance's. */
  antigravity: string[];
}

export function pluginPaths(home: string, instances: string[]): PluginPaths {
  return {
    home,
    claudeInstalled: join(home, ".claude", "plugins", "installed_plugins.json"),
    claudeMarketplaces: join(home, ".claude", "plugins", "known_marketplaces.json"),
    claudeSettings: join(home, ".claude", "settings.json"),
    codexConfig: join(home, ".codex", "config.toml"),
    antigravity: [
      join(home, ".gemini", "config", "plugins"),
      ...instances.map((i) => join(i, "config", "plugins")),
    ],
  };
}

export interface PluginState {
  claude: { installed: Set<string>; enabled: Map<string, boolean>; marketplaces: Set<string> };
  codex: { plugins: Map<string, boolean>; marketplaces: Set<string> };
  /** Each plugin folder's entries: a link points into terminal agy's folder. */
  antigravity: { folder: string; plugins: Map<string, "link" | "folder"> }[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const missing = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
async function readText(path: string) {
  return readFile(path, "utf8").catch((error: unknown) =>
    missing(error) ? undefined : Promise.reject(error),
  );
}
const keys = (value: unknown) => Object.keys(isObject(value) ? value : {});

export async function observePlugins(paths: PluginPaths): Promise<PluginState> {
  const installed = JSON.parse((await readText(paths.claudeInstalled)) ?? "{}") as Json;
  const known = JSON.parse((await readText(paths.claudeMarketplaces)) ?? "{}") as Json;
  const settings = JSON.parse((await readText(paths.claudeSettings)) ?? "{}") as Json;
  const enabled = new Map(
    Object.entries(isObject(settings.enabledPlugins) ? settings.enabledPlugins : {}).map(
      ([id, on]) => [id, on === true],
    ),
  );
  const codex = parseToml((await readText(paths.codexConfig)) ?? "");
  const codexPlugins = new Map(
    Object.entries(isObject(codex.plugins) ? codex.plugins : {}).map(([id, row]) => [
      id,
      !isObject(row) || row.enabled !== false,
    ]),
  );
  const antigravity: PluginState["antigravity"] = [];
  for (const folder of paths.antigravity) {
    const plugins = new Map<string, "link" | "folder">();
    for (const name of (
      (await readdir(folder).catch((error: unknown) =>
        missing(error) ? [] : Promise.reject(error),
      )) as string[]
    ).sort()) {
      plugins.set(name, (await lstat(join(folder, name))).isSymbolicLink() ? "link" : "folder");
    }
    antigravity.push({ folder, plugins });
  }
  return {
    claude: {
      installed: new Set(keys(installed.plugins)),
      enabled,
      marketplaces: new Set([...keys(known), ...keys(settings.extraKnownMarketplaces)]),
    },
    codex: { plugins: codexPlugins, marketplaces: new Set(keys(codex.marketplaces)) },
    antigravity,
  };
}

export type PluginStep =
  | { do: "claude-uninstall"; id: string }
  | { do: "claude-forget"; id: string }
  | { do: "claude-marketplace-remove"; name: string }
  | { do: "codex-remove"; id: string }
  | { do: "codex-marketplace-remove"; name: string }
  | { do: "antigravity-uninstall"; name: string }
  | { do: "antigravity-unlink"; folder: string; name: string };

export interface PluginsPlan {
  steps: PluginStep[];
  problems: string[];
}

const marketplaceOf = (id: string) => id.slice(id.lastIndexOf("@") + 1);

export function planPlugins(inventory: Inventory, state: PluginState): PluginsPlan {
  const steps: PluginStep[] = [];
  const problems: string[] = [];
  const listed = (agent: Agent) =>
    new Set([...inventory.plugins.values()].flatMap((p) => (p.ids[agent] ? [p.ids[agent]] : [])));
  const markets = (agent: Agent) =>
    new Set([
      ...(inventory.marketplaces[agent] ?? []),
      ...(inventory.account.marketplaces[agent] ?? []),
    ]);
  for (const agent of ["claude", "codex"] as const) {
    for (const id of listed(agent)) {
      if (!markets(agent).has(marketplaceOf(id)))
        problems.push(
          `inventory: ${agent} plugin ${id} needs marketplace ${marketplaceOf(id)} listed`,
        );
    }
  }

  // Claude: uninstalling also clears enabledPlugins; an entry left there would reinstall it.
  const claude = listed("claude");
  for (const id of claude) {
    if (!state.claude.installed.has(id) || state.claude.enabled.get(id) !== true)
      problems.push(`Claude: plugin ${id} isn't installed and on`);
  }
  for (const id of state.claude.installed)
    if (!claude.has(id)) steps.push({ do: "claude-uninstall", id });
  for (const id of state.claude.enabled.keys()) {
    if (!claude.has(id) && !state.claude.installed.has(id)) steps.push({ do: "claude-forget", id });
  }
  const claudeMarkets = markets("claude");
  for (const name of state.claude.marketplaces) {
    const stillUsed = [...state.claude.installed].some((id) => marketplaceOf(id) === name);
    if (!claudeMarkets.has(name) && !stillUsed)
      steps.push({ do: "claude-marketplace-remove", name });
  }

  // Codex: remove the plugin before its marketplace, or its row stays behind.
  const codex = listed("codex");
  for (const id of codex)
    if (state.codex.plugins.get(id) !== true)
      problems.push(`Codex: plugin ${id} isn't installed and on`);
  for (const id of state.codex.plugins.keys())
    if (!codex.has(id)) steps.push({ do: "codex-remove", id });
  const codexMarkets = markets("codex");
  for (const name of state.codex.marketplaces) {
    const stillUsed = [...state.codex.plugins.keys()].some((id) => marketplaceOf(id) === name);
    if (!codexMarkets.has(name) && !stillUsed) steps.push({ do: "codex-marketplace-remove", name });
  }

  // Antigravity: terminal agy's folder holds the plugins; a T3 instance links to them.
  const agy = listed("antigravity");
  const [global, ...instances] = state.antigravity;
  for (const name of agy) {
    if (!instances.every((f) => f.plugins.has(name)))
      problems.push(`Antigravity: plugin ${name} isn't installed in T3's instance`);
  }
  for (const name of global?.plugins.keys() ?? [])
    if (!agy.has(name)) steps.push({ do: "antigravity-uninstall", name });
  for (const { folder, plugins } of instances) {
    for (const [name, kind] of plugins) {
      if (agy.has(name)) continue;
      if (kind === "link" && !global?.plugins.has(name))
        steps.push({ do: "antigravity-unlink", folder, name });
      if (kind === "folder")
        problems.push(`Antigravity: ${join(folder, name)} is a plugin the inventory doesn't list`);
    }
  }
  return { steps, problems };
}

export function describePluginStep(step: PluginStep): string {
  switch (step.do) {
    case "claude-uninstall":
      return `Claude: uninstall plugin ${step.id}`;
    case "claude-forget":
      return `Claude: drop ${step.id} from enabledPlugins`;
    case "claude-marketplace-remove":
      return `Claude: remove marketplace ${step.name}`;
    case "codex-remove":
      return `Codex: remove plugin ${step.id}`;
    case "codex-marketplace-remove":
      return `Codex: remove marketplace ${step.name}`;
    case "antigravity-uninstall":
      return `Antigravity: uninstall plugin ${step.name}`;
    case "antigravity-unlink":
      return `Antigravity: remove the instance's link ${join(step.folder, step.name)}`;
  }
}

export async function runPluginStep(paths: PluginPaths, step: PluginStep, env: NodeJS.ProcessEnv) {
  const cli = (command: string, args: string[]) => runCli(paths.home, env, command, args);
  switch (step.do) {
    case "claude-uninstall":
      return void (await cli("claude", ["plugin", "uninstall", step.id, "--scope", "user"]));
    case "claude-forget": {
      const settings = JSON.parse(await readFile(paths.claudeSettings, "utf8")) as Json;
      const enabled = isObject(settings.enabledPlugins) ? settings.enabledPlugins : {};
      delete enabled[step.id];
      await writeFile(
        paths.claudeSettings,
        `${JSON.stringify({ ...settings, enabledPlugins: enabled }, null, 2)}\n`,
      );
      return;
    }
    case "claude-marketplace-remove":
      return void (await cli("claude", ["plugin", "marketplace", "remove", step.name]));
    case "codex-remove":
      return void (await cli("codex", ["plugin", "remove", step.id, "--json"]));
    case "codex-marketplace-remove":
      return void (await cli("codex", ["plugin", "marketplace", "remove", step.name]));
    case "antigravity-uninstall":
      return void (await cli("agy", ["plugin", "uninstall", step.name]));
    case "antigravity-unlink":
      return rm(join(step.folder, step.name), { force: true });
  }
}
