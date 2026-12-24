import fc from "fast-check";
import { sql, TransactionRollbackError } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { causeWithCode, rows, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { prepareSqlSearch } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { dayAfter } from "../import-helpers";
import { fakeScryfall, syntheticId } from "../scryfall-fixtures";
import { setListLines } from "../search-fixtures";
import { runs } from "./runs";
import { madeUp } from "./sql-words-a-cards";

// What the database itself keeps true of its rows, whatever is written to them: its checks,
// its trigger and its indexes.

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetShops(database);
  await resetScryfall(database);
});

afterAll(async () => {
  try {
    await resetShops(database);
    await resetScryfall(database);
    // A publication left here would decide what a later file's searches answer from.
    await database.db.execute(sql`DELETE FROM search_publication`);
  } finally {
    await database.close();
  }
});

// Runs `work` in a transaction, or in part of `within`, and takes back what it wrote.
async function undone<T>(work: (tx: Db) => Promise<T>, within: Db = database.db): Promise<T> {
  let result: T | undefined;
  const transaction = within.transaction(async (tx) => {
    result = await work(tx);
    tx.rollback();
  });
  await transaction.catch((error: unknown) => {
    if (!(error instanceof TransactionRollbackError)) throw error;
  });
  return result as T;
}

const store = (tx: Db, objects: readonly Record<string, unknown>[]) =>
  tx.execute(sql`INSERT INTO card_printing (data)
    SELECT object FROM jsonb_array_elements(${JSON.stringify(objects)}::text::jsonb) AS object`);

describe("the search publication", () => {
  it("drops its generation when the published revision changes and no other generation comes with it (#966)", async () => {
    const KEPT = Symbol("kept");
    const generations = [null, "older", "newer"];
    const starts = [4, 5].flatMap((published) =>
      generations.map((generation) => ({ published, generation })),
    );
    // Every statement an older or a newer release could send, by what it sets.
    const writes = [KEPT, 4, 5, 6].flatMap((published) =>
      [KEPT, ...generations].flatMap((generation) =>
        [KEPT, 9].map((revision) => ({ published, generation, revision })),
      ),
    );
    await undone(async (tx) => {
      for (const start of starts) {
        for (const write of writes) {
          await tx.execute(sql`DELETE FROM search_publication`);
          await tx.execute(sql`INSERT INTO search_publication
            (id, revision, full_revision, published_revision, generation)
            VALUES (1, 8, 0, ${start.published}, ${start.generation})`);
          const set = [
            ...(write.published === KEPT ? [] : [sql`published_revision = ${write.published}`]),
            ...(write.generation === KEPT ? [] : [sql`generation = ${write.generation}`]),
            ...(write.revision === KEPT ? [] : [sql`revision = ${write.revision}`]),
          ];
          if (set.length === 0) continue;
          const [stored] = await rows<{ published: string; generation: string | null }>(
            tx,
            sql`UPDATE search_publication SET ${sql.join(set, sql`, `)}
              RETURNING published_revision::text AS published, generation`,
          );
          const published = write.published === KEPT ? start.published : write.published;
          const given = write.generation === KEPT ? start.generation : write.generation;
          const confirmed = published === start.published || given !== start.generation;
          const wanted = { published: String(published), generation: confirmed ? given : null };
          if (stored?.published !== wanted.published || stored.generation !== wanted.generation) {
            expect({ start, write, stored }).toEqual({ start, write, stored: wanted });
          }
        }
      }
    });
  });
});

// A price's cents, rounded as Postgres rounds one to two decimals, half away from zero.
function centsOf({ digits, places }: { digits: bigint; places: number }): bigint {
  if (places <= 2) return digits * 10n ** BigInt(2 - places);
  const unit = 10n ** BigInt(places - 2);
  const size = digits < 0n ? -digits : digits;
  const rounded = (size + unit / 2n) / unit;
  return digits < 0n ? -rounded : rounded;
}

