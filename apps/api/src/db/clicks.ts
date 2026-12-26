import { sql, type SQL } from "drizzle-orm";
import { rows, type Db } from "./query";
import { cardPrinting, clickPages, shop, shopClick, type ClickPage } from "./schema";

export interface ShopClick {
  slug: string;
  page?: string;
  scryfallId?: string;
}

const SCRYFALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isClickPage = (page: string | undefined): page is ClickPage =>
  clickPages.includes(page as ClickPage);

function storedPrintingOrNull(scryfallId: string | undefined): SQL {
  if (scryfallId === undefined || !SCRYFALL_ID.test(scryfallId)) return sql`NULL::uuid`;
  return sql`(SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting}
    WHERE ${cardPrinting.scryfallId} = ${scryfallId})`;
}

/** @internal Whether it stored the click. A shop that is not on the list gets none. */
export async function recordShopClick(
  db: Db,
  { slug, page, scryfallId }: ShopClick,
): Promise<boolean> {
  const stored = await rows(
    db,
    sql`INSERT INTO ${shopClick} (shop_id, scryfall_id, page)
    SELECT ${shop.id}, ${storedPrintingOrNull(scryfallId)}, ${isClickPage(page) ? page : null}
    FROM ${shop}
    WHERE ${shop.listed} AND ${shop.slug} = ${slug}
    RETURNING 1`,
  );
  return stored.length > 0;
}

// Looks up a listed shop's website and stores its click in a single statement.
// Returns undefined when the shop is unknown or unlisted.
export async function recordShopClickWithWebsite(
  db: Db,
  { slug, page, scryfallId }: ShopClick,
): Promise<{ website: string; stored: boolean } | undefined> {
  const [found] = await rows<{ website: string; stored?: boolean }>(
    db,
    sql`WITH listed AS (
      SELECT ${shop.id} AS id, ${shop.website} AS website
      FROM ${shop}
      WHERE ${shop.listed} AND ${shop.slug} = ${slug}
    ), inserted AS (
      INSERT INTO ${shopClick} (shop_id, scryfall_id, page)
      SELECT listed.id, ${storedPrintingOrNull(scryfallId)}, ${isClickPage(page) ? page : null}
      FROM listed
      RETURNING 1
    )
    SELECT listed.website AS website, EXISTS (SELECT 1 FROM inserted) AS stored
    FROM listed`,
  );
  if (!found) return undefined;
  return { website: found.website, stored: found.stored !== false };
}
