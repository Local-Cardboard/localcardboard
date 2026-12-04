import { parseArgs } from "node:util";
import { commandArgs } from "@/lib/command-args";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { savedTime, savingSearch } from "@/lib/scryfall/saved-answers";
import {
  idLine,
  inPaper,
  readUnique,
  type FoundCard,
  type SearchOptions,
} from "@/lib/scryfall/search";

async function searchUpTo(
  search: ReturnType<typeof savingSearch>,
  query: string,
  options: SearchOptions,
  wanted: number,
) {
  const first = await search(query, options);
  const cards = [...first.answer.cards];
  let savedAt = first.savedAt;
  let more = first.answer.hasMore;
  for (let page = 2; more && cards.length < wanted; page += 1) {
    const next = await search(query, { ...options, page });
    cards.push(...next.answer.cards);
    if (next.savedAt && (!savedAt || next.savedAt < savedAt)) savedAt = next.savedAt;
    more = next.answer.hasMore;
  }
  return { ...first.answer, cards, savedAt };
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
      "ask-again": { type: "boolean", default: false },
    },
  });

  const unique = values.unique === undefined ? undefined : readUnique(values.unique);
  if (values.names !== "all" && !/^\d+$/.test(values.names)) {
    throw new Error(`--names takes a whole number from 0, or all, not ${values.names}`);
  }
  const shown = values.names === "all" ? Infinity : Number(values.names);
  if (positionals.length === 0) throw new Error("give at least one query");

  const queries = positionals.map((positional) => positional.trim());
  const search = savingSearch(createHttpClient(), { askAgain: values["ask-again"] });
  for (const query of values["all-games"] ? queries : queries.map(inPaper)) {
    const answer = await searchUpTo(search, query, { unique, includeExtras: values.extras }, shown);
    console.log(`${query}\n  ${answer.total} ${answer.total === 1 ? "card" : "cards"}`);
    if (answer.savedAt) {
      console.log(
        `  saved answer from ${savedTime(answer.savedAt)} (this machine's time); ` +
          "--ask-again sends it again",
      );
    }
    for (const warning of answer.warnings) console.log(`  warning: ${warning}`);
    if (answer.details) console.log(`  ${answer.details}`);
    for (const card of answer.cards.slice(0, shown)) console.log(cardLine(card, values));
  }
} catch (error) {
  console.error(`scryfall:search: ${errorMessage(error)}`);
  process.exit(1);
}
