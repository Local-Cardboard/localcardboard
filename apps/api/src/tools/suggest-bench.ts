import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { cardName } from "@/db/card-names";
import { count, rows, type Db } from "@/db/query";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { foldName, nameAsSpaced } from "@/db/search/daemon-ops";
import { suggest } from "@/db/search/suggest";
import { RESPONSES } from "@/lib/contract";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { acronymsOf } from "@/lib/search/suggest-keys";
import type { Suggestion, SuggestResponse } from "@/lib/search/suggest-types";
import { API_ROOT, apiBin } from "./api-paths";
import { loadGoldenList } from "./suggest-eval";

const PORT = 3170;
const SITE = `http://127.0.0.1:${PORT}`;
const TARGET_P95_MS = 30;
const BEST_NAMES = 500;
const FEWEST_LETTERS = 2;
const MOST_LETTERS = 8;
const FEW_LETTERS = 3;
const LETTER = /[\p{L}\p{N}]/u;
// Linux's USER_HZ, the unit of the CPU times in /proc.
const TICKS_PER_SECOND = 100;
const HARD_TEXTS = [
  "of the",
  "an of",
  "ion",
  "the one",
  "lighnting blot",
  "briansotrm",
  "thoguhtsezie",
  "godzilla king of the monsters",
];
const HARD_TEXT_TIMES = 50;

const NEXT = apiBin("next");
const quietNext = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };

interface BenchText {
  text: string;
  startOf: string | null;
}

type Kind = "cold" | "warm" | "direct";

type Outcome = { answer: SuggestResponse } | { late: true } | { error: string };

type Send = (text: string) => Promise<Outcome>;

interface Run {
  kind: Kind;
  times: number[];
  outcomes: Outcome[];
  load: string;
  busyCores: number;
  cpu: { server: number; postgres: number; bench: number };
  wallSeconds: number;
}

function startsOf(name: string): string[] {
  const starts: string[] = [];
  let typed = "";
  let letters = 0;
  for (const character of name.toLowerCase()) {
    typed += character;
    if (!LETTER.test(character)) continue;
    letters++;
    if (letters >= FEWEST_LETTERS) starts.push(typed);
    if (letters === MOST_LETTERS) break;
  }
  return starts;
}

async function benchTexts(db: Db): Promise<{ texts: BenchText[]; golden: number }> {
  const golden = [...new Set((await loadGoldenList()).map(({ text }) => text))];
  const best = await rows<{ name: string }>(
    db,
    sql`SELECT ${cardName.name} AS name FROM ${cardName} GROUP BY ${cardName.name}
      ORDER BY min(${cardName.prior}) NULLS LAST, ${cardName.name} LIMIT ${BEST_NAMES}`,
  );
  const startOf = new Map<string, string | null>(golden.map((text) => [text, null]));
  for (const { name } of best) {
    for (const start of startsOf(name)) if (!startOf.has(start)) startOf.set(start, name);
  }
  return {
    texts: [...startOf].map(([text, name]) => ({ text, startOf: name })),
    golden: golden.length,
  };
}

type SearchDaemon = NonNullable<ReturnType<typeof getSearchDaemon>>;

export function describeSearchConfig(daemon: SearchDaemon | undefined = getSearchDaemon()): string {
  if (!daemon) return "Postgres alone (LCB_SEARCH_SOCKET is unset or empty)";
  const fallback = daemon.fallback === "off" ? "no fallback" : "Postgres as its fallback";
  const standby = daemon.standby ? `, standby at ${daemon.standby}` : "";
  return `the search daemon at ${daemon.socket}${standby}, with ${fallback}`;
}

type Counter = { pid: number; served: number } | null;

async function daemonServed(socket: string): Promise<Counter> {
  const connection = new DaemonConnection(socket, () => undefined);
  try {
    const reply = await connection.call({ op: "stats" }, 1_000);
    const { ok, pid, served } = reply;
    return ok && typeof pid === "number" && typeof served === "number" ? { pid, served } : null;
  } catch {
    return null;
  } finally {
    connection.close();
  }
}

export async function readerCounts(daemon: SearchDaemon | undefined) {
  if (!daemon) return [];
  const sockets = daemon.standby ? [daemon.socket, daemon.standby] : [daemon.socket];
  return Promise.all(sockets.map(daemonServed));
}

