import { sql } from "drizzle-orm";
import type { Area } from "@/db/geography";
import type { TimedRead } from "@/db/query";
import { countedShops, listCountedShops, shopsOutside, type FoundShop } from "@/db/shops";
import type { Term } from "@/lib/search/reader";
import { copy } from "./copies";
import {
  NEEDS_A_COPY,
  type CopyCondition,
  type KeptWarning,
  type SearchContext,
  type WordGroup,
} from "./word-group";

export const shopWords: WordGroup = {
  copyConditions: { shop: shopCondition },
  keptWarnings: { shop: shopWarning },
};

function shopCondition(term: Term): CopyCondition {
  const named = countedShops({ name: term.value });
  return {
    pair: sql`${copy.shopId} IN (SELECT named.id FROM ${named} AS named)`,
    printing: NEEDS_A_COPY,
  };
}

async function shopWarning(
  read: TimedRead,
  term: Term,
  { area }: SearchContext,
): Promise<KeptWarning | undefined> {
  const inside = await read((tx) => listCountedShops(tx, { area, name: term.value }));
  if (inside.length > 0) return undefined;
  const outside = area ? await read((tx) => shopsOutside(tx, term.value, area)) : [];
  return area && outside.length > 0
    ? { kind: "outside-area", reason: outsideReason(outside, area) }
    : { kind: "no-such-shop", reason: `no shop matches "${term.value}"` };
}

function outsideReason(shops: FoundShop[], area: Area): string {
  const away = shops.map(
    ({ name, distanceMiles = 0 }) => `${name} is ${distanceMiles.toFixed(1)} miles away`,
  );
  return `${away.join(", ")}, outside the ${Number(area.miles.toFixed(1))}-mile search area`;
}
