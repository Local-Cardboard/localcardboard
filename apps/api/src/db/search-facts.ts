import { sql } from "drizzle-orm";
import { rows, type Db } from "./query";
import {
  cardPrinting,
  cardSearchFacts,
  printingSearchFacts,
  searchFactsState,
  type SearchFactsKind,
} from "./schema";
import {
  everyGame,
  frontArt,
  paperPrintCount,
  paperSetCount,
  printCount,
  reprint,
  setCount,
} from "./search/card-printings";
import {
  artist,
  BY_DATE,
  cheapestPrintingIds,
  flavor,
  illustrationCount,
  NEW_FIRST,
  picturePrinting,
} from "./search/printing-words";
import type { FreshSearchFacts } from "./search/word-group";
import { cardKey, isShown } from "./shown-printings";

// An import passes `lock` and holds the flags until it commits. It marks the facts fresh
// again on the strength of this read, so a write that another session commits after the
// read must not go unnoticed: that session's trigger waits for the import, then clears the
// flag. The rows are locked in the order the triggers' own UPDATE reads them.
export async function readSearchFactsFreshness(
  db: Db,
  { lock = false }: { lock?: boolean } = {},
): Promise<FreshSearchFacts> {
  const found = await rows<{ kind: SearchFactsKind; fresh: boolean }>(
    db,
    sql`SELECT ${searchFactsState.kind} AS kind, ${searchFactsState.fresh} AS fresh
      FROM ${searchFactsState}${lock ? sql` FOR UPDATE` : sql``}`,
  );
  const fresh: FreshSearchFacts = { cards: false, prices: false };
  for (const row of found) {
    if (row.kind === "cards") fresh.cards = row.fresh;
    else if (row.kind === "prices") fresh.prices = row.fresh;
  }
  return fresh;
}

export async function markSearchFactsFresh(
  tx: Db,
  kinds: readonly SearchFactsKind[],
): Promise<void> {
  // The rows lock in this order, so callers list 'cards' before 'prices' to avoid deadlocks.
  const values = sql.join(
    kinds.map((kind) => sql`(${kind}, true)`),
    sql`, `,
  );
  await tx.execute(
    sql`INSERT INTO ${searchFactsState} (${sql.identifier(searchFactsState.kind.name)}, ${sql.identifier(searchFactsState.fresh.name)})
      VALUES ${values}
      ON CONFLICT (${sql.identifier(searchFactsState.kind.name)}) DO UPDATE SET fresh = true`,
  );
}

async function refreshCardSearchFacts(tx: Db): Promise<void> {
  await tx.execute(sql`
    CREATE TEMP TABLE next_card_search_facts ON COMMIT DROP AS
    WITH game_counts AS (
      SELECT
        card AS card_key,
        (${printCount})::int AS prints,
        (${paperPrintCount})::int AS paper_prints,
        (${setCount})::int AS sets,
        (${paperSetCount})::int AS paper_sets
      FROM ${everyGame}
      GROUP BY 1
    ),
    illus_counts AS (
      SELECT ${cardKey} AS card_key, (${illustrationCount})::int AS illustrations
      FROM ${cardPrinting}
      WHERE ${isShown}
      GROUP BY 1
    )
    SELECT
      g.card_key,
      g.prints,
      g.paper_prints,
      g.sets,
      g.paper_sets,
      COALESCE(i.illustrations, 0) AS illustrations
    FROM game_counts g
    LEFT JOIN illus_counts i ON i.card_key = g.card_key`);

  await tx.execute(sql`
    DELETE FROM ${cardSearchFacts} f
    WHERE NOT EXISTS (SELECT 1 FROM next_card_search_facts n WHERE n.card_key = f.card_key)`);

  await tx.execute(sql`
    INSERT INTO ${cardSearchFacts} (card_key, prints, paper_prints, sets, paper_sets, illustrations)
    SELECT card_key, prints, paper_prints, sets, paper_sets, illustrations
    FROM next_card_search_facts
    ON CONFLICT (card_key) DO UPDATE SET
      prints = EXCLUDED.prints,
      paper_prints = EXCLUDED.paper_prints,
      sets = EXCLUDED.sets,
      paper_sets = EXCLUDED.paper_sets,
      illustrations = EXCLUDED.illustrations
    WHERE card_search_facts.prints IS DISTINCT FROM EXCLUDED.prints
       OR card_search_facts.paper_prints IS DISTINCT FROM EXCLUDED.paper_prints
       OR card_search_facts.sets IS DISTINCT FROM EXCLUDED.sets
       OR card_search_facts.paper_sets IS DISTINCT FROM EXCLUDED.paper_sets
       OR card_search_facts.illustrations IS DISTINCT FROM EXCLUDED.illustrations`);

  await tx.execute(sql`DROP TABLE next_card_search_facts`);
}

