import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, expect, vi } from "vitest";
import { rows, type Db, type TimedRead } from "@/db/query";
import { prepareSqlSearch, search } from "@/db/search/engine";
import { isShown } from "@/db/shown-printings";
import { openTestDatabase, resetScryfall, resetShops, resetTags, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import {
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";

// What the search word properties share: made-up printings known by a number, and the
// printings a search finds on Postgres and through the search daemon.

export type Fields = Record<string, unknown>;

export const oracleIdOf = (card: number) => syntheticId(0x1_0000 + card);
export const artIdOf = (picture: number) => syntheticId(0x2_0000 + picture);
export const numberOf = (scryfallId: string) => Number.parseInt(scryfallId.slice(-12), 16);

export const printing = (n: number, changes: Fields = {}): Fields => ({
  id: syntheticId(n),
  oracle_id: oracleIdOf(n),
  name: `Card ${n}`,
  layout: "normal",
  set: "one",
  set_id: syntheticId(0x3_0000),
  set_name: "Set One",
  collector_number: `${n}`,
  lang: "en",
  released_at: "2020-01-01",
  rarity: "common",
  finishes: ["nonfoil", "foil"],
  games: ["paper"],
  legalities: { vintage: "legal" },
  border_color: "black",
  frame: "2015",
  digital: false,
  colors: [],
  color_identity: [],
  cmc: 1,
  type_line: "Creature",
  oracle_text: "",
  keywords: [],
  ...changes,
});

export async function insertPrintings(db: Db, printings: readonly Fields[]): Promise<void> {
  const list = JSON.stringify(printings);
  await db.execute(sql`INSERT INTO card_printing (data)
    SELECT value FROM jsonb_array_elements(${list}::text::jsonb)`);
}

class Undo extends Error {}

/** Runs `work` in a transaction that leaves nothing behind. */
export async function undone(db: Db, work: (tx: Db) => Promise<void>): Promise<void> {
  const undo = new Undo();
  await db
    .transaction(async (tx) => {
      await work(tx);
      throw undo;
    })
    .catch((error: unknown) => {
      if (error !== undo) throw error;
    });
}

/** The printings found, by number, or why there are none, and each warning. */
export interface Found {
  printings: number[] | string;
  warnings: string[];
}

interface Asked {
  extras?: boolean;
  /** An order: or direction:, which brackets can't hold. */
  options?: string;
  hiddenTags?: readonly string[];
}

const asked = (text: string, { extras = true, options = "" }: Asked = {}) =>
  `(${text})${extras ? " include:extras" : ""} unique:prints include:unstocked ${options}`.trim();

const hiddenBy = ({ hiddenTags = [] }: Asked = {}) => ({ hiddenTags });

const ascending = (numbers: Iterable<number>) => [...new Set(numbers)].sort((a, b) => a - b);

export const found = (printings: Iterable<number>, warnings: string[] = []): Found => ({
  printings: ascending(printings),
  warnings,
});

/** What each search finds on Postgres, all in one statement. */
export async function onPostgres(
  db: Db,
  texts: readonly string[],
  options?: Asked,
): Promise<Found[]> {
  const read: TimedRead = (query, how) => (how?.recoverable ? db.transaction(query) : query(db));
  const prepared = [];
  for (const text of texts) {
    prepared.push(await prepareSqlSearch(read, asked(text, options), hiddenBy(options)));
  }
  const tests = prepared.map((each) =>
    each.ok ? sql`(((${each.printing}) AND ${each.extras}) IS TRUE)::int` : sql`0`,
  );
  const matching: number[][] = prepared.map(() => []);
  // Postgres takes at most 100 arguments.
  for (let from = 0; from < tests.length; from += 50) {
    const some = sql.join(tests.slice(from, from + 50), sql`, `);
    const matches = await rows<{ id: string; found: string }>(
      db,
      sql`SELECT scryfall_id::text AS id, concat(${some}) AS found
        FROM card_printing WHERE ${isShown}`,
    );
    for (const { id, found: marks } of matches) {
      [...marks].forEach((mark, k) => mark === "1" && matching[from + k]!.push(numberOf(id)));
    }
  }
  return prepared.map((each, k) => ({
    printings: each.ok ? ascending(matching[k]!) : each.refusal,
    warnings: each.warnings.map((warning) => warning.reason),
  }));
}

/** The whole search, as a player's request runs it, in the order it lists the printings. */
export async function listed(db: Db, text: string, options?: Asked) {
  const typed = asked(text, options);
  const result = await search(db, { text: typed, pageSize: 5_000, ...hiddenBy(options) });
  return {
    printings: result.ok
      ? result.cards.map((card) => numberOf(card.printing.scryfallId))
      : result.refusal,
    warnings: result.warnings.map((warning) => warning.reason),
  };
}

type Reader = (text: string, options?: Asked) => Promise<Found>;

export interface Engines {
  readonly db: Db;
  /** The full search on Postgres, then through the daemon where it can run. */
  each(work: (reader: Reader, name: string) => Promise<void>): Promise<void>;
  /**
   * Both engines find these printings, with these warnings, for each search. `copies` runs
   * the whole search on Postgres too, which the words that test a shop's copy need.
   */
  expectFound(
    expected: readonly (readonly [text: string, found: Found])[],
    options?: Asked & { copies?: boolean },
  ): Promise<void>;
}

/** Loads the printings once, on Postgres and in a search daemon's snapshot of them. */
export function searchEngines(
  file: string,
  load: (database: TestDatabase) => Promise<void>,
): Engines {
  const gate = daemonTestGate(file);
  let database: TestDatabase;
  let daemon: RunningDaemon | undefined;

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    await resetTags(database);
    await load(database);
    // Without them Postgres expects large tables and compiles each query first.
    await database.db.execute(sql`ANALYZE`);
    if (gate.skip) return;
    daemon = await startSearchDaemon(gate.requireBinary(), "lcb-words-b-");
    await verified(database, daemon.checkedGeneration());
  });

  afterAll(async () => {
    try {
      await daemon?.stop();
      await database.db.execute(sql`DELETE FROM search_publication`);
    } finally {
      await database.close();
    }
  });

  const throughDaemon = async <T>(work: () => Promise<T>): Promise<T> => {
    vi.stubEnv("LCB_SEARCH_SOCKET", daemon!.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    try {
      return await work();
    } finally {
      vi.unstubAllEnvs();
    }
  };
  const onlyPostgres = async <T>(work: () => Promise<T>): Promise<T> => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    try {
      return await work();
    } finally {
      vi.unstubAllEnvs();
    }
  };
  const read: Reader = (text, options) => listed(database.db, text, options);

  return {
    get db() {
      return database.db;
    },
    async each(work) {
      await onlyPostgres(() => work(read, "Postgres"));
      if (daemon) await throughDaemon(() => work(read, "the search daemon"));
    },
    async expectFound(expected, options) {
      const texts = expected.map(([text]) => text);
      const wanted = Object.fromEntries(expected);
      const onEach = (all: Found[]) => Object.fromEntries(texts.map((text, k) => [text, all[k]]));
      const oneByOne = async () => {
        const all: Found[] = [];
        for (const text of texts) {
          const { printings, warnings } = await read(text, options);
          const inOrder = typeof printings === "string" ? printings : ascending(printings);
          all.push({ printings: inOrder, warnings });
        }
        return all;
      };
      const answers = options?.copies
        ? await onlyPostgres(oneByOne)
        : await onPostgres(database.db, texts, options);
      expect(onEach(answers), "Postgres").toEqual(wanted);
      if (!daemon) return;
      expect(onEach(await throughDaemon(oneByOne)), "the search daemon").toEqual(wanted);
    },
  };
}

