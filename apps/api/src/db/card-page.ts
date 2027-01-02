import { sql } from "drizzle-orm";
import type {
  CardPrintingsResponse,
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
import { printingThumbnailSql } from "./image-spec";
import type { OfferPlans } from "./offer-plans";
import type { Db } from "./query";
import { cardPrinting, cardPrintingImage, cardRulings, cardSet, shop } from "./schema";
import { defaultPickColumns, defaultPickOrderAt } from "./search/representative";
import { setSymbolPathForUri } from "./set-symbols";
import { countedShops, readFoundShop } from "./shops";
import { cardKey, isCardImage, isOfCard, isShown, isShownImage } from "./shown-printings";
import {
  cardStockRows,
  hasCountedStock,
  printingListingsByPrinting,
  printingShopCount,
  printingShopCounts,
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
      ? sql`SELECT scryfall_id, set_id FROM first`
      : sql`SELECT c.scryfall_id, c.set_id
          FROM (SELECT 1) AS _
          LEFT JOIN candidates c ON c.scryfall_id = ${subject.printingId}::uuid`;
  const stock = cardStockRows(sql`${cardPrinting.scryfallId} = ${chosenId}`, listed);
  const matches = offer ? sql`${offerMatches(offer, key, chosenId)} AS matches,` : sql``;
  // A printing a counted shop has comes first, as search picks its picture (representative.ts).
  // A plain search leaves extras out, so its picture can differ.
  // Both page 1 and cursor pages sort candidates once by default order and probe stock lazily
  // until the page is full, avoiding full-catalog stock probes on high-printing cards (e.g.
  // 881-printing Forest). Carrying `data` as an in-memory TOAST pointer avoids 48 pkey re-probes
  // without detoasting printings outside the returned page.
  const pageColumns = sql`scryfall_id, set_id, set_code, collector_number, released_at, lang, data`;
  const orderedCte = sql`ordered AS MATERIALIZED (
        SELECT card_key, name, ${pageColumns},
          row_number() OVER (ORDER BY ${defaultPickOrderAt(now)}, scryfall_id) AS default_pos
        FROM candidates
      )`;
  const pagingCtes =
    cursor === null
      ? sql`${orderedCte}, stocked_top AS MATERIALIZED (
        SELECT card_key, name, ${pageColumns}, default_pos
        FROM ordered
        WHERE EXISTS (SELECT FROM listed)
          AND ${hasCountedStock(sql`ordered.scryfall_id`, listed)}
        LIMIT ${pageSize}
      ), page_rows AS MATERIALIZED (
        SELECT card_key, name, ${pageColumns}, 1 AS grp, default_pos AS ord FROM stocked_top
        UNION ALL
        SELECT card_key, name, ${pageColumns}, 2 AS grp, default_pos AS ord FROM ordered
        WHERE scryfall_id NOT IN (SELECT scryfall_id FROM stocked_top)
        LIMIT ${pageSize}
      ), first AS MATERIALIZED (
        SELECT card_key, name, scryfall_id, set_id FROM page_rows ORDER BY grp, ord LIMIT 1
      )`
      : sql`${orderedCte}, cursor_row AS MATERIALIZED (
        SELECT default_pos,
          (EXISTS (SELECT FROM listed)
            AND ${hasCountedStock(sql`ordered.scryfall_id`, listed)}) AS is_stocked
        FROM ordered
        WHERE scryfall_id = ${cursor}::uuid
        LIMIT 1
      ), page_plus AS MATERIALIZED (
        (SELECT ${pageColumns}, 1 AS grp, default_pos AS ord
        FROM ordered
        WHERE EXISTS (SELECT FROM cursor_row WHERE is_stocked)
          AND default_pos > (SELECT default_pos FROM cursor_row)
          AND ${hasCountedStock(sql`ordered.scryfall_id`, listed)}
        LIMIT ${pageSize + 1})
        UNION ALL
        (SELECT ${pageColumns}, 2 AS grp, default_pos AS ord
        FROM ordered
        WHERE EXISTS (SELECT FROM cursor_row)
          AND (
            (SELECT is_stocked FROM cursor_row)
            OR default_pos > (SELECT default_pos FROM cursor_row)
          )
          AND (
            NOT EXISTS (SELECT FROM listed)
            OR NOT ${hasCountedStock(sql`ordered.scryfall_id`, listed)}
          )
        LIMIT ${pageSize + 1})
        LIMIT ${pageSize + 1}
      ), page_rows AS MATERIALIZED (
        SELECT ${pageColumns}, grp, ord FROM page_plus
        ORDER BY grp, ord LIMIT ${pageSize}
      ), first AS MATERIALIZED (
        (SELECT card_key, name, scryfall_id, set_id FROM ordered
         WHERE EXISTS (SELECT FROM listed)
           AND ${hasCountedStock(sql`ordered.scryfall_id`, listed)}
         LIMIT 1)
        UNION ALL
        (SELECT card_key, name, scryfall_id, set_id FROM ordered LIMIT 1)
        LIMIT 1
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
      page_listings AS MATERIALIZED (${printingListingsByPrinting(sql`SELECT scryfall_id FROM page_rows`, listed)})`
    : sql``;
  const joinListings = withListings
    ? sql`LEFT JOIN page_listings pl ON pl.scryfall_id = p.scryfall_id`
    : sql``;
  // Resolve set_symbol once per distinct set_id on the page (plus the chosen printing),
  // avoiding 48+ correlated probes. Printings read image_spec and set_name from
  // card_printing_image (zero-TOAST once backfilled) and fall back to a single
  // jsonb_to_record(p.data) pass only when unbackfilled or NULL, keeping setName
  // consistent with selected even when card_set is renamed independently.
  const pageSetsCte = sql`page_sets AS MATERIALIZED (
        SELECT cs.scryfall_id AS set_id,
          ${setSymbolPathForUri(sql`cs.icon_svg_uri`)} AS set_symbol
        FROM ${cardSet} cs
        WHERE cs.scryfall_id = ANY(ARRAY(
          SELECT set_id FROM page_rows WHERE set_id IS NOT NULL
          UNION
          SELECT set_id FROM chosen WHERE set_id IS NOT NULL
        ))
      )`;
  const cardPage = sql`
      WITH candidates AS MATERIALIZED (
        SELECT ${cardKey} AS card_key, ${cardPrinting.name} AS name,
          ${cardPrinting.scryfallId} AS scryfall_id, ${cardPrinting.setId} AS set_id,
          ${cardPrinting.lang} AS lang, ${cardPrinting.data} AS data, ${defaultPickColumns}
        FROM ${cardPrinting} WHERE ${isShown} AND ${isOfCard(key)}
      ), listed AS MATERIALIZED ${countedShops({ area })},
      ${pagingCtes},
      chosen AS MATERIALIZED (${chosenCte}),
      ${pageSetsCte}${pageListings}
      SELECT first.card_key, first.name, ${pricedPrintingJson(chosenId)} AS selected,
        (SELECT set_symbol FROM page_sets WHERE set_id = (SELECT set_id FROM chosen)) AS set_symbol,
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
          'scryfallId', p.scryfall_id, 'setCode', p.set_code,
          'setName', CASE WHEN pi.scryfall_id IS NOT NULL THEN pi.set_name ELSE d.set_name END,
          'setSymbol', ps.set_symbol,
          'collectorNumber', p.collector_number,
          'releasedAt', p.released_at, 'language', p.lang,
          'thumbnail', ${printingThumbnailSql({
            scryfallId: sql`p.scryfall_id`,
            imageSpec: sql`pi.image_spec`,
            fallback: sql`COALESCE(d.image_uris->>'thumb', d.card_faces->0->'image_uris'->>'thumb')`,
          })}
        ) ORDER BY p.grp, p.ord), '[]'::json)
        FROM page_rows p
        LEFT JOIN ${cardPrintingImage} pi ON pi.scryfall_id = p.scryfall_id
        LEFT JOIN page_sets ps ON ps.set_id = p.set_id
        LEFT JOIN LATERAL jsonb_to_record(
          CASE WHEN pi.scryfall_id IS NULL OR pi.image_spec IS NULL THEN p.data END
        ) AS d(set_name text, image_uris jsonb, card_faces jsonb) ON true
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

interface PrintingsPageOptions {
  area?: Area;
  cursor: string | null;
  pageSize: number;
  printingListings?: PrintingListingsOption;
  now: Date;
}

interface PrintingsPageRow {
  found: boolean;
  has_more: boolean;
  printings: SummaryRow[];
}

export async function readCardPrintings(
  db: Db,
  cardKeyValue: string,
  { area, cursor, pageSize, printingListings = "none", now }: PrintingsPageOptions,
): Promise<CardPrintingsResponse> {
  const listed = sql`listed`;
  const cursorFilter =
    cursor === null
      ? sql``
      : sql`WHERE position > (SELECT position FROM ranked WHERE scryfall_id = ${cursor}::uuid)`;
  const withListings = printingListings !== "none";
  const printingStock = withListings
    ? sql`'listings', COALESCE(pl.listings, '[]'::json)`
    : sql`'shopCount', pr.shop_count`;
  const pageListings = withListings
    ? sql`,
      page_listings AS MATERIALIZED (${printingListingsByPrinting(sql`SELECT scryfall_id FROM page_rows`, listed)})`
    : sql``;
  const joinListings = withListings
    ? sql`LEFT JOIN page_listings pl ON pl.scryfall_id = pr.scryfall_id`
    : sql``;
  // Resolve set_symbol once per distinct set_id on the page using pure-string URI parsing,
  // and read image_spec / set_name from card_printing_image (zero-TOAST once backfilled)
  // with the same single jsonb_to_record fallback as readCardPage for unbackfilled rows.
  const pageSetsCte = sql`page_sets AS MATERIALIZED (
        SELECT cs.scryfall_id AS set_id,
          ${setSymbolPathForUri(sql`cs.icon_svg_uri`)} AS set_symbol
        FROM ${cardSet} cs
        WHERE cs.scryfall_id = ANY(ARRAY(
          SELECT DISTINCT set_id FROM page_rows WHERE set_id IS NOT NULL
        ))
      )`;
  const printingsPage = sql`
      WITH candidates AS MATERIALIZED (
        SELECT ${cardPrinting.scryfallId} AS scryfall_id,
          ${cardPrinting.setId} AS set_id,
          ${cardPrinting.lang} AS lang,
          ${cardPrinting.data} AS data,
          ${defaultPickColumns}
        FROM ${cardPrinting} WHERE ${isShown} AND ${isOfCard(cardKeyValue)}
      ), listed AS MATERIALIZED ${countedShops({ area })},
      stock_counts AS MATERIALIZED (${printingShopCounts(sql`SELECT scryfall_id FROM candidates`, listed)}),
      ranked AS MATERIALIZED (
        SELECT c.scryfall_id, c.set_id, c.set_code, c.collector_number, c.released_at, c.lang, c.data,
          row_number() OVER (ORDER BY
            sc.scryfall_id IS NULL,
            ${defaultPickOrderAt(now)}, c.scryfall_id) AS position,
          COALESCE(sc.shop_count, 0) AS shop_count
        FROM candidates c
        LEFT JOIN stock_counts sc USING (scryfall_id)
      ),
      page_plus AS MATERIALIZED (
        SELECT position, scryfall_id, set_id, set_code, collector_number, released_at, lang, data, shop_count
        FROM ranked
        ${cursorFilter}
        ORDER BY position LIMIT ${pageSize + 1}
      ),
      page_rows AS MATERIALIZED (
        SELECT position, scryfall_id, set_id, set_code, collector_number, released_at, lang, data, shop_count
        FROM page_plus
        ORDER BY position LIMIT ${pageSize}
      ),
      ${pageSetsCte}${pageListings}
      SELECT
        EXISTS (SELECT FROM ranked) AS found,
        (SELECT count(*) > ${pageSize} FROM page_plus) AS has_more,
        (SELECT COALESCE(json_agg(json_build_object(
          ${printingStock},
          'scryfallId', pr.scryfall_id,
          'setCode', pr.set_code,
          'setName', CASE WHEN pi.scryfall_id IS NOT NULL THEN pi.set_name ELSE d.set_name END,
          'setSymbol', ps.set_symbol,
          'collectorNumber', pr.collector_number,
          'releasedAt', pr.released_at,
          'language', pr.lang,
          'thumbnail', ${printingThumbnailSql({
            scryfallId: sql`pr.scryfall_id`,
            imageSpec: sql`pi.image_spec`,
            fallback: sql`COALESCE(d.image_uris->>'thumb', d.card_faces->0->'image_uris'->>'thumb')`,
          })}
        ) ORDER BY pr.position), '[]'::json)
        FROM page_rows pr
        LEFT JOIN ${cardPrintingImage} pi ON pi.scryfall_id = pr.scryfall_id
        LEFT JOIN page_sets ps ON ps.set_id = pr.set_id
        LEFT JOIN LATERAL jsonb_to_record(
          CASE WHEN pi.scryfall_id IS NULL OR pi.image_spec IS NULL THEN pr.data END
        ) AS d(set_name text, image_uris jsonb, card_faces jsonb) ON true
        ${joinListings}) AS printings
    `;
  const query = db
    .select({ page: sql<PrintingsPageRow>`row_to_json(printings_page)` })
    .from(sql`(${printingsPage}) AS printings_page`);
  const [row] = await query.prepare().execute();
  const found = row?.page;
  if (!found?.found) return NOT_FOUND;
  const { printings } = found;
  if (!printings.length) {
    return {
      ok: false,
      refusal: "invalid-cursor",
      message: "This cursor no longer points into the card's printings. Start again without it.",
    };
  }
  return {
    ok: true,
    printings: printings.map(summaryOf),
    nextCursor: found.has_more ? printings.at(-1)!.scryfallId : null,
  };
}