async function refreshPrintingSearchFacts(tx: Db): Promise<void> {
  await tx.execute(sql`
    CREATE TEMP TABLE next_printing_search_facts ON COMMIT DROP AS
    WITH shown AS (
      SELECT
        ${cardPrinting.scryfallId} AS id,
        ${cardKey} AS card,
        NOT ${picturePrinting} AS can_be_new,
        ${cardPrinting.rarity} AS rarity,
        ${frontArt} AS art,
        ${artist} AS artist,
        CASE WHEN NOT ${picturePrinting} THEN ${flavor} END AS flavor,
        ${cardPrinting.frame} AS frame,
        ${cardPrinting.releasedAt} AS released,
        ${reprint} AS reprint,
        ${cardPrinting.promo} AS promo,
        ${cardPrinting.variation} AS variation,
        substring(${cardPrinting.collectorNumber} FROM '[0-9]+')::numeric AS number
      FROM ${cardPrinting}
      WHERE ${isShown}
    ),
    first_rarity AS (
      SELECT DISTINCT ON (card, rarity) id FROM shown
      WHERE can_be_new AND rarity IS NOT NULL
      ORDER BY card, rarity, ${NEW_FIRST}
    ),
    first_art AS (
      SELECT DISTINCT ON (card, art) id FROM shown
      WHERE can_be_new AND art IS NOT NULL
      ORDER BY card, art, ${BY_DATE}
    ),
    first_artist AS (
      SELECT DISTINCT ON (card, artist) id FROM shown
      WHERE can_be_new AND artist IS NOT NULL
      ORDER BY card, artist, ${BY_DATE}
    ),
    first_flavor AS (
      SELECT DISTINCT ON (card, flavor) id FROM shown
      WHERE can_be_new AND flavor IS NOT NULL
      ORDER BY card, flavor, ${BY_DATE}
    ),
    first_frame AS (
      SELECT DISTINCT ON (card, frame) id FROM shown
      WHERE can_be_new AND frame IS NOT NULL
      ORDER BY card, frame, ${BY_DATE}
    ),
    cheapest AS (
      ${cheapestPrintingIds}
    )
    SELECT
      s.id AS scryfall_id,
      (fa.id IS NOT NULL) AS new_art,
      (fa.id IS NULL OR fart.id IS NOT NULL) AS new_artist,
      (fr.id IS NOT NULL) AS new_rarity,
      (fflav.id IS NOT NULL) AS new_flavor,
      (ffr.id IS NOT NULL) AS new_frame,
      (ch.scryfall_id IS NOT NULL) AS cheapest_usd
    FROM shown s
    LEFT JOIN first_art fa ON fa.id = s.id
    LEFT JOIN first_artist fart ON fart.id = s.id
    LEFT JOIN first_rarity fr ON fr.id = s.id
    LEFT JOIN first_flavor fflav ON fflav.id = s.id
    LEFT JOIN first_frame ffr ON ffr.id = s.id
    LEFT JOIN cheapest ch ON ch.scryfall_id = s.id`);

  await tx.execute(sql`
    DELETE FROM ${printingSearchFacts} f
    WHERE NOT EXISTS (SELECT 1 FROM next_printing_search_facts n WHERE n.scryfall_id = f.scryfall_id)`);

  await tx.execute(sql`
    INSERT INTO ${printingSearchFacts}
      (scryfall_id, new_art, new_artist, new_rarity, new_flavor, new_frame, cheapest_usd)
    SELECT scryfall_id, new_art, new_artist, new_rarity, new_flavor, new_frame, cheapest_usd
    FROM next_printing_search_facts
    ON CONFLICT (scryfall_id) DO UPDATE SET
      new_art = EXCLUDED.new_art,
      new_artist = EXCLUDED.new_artist,
      new_rarity = EXCLUDED.new_rarity,
      new_flavor = EXCLUDED.new_flavor,
      new_frame = EXCLUDED.new_frame,
      cheapest_usd = EXCLUDED.cheapest_usd
    WHERE printing_search_facts.new_art IS DISTINCT FROM EXCLUDED.new_art
       OR printing_search_facts.new_artist IS DISTINCT FROM EXCLUDED.new_artist
       OR printing_search_facts.new_rarity IS DISTINCT FROM EXCLUDED.new_rarity
       OR printing_search_facts.new_flavor IS DISTINCT FROM EXCLUDED.new_flavor
       OR printing_search_facts.new_frame IS DISTINCT FROM EXCLUDED.new_frame
       OR printing_search_facts.cheapest_usd IS DISTINCT FROM EXCLUDED.cheapest_usd`);

  await tx.execute(sql`DROP TABLE next_printing_search_facts`);
}

/**
 * Recomputes card_search_facts and printing_search_facts and marks both fresh.
 * Safe to call inside an existing import transaction or standalone.
 */
export async function refreshSearchFacts(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    // An import may have just populated card_printing without ANALYZE, so avoid
    // nested-loop joins across the whole table, and give the 5 DISTINCT ON sorts
    // enough work_mem to stay in memory instead of spilling to disk.
    await tx.execute(sql`SET LOCAL enable_nestloop = off`);
    await tx.execute(sql`SET LOCAL work_mem = '64MB'`);
    await refreshCardSearchFacts(tx);
    await refreshPrintingSearchFacts(tx);
    await tx.execute(sql`SET LOCAL enable_nestloop TO DEFAULT`);
    await markSearchFactsFresh(tx, ["cards", "prices"]);
  });
}

/**
 * Updates only printing_search_facts.cheapest_usd and marks prices fresh.
 * Call only when card-side facts are already fresh so printing_search_facts holds
 * the current set of shown printings.
 */
export async function refreshCheapestUsd(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL enable_nestloop = off`);
    await tx.execute(sql`SET LOCAL work_mem = '64MB'`);
    await tx.execute(sql`
      WITH cheapest AS (
        ${cheapestPrintingIds}
      ),
      next_flags AS (
        SELECT f.scryfall_id, (c.scryfall_id IS NOT NULL) AS cheapest_usd
        FROM ${printingSearchFacts} f
        LEFT JOIN cheapest c ON c.scryfall_id = f.scryfall_id
      )
      UPDATE ${printingSearchFacts} f
      SET cheapest_usd = n.cheapest_usd
      FROM next_flags n
      WHERE f.scryfall_id = n.scryfall_id
        AND f.cheapest_usd IS DISTINCT FROM n.cheapest_usd`);
    await tx.execute(sql`SET LOCAL enable_nestloop TO DEFAULT`);
    await markSearchFactsFresh(tx, ["prices"]);
  });
}
