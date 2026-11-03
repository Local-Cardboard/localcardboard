import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet, digitalPrinting } from "@/db/schema";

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

// A card's printings in every game, for the counts Scryfall takes over all of them (the
// print counts and is:unique; #166): the printings search reads, and the digital-only
// ones the Scryfall import keeps of those it skips, never shown or searched themselves
// (decision 31's note). A printing is `paper` for paperprints and papersets when it is
// one of ours or in a paper set, as card_set holds every set Scryfall lists but its
// digital ones: Scryfall's !"Mardu Hateblade" paperprints=2 counts ktk 16y, on Arena
// alone but in Khans of Tarkir (Nov 2, 2026).
const paperSetCodes = sql`SELECT ${cardSet.code} FROM ${cardSet} WHERE ${cardSet.missingSince} IS NULL`;
const inPaperSet = sql`${digitalPrinting.setCode} IN (${paperSetCodes})`;
const digitalCard = sql`COALESCE(${digitalPrinting.oracleId}, ${digitalPrinting.scryfallId})`;
const everyGame = sql`(
  SELECT ${card} AS card, ${cardPrinting.setCode} AS set_code,
    ${cardPrinting.variation} AS variation, true AS paper
  FROM ${cardPrinting} WHERE ${searchable}
  UNION ALL
  SELECT ${digitalCard}, ${digitalPrinting.setCode}, ${digitalPrinting.variation}, ${inPaperSet}
  FROM ${digitalPrinting}) AS every_game`;

// As cardsWhose, over the card's printings in every game (everyGame), each read through
// every_game's columns: card, set_code, variation and paper.
export function cardsWhoseEveryGame(test: SQL): SQL {
  return sql`(${card} IN (SELECT card FROM ${everyGame} GROUP BY 1 HAVING ${test})) IS TRUE`;
}

// How many printings, and how many sets, the card has in every game, or in paper alone:
// aggregates for cardsWhoseEveryGame. prints, sets, paperprints and papersets compare
// them (print-counts.ts), and is:unique is sets=1 (reprints.ts). Variations are left out,
// digital-only ones too (!"Grafted Identity" prints=6, though mid 57† on Arena is a
// seventh; Nov 2, 2026), though no card has a variation alone in a set, so leaving them
// in would find the same cards by its sets.
const counted = sql`NOT every_game.variation`;
const inPaper = sql`${counted} AND every_game.paper`;
export const printCount = sql`count(*) FILTER (WHERE ${counted})`;
export const paperPrintCount = sql`count(*) FILTER (WHERE ${inPaper})`;
export const setCount = sql`count(DISTINCT every_game.set_code) FILTER (WHERE ${counted})`;
export const paperSetCount = sql`count(DISTINCT every_game.set_code) FILTER (WHERE ${inPaper})`;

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
