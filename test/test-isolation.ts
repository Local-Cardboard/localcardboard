import { vi } from "vitest";

// Captures process and global state around a test file so a shared Vitest worker fails
// the leaking file itself instead of relying on shuffled order to hit a later file
// (decision 93).

const WATCHED_OBJECTS = [
  {
    name: "globalThis",
    target: () => globalThis as Record<string, unknown>,
    keys: ["fetch", "Date", "setTimeout", "setInterval"],
  },
  {
    name: "console",
    target: () => console as unknown as Record<string, unknown>,
    keys: ["log", "warn", "error", "info"],
  },
  { name: "process", target: () => process as unknown as Record<string, unknown>, keys: ["exit"] },
  {
    name: "process.stdout",
    target: () => process.stdout as unknown as Record<string, unknown>,
    keys: ["write"],
  },
  {
    name: "process.stderr",
    target: () => process.stderr as unknown as Record<string, unknown>,
    keys: ["write"],
  },
] as const;

export interface EnvironmentSnapshot {
  env: Map<string, string | undefined>;
  argv: string[];
  cwd: string;
  exitCode: string | number | null | undefined;
  globalKeys: Set<string>;
  watched: Map<string, unknown>;
  fakeTimers: boolean;
}

// tslib's CommonJS build puts each helper it exports on globalThis too. Node loads that
// build for cmdk (through react-remove-scroll), so drawing the command component adds them.
const TSLIB_HELPERS = [
  "__extends",
  "__assign",
  "__rest",
  "__decorate",
  "__param",
  "__esDecorate",
  "__runInitializers",
  "__propKey",
  "__setFunctionName",
  "__metadata",
  "__awaiter",
  "__generator",
  "__exportStar",
  "__createBinding",
  "__values",
  "__read",
  "__spread",
  "__spreadArrays",
  "__spreadArray",
  "__await",
  "__asyncGenerator",
  "__asyncDelegator",
  "__asyncValues",
  "__makeTemplateObject",
  "__importStar",
  "__importDefault",
  "__classPrivateFieldGet",
  "__classPrivateFieldSet",
  "__classPrivateFieldIn",
  "__addDisposableResource",
  "__disposeResources",
  "__rewriteRelativeImportExtension",
];

// Singletons that dependencies install once on globalThis when first imported.
const LIBRARY_GLOBALS = new Set(["__zod_globalConfig", "__zod_globalRegistry", ...TSLIB_HELPERS]);

const ownGlobalKeys = () =>
  new Set(Object.getOwnPropertyNames(globalThis).filter((key) => !LIBRARY_GLOBALS.has(key)));

export function captureEnvironment(): EnvironmentSnapshot {
  const watched = new Map<string, unknown>();
  for (const group of WATCHED_OBJECTS) {
    const object = group.target();
    for (const key of group.keys) {
      watched.set(`${group.name}.${key}`, object[key]);
    }
  }
  return {
    env: new Map(Object.entries(process.env)),
    argv: [...process.argv],
    cwd: process.cwd(),
    exitCode: process.exitCode,
    globalKeys: ownGlobalKeys(),
    watched,
    fakeTimers: vi.isFakeTimers(),
  };
}

export function findEnvironmentLeaks(
  before: EnvironmentSnapshot,
  after: EnvironmentSnapshot = captureEnvironment(),
): string[] {
  const leaks: string[] = [];

  for (const [key, value] of after.env) {
    if (!before.env.has(key)) leaks.push(`process.env.${key} was added`);
    else if (before.env.get(key) !== value) leaks.push(`process.env.${key} was changed`);
  }
  for (const key of before.env.keys()) {
    if (!after.env.has(key)) leaks.push(`process.env.${key} was deleted`);
  }

  const argvChanged =
    before.argv.length !== after.argv.length ||
    before.argv.some((arg, index) => after.argv[index] !== arg);
  if (argvChanged) leaks.push("process.argv was changed");

  if (before.cwd !== after.cwd) {
    leaks.push(`process.cwd() changed from ${before.cwd} to ${after.cwd}`);
  }

  if (before.exitCode !== after.exitCode) {
    leaks.push(
      `process.exitCode changed from ${String(before.exitCode)} to ${String(after.exitCode)}`,
    );
  }

  for (const key of after.globalKeys) {
    if (!before.globalKeys.has(key)) leaks.push(`globalThis.${key} was added`);
  }
  for (const key of before.globalKeys) {
    if (!after.globalKeys.has(key)) leaks.push(`globalThis.${key} was deleted`);
  }

  for (const [name, previous] of before.watched) {
    if (after.watched.get(name) !== previous) {
      leaks.push(`${name} was left replaced or spied on`);
    }
  }

  if (!before.fakeTimers && after.fakeTimers) {
    leaks.push("fake timers were left enabled");
  }

  return leaks;
}
