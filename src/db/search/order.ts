import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { bitsOf } from "@/lib/search/colours";
import type { Direction } from "@/lib/search/display-options";
import { COLLECTOR_NUMBER_ORDER } from "./collector-numbers";
import { frontStat } from "./front-stats";
import { rarityPlace } from "./rarities";
import { defaultPickOrder } from "./representative";
import { joinLowestShopPrice, lowestShopPrice } from "./stock";
import { frontTypeLine, LAND } from "./type-line";

interface Order {
  keys: SQL[];
  missing?: Missing;
  lookup?: Lookup;
  marketPrice?: boolean;
  pick?: string;
  printing?: SQL;
}

interface Lookup {
  column: SQL;
  join?: SQL;
}

type Missing = "last" | "lowest" | "highest";

const NULLS_FIRST = sql.raw("NULLS FIRST");
const NULLS_LAST = sql.raw("NULLS LAST");
const NULLS: Record<Missing, Record<Direction, SQL>> = {
  last: { asc: NULLS_LAST, desc: NULLS_LAST },
  lowest: { asc: NULLS_FIRST, desc: NULLS_LAST },
  highest: { asc: NULLS_LAST, desc: NULLS_FIRST },
};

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
const colourBitsInOrder = [...COLOUR_ORDER, 0].join(", ");
const colourOrder = sql.raw(`ARRAY[${colourBitsInOrder}]`);
const placeOf = (bits: SQL) => sql`array_position(${colourOrder}, (${bits})::int)`;
const frontColours = sql`${cardPrinting.faceColors}[1]`;
const identityPlace = placeOf(sql`${cardPrinting.colorIdentity}`);
const isLand = sql`(${frontTypeLine} LIKE '%Land%' AND ${frontTypeLine} ~* ${LAND})`;
const COLOURS = COLOUR_ORDER.length + 1;
const frontPlace = placeOf(frontColours);
export const colourPlace = sql`CASE WHEN ${isLand} THEN ${2 * COLOURS} + ${identityPlace}
  WHEN ${frontColours} <> 0 THEN ${frontPlace}
  ELSE ${COLOURS} + ${identityPlace} END`;

const NAME_COLUMNS = [
  sql`${cardPrinting.foldedName} AS folded_name`,
  sql`${cardPrinting.name} AS name`,
];

// Scryfall's name order (decision 55): folded_name ignores spaces, punctuation, accents
// and capitals.
const NAME = [sql`folded_name COLLATE "C"`, sql`name COLLATE "C"`];

const LOWEST_SHOP_PRICE: Lookup = {
  column: sql`${lowestShopPrice} AS lowest_shop_price`,
  join: joinLowestShopPrice(sql`results.result`),
};

const ORDERS: Record<string, Order> = {
  name: { keys: NAME },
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
  // Worked out as each printing is read: looked up for each result after, it read every
  // result's printing again (t:creature order:color 105,000 blocks, 31,000 this way).
  color: { keys: [sql`colour_place`], printing: sql`${colourPlace} AS colour_place` },
  // Dearest market price first, a result with none below every one, and each card shown
  // by its cheapest printing unless prefer: says otherwise, as Scryfall's are (#145). The
  // search looks up market_price once, for the pick too (engine.ts).
  usd: {
    keys: [sql`market_price`],
    missing: "lowest",
    marketPrice: true,
    pick: "usd-low",
  },
  shopprice: { keys: [sql`lowest_shop_price`], lookup: LOWEST_SHOP_PRICE },
};

export interface ResultOrder {
  by: SQL;
  columns: SQL;
  join: SQL;
  marketPrice: boolean;
  pick: string | undefined;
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
  // order:name's keys are name order already.
  const byName = order === "name" ? [] : NAME;
  const by = sql.join(
    [...keys, ...byName, sql`card`, sql`NOT in_stock`, defaultPickOrder, sql`scryfall_id`],
    sql`, `,
  );
  const { lookup } = spec;
  return {
    by,
    columns: lookup ? sql`results.*, ${lookup.column}` : sql`results.*`,
    join: lookup?.join ?? sql``,
    marketPrice: spec.marketPrice ?? false,
    pick: spec.pick,
    printingColumns: sql.join(
      [...NAME_COLUMNS, ...(spec.printing ? [spec.printing] : [])],
      sql`, `,
    ),
  };
}
