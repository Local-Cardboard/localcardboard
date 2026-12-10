import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rows, type Db } from "@/db/query";
import { search } from "@/db/search/engine";
import { readSearchList } from "@/db/search/side-by-side";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { daemonServed, describeSearchConfig, nearestRankPercentile } from "./suggest-bench";

export const TULSA = { place: { lat: 36.154, lng: -95.9928 }, miles: 30 };
const BROAD = [
  "t:creature",
  "c:r",
  "o:draw",
  "t:land",
  "mv>=3",
  "is:commander",
  "f:commander",
  "r:rare",
  "-t:creature",
  "a",
];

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

async function readLists(): Promise<List[]> {
  const read = (name: string) => readFile(new URL(name, import.meta.url), "utf8");
  const names = (await read("./bench/card-names.txt")).split("\n").filter(Boolean);
  const syntax = readSearchList(await read("./side-by-side.txt"));
  return [
    { label: "card names", texts: names.map((name) => name.toLowerCase()) },
    { label: "syntax", texts: syntax.map(({ query }) => query) },
    { label: "broad", texts: BROAD },
  ];
}

export async function readJit(db: Db): Promise<string> {
  const [setting] = await rows<{ jit: string }>(db, sql`SHOW jit`);
  return setting!.jit;
}

export function wholeNumber(flag: string, text: string): number {
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new TypeError(`--${flag} takes a whole number from 1, not ${text}`);
  }
  return number;
}

export const ms = (value: number) => `${value.toFixed(1)} ms`;

export const percentiles = (times: number[]) =>
  [50, 95, 99].map((p) => `p${p} ${ms(nearestRankPercentile({ times }, p))}`).join(", ");

async function timeList(db: Db, texts: string[], runs: number): Promise<Timed> {
  const socket = getSearchDaemon()?.socket;
  const servedBefore = socket ? await daemonServed(socket) : null;
  const perText: number[][] = texts.map(() => []);
  const errors: string[] = [];
  let timedOut = 0;
  let refused = 0;
  let noCards = 0;
  for (let run = 0; run < runs; run++) {
    for (const [place, text] of texts.entries()) {
      const started = performance.now();
      try {
        const result = await search(db, { text, area: TULSA, page: 1 });
        perText[place]!.push(performance.now() - started);
        if (run > 0) continue;
        if (!result.ok && result.refusal === "timed-out") timedOut++;
        else if (!result.ok) refused++;
        else if (result.total === 0) noCards++;
      } catch (error) {
        errors.push(`${JSON.stringify(text)}: ${errorMessage(error)}`);
      }
    }
  }
  const servedAfter = socket ? await daemonServed(socket) : null;
  const medians = perText
    .filter((times) => times.length > 0)
    .map((times) => nearestRankPercentile({ times }, 50));
  // The first stats call is itself one of the daemon's replies.
  const replies =
    servedBefore === null || servedAfter === null ? null : servedAfter - servedBefore - 1;
  return { medians, errors, timedOut, refused, noCards, replies };
}

function answeredBy(timed: Timed): string {
  if (!getSearchDaemon()) return "Postgres";
  if (timed.replies === null) return "Postgres, the daemon was unreachable";
  if (timed.replies === 0) return "Postgres, the daemon sent 0 replies";
  return `the daemon, ${timed.replies} replies`;
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "5" } } });
  const runs = wholeNumber("runs", values.runs);
  const lists = await readLists();
  const db = getDb();
  try {
    const jit = await readJit(db);
    console.log(`search configured: ${describeSearchConfig()}`);
    console.log(
      `times are each search's median over ${runs === 1 ? "1 run" : `${runs} runs`}, in the search area around Tulsa`,
    );
    await search(db, { text: "lightning bolt", area: TULSA });
    let errors = 0;
    for (const { label, texts } of lists) {
      const timed = await timeList(db, texts, runs);
      errors += timed.errors.length;
      const cells = [
        `${label}: ${texts.length} searches`,
        percentiles(timed.medians),
        `max ${ms(Math.max(...timed.medians))}`,
        `${timed.errors.length} errors`,
        `${timed.timedOut} timed out`,
        `${timed.refused} refused`,
        `${timed.noCards} with no cards`,
        `jit ${jit}`,
        `answered by ${answeredBy(timed)}`,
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
