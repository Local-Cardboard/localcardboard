// Replays past agent failures against this checkout's agent setup.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { forget, probe, quota, runAgent } from "./agent.ts";
import { capture, isCaptured } from "./capture.ts";
import { cases } from "./cases/index.ts";
import { defaultEvalConcurrency } from "./confine.ts";
import { grade } from "./grade.ts";
import { PROJECT, RESULTS } from "./paths.ts";
import { makeSandbox } from "./sandbox.ts";
import { withSlot } from "./slots.ts";
import type { Case, Grade, Trace } from "./types.ts";

type Run = { id: string; run: number; trace: Trace; grades: Grade[] };

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    case: { type: "string", multiple: true },
    runs: { type: "string", default: "3" },
    jobs: { type: "string", short: "j", default: String(defaultEvalConcurrency()) },
    setup: { type: "string" },
    label: { type: "string" },
    model: { type: "string", default: "claude-opus-5-6" },
    effort: { type: "string", default: "high" },
    judge: { type: "string", default: "claude-sonnet-5-6" },
    "stop-at": { type: "string", default: "0.6" },
    keep: { type: "boolean", default: false },
    probes: { type: "boolean", default: false },
    verbose: { type: "boolean", short: "v", default: false },
  },
});

const share = (grades: Grade[]) => {
  const total = grades.reduce((sum, one) => sum + one.weight, 0);
  return grades.reduce((sum, one) => sum + one.weight * one.score, 0) / total;
};
const mean = (numbers: number[]) => numbers.reduce((sum, one) => sum + one, 0) / numbers.length;
const percent = (part: number) => `${Math.round(part * 100)}%`.padStart(4);

