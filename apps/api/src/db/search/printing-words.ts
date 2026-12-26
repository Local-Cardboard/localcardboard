import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { foldAeLigature, foldName, holdsControlCharacter, lettersLowered } from "@/db/fold";
import { joinableMarketPrice } from "@/db/prices";
import {
  cardPrinting,
  cardSearchFacts,
  cardSet,
  printingSearchFacts,
  type Finish,
} from "@/db/schema";
import { cardKey, isShown } from "@/db/shown-printings";
import { readDate } from "@/lib/search/dates";
import type { Comparison, Term } from "@/lib/search/reader";
import { readNumberValue, type StatValue } from "@/lib/search/stats";
import { canonicalValue, frameEditionsOf } from "@/lib/search/words";
import {
  cardsWhose,
  cardsWhoseEveryGame,
  cardTotals,
  everyGameTotals,
  frontArt,
  paperPrintCount,
  paperSetCount,
  printCount,
  printingsWhoseTotal,
  reprint,
  setCount,
} from "./card-printings";
import { isCurrent, setTypeIs } from "./set-lookup";
import {
  borderless,
  compared,
  compareInteger,
  DOUBLE_FACED_TOKEN,
  hasFrameEffect,
  inFrames,
  INT2_RANGE,
  INT4_RANGE,
  layoutIn,
  layoutOrFaceLayoutIn,
  numberValue,
  operator,
  splitDecimal,
  TODAY,
  token,
} from "./sql-helpers";
import type { SearchContext, ValueCheck, WordGroup } from "./word-group";

// Two faces of its own, each with its own picture: not meld, flip, split, adventure or
// prepare cards, whose faces share one side.
const doubleFaced = layoutIs(
  "transform",
  "modal_dfc",
  "reversible_card",
  "art_series",
  DOUBLE_FACED_TOKEN,
);

// A printing's look, layout and dates, and the words that weigh it against the card's
// other printings, as Scryfall matches them (research note §2).
export const printingWords: WordGroup = {
  conditions: {
    a: artistCondition,
    artists: artistCountCondition,
    wm: watermarkCondition,
    border: borderCondition,
    stamp: stampCondition,
    frame: frameCondition,
    // layout: reads a face's layout too, as the is: words do.
    layout: (term) => layoutOrFaceLayoutIn([canonicalValue("layout", term.value)!]),
    year: yearCondition,
    date: dateCondition,
    new: newCondition,
    prints: (term, context) =>
      countIs(printCount, cardSearchFacts.prints, everyGame, term, context),
    paperprints: (term, context) =>
      countIs(paperPrintCount, cardSearchFacts.paperPrints, everyGame, term, context),
    sets: (term, context) => countIs(setCount, cardSearchFacts.sets, everyGame, term, context),
    papersets: (term, context) =>
      countIs(paperSetCount, cardSearchFacts.paperSets, everyGame, term, context),
    illustrations: (term, context) =>
      countIs(illustrationCount, cardSearchFacts.illustrations, shown, term, context),
    cheapest: (_term, context) => cheapestCondition(context),
  },
  isWords: {
    // The frame and border words (#94). is:futureshifted is frame:future.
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
    // The layout and face words (#85, #86).
    split: layoutIs("split"),
    flip: layoutIs("flip"),
    transform: layoutIs("transform"),
    meld: layoutIs("meld"),
    leveler: layoutIs("leveler"),
    adventure: layoutIs("adventure"),
    class: layoutIs("class"),
    prepare: layoutIs("prepare"),
    augmentation: layoutIs("augment", "host"),
    reversible: layoutIs("reversible_card"),
    token: () => token,
    artseries: layoutIs("art_series"),
    planar: layoutIs("planar"),
    mdfc: layoutIs("modal_dfc"),
    dfc: doubleFaced,
    doublesided: doubleFaced,
    meldpart: meldRoleIs("meld_part"),
    meldresult: meldRoleIs("meld_result"),
  },
  checks: { date: dateCheck },
};

