import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { DeckEntry, DeckSection } from "@/lib/deck/deck-list";
import {
  foldName,
  marksAsRead,
  nameAsMatched,
  nameWordAsMatched,
  onlyAsciiLettersAndDigits,
} from "./fold";
import { rows, type Db } from "./query";
import {
  cardNameIndex,
  cardPrinting,
  cardSet,
  digitalPrinting,
  exactNamesOf,
  flavorNameOf,
  hasOnlyWholeName,
} from "./schema";
import { hasJokePrinting } from "./search/card-printings";
import { extraPrintingWith } from "./search/extras";
import { heldAlone, isCurrent } from "./search/set-lookup";
import { cardKey, cardKeyOf, isOfCard, isShown, sharedNumberOrder } from "./shown-printings";

interface ProvenPrinting {
  scryfallId: string;
  setCode: string;
  collectorNumber: string;
}

interface NamedCard {
  cardKey: string;
  name: string;
}

type FoundBy = "id" | "digital-id" | "set-and-number" | "name" | "flavor-name" | "rebalanced-name";

export type WrittenCard =
  | {
      found: "card";
      by: FoundBy;
      cardKey: string;
      name: string;
      printing: ProvenPrinting | null;
    }
  | { found: "several"; cards: NamedCard[] }
  | { found: "not-shown" }
  | { found: "digital-only" }
  | { found: "none" };

const SECTIONS_WITH_EXTRAS: ReadonlySet<DeckSection> = new Set(["tokens", "planes", "schemes"]);

type WrittenEntry = Pick<
  DeckEntry,
  "section" | "name" | "scryfallId" | "setCode" | "collectorNumber"
>;

interface PrintingFound {
  card_key: string;
  name: string;
  scryfall_id: string;
  set_code: string;
  collector_number: string;
}

interface Answers {
  by_id: (PrintingFound & { content_warning: boolean; shown: boolean }) | null;
  by_digital: { card_key: string } | null;
  shown_name: string | null;
  by_number: PrintingFound | null;
  by_name: NamedCard[] | null;
  by_flavor_name: NamedCard[] | null;
  by_rebalanced_name: NamedCard[] | null;
}

// "A-Sorcerer Class": Arena's rebalanced card, which shops sell as the paper card.
const REBALANCED = /^A-/i;

// @internal Tests look up written cards with it; the deck check runs writtenCards.
export async function findWrittenCards(
  db: Db,
  entries: readonly WrittenEntry[],
): Promise<WrittenCard[]> {
  if (entries.length === 0) return [];
  const found = await rows<WrittenCardRow>(db, writtenCards(entries));
  return found.map(readWrittenCard);
}

type WrittenCardRow = {
  place: number;
  card_key: string | null;
  printing_id?: string | null;
} & {
  [K in keyof Answers]: string | null;
};

interface Lookup {
  scryfall_id: string | null;
  set_code: string | null;
  collector_number: string | null;
  name: string | null;
  unmatched: string | null;
  unrebalanced: string | null;
  extras: boolean;
}

// A paste can repeat a line, as "1 Forest" a thousand times, and Forest has hundreds of
// printings to match by name. So each different entry is looked up once, and its answer
// is given at every place it was written.
function lookupsOf(entries: readonly WrittenEntry[]): (Lookup & { places: number[] })[] {
  const lookups = new Map<string, Lookup & { places: number[] }>();
  entries.forEach((entry, place) => {
    const name = asMatched(entry.name);
    const lookup: Lookup = {
      scryfall_id: entry.scryfallId ?? null,
      set_code: entry.setCode ?? null,
      collector_number: entry.collectorNumber ?? null,
      name,
      unmatched: name === null ? entry.name : null,
      unrebalanced: REBALANCED.test(entry.name) ? asMatched(entry.name.slice(2)) : null,
      extras: SECTIONS_WITH_EXTRAS.has(entry.section),
    };
    const key = JSON.stringify(lookup);
    const seen = lookups.get(key);
    if (seen) seen.places.push(place);
    else lookups.set(key, { ...lookup, places: [place] });
  });
  return [...lookups.values()];
}

const asciiLettersAndDigits = (name: string) => name.replace(/[^a-z0-9]/g, "");