describe("a stored price", () => {
  const PRINTING = syntheticId(1);
  const writes = {
    "card_price.price": (price: string) =>
      sql`INSERT INTO card_price (scryfall_id, provider, finish, price, currency, price_date)
        VALUES (${PRINTING}, 'tcgplayer', 'nonfoil', ${price}, 'USD', '2026-11-24') RETURNING price`,
    "stock_line.shop_price": (price: string) =>
      sql`INSERT INTO stock_line
        (shop_id, scryfall_id, finish, condition, lang, in_stock, shop_price, source)
        SELECT id, ${PRINTING}, 'nonfoil', 'near_mint', 'en', true, ${price}, 'test'
        FROM shop RETURNING shop_price AS price`,
  };

  beforeEach(async () => {
    await loadShops(database.db, [testShop("priced")]);
    await store(database.db, [madeUp(1, {})]);
  });

  it("is written in one of these columns alone", async () => {
    const columns = await database.rows<{ name: string }>(sql`
      SELECT c.relname || '.' || a.attname AS name
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE a.atttypid = 'numeric'::regtype AND a.attnum > 0 AND a.attgenerated = ''
        AND NOT a.attisdropped AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
      ORDER BY 1`);
    expect(columns.map(({ name }) => name)).toEqual(Object.keys(writes));
  });

  it("is kept to the cent from 0.01 to 99999999.99, and any other value refused, NaN too (#561, #583)", async () => {
    const LAST = 9_999_999_999n;
    const near = (cents: bigint) =>
      fc.bigInt({ min: cents * 1_000n - 2_000n, max: cents * 1_000n + 2_000n });
    const amount = fc
      .oneof(
        near(0n),
        near(1n),
        near(LAST),
        fc.bigInt({ min: -(LAST * 1_000n), max: LAST * 1_000n }),
        fc.bigInt({ min: 1n, max: 100_000_000n }),
      )
      .map((digits) => ({ digits, places: 5 }));
    const plain = amount.map(({ digits, places }) => {
      const size = String(digits < 0n ? -digits : digits).padStart(places + 1, "0");
      const text = `${digits < 0n ? "-" : ""}${size.slice(0, -places)}.${size.slice(-places)}`;
      return { text, cents: centsOf({ digits, places }) };
    });
    const power = fc
      .tuple(fc.integer({ min: -9, max: 99 }), fc.integer({ min: -4, max: 400 }))
      .map(([digits, exponent]) => ({
        text: `${digits}e${exponent}`,
        cents:
          exponent < 0
            ? centsOf({ digits: BigInt(digits), places: -exponent })
            : BigInt(digits) * 10n ** BigInt(exponent + 2),
      }));
    const noNumber = fc
      .constantFrom("NaN", "nan", "NAN", " NaN ", "Infinity", "-Infinity", "inf")
      .map((text) => ({ text, cents: undefined }));
    const price: fc.Arbitrary<{ text: string; cents: bigint | undefined }> = fc.oneof(
      { weight: 6, arbitrary: plain },
      { weight: 1, arbitrary: power },
      { weight: 1, arbitrary: noNumber },
    );
    await undone((outer) =>
      fc.assert(
        fc.asyncProperty(price, async ({ text, cents }) => {
          const takes = cents !== undefined && cents >= 1n && cents <= LAST;
          for (const [column, write] of Object.entries(writes)) {
            const kept = await undone((tx) => rows<{ price: string }>(tx, write(text)), outer).then(
              ([stored]) => stored?.price,
              (error: unknown) => {
                // A check it fails, or a number too large for the column.
                if (causeWithCode(error, "23514") ?? causeWithCode(error, "22003"))
                  return "refused";
                throw error;
              },
            );
            const wanted = takes
              ? `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`
              : "refused";
            expect({ column, kept }).toEqual({ column, kept: wanted });
          }
        }),
        {
          ...runs(80),
          examples: [
            [{ text: "NaN", cents: undefined }],
            [{ text: "0.004", cents: 0n }],
            [{ text: "0.005", cents: 1n }],
            [{ text: "99999999.995", cents: LAST + 1n }],
          ],
        },
      ),
    );
  });
});

