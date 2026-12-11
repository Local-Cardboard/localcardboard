import { sql, type SQL } from "drizzle-orm";
import { rows, type Db } from "./query";
import { cardPrinting, clickPages, shopClick, type ClickPage } from "./schema";
import { countedShops } from "./shops";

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

// Whether it stored the click. A shop that is not on the list gets none.
export async function recordShopClick(
  db: Db,
  { slug, page, scryfallId }: ShopClick,
): Promise<boolean> {
  const stored = await rows(
    db,
    sql`INSERT INTO ${shopClick} (shop_id, scryfall_id, page)
    SELECT counted.id, ${storedPrintingOrNull(scryfallId)}, ${isClickPage(page) ? page : null}
    FROM ${countedShops()} AS counted
    WHERE counted.slug = ${slug}
    RETURNING 1`,
  );
  return stored.length > 0;
}