export function countReplies(before: Counter[], after: Counter[]): number | null {
  let total = 0;
  const seen = new Set<number>();
  for (const [i, start] of before.entries()) {
    const end = after[i];
    if (!start && !end) continue;
    if (!start || !end || start.pid !== end.pid || seen.has(start.pid)) return null;
    if (end.served <= start.served) return null;
    seen.add(start.pid);
    const afterFirstStatsRequest = start.served + 1;
    total += end.served - afterFirstStatsRequest;
  }
  return total === 0 && seen.size < before.length ? null : total;
}

async function indexScans(db: Db): Promise<number> {
  await db.execute(sql`SELECT pg_stat_force_next_flush()`);
  await db.execute(sql`SELECT pg_stat_clear_snapshot()`);
  const found = await rows<{ scans: string }>(
    db,
    sql`SELECT (seq_scan + idx_scan)::text AS scans
      FROM pg_stat_user_tables WHERE relname = 'card_name_index'`,
  );
  return found[0] ? Number(found[0].scans) : 0;
}

export interface ObservedEngine {
  line: string;
  unexpectedFallback: boolean;
}

export function describeObservedEngine(
  daemon: SearchDaemon | undefined,
  replies: number | null,
  pgScans: number,
  nameAnswers: number,
): ObservedEngine {
  const thousands = (n: number) => n.toLocaleString("en-US");
  if (!daemon) {
    return {
      line: `Postgres alone (${thousands(pgScans)} card_name_index scans)`,
      unexpectedFallback: false,
    };
  }
  if (replies === null) {
    return {
      line: `daemon stats unavailable or changed (${thousands(pgScans)} card_name_index scans)`,
      unexpectedFallback: true,
    };
  }
  if (pgScans > 0) {
    return {
      line:
        replies === 0
          ? `Postgres fallback (daemon sent 0 replies; ${thousands(pgScans)} card_name_index scans)`
          : `mixed or incompatible daemon (${thousands(replies)} daemon replies, ${thousands(pgScans)} card_name_index scans)`,
      unexpectedFallback: true,
    };
  }
  if (replies < nameAnswers) {
    return {
      line: `mixed (${thousands(replies)} daemon replies for ${thousands(nameAnswers)} name answers)`,
      unexpectedFallback: true,
    };
  }
  return {
    line: `the search daemon (${thousands(replies)} replies observed; 0 card_name_index scans)`,
    unexpectedFallback: false,
  };
}

async function describeDatabase(db: Db): Promise<string> {
  const [database] = await rows<{ name: string }>(db, sql`SELECT current_database() AS name`);
  const applied = await count(db, "SELECT count(*) AS n FROM drizzle.__drizzle_migrations");
  const folders = await readdir(new URL("../../drizzle/", import.meta.url), {
    withFileTypes: true,
  });
  const expected = folders.filter((entry) => entry.isDirectory()).length;
  const printings = await count(db, "SELECT count(*) AS n FROM card_printing");
  const names = await count(db, sql`SELECT count(DISTINCT ${cardName.name}) AS n FROM ${cardName}`);
  const thousands = (n: number) => n.toLocaleString("en-US");
  return `${database!.name}, ${applied} of ${expected} migrations, ${thousands(printings)} printings, ${thousands(names)} card names`;
}

async function processTicks(): Promise<Map<number, { group: number; ticks: number }>> {
  const ticks = new Map<number, { group: number; ticks: number }>();
  const pids = (await readdir("/proc")).filter((entry) => /^\d+$/.test(entry));
  for (const pid of pids) {
    try {
      // The fields after the name in brackets, from the 3rd (state): pgrp is the 5th,
      // utime and stime the 14th and 15th. The name can hold brackets of its own.
      const stat = await readFile(`/proc/${pid}/stat`, "utf8");
      const fields = /^.*\) (.*)/s.exec(stat)![1]!.split(" ");
      ticks.set(Number(pid), {
        group: Number(fields[2]),
        ticks: Number(fields[11]) + Number(fields[12]),
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM" && code !== "ESRCH") {
        throw error;
      }
    }
  }
  return ticks;
}

async function machineTicks(): Promise<{ busy: number; total: number }> {
  const [, ...values] = (await readFile("/proc/stat", "utf8")).split("\n")[0]!.split(/\s+/);
  const [user, nice, system, idle, iowait, irq, softirq, steal] = values.map(Number) as number[];
  const busy = user! + nice! + system! + irq! + softirq! + steal!;
  return { busy, total: busy + idle! + iowait! };
}

