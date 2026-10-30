import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { readDevotion } from "@/lib/search/mana";
import type { Term } from "@/lib/search/reader";

// The devotion word, as Scryfall matches it (research note §1.2): a permanent's
// devotion to colours is how many symbols of those colours its mana cost has. Each
// face that is a permanent counts on its own; a card with none has devotion 0. `:`
// means at least that much. The words module has already turned away any value this
// can't read.

export function devotionCondition(term: Term): SQL {
  const wanted = readDevotion(term.value);
  if (!wanted.ok) throw new Error(`search has no devotion condition: ${wanted.problem}`);
  const { colours, count } = wanted.value;
  // Any symbol with one of the colours in it.
  const symbol = sql.raw(`'\\{[^}]*[${colours.join("")}][^}]*\\}'`);
  const operator = sql.raw(
    term.comparison === ":" ? ">=" : term.comparison === "!=" ? "<>" : term.comparison,
  );
  return sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${cardPrinting.permanentManaCost})
    AS face (cost) WHERE regexp_count(face.cost, ${symbol}) ${operator} ${sql.raw(String(count))})`;
}
