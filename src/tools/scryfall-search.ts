// Shows what Scryfall's own search answers, to check our search against it. Use this
// instead of curl: it sends our User-Agent and Accept header and keeps Scryfall's
// rate limit across sequential runs. At one search per second, 1,000 take about 17 minutes.
// Try values from Scryfall's syntax guide before sweeping every possible one.
//   npm run scryfall:search -- 't:pest'                 total, warnings, first 5 names
//   npm run scryfall:search -- 't:pest' 'o:"~ dies"'    several queries, spaced out
//   npm run scryfall:search -- --names 20 't:pest'      show more names (0 for none)
//   npm run scryfall:search -- --unique prints 't:pest' count printings (or art)
//   npm run scryfall:search -- --extras 't:pest'        include extras, as include:extras does
//   npm run scryfall:search -- 't:pest' '-t:creature'  a query may start with a minus
//   npm run scryfall:search -- --all-games 't:pest'     digital cards too
//   npm run scryfall:search -- --printings 't:pest'     each card's printing: set, number,
//                                                       release date and language
// Each query searches paper cards only (game:paper added), as our database holds only
// paper printings, unless it names game: itself or --all-games is given. game:paper is
// added with the query in brackets, where Scryfall refuses a display option (prefer:,
// order:, unique: and so on), so a query with one names game:paper itself:
//   npm run scryfall:search -- --printings 't:pest prefer:oldest game:paper'
import { parseArgs } from "node:util";
import { commandArgs } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import {
  GAP_BETWEEN_RUNS_MS,
  inPaper,
  readUnique,
  SEARCH_STAMP,
  searchScryfall,
  waitForTurn,
} from "@/lib/scryfall/search";

try {
  const { values, positionals } = parseArgs({
    args: commandArgs(),
    allowPositionals: true,
    options: {
      names: { type: "string", default: "5" },
      unique: { type: "string" },
      extras: { type: "boolean", default: false },
      printings: { type: "boolean", default: false },
      "all-games": { type: "boolean", default: false },
    },
  });

  const unique = values.unique === undefined ? undefined : readUnique(values.unique);
  if (!/^\d+$/.test(values.names)) {
    throw new Error(`--names takes a whole number from 0, not ${values.names}`);
  }
  const shown = Number(values.names);
  if (positionals.length === 0) throw new Error("give at least one query");

  const queries = positionals.map((positional) => positional.trim());
  for (const query of values["all-games"] ? queries : queries.map(inPaper)) {
    await waitForTurn(SEARCH_STAMP, GAP_BETWEEN_RUNS_MS);
    const answer = await searchScryfall(query, { unique, includeExtras: values.extras });
    console.log(`${query}\n  ${answer.total} ${answer.total === 1 ? "card" : "cards"}`);
    for (const warning of answer.warnings) console.log(`  warning: ${warning}`);
    if (answer.details) console.log(`  ${answer.details}`);
    answer.names.slice(0, shown).forEach((name, index) => {
      const printing = values.printings ? `  ${answer.printings[index]}` : "";
      console.log(`  ${name}${printing}`);
    });
  }
} catch (error) {
  console.error(`scryfall:search: ${errorMessage(error)}`);
  process.exit(1);
}
