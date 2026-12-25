import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { knipCacheArgs, readCheckContext, writeReceipt } from "./check-cache.ts";
import { ensureTypegen } from "./ensure-typegen.ts";

type LintScope = "api" | "web";
type Task = { name: string; command: string; args: string[]; env?: NodeJS.ProcessEnv };
type TaskResult = { task: Task; ok: boolean; output: string; seconds: number };

const ROOT = resolve(import.meta.dirname, "..");

function bin(name: string): string {
  const path = join(ROOT, "node_modules/.bin", name);
  if (!existsSync(path)) {
    console.error(`run-lint: ${path} is missing. Run bun install --frozen-lockfile`);
    process.exit(1);
  }
  return path;
}

function runTask(task: Task): Promise<TaskResult> {
  const started = performance.now();
  return new Promise((resolvePromise) => {
    const child = spawn(task.command, task.args, {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: task.env ? { ...process.env, ...task.env } : process.env,
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk));
    const finish = (ok: boolean) =>
      resolvePromise({ task, ok, output, seconds: (performance.now() - started) / 1000 });
    child.on("error", (error) => {
      output += String(error);
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

function parseArgs(argv: string[]): { scope: LintScope; noCache: boolean } {
  let scope: LintScope | undefined;
  let noCache = false;
  for (const arg of argv) {
    if (arg === "--no-cache" || arg === "--fresh") noCache = true;
    else if (arg === "api" || arg === "web") scope = arg;
    else {
      console.error(
        `run-lint: unknown argument "${arg}". Usage: node tools/run-lint.ts <api|web> [--no-cache]`,
      );
      process.exit(1);
    }
  }
  if (!scope) {
    console.error("Usage: node tools/run-lint.ts <api|web> [--no-cache]");
    process.exit(1);
  }
  return { scope, noCache };
}

const { scope, noCache } = parseArgs(process.argv.slice(2));
const target = scope === "api" ? "apps/api" : "apps/web";

const typegenResults = await ensureTypegen([target], { force: noCache, rootDir: ROOT });
const failedTypegen = typegenResults.filter((result) => !result.ok);
if (failedTypegen.length > 0) {
  for (const result of failedTypegen) {
    if (result.output.trim()) console.error(result.output.trimEnd());
  }
  process.exit(1);
}

const workspace = scope === "api" ? "!apps/web" : "apps/web";
const knipDevCache = knipCacheArgs(scope, "dev", noCache);
const knipProdCache = knipCacheArgs(scope, "prod", noCache);

const tasks: Task[] =
  scope === "api"
    ? [
        {
          name: "oxlint",
          command: bin("oxlint"),
          args: ["--type-aware", "--max-warnings", "0", "--ignore-pattern", "apps/web"],
        },
        {
          name: "oxfmt",
          command: bin("oxfmt"),
          args: ["--check", ".", "!apps/web/**"],
        },
        {
          name: "knip",
          command: bin("knip"),
          args: ["--no-progress", "--workspace", workspace, ...knipDevCache],
        },
        {
          name: "knip:production",
          command: bin("knip"),
          args: ["--production", "--no-progress", "--workspace", workspace, ...knipProdCache],
        },
      ]
    : [
        {
          name: "oxlint",
          command: bin("oxlint"),
          args: ["--type-aware", "--max-warnings", "0", "apps/web"],
        },
        {
          name: "ds-validate",
          command: process.execPath,
          args: [join(ROOT, "apps/web/scripts/ds-validate.ts")],
        },
        {
          name: "oxfmt",
          command: bin("oxfmt"),
          args: ["--check", "apps/web"],
        },
        {
          name: "knip",
          command: bin("knip"),
          args: ["--no-progress", "--workspace", workspace, ...knipDevCache],
        },
        {
          name: "knip:production",
          command: bin("knip"),
          args: ["--production", "--no-progress", "--workspace", workspace, ...knipProdCache],
        },
      ];

const results = await Promise.all(tasks.map(runTask));
const failed = results.filter((result) => !result.ok);
if (failed.length > 0) {
  for (const { task, output } of failed) {
    console.error(`FAIL ${task.name}`);
    if (output.trim()) console.error(output.trimEnd());
  }
  process.exit(1);
}

const ctx = readCheckContext(ROOT, { noCache });
if (ctx) writeReceipt(ctx, `lint:${scope}`);
