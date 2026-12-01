import { sql, type SQL } from "drizzle-orm";
import type { DeckEntry, DeckSection } from "@/lib/deck/deck-list";
import { foldName, marksAsRead, nameAsMatched, nameWordAsMatched } from "./fold";
import { rows, type Db } from "./query";
import { cardPrinting, cardSet, digitalPrinting, exactNamesOf, flavorNameOf } from "./schema";
import { extraPrinting } from "./search/extras";
import { heldAlone, isCurrent } from "./search/set-lookup";
import { cardKey, cardKeyOf, isOfCard, isShown } from "./shown-printings";

// The cards a deck list's entries are written as, found in the printings we hold
// (decision 127): each by the first of four ways that answers, its Scryfall ID, a
// digital-only printing's ID, its set code and collector number, or its name: a card's
// name, then a printing's flavour name, then for a name MTG Arena writes with A-, the
// paper card's name it rebalances.

// The printing an entry names, when its ID or its set code and collector number found a
// shown one: only it counts when the player asks for exact printings.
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
  // A name with several cards, none first: The Superlatorium's six attractions.
  | { found: "several"; cards: NamedCard[] }
  // A printing with a content warning (decision 49), or a missing one whose card has
  // no shown printing.
  | { found: "not-shown" }
  // A digital-only printing of a card with no paper printing.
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

// Each entry's card, in the entries' order, from one query.
export async function findWrittenCards(
  db: Db,
  entries: readonly WrittenEntry[],
): Promise<WrittenCard[]> {
  if (entries.length === 0) return [];
  const found = await rows<WrittenCardRow>(db, writtenCards(entries));
  return found.map(readWrittenCard);
}

// One of writtenCards' rows: the entry's place, the key (as text) of the card it counts as,
// and its answers as JSON text.
type WrittenCardRow = { place: number; card_key: string | null } & {
  [K in keyof Answers]: string | null;
};

// findWrittenCards' statement, to read alone or as a part of one that reads more: a row per
// entry (WrittenCardRow), in the entries' order.
export function writtenCards(entries: readonly WrittenEntry[]): SQL {
  const written = JSON.stringify(
    entries.map((entry, place) => ({
      place,
      scryfall_id: entry.scryfallId ?? null,
      set_code: entry.setCode ?? null,
      collector_number: entry.collectorNumber ?? null,
      name: asMatched(entry.name),
      unrebalanced: REBALANCED.test(entry.name) ? asMatched(entry.name.slice(2)) : null,
      extras: SECTIONS_WITH_EXTRAS.has(entry.section),
    })),
  );
  return sql`WITH set_alias AS MATERIALIZED (${setAliases})
    SELECT entry.place, ${countedCardKey} AS card_key, to_jsonb(by_id)::text AS by_id,
      to_jsonb(by_digital)::text AS by_digital, shown_card.name AS shown_name,
      to_jsonb(by_number)::text AS by_number, by_name.cards::text AS by_name,
      by_flavor_name.cards::text AS by_flavor_name,
      by_rebalanced_name.cards::text AS by_rebalanced_name
    FROM jsonb_to_recordset(${written}::text::jsonb) AS entry (
      place integer, scryfall_id uuid, set_code text, collector_number text, name text,
      unrebalanced text, extras boolean
    )
    LEFT JOIN LATERAL (${byId}) AS by_id ON true
    LEFT JOIN LATERAL (${byDigitalId}) AS by_digital ON true
    LEFT JOIN LATERAL (${shownCard}) AS shown_card ON true
    LEFT JOIN LATERAL (${entrySets}) AS entry_set ON true
    LEFT JOIN LATERAL (${bySetAndNumber}) AS by_number ON true
    LEFT JOIN LATERAL (${byName}) AS by_name ON true
    LEFT JOIN LATERAL (${byFlavorName}) AS by_flavor_name ON true
    LEFT JOIN LATERAL (${byRebalancedName}) AS by_rebalanced_name ON true
    ORDER BY entry.place`;
}

// writtenCards' rows as one JSON array, in place order, as text.
export function readWrittenCards(json: string): WrittenCard[] {
  return (JSON.parse(json) as WrittenCardRow[]).map(readWrittenCard);
}

// The deck check reads the stock of the cards its entries count as by card_key, in the
// statement that finds them, so the statement keys each entry's card as writtenCard does. A
// key that disagrees is a bug in one of the two, refused before it counts another card.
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
  return card;
}

