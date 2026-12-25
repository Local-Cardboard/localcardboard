import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { readCheckContext, writeReceipt } from "./check-cache.ts";
import { ensureTypegen } from "./ensure-typegen.ts";

type TypecheckScope = "api" | "web";
type Task = { name: string; command: string; args: string[] };
type TaskResult = { task: Task; ok: boolean; output: string };

const ROOT = resolve(import.meta.dirname, "..");

function runTask(task: Task): Promise<TaskResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(task.command, task.args, {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk));
    const finish = (ok: boolean) => resolvePromise({ task, ok, output });
    child.on("error", (error) => {
      output += String(error);
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

function parseArgs(argv: string[]): { scope: TypecheckScope; force: boolean } {
  let scope: TypecheckScope | undefined;
  let force = false;
  for (const arg of argv) {
    if (arg === "--force" || arg === "--fresh" || arg === "--no-cache") force = true;
    else if (arg === "api" || arg === "web") scope = arg;
    else {
      console.error(
        `run-typecheck: unknown argument "${arg}". Usage: node tools/run-typecheck.ts <api|web> [--force]`,
      );
      process.exit(1);
    }
  }
  if (!scope) {
    console.error("Usage: node tools/run-typecheck.ts <api|web> [--force]");
    process.exit(1);
  }
  return { scope, force };
}

const { scope, force } = parseArgs(process.argv.slice(2));
const target = scope === "api" ? "apps/api" : "apps/web";

const typegenResults = await ensureTypegen([target], { force, rootDir: ROOT });
const failedTypegen = typegenResults.filter((result) => !result.ok);
if (failedTypegen.length > 0) {
  for (const result of failedTypegen) {
    if (result.output.trim()) console.error(result.output.trimEnd());
  }
  process.exit(1);
}

const tasks: Task[] =
  scope === "api"
    ? [
        {
          name: "typecheck apps/api",
          command: "bun",
          args: ["check", "--no-script", "--project", "apps/api"],
        },
        { name: "typecheck", command: "bun", args: ["check", "--no-script"] },
      ]
    : [
        {
          name: "typecheck apps/web",
          command: "bun",
          args: ["check", "--no-script", "--project", "apps/web"],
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

const ctx = readCheckContext(ROOT, { noCache: force });
if (ctx) writeReceipt(ctx, `typecheck:${scope}`);
