import { parseArgs } from "node:util";
import { DrizzleQueryError, sql, type SQL } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/db/query";
import { runSearchCommand } from "@/db/search/command";
import { commandArgs, readArea } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import { areaError, readUrlArea } from "@/lib/search-area";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { loadPrintings } from "../search-fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { runs } from "./runs";

let database: TestDatabase;

// A card with a printing for every count of results the tests ask for.
const PAGE_SIZE = 175;
const CARD = "Pagination Tester";
const PRINTINGS = 2 * PAGE_SIZE + 1;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(
    database,
    Array.from({ length: PRINTINGS }, (_, n) =>
      syntheticPrinting(n, {
        name: CARD,
        oracle_id: "11111111-2222-4333-8444-555555555555",
        collector_number: String(n + 1),
      }),
    ),
  );
});

afterAll(async () => {
  await database.close();
});

interface Ran {
  status: number | undefined;
  printed: string[];
  error: string | undefined;
}

// What `npm run search` does with these arguments: its exit code, what it prints and the
// error it stops with.
async function search(
  args: string[],
  withDb = <T>(work: (db: Db) => Promise<T>) => work(database.db),
) {
  const ran: Ran = { status: undefined, printed: [], error: undefined };
  try {
    ran.status = await runSearchCommand(args, { withDb, print: (text) => ran.printed.push(text) });
  } catch (error) {
    ran.error = errorMessage(error);
  }
  return ran;
}

describe("a command's arguments", () => {
  function parse(args: string[]) {
    const { values, positionals } = parseArgs({
      args: commandArgs(args),
      allowPositionals: true,
      options: {
        names: { type: "string" },
        extras: { type: "boolean" },
        place: { type: "string" },
      },
    });
    return { values, searches: positionals.map((text) => text.trim()) };
  }

  const words = fc.constantFrom("is:digital", "t:land o:draw", '!"Shock"', "a", "5", " x", "=y");
  const minus = words.map((text) => `-${text}`);
  const search = fc.oneof(
    { arbitrary: minus, weight: 3 },
    { arbitrary: fc.string({ maxLength: 6 }).map((text) => `-${text}`), weight: 2 },
    {
      arbitrary: fc.constantFrom("-(t:goblin or -c:r)", "-e:lea", "-", "bolt", "(-t:elf)"),
      weight: 2,
    },
    { arbitrary: fc.string({ maxLength: 6 }), weight: 1 },
  );
  // Two minus signs start a long option, unless `--` came first.
  const beforeDashes = search.filter((text) => !text.startsWith("--"));
  const degrees = fc.integer({ min: -90, max: 90 });
  const option = fc.oneof(
    fc.nat(99).map((names) => ({ args: ["--names", String(names)], set: { names } })),
    fc.nat(99).map((names) => ({ args: [`--names=${names}`], set: { names } })),
    fc.constant({ args: ["--extras"], set: { extras: true } }),
    // A place south of the equator starts with a minus as well.
    fc
      .tuple(degrees, degrees)
      .map((place) => ({ args: ["--place", place.join(",")], set: { place: place.join(",") } })),
  );
  const listed = fc.array(
    fc.oneof(
      { arbitrary: beforeDashes.map((text) => ({ search: text })), weight: 2 },
      { arbitrary: option, weight: 1 },
    ),
    { maxLength: 6 },
  );

  // #99: `npm run scryfall:search -- -is:digital` was refused as an unknown option.
  it("give every search as typed, in order, and every long option its value (#99)", () => {
    fc.assert(
      fc.property(listed, fc.option(fc.array(search, { maxLength: 3 })), (parts, afterDashes) => {
        const args = parts.flatMap((part) => ("search" in part ? [part.search] : part.args));
        if (afterDashes) args.push("--", ...afterDashes);
        const { values, searches } = parse(args);

        const typed = parts.flatMap((part) => ("search" in part ? [part.search] : []));
        expect(searches).toEqual([...typed, ...(afterDashes ?? [])].map((text) => text.trim()));
        const set: Record<string, unknown> = Object.assign(
          {},
          ...parts.map((part) => ("set" in part ? part.set : {})),
        );
        const read = Object.entries(values).map(([name, value]) => [name, String(value).trim()]);
        expect(Object.fromEntries(read)).toEqual(
          Object.fromEntries(Object.entries(set).map(([name, value]) => [name, String(value)])),
        );
      }),
      {
        ...runs(300),
        examples: [
          [[{ search: "t:goblin" }, { search: "-is:digital" }], null],
          [[{ args: ["--names", "0"], set: { names: 0 } }, { search: "-t:land" }], ["--x"]],
        ],
      },
    );
  });

  it("still refuse a long option no command has, wherever it stands", () => {
    const unknown = fc
      .stringMatching(/^--[a-z]{1,8}$/)
      .filter((name) => !["--names", "--extras", "--place", "--no-extras"].includes(name));
    fc.assert(
      fc.property(listed, unknown, listed, (before, name, after) => {
        const args = [before, [{ args: [name] }], after].map((parts) =>
          parts.flatMap((part) => ("search" in part ? [part.search] : part.args)),
        );
        expect(() => parse(args.flat())).toThrow(`Unknown option '${name}'`);
      }),
      runs(100),
    );
  });
});

