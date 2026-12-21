import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { readsBefore, rows, type Db } from "@/db/query";
import { search } from "@/db/search/engine";
import { readSearchList, type ListedSearch } from "@/db/search/side-by-side";
import { getSearchDaemon } from "@/lib/env";
import { unclosedOf } from "@/lib/search/reader";
import { errorMessage } from "@/lib/error-message";
import {
  countReplies,
  readerCounts,
  describeSearchConfig,
  nearestRankPercentile,
} from "./suggest-bench";

const JIT_READ_MS = 10_000;
export const BENCH_AREA = { place: { lat: 36.154, lng: -95.9928 }, miles: 30 };

interface List {
  label: string;
  texts: string[];
}

interface Timed {
  medians: number[];
  errors: string[];
  timedOut: number;
  refused: number;
  noCards: number;
  replies: number | null;
}

function searchText({ query, unique, includeExtras }: ListedSearch): string {
  const words = [includeExtras ? "include:extras" : "", unique ? `unique:${unique}` : ""];
  const options = words.filter(Boolean).join(" ");
  if (options === "") return query;
  return unclosedOf(query) ? `${options} ${query}` : `${query} ${options}`;
}

async function readLists(): Promise<List[]> {
  const read = (name: string) => readFile(new URL(name, import.meta.url), "utf8");
  const lines = async (file: string) => (await read(file)).split(/\r?\n/).filter(Boolean);
  const names = await lines("./bench/card-names.txt");
  const syntax = readSearchList(await read("./side-by-side.txt"));
  return [
    { label: "card names", texts: names.map((name) => name.toLowerCase()) },
    { label: "syntax", texts: syntax.map(searchText) },
    { label: "broad", texts: await lines("./bench/broad-searches.txt") },
  ];
}

// readsBefore sets jit for each timed read, whatever the database says. So read jit
// through readsBefore too, and the label says what the timed reads ran with.
export async function readJit(db: Db): Promise<string> {
  const read = readsBefore(db, performance.now() + JIT_READ_MS);
  const [setting] = await read((tx) => rows<{ jit: string }>(tx, sql`SHOW jit`));
  return setting!.jit;
}

export function wholeNumber(flag: string, text: string): number {
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new TypeError(`--${flag} takes a whole number from 1, not ${text}`);
  }
  return number;
}

const ms = (value: number) => `${value.toFixed(1)} ms`;

export function timesSummary(times: number[]): string {
  if (times.length === 0) return "no times";
  const at = (p: number) => ms(nearestRankPercentile({ times }, p));
  return `p50 ${at(50)}, p95 ${at(95)}, p99 ${at(99)}, max ${at(100)}`;
}

async function timeList(db: Db, texts: string[], runs: number): Promise<Timed> {
  const daemon = getSearchDaemon();
  const servedBefore = await readerCounts(daemon);
  const perText: number[][] = texts.map(() => []);
  const errors: string[] = [];
  let timedOut = 0;
  let refused = 0;
  let noCards = 0;
  for (let run = 0; run < runs; run++) {
    for (const [place, text] of texts.entries()) {
      const started = performance.now();
      try {
        const result = await search(db, { text, area: BENCH_AREA, page: 1 });
        perText[place]!.push(performance.now() - started);
        if (!result.ok && result.refusal === "timed-out") timedOut++;
        else if (run === 0 && !result.ok) refused++;
        else if (run === 0 && result.ok && result.total === 0) noCards++;
      } catch (error) {
        errors.push(`${JSON.stringify(text)}: ${errorMessage(error)}`);
      }
    }
  }
  const servedAfter = await readerCounts(daemon);
  const medians = perText
    .filter((times) => times.length > 0)
    .map((times) => nearestRankPercentile({ times }, 50));
  const replies = countReplies(servedBefore, servedAfter);
  return { medians, errors, timedOut, refused, noCards, replies };
}

function answeredBy({ replies }: Timed): string {
  const daemon = getSearchDaemon();
  if (!daemon) return "answered by Postgres";
  const off = daemon.fallback === "off";
  if (replies === null) {
    return off
      ? "daemon stats unavailable (LCB_SEARCH_FALLBACK=off)"
      : "daemon stats unavailable (stderr shows any fallback)";
  }
  if (daemon.standby) return `${replies} daemon replies observed across both addresses`;
  if (replies === 0)
    return off ? "the daemon sent 0 replies" : "the daemon sent 0 replies, so Postgres answered";
  if (off) return `answered by the daemon, ${replies} replies`;
  return `the daemon sent ${replies} replies`;
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "5" } } });
  const runs = wholeNumber("runs", values.runs);
  const lists = await readLists();
  const db = getDb();
  try {
    const jit = await readJit(db);
    console.log(`search configured: ${describeSearchConfig()}`);
    if (getSearchDaemon()?.fallback === "postgres") {
      console.log(
        "the daemon's replies count busy and error replies too; a fallback to Postgres warns on stderr",
      );
    }
    console.log(
      `times are each search's median over ${runs === 1 ? "1 run" : `${runs} runs`}, within ${BENCH_AREA.miles} miles of the benchmark point`,
    );
    await search(db, { text: "lightning bolt", area: BENCH_AREA });
    let errors = 0;
    for (const { label, texts } of lists) {
      const timed = await timeList(db, texts, runs);
      errors += timed.errors.length;
      const cells = [
        `${label}: ${texts.length} searches`,
        timesSummary(timed.medians),
        `${timed.errors.length} errors`,
        `${timed.timedOut} timed out`,
        `${timed.refused} refused`,
        `${timed.noCards} with no cards`,
        `jit ${jit} in Postgres reads`,
        answeredBy(timed),
      ];
      console.log(cells.join(", "));
      for (const error of timed.errors.slice(0, 3)) console.error(`  ${error}`);
    }
    return errors === 0 ? 0 : 1;
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(`bench:search: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
