// Shows what Scryfall's own search answers, to check our search against it. Use this
// instead of curl: it sends our User-Agent and Accept header and keeps Scryfall's
// rate limit, even across runs and side-by-side sessions. It runs about one search a
// second, so 60 searches take a minute and 1,000 take about 17: try values from
// Scryfall's syntax guide before sweeping every possible one.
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
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { commandArgs } from "@/lib/command-args";
import { searchScryfall, waitForTurn } from "@/lib/scryfall/search";

// Between runs, a wider gap than the 2 searches a second Scryfall allows, so two
// sessions probing at once stay inside it.
const GAP_BETWEEN_RUNS_MS = 1000;
const stamp = join(homedir(), ".cache", "localcardboard", "scryfall-last-search");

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

const unique = values.unique;
if (unique !== undefined && unique !== "cards" && unique !== "art" && unique !== "prints") {
  throw new Error(`--unique takes cards, art or prints, not ${unique}`);
}
const shown = Number(values.names);
if (positionals.length === 0) throw new Error("give at least one query");

const inPaper = (query: string) =>
  values["all-games"] || /(^|[\s(-])game[:=]/i.test(query) ? query : `(${query}) game:paper`;

for (const query of positionals.map((positional) => inPaper(positional.trim()))) {
  await waitForTurn(stamp, GAP_BETWEEN_RUNS_MS);
  const answer = await searchScryfall(query, { unique, includeExtras: values.extras });
  console.log(`${query}\n  ${answer.total} ${answer.total === 1 ? "card" : "cards"}`);
  for (const warning of answer.warnings) console.log(`  warning: ${warning}`);
  if (answer.details) console.log(`  ${answer.details}`);
  answer.names.slice(0, shown).forEach((name, index) => {
    const printing = values.printings ? `  ${answer.printings[index]}` : "";
    console.log(`  ${name}${printing}`);
  });
}