// Scryfall's card data has no timeshifted flag, but its is:timeshifted gives exactly the
// 1997-frame printings of special rarity and Time Spiral Remastered's other 1997-frame
// printing, its buy-a-box Lotus Bloom.
const TIME_SPIRAL_REMASTERED = "tsr";
const timeshifted: SQL = sql`${cardPrinting.frame} = '1997'
  AND (${cardPrinting.rarity} = 'special' OR ${cardPrinting.setCode} = ${TIME_SPIRAL_REMASTERED})`;

// `a:` matches inside the printing's artist, every face's, read as a plain name word is.
// A value with no letter or digit left matches every printing, as on Scryfall.
function artistCondition(term: Term): SQL {
  if (holdsControlCharacter(term.value)) return sql`FALSE`;
  const folded = foldName(sql`${term.value}::text`);
  return sql`${cardPrinting.foldedArtist} LIKE '%' || ${folded} || '%'`;
}

// `wm:` matches a whole watermark, whatever its capitals, on the card or any face.
function watermarkCondition(term: Term): SQL {
  const typed = foldAeLigature(term.value);
  return sql`${cardPrinting.watermarks} @> ARRAY[lower(${typed})]::text[]`;
}

function frameCondition(term: Term): SQL {
  const editions = frameEditionsOf(term.value);
  if (editions) return inFrames(editions);
  return hasFrameEffect(canonicalValue(term.word, term.value) ?? term.value);
}

// A printing with no stamp still matches -stamp:oval on Scryfall, so no stamp is false, not
// null. Written with IS NOT NULL so Postgres probes card_printing_security_stamp_idx. Oval
// is 3 stamped printings in 4, and reading that many through the index took a fifth longer
// than the parallel scan, so stamp:oval keeps the form the index can't answer.
function stampCondition(term: Term): SQL {
  const stamp = sql`${cardPrinting.securityStamp} = lower(${term.value})`;
  if (lettersLowered(term.value) === "oval") return sql`coalesce(${stamp}, false)`;
  return sql`(${cardPrinting.securityStamp} IS NOT NULL AND ${stamp})`;
}

function borderCondition(term: Term): SQL {
  if (lettersLowered(term.value) === "black") return sql`${cardPrinting.borderColor} = 'black'`;
  return sql`(${cardPrinting.borderColor} <> 'black' AND ${cardPrinting.borderColor} = lower(${term.value}))`;
}

function meldRoleIs(role: "meld_part" | "meld_result"): () => SQL {
  return () => sql`(${cardPrinting.meldRole} IS NOT NULL AND ${cardPrinting.meldRole} = ${role})`;
}

function layoutIs(...layouts: string[]): () => SQL {
  const condition = layoutOrFaceLayoutIn(layouts);
  return () => condition;
}

function artistCountCondition(term: Term): SQL {
  const value = numberValue(term);
  if (value.kind === "number") {
    return compareInteger(cardPrinting.artistCount, term.comparison, value.number, INT2_RANGE);
  }
  return compared(cardPrinting.artistCount, term.comparison, value);
}

// `year<=1994` compares the release year, and `year>tou` the year with each face's
// toughness. A value that isn't a number or a stat finds nothing. A lone star, X, Y or Z
// is 0, and a decimal or a negative number is compared exactly, as on Scryfall (LOC-142).
function yearCondition(term: Term): SQL {
  const year = readNumberValue(term.value);
  if (!year.ok) return sql`false`;
  if (year.value.kind === "number") {
    const sargable = sargableYearCondition(term.comparison, year.value.number);
    if (sargable) return sargable;
  }
  return compared(sql`extract(year from ${cardPrinting.releasedAt})`, term.comparison, year.value);
}

function yearIso(year: bigint, suffix: "01-01" | "12-31"): SQL {
  return sql`${`${String(year).padStart(4, "0")}-${suffix}`}::date`;
}

