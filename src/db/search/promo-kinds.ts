import { promoKinds } from "@/lib/search/words";
import { hasPromoType } from "./promo-types";
import type { WordGroup } from "./word-group";

export const PROMO_TYPES: Record<string, string> = Object.fromEntries(
  Object.keys(promoKinds).map((word) => [word, word.replaceAll("_", "")]),
);

export const promoKindWords: WordGroup = {
  isWords: Object.fromEntries(
    Object.entries(PROMO_TYPES).map(([word, promoType]) => [word, () => hasPromoType(promoType)]),
  ),
};
