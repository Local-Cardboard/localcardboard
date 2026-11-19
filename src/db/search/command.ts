// Tries a search on the database DATABASE_URL names, until there is a search screen
// (decision 61), and prints the cards with their shops, the counts, any "did you mean"
// name, anything search ignored, and any shop: that matches nothing.
//
//   npm run search -- '!"Lightning Bolt" or shock'
//   npm run search -- --page 2 bolt
//   npm run search -- --place 36.154,-95.9928 --miles 10 'bolt include:unstocked'
//   npm run search -- --each 'is:bear' '-is:bear' 'not:vanilla'
//   npm run search -- --every-word
//   npm run search -- --hide 963f4924-4857-4831-9fd5-1f44f8f6e3fd 'art:squirrel'
//
// Quote the search so the shell passes it as it is; separate words are joined with
// spaces. A search may start with a minus. --page picks a page of results, from 1.
// --place (latitude,longitude) and --miles set a search area, and go together
// (decision 74). --each runs each quoted search on its own and prints one line for
// each: its time, its count or refusal, how many terms it ignored, and how many match
// nothing. Pass several searches to one --each call instead of looping over the
// command. --every-word runs every built value of a listed word alone (is:default,
// f:commander, …), and each built option value on `game:paper include:unstocked`
// (unique:art, order:cmc, …): about 280 searches, two and a half minutes, on the full
// card database, and marks each that is refused for taking too long or comes near the
// 5-second limit; run it when a change touches what every search runs (the engine,
// extras, stock, display options). It also names each card on a land list
// (data/land-lists.json) that matches no card, a typo or a renamed card, which the
// test cards are too few to catch. A refused search, or with --every-word a slow one
// or a land list name matching no card, exits with 1. --hide, once for each tag ID,
// hides those tags instead of data/hidden-tags.json's, to try a tag hidden before
// listing it there (decision 63).
// The development database has stock only after `npm run dev-stock`.
import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import type { Area } from "@/db/geography";
import { commandArgs } from "@/lib/command-args";
import { everyBuiltListedValue } from "@/lib/search/words";
import {
  isKeptWarning,
  search,
  TIME_LIMIT_MS,
  type SearchCard,
  type SearchResult,
  type SearchWarning,
} from "./engine";
import { landNamesMatchingNoCard } from "./land-lists";
import { errorMessage } from "@/lib/error-message";

// A search past this share of the time limit is marked slow: a little more load on
// the server would stop it.
const SLOW_MS = TIME_LIMIT_MS * 0.6;

function describe(result: SearchResult): string[] {
  const lines: string[] = [];
  if (result.ok) {
    const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
    const cards = result.total === 1 ? "card" : "cards";
    lines.push(`${result.total} ${cards}, page ${result.page} of ${pages}`);
    if (result.leftOut > 0) {
      lines.push(`${result.leftOut} more no shop has; add include:unstocked to see them`);
    }
    if (result.didYouMean) {
      const { name, search } = result.didYouMean;
      lines.push(`Did you mean ${name}? Search: ${search}`);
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
  const [kept, ignored] = keptAndIgnored(result.warnings);
  for (const [heading, warnings] of [
    ["Ignored:", ignored],
    ["Matches nothing:", kept],
  ] as const) {
    if (warnings.length > 0) lines.push(heading);
    for (const { text, reason } of warnings) lines.push(`  ${text}: ${reason}`);
  }
  return lines;
}

// The warnings about terms search kept, and those about what it left out.
function keptAndIgnored(warnings: SearchWarning[]): [SearchWarning[], SearchWarning[]] {
  return [warnings.filter(isKeptWarning), warnings.filter((warning) => !isKeptWarning(warning))];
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

// Whether a search took long enough that a little more load on the server would stop it.
function isSlow(result: SearchResult, ms: number): boolean {
  return ms >= SLOW_MS || (!result.ok && result.refusal === "timed-out");
}

// One line for a search run with --each: its time, its count or refusal, and how
// many terms it ignored.
function describeBriefly(text: string, result: SearchResult, ms: number): string {
  const seconds = `${(ms / 1000).toFixed(2)} s`;
  const suggestion =
    result.ok && result.didYouMean
      ? ` (did you mean ${result.didYouMean.name}? ${result.didYouMean.search})`
      : "";
  const answer = result.ok
    ? `${result.total} ${result.total === 1 ? "card" : "cards"}${suggestion}`
    : `refused (${result.refusal})`;
  const [kept, ignored] = keptAndIgnored(result.warnings);
  const notes = [
    ignored.length > 0 ? `, ${ignored.length} ignored` : "",
    kept.length > 0 ? `, ${kept.length} matching nothing` : "",
  ].join("");
  return `${isSlow(result, ms) ? "SLOW " : "     "}${seconds.padStart(7)}  ${answer}${notes}  ${text}`;
}

const { values, positionals } = parseArgs({
  args: commandArgs(),
  allowPositionals: true,
  options: {
    page: { type: "string", default: "1" },
    place: { type: "string" },
    miles: { type: "string" },
    each: { type: "boolean", default: false },
    "every-word": { type: "boolean", default: false },
    hide: { type: "string", multiple: true },
  },
});
const texts = positionals.map((text) => text.trim());
const hiddenTags = values.hide;

try {
  const area = readArea(values.place, values.miles);
  const page = Number(values.page);
  const db = getDb();
  try {
    if (values.each || values["every-word"]) {
      const searches = values["every-word"] ? everyBuiltListedValue() : texts;
      let slow = 0;
      let refused = 0;
      for (const text of searches) {
        const started = performance.now();
        const result = await search(db, { text, area, page, hiddenTags });
        const ms = performance.now() - started;
        console.log(describeBriefly(text, result, ms));
        if (isSlow(result, ms)) slow += 1;
        if (!result.ok) refused += 1;
      }
      let unmatched = 0;
      if (values["every-word"]) {
        console.log(`${searches.length} searches: ${slow} slow, ${refused} refused`);
        const missing = await landNamesMatchingNoCard(db);
        for (const { nickname, name } of missing) {
          console.log(`is:${nickname} lists "${name}", which matches no card`);
        }
        unmatched = missing.length;
        console.log(`land lists: ${unmatched} names matching no card`);
      }
      if (refused > 0 || (values["every-word"] && slow + unmatched > 0)) process.exitCode = 1;
    } else {
      const result = await search(db, { text: texts.join(" "), area, page, hiddenTags });
      console.log(describe(result).join("\n"));
      if (!result.ok) process.exitCode = 1;
    }
  } finally {
    await db.$client.end();
  }
} catch (error) {
  console.error(`search: ${errorMessage(error)}`);
  process.exit(1);
}
