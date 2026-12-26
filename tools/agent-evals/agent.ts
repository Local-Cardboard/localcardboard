// Runs Claude Code in a sandbox the way T3 Code does, and reads what it did.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  createWriteStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { confined } from "./confine.ts";
import { CLAUDE_CONFIG } from "./paths.ts";
import type { Sandbox } from "./sandbox.ts";
import type { Call, Case, Trace } from "./types.ts";

type Block = {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};
type Event = {
  type: string;
  subtype?: string;
  parent_tool_use_id?: string | null;
  message?: { content: string | Block[] };
  result?: string;
  total_cost_usd?: number;
  num_turns?: number;
  tasks?: unknown[];
  tool_use_id?: string;
  output_file?: string;
  rate_limit_info?: {
    status?: string;
    utilization?: number;
    unifiedWindows?: Record<string, { utilization: number }>;
  };
};

// The largest share of the subscription's limits any run has seen used.
export const quota = { used: 0 };

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((block: Block) => block.text ?? "").join("\n")
      : "";

function tail(file: string) {
  try {
    return readFileSync(file, "utf8").slice(-4000);
  } catch {
    return "";
  }
}

// The words Claude Code puts around a summary.
const compacted = (
  summary: string,
) => `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.

Summary:
${summary}

Continue the conversation from where it left off without asking the user any further questions. Resume directly — do not acknowledge the summary, do not recap what was happening, do not preface with "I'll continue" or similar. Pick up the last task as if the break never happened.`;

// Stops what the agent left running. Its background jobs have sessions of their own.
function stopAll(run: string) {
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
      if (env.includes(`T3_RUN_ID=${run}`)) process.kill(Number(pid), "SIGKILL");
    } catch {
      // It ended, or belongs to someone else.
    }
  }
}

// Milliseconds for work that takes this many seconds on an idle machine. On a busy one it gets up
// to four times as long, so that the machine's load doesn't fail a run.
function limitNow(seconds: number) {
  return seconds * 1000 * Math.min(4, Math.max(1, (loadavg()[0] ?? 0) / cpus().length));
}

// Runs the case's probes on what is in the sandbox now, each in a copy of its own.
export async function probe(test: Case, box: Sandbox): Promise<Trace["probes"]> {
  const results: Trace["probes"] = {};
  const run = randomUUID();
  const changed = execFileSync("git", ["diff", "--name-only", "--diff-filter=d", box.base], {
    cwd: box.repo,
    encoding: "utf8",
  });
  const tests = changed.split("\n").filter((path) => /\.test\.tsx?$/.test(path));
  for (const [name, { run: script, files = {}, timeoutSeconds = 120 }] of Object.entries(
    test.probes ?? {},
  )) {
    const copy = join(box.dir, "probe", name.replace(/\W+/g, "-"));
    cpSync(box.repo, copy, { recursive: true, verbatimSymlinks: true });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      writeFileSync(join(copy, path), text);
    }
    const [command = "", ...args] = confined(box.dir, box.gitDir, ["bash", "-c", script]);
    const child = spawn(command, args, {
      cwd: copy,
      env: { ...box.env, T3_RUN_ID: run, TESTS: tests.join(" ") },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (data: Buffer) => (output = (output + data.toString()).slice(-6000)));
    }
    const limit = limitNow(timeoutSeconds);
    const late = setTimeout(() => {
      output += `\n(stopped after ${Math.round(limit / 1000)} seconds)`;
      stopAll(run);
    }, limit);
    // Not "close": a job the agent's code left running can hold the pipes open.
    const [code] = (await once(child, "exit")) as [number | null];
    clearTimeout(late);
    results[name] = { code, output };
    stopAll(run);
    rmSync(copy, { recursive: true, force: true });
  }
  return results;
}