async function postgresPids(db: Db): Promise<Set<number>> {
  const found = await rows<{ pid: number }>(
    db,
    sql`SELECT pid FROM pg_stat_activity WHERE datname = current_database()`,
  );
  return new Set(found.map(({ pid }) => pid));
}

function build(): void {
  const started = performance.now();
  const built = spawnSync(NEXT, ["build"], { cwd: API_ROOT, env: quietNext, encoding: "utf8" });
  if (built.status !== 0) throw new Error(`next build failed:\n${built.stdout}${built.stderr}`);
  console.log(`built in ${((performance.now() - started) / 1000).toFixed(0)} s`);
}

// next start in a process group of its own, once it says it is ready: it says so only
// after taking the port, so a server already there can't be timed by mistake.
async function serve(): Promise<ChildProcess> {
  const server = spawn(NEXT, ["start", "-H", "127.0.0.1", "-p", String(PORT)], {
    cwd: API_ROOT,
    env: quietNext,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Ctrl+C reaches this process's group, not the server's, so stop the server first.
  const stopFirst = (code: number) => () => void stop(server).finally(() => process.exit(code));
  const onInterrupt = stopFirst(130);
  const onTerminate = stopFirst(143);
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  server.once("exit", () => {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  });
  let output = "";
  const ready = new Promise<void>((resolve, reject) => {
    const fail = (problem: string) => () => {
      clearTimeout(timer);
      reject(new Error(`next start ${problem}:\n${output}`));
    };
    const timer = setTimeout(fail("wasn't ready after 30 s"), 30_000);
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4_000);
      if (!/Ready in/.test(output)) return;
      clearTimeout(timer);
      resolve();
    };
    server.stdout!.on("data", keep);
    server.stderr!.on("data", keep);
    server.once("exit", fail("exited"));
  });
  try {
    await ready;
    return server;
  } catch (error) {
    await stop(server);
    throw error;
  }
}

function stop(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null || server.signalCode !== null) return Promise.resolve();
  const exited = new Promise<void>((resolve) => server.once("exit", () => resolve()));
  process.kill(-server.pid!, "SIGTERM");
  return exited;
}

function sendToEndpoint(): Send {
  const http = createHttpClient({ maxRetries: 0 });
  return async (text) => {
    const url = `${SITE}/api/suggest?q=${encodeURIComponent(text)}`;
    const response = await http.getResponse(url, "application/json");
    return readSuggestion(text, response);
  };
}

export async function readSuggestion(text: string, response: Response): Promise<Outcome> {
  const body = await response.text();
  if (response.status !== 200) throw new Error(`GET /api/suggest: HTTP ${response.status}`);
  const { ok: _ok, ...answer } = RESPONSES["GET /api/suggest"][200].parse(JSON.parse(body));
  if (response.headers.get("Cache-Control") !== "no-store") return { answer };
  const noNames: SuggestResponse = { mode: "name", query: text, names: [], confident: false };
  if (!isDeepStrictEqual(answer, noNames))
    throw new Error(`a late answer that isn't empty: ${body}`);
  return { late: true };
}

const sendToSuggest =
  (db: Db): Send =>
  async (text) => ({ answer: await suggest(db, text) });

async function timeOne(send: Send, text: string): Promise<{ time: number; outcome: Outcome }> {
  const start = performance.now();
  const outcome = await send(text).catch((error: unknown) => ({
    error: `${JSON.stringify(text)}: ${errorMessage(error)}`,
  }));
  return { time: performance.now() - start, outcome };
}