const dialect = new PgDialect();
export const statement = (query: SQL): string => dialect.sqlToQuery(query).sql;

// Compares two decimals as written, exactly. "Infinity" is above every number.
export function compareDecimals(a: string, b: string): number {
  if (a === b) return 0;
  if (a === "Infinity") return 1;
  if (b === "Infinity") return -1;
  const scaled = (text: string) => {
    const [, sign, whole, fraction = ""] = /^(-?)(\d*)(?:\.(\d*))?$/.exec(text)!;
    return {
      value: BigInt(`${whole}${fraction}` || "0") * (sign ? -1n : 1n),
      places: fraction.length,
    };
  };
  const [x, y] = [scaled(a), scaled(b)];
  const places = Math.max(x.places, y.places);
  const left = x.value * 10n ** BigInt(places - x.places);
  const right = y.value * 10n ** BigInt(places - y.places);
  return left < right ? -1 : left > right ? 1 : 0;
}

export const COMPARISONS = [":", "=", "!=", "<", "<=", ">", ">="] as const;
export type Compared = (typeof COMPARISONS)[number];

export function holds(comparison: Compared, order: number): boolean {
  switch (comparison) {
    case ":":
    case "=":
      return order === 0;
    case "!=":
      return order !== 0;
    case "<":
      return order < 0;
    case "<=":
      return order <= 0;
    case ">":
      return order > 0;
    case ">=":
      return order >= 0;
  }
}
