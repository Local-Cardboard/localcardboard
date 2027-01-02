import { sql } from "drizzle-orm";
import type { OddRecord } from "@/lib/odd-records";
import { BRAKE_LIMITS, letThroughCounts, safetyBrake, type BrakeShare } from "@/lib/safety-brake";
import { countChanged, rows, type Db } from "./query";
import { cardRulings } from "./schema";
import type { StagingTable } from "./staging";

export const RULING_STAGING = {
  rulings: {
    name: "scryfall_ruling_staging",
    columns: { line: "integer", oracle_id: "uuid", ruling: "jsonb" },
  },
} as const satisfies Record<string, StagingTable>;

export type RulingChanges = {
  cards: number;
  cardsAdded: number;
  cardsChanged: number;
  cardsRemoved: number;
  brakeOverridden?: BrakeShare[];
};

export async function applyRulings(
  tx: Db,
  flags: { allowMissing: boolean; oddRecords: readonly OddRecord[] },
): Promise<RulingChanges> {
  await tx.execute(sql`SET LOCAL work_mem = '64MB'`);
  const staging = sql.identifier(RULING_STAGING.rulings.name);
  await tx.execute(sql`ANALYZE ${staging}`);
  const oddOracleIds = flags.oddRecords.flatMap((odd) => (odd.id ? [odd.id] : []));
  const oddIds = JSON.stringify(oddOracleIds);
  const hasOddLine = sql`oracle_id IN (
    SELECT jsonb_array_elements_text(${oddIds}::text::jsonb)::uuid)`;
  // A line the file repeats is one ruling. A card with an odd line keeps what is stored, even
  // if that is nothing, as its other lines alone would look like all its rulings.
  await tx.execute(sql`
    CREATE TEMPORARY TABLE scryfall_ruling_staged ON COMMIT DROP AS
    SELECT oracle_id, jsonb_agg(ruling ORDER BY ruling->>'publishedAt', line) AS rulings
    FROM (SELECT oracle_id, ruling, min(line) AS line FROM ${staging} GROUP BY oracle_id, ruling) once
    WHERE NOT ${hasOddLine}
    GROUP BY oracle_id
    UNION ALL
    SELECT oracle_id, rulings FROM ${cardRulings} WHERE ${hasOddLine}`);
  await tx.execute(sql`ANALYZE scryfall_ruling_staged`);
  // Stored rulings are counted once each, as older imports stored a repeated line twice.
  // Staged rows from the file are already deduplicated by GROUP BY above; only cards kept
  // from card_rulings due to an odd line can carry legacy duplicates.
  const heldRulings = sql`(SELECT count(*)::int FROM (
    SELECT DISTINCT oracle_id, ruling FROM ${cardRulings}, jsonb_array_elements(rulings) AS ruling
  ) once)`;
  const stagedRulings =
    oddOracleIds.length === 0
      ? sql`coalesce(sum(jsonb_array_length(rulings)), 0)::int`
      : sql`coalesce(sum(jsonb_array_length(rulings)) FILTER (WHERE NOT ${hasOddLine}), 0)::int
          + (SELECT count(*)::int FROM (
              SELECT DISTINCT oracle_id, ruling
              FROM scryfall_ruling_staged, jsonb_array_elements(rulings) AS ruling
              WHERE ${hasOddLine}
            ) odd_once)`;
  const [totals] = await rows<{ cards: number; stored: number; staged: number; held: number }>(
    tx,
    sql`SELECT staged_totals.cards,
          (SELECT count(*)::int FROM ${cardRulings}) AS stored,
          staged_totals.staged,
          ${heldRulings} AS held
        FROM (
          SELECT count(*)::int AS cards,
            ${stagedRulings} AS staged
          FROM scryfall_ruling_staged
        ) staged_totals`,
  );
  const { cards, stored, staged, held } = totals!;

  const cardsRemoved = await countChanged(
    tx,
    sql`DELETE FROM ${cardRulings} WHERE NOT EXISTS (
          SELECT FROM scryfall_ruling_staged s WHERE s.oracle_id = ${cardRulings.oracleId})
        RETURNING 1`,
  );
  const shares = [
    { what: "cards with rulings", wouldGo: cardsRemoved, outOf: stored },
    { what: "rulings", wouldGo: Math.max(held - staged, 0), outOf: held },
  ];
  const brakeOverridden = safetyBrake([{ limit: BRAKE_LIMITS.rulings, shares }], flags);

  const cardsChanged = await countChanged(
    tx,
    sql`UPDATE ${cardRulings} SET rulings = s.rulings, updated_at = now()
        FROM scryfall_ruling_staged s
        WHERE s.oracle_id = ${cardRulings.oracleId} AND s.rulings <> ${cardRulings.rulings}
        RETURNING 1`,
  );
  const cardsAdded = await countChanged(
    tx,
    sql`INSERT INTO ${cardRulings} (oracle_id, rulings)
        SELECT oracle_id, rulings FROM scryfall_ruling_staged
        ON CONFLICT (oracle_id) DO NOTHING
        RETURNING 1`,
  );
  if (cardsAdded > 0 || cardsChanged > 0 || cardsRemoved > 0) {
    await tx.execute(sql`SELECT pg_stat_force_next_flush()`);
  }
  return { cards, cardsAdded, cardsChanged, cardsRemoved, ...letThroughCounts(brakeOverridden) };
}