function sargableYearCondition(comparison: Comparison, number: string): SQL | undefined {
  const { floor, hasFraction } = splitDecimal(number);
  const released = cardPrinting.releasedAt;
  const inIsoRange = (y: bigint) => y >= 1n && y <= 9_999n;
  switch (comparison) {
    case ":":
    case "=":
      if (hasFraction || floor === 0n) return sql`false`;
      if (inIsoRange(floor)) {
        return sql`${released} BETWEEN ${yearIso(floor, "01-01")} AND ${yearIso(floor, "12-31")}`;
      }
      return undefined;
    case "!=":
      if (hasFraction || floor === 0n) return sql`true`;
      if (inIsoRange(floor)) {
        return sql`${released} NOT BETWEEN ${yearIso(floor, "01-01")} AND ${yearIso(floor, "12-31")}`;
      }
      return undefined;
    case "<":
    case "<=": {
      const upper = comparison === "<" && !hasFraction ? floor - 1n : floor;
      if (upper === 0n) return sql`${released} < '0001-01-01'::date`;
      if (inIsoRange(upper)) return sql`${released} <= ${yearIso(upper, "12-31")}`;
      return undefined;
    }
    case ">":
    case ">=": {
      const lower = comparison === ">" || hasFraction ? floor + 1n : floor;
      if (lower === 0n) return sql`${released} >= '0001-01-01'::date`;
      if (inIsoRange(lower)) return sql`${released} >= ${yearIso(lower, "01-01")}`;
      return undefined;
    }
  }
}

// `date>=2021-04-23` compares the release date. A year, or a year and month, is that
// whole stretch of time. `now` and `today` are today by the database's clock. A set code
// is that set's release date, from the set table. For a set with none, every comparison is
// false, never null, so a negated term finds every printing.
function dateCondition(term: Term): SQL {
  const period = readDate(term.value);
  if (period === "invalid") return sql`false`;
  if (period !== undefined) {
    return periodCondition(postgresDate(period.first), postgresDate(period.last), term);
  }
  if (TODAY.has(term.value.toLowerCase())) {
    return periodCondition(sql`current_date`, sql`current_date`, term);
  }
  const released = setReleaseDate(term);
  return sql`(${released} IS NOT NULL AND ${singleDayCondition(released, term.comparison)})`;
}

// Postgres has no year 0000, and Scryfall reads 0000 as before every card.
function postgresDate(day: string): SQL {
  const date = day.startsWith("0000-") ? `0001${day.slice(4)} BC` : day;
  return sql`${date}::date`;
}

// A value that is neither a date nor today must be a set code the set table lists, as
// Scryfall says "Invalid date or unknown set code".
function dateCheck(term: Term): ValueCheck | undefined {
  if (readDate(term.value) !== undefined || TODAY.has(term.value.toLowerCase())) return undefined;
  return {
    known: sql`EXISTS (SELECT FROM ${cardSet} WHERE ${setCoded(term)})`,
    reason: `date: "${term.value}" isn't a date or a set code`,
  };
}

function setReleaseDate(term: Term): SQL {
  return sql`(SELECT ${cardSet.releasedAt} FROM ${cardSet} WHERE ${setCoded(term)})`;
}

function setCoded(term: Term): SQL {
  return sql`${cardSet.code} = lower(${term.value}) AND ${isCurrent(cardSet)}`;
}

function singleDayCondition(day: SQL, comparison: Comparison): SQL {
  return sql`${cardPrinting.releasedAt} ${operator(comparison)} ${day}`;
}

function periodCondition(first: SQL, last: SQL, term: Term): SQL {
  const released = cardPrinting.releasedAt;
  const { comparison } = term;
  if (comparison === ":" || comparison === "=") {
    return sql`${released} BETWEEN ${first} AND ${last}`;
  }
  if (comparison === "!=") return sql`${released} NOT BETWEEN ${first} AND ${last}`;
  const bound = comparison === "<" || comparison === ">=" ? first : last;
  return sql`${released} ${operator(comparison)} ${bound}`;
}

export function negatedNewArtistCondition(term: Term, context: SearchContext): SQL | undefined {
  if (
    !context.freshFacts?.cards ||
    term.word !== "new" ||
    canonicalValue(term.word, term.value) !== "artist"
  ) {
    return undefined;
  }
  return sql`EXISTS (SELECT 1 FROM ${printingSearchFacts}
    WHERE ${printingSearchFacts.scryfallId} = ${cardPrinting.scryfallId}
      AND NOT ${printingSearchFacts.newArtist})`;
}

