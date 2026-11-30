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
import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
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

// A heredoc's opening (<<WORD, <<-'WORD'), never a here-string's <<<.
const HEREDOC = /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s'"<>;&|()]+))/g;

function redactedShape(command) {
  return withoutHeredocBodies(command)
    .replace(/<<<[ \t]*(?:'[^']*'|"(?:\\.|[^"\\])*"|\S+)/g, "<<< …")
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "…")
    .replace(/=[^\s'"]+/g, "=…")
    .slice(0, 300);
}

// Each heredoc's body as one "…" line, up to the line that closes it.
function withoutHeredocBodies(command) {
  const lines = [];
  const open = [];
  for (const line of command.split("\n")) {
    if (open.length) {
      const { word, tabs } = open[0];
      if ((tabs ? line.replace(/^\t+/, "") : line) === word) {
        open.shift();
        lines.push(line);
      } else if (lines.at(-1) !== "…") lines.push("…");
      continue;
    }
    lines.push(line);
    for (const match of line.matchAll(HEREDOC)) {
      open.push({ word: match[2] ?? match[3] ?? match[4], tabs: match[1] === "-" });
    }
  }
  return lines.join("\n");
}

function record(folder, dialect, decision, modeError) {
  try {
    if (!statSync(folder).isDirectory()) return;
  } catch {
    return;
  }
  try {
    const now = new Date().toISOString();
    writeFileSync(join(folder, `heartbeat.${dialect}`), `${now}\n`, { mode: 0o600 });
    const log = join(folder, "decisions.jsonl");
    if ((statSync(log, { throwIfNoEntry: false })?.size ?? 0) > MOST_LOG_BYTES)
      renameSync(log, `${log}.1`);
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
    appendFileSync(log, `${JSON.stringify(line)}\n`, { mode: 0o600 });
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
