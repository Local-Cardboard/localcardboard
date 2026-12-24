// Claims: what the daemon client reads from a typed term means the same to Postgres. Every
// closed term a player can type has its condition in the snapshot, the one Postgres uses
// whatever else was searched for. Writing the snapshot's values into its SQL changes nothing.
// The colour tables, day numbers and timeouts equal what Postgres computes. A stock refresh
// rewrites all the snapshot keeps of shops and stock.
// Bounds: every closed word, spelling, value and comparison, every query and condition of the
// snapshot plan, and every colour term against every byte, null and pairs of faces. Days are
// the ends of the months of 1600 to 2400 and timeouts the edges of the units Postgres prints.
// LCB_PROOFS=full tries every pair of faces and every day of the years 0 to 9999.
// Stands for: src/db/search/closed-sql.ts, daemon-ops.ts (closedKey, truthTable, dayOfIso),
// daemon-search.ts (Query) and src/db/query.ts (timeoutBefore).
import { sql, SQL } from "drizzle-orm";
import { PgAsyncTransaction, PgDialect } from "drizzle-orm/pg-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readsBefore, rows, type Db } from "@/db/query";
import { snapshotPlan, stockPlan } from "@/db/search/closed-sql";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { CLOSED_WORDS, dayOfIso } from "@/db/search/daemon-ops";
import { searchWithTimeLimit, termCondition } from "@/db/search/engine";
import type { SearchContext } from "@/db/search/word-group";
import { COLOUR_BITS } from "@/lib/search/colours";
import { readSearch, type Comparison, type Term } from "@/lib/search/reader";
import { asNameWord, resolveSearchWord, searchWords } from "@/lib/search/words";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import {
  cardShapeLines,
  criteriaLines,
  flagLines,
  frameLines,
  layoutLines,
  loadPrintings,
  lookLines,
  manaLines,
  searchLines,
  statsLines,
  textLines,
} from "../search-fixtures";
import { recordRequests, standInDatabase } from "./stand-in-search";

const full = process.env.LCB_PROOFS === "full";

type Config = Parameters<SQL["toQuery"]>[0];

// The plan, with the query behind each text and the settings its texts are written with.
function planWithQueries() {
  const seen: { query: SQL; config: Config }[] = [];
  const { toQuery } = SQL.prototype;
  const spy = vi.spyOn(SQL.prototype, "toQuery").mockImplementation(function (this: SQL, config) {
    seen.push({ query: this, config });
    return toQuery.call(this, config);
  });
  const plan = snapshotPlan();
  spy.mockRestore();
  const names = Object.keys(plan.queries);
  const queries = names.map((name, k) => ({
    name,
    text: plan.queries[name]!,
    query: seen[k]!.query,
  }));
  const terms = plan.terms.map((term, k) => ({
    name: term.key,
    text: term.sql,
    query: seen[names.length + k]!.query,
  }));
  return { queries, terms, render: (query: SQL) => query.toQuery(seen[0]!.config).sql };
}

const { queries, terms, render } = planWithQueries();
const COMPARISONS: Comparison[] = [":", "=", "!=", "<", "<=", ">", ">="];
const anywhere: SearchContext = { hiddenTags: [], area: undefined };

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  const lines = [
    ...[searchLines, statsLines, manaLines, textLines, lookLines, criteriaLines, layoutLines],
    ...[frameLines, flagLines, cardShapeLines],
  ].flat();
  const byId = new Map(lines.map((line) => [(JSON.parse(line) as { id: string }).id, line]));
  await loadPrintings(database, [...byId.values()]);
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