describe("--place and --miles", () => {
  const PLACE = "place takes a latitude from -90 to 90 and a longitude from -180 to 180";
  const between = (min: number, max: number) =>
    fc.double({ min, max, noNaN: true }).map((value) => (Object.is(value, -0) ? 0 : value));
  const place = fc.oneof(
    fc
      .tuple(between(-90, 90), between(-180, 180))
      .map(([lat, lng]) => ({ typed: `${lat},${lng}`, read: { lat, lng } })),
    fc
      .constantFrom("", "bad", "91,0", "0,181", "36.1", "1,2,3", ",", "Infinity,0")
      .map((typed) => ({ typed, read: undefined })),
  );
  const miles = fc.oneof(
    between(0.001, 1e6).map((value) => ({ typed: String(value), read: value })),
    fc
      .constantFrom("", "0", "-5", "far", "Infinity", "1e308")
      .map((typed) => ({ typed, read: undefined })),
  );
  const given = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined, freq: 2 });

  // LOC-56: --miles alone was reported as a badly written place.
  it("need each other, and an error names the one that is missing or wrong, on the command line and in a URL (LOC-56)", () => {
    fc.assert(
      fc.property(given(place), given(miles), (place, miles) => {
        const problem = (dashes: string) => {
          if (!place && !miles) return undefined;
          if (!place) return `${dashes}miles needs ${dashes}place`;
          if (!place.read) return `${dashes}${PLACE}, such as 36.154,-95.9928, not ${place.typed}`;
          if (!miles) return `${dashes}place needs ${dashes}miles`;
          if (!miles.read) return `${dashes}miles takes a distance above 0, not ${miles.typed}`;
          return undefined;
        };
        const area = place && miles ? { place: place.read, miles: miles.read } : undefined;

        const flags = () => readArea(place?.typed, miles?.typed);
        const params = new URLSearchParams();
        if (place) params.set("place", place.typed);
        if (miles) params.set("miles", miles.typed);
        const url = readUrlArea(params);
        if (problem("--") === undefined) {
          expect(flags()).toEqual(area);
          expect(url).toEqual(area ? { area } : {});
        } else {
          expect(flags).toThrow(new Error(problem("--")));
          expect("invalid" in url && areaError(url)).toBe(problem(""));
        }
      }),
      {
        ...runs(300),
        examples: [
          [undefined, { typed: "10", read: 10 }],
          [undefined, { typed: "", read: undefined }],
          [{ typed: "bad", read: undefined }, undefined],
        ],
      },
    );
  });
});