// Short matched names (fewer than 3 ASCII letters or digits) can't use the trigram index
// on flavour names, so they need the short_flavor lookup.
// @internal Tests compare it with the statement's own count.
export const isShortMatchedName = (name: string) => asciiLettersAndDigits(name).length < 3;

export function writtenCards(entries: readonly WrittenEntry[]): SQL {
  const lookups = lookupsOf(entries);
  const written = JSON.stringify(lookups);
  const longNames = lookups.flatMap(({ name }) =>
    name === null || isShortMatchedName(name) ? [] : [[name, asciiLettersAndDigits(name)]],
  );
  const flavors = longFlavors(JSON.stringify(Object.fromEntries(longNames)));
  // Keep a small set of SQL shapes so prepared plans are reused on each deck connection
  // while skipping unused LATERAL lookups and the short_flavor scan unless a short name exists.
  const hasShortName = lookups.some(
    (entry) => entry.name !== null && isShortMatchedName(entry.name),
  );
  const needsFull =
    hasShortName ||
    lookups.some((entry) => entry.scryfall_id !== null || entry.unrebalanced !== null);
  const checkShortFlavor = hasShortName ? sql`true` : sql`false`;
  const checkFull = needsFull ? sql`true` : sql`false`;
  const checkSets =
    needsFull || lookups.some((entry) => entry.set_code !== null) ? sql`true` : sql`false`;
  return sql`WITH short_flavor AS MATERIALIZED (${shortFlavors}),
    has_name_index AS MATERIALIZED (
      SELECT EXISTS (SELECT 1 FROM ${cardNameIndex}) AS ready
    ),
    long_flavor AS MATERIALIZED (${flavors}),
    set_alias AS MATERIALIZED (${setAliases}),
    looked_up AS MATERIALIZED (SELECT answered.* FROM (
      SELECT entry->>'name' AS name, entry->>'unrebalanced' AS unrebalanced,
        (entry->'extras')::boolean AS extras, jsonb_agg(entry) AS entries
      FROM jsonb_array_elements(${written}::text::jsonb) AS written (entry)
      GROUP BY 1, 2, 3) AS lookup
    CROSS JOIN LATERAL (WITH fast_name AS MATERIALIZED (${fastCardNamed}),
    card_named AS MATERIALIZED (${cardNamed}),
    flavor_named AS MATERIALIZED (SELECT named.* FROM (SELECT) AS once
      LEFT JOIN LATERAL (${shortFlavorMatch}) AS short_flavor_match ON ${checkShortFlavor}
      LEFT JOIN LATERAL (${longFlavorMatch}) AS long_flavor_match ON true
      CROSS JOIN LATERAL (${flavorNamed}) AS named),
    rebalanced_named AS MATERIALIZED (${rebalancedNamed}),
    answered AS (SELECT entry.places, ${countedCardKey} AS card_key,
      ${countedPrintingId} AS printing_id,
      to_jsonb(by_id)::text AS by_id, to_jsonb(by_digital)::text AS by_digital,
      shown_card.name AS shown_name,
      COALESCE(to_jsonb(by_literal_number), to_jsonb(by_number))::text AS by_number,
      by_name.cards::text AS by_name, by_flavor_name.cards::text AS by_flavor_name,
      by_rebalanced_name.cards::text AS by_rebalanced_name
    FROM jsonb_to_recordset(lookup.entries) AS entry (
      places integer[], scryfall_id uuid, set_code text, collector_number text, unmatched text
    )
    LEFT JOIN LATERAL (${byId}) AS by_id ON ${checkFull}
    LEFT JOIN LATERAL (${byDigitalId}) AS by_digital ON ${checkFull}
    LEFT JOIN LATERAL (${shownCard}) AS shown_card ON ${checkFull}
    LEFT JOIN LATERAL (${byLiteralNumber}) AS by_literal_number ON ${checkSets}
    LEFT JOIN LATERAL (${entrySets}) AS entry_set ON ${checkSets}
    LEFT JOIN LATERAL (${bySetAndNumber(checkShortFlavor)}) AS by_number ON ${checkSets}
    LEFT JOIN LATERAL (${byName}) AS by_name ON true
    LEFT JOIN LATERAL (${byFlavorName}) AS by_flavor_name ON true
    LEFT JOIN LATERAL (${byRebalancedName}) AS by_rebalanced_name ON ${checkFull})
    SELECT * FROM answered) AS answered)
    SELECT place, card_key, printing_id, by_id, by_digital, shown_name, by_number, by_name,
      by_flavor_name, by_rebalanced_name
    FROM looked_up CROSS JOIN LATERAL unnest(looked_up.places) AS place
    ORDER BY place`;
}

