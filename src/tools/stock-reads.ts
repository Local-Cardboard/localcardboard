// Times the stock module's reads on the database DATABASE_URL names, with a search area
// and without, and prints how Postgres read the stock for each (LOC-60, decision 134).
// It only reads. Run it on a copy of the development database (the verify-localcardboard
// skill's `launch`), on an idle machine, and run it again after a change to compare:
//   PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///<copy> npm run stock-reads
//   ... npm run stock-reads -- --runs 9      more timed runs of each read (5 by default)
//
// The reads: the deck check (checkDeck) and its stock read (cardsStock) on the counted
// cards of test/fixtures/moxfield-deck.json, cardsStock on its first 3 cards, and a card's
// stock (cardStock) for Plains, with 833 shown printings. The area is the deck
// command's usage example, 15 miles around downtown Tulsa. Each read runs once untimed,
// then --runs times; a line gives the median and range in ms, the share of the machine's
// CPU time that went to anything while it ran (the timings are worth little past about
// 10%), and the lines the read returned. Each stock read is then run once under EXPLAIN
// ANALYZE, for each of its table scans: the rows Postgres expected and found on each pass,
// and the rows it looked at on all of them.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db/client";
import type { Area } from "@/db/geography";
import { rows, type Db } from "@/db/query";
import { cardsStock, cardStock } from "@/db/stock";
import { findWrittenCards } from "@/db/written-cards";
import { checkDeck } from "@/lib/deck/check";
import { includedSections } from "@/lib/deck/deck-list";
import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";

const DECK_FILE = "test/fixtures/moxfield-deck.json";
const AREA: Area = { place: { lat: 36.154, lng: -95.9928 }, miles: 15 };

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Plan Rows": number;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  Plans?: PlanNode[];
}

function nodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodes)];
}

// Each of a plan's table scans: the rows Postgres expected and found on each pass, and the
// rows it looked at on all of them.
function describePlan(plan: PlanNode): string[] {
  return nodes(plan).flatMap((node) => {
    const table = node["Relation Name"];
    if (table === undefined) return [];
    const looked =
      (node["Actual Rows"] +
        (node["Rows Removed by Filter"] ?? 0) +
        (node["Rows Removed by Index Recheck"] ?? 0)) *
      node["Actual Loops"];
    const index = node["Index Name"] ? ` using ${node["Index Name"]}` : "";
    const passes = node["Actual Loops"] === 1 ? "" : `, ${node["Actual Loops"]} passes`;
    const found = Math.round(node["Actual Rows"]);
    return [
      `${table}: ${node["Node Type"]}${index}${passes}, expected ${node["Plan Rows"]} a pass, ` +
        `found ${found}, looked at ${Math.round(looked)}`,
    ];
  });
}

// The database's plan for each statement `read` sends, run under EXPLAIN ANALYZE.
async function explained(db: Db, read: (db: Db) => Promise<unknown>): Promise<string[]> {
  const found: string[] = [];
  const explaining = new Proxy(db, {
    get(target, key, receiver) {
      if (key !== "execute") return Reflect.get(target, key, receiver);
      return async (query: SQL) => {
        const explain = sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`;
        const [result] = await rows<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(target, explain);
        found.push(...describePlan(result!["QUERY PLAN"][0].Plan));
        return target.execute(query);
      };
    },
  });
  await read(explaining);
  return found;
}

// The machine's CPU time so far, busy and idle, from /proc/stat.
function cpuTimes(): { busy: number; idle: number } {
  const [, ...fields] = readFileSync("/proc/stat", "utf8").split("\n")[0]!.trim().split(/\s+/);
  const [user, nice, system, idle, iowait, irq, softirq] = fields.map(Number);
  return { busy: user! + nice! + system! + irq! + softirq!, idle: idle! + iowait! };
}

async function timed(runs: number, read: () => Promise<number>, what: string): Promise<string> {
  const returned = await read();
  const before = cpuTimes();
  const times: number[] = [];
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    await read();
    times.push(performance.now() - start);
  }
  const after = cpuTimes();
  const busy = after.busy - before.busy;
  const share = Math.round((100 * busy) / (busy + after.idle - before.idle));
  times.sort((a, b) => a - b);
  const ms = (time: number) => time.toFixed(1);
  const median = ms(times[Math.floor(times.length / 2)]!);
  return `${median} ms (${ms(times[0]!)} to ${ms(times.at(-1)!)}), CPU ${share}% busy, ${returned} ${what}`;
}

const { values } = parseArgs({ options: { runs: { type: "string", default: "5" } } });
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs takes a whole number above 0");

const db = getDb();
try {
  const read = readMoxfieldDeck(JSON.parse(readFileSync(DECK_FILE, "utf8")));
  if (!read.ok) throw new Error(read.message);
  const deck = read.deck;
  const sections = includedSections();
  const counted = deck.entries.filter(({ section }) => sections.has(section));
  const cards = await findWrittenCards(db, counted);
  const keys = [...new Set(cards.flatMap((card) => (card.found === "card" ? [card.cardKey] : [])))];
  const [plains] = await rows<{ key: string }>(
    db,
    sql`SELECT oracle_id::text AS key FROM card_printing WHERE name = 'Plains' LIMIT 1`,
  );
  if (!plains) throw new Error("no Plains in this database");
  const stockReads: [string, (db: Db, area?: Area) => Promise<number>][] = [
    [
      `cardsStock, ${keys.length} cards`,
      async (db, area) => (await cardsStock(db, keys, { area })).copies.length,
    ],
    [
      "cardsStock, 3 cards",
      async (db, area) => (await cardsStock(db, keys.slice(0, 3), { area })).copies.length,
    ],
    ["cardStock, Plains", async (db, area) => (await cardStock(db, plains.key, { area })).length],
  ];
  for (const area of [AREA, undefined]) {
    const where = area ? "with the area" : "without an area";
    const check = async () => {
      const result = await checkDeck(db, deck, { area });
      if (!result.ok) throw new Error(`the deck check refused: ${result.refusal}`);
      return result.cover.shops.length;
    };
    console.log(`checkDeck, ${where}: ${await timed(runs, check, "shops ranked")}`);
    for (const [name, stockRead] of stockReads) {
      console.log(`${name}, ${where}: ${await timed(runs, () => stockRead(db, area), "lines")}`);
      for (const line of await explained(db, (db) => stockRead(db, area))) {
        console.log(`  ${line}`);
      }
    }
  }
} finally {
  await db.$client.end();
}
