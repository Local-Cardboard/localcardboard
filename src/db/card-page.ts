import { sql } from "drizzle-orm";
import type {
  CardResponse,
  OfferMatch,
  PrintingShop,
  PrintingSummary,
  StockCoverage,
} from "@/lib/cards";
import { openAt, type StoredSchedule } from "@/lib/schedule";
import { cardDetails, pricedPrintingJson, type PricedPrinting } from "./card-details";
import { offerMatches, readOffer, type OfferSelection } from "./card-offer";
import type { Area } from "./geography";
import { goPath } from "./go-endpoint";
import type { Db } from "./query";
import { cardPrinting, shop } from "./schema";
import { defaultPickOrderAt, representativeColumns } from "./search/representative";
import { countedShops, readFoundShop } from "./shops";
import { cardKey, isOfCard, isShown } from "./shown-printings";
import { cardStockRows, stockedShopCount, stockArrivals, type CardStockRow } from "./stock";

export type CardSubject = { cardKey: string; printingId?: string } | { printingId: string };

interface PageOptions {
  area?: Area;
  offer?: OfferSelection;
  cursor: string | null;
  pageSize: number;
  now: Date;
}

interface PageRow {
  schedules: ({ slug: string } & Pick<StoredSchedule, "timeZone" | "hours">)[];
  arrivals: string;
  lines: CardStockRow[];
  matches: OfferMatch[];
  card_key: string;
  name: string;
  selected: PricedPrinting | null;
  printings: PrintingSummary[];
}

function coverageOf({ schedules, arrivals }: PageRow): StockCoverage {
  const countedShops = schedules.length;
  const shopsWithArrivals = stockArrivals
    .mark(arrivals, schedules)
    .filter((s) => !s.noStockYet).length;
  let status: StockCoverage["status"] = "all-reported";
  if (!countedShops) status = "no-shops";
  else if (!shopsWithArrivals) status = "unknown";
  else if (shopsWithArrivals < countedShops) status = "partial";
  return { status, countedShops, shopsWithArrivals };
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
        goPath: goPath(slug),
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
    });
  }
  return [...shops.values()];
}

function isCardImage(url: string | null): boolean {
  return url !== null && url.startsWith("https://cards.scryfall.io/");
}

const MAX_OFFER_PLANS = 12;
const MAX_OFFER_SQL_BYTES = 24 * 1024;
const offerPlans = new Set<string>();
let lastUnprepared: string | undefined;

function reuseOfferPlan(statement: string): boolean {
  if (offerPlans.has(statement)) return true;
  if (offerPlans.size >= MAX_OFFER_PLANS || Buffer.byteLength(statement) > MAX_OFFER_SQL_BYTES) {
    return false;
  }
  if (lastUnprepared !== statement) {
    lastUnprepared = statement;
    return false;
  }
  offerPlans.add(statement);
  return true;
}

export async function readCardPage(
  db: Db,
  subject: CardSubject,
  { area, cursor, pageSize, now, offer }: PageOptions,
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
  const cardPage = sql`
      WITH candidates AS (
        SELECT ${cardKey} AS card_key, ${cardPrinting.name} AS name,
          ${cardPrinting.scryfallId} AS scryfall_id, ${representativeColumns}
        FROM ${cardPrinting} WHERE ${isShown} AND ${isOfCard(key)}
      ), ranked AS (
        SELECT scryfall_id, card_key, name,
          row_number() OVER (ORDER BY ${defaultPickOrderAt(now)}, scryfall_id) AS position
        FROM candidates
      ), page AS (
        SELECT position, scryfall_id FROM ranked
        WHERE position > ${after} ORDER BY position LIMIT ${pageSize + 1}
      ), listed AS ${countedShops({ area })}
      SELECT first.card_key, first.name, ${pricedPrintingJson(selected)} AS selected,
        ${matches}
        ${stockArrivals.json} AS arrivals,
        (SELECT COALESCE(json_agg(json_build_object(
          'slug', listed.slug, 'timeZone', ${shop.timeZone}, 'hours', ${shop.hours}
        )), '[]'::json) FROM listed JOIN ${shop} ON ${shop.id} = listed.id) AS schedules,
        (SELECT COALESCE(json_agg(copies), '[]'::json) FROM (${stock}) copies) AS lines,
        (SELECT COALESCE(json_agg(json_build_object(
          'shopCount', ${stockedShopCount(sql`p.scryfall_id`, listed)},
          'scryfallId', p.scryfall_id, 'setCode', p.set_code, 'collectorNumber', p.collector_number,
          'releasedAt', p.released_at, 'language', p.lang,
          'thumbnail', COALESCE(p.data #>> '{image_uris,thumb}', p.data #>> '{card_faces,0,image_uris,thumb}')
        ) ORDER BY page.position), '[]'::json)
        FROM page JOIN ${cardPrinting} p USING (scryfall_id)) AS printings
      FROM ranked first WHERE first.position = 1
    `;
  const query = db
    .select({ page: sql<PageRow>`row_to_json(card_page)` })
    .from(sql`(${cardPage}) AS card_page`);
  const reusable = !offer || reuseOfferPlan(query.toSQL().sql);
  const [row] = await (reusable ? query.prepare() : query).execute();
  if (!row) return { ok: false, refusal: "not-found" };
  const { page: found } = row;
  const { printings } = found;
  if (!printings.length) return { ok: false, refusal: "invalid-cursor" };
  const more = printings.length > pageSize;
  if (more) printings.pop();
  for (const summary of printings) {
    if (!isCardImage(summary.thumbnail)) summary.thumbnail = null;
  }
  const page = {
    coverage: coverageOf(found),
    printings,
    nextCursor: more ? printings.at(-1)!.scryfallId : null,
  };
  if (!found.selected) {
    return {
      ok: false,
      refusal: "printing-unavailable",
      cardKey: found.card_key,
      name: found.name,
      requestedPrintingId: subject.printingId!,
      ...page,
    };
  }
  const details = cardDetails(found.selected, found.selected.market_prices);
  details.printing.images = details.printing.images.filter(({ urls }) =>
    Object.values(urls).every(isCardImage),
  );
  return {
    ok: true,
    ...details,
    ...page,
    shops: shopsWithCopies(found, now),
    ...(offer && { offer: readOffer(offer, found.matches) }),
  };
}
