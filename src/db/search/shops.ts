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

// shop: (#110), our own copy word (decision 68): shop:planar-games-tulsa (a slug) or
// shop:"gaming hoard" (part of a name) finds what the shops it names have, through the
// counted shops with a name (src/db/shops.ts). Every pair's shop is already counted, so a
// named shop outside the search area has no pair; its kept warning says so, as it does
// of a text naming no shop (decision 73). Research note §2, "Shops".
export const shopWords: WordGroup = {
  copyConditions: { shop: shopCondition },
  keptWarnings: { shop: shopWarning },
};

// The copy is at a shop the text names; a card with no fitting copy never matches it,
// with a minus sign or without.
function shopCondition(term: Term): CopyCondition {
  const named = countedShops({ name: term.value });
  return {
    pair: sql`${copy.shopId} IN (SELECT named.id FROM ${named} AS named)`,
    printing: NEEDS_A_COPY,
  };
}

// Why the term matches nothing, when it doesn't: it names no listed shop, or only shops
// outside the search area. A text naming a shop inside the area gets no warning, though
// it may name others outside it.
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

// "Test OKC Collectibles is 97.8 miles away, outside the 10-mile search area".
function outsideReason(shops: FoundShop[], area: Area): string {
  const away = shops.map(
    ({ name, distanceMiles = 0 }) => `${name} is ${distanceMiles.toFixed(1)} miles away`,
  );
  return `${away.join(", ")}, outside the ${Number(area.miles.toFixed(1))}-mile search area`;
}
