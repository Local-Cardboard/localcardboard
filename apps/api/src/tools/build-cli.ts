import { execFile } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { parseArgs, promisify } from "node:util";

const API_ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_OUT_DIR = join(API_ROOT, "dist");
const ENTRYPOINT_PATTERN = /^src\/([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)\.ts$/;
const execFileAsync = promisify(execFile);

export const CLI_ENTRYPOINTS = [
  "src/db/publish-search.ts",
  "src/db/migrate.ts",
  "src/tools/check-stock.ts",
  "src/tools/send-stock-alerts.ts",
  "src/tools/searchd-snapshot.ts",
  "src/tools/places-index.ts",
  "src/tools/watchdog.ts",
  "src/tools/notify-unit-failure.ts",
  "src/imports/stock.ts",
  "src/imports/nightly.ts",
] as const;

/** @internal Exported for tests. */
export interface BuiltBundle {
  readonly entry: string;
  readonly outFile: string;
  readonly bytes: number;
}

/** @internal Exported for tests. */
export interface BuildCliResult {
  readonly bundles: readonly BuiltBundle[];
  readonly totalBytes: number;
  readonly durationMs: number;
}

/** @internal Exported for tests. */
export interface BuildCliOptions {
  readonly apiRoot?: string;
  readonly outDir?: string;
  readonly entrypoints?: readonly string[];
  readonly bunBin?: string;
}

interface BunBuildOutput {
  readonly size: number;
}

interface BunBuildResult {
  readonly success: boolean;
  readonly outputs: readonly BunBuildOutput[];
  readonly logs: readonly { readonly message?: string }[];
}

interface BunRuntime {
  build(options: {
    entrypoints: string[];
    outdir: string;
    naming: string;
    target: "node";
    format: "esm";
    minify: boolean;
  }): Promise<BunBuildResult>;
}

function getBunRuntime(): BunRuntime | undefined {
  if (!("Bun" in globalThis)) return undefined;
  const candidate = (globalThis as { Bun?: unknown }).Bun;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "build" in candidate &&
    typeof candidate.build === "function"
  ) {
    return candidate as BunRuntime;
  }
  return undefined;
}

function resolveBunBinary(override?: string): string {
  if (override) return override;
  if (process.env.BUN_BIN) return process.env.BUN_BIN;
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = join(dir, "bun");
    if (existsSync(candidate)) return candidate;
  }
  const homeBun = join(homedir(), ".bun/bin/bun");
  if (existsSync(homeBun)) return homeBun;
  return "bun";
}

function formatError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Maps `src/<dir>/<name>.ts` to `<outDir>/<dir>/<name>.mjs`, preserving exact
 * 2-level depth below `apps/api/` so `import.meta.dirname` relative paths
 * (`../../searchd/target`, `../../data/shops.json`) resolve identically.
 *
 * @internal Exported for tests.
 */
export function bundlePathFor(entry: string, outDir = DEFAULT_OUT_DIR): string {
  const match = ENTRYPOINT_PATTERN.exec(entry);
  if (!match) {
    throw new Error(`CLI entrypoint must match src/<dir>/<name>.ts, got: ${entry}`);
  }
  const [, dir, name] = match;
  const resolvedOutDir = resolve(outDir);
  const resolvedBundle = resolve(resolvedOutDir, dir!, `${name!}.mjs`);
  if (!resolvedBundle.startsWith(`${resolvedOutDir}${sep}`)) {
    throw new Error(`CLI bundle path escapes output directory: ${entry}`);
  }
  return join(outDir, dir!, `${name!}.mjs`);
}

async function buildSingleEntry(
  entry: string,
  apiRoot: string,
  outDir: string,
  bunRuntime: BunRuntime | undefined,
  bunBin: string,
): Promise<BuiltBundle> {
  const inFile = resolve(apiRoot, entry);
  const outFile = bundlePathFor(entry, outDir);
  mkdirSync(dirname(outFile), { recursive: true });

  // Build each entrypoint in isolation (never combined into one multi-entry
  // `bun build`): when one CLI imports another (e.g. publish-search imports
  // searchd-snapshot), single-entry bundling folds non-entry `import.meta.main`
  // blocks to false while keeping the target entrypoint's main guard active.
  if (bunRuntime) {
    const result = await bunRuntime.build({
      entrypoints: [inFile],
      outdir: dirname(outFile),
      naming: basename(outFile),
      target: "node",
      format: "esm",
      minify: true,
    });
    if (!result.success) {
      const messages = result.logs.map((log) => log.message ?? String(log));
      const detail = messages.join("\n");
      throw new Error(`bun build failed for ${entry}${detail ? `:\n${detail}` : ""}`);
    }
  } else {
    await execFileAsync(
      bunBin,
      ["build", inFile, "--target=node", "--format=esm", "--minify", "--outfile", outFile],
      { cwd: apiRoot },
    );
  }

  return { entry, outFile, bytes: statSync(outFile).size };
}

/** @internal Exported for tests. */
export async function buildCliBundles(options: BuildCliOptions = {}): Promise<BuildCliResult> {
  const apiRoot = resolve(options.apiRoot ?? API_ROOT);
  const outDir = resolve(options.outDir ?? join(apiRoot, "dist"));
  const entrypoints = options.entrypoints ?? CLI_ENTRYPOINTS;
  if (entrypoints.length === 0) {
    throw new Error("no CLI entrypoints specified");
  }

  // Validate paths and existence upfront before launching parallel builds.
  const missing: string[] = [];
  for (const entry of entrypoints) {
    bundlePathFor(entry, outDir);
    if (!existsSync(resolve(apiRoot, entry))) missing.push(entry);
  }
  if (missing.length > 0) {
    const list = missing.join(", ");
    throw new Error(`missing CLI entrypoint(s): ${list}`);
  }

  const bunRuntime = getBunRuntime();
  const bunBin = bunRuntime ? "bun" : resolveBunBinary(options.bunBin);

  const startedAt = performance.now();
  const bundles = await Promise.all(
    entrypoints.map((entry) => buildSingleEntry(entry, apiRoot, outDir, bunRuntime, bunBin)),
  );
  const durationMs = performance.now() - startedAt;
  const totalBytes = bundles.reduce((sum, bundle) => sum + bundle.bytes, 0);

  return { bundles, totalBytes, durationMs };
}

/** @internal Exported for tests. */
export async function runBuildCli(argv: readonly string[]): Promise<void> {
  try {
    const {
      values: { only, outdir },
    } = parseArgs({
      args: [...argv],
      options: {
        only: { type: "string", multiple: true },
        outdir: { type: "string" },
      },
    });
    const entrypoints = only && only.length > 0 ? only : CLI_ENTRYPOINTS;
    const result = await buildCliBundles({
      entrypoints,
      outDir: outdir,
    });
    const count = result.bundles.length;
    const label = count === 1 ? "bundle" : "bundles";
    const totalKb = (result.totalBytes / 1024).toFixed(1);
    const elapsedMs = Math.round(result.durationMs);
    console.log(`build-cli: built ${count} ${label} (${totalKb} KB) in ${elapsedMs}ms`);
  } catch (error) {
    console.error(`build-cli: ${formatError(error)}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await runBuildCli(process.argv.slice(2));
}