describe("Scryfall's set list", () => {
  const example = JSON.parse(setListLines[0]!) as Record<string, unknown>;
  const setId = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
  const CODES = ["trk", "aaa", "bbb", "ccc"];
  // Each set's code in one list, by the set's number; a set left out isn't in it.
  const list = fc
    .tuple(
      fc.uniqueArray(fc.nat({ max: 4 }), { minLength: 1, maxLength: 4 }),
      fc.shuffledSubarray(CODES, { minLength: 4 }),
    )
    .map(([sets, codes]) => sets.map((set, n) => ({ set, code: codes[n]! })));
  const lists = fc.array(list, { minLength: 2, maxLength: 4 });

  it("is imported whole after any other, each code with the set that has it now (#806)", async () => {
    const all = [...Array(5).keys()].map(setId);
    const stored = () =>
      database.rows<{ id: string; code: string; missing: boolean }>(
        sql`SELECT scryfall_id AS id, code, missing_since IS NOT NULL AS missing FROM card_set
          ORDER BY scryfall_id`,
      );
    await fc.assert(
      fc.asyncProperty(lists, async (sequence) => {
        await resetScryfall(database);
        const fake = fakeScryfall({ lines: [JSON.stringify(madeUp(1, {}))], symbols: [] });
        const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
        const seen = new Set<string>();
        const steps = sequence.flatMap((sets, n) =>
          n === sequence.length - 1 ? [sets, sets] : [sets],
        );
        for (const [n, sets] of steps.entries()) {
          fake.state.updatedAt = dayAfter(fake.state.updatedAt);
          fake.state.sets = sets.map(({ set, code }) => ({
            ...example,
            ...{ id: setId(set), code, name: `Set ${set}` },
            ...{ block_code: undefined, parent_set_code: undefined },
          }));
          // The nights' lists differ more than the import lets through by itself.
          const outcome = await importScryfall({ db: database.db, client, allowMissing: true });
          expect(outcome).toMatchObject({ status: "succeeded" });
          for (const { set } of sets) seen.add(setId(set));

          const held = await stored();
          expect(held.map(({ id }) => id)).toEqual(all.filter((id) => seen.has(id)));
          expect(held.filter(({ missing }) => !missing).map(({ id, code }) => [id, code])).toEqual(
            [...sets].sort((a, b) => a.set - b.set).map(({ set, code }) => [setId(set), code]),
          );
          if (n === steps.length - 1) {
            const nothing = { added: 0, changed: 0, markedMissing: 0, returned: 0 };
            expect(outcome.counts).toMatchObject({ sets: nothing });
          }
        }
      }),
      {
        ...runs(2),
        examples: [
          [[[{ set: 0, code: "trk" }], [{ set: 1, code: "trk" }], [{ set: 0, code: "trk" }]]],
        ],
      },
    );
  });
});

