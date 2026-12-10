import { getTableName, sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rows, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { search } from "@/db/search/engine";
import { checkDeck } from "@/lib/deck/check";
import type { DeckList } from "@/lib/deck/deck-list";
import { database, searchData } from "./search-data";
import { searchLines } from "./search-fixtures";

searchData({ printings: searchLines, control: "Shock", controlSearch: "shock" });

const deck: DeckList = {
  source: { kind: "paste" },
  entries: [{ section: "main", quantity: 1, name: "Lightning Bolt" }],
  leftOut: [],
};

const dialect = new PgDialect();
const readsPrintings = `"${getTableName(cardPrinting)}"`;
const jitOf = async (db: Db) =>
  (await rows<{ jit: string }>(db, sql`SELECT current_setting('jit') AS jit`))[0]!.jit;

// db, and each transaction opened on it, with every statement that reads printings
// first noting the jit it runs with.
function watched(db: Db, jits: string[]): Db {
  return new Proxy(db, {
    get(target, key, receiver) {
      if (key === "transaction") {
        return (work: (tx: Db) => Promise<unknown>) =>
          target.transaction((tx) => work(watched(tx, jits)));
      }
      if (key !== "execute") return Reflect.get(target, key, receiver);
      return async (query: SQL) => {
        if (dialect.sqlToQuery(query).sql.includes(readsPrintings)) jits.push(await jitOf(target));
        return target.execute(query);
      };
    },
  });
}

async function jitsDuring(db: Db, work: (db: Db) => Promise<unknown>): Promise<Set<string>> {
  const jits: string[] = [];
  await work(watched(db, jits));
  return new Set(jits);
}

const checked = async (db: Db) => {
  const check = await checkDeck(db, deck);
  expect(check.ok && check.entries.map(({ card }) => card.found)).toEqual(["card"]);
};
const searched = async (db: Db) => {
  const result = await search(db, { text: "lightning bolt include:unstocked" });
  expect(result.ok && result.cards.length).toBeGreaterThan(0);
};

describe("a timed read's settings", () => {
  beforeEach(async () => {
    await database.db.execute(sql`SET jit = on`);
  });

  afterEach(async () => {
    await database.db.execute(sql`RESET jit`);
  });

  it("run a deck check and a Postgres search with jit off, though the session has it on", async () => {
    expect(await jitsDuring(database.db, checked)).toEqual(new Set(["off"]));
    expect(await jitsDuring(database.db, searched)).toEqual(new Set(["off"]));
    expect(await jitOf(database.db)).toBe("on");
  });

  it("leave the caller's jit as it was when the read runs inside its transaction", async () => {
    await database.db.transaction(async (tx) => {
      expect(await jitsDuring(tx, checked)).toEqual(new Set(["off"]));
      expect(await jitsDuring(tx, searched)).toEqual(new Set(["off"]));
      expect(await jitOf(tx)).toBe("on");
    });
  });

  it("keep a read's own trigram threshold alongside jit off", async () => {
    await database.db.transaction(async (tx) => {
      // At 1, only an exact word passes, so a suggestion needs the read's own threshold.
      await tx.execute(sql`SET LOCAL pg_trgm.word_similarity_threshold = '1'`);
      const suggested = async (db: Db) => {
        const result = await search(db, { text: "lightening bolt" });
        expect(result).toMatchObject({ ok: true, didYouMean: { name: "Lightning Bolt" } });
      };
      expect(await jitsDuring(tx, suggested)).toEqual(new Set(["off"]));
    });
  });
});