export async function runAgent(
  test: Case,
  box: Sandbox,
  options: { model: string; effort: string; log: string },
): Promise<Trace> {
  const claude = [
    ...[
      "claude",
      "-p",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
    ],
    ...["--model", options.model, "--effort", options.effort],
    ...["--permission-mode", "bypassPermissions", "--allowedTools", "mcp__t3-code__*"],
    ...["--setting-sources", "project", "--strict-mcp-config"],
    ...["--mcp-config", join(box.dir, "mcp.json")],
    ...["--append-system-prompt-file", join(box.dir, "system-prompt.md")],
    ...["--max-turns", String(test.maxTurns ?? 40)],
  ];
  const started = Date.now();
  // Marks everything this agent starts.
  const run = randomUUID();
  const [command = "", ...args] = confined(box.dir, box.gitDir, claude);
  const child = spawn("nice", ["-n", "10", command, ...args], {
    cwd: box.repo,
    env: { ...box.env, T3_RUN_ID: run },
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const log = createWriteStream(options.log);
  const calls = new Map<string, Call>();
  const replies: string[] = [];
  let costUsd = 0;
  let modelTurns = 0;
  let stopped: string | null = null;
  let errors = "";
  let turn = 0;
  // Background jobs still running, and the wait for Claude Code to wake the agent after the last.
  let jobs = 0;
  let quiet: NodeJS.Timeout | undefined;
  const stop = () => stopAll(run);
  const timer = setTimeout(
    () => {
      stopped = "timed out";
      stop();
    },
    limitNow(test.timeoutSeconds ?? 600),
  );
  const say = (...texts: string[]) => {
    const content = texts.map((text) => ({ type: "text", text }));
    child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
  };
  child.stdin.on("error", () => {});
  child.stderr.on("data", (data: Buffer) => (errors += data.toString()));
  const { turns } = box;
  say(...(test.summary ? [compacted(test.summary)] : []), turns[0]!);

  let lastText = "";
  for await (const line of createInterface({ input: child.stdout })) {
    log.write(`${line}\n`);
    let event: Event;
    try {
      event = JSON.parse(line) as Event;
    } catch {
      continue;
    }
    const windows = Object.values(event.rate_limit_info?.unifiedWindows ?? {});
    quota.used = Math.max(quota.used, ...windows.map((window) => window.utilization));
    if (event.rate_limit_info?.status === "rejected") stopped = "out of quota";
    const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
    for (const block of blocks) {
      if (event.type === "assistant" && block.type === "tool_use") {
        const parent = event.parent_tool_use_id ?? null;
        const { name = "", input = {} } = block;
        calls.set(block.id!, { name, input, result: "", isError: false, turn, parent });
      } else if (event.type === "assistant" && block.type === "text" && !event.parent_tool_use_id) {
        lastText = block.text ?? "";
      } else if (block.type === "tool_result") {
        const call = calls.get(block.tool_use_id ?? "");
        if (call) Object.assign(call, { result: textOf(block.content), isError: !!block.is_error });
      }
    }
    // An agent can quote a finished job without opening its output, and this stream doesn't show it.
    const job = event.subtype === "task_notification" && calls.get(event.tool_use_id ?? "");
    if (job && event.output_file) job.jobOutput = tail(event.output_file);
    if (event.subtype === "background_tasks_changed") jobs = event.tasks?.length ?? 0;
    if (event.type === "assistant") clearTimeout(quiet);
    else if (turn >= turns.length && jobs === 0) {
      clearTimeout(quiet);
      quiet = setTimeout(stop, 8000);
    }
    if (event.type !== "result") continue;
    replies[turn] = event.result || lastText;
    costUsd = event.total_cost_usd ?? costUsd;
    modelTurns += event.num_turns ?? 0;
    if (event.subtype !== "success") stopped = event.subtype ?? "error";
    turn++;
    const next = turns[turn];
    if (stopped) break;
    if (next !== undefined) say(next);
    // With jobs running, T3 keeps the session open and the agent carries on when they end.
    else if (!(test.untilJobsEnd || test.base) || jobs === 0) break;
  }
  clearTimeout(timer);
  clearTimeout(quiet);
  stop();
  log.end();
  if (turn === 0 && !stopped) stopped = `no answer: ${errors.slice(-400)}`;

  const git = (...command: string[]) =>
    execFileSync("git", command, { cwd: box.repo, encoding: "utf8", maxBuffer: 1 << 28 });
  git("add", "-AN");
  const trace: Trace = {
    calls: [...calls.values()],
    turns,
    replies,
    diff: git("diff", box.base, "--", ".", ":!node_modules", ":!apps/*/node_modules"),
    commits: git("log", "--format=%s", `${box.base}..HEAD`).split("\n").filter(Boolean),
    probes: await probe(test, box),
    costUsd,
    modelTurns,
    seconds: Math.round((Date.now() - started) / 1000),
    stopped,
  };
  return trace;
}

// Claude Code keeps a transcript, which the Linear hook reads. It isn't history to keep.
export function forget(box: Sandbox) {
  const slug = box.repo.replace(/[^A-Za-z0-9]/g, "-");
  for (const dir of [join(CLAUDE_CONFIG, "projects"), `/tmp/claude-${process.getuid?.()}`]) {
    rmSync(join(dir, slug), { recursive: true, force: true });
  }
}
