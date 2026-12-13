import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rows, type Db } from "@/db/query";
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

const onlyExactWords = sql`SET LOCAL pg_trgm.word_similarity_threshold = '1'`;
const jitOf = async (db: Db) =>
  (await rows<{ jit: string }>(db, sql`SELECT current_setting('jit') AS jit`))[0]!.jit;

const checkOneCard = async (db: Db) => {
  const check = await checkDeck(db, deck);
  expect(check.ok && check.entries.map(({ card }) => card.found)).toEqual(["card"]);
};
const findOneCard = async (db: Db) => {
  const result = await search(db, { text: "lightning bolt include:unstocked" });
  expect(result.ok && result.cards.length).toBeGreaterThan(0);
};

describe("a timed read's settings", () => {
  beforeEach(async () => {
    await database.db.execute(sql`SET jit = on`);
    await database.db.execute(sql`CREATE TEMP VIEW card_printing AS
      SELECT * FROM public.card_printing WHERE current_setting('jit') = 'off'`);
    expect(await database.rows(sql`SELECT 1 FROM card_printing LIMIT 1`)).toHaveLength(0);
  });

  afterEach(async () => {
    await database.db.execute(sql`DROP VIEW IF EXISTS pg_temp.card_printing`);
    await database.db.execute(sql`RESET jit`);
  });

  it("run a deck check and a Postgres search with jit off, though the session has it on", async () => {
    await checkOneCard(database.db);
    await findOneCard(database.db);
    expect(await jitOf(database.db)).toBe("on");
  });

  it("leave the caller's jit as it was when the read runs inside its transaction", async () => {
    await database.db.transaction(async (tx) => {
      await checkOneCard(tx);
      await findOneCard(tx);
      expect(await jitOf(tx)).toBe("on");
    });
  });

  it("keep a read's own trigram threshold alongside jit off", async () => {
    await database.db.transaction(async (tx) => {
      await tx.execute(onlyExactWords);
      const result = await search(tx, { text: "lightening bolt" });
      expect(result).toMatchObject({ ok: true, didYouMean: { name: "Lightning Bolt" } });
    });
  });
});