function newCondition(term: Term, context: SearchContext): SQL {
  const canonical = canonicalValue(term.word, term.value) ?? "";
  const makeCondition = isNew[canonical];
  if (!makeCondition) throw new Error(`search has no condition for new:${term.value}`);
  const factColumn = NEW_FACT_COLUMN[canonical];
  if (!factColumn || !context.freshFacts?.cards) return makeCondition();
  if (canonical === "artist") {
    return sql`NOT EXISTS (SELECT 1 FROM ${printingSearchFacts}
      WHERE ${printingSearchFacts.scryfallId} = ${cardPrinting.scryfallId}
        AND NOT ${factColumn})`;
  }
  return sql`EXISTS (SELECT 1 FROM ${printingSearchFacts}
    WHERE ${printingSearchFacts.scryfallId} = ${cardPrinting.scryfallId}
      AND ${factColumn})`;
}

const NEW_FACT_COLUMN: Record<string, SQLWrapper> = {
  rarity: printingSearchFacts.newRarity,
  art: printingSearchFacts.newArt,
  artist: printingSearchFacts.newArtist,
  flavor: printingSearchFacts.newFlavor,
  frame: printingSearchFacts.newFrame,
};

const isNew: Record<string, () => SQL> = {
  rarity: () => firstWith(sql`${cardPrinting.rarity}`, NEW_FIRST),
  art: () => firstWith(frontArt),
  // Not the first printing by each artist: Scryfall's guide gives `new:art -new:artist` as
  // new art by the same artist.
  artist: () => {
    const newArt = firstWith(frontArt);
    const newArtist = firstWith(artist);
    return sql`(NOT ${newArt} OR ${newArtist})`;
  },
  flavor: () => firstWith(flavor),
  frame: () => firstWith(sql`${cardPrinting.frame}`),
};

export const artist = sql`NULLIF(${cardPrinting.foldedArtist}, '')`;

// Its front face's flavour text in small letters with only its letters and digits, as
// Scryfall compares them. None when it has none.
const frontText = frontFlavor();
export const flavor = sql`NULLIF(regexp_replace(lower(${frontText}), '[^[:alnum:]]+', '', 'g'), '')`;

// The flavour text column's first entry is the back's when only the back has one, so a
// card with faces is read from the stored card object. Only those, as reading every
// printing's is slow. A card without faces has one entry of rules text and no ` // ` in
// its name, whatever its layout.
function frontFlavor(): SQL {
  const front = sql`COALESCE(${cardPrinting.data}->'card_faces'->0, ${cardPrinting.data})`;
  const mightHaveFaces = sql`cardinality(${cardPrinting.faceFullOracleText}) <> 1
    OR ${cardPrinting.name} LIKE '% // %'`;
  return sql`CASE WHEN cardinality(${cardPrinting.faceFlavorText}) = 0 THEN NULL
    WHEN ${mightHaveFaces} THEN ${front}->>'flavor_text'
    ELSE ${cardPrinting.faceFlavorText}[1] END`;
}

// An art-series printing or a card front is never new on Scryfall.
export const picturePrinting = layoutIn(["art_series", "front_card"]);

function firstWith(value: SQL, order: SQL = BY_DATE): SQL {
  return sql`(${cardPrinting.scryfallId} IN (
    SELECT DISTINCT ON (card, value) id FROM (
      SELECT ${cardKey} AS card, ${value} AS value, ${cardPrinting.scryfallId} AS id,
        ${cardPrinting.releasedAt} AS released, ${reprint} AS reprint,
        ${cardPrinting.promo} AS promo, ${cardPrinting.variation} AS variation,
        substring(${cardPrinting.collectorNumber} FROM '[0-9]+')::numeric AS number
      FROM ${cardPrinting} WHERE ${isShown} AND NOT ${picturePrinting} OFFSET 0
    ) AS printing
    WHERE value IS NOT NULL
    ORDER BY card, value, ${order})) IS TRUE`;
}