async function timeRun(
  db: Db,
  kind: Kind,
  texts: readonly BenchText[],
  send: Send,
  serverGroup?: number,
): Promise<Run> {
  const load = (await readFile("/proc/loadavg", "utf8")).split(" ").slice(0, 3).join(" ");
  const ticksBefore = await processTicks();
  const pidsBefore = await postgresPids(db);
  const machineBefore = await machineTicks();
  const benchBefore = process.cpuUsage();
  const started = performance.now();
  const times: number[] = [];
  const outcomes: Outcome[] = [];
  for (const { text } of texts) {
    const { time, outcome } = await timeOne(send, text);
    times.push(time);
    outcomes.push(outcome);
  }
  const wallSeconds = (performance.now() - started) / 1000;
  const benchUsed = process.cpuUsage(benchBefore);
  const machineAfter = await machineTicks();
  const share =
    (machineAfter.busy - machineBefore.busy) / (machineAfter.total - machineBefore.total);
  const ticksAfter = await processTicks();
  const used = (pid: number) =>
    (ticksAfter.get(pid)?.ticks ?? 0) - (ticksBefore.get(pid)?.ticks ?? 0);
  const seconds = (pids: Iterable<number>) =>
    [...pids].reduce((sum, pid) => sum + used(pid), 0) / TICKS_PER_SECOND;
  const backends = new Set([...pidsBefore, ...(await postgresPids(db))]);
  const inGroup = [...ticksAfter].filter(([, { group }]) => group === serverGroup);
  return {
    kind,
    times,
    outcomes,
    load,
    busyCores: share * availableParallelism(),
    cpu: {
      server: seconds(inGroup.map(([pid]) => pid)),
      postgres: seconds(backends),
      bench: (benchUsed.user + benchUsed.system) / 1e6,
    },
    wallSeconds,
  };
}

const lateAnswers = (run: Pick<Run, "outcomes">) =>
  run.outcomes.filter((outcome) => "late" in outcome).length;

const errorsOf = (run: Pick<Run, "outcomes">) =>
  run.outcomes.flatMap((outcome) => ("error" in outcome ? [outcome.error] : []));

