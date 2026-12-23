import { sql } from "drizzle-orm";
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
  flags: { allowMissing: boolean },
): Promise<RulingChanges> {
  const staging = sql.identifier(RULING_STAGING.rulings.name);
  await tx.execute(sql`
    CREATE TEMPORARY TABLE scryfall_ruling_staged ON COMMIT DROP AS
    SELECT oracle_id, jsonb_agg(ruling ORDER BY ruling->>'publishedAt', line) AS rulings
    FROM ${staging} GROUP BY oracle_id`);
  const [totals] = await rows<{ cards: number; stored: number; staged: number; held: number }>(
    tx,
    sql`SELECT (SELECT count(*)::int FROM scryfall_ruling_staged) AS cards,
          (SELECT count(*)::int FROM ${cardRulings}) AS stored,
          (SELECT count(*)::int FROM ${staging}) AS staged,
          (SELECT COALESCE(sum(jsonb_array_length(${cardRulings.rulings})), 0)::int
           FROM ${cardRulings}) AS held`,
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
  return { cards, cardsAdded, cardsChanged, cardsRemoved, ...letThroughCounts(brakeOverridden) };
}
