import { sql, type SQL } from "drizzle-orm";
import { printingMarketPrice } from "@/db/prices";
import { cardPrinting } from "@/db/schema";
import { bitsOf } from "@/lib/search/colours";
import type { Direction } from "@/lib/search/display-options";
import { COLLECTOR_NUMBER_ORDER } from "./collector-numbers";
import { frontStat } from "./front-stats";
import { rarityPlace } from "./rarities";
import { defaultPickOrder } from "./representative";
import { joinLowestShopPrice, lowestShopPrice } from "./stock";
import { frontTypeLine, LAND } from "./type-line";

// The order results are shown in (decisions 70 and 73; #140): Scryfall's name order, or
// as order: and direction: say (research note §2, "order: and direction:"). Not a word
// group: the engine sorts its `kept` part, every result kept before the page is cut, by
// resultOrder. With unique:prints each printing sorts by its own values; otherwise by
// the values of the printing shown for the card.

interface Order {
  // What results sort by, first to last, over the columns of the engine's `kept` part:
  // `matching`'s (copies.ts), orderColumns' among them, and the order's lookup's.
  keys: SQL[];
  // Where a result without a value goes (#141): `last` in either direction, unless the
  // order says otherwise.
  missing?: Missing;
  // What the order looks up for each result kept, not for each matching printing, so
  // only a search sorting by it pays for it (#145; order:color's, #48 review).
  lookup?: Lookup;
  // The prefer: value each card is shown by when the search has none (#145).
  pick?: string;
  // A column of `matching` the keys read, of each matching printing (the comment above
  // NAME_COLUMNS).
  printing?: SQL;
}

