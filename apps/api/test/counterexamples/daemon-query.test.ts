import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
} from "../search-daemon-fixture";
import { importSnapshot, loadPrintings, suggestSetLines } from "../search-fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";

// Searches that find other cards when the search daemon answers than when Postgres does.
// Each it.fails goes red once its engine is fixed.

// Cards by name, with their collector numbers.
const NUMBERED = { "Number 3": "3", "Number 12": "12", "Number A": "A" };

// A card like none that exists.
const TENTHS = "Tenths to add";

type Name = keyof typeof NUMBERED | typeof TENTHS;
type Engine = "Postgres" | "the daemon";

interface Law {
  law: string;
  text: string;
  finds: Name[];
  wrong: Engine;
}

const LAWS: Law[] = [
  // Every key of these orders turns round with the direction (#142, #164). Postgres keeps a
  // collector number with no digit last both ways (NULLS in src/db/search/order.ts).
  ...["set", "released"].map((order) => ({
    law: `reverses order:${order} for a collector number with no digit too`,
    text: `number order:${order} direction:desc`,
    finds: ["Number A", "Number 12", "Number 3"] as Name[],
    wrong: "Postgres" as const,
  })),
  // The daemon adds doubles, so 0.1 and 0.2 make a little over 0.3. It stays so because
  // rounding every total slows pt searches, and real cards have halves at most, which add
  // exactly.
  { law: "adds 0.1 and 0.2 as decimals", text: "powtou=0.3", finds: [TENTHS], wrong: "the daemon" },
];

const gate = daemonTestGate("test/counterexamples/daemon-query.test.ts");

type Found = { names: string[]; warnings: string[] } | { problem: string };
const found: Record<Engine, Map<string, Found>> = {
  Postgres: new Map(),
  "the daemon": new Map(),
};
const CONTROL = "number order:set direction:asc";
const LONG_NUMBER_SEARCHES = ["cn:2147483648", "new:art"];

let database: TestDatabase;

async function finds(socket: string, text: string): Promise<Found> {
  vi.stubEnv("LCB_SEARCH_SOCKET", socket);
  vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  try {
    const result = await search(database.db, { text, includeUnstocked: true, pageSize: 60 });
    if (!result.ok) return { problem: result.refusal };
    return {
      names: result.cards.map((card) => card.name),
      warnings: result.warnings.map((warning) => warning.reason),
    };
  } catch (error) {
    return { problem: String((error as Error).cause) };
  } finally {
    vi.unstubAllEnvs();
  }
}

// Every search runs here, so a test below can only fail on what a search found.
beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  if (!gate.skip) {
    await importSnapshot(database, {
      sets: suggestSetLines,
      printings: [
        ...Object.entries(NUMBERED).map(([name, collector_number], k) =>
          syntheticPrinting(k + 1, { name, oracle_id: syntheticId(1_001 + k), collector_number }),
        ),
        syntheticPrinting(100, {
          name: TENTHS,
          oracle_id: syntheticId(1_100),
          type_line: "Creature — Elf",
          power: "0.1",
          toughness: "0.2",
        }),
      ],
    });
    const daemon = await startSearchDaemon(gate.requireBinary(), "lcb-counterexamples-");
    try {
      await verified(database, daemon.checkedGeneration());
      for (const text of [CONTROL, ...LAWS.map((law) => law.text)]) {
        found.Postgres.set(text, await finds("", text));
        found["the daemon"].set(text, await finds(daemon.socket, text));
      }
    } finally {
      await daemon.stop();
    }
  }
  await resetScryfall(database);
  await loadPrintings(database, [
    syntheticPrinting(1, { name: "Long Number", collector_number: "2147483648" }),
  ]);
  for (const text of LONG_NUMBER_SEARCHES) found.Postgres.set(text, await finds("", text));
});

afterAll(() => closeDaemonDatabase(database));

describe.skipIf(gate.skip).each(["Postgres", "the daemon"] as const)("%s", (engine) => {
  const isRight = ({ text, finds }: Law) =>
    expect(found[engine].get(text)).toEqual({ names: finds, warnings: [] });

  it("orders collector numbers", () => {
    expect(found[engine].get(CONTROL)).toEqual({ names: Object.keys(NUMBERED), warnings: [] });
  });

  it.each(LAWS.filter((law) => law.wrong !== engine))("$law", isRight);
  it.fails.each(LAWS.filter((law) => law.wrong === engine))("$law", isRight);
});

// The new: words read the first digits of a collector number as an int4 (firstWith in
// src/db/search/printing-words.ts), though the number is free text.
describe("a printing whose collector number starts with more digits than an int4 holds", () => {
  const isFound = (text: string) =>
    expect(found.Postgres.get(text)).toEqual({ names: ["Long Number"], warnings: [] });

  it("is found by its number", () => isFound("cn:2147483648"));
  it.fails("doesn't stop a search for new art", () => isFound("new:art"));
});
