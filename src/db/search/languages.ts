import { sql } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { ANY_LANGUAGE, readLanguage } from "@/lib/search/languages";
import { readValue } from "@/lib/search/read";
import type { Term } from "@/lib/search/reader";
import { copy } from "./copies";
import type { CopyCondition, WordGroup } from "./word-group";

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
