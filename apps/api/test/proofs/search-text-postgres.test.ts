import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { snapshotPlan } from "@/db/search/closed-sql";
import { dayOfIso } from "@/db/search/daemon-ops";
import { search, termCondition } from "@/db/search/engine";
import { readSearchState, refreshFor } from "@/db/search-edits";
import { loadShops } from "@/db/shops";
import { findWrittenCards, readWrittenCards, writtenCards } from "@/db/written-cards";
import type { DeckEntry } from "@/lib/deck/deck-list";
import { postgresPattern } from "@/lib/search/patterns";
import { readSearch } from "@/lib/search/reader";
import { readNumberValue } from "@/lib/search/stats";
import { searchWords } from "@/lib/search/words";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import {
  loadPrices,
  loadPrintings,
  loadSets,
  loadStock,
  suggestSetLines,
  testShops,
} from "../search-fixtures";
import { full, LONG, type Printing, printingsIn, textsOf } from "./search-text-cases";

// Claims about Postgres and the daemon agreeing with the TypeScript that writes their
// requests, each checked by running both on every case of a bounded set:
// - The deck lookup's SQL (writtenCards in src/db/written-cards.ts) names the card its
//   TypeScript reads, in every combination of answers, and answers each entry in its place.
// - The change check (src/db/search-edits.ts) watches every table the snapshot reads.
// - Brackets in a pattern end where Postgres and the daemon end them (bracketEnd in
//   src/lib/search/patterns.ts).
// - The player's own groups keep their numbers after a \smr, which adds one.
// - Numbers, dates before the year 1 and the deepest search are ones Postgres takes.
// - The daemon gives the page Postgres gives for each display option, and leaves a search it
//   can't read to Postgres (src/db/search/order.ts, representative.ts and daemon-search.ts).

const dialect = new PgDialect();
const gate = daemonTestGate("test/proofs/search-text-postgres.test.ts");
let database: TestDatabase;
let daemon: RunningDaemon | undefined;

// The paper printings in the search fixtures, or the first 100 in a normal run. About half
// have a Penny Dreadful rank already. Some get a market price and some a copy in a shop, with
// prices that repeat, so every order has cards with no value and cards that tie. Left out is
// a collector number with no digit, which the engines place differently
// (test/counterexamples/daemon-query.test.ts).
const cards = printingsIn("test/fixtures/search")
  .filter(({ printing }) => printing.games.includes("paper"))
  .filter(({ printing }) => /\d/.test(printing.collector_number))
  .slice(0, full ? undefined : 100);
const some = (every: number, price: (i: number) => string) =>
  cards.flatMap(({ printing: { id, finishes } }, i) =>
    i % every === 0 ? [{ scryfallId: id, finish: finishes[0]!, price: price(i) }] : [],
  );

beforeAll(async () => {
  database = await openTestDatabase();
  // As the API's own searches do (src/db/query.ts).
  await database.rows(sql`SET jit = off`);
  await resetShops(database);
  await loadShops(database.db, testShops);
  await resetScryfall(database);
  await loadSets(database, suggestSetLines);
  await loadPrintings(
    database,
    cards.map(({ line }) => line),
  );
  await loadPrices(
    database,
    some(2, (i) => `${i % 14}.25`),
  );
  await loadStock(
    database,
    some(3, (i) => `${i % 9}.50`).map(({ scryfallId, finish, price }, i) => ({
      shop: i % 2 ? "test-downtown" : "test-midtown",
      scryfallId,
      finish,
      shopPrice: price,
    })),
  );
  if (gate.skip) return;
  daemon = await startSearchDaemon(gate.requireBinary(), "lcb-proof-");
  await verified(database, daemon.checkedGeneration());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await daemon?.stop();
  await closeDaemonDatabase(database);
});

const onPostgres = (text: string) => {
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
  return search(database.db, { text });
};
const onDaemon = (text: string, fallback = "off") => {
  vi.stubEnv("LCB_SEARCH_SOCKET", daemon!.socket);
  vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
  return search(database.db, { text });
};