export function nearestRankPercentile({ times }: Pick<Run, "times">, p: number): number {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const ms = (value: number) => value.toFixed(1);

function runLine(number: number, run: Run): string {
  const cells = [
    String(number),
    run.kind.padEnd(6),
    ms(nearestRankPercentile(run, 50)).padStart(6),
    ms(nearestRankPercentile(run, 95)).padStart(6),
    ms(nearestRankPercentile(run, 99)).padStart(6),
    ms(nearestRankPercentile(run, 100)).padStart(7),
    ms(run.times[0]!).padStart(7),
    String(lateAnswers(run)).padStart(4),
    String(errorsOf(run).length).padStart(6),
    run.load.padEnd(15),
    run.busyCores.toFixed(1).padStart(5),
    run.cpu.server.toFixed(1).padStart(6),
    run.cpu.postgres.toFixed(1).padStart(8),
    run.cpu.bench.toFixed(1).padStart(5),
    run.wallSeconds.toFixed(1).padStart(6),
  ];
  return cells.join("  ");
}

function summaryLine(kind: Kind, runs: readonly Run[]): string {
  const ofKind = runs.filter((run) => run.kind === kind);
  const at = (p: number) => ofKind.map((run) => nearestRankPercentile(run, p));
  const spread = (values: number[]) =>
    `${ms(median(values))} ms (${ms(Math.min(...values))} to ${ms(Math.max(...values))})`;
  const cells = [50, 95, 99].map((p) => `p${p} ${spread(at(p))}`).concat(`max ${spread(at(100))}`);
  return `  ${kind.padEnd(6)}  ${cells.join(", ")}`;
}

function printSummary(label: string, runs: readonly Run[]): void {
  const count = runs.filter((run) => run.kind === "cold").length;
  const counted = count === 1 ? "1 run" : `${count} runs`;
  console.log(`\nmedian of ${counted} (range)${label}:`);
  for (const kind of ["cold", "warm", "direct"] as const) console.log(summaryLine(kind, runs));
}

interface HardText {
  text: string;
  times: number[];
  outcomes: Outcome[];
}

async function timeHardTextsInRounds(send: Send): Promise<HardText[]> {
  const hard: HardText[] = HARD_TEXTS.map((text) => ({ text, times: [], outcomes: [] }));
  for (let round = 0; round < HARD_TEXT_TIMES; round++) {
    for (const { text, times, outcomes } of hard) {
      const { time, outcome } = await timeOne(send, text);
      times.push(time);
      outcomes.push(outcome);
    }
  }
  return hard;
}

function describeAnswer(outcome: Outcome): string {
  if (!("answer" in outcome)) return "error" in outcome ? outcome.error : "a late answer";
  const { answer } = outcome;
  if (answer.mode === "syntax") return "search syntax";
  const [first] = answer.names;
  if (!first) return "no names";
  const names = answer.names.length === 1 ? "1 name" : `${answer.names.length} names`;
  const confident = answer.confident ? ", confident" : "";
  return `${names}, first ${first.name} (${first.tier}${confident})`;
}

function printHardTexts(hard: readonly HardText[]): void {
  const width = Math.max(...hard.map(({ text }) => JSON.stringify(text).length)) + 2;
  const header = ["   p50", "   p95", "   p99", "    max", "  answer"].join("");
  console.log(`\n${HARD_TEXT_TIMES} times each hard text, straight to suggest, in ms:`);
  console.log(`  ${"text".padEnd(width)}${header}`);
  for (const timed of hard) {
    const cells = [50, 95, 99].map((p) => ms(nearestRankPercentile(timed, p)).padStart(6));
    const max = ms(nearestRankPercentile(timed, 100)).padStart(7);
    const label = JSON.stringify(timed.text).padEnd(width);
    console.log(`  ${label}${cells.join("")}${max}  ${describeAnswer(timed.outcomes[0]!)}`);
  }
}

interface Checks {
  differing: string[];
  notCards: string[];
  badStarts: string[];
  syntaxStarts: string[];
  emptyGolden: number;
}

// A popular card's three-letter acronym can go before the names that start with the text, as
// The One Ring does for tor (acronymFits in suggest-rank.ts). It is fuzzy, and no later name
// gets a better tier, so compare the next name's letters.
function startsAfterAcronym(names: readonly Suggestion[], text: string): boolean {
  const typed = foldName(text);
  const next = names.findIndex(({ face }) => !acronymsOf(nameAsSpaced(face)).includes(typed));
  return typed.length === 3 && next > 0 && foldName(names[next]!.face).startsWith(typed);
}

function check(
  texts: readonly BenchText[],
  runs: readonly Pick<Run, "kind" | "outcomes">[],
  cardNames: ReadonlySet<string>,
): Checks {
  const checks: Checks = {
    differing: [],
    notCards: [],
    badStarts: [],
    syntaxStarts: [],
    emptyGolden: 0,
  };
  const direct = runs.find((run) => run.kind === "direct")!.outcomes;
  texts.forEach(({ text, startOf }, place) => {
    const directOutcome = direct[place]!;
    if (!("answer" in directOutcome)) return;
    const expected = directOutcome.answer;
    for (const run of runs) {
      const outcome = run.outcomes[place]!;
      if ("answer" in outcome && !isDeepStrictEqual(outcome.answer, expected)) {
        checks.differing.push(`${run.kind}: ${JSON.stringify(text)}`);
      }
    }
    if (expected.mode === "syntax") {
      if (startOf !== null) checks.syntaxStarts.push(text);
      return;
    }
    for (const { name } of expected.names) {
      if (!cardNames.has(name)) checks.notCards.push(`${JSON.stringify(text)}: ${name}`);
    }
    const tier = expected.names[0]?.tier;
    if (startOf === null) checks.emptyGolden += tier === undefined ? 1 : 0;
    else if (tier !== "exact" && tier !== "prefix" && !startsAfterAcronym(expected.names, text)) {
      checks.badStarts.push(`${JSON.stringify(text)} (of ${startOf}): ${tier ?? "no names"}`);
    }
  });
  return checks;
}

export function checkBenchmark(
  texts: readonly BenchText[],
  runs: readonly Pick<Run, "kind" | "outcomes">[],
  cardNames: ReadonlySet<string>,
  hard: readonly Pick<HardText, "outcomes">[],
  observed: ObservedEngine,
) {
  const checks = check(texts, runs, cardNames);
  const errors = [...runs, ...hard].flatMap(errorsOf);
  const late = runs.reduce((sum, run) => sum + lateAnswers(run), 0);
  const failed =
    errors.length +
    late +
    checks.differing.length +
    checks.notCards.length +
    checks.badStarts.length +
    (observed.unexpectedFallback ? 1 : 0);
  return { checks, errors, late, exitCode: failed === 0 ? 0 : 1 };
}

function listed(label: string, items: readonly string[]): string[] {
  const shown = items.slice(0, 5).map((item) => `    ${item}`);
  const more = items.length > 5 ? [`    and ${items.length - 5} more`] : [];
  return [`  ${label}: ${items.length}`, ...shown, ...more];
}

function readRuns(): number {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "5" } } });
  const runs = Number(values.runs);
  if (!Number.isSafeInteger(runs) || runs < 1) {
    throw new TypeError(`--runs takes a whole number from 1, not ${values.runs}`);
  }
  return runs;
}

