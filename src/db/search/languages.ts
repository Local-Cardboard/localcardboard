import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { ANY_LANGUAGE, readLanguage } from "@/lib/search/languages";
import { readValue } from "@/lib/search/read";
import type { Term } from "@/lib/search/reader";
import { copy } from "./copies";
import type { CopyCondition, WordGroup } from "./word-group";

// lang: (language:), a copy word (#108; decision 65): lang:ja finds a shop's Japanese
// copy, and a card with no fitting copy through a Japanese printing; our card file
// holds English, or the only printed language. lang:any matches every copy and
// printing. Research note §2, "Languages".
export const languageWords: WordGroup = {
  copyConditions: { lang: language },
};

function language(term: Term): CopyCondition {
  const code = readValue(readLanguage(term.value), "lang");
  if (code === ANY_LANGUAGE) return { pair: sql`true`, printing: sql`true` };
  return {
    pair: sql`${copy.lang} = ${code}`,
    printing: sql`${cardPrinting.lang} = ${code}`,
  };
}
