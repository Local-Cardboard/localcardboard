#!/usr/bin/env node
// The shell guard's test table (decision 147): each rule's cases, its near misses and
// real commands agents ran here (test/fixtures/agent-guard/), run in every dialect with
// every rule enforced, against a made-up home that holds a placeholder for every secret
// the guard keeps. test/agent-guard.test.ts runs it on the checkout's guard, and
// guard:install on each copy it installs, from inside that copy:
//   node guard-self-test.mjs <folder holding home.json, rules.json and real-commands.json>
// It prints each case the guard gets wrong, one a line, and exits 1 when there is one.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { decide } from "./agent-guard.mjs";
import { DIALECTS } from "./guard-dialects.mjs";

export const ENFORCE = { default: "enforce", rules: {} };
const DIALECT_OF_DRIVER = { claudeAgent: "claude" };

export function readTable(folder) {
  const read = (name) => JSON.parse(readFileSync(join(folder, name), "utf8"));
  return {
    layout: read("home.json"),
    rules: read("rules.json"),
    realCommands: read("real-commands.json"),
  };
}

/** Builds the table's home in `root`, each file a placeholder; returns it and its worktree. */
export function makeHome(root, layout) {
  const home = join(root, "home");
  for (const file of layout.files) {
    mkdirSync(dirname(join(home, file)), { recursive: true });
    writeFileSync(join(home, file), "placeholder, not a secret\n");
  }
  for (const folder of layout.folders) mkdirSync(join(home, folder), { recursive: true });
  for (const [link, target] of Object.entries(layout.links)) {
    symlinkSync(join(home, target), join(home, link));
  }
  return { home, worktree: join(home, layout.worktree) };
}

/** A shell call as each agent's hook hands it to the guard. */
export function payload(dialect, command, cwd) {
  if (dialect === "antigravity") {
    return JSON.stringify({
      toolCall: { name: "run_command", args: { CommandLine: command } },
      cwd,
    });
  }
  return JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd });
}

export function denies(dialect, reply) {
  if (dialect === "antigravity") {
    return reply.code === 0 && JSON.parse(reply.stdout).decision === "deny";
  }
  return reply.code === 2 && reply.stdout === "" && reply.stderr.startsWith("agent-guard ");
}

export function passes(_dialect, reply) {
  return reply.code === 0 && reply.stdout === "" && reply.stderr === "";
}

/** Every case the guard gets wrong in `table`, run in `home`, one line each. */
export function tableFailures(table, home) {
  const worktree = join(home, table.layout.worktree);
  const run = (dialect, command) =>
    decide(dialect, payload(dialect, command, worktree), { mode: ENFORCE, home });
  const rulesOf = (hits) => hits.map((hit) => hit.rule).join(" ");
  const failures = [];
  for (const [rule, commands] of Object.entries(table.rules.deny)) {
    for (const command of commands) {
      for (const dialect of DIALECTS) {
        const { hits, reply } = run(dialect, command);
        const named = `${reply.stdout}${reply.stderr}`.includes(`agent-guard ${rule}: `);
        if (!hits.some((hit) => hit.rule === rule) || !denies(dialect, reply) || !named) {
          failures.push(`${dialect}: ${rule} let through: ${command}`);
        }
      }
    }
  }
  for (const command of table.rules.allow) {
    for (const dialect of DIALECTS) {
      const { hits, reply } = run(dialect, command);
      if (hits.length || !passes(dialect, reply)) {
        failures.push(`${dialect}: near miss stopped by ${rulesOf(hits)}: ${command}`);
      }
    }
  }
  for (const { description, argv, rule } of table.rules.policy ?? []) {
    const { hits, reply } = run("codex", argv);
    const expected = rule ?? "";
    const replyMatches = rule ? denies("codex", reply) : passes("codex", reply);
    if (rulesOf(hits) !== expected || !replyMatches) {
      failures.push(
        `codex: ${description}: expected ${expected || "allow"}, got ${rulesOf(hits) || "allow"}`,
      );
    }
  }
  for (const [driver, commands] of Object.entries(table.realCommands)) {
    const dialect = DIALECT_OF_DRIVER[driver] ?? driver;
    for (const command of commands) {
      const { hits } = run(dialect, command);
      if (hits.length)
        failures.push(`${dialect}: real command stopped by ${rulesOf(hits)}: ${command}`);
    }
  }
  return failures;
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) {
    process.stderr.write("guard-self-test: give the folder that holds the table\n");
    process.exit(2);
  }
  const root = mkdtempSync(join(tmpdir(), "guard-self-test-"));
  try {
    const table = readTable(folder);
    const failures = tableFailures(table, makeHome(root, table.layout).home);
    process.stdout.write(failures.map((failure) => `${failure}\n`).join(""));
    process.exitCode = failures.length ? 1 : 0;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