describe("the index of whole names", () => {
  it("has no pending rows after any write to the printings, kept or taken back (#985)", async () => {
    const write = fc.record({
      kind: fc.constantFrom("insert", "insert", "update", "delete"),
      from: fc.nat({ max: 40 }),
      count: fc.integer({ min: 1, max: 40 }),
      keep: fc.boolean(),
    });
    let renamed = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(write, { minLength: 1, maxLength: 5 }), async (writes) => {
        await database.rows(sql`DELETE FROM card_printing`);
        for (const { kind, from, count, keep } of writes) {
          const numbers = Array.from({ length: count }, (_, n) => from + n);
          const listed = numbers.map(syntheticId).join(",");
          const ids = sql`ANY(${`{${listed}}`}::uuid[])`;
          renamed += 1;
          const run = async (tx: Db) => {
            await tx.execute(sql`DELETE FROM card_printing WHERE scryfall_id = ${ids}
              AND ${kind !== "update"}`);
            if (kind === "insert") {
              await store(
                tx,
                numbers.map((n) => madeUp(n, { name: `Shock ${n}` })),
              );
            }
            if (kind === "update") {
              await tx.execute(sql`UPDATE card_printing
                SET data = jsonb_set(data, '{name}', to_jsonb(${`Renamed ${renamed}`}::text))
                WHERE scryfall_id = ${ids}`);
            }
          };
          await (keep ? database.db.transaction(run) : undone(run));
          const [pending] = await database.rows<{ pages: number }>(sql`SELECT
            gin_clean_pending_list('card_printing_exact_names_idx'::regclass)::int AS pages`);
          expect({ kind, pending: pending?.pages }).toEqual({ kind, pending: 0 });
        }
      }),
      runs(10),
    );
  });
});

interface Plan {
  "Node Type": string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Rows Removed by Index Recheck"?: number;
  "Rows Removed by Filter"?: number;
  Plans?: Plan[];
}

describe("an exact name of one or two letters", () => {
  it("reads only the flavour names that begin and end with it (LOC-156)", async () => {
    const word = fc.string({
      unit: fc.constantFrom("a", "b", "x", "l", " ", "-", "é"),
      minLength: 1,
      maxLength: 6,
    });
    const named = word.filter((name) => /[a-zé]/.test(name)).map((name) => `Z${name}`);
    const flavorNames = fc.array(
      fc.oneof(
        named,
        word.filter((name) => /[a-zé]/.test(name)),
      ),
      {
        minLength: 10,
        maxLength: 40,
        size: "max",
      },
    );
    const typed = fc.string({
      unit: fc.constantFrom("a", "b", "x", "l", "z"),
      minLength: 1,
      maxLength: 2,
    });
    const reads = <T>(query: (tx: Db) => Promise<T>) => query(database.db);
    // What the index gives, but for printings taken back, which stay in it until a vacuum.
    const rowsRead = (plan: Plan): number =>
      (plan["Node Type"] === "Bitmap Heap Scan"
        ? plan["Actual Rows"]! +
          (plan["Rows Removed by Index Recheck"] ?? 0) +
          (plan["Rows Removed by Filter"] ?? 0)
        : 0) + (plan.Plans ?? []).reduce((total, inner) => total + rowsRead(inner), 0);
    await fc.assert(
      fc.asyncProperty(flavorNames, typed, async (names, name) => {
        const prepared = await prepareSqlSearch(reads, `!${name}`, {
          hiddenTags: [],
          area: undefined,
        });
        if (!prepared.ok) throw new Error(prepared.message);
        const plan = await undone(async (tx) => {
          await store(
            tx,
            names.map((flavor_name, n) => madeUp(n, { flavor_name })),
          );
          // Among so few printings Postgres would read them all, or all with a flavour name.
          await tx.execute(sql`SET LOCAL enable_seqscan = off`);
          await tx.execute(sql`DROP INDEX card_printing_present_fields_idx`);
          const [explained] = await rows<{ "QUERY PLAN": [{ Plan: Plan }] }>(
            tx,
            sql`EXPLAIN (ANALYZE, FORMAT JSON) SELECT FROM ${cardPrinting} WHERE ${prepared.printing}`,
          );
          return explained!["QUERY PLAN"][0].Plan;
        });
        expect(JSON.stringify(plan)).toContain("card_printing_folded_flavor_name_idx");
        const folded = names.map((flavor) =>
          flavor
            .toLowerCase()
            .replaceAll("é", "e")
            .replace(/[^a-z]/g, ""),
        );
        const alike = folded.filter((flavor) => flavor.startsWith(name) && flavor.endsWith(name));
        expect(rowsRead(plan)).toBeLessThanOrEqual(alike.length);
      }),
      runs(15),
    );
  });
});