afterEach(() => {
  closeSearchDaemons();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const termsOf = (text: string) => {
  const reading = readSearch(text);
  return reading.ok ? reading.terms : [];
};

// What the client asks the daemon for a search of `texts`, one leaf for each text.
async function leavesFor(asked: ReturnType<typeof recordRequests>, texts: string[]) {
  const leaves: { p: Record<string, unknown> }[] = [];
  for (let k = 0; k < texts.length; k += 20) {
    const text = texts.slice(k, k + 20).join(" or ");
    const answer = await searchWithTimeLimit(standInDatabase(), { text }, 5_000, () => "postgres");
    expect(answer, text).toMatchObject({ ok: true });
    leaves.push(...(asked.at(-1)!.leaves as typeof leaves));
  }
  return leaves;
}

describe("a closed term", () => {
  const typedWords = Object.entries(searchWords).flatMap(([word, { aliases = [] }]) =>
    [word, ...aliases].filter((typed) => CLOSED_WORDS.has(resolveSearchWord(typed)!.word)),
  );
  const typedTerms = [...typedWords, "not"].flatMap((typed) => {
    const values = Object.keys(searchWords[resolveSearchWord(typed)!.word]!.values ?? {});
    const spelled = values.flatMap((value) => [value, value.toUpperCase()]);
    return spelled.flatMap((value) => COMPARISONS.map((cmp) => `${typed}${cmp}${value}`));
  });
  const searched = new Map<string, Term>();
  for (const text of typedTerms) {
    const [term, second] = termsOf(text);
    if (second || !term || term.treatment.kind !== "searched") continue;
    // A comparison the word doesn't take makes it a name word.
    if (CLOSED_WORDS.has(term.word) && !asNameWord(term)) searched.set(text, term);
  }

  // A stamp's condition leaves its value for Postgres to lower.
  const lowered = (text: string) =>
    text.replace(/lower\('(\w+)'\)/g, (_, value: string) => `'${value.toLowerCase()}'`);

  it("finds its own condition in the snapshot, however it is typed", async () => {
    const asked = recordRequests({ closedKeys: terms.map(({ name }) => name) });
    // One leaf serves the same term typed twice, so each goes in a search of its own word.
    const distinct = new Map<string, { text: string; term: Term }>();
    for (const [text, term] of searched) {
      const key = [term.word, term.comparison, term.form, term.typed, term.value].join("|");
      if (!distinct.has(key)) distinct.set(key, { text, term });
    }
    const typed = [...distinct.values()];
    const leaves = await leavesFor(
      asked,
      typed.map(({ text }) => text),
    );
    expect(leaves.length).toBe(typed.length);
    leaves.forEach(({ p }, k) => {
      const { text, term } = typed[k]!;
      if (p.op === "const") return;
      expect(p.op, text).toBe("closed");
      const planned = terms[p.k as number]!;
      const wanted = render(termCondition(term, "printing", anywhere));
      if (lowered(planned.text) !== lowered(wanted))
        throw new Error(`${text} is read as ${planned.name}`);
    });
    expect(new Set(leaves.map(({ p }) => p.k)).size).toBe(terms.length);
    expect(typed.length).toBeGreaterThan(2_000);
  });

  it("means the same whatever else is searched for, today and tomorrow", () => {
    const elsewhere: SearchContext & { narrowedByName: boolean } = {
      hiddenTags: [syntheticId(1)],
      area: { place: { lat: 41, lng: -73 }, miles: 5 },
      narrowedByName: true,
    };
    const clock = /current_|localtime|\bnow\(|_timestamp\(|timeofday|random|\bshop\b|stock_|\btag/i;
    for (const term of searched.values()) {
      const here = render(termCondition(term, "printing", anywhere));
      expect(render(termCondition(term, "printing", elsewhere))).toBe(here);
      expect(here).not.toMatch(clock);
    }
  });
});

describe("the snapshot plan", () => {
  const bound = (query: SQL) => database.rows<Record<string, unknown>>(query);
  const written = (text: string) => bound(sql.raw(text));

  it("reads the same rows with its values written in as with them bound", async () => {
    for (const { name, text, query } of queries) {
      const read = await written(text);
      expect(read, name).toEqual(await bound(query));
    }
    // The next test reads each value of every condition alone.
    const read = full ? terms : terms.filter((_, k) => k % 6 === 0);
    for (let k = 0; k < read.length; k += 48) {
      const some = read.slice(k, k + 48);
      const conditions = (each: (term: (typeof terms)[number]) => SQL) => {
        const columns = some.map((term, i) => {
          const name = sql.raw(`t${i}`);
          return sql`(${each(term)}) AS ${name}`;
        });
        return sql.join(columns, sql`, `);
      };
      const from = sql.raw(" FROM card_printing ORDER BY scryfall_id");
      const inline = conditions(({ text }) => sql.raw(text));
      const parameters = conditions(({ query }) => query);
      const cards = await bound(sql`SELECT ${inline}${from}`);
      expect(cards).toEqual(await bound(sql`SELECT ${parameters}${from}`));
      expect(cards.length).toBeGreaterThan(100);
    }
  });

  async function parameterTypes(tx: Db, text: string): Promise<string[]> {
    await tx.execute(sql.raw(`PREPARE planned AS ${text}`));
    const [prepared] = await rows<{ types: string[] }>(
      tx,
      sql`SELECT parameter_types::text[] AS types FROM pg_prepared_statements
        WHERE name = 'planned'`,
    );
    await tx.execute(sql`DEALLOCATE planned`);
    return prepared!.types;
  }

  it("gives each value written in the type and value it has when bound", async () => {
    const dialect = new PgDialect();
    const values = new Map<string, { type: string; value: unknown; name: string }>();
    const conditions = terms.map(({ name, query }) => ({
      name,
      query: sql`SELECT ${query} FROM card_printing`,
    }));
    const typesIn = new Map<string, string[]>();
    await database.db.transaction(async (tx) => {
      for (const { name, query } of [...queries, ...conditions]) {
        const { sql: text, params } = dialect.sqlToQuery(query);
        if (params.length === 0) continue;
        const types = typesIn.get(text) ?? (await parameterTypes(tx, text));
        typesIn.set(text, types);
        expect(types.length, name).toBe(params.length);
        params.forEach((value, k) => {
          values.set(JSON.stringify([types[k], value]), { type: types[k]!, value, name });
        });
      }
    });
    const same = [...values.values()].map(({ type, value }) => {
      const typed = sql.raw(`::${type}`);
      const text = sql.raw(render(sql`${sql.param(value)}`));
      // As text, since a jsonpath has no equality.
      const both = [text, sql`${sql.param(value)}`].map((each) => sql`(${each}${typed})::text`);
      return sql`${both[0]} IS NOT DISTINCT FROM ${both[1]}`;
    });
    expect(same.length).toBeGreaterThan(300);
    const [equal] = await bound(sql`SELECT ARRAY[${sql.join(same, sql`, `)}] AS each`);
    expect(new Set(equal!.each as boolean[])).toEqual(new Set([true]));
  });

  it("writes in text no quote, brace or backslash can change", async () => {
    const marks = ["\\", "'", '"', "{", "}", ",", " ", "N", "é"];
    let texts = [""];
    for (let length = 1; length <= 3; length++) {
      texts = [
        ...new Set([...texts, ...texts.flatMap((text) => marks.map((mark) => text + mark))]),
      ];
    }
    texts.push("NULL", "null", "1", "$1", "\n", "--", "/*");
    // One statement can hold 65,535 values, and an array of arrays is no text[].
    const one = sql.raw(texts.map((text) => `(${render(sql`${text}`)}::text)`).join(", "));
    const read = await bound(sql`SELECT value FROM (VALUES ${one}) AS written (value)`);
    expect(read.map(({ value }) => value)).toEqual(texts);
    const list = sql.raw(render(sql`${sql.param(texts)}`));
    const [{ items }] = (await bound(sql`SELECT ${list}::text[] AS items`)) as [
      { items: string[] },
    ];
    expect(items).toEqual(texts);
  });

  it("keeps shops and stock in the two parts a stock refresh rewrites", async () => {
    const tablesRead = async (text: string) => {
      const [plan] = await written(`EXPLAIN (FORMAT JSON) ${text}`);
      return new Set(JSON.stringify(plan).match(/(?<="Relation Name":")[^"]+/g));
    };
    const ofStock = ["shop", "stock_line", "stock_arrival"];
    const reading = [];
    for (const { name, text } of queries) {
      const tables = await tablesRead(text);
      if (ofStock.some((table) => tables.has(table) || text.includes(`"${table}"`))) {
        reading.push(name);
      }
    }
    expect(reading).toEqual(["shops", "lines"]);
    for (const { name, text } of terms) {
      expect(text, name).not.toMatch(/"(?:shop|stock_line|stock_arrival)"/);
    }
    const refreshed = stockPlan();
    const planned = Object.fromEntries(queries.map(({ name, text }) => [name, text]));
    expect([refreshed.shops, refreshed.lines]).toEqual([planned.shops, planned.lines]);
  });
});

describe("a colour or produced-mana term", () => {
  const letters = { ...COLOUR_BITS, C: 32 };
  const setsOf = (all: string) =>
    Array.from({ length: 2 ** all.length }, (_, set) =>
      [...all].filter((letter) => letters[letter as keyof typeof letters] & set).join(""),
    ).filter(Boolean);
  const counts = Array.from({ length: 9 }, (_, count) => String(count));
  const colours = [...setsOf("WUBRG"), "colorless", "multicolor", ...counts];
  const mana = [...setsOf("WUBRGC"), "colorless", "multicolor", ...counts];
  const texts = [
    ...["c", "id"].flatMap((word) => colours.map((value) => [word, value] as const)),
    ...mana.map((value) => ["produces", value] as const),
  ].flatMap(([word, value]) => COMPARISONS.map((cmp) => `${word}${cmp}${value}`));

  // A printing with no colours stored, and cards with two faces. The daemon reads a card's
  // faces and null as `holds` does (searchd/src/builder/index.rs has its test).
  const faces = [...(full ? Array(32).keys() : [0, 1, 3, 31]), null];
  const stored: { bits: number | null; faces: (number | null)[] | null }[] = [
    ...Array.from({ length: 256 }, (_, bits) => ({ bits, faces: [bits] })),
    { bits: null, faces: null },
    ...faces.flatMap((one) => faces.map((two) => ({ bits: one, faces: [one, two] }))),
  ];
  const holds = (word: string, table: string, at: (typeof stored)[number]) => {
    const of = (bits: number | null) => (bits === null ? "-" : table[bits]!);
    if (word !== "c") return of(at.bits);
    return at.faces?.some((face) => of(face) === "1") ? "1" : "0";
  };

  it("holds for the same stored colours in the daemon's table as in Postgres", async () => {
    const asked = recordRequests();
    const read = texts.flatMap((text) => {
      const [term] = termsOf(text);
      return term?.treatment.kind === "searched" ? [{ text, term }] : [];
    });
    const leaves = await leavesFor(
      asked,
      read.map(({ text }) => text),
    );
    expect(leaves.length).toBe(read.length);
    expect(read.length).toBeGreaterThan(1_000);
    const cards = sql`(SELECT n, (at->>'bits')::smallint AS color_identity,
      (at->>'bits')::smallint AS produced_mana,
      translate(at->>'faces', '[]', '{}')::smallint[] AS face_colors
      FROM jsonb_array_elements(${JSON.stringify(stored)}::text::jsonb) WITH ORDINALITY
        AS each (at, n)) AS card_printing`;
    for (let k = 0; k < read.length; k += 64) {
      const some = read.slice(k, k + 64);
      const columns = some.map(({ term }, i) => {
        const condition = termCondition(term, "printing", anywhere);
        const held = sql`coalesce((${condition})::int::text, '-')`;
        return sql`string_agg(${held}, '' ORDER BY n) AS ${sql.raw(`t${i}`)}`;
      });
      const [found] = await database.rows<Record<string, string>>(
        sql`SELECT ${sql.join(columns, sql`, `)} FROM ${cards}`,
      );
      some.forEach(({ text, term }, i) => {
        const table = leaves[k + i]!.p.table as string;
        expect(stored.map((at) => holds(term.word, table, at)).join(""), text).toBe(
          found![`t${i}`],
        );
      });
    }
  });
});

describe("the day number of a date", () => {
  const iso = (year: number, month: number, day: number) =>
    [String(year).padStart(4, "0"), ...[month, day].map((n) => String(n).padStart(2, "0"))].join(
      "-",
    );

  it("counts the days since 1970 for every date a player can type", () => {
    const at = new Date(0);
    const [first, final] = full ? [0, 9_999] : [1_600, 2_400];
    let wrong = 0;
    let checked = 0;
    for (let year = first; year <= final; year++) {
      for (let month = 1; month <= 12; month++) {
        at.setUTCFullYear(year, month, 0);
        const days = at.getUTCDate();
        const last = at.getTime() / 86_400_000;
        for (let day = 1; day <= days; day += full ? 1 : days - 1) {
          checked++;
          if (dayOfIso(iso(year, month, day)) !== last - days + day) wrong++;
        }
      }
    }
    expect(wrong).toBe(0);
    expect(checked).toBe(full ? 3_652_425 : 801 * 24);
  });

  it("is the one Postgres counts for the first day of every month", async () => {
    // Postgres writes the year 0 as 1 BC.
    const counted = await database.rows<{ days: number }>(sql`
      SELECT make_date(CASE year WHEN 0 THEN -1 ELSE year END, month, 1) - DATE '1970-01-01' AS days
      FROM generate_series(0, 9999, ${full ? 1 : 7}::int) AS year, generate_series(1, 12) AS month
      ORDER BY year, month`);
    let k = 0;
    let wrong = 0;
    for (let year = 0; year <= 9_999; year += full ? 1 : 7) {
      for (let month = 1; month <= 12; month++) {
        if (dayOfIso(iso(year, month, 1)) !== counted[k++]!.days) wrong++;
      }
    }
    expect([wrong, k]).toEqual([0, counted.length]);
  });
});

describe("the timeout of a read inside the caller's transaction", () => {
  // Postgres prints a timeout in the largest unit that divides it: ms, s, min, h or d.
  const edges = [1, 1_000, 60_000, 3_600_000, 86_400_000].flatMap((unit) => [
    unit - 1,
    unit,
    unit + 1,
    7 * unit,
  ]);
  const ends = [2_147_483_646, 2_147_483_647];
  const spread = Array.from({ length: full ? 5_000 : 0 }, (_, k) => (k * 104_729_051) % 2 ** 31);
  const callers = [...new Set([...edges, ...ends, ...spread])];
  const left = full ? [1, 1.9, 2, 999.5, 1_000, 5_000, 60_000, 90_000_000] : [1, 1.9, 60_000];

  // What the read sends to set its timeout, from a transaction that only writes it down.
  async function sent(ms: number): Promise<string> {
    const statements: string[] = [];
    const dialect = new PgDialect();
    const execute = async (query: SQL) =>
      void statements.push(dialect.sqlToQuery(query.inlineParams()).sql);
    const tx = Object.assign(Object.create(PgAsyncTransaction.prototype) as Db, { execute });
    Object.assign(tx, { transaction: (run: (inner: Db) => Promise<unknown>) => run(tx) });
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
    await readsBefore(tx, 1_000 + ms)(async () => {});
    clock.mockRestore();
    const [set, ...others] = statements.filter((text) => text.includes("statement_timeout"));
    expect(others).toEqual([]);
    return set!;
  }

  it("is the shorter of the time left and the caller's, in whole milliseconds", async () => {
    const reads = await Promise.all(left.map(async (ms) => ({ ms, query: await sent(ms) })));
    await database.db.transaction(async (tx) => {
      // Postgres arms a timeout when a statement starts, so one set and read inside a
      // function can't cancel this test's own reads.
      await tx.execute(sql`CREATE FUNCTION pg_temp.timeout_set(caller text, query text)
        RETURNS int LANGUAGE plpgsql AS $$ DECLARE ms int; BEGIN
          PERFORM set_config('statement_timeout', caller, true);
          EXECUTE query;
          SELECT setting INTO ms FROM pg_settings WHERE name = 'statement_timeout';
          PERFORM set_config('statement_timeout', '0', true);
          RETURN ms;
        END $$`);
      for (const { ms, query } of reads) {
        const results = await rows<{ caller: string; ms: number }>(
          tx,
          sql`SELECT caller, pg_temp.timeout_set(caller, ${query}) AS ms
            FROM unnest(string_to_array(${callers.join()}, ',')) AS caller`,
        );
        const whole = Math.floor(ms);
        const wrong = results.filter(
          (read) =>
            read.ms !== (Number(read.caller) === 0 ? whole : Math.min(whole, Number(read.caller))),
        );
        expect([wrong, results.length], `${ms} ms left`).toEqual([[], callers.length]);
      }
    });
  }, 300_000);
});
