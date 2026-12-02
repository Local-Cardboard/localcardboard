// Tries a search on the database DATABASE_URL names, until there is a search screen. It prints the cards with their shops, the counts, any "did you mean"
// name, anything search ignored, and any shop: that matches nothing.
//
//   npm run search -- '!"Lightning Bolt" or shock'
//   npm run search -- --page 2 t:creature
//   npm run search -- --place 36.154,-95.9928 --miles 10 'bolt include:unstocked'
//   npm run search -- --each 'is:bear' '-is:bear' 'not:vanilla'
//   npm run search -- --every-word
//   npm run search -- --hide 963f4924-4857-4831-9fd5-1f44f8f6e3fd 'art:squirrel'
//   npm run search -- --page all --ids 't:pest prefer:oldest include:unstocked'
//
// Quote the search so the shell passes it as it is; separate words are joined with
// spaces. A search may start with a minus. --page picks a page of results, from 1 to
// the last; past the last, it exits with 1 and names the last page, except with --each
// or --every-word. --page all prints every page's cards under one count. --ids prints
// each card as its printing's Scryfall ID, set and number, then its name, as
// npm run scryfall:search --ids does, so the two compare line for line
// (docs/agents/search-words.md, "Comparing printings with Scryfall's").
// --place (latitude,longitude) and --miles set a search area, and go together
// (decision 73). --each runs each quoted search on its own and prints one line for
// each: its time, its count or refusal, how many terms it ignored, and how many match
// nothing. Pass several searches to one --each call instead of looping over the
// command. --every-word runs every built value of a listed word alone (is:default,
// f:commander, …), and each built option value on `game:paper include:unstocked`
// (unique:art, order:cmc, …), on the full card database: a few hundred searches and a
// minute or two, the count printed when they finish. It marks each that is refused
// for taking too long or comes near the 5-second limit; run it when a change touches
// what every search runs, the modules that step 6 of
// docs/agents/search-words.md lists. It also names each card on a land list
// (data/land-lists.json) that matches no card, and checks that each shown printing's
// name, face names and flavour name match that printing with an exact-name search.
// A refused search, or with --every-word a slow search or a name that misses, exits
// with 1, as does a flag it doesn't know,
// a --hide that isn't a tag ID or a --place that isn't on the earth. --hide, once for each tag ID,
// hides those tags instead of data/hidden-tags.json's, to try a tag hidden before
// listing it there (decision 57).
// The development database has stock only after `npm run dev-stock`.
import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { commandArgs, readArea } from "@/lib/command-args";
import { tagId } from "@/lib/hidden-tag-file";
import { idLine } from "@/lib/scryfall/search";
import { everyBuiltListedValue } from "@/lib/search/words";
import {
  isKeptWarning,
  search,
  TIME_LIMIT_MS,
  type SearchCard,
  type SearchRequest,
  type SearchResult,
  type SearchWarning,
} from "./engine";
import { checkExactNames } from "./exact-name-check";
import { landNamesMatchingNoCard } from "./land-lists";
import { errorMessage } from "@/lib/error-message";

// A search past this share of the time limit is marked slow: a little more load on
// the server would stop it.
const SLOW_MS = TIME_LIMIT_MS * 0.6;

function lastPage({ total, pageSize }: { total: number; pageSize: number }): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

// Every page's cards, under the first page's count and warnings; a page refused partway
// is the answer instead.
async function everyPage(db: Db, request: SearchRequest): Promise<SearchResult> {
  const first = await search(db, { ...request, page: 1 });
  if (!first.ok) return first;
  const cards = [...first.cards];
  for (let page = 2; page <= lastPage(first); page += 1) {
    const next = await search(db, { ...request, page });
    if (!next.ok) return next;
    cards.push(...next.cards);
  }
  return { ...first, cards };
}