export function readWrittenCards(json: string): WrittenCard[] {
  return (JSON.parse(json) as WrittenCardRow[]).map(readWrittenCard);
}

function readWrittenCard(row: WrittenCardRow): WrittenCard {
  const card = writtenCard({
    by_id: parsed(row.by_id),
    by_digital: parsed(row.by_digital),
    shown_name: row.shown_name,
    by_number: parsed(row.by_number),
    by_name: parsed(row.by_name),
    by_flavor_name: parsed(row.by_flavor_name),
    by_rebalanced_name: parsed(row.by_rebalanced_name),
  });
  const cardKey = card.found === "card" ? card.cardKey : null;
  if (row.card_key !== cardKey) {
    throw new Error(`entry ${row.place} counts as card ${row.card_key}, not ${cardKey}`);
  }
  const printingId = card.found === "card" ? (card.printing?.scryfallId ?? null) : null;
  if (row.printing_id !== undefined && row.printing_id !== printingId) {
    throw new Error(`entry ${row.place} counts as printing ${row.printing_id}, not ${printingId}`);
  }
  return card;
}

// Stored names lose every combining mark. nameWordAsMatched keeps one that can't join its
// letter, as in Ǿ̸rb, so drop it here.
function asMatched(name: string): string | null {
  return nameWordAsMatched(marksAsRead(name)).replace(/[\u0300-\u036f]/g, "") || null;
}

function parsed<T>(json: string | null): T | null {
  return json === null ? null : (JSON.parse(json) as T);
}

function writtenCard(answers: Answers): WrittenCard {
  const { by_id, by_digital, shown_name, by_number } = answers;
  if (by_id) {
    if (by_id.content_warning) return { found: "not-shown" };
    if (by_id.shown) return card("id", by_id, provenBy(by_id));
    return shown_name === null ? { found: "not-shown" } : card("id", by_id, null);
  }
  if (by_digital) {
    if (shown_name === null) return { found: "digital-only" };
    return card("digital-id", { card_key: by_digital.card_key, name: shown_name }, null);
  }
  if (by_number) return card("set-and-number", by_number, provenBy(by_number));
  const [by, cards] = namedBy(answers);
  const [only, ...others] = cards;
  if (!only) return { found: "none" };
  if (others.length > 0) return { found: "several", cards: [only, ...others] };
  return card(by, { card_key: only.cardKey, name: only.name }, null);
}

function namedBy({ by_name, by_flavor_name, by_rebalanced_name }: Answers): [FoundBy, NamedCard[]] {
  if (by_name) return ["name", by_name];
  if (by_flavor_name) return ["flavor-name", by_flavor_name];
  if (by_rebalanced_name) return ["rebalanced-name", by_rebalanced_name];
  return ["name", []];
}

function card(
  by: FoundBy,
  { card_key, name }: { card_key: string; name: string },
  printing: ProvenPrinting | null,
): WrittenCard {
  return { found: "card", by, cardKey: card_key, name, printing };
}

function provenBy(found: PrintingFound): ProvenPrinting {
  return {
    scryfallId: found.scryfall_id,
    setCode: found.set_code,
    collectorNumber: found.collector_number,
  };
}

const printingFound = sql`${cardKey}::text AS card_key, ${cardPrinting.name} AS name,
  ${cardPrinting.scryfallId}::text AS scryfall_id, ${cardPrinting.setCode} AS set_code,
  ${cardPrinting.collectorNumber} AS collector_number`;

// Matching drops all of _____ (unh 23) and ______ (unk 20250244), leaving '' in the exact
// names index. Only the exact name with the set and number finds them.
const isNamed = sql`(${exactNamesOf(cardPrinting)} @> ARRAY[COALESCE(lookup.name, '')]
  AND (entry.unmatched IS NULL OR ${cardPrinting.name} = entry.unmatched))`;