describe("npm run search -- --hide", () => {
  const uuid = fc.uuid({ version: [1, 4, 7] });
  const good = fc
    .oneof(
      uuid,
      uuid.map((id) => id.toUpperCase()),
    )
    .map((id) => ({ id, valid: true }));
  const at = (change: (id: string, index: number) => string) =>
    fc.tuple(uuid, fc.nat(35)).map(([id, index]) => change(id, index));
  const bad = fc
    .oneof(
      at((id, index) => `${id.slice(0, index)}g${id.slice(index + 1)}`),
      at((id, index) => id.slice(0, index) + id.slice(index + 1)),
      at((id, index) => `${id.slice(0, index)}0${id.slice(index)}`),
      fc.constantFrom("", " ", "zzz", "burn", "'; --"),
      // Postgres takes both of these, but no Scryfall tag ID is written so.
      uuid.map((id) => `{${id}}`),
      uuid.map((id) => id.replaceAll("-", "")),
      uuid.map((id) => ` ${id}`),
    )
    .map((id) => ({ id, valid: false }));
  const values = fc.array(fc.oneof({ arbitrary: good, weight: 3 }, { arbitrary: bad, weight: 1 }), {
    maxLength: 4,
  });

  // LOC-56: `--hide zzz` printed the SQL of the query Postgres refused.
  it("refuses the first value that is no tag ID before it connects, and passes Postgres only UUIDs (LOC-56)", async () => {
    const passed: string[] = [];
    await fc.assert(
      fc.asyncProperty(values, fc.boolean(), async (hidden, joined) => {
        const args = hidden.flatMap(({ id }) => (joined ? [`--hide=${id}`] : ["--hide", id]));
        let connected = false;
        const ran = await search([...args, "bolt"], async () => {
          connected = true;
          return undefined as never;
        });
        const wrong = hidden.find(({ valid }) => !valid);
        expect(connected).toBe(!wrong);
        expect(ran.error).toBe(wrong && `--hide takes a Scryfall tag ID, not ${wrong.id}`);
        if (!wrong) passed.push(...hidden.map(({ id }) => id));
      }),
      {
        ...runs(200),
        examples: [
          [[{ id: "zzz", valid: false }], false],
          [
            [
              { id: "963f4924-4857-4831-9fd5-1f44f8f6e3fd", valid: true },
              { id: "", valid: false },
            ],
            true,
          ],
        ],
      },
    );
    const [cast] = await database.rows<{ n: number }>(
      sql`SELECT count(id::uuid)::int AS n FROM json_array_elements_text(${JSON.stringify(passed)}::text::json) id`,
    );
    expect(passed.length).toBeGreaterThan(50);
    expect(cast!.n).toBe(passed.length);
  });
});

