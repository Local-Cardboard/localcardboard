import { sql } from "drizzle-orm";
import { funnyPrinting } from "./joke-printings";
import { setTypeIs } from "./set-lookup";
import type { WordGroup } from "./word-group";

// The kinds-of-set words (#90), as Scryfall matches them (research note §2, "Kinds of
// set"). The set type comes from the set table (decision 52), by the printing's set
// code.
export const setKindWords: WordGroup = {
  isWords: {
    // Our card file has no digital printing (decision 31), so this finds nothing here.
    alchemy: () => setTypeIs("alchemy"),
    masterpiece: () => setTypeIs("masterpiece"),
    memorabilia: () => setTypeIs("memorabilia"),
    // False for a printing with no oracle ID (decision 47), so -is:funny keeps it.
    funny: () => sql`COALESCE(${funnyPrinting}, false)`,
  },
};