// Some printings have a flavour name only on their faces, as Huntmaster of the Fells'
// lmar 3 has Colonel John Jameson // Man-Wolf.
const flavorName = flavorNameOf(cardPrinting);
const flavorNames = exactNamesOf(
  { name: flavorName.whole, data: cardPrinting.data },
  "flavor_name",
);
const matchedLetters = onlyAsciiLettersAndDigits(sql`lookup.name`);
const inFlavorNameIndex = sql`${flavorName.folded} LIKE '%' || ${matchedLetters} || '%'`;
const isFlavorNamed = sql`(${flavorName.present} AND ${inFlavorNameIndex}
  AND ${flavorNames} @> ARRAY[lookup.name])`;

const answeredById = sql`by_id.scryfall_id IS NOT NULL`;
const answeredByDigitalId = sql`by_digital.card_key IS NOT NULL`;

const byId = sql`SELECT ${printingFound}, ${cardPrinting.contentWarning} AS content_warning,
    ${isShown} AS shown
  FROM ${cardPrinting}
  WHERE entry.scryfall_id IS NOT NULL AND ${cardPrinting.scryfallId} = entry.scryfall_id
  LIMIT 1`;

const digitalCardKey = cardKeyOf(digitalPrinting.oracleId, digitalPrinting.scryfallId);
const byDigitalId = sql`SELECT ${digitalCardKey}::text AS card_key
  FROM ${digitalPrinting}
  WHERE NOT ${answeredById} AND entry.scryfall_id IS NOT NULL
    AND ${digitalPrinting.scryfallId} = entry.scryfall_id
  LIMIT 1`;

const ofFoundCard = isOfCard(sql`COALESCE(by_id.card_key, by_digital.card_key)`);
// A reversible printing can be named "Forest // Forest". The first name in order is the
// card's own, as cardsNamed gives it.
const shownCard = sql`SELECT min(${cardPrinting.name}) AS name FROM ${cardPrinting}
  WHERE NOT COALESCE(by_id.shown OR by_id.content_warning, false)
    AND (${answeredById} OR ${answeredByDigitalId}) AND ${ofFoundCard} AND ${isShown}`;

// Some sets have an MTG Arena or Magic Online code not their own, Mercadian Masques' mmq
// being mm on both. A missing set's codes name nothing, and a set's code
// names its own printings alone: a dropped set's printings keep the code the new set
// took, so they are told apart by their own set.
const hasSetAlias = sql`${isCurrent(cardSet)} AND (${cardSet.data}->>'arena_code' <> ${cardSet.code}
  OR ${cardSet.data}->>'mtgo_code' <> ${cardSet.code})`;
const aloneAlias = sql`SELECT ${cardSet.scryfallId} AS set_id FROM ${cardSet}
  WHERE ${hasSetAlias} AND ${heldAlone(cardSet)}`;
const setAliases = sql`SELECT ${cardSet.code} AS code, ${cardSet.scryfallId} AS set_id,
    alone.set_id IS NOT NULL AS held_alone,
    ${cardSet.data}->>'arena_code' AS arena_code, ${cardSet.data}->>'mtgo_code' AS mtgo_code
  FROM ${cardSet}
  LEFT JOIN (${aloneAlias}) AS alone ON alone.set_id = ${cardSet.scryfallId}
  WHERE ${hasSetAlias}`;

// dd1's Arena and Magic Online codes are evg, Duel Decks Anthology's own code, so a set's
// own code comes first. A code as entered finds every printing that carries it, as s:
// does; one an alias gives finds that set's own printings.
const enteredCode = sql`lower(entry.set_code)`;
const literalCode = sql`${cardPrinting.setCode} = ${enteredCode}`;
const sameNumber = sql`${cardPrinting.collectorNumber} = entry.collector_number`;
const currentSetId = sql`(SELECT ${cardSet.scryfallId} FROM ${cardSet} WHERE ${isCurrent(cardSet)}
  AND ${cardSet.code} = ${enteredCode})`;

// A printing named with its own set code and exact collector number always beats set
// aliases and case-folded numbers, so try the (set_code, collector_number) index first.
// When it finds a match, entry_set and by_number stay unused.
const byLiteralNumber = sql`SELECT ${printingFound} FROM ${cardPrinting}
  WHERE NOT ${answeredById} AND NOT ${answeredByDigitalId}
    AND entry.set_code IS NOT NULL AND entry.collector_number IS NOT NULL
    AND ${literalCode} AND ${sameNumber}
    AND ${isShown} AND (${isNamed} OR ${isFlavorNamed})
  ORDER BY (${cardPrinting.setId} = ${currentSetId}) DESC NULLS LAST, ${sharedNumberOrder}
  LIMIT 1`;
