import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const DEFAULT_ROOT = resolve(import.meta.dirname, "..");
const STAMP_FILE = ".lcb-typegen-stamp";
const NEXT_CONFIGS = [
  "next.config.ts",
  "next.config.mts",
  "next.config.mjs",
  "next.config.js",
  "next.config.cjs",
] as const;
const ROUTE_ROOTS = ["src/app", "app", "src/pages", "pages"] as const;

export const TYPEGEN_FILES = [
  "routes.d.ts",
  "validator.ts",
  "cache-life.d.ts",
  "root-params.d.ts",
] as const;

export type TypegenResult = {
  target: string;
  ran: boolean;
  ok: boolean;
  output: string;
  seconds: number;
};

function readNextVersion(rootDir: string): string {
  const pkgPath = join(rootDir, "node_modules/next/package.json");
  if (!existsSync(pkgPath)) return "";
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "";
  } catch {
    return "";
  }
}

/**
 * Hashes everything `next typegen` depends on for an app: installed Next.js version,
 * next.config.* contents, route directory entries, and tsconfig/next-env presence.
 */
export function typegenStamp(target: string, rootDir = DEFAULT_ROOT): string {
  const appDir = resolve(rootDir, target);
  const configs: [string, string][] = [];
  for (const name of NEXT_CONFIGS) {
    const file = join(appDir, name);
    if (existsSync(file)) configs.push([name, readFileSync(file, "utf8")]);
  }
  const routes: [string, string[]][] = [];
  for (const sub of ROUTE_ROOTS) {
    const dir = join(appDir, sub);
    if (!existsSync(dir)) continue;
    const entries = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .map((entry) => entry.replaceAll("\\", "/"))
      .sort();
    routes.push([sub, entries]);
  }
  const payload = {
    v: 1,
    nextVersion: readNextVersion(rootDir),
    configs,
    routes,
    hasTsconfig: existsSync(join(appDir, "tsconfig.json")),
    hasNextEnv: existsSync(join(appDir, "next-env.d.ts")),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function hasGeneratedTypes(target: string, rootDir: string): boolean {
  const appDir = resolve(rootDir, target);
  // Stale dev route types from a stopped `next dev` must be removed by `next typegen`.
  if (existsSync(join(appDir, ".next/dev/types"))) return false;
  const typesDir = join(appDir, ".next/types");
  return TYPEGEN_FILES.every((name) => existsSync(join(typesDir, name)));
}

export function isTypegenFresh(target: string, rootDir = DEFAULT_ROOT): boolean {
  if (process.env.LCB_CHECK_FRESH === "1") return false;
  if (!hasGeneratedTypes(target, rootDir)) return false;
  const stampPath = join(resolve(rootDir, target), ".next/types", STAMP_FILE);
  if (!existsSync(stampPath)) return false;
  try {
    return readFileSync(stampPath, "utf8").trim() === typegenStamp(target, rootDir);
  } catch {
    return false;
  }
}

function writeStamp(target: string, stamp: string, rootDir: string): void {
  const stampPath = join(resolve(rootDir, target), ".next/types", STAMP_FILE);
  const tmp = `${stampPath}.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmp, `${stamp}\n`);
    renameSync(tmp, stampPath);
  } catch {
    rmSync(tmp, { force: true });
  }
}

function runNextTypegen(
  target: string,
  rootDir: string,
  env: Record<string, string | undefined>,
): Promise<TypegenResult> {
  const started = performance.now();
  const nextBin = join(rootDir, "node_modules/.bin/next");
  if (!existsSync(nextBin)) {
    return Promise.resolve({
      target,
      ran: true,
      ok: false,
      output: `${nextBin} is missing: run bun install --frozen-lockfile.`,
      seconds: 0,
    });
  }
  const args = target === "." ? ["typegen"] : ["typegen", target];
  return new Promise((resolvePromise) => {
    // With CI set, next typegen reports a missing package instead of installing one.
    const child = spawn(nextBin, args, {
      cwd: rootDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: { NODE_ENV: process.env.NODE_ENV, ...env, CI: "1" },
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk));
    const finish = (ok: boolean) => {
      const seconds = (performance.now() - started) / 1000;
      if (ok && hasGeneratedTypes(target, rootDir)) {
        // Recompute after running in case `next typegen` created next-env.d.ts or tsconfig.json.
        writeStamp(target, typegenStamp(target, rootDir), rootDir);
      } else if (!ok) {
        rmSync(join(resolve(rootDir, target), ".next/types", STAMP_FILE), { force: true });
      }
      resolvePromise({ target, ran: true, ok, output, seconds });
    };
    child.on("error", (error) => {
      output += String(error);
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

/**
 * Ensures `.next/types` is up to date for every target, skipping unchanged apps in < 5 ms
 * and regenerating stale apps in parallel.
 */
export async function ensureTypegen(
  targets: string[],
  options?: { force?: boolean; rootDir?: string; env?: Record<string, string | undefined> },
): Promise<TypegenResult[]> {
  const rootDir = options?.rootDir ?? DEFAULT_ROOT;
  const env = options?.env ?? process.env;
  const force = options?.force === true || env.LCB_CHECK_FRESH === "1";
  const unique = [...new Set(targets)];
  return Promise.all(
    unique.map((target) => {
      if (!force && isTypegenFresh(target, rootDir)) {
        return Promise.resolve({ target, ran: false, ok: true, output: "", seconds: 0 });
      }
      return runNextTypegen(target, rootDir, env);
    }),
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const targets = args.filter((arg) => arg !== "--force");
  if (targets.length === 0) {
    console.error("Usage: node tools/ensure-typegen.ts [--force] <target> [target...]");
    process.exit(1);
  }
  const results = await ensureTypegen(targets, { force });
  for (const result of results) {
    if (!result.ok) {
      if (result.output.trim()) console.error(result.output.trimEnd());
      process.exitCode = 1;
    }
  }
}
