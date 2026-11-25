import { sql, type SQL } from "drizzle-orm";
import type { DeckEntry, DeckSection } from "@/lib/deck/deck-list";
import { foldName, marksAsRead, nameAsMatched, nameWordAsMatched } from "./fold";
import { rows, type Db } from "./query";
import { cardPrinting, cardSet, digitalPrinting, exactNamesOf, flavorNameOf } from "./schema";
import { extraPrinting } from "./search/extras";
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
  const found = await rows<{ [K in keyof Answers]: string | null }>(
    db,
    sql`WITH set_alias AS MATERIALIZED (${setAliases})
      SELECT to_jsonb(by_id)::text AS by_id, to_jsonb(by_digital)::text AS by_digital,
        shown_card.name AS shown_name, to_jsonb(by_number)::text AS by_number,
        by_name.cards::text AS by_name, by_flavor_name.cards::text AS by_flavor_name,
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
      ORDER BY entry.place`,
  );
  return found.map((row) =>
    writtenCard({
      by_id: parsed(row.by_id),
      by_digital: parsed(row.by_digital),
      shown_name: row.shown_name,
      by_number: parsed(row.by_number),
      by_name: parsed(row.by_name),
      by_flavor_name: parsed(row.by_flavor_name),
      by_rebalanced_name: parsed(row.by_rebalanced_name),
    }),
  );
}

// Folded as a typed exact name is (decision 123).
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

// The one name lookup that found cards: each runs only when those before it found none.
function namedBy({ by_name, by_flavor_name, by_rebalanced_name }: Answers): [FoundBy, NamedCard[]] {
  if (by_flavor_name) return ["flavor-name", by_flavor_name];
  if (by_rebalanced_name) return ["rebalanced-name", by_rebalanced_name];
  return ["name", by_name ?? []];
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

// Its flavour name (decision 120), the whole or one face's, holds the entry's name,
// folded as its exact names are: 16 printings have one only on their faces, as Huntmaster
// of the Fells' lmar 3 has Colonel John Jameson // Man-Wolf.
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

// A shown printing of the card a missing printing (decision 77) or a digital-only one
// stands for.
const ofFoundCard = isOfCard(sql`COALESCE(by_id.card_key, by_digital.card_key)`);
const shownCard = sql`SELECT ${cardPrinting.name} AS name FROM ${cardPrinting}
  WHERE NOT COALESCE(by_id.shown OR by_id.content_warning, false)
    AND (${answeredById} OR ${answeredByDigitalId}) AND ${ofFoundCard} AND ${isShown}
  LIMIT 1`;

// The sets whose MTG Arena or Magic Online code is not their own: 23, Mercadian
// Masques' mmq being MM on both (Nov 25, 2026).
const setAliases = sql`SELECT ${cardSet.code} AS code,
    ${cardSet.data}->>'arena_code' AS arena_code, ${cardSet.data}->>'mtgo_code' AS mtgo_code
  FROM ${cardSet}
  WHERE ${cardSet.data}->>'arena_code' <> ${cardSet.code}
    OR ${cardSet.data}->>'mtgo_code' <> ${cardSet.code}`;

// The sets an entry's set code may name, in order: the set with that code, then those
// with it as their Arena code, then as their Magic Online code. dd1's are evg, which is
// Duel Decks Anthology's own code, so evg names that set first.
const enteredCode = sql`lower(entry.set_code)`;
const entrySets = sql`SELECT ARRAY[${enteredCode}]
    || ARRAY(SELECT code FROM set_alias WHERE arena_code = ${enteredCode})
    || ARRAY(SELECT code FROM set_alias WHERE mtgo_code = ${enteredCode}) AS codes
  WHERE entry.set_code IS NOT NULL`;
const inEntrySets = sql`${cardPrinting.setCode} = ANY(entry_set.codes)`;

// The collector number as written comes before one in other capitals. An ID of a
// Japanese printing, which we don't hold, finds the one we hold with its number here
// (Swords to Plowshares sta 10).
const sameNumber = sql`${cardPrinting.collectorNumber} = entry.collector_number`;
const bySetAndNumber = sql`SELECT ${printingFound} FROM ${cardPrinting}
  WHERE NOT ${answeredById} AND NOT ${answeredByDigitalId} AND ${inEntrySets}
    AND (${sameNumber} OR lower(${cardPrinting.collectorNumber}) = lower(entry.collector_number))
    AND ${isShown} AND (${isNamed} OR ${isFlavorNamed})
  ORDER BY array_position(entry_set.codes, ${cardPrinting.setCode}), ${sameNumber} DESC
  LIMIT 1`;

// The cards with a shown printing one of whose `names` is `name`: a whole name before a
// face's (Swords to Plowshares is a face of Emeritus of Truce too), then with a printing
// in one of the entry's sets, if it gives one. Extras only on a board that takes them:
// Plains has 23 art-series printings. Only when `when` holds, which the entry decides.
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

// The folded flavour name holding the entry's letters and digits is what the folded
// flavour name index answers (decision 120), so only printings with a flavour name like
// it are unpacked.
const holdsEntryName = sql`${flavorName.folded} LIKE '%' || ${foldName(sql`entry.name`)} || '%'`;
const byFlavorName = cardsNamed(
  sql`entry.name`,
  { names: flavorNames, whole: flavorName.whole },
  sql`${unanswered} AND by_name.cards IS NULL AND ${flavorName.present} AND ${holdsEntryName}`,
);

// A name with A- that no card or flavour name has: A-Town is a paper card's (unk RL01e).
const byRebalancedName = cardsNamed(
  sql`entry.unrebalanced`,
  cardNames,
  sql`${unanswered} AND by_name.cards IS NULL AND by_flavor_name.cards IS NULL
    AND entry.unrebalanced IS NOT NULL`,
);