const answeredByLiteralNumber = sql`by_literal_number.card_key IS NOT NULL`;

const aliasOrder = sql`ORDER BY (arena_code = ${enteredCode}) DESC NULLS LAST, set_id`;
const needsSet = sql`NOT ${answeredById} AND NOT ${answeredByDigitalId}
  AND NOT ${answeredByLiteralNumber} AND entry.set_code IS NOT NULL`;
const entrySets = sql`SELECT array_agg(set_id ${aliasOrder}) AS alias_ids,
    array_agg(CASE WHEN held_alone THEN code END ${aliasOrder}) AS legacy_codes,
    CASE WHEN ${needsSet} THEN ${currentSetId} END AS literal_id
  FROM set_alias
  WHERE ${needsSet} AND code <> ${enteredCode} AND ${enteredCode} IN (arena_code, mtgo_code)`;
const isInEntrySets = ({ setId, setCode }: { setId: SQLWrapper; setCode: SQLWrapper }) =>
  sql`(${setCode} = ${enteredCode} OR ${setId} = ANY(entry_set.alias_ids)
    OR (${setId} IS NULL AND ${setCode} = ANY(entry_set.legacy_codes)))`;

const aliasPosition = sql`CASE
  WHEN ${literalCode} THEN 0
  WHEN ${cardPrinting.setId} IS NULL THEN array_position(entry_set.legacy_codes, ${cardPrinting.setCode})
  ELSE array_position(entry_set.alias_ids, ${cardPrinting.setId}) END`;
// Many printings of one set can have flavour names that hold a name's letters, so this
// takes the printings short_flavor and long_flavor found for it.
const isOfFlavorName = (checkShortFlavor: SQL) => sql`${cardPrinting.scryfallId} = ANY(ARRAY(
  SELECT scryfall_id FROM short_flavor WHERE ${checkShortFlavor} AND length(${matchedLetters}) < 3 AND name = lookup.name
  UNION ALL
  SELECT scryfall_id FROM long_flavor WHERE length(${matchedLetters}) >= 3 AND name = lookup.name))`;
const bySetAndNumber = (checkShortFlavor: SQL) => sql`SELECT ${printingFound} FROM ${cardPrinting}
  WHERE ${needsSet} AND entry.collector_number IS NOT NULL AND ${isInEntrySets(cardPrinting)}
    AND (${sameNumber} OR lower(${cardPrinting.collectorNumber}) = lower(entry.collector_number))
    AND ${isShown} AND (${isNamed} OR ${isOfFlavorName(checkShortFlavor)})
  ORDER BY ${aliasPosition},
    ${sameNumber} DESC, (${cardPrinting.setId} = entry_set.literal_id) DESC NULLS LAST,
    ${sharedNumberOrder}
  LIMIT 1`;

const extraPrinting = extraPrintingWith(sql`COALESCE(joke_card.funny, false)`);
const jokeCard = hasJokePrinting(sql`NOT lookup.extras`);

// A name's printings, those with the whole name before those with a face's (Swords to
// Plowshares is a face of Emeritus of Truce too). Extras only on a board that takes them:
// Plains has 23 art-series printings.
function printingsNamed(
  name: SQL,
  { names, whole }: { names: SQL; whole: SQL },
  when = sql`true`,
): SQL {
  const isWholeName = sql`(${hasOnlyWholeName(whole)} OR ${nameAsMatched(whole)} = ${name})`;
  const named = sql`SELECT ${cardKey}::text AS card_key, ${cardPrinting.name} AS name,
      ${cardPrinting.setId} AS set_id, ${cardPrinting.setCode} AS set_code,
      rank() OVER (ORDER BY ${isWholeName} DESC) AS rank
    FROM ${cardPrinting}
    LEFT JOIN LATERAL (${jokeCard}) AS joke_card ON true
    WHERE ${when} AND ${names} @> ARRAY[${name}] AND ${isShown}
      AND (lookup.extras OR NOT ${extraPrinting})`;
  return sql`SELECT card_key, set_id, set_code, min(name) AS name FROM (${named}) AS named
    WHERE rank = 1 GROUP BY card_key, set_id, set_code`;
}

