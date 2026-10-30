import { sql, type SQL } from "drizzle-orm";
import { foldName } from "@/db/fold";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { canonicalValue, frameEditionsOf } from "@/lib/search/words";
import { inList, operator } from "./compare";
import type { WordGroup } from "./word-group";

// Who drew a printing and how it looks (#41, built in parts from #78), as Scryfall
// matches them (research note §1.9 and §2).
export const lookWords: WordGroup = {
  conditions: {
    a: artistCondition,
    artists: artistCountCondition,
    wm: watermarkCondition,
    border: borderCondition,
    stamp: stampCondition,
    frame: frameCondition,
  },
  // The frame and border is: words (#94; research note §2, "Frame and border is:
  // words"). is:new and is:old are frame:new and frame:old, is:futureshifted
  // frame:future.
  isWords: {
    new: () => inFrames(frameEditionsOf("new")!),
    old: () => inFrames(frameEditionsOf("old")!),
    modern: () => inFrames(frameEditionsOf("modern")!),
    future: () => inFrames(["future"]),
    futureshifted: () => inFrames(["future"]),
    colorshifted: () => hasFrameEffect("colorshifted"),
    tombstone: () => hasFrameEffect("tombstone"),
    showcase: () => hasFrameEffect("showcase"),
    extended: () => hasFrameEffect("extendedart"),
    timeshifted: () => timeshifted,
    borderless: () => borderless,
  },
};

// The printings in one of these frame editions. Exported for is:default (#95).
export function inFrames(editions: string[]): SQL {
  const editionList = inList(editions);
  return sql`${cardPrinting.frame} IN (${editionList})`;
}

// The printings with this frame effect, as Scryfall's card data names it. Exported
// for is:default (#95).
export function hasFrameEffect(effect: string): SQL {
  return sql`${cardPrinting.frameEffects} ? ${effect}`;
}

// Borderless printings. Exported for is:default (#95).
export const borderless: SQL = sql`${cardPrinting.borderColor} = 'borderless'`;

// Scryfall's card data has no timeshifted flag, but its is:timeshifted gives exactly
// the 1997-frame printings of special rarity (Time Spiral's timeshifted sheet, tsb,
// Time Spiral Remastered's, and 4 of those on The List) and Time Spiral Remastered's
// other 1997-frame printing, its buy-a-box Lotus Bloom: r:special frame:1997
// -is:timeshifted finds nothing, and is:timeshifted -r:special only that Lotus Bloom
// (Oct 30, 2026).
const TIME_SPIRAL_REMASTERED = "tsr";
const timeshifted: SQL = sql`${cardPrinting.frame} = '1997'
  AND (${cardPrinting.rarity} = 'special' OR ${cardPrinting.setCode} = ${TIME_SPIRAL_REMASTERED})`;

// `a:"john avon"` matches inside the printing's artist, ignoring capitals, accents,
// spaces and punctuation, as a plain name word does: Scryfall's a:johnavon finds what
// a:"john avon" does, and a:"avon & david" John Avon & David Martin's printings. The
// artist names every face's, so either face matches. A value with no letter or digit
// left matches every printing, as on Scryfall (t:pest a:"&"; Oct 30, 2026).
function artistCondition(term: Term): SQL {
  const folded = foldName(sql`${term.value}::text`);
  return sql`${cardPrinting.foldedArtist} LIKE '%' || ${folded} || '%'`;
}

// `artists>1` compares the number of the printing's artists: two on one face, or
// different ones on two faces, count 2; one on both faces 1 (Oct 30, 2026).
function artistCountCondition(term: Term): SQL {
  return sql`${cardPrinting.artistCount} ${operator(term.comparison)} ${term.value}::numeric`;
}

// `wm:orzhov` matches a whole watermark, whatever its capitals, on the card or any of
// its faces: Scryfall's wm:orz finds nothing, and !"Crime // Punishment" wm:golgari
// finds the printing with golgari on its back face. An unknown one finds nothing, with
// no warning (Oct 30, 2026).
function watermarkCondition(term: Term): SQL {
  return sql`${cardPrinting.watermarks} @> ARRAY[lower(${term.value})]::text[]`;
}

// `border:black` matches the printing's border colour, whatever its capitals. An
// unknown colour, or part of one, finds nothing, with no warning: Scryfall's
// border:pink and border:bl (Oct 30, 2026).
function borderCondition(term: Term): SQL {
  return sql`${cardPrinting.borderColor} = lower(${term.value})`;
}

// `stamp:oval` matches the printing's security stamp, which the words module has
// already checked is one Scryfall knows. A printing with none matches no stamp, so
// -stamp:oval finds it, as Scryfall's t:pest -stamp:oval does (Oct 30, 2026).
function stampCondition(term: Term): SQL {
  return sql`coalesce(${cardPrinting.securityStamp} = lower(${term.value}), false)`;
}

// `frame:2015` matches the printing's frame edition, `frame:old` either old one, and
// `frame:legendary` one of its frame effects, by any name Scryfall takes for it; the
// words module has already checked the value is one Scryfall knows.
function frameCondition(term: Term): SQL {
  const editions = frameEditionsOf(term.value);
  if (editions) return inFrames(editions);
  return hasFrameEffect(canonicalValue(term.word, term.value) ?? term.value);
}
