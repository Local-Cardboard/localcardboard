#!/usr/bin/env node
// The shell guard (decision 147): an agent's hook runs it before a shell call, with the
// call as JSON on stdin, and it answers in the agent's dialect (guard-dialects.mjs).
// Claude's hook (.claude/settings.json) runs the checkout's copy; Codex's and
// Antigravity's run the copy guard:install installed, once it has registered them.
//   node agent-guard.mjs --dialect=claude|codex|antigravity
// Each rule (guard-rules.mjs) is enforced, shadowed (recorded, never stopped) or off, as
// mode.json in the guard's folder says; with no mode.json, only K1 is enforced. A call
// the guard can't read, its own failure and a stdin still open after 1.5 s count as
// rule P0. Once guard:install has made the folder, each call leaves a heartbeat for its
// dialect and a line in decisions.jsonl, both readable by this account only: the
// command's SHA-256, never its text, and for a call a rule caught, its shape, with quoted
// text, heredoc bodies, here-strings, =values and token-shaped runs left out.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { answer, DIALECTS, parseCall } from "./guard-dialects.mjs";
import { checkCommand, RULES } from "./guard-rules.mjs";

/** The mode with no mode.json: today's kill ban enforced, every other rule recorded. */
export const DEFAULT_MODE = { default: "shadow", rules: { K1: "enforce" } };
const MODES = ["enforce", "shadow", "off"];
const WATCHDOG_MS = 1500;
const MOST_LOG_BYTES = 5 * 1024 * 1024;

/** The guard's folder: its releases, mode.json, heartbeats and decisions. */
export function guardHome(env = process.env) {
  return env.LCB_AGENT_GUARD_HOME || join(homedir(), ".local/share/lcb-agent-guard");
}

/**
 * The guard's mode from `folder`/mode.json, or DEFAULT_MODE with none. A mode.json that
 * can't be read or isn't a mode enforces every rule, and says why in `error`.
 */
export function readMode(folder) {
  let text;
  try {
    text = readFileSync(join(folder, "mode.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { mode: DEFAULT_MODE };
    return { mode: { default: "enforce", rules: {} }, error: error.message };
  }
  return modeFromText(text);
}

export function modeFromText(text) {
  if (text === undefined) return { mode: DEFAULT_MODE };
  try {
    const mode = JSON.parse(text);
    const rules = mode.rules === undefined ? {} : mode.rules;
    const valid =
      MODES.includes(mode.default) &&
      isPlainObject(rules) &&
      Object.entries(rules).every(
        ([rule, value]) => Object.hasOwn(RULES, rule) && MODES.includes(value),
      );
    if (valid) return { mode: { default: mode.default, rules } };
  } catch {}
  return { mode: { default: "enforce", rules: {} }, error: "mode.json is not a mode" };
}

function isPlainObject(value) {
  return (
    value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
  );
}

/** What `mode` does with `rule`: "enforce", "shadow" or "off". */
export function ruleMode(mode, rule) {
  return Object.hasOwn(mode.rules, rule) ? mode.rules[rule] : mode.default;
}

/**
 * Decides one call, given its stdin or the error that kept it from being read: the rules
 * it breaks, each with its mode, and the dialect's answer.
 */
export function decide(dialect, stdin, { mode, home }) {
  let command;
  let hits;
  try {
    if (stdin instanceof Error) throw stdin;
    const call = parseCall(dialect, stdin);
    command = call.command;
    hits = checkCommand({ command, cwd: call.cwd, home });
  } catch (error) {
    hits = [{ rule: "P0", reason: `${RULES.P0} (${error.message})` }];
  }
  const ruled = hits.map((hit) => ({ ...hit, mode: ruleMode(mode, hit.rule) }));
  const enforced = ruled.filter((hit) => hit.mode === "enforce");
  const reason = enforced.length
    ? enforced.map((hit) => `agent-guard ${hit.rule}: ${hit.reason}`).join("\n")
    : undefined;
  return { command, hits: ruled, reply: answer(dialect, reason) };
}

function redactedShape(command) {
  const input = /<(?:\\\n)*<<?/.exec(command);
  const prefix = input ? command.slice(0, input.index) : command;
  const shape = prefix
    .replace(/'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)/g, "''")
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "…")
    .replace(/=[^\s'"]+/g, "=…");
  const omitted = input ? `${input[0].replace(/\\\n/g, "")} …` : "";
  return `${shape}${omitted}`.slice(0, 300);
}

function withPrivateFile(file, flags, write) {
  const { O_WRONLY, O_CREAT, O_NOFOLLOW, O_NONBLOCK } = constants;
  const fd = openSync(file, O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK | flags, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("guard audit files must be regular files");
    if ((stat.mode & 0o7777) !== 0o600) fchmodSync(fd, 0o600);
    return write(fd, stat);
  } finally {
    closeSync(fd);
  }
}

function record(folder, dialect, decision, modeError) {
  try {
    if (!statSync(folder).isDirectory()) return;
  } catch {
    return;
  }
  try {
    const now = new Date().toISOString();
    withPrivateFile(join(folder, `heartbeat.${dialect}`), 0, (fd) => {
      ftruncateSync(fd, 0);
      writeFileSync(fd, `${now}\n`);
    });
    const caught = decision.hits.filter((hit) => hit.mode !== "off");
    const line = {
      ts: now,
      dialect,
      sha256:
        decision.command === undefined
          ? undefined
          : createHash("sha256").update(decision.command).digest("hex"),
      hits: caught.map(({ rule, mode }) => ({ rule, mode })),
      shape:
        caught.length && decision.command !== undefined
          ? redactedShape(decision.command)
          : undefined,
      modeError,
    };
    const log = join(folder, "decisions.jsonl");
    const append = (fd) => writeFileSync(fd, `${JSON.stringify(line)}\n`);
    const rotated = withPrivateFile(log, constants.O_APPEND, (fd, stat) => {
      if (stat.size > MOST_LOG_BYTES) {
        renameSync(log, `${log}.1`);
        return true;
      }
      append(fd);
      return false;
    });
    if (rotated) withPrivateFile(log, constants.O_APPEND, append);
  } catch {}
}

async function main() {
  const dialect = /^--dialect=(.+)$/.exec(process.argv[2] ?? "")?.[1];
  if (!DIALECTS.includes(dialect)) {
    process.stderr.write(`agent-guard: give --dialect=${DIALECTS.join("|")}\n`);
    process.exit(2);
  }
  const folder = guardHome();
  const { mode, error: modeError } = readMode(folder);
  const home = homedir();
  const finish = (stdin) => {
    const decision = decide(dialect, stdin, { mode, home });
    record(folder, dialect, decision, modeError);
    const { code, stdout, stderr } = decision.reply;
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
    process.exit(code);
  };
  setTimeout(
    () => finish(new Error(`stdin still open after ${WATCHDOG_MS} ms`)),
    WATCHDOG_MS,
  ).unref();
  // One decode of the whole input, so a character split across two writes stays whole and
  // bytes that aren't UTF-8 make the call unreadable.
  let stdin;
  try {
    const parts = [];
    for await (const part of process.stdin) parts.push(part);
    stdin = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
  } catch (error) {
    stdin = new Error(`stdin unreadable: ${error.code ?? error.message}`);
  }
  finish(stdin);
}

if (import.meta.main) await main();