// An entry's cards by name: those with a printing in one of its sets, or else all of them.
// A paste can write Forest under a thousand set codes, so `named` is a CTE of the name's
// printings, read at most once for all of its entries. CASE leaves it unread when no entry
// needs it.
function cardsNamed(named: SQL, when: SQL): SQL {
  const cardsWhose = (which: SQL) => sql`SELECT jsonb_agg(
      jsonb_build_object('cardKey', card_key, 'name', name) ORDER BY name, card_key)
    FROM (SELECT card_key, min(name) AS name FROM ${named} WHERE ${which}
      GROUP BY card_key) AS cards`;
  const inEntrySets = isInEntrySets({ setId: sql`set_id`, setCode: sql`set_code` });
  return sql`SELECT CASE WHEN ${when} THEN
    COALESCE((${cardsWhose(inEntrySets)}), (${cardsWhose(sql`true`)})) END AS cards OFFSET 0`;
}

// Card-level lookup via card_name_index when populated and extras are excluded: avoids
// scanning hundreds of printings per card (e.g. 850+ per basic land, 100+ per staple).
// Falls back to card_named whenever the index is empty, extras are requested, no card
// matches, or multiple cards share the name (so set_code disambiguation and reversible
// doubled names behave identically).
const fastCardNamed = sql`SELECT jsonb_agg(
    jsonb_build_object('cardKey', card_key::text, 'name', name) ORDER BY name, card_key) AS cards,
    count(*)::int AS card_count
  FROM (
    SELECT card_key, min(name) AS name
    FROM (
      SELECT ${cardNameIndex.cardKey} AS card_key, ${cardNameIndex.name} AS name,
        rank() OVER (ORDER BY (${cardNameIndex.rowKind} = 0) DESC) AS rank
      FROM ${cardNameIndex}
      WHERE (SELECT ready FROM has_name_index)
        AND NOT lookup.extras
        AND lookup.name IS NOT NULL
        AND ${matchedLetters} <> ''
        AND ${cardNameIndex.folded} = ${matchedLetters}
        AND ${cardNameIndex.rowKind} IN (0, 1)
        AND CASE
          WHEN ${cardNameIndex.rowKind} = 0 THEN ${cardNameIndex.nameMatched} = lookup.name
          ELSE ${nameAsMatched(sql`${cardNameIndex.face}`)} = lookup.name
        END
    ) AS indexed
    WHERE rank = 1
    GROUP BY card_key
  ) AS cards`;

const cardNames = { names: exactNamesOf(cardPrinting), whole: sql`${cardPrinting.name}` };
const cardNamed = printingsNamed(sql`lookup.name`, cardNames);
const unanswered = sql`NOT ${answeredById} AND NOT ${answeredByDigitalId}
  AND NOT ${answeredByLiteralNumber} AND by_number.card_key IS NULL`;
const byNameFallback = cardsNamed(sql`card_named`, unanswered);
const byName = sql`SELECT CASE
    WHEN NOT (${unanswered}) THEN NULL
    WHEN (SELECT card_count = 1 FROM fast_name) THEN (SELECT cards FROM fast_name)
    ELSE (${byNameFallback})
  END AS cards OFFSET 0`;

// The folded flavour-name trigram index needs three ASCII letters or digits.
// Shorter names, such as Japanese or Cyrillic, compute exact short flavour names once
// per statement and only when a lookup needs them. A whole name that already holds
// three lowercase ASCII letters or digits keeps them when matched, so it is never short
// and is left out before the costly fold.
const shortFlavors = sql`WITH flavored AS MATERIALIZED (
    SELECT ${cardPrinting.scryfallId} AS scryfall_id, ${flavorName.whole} AS whole,
      ${cardPrinting.data} AS data
    FROM ${cardPrinting}
    WHERE ${flavorName.present} AND ${isShown}
  )
  SELECT flavored.scryfall_id, matched.name
  FROM flavored
  CROSS JOIN LATERAL unnest(
    CASE
      WHEN NOT ${hasOnlyWholeName(sql`flavored.whole`)}
        THEN ${exactNamesOf({ name: sql`flavored.whole`, data: sql`flavored.data` }, "flavor_name")}
      WHEN length(${onlyAsciiLettersAndDigits(sql`flavored.whole`)}) < 3
        THEN ARRAY[${nameAsMatched(sql`flavored.whole`)}]
      ELSE ARRAY[]::text[]
    END
  ) AS matched(name)
  WHERE length(${onlyAsciiLettersAndDigits(sql`matched.name`)}) < 3`;

