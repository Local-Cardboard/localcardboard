import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { cardKey, isShown } from "@/db/shown-printings";
import type { Term } from "@/lib/search/reader";
import { canonicalValue } from "@/lib/search/words";
import { frontArt, reprint } from "./card-printings";
import { layoutIn } from "./layout-lookup";
import type { WordGroup } from "./word-group";

// The new: words (#126), as Scryfall answers them (research note §2, "New printings"):
// the printings that were a card's first at a rarity, with an artwork, with a flavour
// text or in a frame, among every printing of the card, whatever the rest of the search
// matches; and new:artist, all but new art by an artist the card already had.
// new:language is ignored for lack of data (words.ts).
export const newPrintingWords: WordGroup = {
  conditions: {
    new: newCondition,
  },
};

// The words module passes only the values listed for new: (words.ts) that it searches.
function newCondition(term: Term): SQL {
  const makeCondition = isNew[canonicalValue(term.word, term.value) ?? ""];
  if (!makeCondition) throw new Error(`search has no condition for new:${term.value}`);
  return makeCondition();
}

const isNew: Record<string, () => SQL> = {
  rarity: () => firstWith(sql`${cardPrinting.rarity}`, NEW_FIRST),
  art: () => firstWith(frontArt),
  // Not the first printing by each artist: Scryfall's guide gives `new:art -new:artist`
  // as new art by the same artist, and !"Shivan Dragon" new:artist finds 52 of its 54
  // printings, reprints of old art among them (Nov 2, 2026).
  artist: () => {
    const newArt = firstWith(frontArt);
    const newArtist = firstWith(artist);
    return sql`(NOT ${newArt} OR ${newArtist})`;
  },
  flavor: () => firstWith(flavor),
  frame: () => firstWith(sql`${cardPrinting.frame}`),
};

// Who drew it, as a: reads it (every face's artist, folded); none when no artist is named.
const artist = sql`NULLIF(${cardPrinting.foldedArtist}, '')`;

// The layouts whose printings have faces (card_faces), in our card file (Nov 2, 2026).
const FACED_LAYOUTS = [
  "adventure",
  "art_series",
  "double_faced_token",
  "flip",
  "modal_dfc",
  "prepare",
  "reversible_card",
  "split",
  "transform",
];

// Its flavour text, the front face's for a card with faces, in small letters with only
// its letters and digits: Scryfall's !"Shivan Dragon" new:flavor leaves out 5ed 267,
// whose "most dragons" was lea 174's "most Dragons", and !"Diabolic Machine" leaves out
// 4ed 314, which breaks its line before the speaker's name where drk 101 has a space;
// !"Jade Seedstones" new:flavor finds nothing, its flavour text being on the back
// (Nov 2, 2026). None when it has none.
const frontText = frontFlavor();
const flavor = sql`NULLIF(regexp_replace(lower(${frontText}), '[^[:alnum:]]+', '', 'g'), '')`;

// The front face's flavour text. The flavour text column holds each face's that has
// one, so its first is the back's when only the back has one: for a card with faces,
// it is read from the stored card object, which keeps each face in its place. Only
// for those, as reading every printing's takes over a second on the full card file.
function frontFlavor(): SQL {
  const faces = sql`${cardPrinting.data}->'card_faces'->0->>'flavor_text'`;
  const hasFaces = layoutIn(FACED_LAYOUTS);
  return sql`CASE WHEN cardinality(${cardPrinting.faceFlavorText}) = 0 THEN NULL
    WHEN ${hasFaces} THEN ${faces}
    ELSE ${cardPrinting.faceFlavorText}[1] END`;
}

// An art-series printing or a card front (layout:art_series, layout:front_card) is
// never new on Scryfall, at anything (Nov 2, 2026).
const picturePrinting = layoutIn(["art_series", "front_card"]);

// True of each card's first printing with each `value` (never a missing one), by
// `order`, which picks it as Scryfall does from the inner query's columns: BY_DATE
// unless it says otherwise. Worked out once for the search, as
// cardsWhose is (card-printings.ts), and `IS TRUE` for the same reason. The inner query
// works out each printing's value once (`OFFSET 0` keeps Postgres from working it out
// again to test it: new:flavor's took 1.2 s, now 0.8 s).
function firstWith(value: SQL, order: SQL = BY_DATE): SQL {
  return sql`(${cardPrinting.scryfallId} IN (
    SELECT DISTINCT ON (card, value) id FROM (
      SELECT ${cardKey} AS card, ${value} AS value, ${cardPrinting.scryfallId} AS id,
        ${cardPrinting.releasedAt} AS released, ${reprint} AS reprint,
        ${cardPrinting.promo} AS promo, ${cardPrinting.variation} AS variation,
        substring(${cardPrinting.collectorNumber} FROM '[0-9]+')::int AS number
      FROM ${cardPrinting} WHERE ${isShown} AND NOT ${picturePrinting} OFFSET 0
    ) AS printing
    WHERE value IS NOT NULL
    ORDER BY card, value, ${order})) IS TRUE`;
}

// The oldest by release date, for every new: word but new:rarity. Of those out the same
// day, Scryfall counts one first and mostly (98% of 10,212 such artworks; Nov 2, 2026)
// the one this order puts first: new in its set by its reprint flag (woe 31 before pwoe
// 31s), then by the number in its collector number (drc 13 before drc 29), then not a
// variation (por 69 before 69d), then by Scryfall ID.
const BY_DATE = sql`released, reprint, number, variation, id`;

// The new printing first, whatever its date, for new:rarity, which Scryfall's guide
// calls reprints "printed at a new rarity for the first time": !"Diregraf Ghoul"
// new:rarity finds isd 97, not pisd 97, out six days before it. Then the oldest, and of
// those out the same day not a promo (ltr 230 before pltr 230s), then as BY_DATE: 99.5%
// of 7,248 such ties (Nov 2, 2026).
const NEW_FIRST = sql`reprint, released, promo, number, variation, id`;
