import type { PrintingListing, PrintingShop } from "@localcardboard/contracts";

/** One printing's shops as the listings its entry in `printings` has. */
export const listingsOf = (shops: PrintingShop[]): PrintingListing[] =>
  shops.flatMap(({ slug, lines }) =>
    lines.map(({ finish, condition, language, shopPrice, madeUp }) => ({
      shop: slug,
      finish,
      condition,
      language,
      shopPrice,
      ...(madeUp && { madeUp }),
    })),
  );
