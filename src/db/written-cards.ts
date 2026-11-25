import { sql } from "drizzle-orm";
import type { DeckEntry, DeckSection } from "@/lib/deck/deck-list";
import { marksAsRead, nameAsMatched, nameWordAsMatched } from "./fold";
import { rows, type Db } from "./query";
import { cardPrinting, digitalPrinting, exactNamesOf } from "./schema";
import { extraPrinting } from "./search/extras";
import { cardKey, cardKeyOf, isOfCard, isShown } from "./shown-printings";

// The cards a deck list's entries are written as, found in the printings we hold
// (decision 127): each by the first of four ways that answers, its Scryfall ID, a
// digital-only printing's ID, its set code and collector number, or its name.

// The printing an entry names, when its ID or its set code and collector number found a
// shown one: only it counts when the player asks for exact printings.
interface ProvenPrinting {
  scryfallId: string;
  setCode: string;
  collectorNumber: string;
}

type FoundBy = "id" | "digital-id" | "set-and-number" | "name";

export type WrittenCard =
  | {
      found: "card";
      by: FoundBy;
      cardKey: string;
      name: string;
      printing: ProvenPrinting | null;
    }
  // A name with several cards, none first: The Superlatorium's six attractions.
  | { found: "several"; cards: { cardKey: string; name: string }[] }
  // A printing with a content warning (decision 49), or a missing one whose card has
  // no shown printing.
  | { found: "not-shown" }
  // A digital-only printing of a card with no paper printing.
  | { found: "digital-only" }
  | { found: "none" };

// Extras are found by name only in these sections: a deck's tokens, planes and schemes.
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
  // A shown printing's name, of the card a printing found by ID that isn't shown, or a
  // digital-only one, stands for.
  shown_name: string | null;
  by_number: PrintingFound | null;
  by_name: { cardKey: string; name: string }[] | null;
}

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
      name: nameWordAsMatched(marksAsRead(entry.name)) || null,
      extras: SECTIONS_WITH_EXTRAS.has(entry.section),
    })),
  );
  const found = await rows<{ [K in keyof Answers]: string | null }>(
    db,
    sql`SELECT to_jsonb(by_id)::text AS by_id, to_jsonb(by_digital)::text AS by_digital,
        shown_card.name AS shown_name, to_jsonb(by_number)::text AS by_number,
        by_name.cards::text AS by_name
      FROM jsonb_to_recordset(${written}::text::jsonb) AS entry (
        place integer, scryfall_id uuid, set_code text, collector_number text, name text,
        extras boolean
      )
      LEFT JOIN LATERAL (${byId}) AS by_id ON true
      LEFT JOIN LATERAL (${byDigitalId}) AS by_digital ON true
      LEFT JOIN LATERAL (${shownCard}) AS shown_card ON true
      LEFT JOIN LATERAL (${bySetAndNumber}) AS by_number ON true
      LEFT JOIN LATERAL (${byName}) AS by_name ON true
      ORDER BY entry.place`,
  );
  return found.map((row) =>
    writtenCard({
      by_id: parsed(row.by_id),
      by_digital: parsed(row.by_digital),
      shown_name: row.shown_name,
      by_number: parsed(row.by_number),
      by_name: parsed(row.by_name),
    }),
  );
}

function parsed<T>(json: string | null): T | null {
  return json === null ? null : (JSON.parse(json) as T);
}

function writtenCard({ by_id, by_digital, shown_name, by_number, by_name }: Answers): WrittenCard {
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
  const [only, ...others] = by_name ?? [];
  if (!only) return { found: "none" };
  if (others.length > 0) return { found: "several", cards: [only, ...others] };
  return card("name", { card_key: only.cardKey, name: only.name }, null);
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

// The columns of a printing found, read through cardPrinting.
const printingFound = sql`${cardKey}::text AS card_key, ${cardPrinting.name} AS name,
  ${cardPrinting.scryfallId}::text AS scryfall_id, ${cardPrinting.setCode} AS set_code,
  ${cardPrinting.collectorNumber} AS collector_number`;

// Its exact names (decision 123) hold the entry's name, folded as a typed `!` name is.
const isNamed = sql`${exactNamesOf(cardPrinting)} @> ARRAY[entry.name]`;

// Each way after the first runs only for an entry the ways before it left unanswered.
const answeredById = sql`by_id.scryfall_id IS NOT NULL`;
const answeredByDigitalId = sql`by_digital.card_key IS NOT NULL`;

// 1. The printing with the entry's Scryfall ID, shown or not.
const byId = sql`SELECT ${printingFound}, ${cardPrinting.contentWarning} AS content_warning,
    ${isShown} AS shown
  FROM ${cardPrinting} WHERE ${cardPrinting.scryfallId} = entry.scryfall_id`;

// 2. A digital-only printing with the entry's Scryfall ID: its card.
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

// 3. The shown printing with the entry's set code and collector number, and its name,
// the collector number as written before one in other capitals: a Japanese printing,
// which we don't hold, is found as the one we hold with its number (Swords to Plowshares
// sta 10).
const sameNumber = sql`${cardPrinting.collectorNumber} = entry.collector_number`;
const bySetAndNumber = sql`SELECT ${printingFound} FROM ${cardPrinting}
  WHERE NOT ${answeredById} AND NOT ${answeredByDigitalId}
    AND ${cardPrinting.setCode} = lower(entry.set_code)
    AND (${sameNumber} OR lower(${cardPrinting.collectorNumber}) = lower(entry.collector_number))
    AND ${isShown} AND ${isNamed}
  ORDER BY ${sameNumber} DESC
  LIMIT 1`;

// 4. The cards with a shown printing of the entry's name: a whole name before a face's
// (Swords to Plowshares is a face of Emeritus of Truce too), then with a printing in the
// entry's set, if it gives one. Extras only in a section that takes them: Plains has 23
// art-series printings.
const isWholeName = sql`${nameAsMatched(sql`${cardPrinting.name}`)} = entry.name`;
const inEntrySet = sql`COALESCE(${cardPrinting.setCode} = lower(entry.set_code), false)`;
const named = sql`SELECT ${cardKey}::text AS card_key, ${cardPrinting.name} AS name,
    rank() OVER (ORDER BY ${isWholeName} DESC, ${inEntrySet} DESC) AS rank
  FROM ${cardPrinting}
  WHERE NOT ${answeredById} AND NOT ${answeredByDigitalId} AND by_number.card_key IS NULL
    AND ${isNamed} AND ${isShown} AND (entry.extras OR NOT ${extraPrinting})`;
const byName = sql`SELECT jsonb_agg(jsonb_build_object('cardKey', card_key, 'name', name)
    ORDER BY name, card_key) AS cards
  FROM (SELECT card_key, min(name) AS name FROM (${named}) AS named
    WHERE rank = 1 GROUP BY card_key) AS cards`;
