import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { defaultPickOrder } from "./representative";

// The order results are shown in (decisions 70 and 73; #140): Scryfall's name order, or
// as order: and direction: say (research note §2, "order: and direction:"). Not a word
// group: the engine sorts its `results` part, every result before the page is cut, by
// resultOrder. With unique:prints each printing sorts by its own values; otherwise by
// the values of the printing shown for the card.

export type Direction = "asc" | "desc";

interface Order {
  // What results sort by, first to last, over the columns of the engine's `results`
  // part: `matching`'s (copies.ts), orderColumns' among them.
  keys: SQL[];
  // The direction without direction:, Scryfall's `auto`.
  auto: Direction;
  // Where a result without a value goes (#141): `last` in either direction, unless the
  // order says otherwise.
  missing?: Missing;
}

// Where a result without a value goes: last in either direction, below every value
// (first ascending, last descending), or above every value (last ascending, first
// descending).
type Missing = "last" | "lowest" | "highest";

const NULLS_FIRST = sql.raw("NULLS FIRST");
const NULLS_LAST = sql.raw("NULLS LAST");
const NULLS: Record<Missing, Record<Direction, SQL>> = {
  last: { asc: NULLS_LAST, desc: NULLS_LAST },
  lowest: { asc: NULLS_FIRST, desc: NULLS_LAST },
  highest: { asc: NULLS_LAST, desc: NULLS_FIRST },
};

// What an order reads of each matching printing besides its name, date, set and number,
// worked out once as `matching` is built: the mana value, the front face's for a
// reversible card, whose sides each have their own; the power and toughness, the card's
// or its front face's; and the EDHREC rank.
export const orderColumns: SQL = sql`${cardPrinting.faceManaValue}[1] AS mana_value,
  ${frontStat(cardPrinting.facePower)} AS power,
  ${frontStat(cardPrinting.faceToughness)} AS toughness,
  ${cardPrinting.edhrecRank} AS edhrec_rank`;

// The card's power or toughness, else its front face's, as Scryfall sorts them: a card
// with its stats on the back face alone (Westvale Abbey) has none (#141).
function frontStat(stats: typeof cardPrinting.facePower): SQL {
  return sql`COALESCE(${stats}[1], ${stats}[2])`;
}

// Scryfall's name order (decision 70): folded_name ignores spaces, punctuation, accents
// and capitals.
const NAME = [sql`folded_name COLLATE "C"`, sql`name COLLATE "C"`];

// A collector number's first run of digits, as a number (sta 42 before sta 105); null
// for one with none.
const COLLECTOR_NUMBER = sql`substring(collector_number FROM '[0-9]+')::numeric`;

// Each built order: value (words.ts).
const ORDERS: Record<string, Order> = {
  name: { keys: NAME, auto: "asc" },
  cmc: { keys: [sql`mana_value`], auto: "asc" },
  // Printings released the same day go by set code, then collector number, by its
  // number first as Scryfall's do (slz 63, 184, 305), in the direction, as Scryfall's are
  // reversed with it. Scryfall's order of sets there has no rule we could find (soc 3
  // before sos 159, but stx 322 before pstx 148s).
  released: {
    keys: [sql`released_at`, sql`set_code`, COLLECTOR_NUMBER, sql`collector_number`],
    auto: "desc",
  },
  // A card with no power or toughness counts as below every one, and one with no EDHREC
  // rank as above every rank, as on Scryfall (#141).
  power: { keys: [sql`power`], auto: "asc", missing: "lowest" },
  toughness: { keys: [sql`toughness`], auto: "asc", missing: "lowest" },
  edhrec: { keys: [sql`edhrec_rank`], auto: "asc", missing: "highest" },
};

// The order for the search's order: and direction: values (canonical), if any: the
// order's keys in its direction, then name order, A to Z whatever the direction, as
// Scryfall's ties go (Nov 2, 2026); then, for a card's printings with unique:prints,
// those a shop has first, then the default pick's order (representative.ts) whatever
// prefer: says, as Scryfall lists one card's printings in its own pick's order (#138);
// then the same way every time, so page 2 continues page 1.
export function resultOrder(order = "name", direction?: string): SQL {
  const spec = Object.hasOwn(ORDERS, order) ? ORDERS[order] : undefined;
  if (!spec) throw new Error(`order:${order} has no order`);
  const way = direction === "desc" || direction === "asc" ? direction : spec.auto;
  const nulls = NULLS[spec.missing ?? "last"][way];
  const keys = spec.keys.map((key) => sql`${key} ${sql.raw(way)} ${nulls}`);
  return sql.join(
    [...keys, ...NAME, sql`card`, sql`NOT in_stock`, defaultPickOrder, sql`scryfall_id`],
    sql`, `,
  );
}
