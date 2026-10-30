// Tries a search on the database DATABASE_URL names, until there's a search page
// (decision 61), and prints the cards with their shops, the counts and anything
// search ignored.
//
//   npm run search -- '!"Lightning Bolt" or shock'
//   npm run search -- --page 2 bolt
//   npm run search -- --place 36.154,-95.9928 --miles 10 'bolt include:unstocked'
//
// Quote the search so the shell passes it as it is; separate words are joined with
// spaces. --page picks a page of results, from 1. --place (latitude,longitude) and
// --miles set a search area, and go together (decision 74). A refused search exits
// with 1. The development database has stock only after `npm run dev-stock`.
import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import type { Area } from "@/db/geography";
import { search, type SearchCard, type SearchResult } from "./engine";

function describe(result: SearchResult): string[] {
  const lines: string[] = [];
  if (result.ok) {
    const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
    const cards = result.total === 1 ? "card" : "cards";
    lines.push(`${result.total} ${cards}, page ${result.page} of ${pages}`);
    if (result.leftOut > 0) {
      lines.push(`${result.leftOut} more no shop has; add include:unstocked to see them`);
    }
    const width = Math.max(0, ...result.cards.map((card) => card.name.length));
    for (const card of result.cards) {
      const { name, printing } = card;
      const shown = `${printing.setCode} ${printing.collectorNumber}`;
      lines.push(
        `  ${name.padEnd(width)}  ${shown.padEnd(12)} ${printing.releasedAt}  ${describeShops(card)}`,
      );
    }
  } else {
    lines.push(`Refused: ${result.message}`);
  }
  if (result.warnings.length > 0) lines.push("Ignored:");
  for (const { text, reason } of result.warnings) lines.push(`  ${text}: ${reason}`);
  return lines;
}

function describeShops({ inStock, shops }: SearchCard): string {
  if (!inStock) return "not in stock";
  return shops
    .map(({ slug, distanceMiles, lowestShopPrice }) => {
      const shopPrice = lowestShopPrice === null ? "" : ` $${lowestShopPrice}`;
      const distance = distanceMiles === undefined ? "" : ` ${distanceMiles.toFixed(1)} mi`;
      return `${slug}${shopPrice}${distance}`;
    })
    .join(", ");
}

function readArea(place: string | undefined, miles: string | undefined): Area | undefined {
  if (place === undefined && miles === undefined) return undefined;
  const [lat, lng, ...rest] = (place ?? "").split(",").map(Number);
  if (lat === undefined || lng === undefined || rest.length > 0 || [lat, lng].some(Number.isNaN)) {
    throw new Error("--place takes latitude,longitude, such as 36.154,-95.9928");
  }
  if (miles === undefined) throw new Error("--place needs --miles");
  return { place: { lat, lng }, miles: Number(miles) };
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    page: { type: "string", default: "1" },
    place: { type: "string" },
    miles: { type: "string" },
  },
});

try {
  const area = readArea(values.place, values.miles);
  const db = getDb();
  try {
    const result = await search(db, {
      text: positionals.join(" "),
      area,
      page: Number(values.page),
    });
    console.log(describe(result).join("\n"));
    if (!result.ok) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
} catch (error) {
  console.error(`search: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