describe.runIf(hasRealPostgres)("npm run search -- --page", () => {
  const text = (total: number) => `!"${CARD}" cn<=${total} unique:prints include:unstocked`;
  const cards = ({ printed }: Ran) =>
    printed
      .flatMap((page) => page.split("\n"))
      .filter((line) => line.startsWith("  "))
      .map((line) => line.trim().split(" ")[0]);
  const totals = fc.oneof(
    { arbitrary: fc.constantFrom(0, 1, PAGE_SIZE - 1, PAGE_SIZE, PAGE_SIZE + 1), weight: 4 },
    { arbitrary: fc.constantFrom(2 * PAGE_SIZE, PRINTINGS), weight: 1 },
    { arbitrary: fc.nat(PRINTINGS), weight: 1 },
  );

  // LOC-94: a page past the last printed "3 cards, page 2 of 1" and succeeded.
  it("prints a page up to the last, and refuses one past it, naming the last and printing nothing (LOC-94)", async () => {
    const past = fc.oneof(
      { arbitrary: fc.integer({ min: -2, max: 2 }), weight: 2 },
      { arbitrary: fc.integer({ min: 3, max: 1e6 }), weight: 2 },
      // Past 5e16 the page's first row is more than Postgres can skip.
      { arbitrary: fc.constantFrom(2 ** 53, 6e16, 1e20), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(totals, past, fc.constantFrom("", "0"), async (total, from, zero) => {
        const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const page = Math.max(1, last + from);
        const ran = await search(["--ids", "--page", `${zero}${BigInt(page)}`, text(total)]);
        if (page > last) {
          expect(ran).toEqual({
            status: undefined,
            printed: [],
            error: `page ${page} isn't a page; the last is page ${last}`,
          });
        } else {
          expect({ status: ran.status, error: ran.error }).toEqual({ status: 0, error: undefined });
          expect(ran.printed.join("\n")).toMatch(
            new RegExp(`^${total} cards?, page ${page} of ${last}\n`),
          );
          expect(cards(ran)).toHaveLength(Math.min(PAGE_SIZE, total - (page - 1) * PAGE_SIZE));
        }
      }),
      {
        ...runs(30),
        examples: [
          [3, 1, ""],
          [0, 1, ""],
          [0, 0, ""],
          [PAGE_SIZE, 1, ""],
          [3, 6e16, ""],
        ],
      },
    );
  });

  it("all prints every page's cards, each once, in the order of the pages", async () => {
    await fc.assert(
      fc.asyncProperty(totals, async (total) => {
        const last = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const ran = await search(["--ids", "--page", "all", text(total)]);
        expect(ran.status).toBe(0);
        // One count and one coverage line, however many pages.
        const lines = ran.printed.flatMap((page) => page.split("\n"));
        expect(lines.filter((line) => !line.startsWith("  "))).toEqual([
          `${total} ${total === 1 ? "card" : "cards"}, every page`,
          expect.stringMatching(/^Coverage: /),
        ]);
        const every = cards(ran);
        const paged: (string | undefined)[] = [];
        for (let page = 1; page <= last; page += 1) {
          paged.push(...cards(await search(["--ids", "--page", String(page), text(total)])));
        }
        expect(every).toEqual(paged);
        expect(every.toSorted()).toEqual(
          Array.from({ length: total }, (_, n) => syntheticId(n)).toSorted(),
        );
      }),
      { ...runs(5), examples: [[PAGE_SIZE + 1], [0]] },
    );
  });
});

describe("the message for a query Postgres refuses", () => {
  const LEDGER = sql`CREATE TEMP TABLE error_ledger (
    id int PRIMARY KEY, note text, copies int CHECK (copies > 0), parent int REFERENCES error_ledger)`;
  const add = (id: number, note: string, copies: number, parent: number | null) =>
    sql`INSERT INTO error_ledger VALUES (${id}, ${note}, ${copies}, ${parent})`;
  const refused = (table: string, constraint: string) =>
    `relation "${table}" violates ${constraint}`;
  const kinds: Record<string, (note: string) => { query: SQL; reason: string }> = {
    unique: (note) => ({
      query: add(1, note, 1, null),
      reason: 'duplicate key value violates unique constraint "error_ledger_pkey" (code 23505)',
    }),
    check: (note) => ({
      query: add(2, note, 0, null),
      reason: `new row for ${refused("error_ledger", 'check constraint "error_ledger_copies_check"')} (code 23514)`,
    }),
    "foreign key": (note) => ({
      query: add(3, note, 1, 9),
      reason:
        'insert or update on table "error_ledger" violates foreign key constraint "error_ledger_parent_fkey" (code 23503)',
    }),
    "division by zero": (note) => ({
      query: sql`SELECT ${note}::text AS note, 1 / ${0}::int AS copies`,
      reason: "division by zero (code 22012)",
    }),
    // Postgres quotes the one value it can't read, and no other.
    "bad input": (note) => ({
      query: sql`SELECT ${note}::text AS note, ${"zzz"}::uuid AS id`,
      reason: 'invalid input syntax for type uuid: "zzz" (code 22P02)',
    }),
    "no such table": (note) => ({
      query: sql`SELECT ${note}::text AS note FROM no_such_table`,
      reason: 'relation "no_such_table" does not exist (code 42P01)',
    }),
  };

  // LOC-79: the message was the failed SQL and nothing about why.
  // PGlite has one session, and the importer needs its own.
  it.runIf(hasRealPostgres)(
    "starts with Postgres's reason and code, then the SQL, and holds no value sent with it (LOC-79)",
    async () => {
      const notes = fc.stringMatching(/^[a-z]{10,20}[0-9]{4}$/);
      await database.rows(LEDGER);
      await database.rows(add(1, "first", 1, null));
      try {
        await database.db.withSession(async (session) => {
          await session.execute(LEDGER);
          await session.execute(add(1, "first", 1, null));
          const clients = { site: database.db as Db, importer: session };
          const asked = fc.record({
            client: fc.constantFrom<keyof typeof clients>("site", "importer"),
            kind: fc.constantFrom(...Object.keys(kinds)),
            note: notes,
          });
          await fc.assert(
            fc.asyncProperty(asked, async ({ client, kind, note }) => {
              const { query, reason } = kinds[kind]!(note);
              const error = await clients[client].execute(query).then(
                () => undefined,
                (error: unknown) => error,
              );
              const [first, ...rest] = errorMessage(error).split("\n");
              expect(first).toBe(reason);
              expect(rest.join("\n")).toMatch(/^Failed query: (?:INSERT|SELECT) /);
              expect(rest.join("\n")).toContain("$1");
              expect(errorMessage(error)).not.toContain(note);
            }),
            runs(60),
          );
        });
      } finally {
        await database.rows(sql`DROP TABLE IF EXISTS error_ledger`);
      }
    },
  );

  it("gives the reason alone when it has no code, as for a lost connection", () => {
    const reason = fc.string({ maxLength: 20 });
    const code = fc.option(fc.oneof(fc.stringMatching(/^[0-9A-Z]{5}$/), fc.nat()), {
      nil: undefined,
    });
    fc.assert(
      fc.property(reason, code, (reason, code) => {
        const cause = Object.assign(new Error(reason), code === undefined ? {} : { code });
        const error = new DrizzleQueryError("SELECT 1", undefined, cause);
        const shown = typeof code === "string" ? `${reason} (code ${code})` : reason;
        expect(errorMessage(error)).toBe(`${shown}\nFailed query: SELECT 1`);
      }),
      runs(100),
    );
  });
});
