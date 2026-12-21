import { execFile, execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type Seed = { path: string; code: string };
export type Finding = { rule: string; message: string };

type Level = "off" | "warn" | "error" | "allow" | "deny";
type Setting = Level | [Level, ...unknown[]];
export type Rules = Record<string, Setting>;
export type LintConfig = {
  rules: Rules;
  overrides: { files: string[]; excludeFiles?: string[]; rules?: Rules }[];
};

// What Oxlint loads to lint a file: the config, the local rules it names, and the
// package.json that makes both ES modules.
const CONFIG_FILES = ["oxlint.config.ts", "tools/lint/oxlint-local-rules.mjs", "package.json"];

// The compiler options the type-aware rules read, as the repository's tsconfig files set
// them.
const TSCONFIG = {
  compilerOptions: {
    target: "ES2023",
    lib: ["dom", "dom.iterable", "es2023"],
    types: ["node"],
    module: "esnext",
    moduleResolution: "bundler",
    jsx: "react-jsx",
    strict: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    paths: { "@/*": ["./apps/api/src/*"] },
  },
  include: ["**/*.ts", "**/*.tsx", "**/*.mts"],
  exclude: ["node_modules"],
};

// What a finding that comes from no rule is filed under: a file Oxlint can't parse, or a
// suppression comment that suppresses nothing.
export const NO_RULE = "(no rule)";

// "typescript-eslint(no-floating-promises)" as the config names it:
// typescript/no-floating-promises.
function ruleName(code: string | undefined): string {
  const named = /^(.+?)\((.+)\)$/.exec(code ?? "");
  if (!named) return code ?? NO_RULE;
  const [, plugin = "", rule = ""] = named;
  if (plugin === "eslint") return rule;
  return `${plugin.replace(/^eslint-plugin-/, "").replace(/^typescript-eslint$/, "typescript")}/${rule}`;
}

function oxlint(root: string): string {
  return join(root, "node_modules/.bin/oxlint");
}

// Set for a run that reports the rules on trial too (CANDIDATES in oxlint.config.ts).
export const ON_TRIAL = { LINT_CANDIDATES: "1" };
const BLOCKING = { LINT_CANDIDATES: "" };

// The config Oxlint resolves oxlint.config.ts to.
export function resolvedConfig(root: string, mode = BLOCKING): LintConfig {
  const printed = execFileSync(oxlint(root), ["--print-config"], {
    cwd: root,
    env: { ...process.env, ...mode },
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  return JSON.parse(printed) as LintConfig;
}

async function lintTree(
  root: string,
  tree: string,
  paths: string[],
  mode: Record<string, string>,
): Promise<Finding[][]> {
  for (const file of CONFIG_FILES) {
    await mkdir(dirname(join(tree, file)), { recursive: true });
    await copyFile(join(root, file), join(tree, file));
  }
  await symlink(join(root, "node_modules"), join(tree, "node_modules"));
  await writeFile(join(tree, "tsconfig.json"), JSON.stringify(TSCONFIG));
  const args = ["--type-aware", "-f", "json", ...paths];
  const env = {
    ...process.env,
    ...mode,
    OXLINT_TSGOLINT_PATH: join(root, "node_modules/.bin/tsrs-lint"),
  };
  // Oxlint exits 1 when it reports an error, and still prints its findings.
  const { stdout } = await exec(oxlint(root), args, { cwd: tree, env, maxBuffer: 1 << 26 }).catch(
    (error: { stdout?: string }) => {
      if (typeof error.stdout === "string" && error.stdout.startsWith("{")) {
        return { stdout: error.stdout };
      }
      throw error;
    },
  );
  const { diagnostics } = JSON.parse(stdout) as {
    diagnostics: { code?: string; message: string; filename: string }[];
  };
  return paths.map((path) =>
    diagnostics
      .filter((found) => found.filename === path)
      .map((found) => ({ rule: ruleName(found.code), message: found.message })),
  );
}

// What Oxlint reports for each seed, linted as that file of the repository with the
// repository's own config. The seeds go to a folder outside the checkout; seeds that share
// a path go to separate copies of it.
export async function lintSeeds(
  root: string,
  seeds: Seed[],
  mode = BLOCKING,
): Promise<Finding[][]> {
  const folder = await mkdtemp(join(tmpdir(), "lcb-lint-seeds-"));
  try {
    const trees: number[][] = [];
    const taken = new Map<string, number>();
    for (const [index, seed] of seeds.entries()) {
      const tree = taken.get(seed.path) ?? 0;
      taken.set(seed.path, tree + 1);
      (trees[tree] ??= []).push(index);
      const file = join(folder, String(tree), seed.path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, seed.code);
    }
    const findings: Finding[][] = [];
    await Promise.all(
      trees.map(async (indexes, tree) => {
        const paths = indexes.map((index) => seeds[index]?.path ?? "");
        const found = await lintTree(root, join(folder, String(tree)), paths, mode);
        for (const [at, index] of indexes.entries()) findings[index] = found[at] ?? [];
      }),
    );
    return findings;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
