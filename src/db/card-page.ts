import { sql } from "drizzle-orm";
import type { CardResponse, PrintingSummary } from "@/lib/cards";
import { cardDetails, pricedPrintingJson, type PricedPrinting } from "./card-details";
import { rows, type Db } from "./query";
import { cardPrinting } from "./schema";
import { defaultPickOrder, representativeColumns } from "./search/representative";
import { cardKey, isOfCard, isShown } from "./shown-printings";

export type CardSubject = { cardKey: string; printingId?: string } | { printingId: string };

interface PageRow {
  card_key: string;
  name: string;
  selected: PricedPrinting | null;
  printings: PrintingSummary[];
}

function isCardImage(url: string | null): boolean {
  return url !== null && url.startsWith("https://cards.scryfall.io/");
}

export async function readCardPage(
  db: Db,
  subject: CardSubject,
  cursor: string | null,
  pageSize: number,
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
  const [found] = await rows<PageRow>(
    db,
    sql`
      WITH candidates AS (
        SELECT ${cardKey} AS card_key, ${cardPrinting.name} AS name,
          ${cardPrinting.scryfallId} AS scryfall_id, ${representativeColumns}
        FROM ${cardPrinting} WHERE ${isShown} AND ${isOfCard(key)}
      ), ranked AS (
        SELECT scryfall_id, card_key, name,
          row_number() OVER (ORDER BY ${defaultPickOrder}, scryfall_id) AS position
        FROM candidates
      ), page AS (
        SELECT position, scryfall_id FROM ranked
        WHERE position > ${after} ORDER BY position LIMIT ${pageSize + 1}
      )
      SELECT first.card_key, first.name, ${pricedPrintingJson(selected)} AS selected,
        (SELECT COALESCE(json_agg(json_build_object(
          'scryfallId', p.scryfall_id, 'setCode', p.set_code, 'collectorNumber', p.collector_number,
          'releasedAt', p.released_at, 'language', p.lang,
          'thumbnail', COALESCE(p.data #>> '{image_uris,thumb}', p.data #>> '{card_faces,0,image_uris,thumb}')
        ) ORDER BY page.position), '[]'::json)
        FROM page JOIN ${cardPrinting} p USING (scryfall_id)) AS printings
      FROM ranked first WHERE first.position = 1
    `,
  );
  if (!found) return { ok: false, refusal: "not-found" };
  const { printings } = found;
  if (!printings.length) return { ok: false, refusal: "invalid-cursor" };
  const more = printings.length > pageSize;
  if (more) printings.pop();
  for (const summary of printings) {
    if (!isCardImage(summary.thumbnail)) summary.thumbnail = null;
  }
  const page = { printings, nextCursor: more ? printings.at(-1)!.scryfallId : null };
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
  return { ok: true, ...details, ...page };
}
