// Runs an agent's or vendor's CLI against one home folder, so the same step works on the real
// home and on a sandbox copy. Output stays in memory; only a failing command's tail is shown.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { runCommand } from "../host-files";

type Json = Record<string, unknown>;

/**
 * Talks JSON-RPC, one message per line, to a server it starts (Codex's app-server, agy's ACP
 * server), then stops it. ACP wants `"jsonrpc": "2.0"` on each message; Codex's leaves it out.
 */
export async function overRpc<T>(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; jsonrpc?: true; seconds: number },
  talk: (
    call: (method: string, params?: unknown) => Promise<Json>,
    notify: (method: string) => void,
  ) => Promise<T>,
): Promise<T> {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const waiting = new Map<number, { resolve: (reply: Json) => void; reject: (e: Error) => void }>();
  const stop = (error: Error) => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  child.on("error", stop);
  // close, not exit: a reply printed just before exiting is still read.
  child.on("close", (code) =>
    stop(new Error(`${command} ${args.join(" ")} exited ${code} mid-call`)),
  );
  // A server that already left shows as that close, not as a write error.
  child.stdin.on("error", () => {});
  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      let message: Json;
      try {
        message = JSON.parse(line) as Json;
      } catch {
        continue;
      }
      if (typeof message.id === "number") waiting.get(message.id)?.resolve(message);
    }
  });
  const frame = (message: Json) =>
    `${JSON.stringify(options.jsonrpc ? { jsonrpc: "2.0", ...message } : message)}\n`;
  let next = 1;
  const call = (method: string, params?: unknown) =>
    new Promise<Json>((resolve, reject) => {
      const id = next++;
      const timer = setTimeout(
        () => reject(new Error(`${command}: no reply to ${method}`)),
        options.seconds * 1000,
      );
      waiting.set(id, {
        resolve: (reply) => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(reply);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(frame({ method, ...(params ? { params } : {}), id }));
    });
  const notify = (method: string) => void child.stdin.write(frame({ method }));
  try {
    return await talk(call, notify);
  } finally {
    // Wait for it to go, so a caller can remove the folder it wrote in.
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "close");
      child.kill();
      const hard = setTimeout(() => child.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(hard);
    }
  }
}

/** The skills CLI moves its lock with XDG_STATE_HOME, Claude moves its files with CLAUDE_CONFIG_DIR, Codex with CODEX_HOME. */
export function cliEnv(home: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { XDG_STATE_HOME: _state, CLAUDE_CONFIG_DIR: _claude, CODEX_HOME: _codex, ...rest } = env;
  return { ...rest, HOME: home, DISABLE_TELEMETRY: "1", DO_NOT_TRACK: "1" };
}

export async function runCli(
  home: string,
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
  cwd = home,
): Promise<string> {
  const ran = await runCommand(command, args, { cwd, env: cliEnv(home, env), seconds: 300 });
  if (ran.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} exited ${ran.status}: ${(ran.stderr || ran.stdout).slice(-2000)}`,
    );
  }
  return ran.stdout;
}