async function main(): Promise<number> {
  const runCount = readRuns();
  const db = getDb();
  const daemon = getSearchDaemon();
  try {
    console.log(`database ${await describeDatabase(db)}`);
    console.log(`search   configured: ${describeSearchConfig(daemon)}`);
    const { texts, golden } = await benchTexts(db);
    const starts = texts.length - golden;
    console.log(
      `texts    ${golden} from the golden list and ${starts} starts of the ${BEST_NAMES} best-ranked names, ${texts.length} in all, one request at a time`,
    );
    console.log(`machine  ${availableParallelism()} cores`);
    build();
    const servedBefore = await readerCounts(daemon);
    const scansBefore = await indexScans(db);
    const runs: Run[] = [];
    const header = ["run", "kind  ", "   p50", "   p95", "   p99", "    max", "  first", "late"]
      .concat(["errors", "load average   ", " busy", "server", "postgres", "bench", "wall s"])
      .join("  ");
    console.log(`\ntimes in ms, CPU in s\n${header}`);
    for (let number = 1; number <= runCount; number++) {
      const server = await serve();
      try {
        for (const kind of ["cold", "warm"] as const) {
          runs.push(await timeRun(db, kind, texts, sendToEndpoint(), server.pid));
          console.log(runLine(number, runs.at(-1)!));
        }
      } finally {
        await stop(server);
      }
      runs.push(await timeRun(db, "direct", texts, sendToSuggest(db)));
      console.log(runLine(number, runs.at(-1)!));
    }

    printSummary("", runs);
    const few = texts.map(
      ({ text }) => [...text].filter((c) => LETTER.test(c)).length < FEW_LETTERS,
    );
    const timesOf = (wanted: boolean) =>
      runs.map((run) => ({ ...run, times: run.times.filter((_, n) => few[n] === wanted) }));
    const fewCount = few.filter(Boolean).length;
    printSummary(` for the ${fewCount} texts under ${FEW_LETTERS} letters`, timesOf(true));
    printSummary(` for the other ${texts.length - fewCount}`, timesOf(false));
    const hard = await timeHardTextsInRounds(sendToSuggest(db));
    const servedAfter = await readerCounts(daemon);
    const scansAfter = await indexScans(db);
    printHardTexts(hard);

    const nameAnswers = [...runs, ...hard]
      .flatMap((part) => part.outcomes)
      .filter((outcome) => "answer" in outcome && outcome.answer.mode === "name").length;
    const observed = describeObservedEngine(
      daemon,
      countReplies(servedBefore, servedAfter),
      Math.max(0, scansAfter - scansBefore),
      nameAnswers,
    );

    const cardNames = new Set(
      (
        await rows<{ name: string }>(
          db,
          sql`SELECT DISTINCT ${cardName.name} AS name FROM ${cardName}`,
        )
      ).map(({ name }) => name),
    );
    const { checks, errors, late, exitCode } = checkBenchmark(
      texts,
      runs,
      cardNames,
      hard,
      observed,
    );
    console.log("\nchecks:");
    for (const line of [
      `  answered by: ${observed.line}`,
      ...listed("errors", errors),
      `  late answers: ${late}`,
      ...listed("answers differing from suggest's", checks.differing),
      ...listed("names that aren't a card's", checks.notCards),
      ...listed("starts of a name finding no name starting so", checks.badStarts),
      ...listed("starts of a name read as search syntax", checks.syntaxStarts),
      `  golden-list texts with no names: ${checks.emptyGolden}`,
    ]) {
      console.log(line);
    }

    const verdict = (kind: Kind) => {
      const p95s = runs
        .filter((run) => run.kind === kind)
        .map((run) => nearestRankPercentile(run, 95));
      const worst = Math.max(...p95s);
      return `${kind} p95 at most ${ms(worst)} ms: ${worst < TARGET_P95_MS ? "under" : "over"} the ${TARGET_P95_MS} ms target`;
    };
    console.log(`\n${verdict("warm")}; ${verdict("cold")}`);
    return exitCode;
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`bench:suggest: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
