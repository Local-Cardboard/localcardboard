import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { madeUpShops } from "@/db/stock";
import { commandArgs, readArea } from "@/lib/command-args";
import { tagId } from "@/lib/hidden-tag-file";
import { idLine } from "@/lib/scryfall/search";
import { everyWordSearch } from "@/lib/search/words";
import {
  isKeptWarning,
  lastPage,
  search,
  TIME_LIMIT_MS,
  type SearchCard,
  type SearchRequest,
  type SearchResult,
  type SearchWarning,
} from "./engine";
import { checkExactNames } from "./exact-name-check";
import { landNamesMatchingNoCard } from "./is-words";
import { errorMessage } from "@/lib/error-message";

const SLOW_MS = TIME_LIMIT_MS * 0.6;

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
  { allPages, ids, madeUp }: { allPages: boolean; ids: boolean; madeUp: ReadonlySet<string> },
): string[] {
  const lines: string[] = [];
  if (result.ok) {
    const pages = allPages ? "every page" : `page ${result.page} of ${lastPage(result)}`;
    const cards = result.total === 1 ? "card" : "cards";
    lines.push(`${result.total} ${cards}, ${pages}`);
    const { status, countedShops, shopsWithArrivals } = result.coverage;
    const shops = countedShops === 1 ? "shop has" : "shops have";
    lines.push(
      `Coverage: ${status}, ${shopsWithArrivals} of ${countedShops} counted ${shops} sent stock`,
    );
    if (result.leftOut > 0) {
      lines.push(
        `${result.leftOut} more with no matching copies reported; add include:unstocked to see them`,
      );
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
        `  ${name.padEnd(width)}  ${shown.padEnd(12)} ${printing.releasedAt}  ${describeShops(card, madeUp)}`,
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

function describeShops({ inStock, shops }: SearchCard, madeUp: ReadonlySet<string>): string {
  if (!inStock) return "no matching copies reported";
  return shops
    .map(({ slug, distanceMiles, lowestShopPrice }) => {
      const shopPrice = lowestShopPrice === null ? "" : ` $${lowestShopPrice}`;
      const distance = distanceMiles === undefined ? "" : ` ${distanceMiles.toFixed(1)} mi`;
      const mark = madeUp.has(slug) ? " (includes made-up stock)" : "";
      return `${slug}${shopPrice}${distance}${mark}`;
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

interface SearchIo {
  withDb<T>(work: (db: Db) => Promise<T>): Promise<T>;
  print(text: string): void;
  everyWordSearches?: () => string[];
}

export async function runSearchCommand(
  args: string[],
  { withDb, print, everyWordSearches = everyWordSearch }: SearchIo,
) {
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
  const page = allPages ? 1 : Number(values.page);
  return withDb(async (db) => {
    if (values.each || values["every-word"]) {
      const searches = values["every-word"] ? everyWordSearches() : texts;
      let slow = 0;
      let refused = 0;
      let noCards = 0;
      for (const text of searches) {
        const started = performance.now();
        const result = await search(db, { text, area, page, hiddenTags });
        const ms = performance.now() - started;
        print(describeBriefly(text, result, ms));
        if (isSlow(result, ms)) slow += 1;
        if (!result.ok) refused += 1;
        if (result.ok && result.total === 0) noCards += 1;
      }
      let unmatched = 0;
      if (values["every-word"]) {
        // 0 cards doesn't fail the check, but a word that finds no card on the full card
        // database is worth a look, so the count is printed (LCB-269).
        print(
          `${searches.length} searches: ${slow} slow, ${refused} refused, ${noCards} found 0 cards`,
        );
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
    // search() takes no page past this one, and the refusal below names the last page.
    const asked = Math.min(page, Number.MAX_SAFE_INTEGER);
    const request = { text: texts.join(" "), area, page: asked, hiddenTags };
    const result = allPages ? await everyPage(db, request) : await search(db, request);
    if (result.ok) {
      const last = lastPage(result);
      if (page > last) throw new RangeError(`page ${page} isn't a page; the last is page ${last}`);
    }
    // The search reply leaves this mark off on purpose, so the command looks it up.
    const madeUp = await madeUpShops.slugs(db);
    print(describe(result, { allPages, ids: values.ids, madeUp }).join("\n"));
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
