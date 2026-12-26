// The stored index behind name suggestions: built the same from the same cards, never seen
// half built, and folded and sorted as the search daemon does it.
// Covers src/db/card-names.ts and the folding in src/db/fold.ts.
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cardName, rebuildCardNameIndex } from "@/db/card-names";
import type { Db } from "@/db/query";
import { foldName as foldInSql } from "@/db/fold";
import { foldName, nameAsSpaced } from "@/db/search/daemon-ops";
import { suggest } from "@/db/search/suggest";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { importNamedCards } from "./name-catalog";

const FULL = process.env.LCB_PROOFS === "full";
const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";

let database: TestDatabase;

const CARDS = [
  { name: "Sol Ring", rank: 1, otherNames: ["Rick, Steadfast Leader"] },
  { name: "Solrin Gale", rank: 90 },
  { name: "Fire // Ice", rank: 90 },
  { name: "Fire Covenant" },
  { name: "Ice Covenant" },
  // Three cards of one name, told apart only by their card keys.
  ...[1, 2, 3].map(() => ({ name: "The Twin" })),
  { name: "Jötun Grunt", rank: 5000 },
];

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await importNamedCards(database, CARDS);
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

const TABLES = ["card_name_index", "card_name_vocab", "card_name_vkey", "card_name_mwkey"];

// Every row of the four tables, read by one statement as a suggestion reads them.
const wholeIndex = (db: Db) => {
  const each = TABLES.map(
    // Named, as the driver keeps only the last of the columns that share a name.
    (name) =>
      sql`(SELECT array_agg(t::text ORDER BY t::text) FROM ${sql.identifier(name)} AS t) AS ${sql.identifier(name)}`,
  );
  return db.execute(sql`SELECT ${sql.join(each, sql`, `)}`).then((found) => JSON.stringify(found));
};

describe("the card name index", () => {
  it("is built the same whatever order Postgres reads the cards in", async () => {
    const built = await wholeIndex(database.db);
    const joins = ["hashjoin", "mergejoin", "nestloop"].map((join) =>
      sql.identifier(`enable_${join}`),
    );
    for (const join of joins) {
      // An updated row moves to the end of its table, and each join gives rows in an order
      // of its own.
      await database.rows(sql`UPDATE card_printing SET data = data WHERE edhrec_rank = 90`);
      await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
      await database.db.transaction(async (tx) => {
        for (const other of joins)
          if (other !== join) await tx.execute(sql`SET LOCAL ${other} = off`);
        await rebuildCardNameIndex(tx);
      });
      expect(await wholeIndex(database.db)).toBe(built);
    }
  });

  // A suggestion reads the four tables in one statement, so these are all the moments a
  // rebuild could be caught half done.
  it.runIf(hasRealPostgres)("is seen whole after each statement of a rebuild", async () => {
    const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      const reader = drizzle({ client: other }) as unknown as Db;
      const read = async () => [await wholeIndex(reader), await suggest(reader, "sol rin")];
      const before = await read();
      let seen = 0;
      const watched = (tx: Db): Db =>
        new Proxy(tx, {
          get(target, key) {
            const value = Reflect.get(target, key) as unknown;
            if (key !== "execute" || typeof value !== "function") return value;
            return async (...query: unknown[]) => {
              const found = (await value.apply(target, query)) as unknown;
              expect(await read()).toEqual(before);
              seen++;
              return found;
            };
          },
        });
      await database.rows(
        sql`UPDATE card_printing SET data = jsonb_set(data, '{name}', '"Sul Ring"')
          WHERE name = 'Sol Ring'`,
      );
      await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
      const whole = {
        transaction: (work: (tx: Db) => Promise<void>) =>
          database.db.transaction((tx) => work(watched(tx))),
      };
      await rebuildCardNameIndex(whole as unknown as Db);
      // 3 nameSources statements + oldIndex read + index delete/insert + oldVocab read +
      // vocab/vkey rebuild (4 statements, as "sol" -> "sul" changed the vocabulary) +
      // mwkey delete/upsert.
      expect(seen).toBe(13);
      const [index, answer] = await read();
      expect(index).not.toBe(before[0]);
      expect(answer).toMatchObject({ names: [{ name: "Solrin Gale" }, { name: "Sul Ring" }] });
    } finally {
      await other.end();
    }
  });
});

describe("the database", () => {
  // The suggester keeps "the first words" in the database's own order, and the daemon keeps
  // them in byte order. C.UTF-8 and en_US agree. Czech, which sorts "ch" after "h", doesn't.
  it("sorts words as the daemon sorts bytes", async () => {
    const words = [...LETTERS, ...[...LETTERS].flatMap((a) => [...LETTERS].map((b) => a + b))];
    const reversed = JSON.stringify(words.toReversed());
    const [found] = await database.rows<{ sorted: string[] }>(
      sql`SELECT array_agg(word ORDER BY word) AS sorted
        FROM jsonb_array_elements_text(${reversed}::text::jsonb) AS word`,
    );
    expect(found!.sorted).toEqual(words.toSorted());
  });

  it.runIf(FULL)(
    "folds each character as the typed text's is folded, to letters and digits",
    { timeout: 600_000 },
    async () => {
      const folded = await database.rows<{ point: number; folded: string }>(
        sql`SELECT * FROM (SELECT point, ${foldInSql(sql`chr(point)`)} AS folded
          FROM generate_series(1, 1114111) AS point
          WHERE point NOT BETWEEN 55296 AND 57343) AS each WHERE folded <> ''`,
      );
      const typed: { point: number; folded: string }[] = [];
      const wrong: number[] = [];
      for (let point = 1; point <= 0x10ffff; point++) {
        const character = String.fromCodePoint(point);
        const text = foldName(character);
        if (text !== "") typed.push({ point, folded: text });
        if (!/^[a-z0-9]*$/.test(text)) wrong.push(point);
        if (!/^[a-z0-9 ]*$/.test(nameAsSpaced(`a${character}b`))) wrong.push(point);
      }
      expect(wrong).toEqual([]);
      expect(typed.length).toBeGreaterThan(62);
      expect(folded).toEqual(typed);
    },
  );
});