// The oldest by release date, for every new: word but new:rarity. Of those out the same
// day, the order Scryfall mostly counts first: new in its set by its reprint flag, then
// the number in its collector number, then not a variation, then the Scryfall ID.
export const BY_DATE = sql`released, reprint, number, variation, id`;

// For new:rarity, "printed at a new rarity for the first time" in Scryfall's guide: the
// new printing first, whatever its date, then the oldest, then not a promo, then as
// BY_DATE.
export const NEW_FIRST = sql`reprint, released, promo, number, variation, id`;

// The print counts (#123) count every printing of the card, whatever the rest of the
// search matches. prints and sets count its digital-only printings too, and paperprints
// and papersets those in a paper set (#166; card-printings.ts).
const shown = { cardsWhose, totals: cardTotals };
const everyGame = { cardsWhose: cardsWhoseEveryGame, totals: everyGameTotals };

// The front face's artwork, one a printing. A variation's art counts, and a printing with
// no art adds none.
export const illustrationCount = sql`count(DISTINCT ${frontArt})`;

// A whole number is compared as an integer, so Postgres can use the index on the
// card_search_facts column. A stat is compared as each printing's own.
function compareIntFact(column: SQLWrapper, comparison: Comparison, value: StatValue): SQL {
  if (value.kind !== "number") return compared(column, comparison, value);
  return compareInteger(column, comparison, value.number, INT4_RANGE);
}

// A card's count against the term's value, or against a stat, each printing's own.
function countIs(
  count: SQL,
  factColumn: SQLWrapper,
  printings: typeof shown,
  term: Term,
  context: SearchContext,
): SQL {
  const value = numberValue(term);
  if (context.freshFacts?.cards) {
    return sql`EXISTS (SELECT 1 FROM ${cardSearchFacts}
      WHERE ${cardSearchFacts.cardKey} = ${cardKey}
        AND ${compareIntFact(factColumn, term.comparison, value)})`;
  }
  if (value.kind === "number") return printings.cardsWhose(compared(count, term.comparison, value));
  return printingsWhoseTotal(printings.totals(count), (total) =>
    compared(total, term.comparison, value),
  );
}

// cheapest:usd (#144) tests the printing, as on Scryfall: true of each card's cheapest
// printings of all its printings, whatever the rest of the search matches, so `s:lea
// cheapest:usd` finds no Counterspell. prefer:usd-low is in representative.ts.
//
// It reads the nonfoil market price, else the foil, never the etched, unlike usd.
export const CHEAPEST_PRICE_ORDER: readonly Finish[] = ["nonfoil", "foil"];

const priced = joinableMarketPrice(cardPrinting, { finishes: CHEAPEST_PRICE_ORDER });

// A card's lowest market price leaves out its printings in memorabilia sets, as
// Scryfall's does, though a memorabilia printing at that price is found. So a card priced
// only in memorabilia sets has no lowest and isn't found.
const memorabilia = setTypeIs("memorabilia");
export const notMemorabilia = sql`NOT ${memorabilia}`;

// Every printing at the card's lowest market price, so a tie finds each.
export const cheapestPrintingIds: SQL = sql`SELECT scryfall_id FROM (
  SELECT ${cardPrinting.scryfallId} AS scryfall_id, ${priced.price} AS price,
    min(${priced.price}) FILTER (WHERE ${notMemorabilia}) OVER (PARTITION BY ${cardKey}) AS lowest
  FROM ${cardPrinting}
  JOIN ${priced.prices}
  WHERE ${isShown}
) AS each_printing
WHERE price = lowest`;

// `IS TRUE`, as cardsWhose, so Postgres hashes the list.
const cheapestPrinting: SQL = sql`(${cardPrinting.scryfallId} IN (${cheapestPrintingIds})) IS TRUE`;

function cheapestCondition(context: SearchContext): SQL {
  if (!context.freshFacts?.prices) return cheapestPrinting;
  return sql`EXISTS (SELECT 1 FROM ${printingSearchFacts}
    WHERE ${printingSearchFacts.scryfallId} = ${cardPrinting.scryfallId}
      AND ${printingSearchFacts.cheapestUsd})`;
}
