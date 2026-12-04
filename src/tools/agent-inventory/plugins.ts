import { lstat, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { antigravityInstances, secretPaths } from "../host-files";
import {
  holdsProtectedPath,
  isObject,
  isProtectedTarget,
  parseJson,
  parseTomlFile,
  readConfig,
  realpathOrMissing,
  writeAtomically,
} from "./files";
import type { Agent, Inventory } from "./inventory";
import { runCli } from "./run";

export interface PluginPaths {
  home: string;
  claudeInstalled: string;
  claudeMarketplaces: string;
  claudeSettings: string;
  codexConfig: string;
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
  claude: {
    installed: Map<string, { scope: string; folder?: string }[]>;
    enabled: Map<string, boolean>;
    marketplaces: Set<string>;
    extraMarketplaces: Set<string>;
    keyInData: Set<string>;
  };
  codex: { plugins: Map<string, boolean>; marketplaces: Set<string> };
  antigravity: {
    folder: string;
    plugins: Map<string, "link" | "folder" | "dangling">;
    off: Set<string>;
    protected?: Set<string>;
  }[];
}

const missing = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
const keys = (value: unknown) => Object.keys(isObject(value) ? value : {});
const marketplaceOf = (id: string) => id.slice(id.lastIndexOf("@") + 1);
const nameOf = (id: string) => id.slice(0, id.lastIndexOf("@"));

/** Where Claude keeps a plugin's data: ~/.claude/plugins/data/<name>-<marketplace>. */
const dataFolder = (home: string, id: string) =>
  join(home, ".claude", "plugins", "data", `${nameOf(id)}-${marketplaceOf(id)}`);

export async function observePlugins(paths: PluginPaths): Promise<PluginState> {
  const json = async (file: string) =>
    parseJson(file, (await readConfig(paths.home, file)) ?? "{}");
  const installed = await json(paths.claudeInstalled);
  const known = await json(paths.claudeMarketplaces);
  const settings = await json(paths.claudeSettings);
  const enabled = new Map(
    Object.entries(isObject(settings.enabledPlugins) ? settings.enabledPlugins : {}).map(
      ([id, on]) => [id, on === true],
    ),
  );
  const installs = new Map(
    Object.entries(isObject(installed.plugins) ? installed.plugins : {}).map(([id, raw]) => {
      const entries = (Array.isArray(raw) ? raw : [raw]).filter(isObject);
      return [
        id,
        (entries.length ? entries : [{}]).map((entry) => ({
          scope: typeof entry.scope === "string" ? entry.scope : "user",
          ...(typeof entry.projectPath === "string" ? { folder: entry.projectPath } : {}),
        })),
      ] as const;
    }),
  );
  const instances = await antigravityInstances(paths.home);
  const secrets = await secretPaths(paths.home, instances);
  const keyInData = new Set(
    [...installs.keys()].filter((id) =>
      secrets.some((secret) => secret.startsWith(`${dataFolder(paths.home, id)}/`)),
    ),
  );
  const codex = parseTomlFile(
    paths.codexConfig,
    (await readConfig(paths.home, paths.codexConfig)) ?? "",
  );
  const codexPlugins = new Map(
    Object.entries(isObject(codex.plugins) ? codex.plugins : {}).map(([id, row]) => [
      id,
      !isObject(row) || row.enabled !== false,
    ]),
  );
  const antigravity: PluginState["antigravity"] = [];
  for (const [index, folder] of paths.antigravity.entries()) {
    const plugins = new Map<string, "link" | "folder" | "dangling">();
    const protectedDirs = new Set<string>();
    const hasProtectedPluginData = async (name: string) => {
      const dataDirs =
        index === 0
          ? [
              join(paths.home, ".gemini", "antigravity-cli", "plugin_data", name),
              ...instances.map((instance) =>
                join(instance, "antigravity-acp", "plugin_data", name),
              ),
            ]
          : [join(dirname(dirname(folder)), "antigravity-acp", "plugin_data", name)];
      for (const dataAt of dataDirs) {
        if (await isProtectedTarget(secrets, dataAt)) return true;
      }
      return false;
    };
    for (const name of (
      (await readdir(folder).catch((error: unknown) =>
        missing(error) ? [] : Promise.reject(error),
      )) as string[]
    ).sort()) {
      const at = join(folder, name);
      const stats = await lstat(at);
      if (stats.isSymbolicLink()) {
        const target = await stat(at).catch(() => undefined);
        plugins.set(name, target?.isDirectory() ? "link" : "dangling");
        const parentReal = await realpathOrMissing(folder);
        const resolved = parentReal ? join(parentReal, name) : undefined;
        if (
          holdsProtectedPath(secrets, at, resolved) ||
          (index === 0 &&
            ((await isProtectedTarget(secrets, at)) || (await hasProtectedPluginData(name))))
        )
          protectedDirs.add(name);
        continue;
      }
      if (!stats.isDirectory()) continue;
      plugins.set(name, "folder");
      if ((await isProtectedTarget(secrets, at)) || (await hasProtectedPluginData(name)))
        protectedDirs.add(name);
    }
    const config = await json(join(dirname(folder), "config.json"));
    const off = new Set(
      Object.entries(isObject(config.plugins) ? config.plugins : {})
        .filter(([, row]) => isObject(row) && row.enabled === false)
        .map(([name]) => name),
    );
    antigravity.push({
      folder,
      plugins,
      off,
      ...(protectedDirs.size ? { protected: protectedDirs } : {}),
    });
  }
  const extra = new Set(keys(settings.extraKnownMarketplaces));
  return {
    claude: {
      installed: installs,
      enabled,
      marketplaces: new Set(keys(known)),
      extraMarketplaces: extra,
      keyInData,
    },
    codex: { plugins: codexPlugins, marketplaces: new Set(keys(codex.marketplaces)) },
    antigravity,
  };
}

export type PluginStep =
  | { do: "claude-uninstall"; id: string; keepData: boolean }
  | { do: "claude-forget"; id: string }
  | { do: "claude-marketplace-remove"; name: string }
  | { do: "claude-marketplace-forget"; name: string }
  | { do: "codex-remove"; id: string }
  | { do: "codex-marketplace-remove"; name: string }
  | { do: "antigravity-uninstall"; name: string }
  | { do: "antigravity-unlink"; folder: string; name: string }
  | { do: "antigravity-remove-dir"; folder: string; name: string };

export interface PluginsPlan {
  steps: PluginStep[];
  problems: string[];
}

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
  // The CLI uninstalls a project or local install only from inside that project, and would edit
  // the project's own settings, which no backup holds: a person does that.
  for (const [id, installs] of state.claude.installed) {
    if (claude.has(id)) continue;
    const elsewhere = installs.filter((install) => install.scope !== "user");
    for (const { scope, folder } of elsewhere)
      problems.push(
        `Claude: plugin ${id} is installed for ${folder ?? "a project"} (${scope} scope); uninstall it there`,
      );
    if (elsewhere.length < installs.length)
      steps.push({ do: "claude-uninstall", id, keepData: state.claude.keyInData.has(id) });
  }
  for (const id of state.claude.enabled.keys()) {
    if (!claude.has(id) && !state.claude.installed.has(id)) steps.push({ do: "claude-forget", id });
  }
  const claudeMarkets = markets("claude");
  const claudeUsed = (name: string) =>
    [...state.claude.installed.keys()].some((id) => marketplaceOf(id) === name);
  for (const name of state.claude.marketplaces) {
    if (!claudeMarkets.has(name) && !claudeUsed(name))
      steps.push({ do: "claude-marketplace-remove", name });
  }
  // One only settings.json names is unknown to the CLI's remove: apply drops the entry itself.
  for (const name of state.claude.extraMarketplaces) {
    if (!claudeMarkets.has(name) && !claudeUsed(name) && !state.claude.marketplaces.has(name))
      steps.push({ do: "claude-marketplace-forget", name });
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
  if (agy.size > 0 && instances.length === 0)
    problems.push("Antigravity: T3 has no Antigravity instance to load its plugins");
  for (const name of agy) {
    const loads = (kind?: string) => kind === "folder" || kind === "link";
    if (!instances.every((f) => loads(f.plugins.get(name))))
      problems.push(`Antigravity: plugin ${name} isn't installed in T3's instance`);
    for (const { folder, off } of state.antigravity)
      if (off.has(name))
        problems.push(
          `Antigravity: ${join(dirname(folder), "config.json")} switches plugin ${name} off`,
        );
  }
  for (const name of global?.plugins.keys() ?? []) {
    if (agy.has(name)) continue;
    if (global?.protected?.has(name))
      problems.push(
        `Antigravity: plugin ${name} holds a protected key or secret; move it out before uninstalling ${name}`,
      );
    else steps.push({ do: "antigravity-uninstall", name });
  }
  for (const { folder, plugins, protected: protectedDirs } of instances) {
    for (const [name, kind] of plugins) {
      if (agy.has(name)) continue;
      if (kind === "folder") {
        if (protectedDirs?.has(name))
          problems.push(
            `Antigravity: ${join(folder, name)} holds a protected key or secret; move it out before removing it`,
          );
        else steps.push({ do: "antigravity-remove-dir", folder, name });
      } else if (!global?.plugins.has(name)) {
        if (protectedDirs?.has(name))
          problems.push(
            `Antigravity: ${join(folder, name)} holds a protected key or secret; move it out before removing it`,
          );
        else steps.push({ do: "antigravity-unlink", folder, name });
      }
    }
  }
  return { steps, problems };
}

export function describePluginStep(step: PluginStep): string {
  switch (step.do) {
    case "claude-uninstall":
      return `Claude: uninstall plugin ${step.id}${step.keepData ? ", keeping its data folder, which holds a key" : ""}`;
    case "claude-forget":
      return `Claude: drop ${step.id} from enabledPlugins`;
    case "claude-marketplace-remove":
      return `Claude: remove marketplace ${step.name}`;
    case "claude-marketplace-forget":
      return `Claude: drop marketplace ${step.name} from extraKnownMarketplaces`;
    case "codex-remove":
      return `Codex: remove plugin ${step.id}`;
    case "codex-marketplace-remove":
      return `Codex: remove marketplace ${step.name}`;
    case "antigravity-uninstall":
      return `Antigravity: uninstall plugin ${step.name}`;
    case "antigravity-unlink":
      return `Antigravity: remove the instance's link ${join(step.folder, step.name)}`;
    case "antigravity-remove-dir":
      return `Antigravity: remove the instance's plugin folder ${join(step.folder, step.name)}, which the inventory doesn't list`;
  }
}

async function editClaudeSettings(paths: PluginPaths, table: string, entry: string) {
  const text = await readConfig(paths.home, paths.claudeSettings);
  if (text === undefined) return;
  const settings = parseJson(paths.claudeSettings, text);
  const rows = isObject(settings[table]) ? { ...settings[table] } : {};
  delete rows[entry];
  await writeAtomically(
    paths.claudeSettings,
    `${JSON.stringify({ ...settings, [table]: rows }, null, 2)}\n`,
  );
}

export async function runPluginStep(paths: PluginPaths, step: PluginStep, env: NodeJS.ProcessEnv) {
  const cli = (command: string, args: string[]) => runCli(paths.home, env, command, args);
  switch (step.do) {
    case "claude-uninstall": {
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      const dataAt = dataFolder(paths.home, step.id);
      const keep =
        step.keepData || (await isProtectedTarget(secrets, dataAt)) ? ["--keep-data"] : [];
      return void (await cli("claude", [
        "plugin",
        "uninstall",
        step.id,
        "--scope",
        "user",
        ...keep,
      ]));
    }
    case "claude-forget":
      return editClaudeSettings(paths, "enabledPlugins", step.id);
    case "claude-marketplace-forget":
      return editClaudeSettings(paths, "extraKnownMarketplaces", step.name);
    case "claude-marketplace-remove":
      return void (await cli("claude", ["plugin", "marketplace", "remove", step.name]));
    case "codex-remove":
      return void (await cli("codex", ["plugin", "remove", step.id, "--json"]));
    case "codex-marketplace-remove":
      return void (await cli("codex", ["plugin", "marketplace", "remove", step.name]));
    case "antigravity-uninstall": {
      const instances = await antigravityInstances(paths.home);
      const secrets = await secretPaths(paths.home, instances);
      const globalFolder = paths.antigravity[0] ?? join(paths.home, ".gemini", "config", "plugins");
      const targets = [
        join(globalFolder, step.name),
        join(paths.home, ".gemini", "antigravity-cli", "plugin_data", step.name),
        ...instances.map((instance) => join(instance, "antigravity-acp", "plugin_data", step.name)),
      ];
      for (const target of targets) {
        if (await isProtectedTarget(secrets, target))
          throw new Error(
            `Antigravity plugin ${step.name} holds a key or token path, so it is not uninstalled`,
          );
      }
      return void (await cli("agy", ["plugin", "uninstall", step.name]));
    }
    case "antigravity-unlink": {
      const target = join(step.folder, step.name);
      const parentReal = await realpathOrMissing(step.folder);
      const resolved = parentReal ? join(parentReal, step.name) : undefined;
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      if (holdsProtectedPath(secrets, target, resolved))
        throw new Error(`${target} holds a key or token path, so it is not removed`);
      return rm(target, { force: true });
    }
    case "antigravity-remove-dir": {
      const target = join(step.folder, step.name);
      const secrets = await secretPaths(paths.home, await antigravityInstances(paths.home));
      if (await isProtectedTarget(secrets, target))
        throw new Error(`${target} holds a key or token path, so it is not removed`);
      return rm(target, { recursive: true, force: true });
    }
  }
}
