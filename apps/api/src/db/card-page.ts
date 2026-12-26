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
import { defaultPickOrderAt, representativeColumns } from "./search/representative";
import { setSymbolPath } from "./set-symbols";
import { countedShops, readFoundShop } from "./shops";
import { cardKey, isCardImage, isOfCard, isShown, isShownImage } from "./shown-printings";
import {
  cardStockRows,
  printingListingsJson,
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
  const after =
    cursor === null
      ? sql`0`
      : sql`(
        SELECT position FROM ranked WHERE scryfall_id = ${cursor}::uuid
      )`;
  const selected =
    subject.printingId === undefined
      ? sql`first.scryfall_id`
      : sql`(
        SELECT scryfall_id FROM ranked WHERE scryfall_id = ${subject.printingId}::uuid
      )`;
  const listed = sql`listed`;
  const stock = cardStockRows(sql`${cardPrinting.scryfallId} = ${selected}`, listed);
  const matches = offer ? sql`${offerMatches(offer, key, selected)} AS matches,` : sql``;
  const printingStock =
    printingListings === "none"
      ? sql`'shopCount', ${printingShopCount(sql`p.scryfall_id`, listed)}`
      : sql`'listings', ${printingListingsJson(sql`p.scryfall_id`, listed)}`;
  const cardPage = sql`
      WITH candidates AS (
        SELECT ${cardKey} AS card_key, ${cardPrinting.name} AS name,
          ${cardPrinting.scryfallId} AS scryfall_id, ${representativeColumns}
        FROM ${cardPrinting} WHERE ${isShown} AND ${isOfCard(key)}
      ), listed AS ${countedShops({ area })},
      stocked AS (${stockedPrintings(sql`SELECT scryfall_id FROM candidates`, listed, area)}),
      -- A printing a counted shop has comes first, as search picks its picture
      -- (representative.ts). A plain search leaves extras out, so its picture can differ.
      ranked AS (
        SELECT scryfall_id, card_key, name,
          row_number() OVER (ORDER BY
            scryfall_id NOT IN (SELECT scryfall_id FROM stocked),
            ${defaultPickOrderAt(now)}, scryfall_id) AS position
        FROM candidates
      ), page AS (
        SELECT position, scryfall_id FROM ranked
        WHERE position > ${after} ORDER BY position LIMIT ${pageSize + 1}
      )
      SELECT first.card_key, first.name, ${pricedPrintingJson(selected)} AS selected,
        ${setSymbolPath(sql`(SELECT ${cardPrinting.setId} FROM ${cardPrinting}
          WHERE ${cardPrinting.scryfallId} = ${selected})`)} AS set_symbol,
        (SELECT ${cardRulings.rulings} FROM ${cardRulings}
          WHERE ${cardRulings.oracleId} = first.card_key) AS rulings,
        ${matches}
        ${stockArrivals.json} AS arrivals,
        (SELECT COALESCE(json_agg(json_build_object(
          'slug', listed.slug, 'timeZone', ${shop.timeZone}, 'hours', ${shop.hours}
        )), '[]'::json) FROM listed JOIN ${shop} ON ${shop.id} = listed.id) AS schedules,
        (SELECT COALESCE(json_agg(copies), '[]'::json) FROM (${stock}) copies) AS lines,
        (SELECT COALESCE(json_agg(json_build_object(
          ${printingStock},
          'scryfallId', p.scryfall_id, 'setCode', p.set_code, 'setName', p.data->>'set_name',
          'setSymbol', ${setSymbolPath(sql`p.set_id`)},
          'collectorNumber', p.collector_number,
          'releasedAt', p.released_at, 'language', p.lang,
          'thumbnail', COALESCE(p.data #>> '{image_uris,thumb}', p.data #>> '{card_faces,0,image_uris,thumb}')
        ) ORDER BY page.position), '[]'::json)
        FROM page JOIN ${cardPrinting} p USING (scryfall_id)) AS printings
      FROM ranked first WHERE first.position = 1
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
  const more = printings.length > pageSize;
  if (more) printings.pop();
  const page = {
    coverage: coverageOf(found),
    printings: printings.map(summaryOf),
    nextCursor: more ? printings.at(-1)!.scryfallId : null,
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
