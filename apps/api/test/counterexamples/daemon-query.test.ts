import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
} from "../search-daemon-fixture";
import { importSnapshot, suggestSetLines } from "../search-fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";

// Searches that find other cards when the search daemon answers than when Postgres does.
// Each it.fails goes red once its engine is fixed.

// A card like none that exists.
const TENTHS = "Tenths to add";

type Engine = "Postgres" | "the daemon";

interface Law {
  law: string;
  text: string;
  finds: string[];
  wrong: Engine;
}

const LAWS: Law[] = [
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
const CONTROL = "pow<1";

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
});

afterAll(() => closeDaemonDatabase(database));

describe.skipIf(gate.skip).each(["Postgres", "the daemon"] as const)("%s", (engine) => {
  const isRight = ({ text, finds }: Law) =>
    expect(found[engine].get(text)).toEqual({ names: finds, warnings: [] });

  it("compares a power", () => {
    expect(found[engine].get(CONTROL)).toEqual({ names: [TENTHS], warnings: [] });
  });

  it.each(LAWS.filter((law) => law.wrong !== engine))("$law", isRight);
  it.fails.each(LAWS.filter((law) => law.wrong === engine))("$law", isRight);
});
