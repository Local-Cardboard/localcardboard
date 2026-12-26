import { sql } from "drizzle-orm";
import type {
  CardResponse,
  PrintingListing,
  PrintingShop,
  PrintingSummary,
  Ruling,
  StockCoverage,
} from "@/lib/contract";
import { openAt, type StoredSchedule } from "@/lib/schedule";
import { cardDetails, pricedPrintingJson, type PricedPrinting } from "./card-details";
import { offerMatches, readOffer, type MatchRow, type OfferSelection } from "./card-offer";
import type { Area } from "./geography";
import { goPath } from "./go-endpoint";
import type { OfferPlans } from "./offer-plans";
import type { Db } from "./query";
import { cardPrinting, cardRulings, shop } from "./schema";
import { defaultPickColumns, defaultPickOrderAt } from "./search/representative";
import { setSymbolPath } from "./set-symbols";
import { countedShops, readFoundShop } from "./shops";
import { cardKey, isCardImage, isOfCard, isShown, isShownImage } from "./shown-printings";
import {
  cardStockRows,
  hasCountedStock,
  printingListingsByPrinting,
  printingShopCount,
  stockedPrintings,
  stockArrivals,
  stockCoverage,
  type CardStockRow,
} from "./stock";

export type CardSubject = { cardKey: string; printingId?: string } | { printingId: string };
export type PrintingListingsOption = "all" | "none";

interface PageOptions {
  area?: Area;
  offer?: OfferSelection & { plans: OfferPlans };
  cursor: string | null;
  pageSize: number;
  printingListings?: PrintingListingsOption;
  now: Date;
}

interface PageRow {
  schedules: ({ slug: string } & Pick<StoredSchedule, "timeZone" | "hours">)[];
  arrivals: string;
  lines: CardStockRow[];
  matches: MatchRow[];
  card_key: string;
  name: string;
  selected: PricedPrinting | null;
  set_symbol: string | null;
  rulings: Ruling[] | null;
  has_more: boolean;
  printings: SummaryRow[];
}

type ListingRow = Omit<PrintingListing, "madeUp"> & { madeUp: boolean };
type SummaryRow = Omit<PrintingSummary, "shopCount" | "listings"> &
  ({ listings: ListingRow[]; shopCount?: undefined } | { shopCount: number; listings?: undefined });

function summaryOf({ thumbnail, listings, shopCount, ...printing }: SummaryRow): PrintingSummary {
  return {
    ...printing,
    thumbnail: isCardImage(thumbnail) ? thumbnail : null,
    shopCount: shopCount ?? new Set(listings.map((listing) => listing.shop)).size,
    listings: (listings ?? []).map(({ madeUp, ...listing }) => ({
      ...listing,
      ...(madeUp && { madeUp }),
    })),
  };
}

function coverageOf({ schedules, arrivals }: PageRow): StockCoverage {
  const countedShops = schedules.length;
  const shopsWithArrivals = stockArrivals
    .mark(arrivals, schedules)
    .filter((s) => !s.noStockYet).length;
  return stockCoverage(countedShops, shopsWithArrivals);
}

function shopsWithCopies({ schedules, lines }: PageRow, now: Date): PrintingShop[] {
  const hoursBySlug = new Map(schedules.map((schedule) => [schedule.slug, schedule]));
  const shops = new Map<string, PrintingShop>();
  for (const line of lines) {
    const { slug } = line.shop;
    let group = shops.get(slug);
    if (!group) {
      const { timeZone, hours } = hoursBySlug.get(slug)!;
      group = {
        ...readFoundShop(line.shop),
        openNow: openAt({ timeZone, hours: hours ?? undefined }, now),
        goPath: goPath(slug, "card", line.scryfallId),
        lines: [],
      };
      shops.set(slug, group);
    }
    group.lines.push({
      finish: line.finish,
      condition: line.condition,
      language: line.lang,
      inStock: true,
      quantity: line.quantity,
      shopPrice: line.shopPrice,
      lastUpdated: line.lastUpdated,
      ...(line.madeUp && { madeUp: true as const }),
    });
  }
  return [...shops.values()];
}

