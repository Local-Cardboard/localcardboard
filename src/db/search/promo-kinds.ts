import { promoKinds } from "@/lib/search/words";
import { hasPromoType } from "./promo-types";
import type { WordGroup } from "./word-group";

// Each measured promo type is the canonical is: value without underscores:
// judge_gift reads judgegift, including when searched by its alias.
export const PROMO_TYPES: Record<string, string> = Object.fromEntries(
  Object.keys(promoKinds).map((word) => [word, word.replaceAll("_", "")]),
);

export const promoKindWords: WordGroup = {
  isWords: Object.fromEntries(
    Object.entries(PROMO_TYPES).map(([word, promoType]) => [word, () => hasPromoType(promoType)]),
  ),
};