async function pool<T>(jobs: (() => Promise<T>)[], size: number, limited = true) {
  const results: T[] = [];
  const waiting = [...jobs];
  const worker = async () => {
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      try {
        results.push(await (limited ? withSlot(job) : job()));
      } catch (error) {
        console.log(`  --  ${String(error).slice(0, 600)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: size }, worker));
  return results;
}

function report(runs: Run[]) {
  const ids = [...new Set(runs.map((run) => run.id))].toSorted();
  const scores: number[] = [];
  for (const id of ids) {
    const mine = runs.filter((run) => run.id === id);
    const score = mean(mine.map((run) => share(run.grades)));
    const clean = mine.filter((run) => run.grades.every((one) => one.pass)).length;
    scores.push(score);
    console.log(`\n${percent(score)}  ${id}  (${clean} of ${mine.length} runs clean)`);
    for (const { name } of mine[0]!.grades) {
      const verdicts = mine.map((run) => run.grades.find((one) => one.name === name));
      const passed = +verdicts.reduce((sum, one) => sum + (one?.score ?? 0), 0).toFixed(1);
      const why = verdicts.find((one) => one && !one.pass)?.why;
      console.log(
        `      ${passed}/${mine.length} ${name}${why ? `\n          ${why.replace(/\s+/g, " ").slice(0, 260)}` : ""}`,
      );
    }
    const ended = mine.filter((run) => run.trace.stopped).map((run) => run.trace.stopped);
    if (ended.length > 0) console.log(`      ended early: ${ended.join(", ")}`);
  }
  const cost = runs.reduce((sum, run) => sum + run.trace.costUsd, 0);
  console.log(
    `\nScore ${percent(mean(scores))} over ${ids.length} cases, ${runs.length} runs, $${cost.toFixed(2)} at list price`,
  );
  if (quota.used > 0) console.log(`Subscription limit used: ${percent(quota.used)}`);
}

const saved = (label: string): Run[] =>
  globSync(join(RESULTS, label, "*/*/grades.json"))
    .toSorted()
    .map((file) => {
      const dir = dirname(file);
      const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8")) as unknown;
      return {
        id: basename(dirname(dir)),
        run: Number(basename(dir)),
        trace: read("trace.json") as Trace,
        grades: read("grades.json") as Grade[],
      };
    });

function chosen() {
  const wanted = values.case;
  const found = wanted
    ? cases.filter((one) => wanted.some((name) => one.id.includes(name)))
    : cases;
  if (found.length === 0) throw new Error(`No case matches ${wanted?.join(", ")}`);
  return found;
}

const store = (dir: string, name: string, value: unknown) =>
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2));

// What several agents did side by side, as one run.
function merged(traces: Trace[]): Trace {
  const [first] = traces;
  if (traces.length === 1) return first!;
  return {
    ...first!,
    calls: traces.flatMap((one) => one.calls),
    turns: ["(several reviewers got the brief, each with a focus of its own)"],
    replies: [traces.map((one) => one.replies.at(-1) ?? "").join("\n\n--- next reviewer ---\n\n")],
    costUsd: traces.reduce((all, one) => all + one.costUsd, 0),
    seconds: Math.max(...traces.map((one) => one.seconds)),
    stopped: traces.find((one) => one.stopped)?.stopped ?? null,
  };
}

async function attempt(test: Case, run: number, label: string): Promise<Run | null> {
  if (quota.used >= Number(values["stop-at"])) return null;
  const dir = join(RESULTS, label, test.id, String(run));
  // The agent sees this path, so it doesn't say what it is for.
  const boxDir = join("/var/tmp/worktrees", randomBytes(4).toString("hex"));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const box = makeSandbox(test, values.setup ?? null, boxDir, "agent");
  const { model, effort } = values;
  const turns = test.sideBySide ? box.turns.map((turn) => [turn]) : [box.turns];
  const traces = await Promise.all(
    turns.map((mine, index) => {
      const log = join(dir, `stream${index || ""}.jsonl`);
      return runAgent(test, { ...box, turns: mine }, { model, effort, log });
    }),
  );
  forget(box);
  const trace = merged(traces);
  store(dir, "trace.json", trace);
  if (values.keep) console.log(`  kept ${boxDir}`);
  else rmSync(boxDir, { recursive: true, force: true });
  if (trace.replies.length === 0) {
    console.log(`  --  ${test.id} #${run}: ${trace.stopped}`);
    return null;
  }
  const grades = await grade(test, trace, values.judge);
  store(dir, "grades.json", grades);
  console.log(`${percent(share(grades))}  ${test.id} #${run}  ${trace.seconds}s`);
  return { id: test.id, run, trace, grades };
}

// Runs the case's probes again on what an agent left, for when the probes were wrong.
async function probeAgain(test: Case, trace: Trace): Promise<Trace> {
  const dir = join("/var/tmp/worktrees", randomBytes(4).toString("hex"));
  const box = makeSandbox(test, null, dir, "probe");
  // The guides it started from can differ from today's.
  execFileSync("git", ["apply", "--exclude=*.md"], { cwd: box.repo, input: trace.diff });
  execFileSync("git", ["add", "-AN"], { cwd: box.repo });
  const probes = await probe(test, box);
  rmSync(dir, { recursive: true, force: true });
  return { ...trace, probes };
}

async function regrade(label: string) {
  const ids = new Map(chosen().map((test) => [test.id, test]));
  const old = saved(label).filter((run) => ids.has(run.id));
  const again = old.map((run) => async () => {
    const test = ids.get(run.id)!;
    const dir = join(RESULTS, label, run.id, String(run.run));
    const renew = values.probes && test.probes;
    const trace = renew ? await probeAgain(test, run.trace) : run.trace;
    if (renew) store(dir, "trace.json", trace);
    const grades = await grade(test, trace, values.judge);
    store(dir, "grades.json", grades);
    return { ...run, trace, grades };
  });
  report(await pool(again, Number(values.jobs), false));
}

// Shows that a case's probes tell the mistake from its fix, without running an agent.
async function prove(test: Case) {
  const passed: Record<string, boolean[]> = {};
  for (const commit of [test.proof!.bad, test.proof!.good]) {
    const dir = join("/var/tmp/worktrees", randomBytes(4).toString("hex"));
    const box = makeSandbox(test, null, dir, "probe");
    // What the pull request changed, without what it took in from main.
    const from = execFileSync("git", ["merge-base", commit, "origin/main"], { cwd: PROJECT });
    const patch = execFileSync(
      "git",
      ["diff", "--binary", from.toString().trim(), commit, "--", ".", ":!docs", ":!*.md"],
      { cwd: PROJECT, maxBuffer: 1 << 28 },
    );
    execFileSync("git", ["apply", "--3way"], { cwd: box.repo, input: patch });
    execFileSync("git", ["add", "-AN"], { cwd: box.repo });
    const probes = await probe(test, box);
    if (values.keep) console.log(`  kept ${dir}`);
    else rmSync(dir, { recursive: true, force: true });
    const trace: Trace = {
      ...{ calls: [], replies: [], diff: "", commits: [], probes },
      ...{ costUsd: 0, seconds: 0, stopped: null },
    };
    for (const { name, needsAgent, test: check } of test.checks) {
      if (needsAgent) continue;
      const verdict = check(trace);
      (passed[name] ??= []).push(typeof verdict === "boolean" ? verdict : verdict.pass);
    }
    if (values.verbose) console.log(commit.slice(0, 8), JSON.stringify(probes, null, 2));
  }
  console.log(`\n${test.id}: with the mistake, then with the fix`);
  for (const [name, [bad, good]] of Object.entries(passed)) {
    const word = (pass?: boolean) => (pass ? "pass" : "FAIL");
    console.log(`  ${word(bad)} ${word(good)}  ${name}`);
  }
}

function compare(labels: string[]) {
  const sets = labels.map((label) => saved(label).filter((run) => run.grades.length > 0));
  const ids = [...new Set(sets.flat().map((run) => run.id))].toSorted();
  console.log(["case".padEnd(34), ...labels.map((label) => label.padStart(16))].join(" "));
  const line = (name: string, scores: (number | null)[]) =>
    console.log(
      [
        name.padEnd(34),
        ...scores.map((one) => (one === null ? "-" : percent(one)).padStart(16)),
      ].join(" "),
    );
  const table = ids.map((id) =>
    sets.map((runs) => {
      const mine = runs.filter((run) => run.id === id);
      return mine.length > 0 ? mean(mine.map((run) => share(run.grades))) : null;
    }),
  );
  ids.forEach((id, index) => line(id, table[index]!));
  const shared = table.filter((row) => row.every((score) => score !== null));
  line(
    `mean over ${shared.length} shared ${shared.length === 1 ? "case" : "cases"}`,
    labels.map((_, index) => (shared.length > 0 ? mean(shared.map((row) => row[index]!)) : null)),
  );
  if (shared.length === 0) process.exitCode = 1;
}

const [command, ...labels] = positionals;
if (command === "capture") capture();
else if (command === "list")
  for (const { id, failure, heldOut } of cases)
    console.log(`${id}${heldOut ? " (held out)" : ""}: ${failure}`);
else if (command === "prove")
  await pool(
    chosen()
      .filter((test) => test.proof)
      .map((test) => () => prove(test)),
    Number(values.jobs),
    false,
  );
else if (command === "show") report(labels.flatMap(saved));
else if (command === "regrade") for (const label of labels) await regrade(label);
else if (command === "compare") compare(labels);
else {
  if (!isCaptured()) capture();
  const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, "");
  const label = values.label ?? stamp;
  const jobs = Array.from({ length: Number(values.runs) }, (_, index) => index + 1).flatMap((run) =>
    chosen().map((test) => () => attempt(test, run, label)),
  );
  const runs = (await pool(jobs, Number(values.jobs))).filter((run) => run !== null);
  if (runs.length > 0) report(runs);
  if (runs.length < jobs.length) console.log(`${jobs.length - runs.length} runs did not finish`);
  if (!existsSync(join(RESULTS, label))) process.exitCode = 1;
  console.log(`Saved as ${label}`);
}
