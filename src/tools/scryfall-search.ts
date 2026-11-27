// Shows what Scryfall's own search answers, to check our search against it. Use this
// instead of curl: it sends our User-Agent and Accept header, and each search waits for
// the machine's turn, at most one request a second to Scryfall from every process on
// this machine together (decision 139). So 1,000 searches take about 21 minutes, longer
// while another process sends to Scryfall.
// Try values from Scryfall's syntax guide before sweeping every possible one.
//   npm run scryfall:search -- 't:pest'                 total, warnings, first 5 names
//   npm run scryfall:search -- 't:pest' 'o:"~ dies"'    several queries, spaced out
//   npm run scryfall:search -- --names 20 't:pest'      show more names (0 for none)
//   npm run scryfall:search -- --names all 't:pest'     every name, on every page
//   npm run scryfall:search -- --unique prints 't:pest' count printings (or art)
//   npm run scryfall:search -- --extras 't:pest'        include extras, as include:extras does
//   npm run scryfall:search -- 't:pest' '-t:creature'  a query may start with a minus
//   npm run scryfall:search -- --all-games 't:pest'     digital cards too
//   npm run scryfall:search -- --printings 't:pest'     each card's printing: set, number,
//                                                       release date and language
//   npm run scryfall:search -- --ids 't:pest'           each card as its printing's
//                                                       Scryfall ID, set and number, then
//                                                       its name, as npm run search --ids
//                                                       prints it (--printings adds nothing)
// Scryfall's search gives 175 cards a page. More names than that take a search for each
// further page, each in a turn of its own, as every search is.
// Each query searches paper cards only (game:paper added), as our database holds only
// paper printings, unless it names game: itself or --all-games is given. game:paper is
// added with the query in brackets, or before it with none when its brackets don't pair,
// so they stay as typed. Scryfall refuses a display option (prefer:, order:, unique: and
// so on) in brackets, so a query with one names game:paper itself:
//   npm run scryfall:search -- --printings 't:pest prefer:oldest game:paper'
import { parseArgs } from "node:util";
import { commandArgs } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient, type HttpClient } from "@/lib/http-client";
import {
  idLine,
  inPaper,
  readUnique,
  searchScryfall,
  type FoundCard,
  type SearchOptions,
} from "@/lib/scryfall/search";

// The search's first page, with its total and warnings, and the cards of each page after
// it until `wanted` are found or there are no more.
async function searchUpTo(
  client: HttpClient,
  query: string,
  options: SearchOptions,
  wanted: number,
) {
  const first = await searchScryfall(client, query, options);
  const cards = [...first.cards];
  let more = first.hasMore;
  for (let page = 2; more && cards.length < wanted; page += 1) {
    const next = await searchScryfall(client, query, { ...options, page });
    cards.push(...next.cards);
    more = next.hasMore;
  }
  return { ...first, cards };
}

function cardLine(card: FoundCard, { ids, printings }: { ids: boolean; printings: boolean }) {
  if (ids) return idLine(card);
  const { setCode, collectorNumber, releasedAt, lang } = card.printing;
  const printing = printings ? `  ${setCode} ${collectorNumber} (${releasedAt}, ${lang})` : "";
  return `  ${card.name}${printing}`;
}

try {
  const { values, positionals } = parseArgs({
    args: commandArgs(),
    allowPositionals: true,
    options: {
      names: { type: "string", default: "5" },
      unique: { type: "string" },
      extras: { type: "boolean", default: false },
      printings: { type: "boolean", default: false },
      ids: { type: "boolean", default: false },
      "all-games": { type: "boolean", default: false },
    },
  });

  const unique = values.unique === undefined ? undefined : readUnique(values.unique);
  if (values.names !== "all" && !/^\d+$/.test(values.names)) {
    throw new Error(`--names takes a whole number from 0, or all, not ${values.names}`);
  }
  const shown = values.names === "all" ? Infinity : Number(values.names);
  if (positionals.length === 0) throw new Error("give at least one query");

  const queries = positionals.map((positional) => positional.trim());
  const client = createHttpClient();
  for (const query of values["all-games"] ? queries : queries.map(inPaper)) {
    const answer = await searchUpTo(client, query, { unique, includeExtras: values.extras }, shown);
    console.log(`${query}\n  ${answer.total} ${answer.total === 1 ? "card" : "cards"}`);
    for (const warning of answer.warnings) console.log(`  warning: ${warning}`);
    if (answer.details) console.log(`  ${answer.details}`);
    for (const card of answer.cards.slice(0, shown)) console.log(cardLine(card, values));
  }
} catch (error) {
  console.error(`scryfall:search: ${errorMessage(error)}`);
  process.exit(1);
}