// The printings whose flavour names are the lookups' longer names, given as an object of
// each name's ASCII letters and digits. Different names can share those, as "the★" and
// "the☆" do, and many flavour names can hold them. So one scan of the index takes them all,
// and each printing's names are folded once however many lookups they might answer.
const longFlavors = (names: string) => sql`WITH asked AS MATERIALIZED (
    SELECT ${names}::text::jsonb AS letters
  ), flavored AS MATERIALIZED (
    SELECT ${cardPrinting.scryfallId} AS scryfall_id, ${flavorName.whole} AS whole,
      ${cardPrinting.data} AS data
    FROM ${cardPrinting}
    WHERE ${flavorName.present} AND ${isShown} AND ${flavorName.folded} LIKE ANY (ARRAY(
      SELECT DISTINCT '%' || each.value || '%' FROM asked, jsonb_each_text(asked.letters) AS each))
  )
  SELECT flavored.scryfall_id, matched.name
  FROM flavored
  CROSS JOIN LATERAL unnest(${exactNamesOf({ name: sql`flavored.whole`, data: sql`flavored.data` }, "flavor_name")})
    AS matched(name)
  WHERE (SELECT letters FROM asked) ? matched.name
    AND ${foldName(sql`flavored.whole`)} LIKE
      '%' || ((SELECT letters FROM asked)->>matched.name) || '%'`;

const flavorMatch = (flavors: SQL, when: SQL) => sql`SELECT array_agg(scryfall_id) AS ids
  FROM ${flavors}
  WHERE ${when} AND name = lookup.name`;
const shortFlavorMatch = flavorMatch(sql`short_flavor`, sql`length(${matchedLetters}) < 3`);
const longFlavorMatch = flavorMatch(sql`long_flavor`, sql`length(${matchedLetters}) >= 3`);

const flavorIds = sql`COALESCE(short_flavor_match.ids, long_flavor_match.ids)`;
const flavorNamed = printingsNamed(
  sql`lookup.name`,
  { names: flavorNames, whole: flavorName.whole },
  sql`${flavorIds} IS NOT NULL AND ${cardPrinting.scryfallId} = ANY(${flavorIds})`,
);
const byFlavorName = cardsNamed(
  sql`flavor_named`,
  sql`${unanswered} AND by_name.cards IS NULL AND lookup.name IS NOT NULL`,
);

// A name with A- that no card or flavour name has: A-Town is a paper card's (unk RL01e).
const rebalancedNamed = printingsNamed(sql`lookup.unrebalanced`, cardNames);
const byRebalancedName = cardsNamed(
  sql`rebalanced_named`,
  sql`${unanswered} AND by_name.cards IS NULL AND by_flavor_name.cards IS NULL
    AND lookup.unrebalanced IS NOT NULL`,
);

const namedCards = sql`COALESCE(by_name.cards, by_flavor_name.cards, by_rebalanced_name.cards)`;
const countedCardKey = sql`CASE
    WHEN ${answeredById} THEN CASE
      WHEN NOT by_id.content_warning AND (by_id.shown OR shown_card.name IS NOT NULL)
      THEN by_id.card_key END
    WHEN ${answeredByDigitalId} THEN CASE
      WHEN shown_card.name IS NOT NULL THEN by_digital.card_key END
    WHEN ${answeredByLiteralNumber} THEN by_literal_number.card_key
    WHEN by_number.card_key IS NOT NULL THEN by_number.card_key
    WHEN jsonb_array_length(${namedCards}) = 1 THEN ${namedCards}->0->>'cardKey'
  END`;

const countedPrintingId = sql`CASE
    WHEN ${answeredById} THEN CASE
      WHEN NOT by_id.content_warning AND by_id.shown THEN by_id.scryfall_id END
    WHEN ${answeredByDigitalId} THEN NULL
    WHEN ${answeredByLiteralNumber} THEN by_literal_number.scryfall_id
    WHEN by_number.card_key IS NOT NULL THEN by_number.scryfall_id
  END`;
