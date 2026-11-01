import { sql } from "drizzle-orm";
import { shop } from "@/db/schema";
import { shopNamed } from "@/db/shops";
import type { Term } from "@/lib/search/reader";
import { copy } from "./copies";
import { NEEDS_A_COPY, type CopyCondition, type WordGroup } from "./word-group";

// shop: (#110), our own copy word (decision 68): shop:planar-games-tulsa (a slug) or
// shop:"gaming hoard" (part of a name) finds what the shops it names have, through the
// shop lookup (shopNamed, src/db/shops.ts). Every pair's shop is already counted, so a
// named shop outside the search area has no pair; engine.ts warns of that, and of a
// text naming no shop (decision 74). Research note §2, "Shops".
export const shopWords: WordGroup = {
  copyConditions: { shop: shopCondition },
};

// The copy is at a shop the text names; a card with no fitting copy never matches it,
// with a minus sign or without.
function shopCondition(term: Term): CopyCondition {
  return {
    pair: sql`${copy.shopId} IN (SELECT ${shop.id} FROM ${shop} WHERE ${shopNamed(term.value)})`,
    printing: NEEDS_A_COPY,
  };
}
