import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";

// A card's printings: what the words about a card's printing history read (#42, built
// in parts from #123), the print counts (print-counts.ts), in:, is:reprint, is:unique,
// is:firstprint, is:paperart and the new: words among them. They read every printing
// of the card, not only those the rest of the search matches: `prints>20 s:lea` finds
// the cards printed more than 20 times that have a printing in lea. Not a word group:
// each group that reads a card's history imports this.

// The printings search reads: never one with a content warning (decision 49), nor one
// Scryfall no longer lists (decision 77), whatever the search says. A card's history is
// read from these too.
export const searchable = sql`NOT ${cardPrinting.contentWarning} AND ${cardPrinting.missingSince} IS NULL`;

// The card a printing stands for: its oracle ID, or for a reversible card whose sides
// are different cards (decision 47), the printing itself.
export const card = sql`COALESCE(${cardPrinting.oracleId}, ${cardPrinting.scryfallId})`;

// True of the printings whose card's printings, taken together, pass `test`: an
// aggregate over them, each read through cardPrinting as any condition reads a printing
// (`count(*) > 20`, `bool_or(${cardPrinting.setCode} = 'lea')`). Every card's history is
// worked out once for the search, about 0.1 s on the full card database, and each
// printing looked up in it. `IS TRUE` keeps Postgres from joining it in instead: it
// can't tell how many cards pass, and joining three such terms with the rest of a search
// once took past the 5-second limit (prints>1 illustrations=1 sets=1; Nov 2, 2026).
export function cardsWhose(test: SQL): SQL {
  return sql`(${card} IN (
    SELECT ${card} FROM ${cardPrinting} WHERE ${searchable} GROUP BY 1 HAVING ${test})) IS TRUE`;
}

// How many sets the card was printed in, an aggregate for cardsWhose: sets and papersets
// (print-counts.ts) compare it, and is:unique is sets=1 (reprints.ts). Variations are
// left out, as Scryfall leaves them out of prints, though no card has a variation alone
// in a set, so leaving them in would find the same cards.
export const setCount = sql`count(DISTINCT ${cardPrinting.setCode}) FILTER (WHERE NOT ${cardPrinting.variation})`;

// One artwork a printing, its front face's for a two-faced one; none when it has no art.
// illustrations counts these (print-counts.ts), and new:art and new:artist compare them
// (new-printings.ts).
export const frontArt = sql`${cardPrinting.illustrationIds}[1]`;

// Scryfall's own flag on the printing (`reprint`), not worked out from dates: mostly
// every printing in the set the card first came out in is new (tle 74 and 171) and the
// rest are reprints, though some promos beside that set are new too (pone 169s).
// is:reprint reads it (reprints.ts), and the new: words break a same-day tie with it
// (new-printings.ts).
export const reprint = sql`${cardPrinting.reprint}`;
