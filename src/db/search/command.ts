// Tries a search on the database DATABASE_URL names, until there's a search page
// (decision 61), and prints the cards, the counts and anything search ignored.
//
//   npm run search -- '!"Lightning Bolt" or shock'
//   npm run search -- --page 2 bolt
//
// Quote the search so the shell passes it as it is; separate words are joined with
// spaces. --page picks a page of results, from 1, of 175 cards each. A refused
// search exits with 1.
import { parseArgs } from "node:util";
import { getDb } from "@/db/client";
import { search, type SearchResult } from "./engine";

function describe(result: SearchResult): string[] {
  const lines: string[] = [];
  if (result.ok) {
    const pages = Math.max(1, Math.ceil(result.total / result.pageSize));
    const cards = result.total === 1 ? "card" : "cards";
    lines.push(`${result.total} ${cards}, page ${result.page} of ${pages}`);
    const width = Math.max(0, ...result.cards.map((card) => card.name.length));
    for (const { name, printing } of result.cards) {
      const shown = `${printing.setCode} ${printing.collectorNumber}`;
      lines.push(`  ${name.padEnd(width)}  ${shown.padEnd(12)} ${printing.releasedAt}`);
    }
  } else {
    lines.push(`Refused: ${result.message}`);
  }
  if (result.warnings.length > 0) lines.push("Ignored:");
  for (const { text, reason } of result.warnings) lines.push(`  ${text}: ${reason}`);
  return lines;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { page: { type: "string", default: "1" } },
});

try {
  const db = getDb();
  try {
    const result = await search(db, { text: positionals.join(" "), page: Number(values.page) });
    console.log(describe(result).join("\n"));
    if (!result.ok) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
} catch (error) {
  console.error(`search: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