function asMatched(name: string): string | null {
  return nameWordAsMatched(marksAsRead(name)) || null;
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

// Its exact names (decision 123) hold the entry's name, folded as a typed `!` name is.
const isNamed = sql`${exactNamesOf(cardPrinting)} @> ARRAY[entry.name]`;

// 16 printings have a flavour name only on their faces (Nov 25, 2026), as Huntmaster of
// the Fells' lmar 3 has Colonel John Jameson // Man-Wolf.
const flavorName = flavorNameOf(cardPrinting);
const flavorNames = exactNamesOf({ name: flavorName.whole });
const isFlavorNamed = sql`(${flavorName.present} AND ${flavorNames} @> ARRAY[entry.name])`;

const answeredById = sql`by_id.scryfall_id IS NOT NULL`;
const answeredByDigitalId = sql`by_digital.card_key IS NOT NULL`;

const byId = sql`SELECT ${printingFound}, ${cardPrinting.contentWarning} AS content_warning,
    ${isShown} AS shown
  FROM ${cardPrinting} WHERE ${cardPrinting.scryfallId} = entry.scryfall_id`;

const digitalCardKey = cardKeyOf(digitalPrinting.oracleId, digitalPrinting.scryfallId);
const byDigitalId = sql`SELECT ${digitalCardKey}::text AS card_key
  FROM ${digitalPrinting}
  WHERE NOT ${answeredById} AND ${digitalPrinting.scryfallId} = entry.scryfall_id`;

// A shown printing of the card a missing printing (decision 33) or a digital-only one
// stands for.
const ofFoundCard = isOfCard(sql`COALESCE(by_id.card_key, by_digital.card_key)`);
const shownCard = sql`SELECT ${cardPrinting.name} AS name FROM ${cardPrinting}
  WHERE NOT COALESCE(by_id.shown OR by_id.content_warning, false)
    AND (${answeredById} OR ${answeredByDigitalId}) AND ${ofFoundCard} AND ${isShown}
  LIMIT 1`;

// 23 sets have an MTG Arena or Magic Online code not their own, Mercadian Masques' mmq
// being mm on both (Nov 25, 2026). A missing set's codes name nothing, and a set's code
// names its own printings alone: a dropped set's printings keep the code the new set
// took, so they are told apart by their own set (decision 145).
const setAliases = sql`SELECT ${cardSet.code} AS code, ${cardSet.scryfallId} AS set_id,
    ${heldAlone(cardSet)} AS held_alone, ${cardSet.data}->>'arena_code' AS arena_code, ${cardSet.data}->>'mtgo_code' AS mtgo_code
  FROM ${cardSet}
  WHERE ${isCurrent(cardSet)} AND (${cardSet.data}->>'arena_code' <> ${cardSet.code}
    OR ${cardSet.data}->>'mtgo_code' <> ${cardSet.code})`;

// dd1's Arena and Magic Online codes are evg, Duel Decks Anthology's own code, so a set's
// own code comes first. A code as entered finds every printing that carries it, as s:
// does; one an alias gives finds that set's own printings.
const enteredCode = sql`lower(entry.set_code)`;
const aliasOrder = sql`ORDER BY (arena_code = ${enteredCode}) DESC NULLS LAST, set_id`;
const entrySets = sql`SELECT array_agg(set_id ${aliasOrder}) AS alias_ids,
    array_agg(CASE WHEN held_alone THEN code END ${aliasOrder}) AS legacy_codes,
    (SELECT ${cardSet.scryfallId} FROM ${cardSet} WHERE ${isCurrent(cardSet)}
      AND ${cardSet.code} = ${enteredCode}) AS literal_id
  FROM set_alias WHERE code <> ${enteredCode} AND ${enteredCode} IN (arena_code, mtgo_code)`;
const inAliasSet = sql`(${cardPrinting.setId} = ANY(entry_set.alias_ids)
  OR (${cardPrinting.setId} IS NULL AND ${cardPrinting.setCode} = ANY(entry_set.legacy_codes)))`;
const literalCode = sql`${cardPrinting.setCode} = ${enteredCode}`;
const inEntrySets = sql`(${literalCode} OR ${inAliasSet})`;

// The collector number as written comes before one in other capitals. An ID of a
// Japanese printing, which we don't hold, finds the one we hold with its number here
// (Swords to Plowshares sta 10). Then of a dropped set's printing and one of the set
// that took its code, the one in the set the code names now.
const sameNumber = sql`${cardPrinting.collectorNumber} = entry.collector_number`;

// Both arrays follow aliasOrder. A legacy printing can take its set's place in that
// order only while its code identifies a single holder.
const aliasPosition = sql`CASE
  WHEN ${literalCode} THEN 0
  WHEN ${cardPrinting.setId} IS NULL THEN array_position(entry_set.legacy_codes, ${cardPrinting.setCode})
  ELSE array_position(entry_set.alias_ids, ${cardPrinting.setId}) END`;
const bySetAndNumber = sql`SELECT ${printingFound} FROM ${cardPrinting}
  WHERE NOT ${answeredById} AND NOT ${answeredByDigitalId} AND ${inEntrySets}
    AND (${sameNumber} OR lower(${cardPrinting.collectorNumber}) = lower(entry.collector_number))
    AND ${isShown} AND (${isNamed} OR ${isFlavorNamed})
  ORDER BY ${aliasPosition},
    ${sameNumber} DESC, (${cardPrinting.setId} = entry_set.literal_id) DESC NULLS LAST
  LIMIT 1`;

// A whole name before a face's (Swords to Plowshares is a face of Emeritus of Truce too),
// then a printing in one of the entry's sets. Extras only on a board that takes them:
// Plains has 23 art-series printings.
function cardsNamed(name: SQL, { names, whole }: { names: SQL; whole: SQL }, when: SQL): SQL {
  const inEntrySet = sql`COALESCE(${inEntrySets}, false)`;
  const named = sql`SELECT ${cardKey}::text AS card_key, ${cardPrinting.name} AS name,
      rank() OVER (ORDER BY ${nameAsMatched(whole)} = ${name} DESC, ${inEntrySet} DESC) AS rank
    FROM ${cardPrinting}
    WHERE ${when} AND ${names} @> ARRAY[${name}] AND ${isShown}
      AND (entry.extras OR NOT ${extraPrinting})`;
  return sql`SELECT jsonb_agg(jsonb_build_object('cardKey', card_key, 'name', name)
      ORDER BY name, card_key) AS cards
    FROM (SELECT card_key, min(name) AS name FROM (${named}) AS named
      WHERE rank = 1 GROUP BY card_key) AS cards`;
}

const cardNames = { names: exactNamesOf(cardPrinting), whole: sql`${cardPrinting.name}` };
const unanswered = sql`NOT ${answeredById} AND NOT ${answeredByDigitalId}
  AND by_number.card_key IS NULL`;
const byName = cardsNamed(sql`entry.name`, cardNames, unanswered);

const inFlavorNameIndex = sql`${flavorName.folded} LIKE '%' || ${foldName(sql`entry.name`)} || '%'`;
const byFlavorName = cardsNamed(
  sql`entry.name`,
  { names: flavorNames, whole: flavorName.whole },
  sql`${unanswered} AND by_name.cards IS NULL AND ${flavorName.present} AND ${inFlavorNameIndex}`,
);

// A name with A- that no card or flavour name has: A-Town is a paper card's (unk RL01e).
const byRebalancedName = cardsNamed(
  sql`entry.unrebalanced`,
  cardNames,
  sql`${unanswered} AND by_name.cards IS NULL AND by_flavor_name.cards IS NULL
    AND entry.unrebalanced IS NOT NULL`,
);

// The key of the card an entry counts as, as writtenCard finds it: null for every answer
// but a card's.
const namedCards = sql`COALESCE(by_name.cards, by_flavor_name.cards, by_rebalanced_name.cards)`;
const countedCardKey = sql`CASE
    WHEN ${answeredById} THEN CASE
      WHEN NOT by_id.content_warning AND (by_id.shown OR shown_card.name IS NOT NULL)
      THEN by_id.card_key END
    WHEN ${answeredByDigitalId} THEN CASE
      WHEN shown_card.name IS NOT NULL THEN by_digital.card_key END
    WHEN by_number.card_key IS NOT NULL THEN by_number.card_key
    WHEN jsonb_array_length(${namedCards}) = 1 THEN ${namedCards}->0->>'cardKey'
  END`;
