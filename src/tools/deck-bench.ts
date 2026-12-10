import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { checkDeck } from "@/lib/deck/check";
import type { DeckList } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { errorMessage } from "@/lib/error-message";
import { ms, percentiles, readJit, wholeNumber } from "./search-bench";

const TULSA = { place: { lat: 36.154, lng: -95.9928 }, miles: 30 };
const DECKS = ["deck-16.txt", "deck-65.txt", "deck-300.txt"];

// One at a time for a number of checks, or many at once until a deadline.
type Pace = { atOnce: 1; runs: number } | { atOnce: number; seconds: number };

interface Timed {
  times: number[];
  errors: string[];
  timedOut: number;
  found: string;
  seconds: number;
}

function readPace(): Pace {
  const { values } = parseArgs({
    options: {
      runs: { type: "string" },
      "at-once": { type: "string" },
      seconds: { type: "string" },
    },
  });
  const atOnce = values["at-once"];
  if (atOnce === undefined && values.seconds === undefined) {
    return { atOnce: 1, runs: wholeNumber("runs", values.runs ?? "30") };
  }
  if (atOnce === undefined || values.seconds === undefined) {
    throw new Error("--at-once and --seconds go together");
  }
  if (values.runs !== undefined) throw new Error("--runs counts checks one at a time: drop it");
  return {
    atOnce: wholeNumber("at-once", atOnce),
    seconds: wholeNumber("seconds", values.seconds),
  };
}

async function readDeck(file: string): Promise<DeckList> {
  const read = readPastedDeck(await readFile(new URL(`./bench/${file}`, import.meta.url), "utf8"));
  if (!read.ok) throw new Error(`${file}: ${read.message}`);
  return read.deck;
}

async function timeChecks(db: Db, deck: DeckList, pace: Pace): Promise<Timed> {
  const timed: Timed = { times: [], errors: [], timedOut: 0, found: "unknown", seconds: 0 };
  const started = performance.now();
  const until = "seconds" in pace ? started + pace.seconds * 1000 : Infinity;
  let begun = 0;
  const more = () => ("runs" in pace ? begun < pace.runs : performance.now() < until);
  const checker = async () => {
    while (more()) {
      begun++;
      const checkStarted = performance.now();
      try {
        const check = await checkDeck(db, deck, { area: TULSA });
        timed.times.push(performance.now() - checkStarted);
        if (!check.ok) {
          timed.timedOut++;
          continue;
        }
        const found = check.entries.filter(({ card }) => card.found === "card").length;
        timed.found = `${found} of ${check.entries.length} entries`;
      } catch (error) {
        timed.errors.push(errorMessage(error));
      }
    }
  };
  await Promise.all(Array.from({ length: pace.atOnce }, checker));
  timed.seconds = (performance.now() - started) / 1000;
  return timed;
}

async function main(): Promise<number> {
  const pace = readPace();
  const decks = await Promise.all(DECKS.map(readDeck));
  const db = getDb();
  try {
    const jit = await readJit(db);
    const paced =
      "runs" in pace
        ? `${pace.runs} checks of each deck, one at a time`
        : `${pace.atOnce} checks at once for ${pace.seconds} s on each deck`;
    console.log(`${paced}, in the search area around Tulsa`);
    let errors = 0;
    for (const deck of decks) {
      await checkDeck(db, deck, { area: TULSA });
      const timed = await timeChecks(db, deck, pace);
      errors += timed.errors.length;
      const answered = timed.times.length;
      const cells = [
        `${deck.entries.length} entries: ${answered} checks`,
        answered > 0 ? percentiles(timed.times) : "no times",
        answered > 0 ? `max ${ms(Math.max(...timed.times))}` : undefined,
        `${(answered / timed.seconds).toFixed(1)} checks a second`,
        `${timed.errors.length} errors`,
        `${timed.timedOut} timed out`,
        `found ${timed.found}`,
        `jit ${jit}`,
        "answered by Postgres (the deck check never asks the daemon)",
      ];
      console.log(cells.filter((cell) => cell !== undefined).join(", "));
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
    console.error(`bench:deck: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