describe("a written card's lookup", () => {
  // Each answer the SQL can give: a printing by ID that is shown or not and has a content
  // warning or not, one of a digital card, a shown name, a printing by number twice, and no,
  // one or two cards by each kind of name.
  it("counts the card its answer names, for each of the 2,160 combinations of answers", async () => {
    const { sql: written } = dialect.sqlToQuery(
      writtenCards([{ section: "main", name: "Shock", setCode: "m21", collectorNumber: "159" }]),
    );
    // The real list of columns, card_key and all, over made-up answers in place of the joins.
    const columns = /\(SELECT entry\.places, (.*?)\s+FROM jsonb_to_recordset/s.exec(written)?.[1];
    expect(columns).toMatch(/ AS card_key,.* AS by_rebalanced_name$/s);
    expect(columns).not.toContain("$");
    const found = (key: string) =>
      `'${key}' AS card_key, 'n' AS name, 's' AS scryfall_id, 'c' AS set_code, '1' AS collector_number`;
    const names = (key: string) => `(VALUES (NULL::jsonb),
      ('[{"cardKey":"${key}1","name":"a"}]'),
      ('[{"cardKey":"${key}1","name":"a"},{"cardKey":"${key}2","name":"b"}]')) AS`;
    const states = `(SELECT row_number() OVER () AS place, ${columns}
      FROM generate_series(0, 4) AS i(n) CROSS JOIN generate_series(0, 1) AS d(n)
      CROSS JOIN generate_series(0, 1) AS l(n) CROSS JOIN generate_series(0, 1) AS b(n)
      LEFT JOIN LATERAL (SELECT ${found("id")}, i.n IN (1, 2) AS content_warning,
        i.n IN (1, 3) AS shown WHERE i.n > 0) AS by_id ON true
      LEFT JOIN LATERAL (SELECT 'digital' AS card_key WHERE d.n = 1) AS by_digital ON true
      CROSS JOIN (VALUES (NULL), ('shown')) AS shown_card(name)
      LEFT JOIN LATERAL (SELECT ${found("literal")} WHERE l.n = 1) AS by_literal_number ON true
      LEFT JOIN LATERAL (SELECT ${found("number")} WHERE b.n = 1) AS by_number ON true
      CROSS JOIN ${names("name")} by_name(cards) CROSS JOIN ${names("flavor")} by_flavor_name(cards)
      CROSS JOIN ${names("arena")} by_rebalanced_name(cards)) AS states`;
    const rows = await database.rows<Record<string, unknown>>(
      sql`SELECT * FROM ${sql.raw(states)} ORDER BY place`,
    );
    expect(rows).toHaveLength(2_160);
    // Reading throws where the two disagree.
    const read = readWrittenCards(JSON.stringify(rows));
    const kinds = new Set(read.map((card) => (card.found === "card" ? card.by : card.found)));
    expect([...kinds].toSorted()).toEqual([
      ...["digital-id", "digital-only", "flavor-name", "id", "name", "none", "not-shown"],
      ...["rebalanced-name", "set-and-number", "several"],
    ]);
    const other = { ...rows[0]!, card_key: "other" };
    expect(() => readWrittenCards(JSON.stringify([other]))).toThrow("counts as card other");
  });

  // The entries take each of the lookup's three forms: a name, one with a set, and one with
  // an ID, a short name or Arena's A-. Two ask the same of a card.
  it("answers each entry in its place, whatever others stand beside it", LONG, async () => {
    type Three = [Printing, Printing, Printing];
    const [first, second, third] = cards.map(({ printing }) => printing) as Three;
    const entry = (name: string, more: Partial<DeckEntry> = {}): DeckEntry => ({
      section: "main",
      quantity: 1,
      name,
      ...more,
    });
    const entries = [
      entry(first.name, { setCode: first.set, collectorNumber: first.collector_number }),
      entry("No Such Card"),
      entry(first.name, { scryfallId: second.id }),
      entry(second.name),
      entry(second.name.toUpperCase(), { quantity: 2, section: "commander" }),
      entry(`A-${third.name}`),
    ];
    let checked = 0;
    // A normal run takes the first three, one of each form.
    const taken = entries.slice(0, full ? 6 : 3);
    const alone: string[] = [];
    for (const one of taken) {
      alone.push(JSON.stringify(await findWrittenCards(database.db, [one])));
    }
    expect(new Set(alone).size).toBeGreaterThan(2);
    let decks: number[][] = [[]];
    for (let length = 1; length <= (full ? 4 : 2); length++) {
      decks = decks.flatMap((deck) => taken.map((_, i) => [...deck, i]));
      for (const deck of decks) {
        checked++;
        const found = await findWrittenCards(
          database.db,
          deck.map((i) => entries[i]!),
        );
        expect(
          found.map((card) => JSON.stringify([card])),
          String(deck),
        ).toEqual(deck.map((i) => alone[i]));
      }
    }
    expect(checked).toBe(full ? 1_554 : 12);
  });
});

describe("the change check", () => {
  // Postgres records each table and function a view reads, however its query names them. A
  // rewritten table has a new file, which the check counts as an edit.
  it("watches every table the snapshot reads, and rereads all for one the cards read", async () => {
    const { queries, terms } = snapshotPlan();
    const { shops, lines, ...ofCards } = queries;
    const everyTerm = terms.map(({ sql: condition }) => `(${condition})`).join(" OR ");
    const ofTerms = `SELECT 1 FROM card_printing WHERE ${everyTerm}`;
    const read = async (parts: string[]) => {
      const tables = new Set<string>();
      for (const part of parts) {
        await database.rows(
          sql.raw(
            `CREATE OR REPLACE TEMP VIEW snapshot_part AS SELECT count(*) FROM (${part}) AS part`,
          ),
        );
        const used = await database.rows<{ name: string; kind: string }>(sql`
          SELECT DISTINCT relname AS name, relkind::text AS kind FROM pg_depend
            JOIN pg_rewrite ON pg_rewrite.oid = objid AND ev_class = 'snapshot_part'::regclass
            JOIN pg_class ON pg_class.oid = refobjid AND refobjid <> ev_class
          WHERE pg_depend.classid = 'pg_rewrite'::regclass AND refclassid = 'pg_class'::regclass
          UNION ALL
          SELECT DISTINCT proname, 'function' FROM pg_depend
            JOIN pg_rewrite ON pg_rewrite.oid = objid AND ev_class = 'snapshot_part'::regclass
            JOIN pg_proc ON pg_proc.oid = refobjid
          WHERE pg_depend.classid = 'pg_rewrite'::regclass AND refclassid = 'pg_proc'::regclass
            AND NOT EXISTS (SELECT FROM pg_depend AS own WHERE own.objid = pg_proc.oid
              AND own.classid = 'pg_proc'::regclass AND own.deptype = 'e')`);
        for (const { name, kind } of used) tables.add(kind === "r" ? name : `${kind} ${name}`);
      }
      return tables;
    };
    const stockTables = await read([shops!, lines!]);
    const cardTables = await read([...Object.values(ofCards), ofTerms]);
    await database.rows(sql`DROP VIEW snapshot_part`);
    expect(stockTables).toContain("stock_line");
    expect(cardTables).toContain("card_printing");
    // Only tables: the check can't see an edit through a view or a function.
    expect([...stockTables, ...cardTables].filter((name) => name.includes(" "))).toEqual([]);

    const vacuum = (name: string) => database.rows(sql`VACUUM FULL ${sql.identifier(name)}`);
    const tables = await database.rows<{ name: string }>(
      sql`SELECT relname AS name FROM pg_stat_user_tables WHERE schemaname = 'public' ORDER BY 1`,
    );
    const isRead = ({ name }: { name: string }) => stockTables.has(name) || cardTables.has(name);
    // Postgres may report the rows loaded above up to a second late, which would look like an
    // edit in the middle of this.
    await database.rows(sql`SELECT pg_stat_force_next_flush()`);
    let seen = await readSearchState(database.db);
    for (const { name } of tables.filter((table) => !isRead(table))) await vacuum(name);
    expect(refreshFor(seen, await readSearchState(database.db))).toBeNull();

    const refreshes: Record<string, string | null> = {};
    for (const { name } of tables.filter(isRead)) {
      await vacuum(name);
      const now = await readSearchState(database.db);
      refreshes[name] = refreshFor(seen, now);
      seen = now;
    }
    expect(refreshes).toEqual({
      ...Object.fromEntries([...stockTables].map((name) => [name, "stock"])),
      ...Object.fromEntries([...cardTables].map((name) => [name, "full"])),
    });
  });
});

describe("a pattern's brackets", () => {
  const CHARACTERS = [..."[]^-:.=\\a"];

  // Postgres refuses a pattern whose brackets it leaves open, so of a text that opens one it
  // takes just those that end outside. What postgresPattern makes of a \b after the text
  // says where it thinks the text ends: outside brackets it is Postgres's \y.
  function endingsOf(problems: Map<string, string | null>) {
    const isOutside = (pattern: string) => postgresPattern(`${pattern}\\b`).endsWith("\\y");
    const broken: string[] = [];
    let taken = 0;
    for (const [pattern, problem] of problems) {
      if (problem !== null) continue;
      taken++;
      if (!isOutside(pattern)) broken.push(`${pattern} is open`);
      for (let end = 2; end < pattern.length; end++) {
        const start = pattern.slice(0, end);
        const closes = isOutside(start) && !isOutside(start.slice(0, -1)) && start.endsWith("]");
        if (closes && problems.get(start) !== null) broken.push(`${pattern} closes at ${end}`);
      }
    }
    return { broken: broken.slice(0, 20), taken };
  }

  // Each start of a pattern beside it, as the check above reads them.
  const patternsOf = (most: number) => {
    const classes = ["[:alpha:]", "[=a=]", "[.-.]", "[.a", "=]"];
    const texts = [...textsOf(CHARACTERS, most), ...textsOf([...CHARACTERS, ...classes], 3)];
    const patterns = new Set(["["]);
    for (const text of texts) {
      for (let end = 1; end <= text.length; end++) patterns.add(`[${text.slice(0, end)}`);
    }
    return [...patterns];
  };

  it("end where Postgres ends them", LONG, async () => {
    await database.rows(sql`CREATE FUNCTION pg_temp.problem_of(pattern text) RETURNS text
      LANGUAGE plpgsql AS $$ BEGIN PERFORM '' ~ pattern; RETURN NULL;
      EXCEPTION WHEN invalid_regular_expression THEN RETURN SQLERRM; END $$`);
    const patterns = patternsOf(full ? 6 : 4);
    const problems = new Map<string, string | null>();
    for (let k = 0; k < patterns.length; k += 20_000) {
      const batch = patterns.slice(k, k + 20_000);
      const rows = await database.rows<{ problem: string | null }>(sql`
        SELECT pg_temp.problem_of('(?in)' || pattern) AS problem
        FROM jsonb_array_elements_text(${JSON.stringify(batch)}::text::jsonb) WITH ORDINALITY AS p(pattern, place)
        ORDER BY place`);
      rows.forEach(({ problem }, i) => problems.set(batch[i]!, problem));
    }
    await database.rows(sql`DROP FUNCTION pg_temp.problem_of(text)`);
    const { broken, taken } = endingsOf(problems);
    expect(broken).toEqual([]);
    expect(problems.size).toBe(full ? 601_174 : 11_639);
    expect(taken).toBeGreaterThan(full ? 100_000 : 1_000);
  });

  describe.skipIf(gate.skip)("with a daemon", () => {
    it("end where the daemon ends them", LONG, async () => {
      const patterns = patternsOf(full ? 5 : 3);
      const problems = new Map<string, string | null>();
      for (let k = 0; k < patterns.length; k += 5_000) {
        const batch = patterns.slice(k, k + 5_000);
        const reply = await daemon!.ask({
          op: "regex_check",
          patterns: batch.map((pattern) => `(?in)${pattern}`),
        });
        (reply.problems as (string | null)[]).forEach((problem, i) =>
          problems.set(batch[i]!, problem),
        );
      }
      const { broken, taken } = endingsOf(problems);
      expect(broken).toEqual([]);
      expect(taken).toBeGreaterThan(full ? 10_000 : 100);
    });
  });
});

describe("a pattern's groups", () => {
  const PIECES = [
    ...["a", "2", "(a)", "(b|2)", "(?:(b))", "(?:(a)|b)", "(?=(a))", "(?!(b))", "(?#(a)"],
    ...["[()]", "\\(", "\\1", "\\2", "\\12", "?"],
  ];

  // \smr adds a group before the player's own, which must still go by the numbers they gave.
  // Left out is a pattern Postgres refuses, as one with a \1 and no group.
  it("keep their numbers after a \\smr", LONG, async () => {
    await database.rows(sql`CREATE FUNCTION pg_temp.matches_of(pattern text, start text, held jsonb)
      RETURNS text LANGUAGE plpgsql AS $$ BEGIN
        RETURN (SELECT string_agg((start || body ~ pattern)::int::text, '' ORDER BY place)
          FROM jsonb_array_elements_text(held) WITH ORDINALITY AS t(body, place));
        EXCEPTION WHEN invalid_regular_expression THEN RETURN NULL; END $$`);
    const texts = JSON.stringify(textsOf([..."ab2(\n"], 3));
    const patterns = textsOf(PIECES, full ? 4 : 3);
    const broken: string[] = [];
    let taken = 0;
    for (let k = 0; k < patterns.length; k += 5_000) {
      const batch = patterns
        .slice(k, k + 5_000)
        .map((pattern) =>
          [`\\A(?:${pattern})\\Z`, `\\A\\smr(?:${pattern})\\Z`].map(postgresPattern),
        );
      const rows = await database.rows<{ pattern: string; same: boolean; found: boolean }>(sql`
        SELECT pair ->> 0 AS pattern, alone IS NOT DISTINCT FROM later AS same, alone LIKE '%1%' AS found
        FROM jsonb_array_elements(${JSON.stringify(batch)}::text::jsonb) AS pair,
          pg_temp.matches_of(pair ->> 0, '', ${texts}::text::jsonb) AS alone,
          pg_temp.matches_of(pair ->> 1, '{W}{W}', ${texts}::text::jsonb) AS later
        WHERE alone IS NOT NULL`);
      broken.push(...rows.filter((row) => !row.same).map((row) => row.pattern));
      taken += rows.filter((row) => row.found).length;
    }
    await database.rows(sql`DROP FUNCTION pg_temp.matches_of(text, text, jsonb)`);
    expect(broken.slice(0, 20)).toEqual([]);
    expect(taken).toBeGreaterThan(full ? 10_000 : 500);
  });
});

// Each level takes 3 characters: (((a a)a)a)a. The innermost pair makes one more.
const nested = (levels: number) => `${"(".repeat(levels)}a a${")a".repeat(levels)}`;

describe("Postgres", () => {
  it("answers the deepest search a player can type, or 100 levels in a normal run", async () => {
    expect(nested(332)).toHaveLength(999);
    const shallow = await onPostgres("a");
    expect(shallow).toMatchObject({ ok: true });
    expect(await onPostgres(nested(full ? 332 : 100))).toEqual(shallow);
  });

  // Three times as deep as that search.
  it.runIf(full)("takes conditions nested 1,000 levels", async () => {
    let condition = "name ~ 'a'";
    for (let k = 0; k < 1_000; k++) {
      condition = k % 2 ? `(name ~ 'b' OR ${condition})` : `(NOT name ~ 'c' AND ${condition})`;
    }
    await expect(
      database.rows(sql`SELECT count(*) FROM card_printing WHERE ${sql.raw(condition)}`),
    ).resolves.toHaveLength(1);
  });

  it("takes every number the reader cuts, as the same number", async () => {
    const numbers = [
      ...new Set(
        textsOf([..."0159.-"], full ? 6 : 5).flatMap((text) => {
          const read = readNumberValue(text);
          return read.ok && read.value.kind === "number" ? [read.value.number] : [];
        }),
      ),
    ];
    // In millionths, exactly.
    const expected = numbers.map((number) => {
      const [, sign, whole, fraction = ""] = /^(-?)(\d*)\.?(\d*)$/.exec(number)!;
      return String(BigInt(`${whole || "0"}${fraction.padEnd(6, "0")}`) * (sign ? -1n : 1n));
    });
    const rows = await database.rows<{ millionths: string }>(sql`
      SELECT trunc(number::numeric * 1000000)::text AS millionths
      FROM jsonb_array_elements_text(${JSON.stringify(numbers)}::text::jsonb) WITH ORDINALITY AS n(number, place)
      ORDER BY place`);
    expect(rows.map(({ millionths }) => millionths)).toEqual(expected);
    expect(numbers.length).toBeGreaterThan(2_000);
  });

  // Every day of the year 0000, which Postgres calls 1 BC, and the ends of each February
  // and year after it.
  it("counts days as the daemon's requests do", async () => {
    const compiled = (condition: SQL) => dialect.sqlToQuery(condition).params as string[];
    const context = { hiddenTags: [] };
    const written = (day: string) => {
      const reading = readSearch(`date=${day}`);
      if (!reading.ok) throw new Error(reading.message);
      const dates = compiled(termCondition(reading.terms[0]!, "printing", context));
      expect(new Set(dates).size).toBe(1);
      return dates[0]!;
    };
    const days: string[] = [];
    for (let day = Date.UTC(2000, 0, 1); day < Date.UTC(2001, 0, 1); day += 86_400_000) {
      days.push(`0000${new Date(day).toISOString().slice(4, 10)}`);
    }
    expect(days).toHaveLength(366);
    for (let year = 1; year < 10_000; year++) {
      const ends = ["01-01", "02-28", "03-01", "12-31"];
      days.push(...ends.map((end) => `${String(year).padStart(4, "0")}-${end}`));
    }
    const dates = days.map((day) => (day < "0002" ? written(day) : day));
    const rows = await database.rows<{ day: number }>(sql`
      SELECT date::date - DATE '1970-01-01' AS day
      FROM jsonb_array_elements_text(${JSON.stringify(dates)}::text::jsonb) WITH ORDINALITY AS d(date, place)
      ORDER BY place`);
    expect(rows.map(({ day }) => day)).toEqual(days.map(dayOfIso));
  });
});

describe.skipIf(gate.skip)("the search daemon", () => {
  const built = (word: string) =>
    Object.entries(searchWords[word]!.values!).flatMap(([value, spec]) =>
      spec.built ? [value] : [],
    );

  it("answers each display option as Postgres does", LONG, async () => {
    const orders = built("order").flatMap((order) =>
      ["asc", "desc"].map((direction) => `order:${order} direction:${direction}`),
    );
    const picks = ["", ...built("prefer").map((pick) => `prefer:${pick}`)];
    const results = picks.flatMap((pick) =>
      built("unique").map((unique) => `${pick} unique:${unique}`),
    );
    expect([orders.length, results.length]).toEqual([14 * 2, 11 * 3]);
    // A normal run takes each order both ways, with another pick and kind of result each time.
    const options = orders.flatMap((order, i) =>
      (full ? results : [results[(i * 5) % results.length]!]).map((result) => `${order} ${result}`),
    );
    for (const option of options) {
      const text = `s ${option} include:unstocked`;
      const answer = await onPostgres(text);
      expect(answer).toMatchObject({ ok: true });
      expect(await onDaemon(text), text).toEqual(answer);
    }
  });

  it("leaves a search nested deeper than it reads to Postgres", async () => {
    // Each level is an object in an array, inside the request's own object.
    const answers: boolean[] = [];
    for (const levels of [0, 1, 30, 60, 61, 62, 63, 64, 100, 332]) {
      const answered = await onDaemon(nested(levels)).then(
        ({ ok }) => ok,
        (error: Error) => {
          expect(error.message).toContain("nested over 127 levels");
          return false;
        },
      );
      answers.push(answered);
      // The connection is still good for the next search.
      expect(await onDaemon("shock")).toMatchObject({ ok: true });
    }
    expect(answers.lastIndexOf(true)).toBeLessThan(answers.indexOf(false));
    expect(answers.slice(0, 4)).toEqual([true, true, true, true]);
    expect(answers.at(-1)).toBe(false);

    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await onDaemon(nested(100), "")).toEqual(await onPostgres("a"));
  });
});