export const NOT_FOUND = {
  ok: false,
  refusal: "not-found",
  message: "No shown card or printing has this ID. Refresh the search or suggestion it came from.",
} as const;

export async function readCardPage(
  db: Db,
  subject: CardSubject,
  { area, cursor, pageSize, printingListings = "all", now, offer }: PageOptions,
): Promise<CardResponse> {
  const key =
    "cardKey" in subject
      ? subject.cardKey
      : sql`(
        SELECT ${cardKey} FROM ${cardPrinting}
        WHERE ${cardPrinting.scryfallId} = ${subject.printingId}::uuid AND ${isShown}
      )`;
  const listed = sql`listed`;
  const chosenId = sql`(SELECT scryfall_id FROM chosen)`;
  const chosenCte =
    subject.printingId === undefined
      ? sql`SELECT scryfall_id FROM first`
      : sql`SELECT (SELECT scryfall_id FROM candidates
          WHERE scryfall_id = ${subject.printingId}::uuid) AS scryfall_id`;
  const stock = cardStockRows(sql`${cardPrinting.scryfallId} = ${chosenId}`, listed);
  const matches = offer ? sql`${offerMatches(offer, key, chosenId)} AS matches,` : sql``;
  // A printing a counted shop has comes first, as search picks its picture (representative.ts).
  // A plain search leaves extras out, so its picture can differ.
  // Without a cursor, sort candidates once and stop checking stock as soon as the page is full,
  // avoiding full-catalog stock probes on high-printing cards (e.g. 881-printing Forest).
  const pagingCtes =
    cursor === null
      ? sql`ordered AS MATERIALIZED (
        SELECT scryfall_id, card_key, name,
          row_number() OVER (ORDER BY ${defaultPickOrderAt(now)}, scryfall_id) AS default_pos
        FROM candidates
      ), stocked_top AS MATERIALIZED (
        SELECT scryfall_id, card_key, name, default_pos
        FROM ordered
        WHERE EXISTS (SELECT FROM listed)
          AND ${hasCountedStock(sql`ordered.scryfall_id`, listed)}
        LIMIT ${pageSize}
      ), page_rows AS MATERIALIZED (
        SELECT scryfall_id, card_key, name, 1 AS grp, default_pos AS ord FROM stocked_top
        UNION ALL
        SELECT scryfall_id, card_key, name, 2 AS grp, default_pos AS ord FROM ordered
        WHERE scryfall_id NOT IN (SELECT scryfall_id FROM stocked_top)
        LIMIT ${pageSize}
      ), first AS MATERIALIZED (
        SELECT card_key, name, scryfall_id FROM page_rows ORDER BY grp, ord LIMIT 1
      )`
      : sql`stocked AS (${stockedPrintings(sql`SELECT scryfall_id FROM candidates`, listed)}),
      ranked AS MATERIALIZED (
        SELECT scryfall_id, card_key, name,
          row_number() OVER (ORDER BY
            scryfall_id NOT IN (SELECT scryfall_id FROM stocked),
            ${defaultPickOrderAt(now)}, scryfall_id) AS position
        FROM candidates
      ), page_plus AS MATERIALIZED (
        SELECT position, scryfall_id FROM ranked
        WHERE position > (SELECT position FROM ranked WHERE scryfall_id = ${cursor}::uuid)
        ORDER BY position LIMIT ${pageSize + 1}
      ), page_rows AS MATERIALIZED (
        SELECT scryfall_id, 1 AS grp, position AS ord FROM page_plus
        ORDER BY position LIMIT ${pageSize}
      ), first AS MATERIALIZED (
        SELECT card_key, name, scryfall_id FROM ranked WHERE position = 1
      )`;
  const hasMore =
    cursor === null
      ? sql`(SELECT count(*) > ${pageSize} FROM (SELECT FROM candidates LIMIT ${pageSize + 1}) _)`
      : sql`(SELECT count(*) > ${pageSize} FROM page_plus)`;
  // Both paths fill page_rows, so one choice here covers them. Without listings, count each
  // printing's shops and skip reading the page's listings.
  const withListings = printingListings !== "none";
  const printingStock = withListings
    ? sql`'listings', COALESCE(pl.listings, '[]'::json)`
    : sql`'shopCount', ${printingShopCount(sql`p.scryfall_id`, listed)}`;
  const pageListings = withListings
    ? sql`,
      page_listings AS (${printingListingsByPrinting(sql`SELECT scryfall_id FROM page_rows`, listed)})`
    : sql``;
  const joinListings = withListings ? sql`LEFT JOIN page_listings pl USING (scryfall_id)` : sql``;
  const cardPage = sql`
      WITH candidates AS MATERIALIZED (
        SELECT ${cardKey} AS card_key, ${cardPrinting.name} AS name,
          ${cardPrinting.scryfallId} AS scryfall_id, ${defaultPickColumns}
        FROM ${cardPrinting} WHERE ${isShown} AND ${isOfCard(key)}
      ), listed AS MATERIALIZED ${countedShops({ area })},
      ${pagingCtes},
      chosen AS MATERIALIZED (${chosenCte})${pageListings}
      SELECT first.card_key, first.name, ${pricedPrintingJson(chosenId)} AS selected,
        ${setSymbolPath(sql`(SELECT ${cardPrinting.setId} FROM ${cardPrinting}
          WHERE ${cardPrinting.scryfallId} = ${chosenId})`)} AS set_symbol,
        (SELECT ${cardRulings.rulings} FROM ${cardRulings}
          WHERE ${cardRulings.oracleId} = first.card_key) AS rulings,
        ${matches}
        ${stockArrivals.json} AS arrivals,
        (SELECT COALESCE(json_agg(json_build_object(
          'slug', listed.slug, 'timeZone', ${shop.timeZone}, 'hours', ${shop.hours}
        )), '[]'::json) FROM listed JOIN ${shop} ON ${shop.id} = listed.id) AS schedules,
        (SELECT COALESCE(json_agg(copies), '[]'::json) FROM (${stock}) copies) AS lines,
        ${hasMore} AS has_more,
        (SELECT COALESCE(json_agg(json_build_object(
          ${printingStock},
          'scryfallId', p.scryfall_id, 'setCode', p.set_code, 'setName', p.data->>'set_name',
          'setSymbol', ${setSymbolPath(sql`p.set_id`)},
          'collectorNumber', p.collector_number,
          'releasedAt', p.released_at, 'language', p.lang,
          'thumbnail', COALESCE(p.data #>> '{image_uris,thumb}', p.data #>> '{card_faces,0,image_uris,thumb}')
        ) ORDER BY page_rows.grp, page_rows.ord), '[]'::json)
        FROM page_rows JOIN ${cardPrinting} p USING (scryfall_id)
        ${joinListings}) AS printings
      FROM first
    `;
  const query = db
    .select({ page: sql<PageRow>`row_to_json(card_page)` })
    .from(sql`(${cardPage}) AS card_page`);
  const reusable = !offer || offer.plans.reuse(query.toSQL().sql);
  const [row] = await (reusable ? query.prepare() : query).execute();
  if (!row) return NOT_FOUND;
  const { page: found } = row;
  const { printings } = found;
  if (!printings.length) {
    return {
      ok: false,
      refusal: "invalid-cursor",
      message: "This cursor no longer points into the card's printings. Start again without it.",
    };
  }
  const page = {
    coverage: coverageOf(found),
    printings: printings.map(summaryOf),
    nextCursor: found.has_more ? printings.at(-1)!.scryfallId : null,
  };
  if (!found.selected) {
    return {
      ok: false,
      refusal: "printing-unavailable",
      message: `That printing is not one of ${found.name}'s shown printings. Choose another.`,
      cardKey: found.card_key,
      name: found.name,
      requestedPrintingId: subject.printingId!,
      ...page,
    };
  }
  const details = cardDetails(found.selected, found.selected.market_prices, isShownImage);
  return {
    ok: true,
    ...details,
    printing: { ...details.printing, setSymbol: found.set_symbol },
    rulings: found.rulings ?? [],
    ...page,
    shops: shopsWithCopies(found, now),
    ...(offer && { offer: readOffer(offer, found.matches) }),
  };
}