function describe(
  result: SearchResult,
  { allPages, ids }: { allPages: boolean; ids: boolean },
): string[] {
  const lines: string[] = [];
  if (result.ok) {
    const pages = allPages ? "every page" : `page ${result.page} of ${lastPage(result)}`;
    const cards = result.total === 1 ? "card" : "cards";
    lines.push(`${result.total} ${cards}, ${pages}`);
    if (result.leftOut > 0) {
      lines.push(`${result.leftOut} more no shop has; add include:unstocked to see them`);
    }
    if (result.didYouMean) {
      const { name, search } = result.didYouMean;
      lines.push(`Did you mean ${name}? Search: ${search}`);
    }
    const width = Math.max(0, ...result.cards.map((card) => card.name.length));
    for (const card of result.cards) {
      if (ids) {
        lines.push(idLine(card));
        continue;
      }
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

function isSlow(result: SearchResult, ms: number): boolean {
  return ms >= SLOW_MS || (!result.ok && result.refusal === "timed-out");
}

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

// What npm run search reads and writes besides its arguments: the database, which it
// connects to once its flags are read, and the lines it prints.
interface SearchIo {
  withDb<T>(work: (db: Db) => Promise<T>): Promise<T>;
  print(text: string): void;
}

// Runs npm run search on its arguments and gives back its exit code. A wrong flag or
// flag value, or a page past the last, throws.
export async function runSearchCommand(args: string[], { withDb, print }: SearchIo) {
  const { values, positionals } = parseArgs({
    args: commandArgs(args),
    allowPositionals: true,
    options: {
      page: { type: "string", default: "1" },
      place: { type: "string" },
      miles: { type: "string" },
      each: { type: "boolean", default: false },
      "every-word": { type: "boolean", default: false },
      hide: { type: "string", multiple: true },
      ids: { type: "boolean", default: false },
    },
  });
  const allPages = values.page === "all";
  if (!allPages && !/^\d+$/.test(values.page)) {
    throw new Error(`--page takes a page number from 1, or all, not ${values.page}`);
  }
  const texts = positionals.map((text) => text.trim());
  const hiddenTags = values.hide;
  const notTagId = hiddenTags?.find((id) => !tagId.safeParse(id).success);
  if (notTagId !== undefined) throw new Error(`--hide takes a Scryfall tag ID, not ${notTagId}`);
  const area = readArea(values.place, values.miles);
  // --each and --every-word print only counts, the same on every page.
  const page = allPages ? 1 : Number(values.page);
  return withDb(async (db) => {
    if (values.each || values["every-word"]) {
      const searches = values["every-word"] ? everyBuiltListedValue() : texts;
      let slow = 0;
      let refused = 0;
      for (const text of searches) {
        const started = performance.now();
        const result = await search(db, { text, area, page, hiddenTags });
        const ms = performance.now() - started;
        print(describeBriefly(text, result, ms));
        if (isSlow(result, ms)) slow += 1;
        if (!result.ok) refused += 1;
      }
      let unmatched = 0;
      if (values["every-word"]) {
        print(`${searches.length} searches: ${slow} slow, ${refused} refused`);
        const missing = await landNamesMatchingNoCard(db);
        for (const { nickname, name } of missing) {
          print(`is:${nickname} lists "${name}", which matches no card`);
        }
        unmatched = missing.length;
        print(`land lists: ${unmatched} names matching no card`);
        const exact = await checkExactNames(db);
        for (const { id, name } of exact.missed) {
          print(`exact name ${JSON.stringify(name)} does not find printing ${id}`);
        }
        print(
          `exact names: ${exact.names} names, ${exact.checked} name and printing pairs, ${exact.missed.length} missed`,
        );
        unmatched += exact.missed.length;
      }
      return refused > 0 || (values["every-word"] && slow + unmatched > 0) ? 1 : 0;
    }
    const request = { text: texts.join(" "), area, page, hiddenTags };
    const result = allPages ? await everyPage(db, request) : await search(db, request);
    if (result.ok) {
      const last = lastPage(result);
      if (page > last) throw new RangeError(`page ${page} isn't a page; the last is page ${last}`);
    }
    print(describe(result, { allPages, ids: values.ids }).join("\n"));
    return result.ok ? 0 : 1;
  });
}

if (import.meta.main) {
  try {
    process.exitCode = await runSearchCommand(process.argv.slice(2), {
      async withDb(work) {
        const db = getDb();
        try {
          return await work(db);
        } finally {
          await db.$client.end();
        }
      },
      print: (lines) => console.log(lines),
    });
  } catch (error) {
    console.error(`search: ${errorMessage(error)}`);
    process.exit(1);
  }
}