// A column of the engine's `kept` part, over `results`' columns and those of any join it
// needs after `FROM results`.
interface Lookup {
  column: SQL;
  join?: SQL;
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

// order:rarity's place for the printing's rarity, common first (#142).
const printingRarityPlace = rarityPlace(sql`${cardPrinting.rarity}`);

// order:color (#143), as Scryfall sorts (research note §2, "order:color"): first the
// cards whose front face isn't a land, by their colours (the front face's for a
// two-faced card), then the colourless ones by their colour identity, then the lands by
// their colour identity, a green land among them (Dryad Arbor). Each by its colours'
// place in Scryfall's order of colours: one, two, three and four colours, each in the
// guilds', shards' and wedges' usual order, then all five, then colourless; a constant
// list of bits (src/lib/search/colours.ts), from 1 for white.
const COLOUR_ORDER = [
  ..."W U B R G WU UB BR RG GW WB UR BG RW GU".split(" "),
  ..."WUB UBR BRG RGW GWU WBG URW BGU RWB GUR".split(" "),
  ..."WUBR UBRG BRGW RGWU GWUB WUBRG".split(" "),
].map(bitsOf);
// The colours' bits in that order, then colourless (0), as a list for SQL's ARRAY.
const colourBitsInOrder = [...COLOUR_ORDER, 0].join(", ");
const colourOrder = sql.raw(`ARRAY[${colourBitsInOrder}]`);
const placeOf = (bits: SQL) => sql`array_position(${colourOrder}, (${bits})::int)`;
const frontColours = sql`${cardPrinting.faceColors}[1]`;
const identityPlace = placeOf(sql`${cardPrinting.colorIdentity}`);
// The plain LIKE first passes over most printings, about twice as fast as the pattern
// alone.
const isLand = sql`(${frontTypeLine} LIKE '%Land%' AND ${frontTypeLine} ~* ${LAND})`;
// From 1 for a white card to 96 for a colourless land: the lands' places after the
// colourless cards', theirs after the coloured cards'.
const COLOURS = COLOUR_ORDER.length + 1;
const frontPlace = placeOf(frontColours);
const colourPlace = sql`CASE WHEN ${isLand} THEN ${2 * COLOURS} + ${identityPlace}
  WHEN ${frontColours} <> 0 THEN ${frontPlace}
  ELSE ${COLOURS} + ${identityPlace} END`;

// order:color's place for the result's printing, the shown printing's, or each
// printing's own with unique:prints, read from card_printing as `matching` reads it.
const COLOUR_PLACE: Lookup = {
  column: sql`${colourPlace} AS colour_place`,
  join: sql`JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = results.scryfall_id`,
};

// What an order reads of each matching printing, besides its date, set and number (the
// representative printing's pick reads those too, so representativeColumns hands them)
// and its name (NAME_COLUMNS, which every order's ties go by), is its `printing` column:
// worked out as `matching` is built, for a search in that order only. Working out every
// order's for every search cost f:commander 130 ms.

// The name, folded for name order (NAME).
const NAME_COLUMNS = [
  sql`${cardPrinting.foldedName} AS folded_name`,
  sql`${cardPrinting.name} AS name`,
];

// Scryfall's name order (decision 70): folded_name ignores spaces, punctuation, accents
// and capitals.
const NAME = [sql`folded_name COLLATE "C"`, sql`name COLLATE "C"`];

// order:usd's market price: the result's printing's one market price, as `usd` reads it
// (nonfoil, else foil, else etched), the shown printing's, or each printing's own with
// unique:prints (#145). `results.` keeps the lookup's own scryfall_id from shadowing the
// printing's.
const MARKET_PRICE: Lookup = {
  column: sql`${printingMarketPrice(sql`results.scryfall_id`)} AS market_price`,
};

// order:shopprice's shop price: the result's lowest fitting shop price, the lowest of
// its shops' (decision 68; #145), as the shops listed for it show them (stock.ts).
const LOWEST_SHOP_PRICE: Lookup = {
  column: sql`${lowestShopPrice} AS lowest_shop_price`,
  join: joinLowestShopPrice(sql`results.result`),
};

// Each built order: value (words.ts); its direction without direction: is the display
// options module's (src/lib/search/display-options.ts).
const ORDERS: Record<string, Order> = {
  name: { keys: NAME },
  // The mana value, the front face's for a reversible card, whose sides each have their own.
  cmc: { keys: [sql`mana_value`], printing: sql`${cardPrinting.faceManaValue}[1] AS mana_value` },
  // Printings released the same day go by set code, then collector number as order:set
  // reads it (plst J22-493 as 22493, after TDC-217; #164), in the direction, as
  // Scryfall's are reversed with it. Scryfall's order of sets there has no rule we could
  // find (soc 3 before sos 159, but stx 322 before pstx 148s).
  released: {
    keys: [sql`released_at`, sql`set_code COLLATE "C"`, ...COLLECTOR_NUMBER_ORDER],
  },
  // A card with no power or toughness counts as below every one, and one with no EDHREC
  // rank as above every rank, as on Scryfall (#141).
  // The card's or its front face's (front-stats.ts).
  power: {
    keys: [sql`power`],
    missing: "lowest",
    printing: sql`${frontStat(cardPrinting.facePower)} AS power`,
  },
  toughness: {
    keys: [sql`toughness`],
    missing: "lowest",
    printing: sql`${frontStat(cardPrinting.faceToughness)} AS toughness`,
  },
  edhrec: {
    keys: [sql`edhrec_rank`],
    missing: "highest",
    printing: sql`${cardPrinting.edhrecRank} AS edhrec_rank`,
  },
  // Highest rarity first, in Scryfall's order of rarities (rarities.ts): bonus, mythic,
  // special, rare, uncommon, common (#142).
  rarity: { keys: [sql`rarity_place`], printing: sql`${printingRarityPlace} AS rarity_place` },
  // By set code, A to Z, not by release date or name; a set's printings by their
  // collector number (collector-numbers.ts: every digit as one number, plst E01-54 as 154
  // before CLB-187 and PF19-1; then por 118† before 118s, sld 1638 before 1638★), all in
  // the direction, as Scryfall's are reversed with it (#142, #164).
  set: { keys: [sql`set_code COLLATE "C"`, ...COLLECTOR_NUMBER_ORDER] },
  // By the printing's artist, every face's, as Scryfall names them in one ("Clint
  // Lockwood & Eddie Mendoza" after Clint Lockwood's own), folded as a name is (Alan
  // Pollack before Al Davidson, Ângelo before Anna, jD between Ilse and Mark); a printing
  // with no artist first, and last with direction:desc, as Scryfall's are (#142).
  artist: {
    keys: [sql`folded_artist COLLATE "C"`],
    printing: sql`${cardPrinting.foldedArtist} AS folded_artist`,
  },
  // Lowest Penny Dreadful rank first, a card with none above every rank, as order:edhrec;
  // newest preview date first, a printing with none by its release date, as Scryfall's own
  // date isn't published, then name order as for every order (#146).
  penny: {
    keys: [sql`penny_rank`],
    missing: "highest",
    printing: sql`${cardPrinting.pennyRank} AS penny_rank`,
  },
  spoiled: {
    keys: [sql`spoiled_at`],
    printing: sql`COALESCE(${cardPrinting.previewedAt}, ${cardPrinting.releasedAt}) AS spoiled_at`,
  },
  // White first, the colourless lands last, and the exact reverse with direction:desc,
  // ties in name order either way (#143).
  color: { keys: [sql`colour_place`], lookup: COLOUR_PLACE },
  // Dearest market price first, a result with none below every one, and each card shown
  // by its cheapest printing unless prefer: says otherwise, as Scryfall's are (#145).
  usd: {
    keys: [sql`market_price`],
    missing: "lowest",
    lookup: MARKET_PRICE,
    pick: "usd-low",
  },
  // Our own (decision 68): cheapest first, a result with no fitting copy or no shop
  // price last either way (#145).
  shopprice: { keys: [sql`lowest_shop_price`], lookup: LOWEST_SHOP_PRICE },
};

export interface ResultOrder {
  // The engine's ORDER BY, over the columns of its `kept` part.
  by: SQL;
  // `kept`'s columns, `results`' and what the order looks up, and the join after
  // `FROM results` that lookup needs, if any.
  columns: SQL;
  join: SQL;
  // The prefer: value to show each card by when the search has none.
  pick: string | undefined;
  // What `matching` holds of each printing for this order: its name and the order's own
  // column, if it has one.
  printingColumns: SQL;
}

// The order for the sort and direction in effect (display-options.ts): the order's keys
// in that direction, then name order, A to Z whatever the direction, as
// Scryfall's ties go (Nov 2, 2026); then, for a card's printings with unique:prints,
// those a shop has first, then the default pick's order (representative.ts) whatever
// prefer: says, as Scryfall lists one card's printings in its own pick's order (#138);
// then the same way every time, so page 2 continues page 1.
export function resultOrder(order: string, direction: Direction): ResultOrder {
  const spec = Object.hasOwn(ORDERS, order) ? ORDERS[order] : undefined;
  if (!spec) throw new Error(`order:${order} has no order`);
  const nulls = NULLS[spec.missing ?? "last"][direction];
  const keys = spec.keys.map((key) => sql`${key} ${sql.raw(direction)} ${nulls}`);
  const by = sql.join(
    [...keys, ...NAME, sql`card`, sql`NOT in_stock`, defaultPickOrder, sql`scryfall_id`],
    sql`, `,
  );
  const { lookup } = spec;
  return {
    by,
    columns: lookup ? sql`results.*, ${lookup.column}` : sql`results.*`,
    join: lookup?.join ?? sql``,
    pick: spec.pick,
    printingColumns: sql.join(
      [...NAME_COLUMNS, ...(spec.printing ? [spec.printing] : [])],
      sql`, `,
    ),
  };
}
