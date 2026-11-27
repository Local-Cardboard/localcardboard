import { sql } from "drizzle-orm";
import { integer, pgMaterializedView, text, uuid } from "drizzle-orm/pg-core";
import { foldName, nameAsSpaced } from "./fold";
import type { Db } from "./query";
import { cardPrinting } from "./schema";
import { extraPrinting } from "./search/extras";
import { cardKey, isShown } from "./shown-printings";

const FACE_JOIN = " // ";

// A printing's name with each face once: a reversible card repeats its card's name on
// both sides, so Sol Ring // Sol Ring is Sol Ring (LOC-80).
const facesOnce = sql`(SELECT string_agg(face, ${sql.raw(`'${FACE_JOIN}'`)} ORDER BY place)
  FROM (SELECT face, min(place) AS place
    FROM unnest(string_to_array(${cardPrinting.name}, ${sql.raw(`'${FACE_JOIN}'`)})) WITH ORDINALITY AS f(face, place)
    GROUP BY face) AS faces)`;

// A card Commander bans for its strength has no EDHREC rank, since EDHREC ranks only the
// cards Commander allows: Dockside Extortionist, Mana Crypt and Jeweled Lotus. It ranks
// first instead. One banned in Vintage too is banned for what it is, such as an ante or
// Conspiracy card, and stays unranked.
const bannedForStrength = sql`(${cardPrinting.legalities}->>'commander' = 'banned'
  AND ${cardPrinting.legalities}->>'vintage' IN ('legal', 'restricted'))`;

// The names card-name autocomplete matches typed text with (src/db/search/suggest.ts):
// for each card a shown printing stands for, extras left out, a row for each face's name
// and one for a two-faced card's whole name. Its card's whole name, as search shows it
// with each face once; the face or whole name the row matches on, folded as a name word
// folds it and with its words kept apart; and how popular the card is. The Scryfall
// import refreshes it (refreshCardNames).
export const cardName = pgMaterializedView("card_name", {
  cardKey: uuid("card_key").notNull(),
  name: text().notNull(),
  face: text().notNull(),
  // foldName(face): letters and digits only.
  folded: text().notNull(),
  // nameAsSpaced(face): accents, capitals and apostrophes folded, each other mark a space.
  spaced: text().notNull(),
  // The best EDHREC rank among the card's shown printings, 0 for a card banned for its
  // strength (bannedForStrength); null for an unranked card.
  prior: integer(),
}).as(sql`
  WITH printing AS (
    SELECT ${cardKey} AS card_key, ${facesOnce} AS name, ${cardPrinting.edhrecRank} AS rank,
      ${bannedForStrength} AS banned
    FROM ${cardPrinting}
    WHERE ${isShown} AND NOT ${extraPrinting}
  ), card AS (
    SELECT card_key, mode() WITHIN GROUP (ORDER BY name) AS name,
      COALESCE(min(rank), CASE WHEN bool_or(banned) THEN 0 END) AS prior
    FROM printing GROUP BY card_key
  )
  SELECT card_key, name, face, ${foldName(sql`face`)} AS folded, ${nameAsSpaced(sql`face`)} AS spaced, prior
  FROM card, LATERAL (
    SELECT unnest(string_to_array(name, ${sql.raw(`'${FACE_JOIN}'`)})) UNION SELECT name
  ) AS faces(face)`);

// Brings card_name up to date with the printings and sets, in the caller's transaction.
export async function refreshCardNames(db: Db): Promise<void> {
  await db.execute(sql`REFRESH MATERIALIZED VIEW CONCURRENTLY ${cardName}`);
}
