import { sql } from "drizzle-orm";
import { defaultPrinting } from "./default-printing";
import type { WordGroup } from "./word-group";

// Default and atypical printings (#95), as Scryfall matches them (research note §2,
// "Default and atypical printings"). Every printing is one or the other: Scryfall's
// is:default is:atypical and -is:default -is:atypical find nothing (Oct 30, 2026).
export const defaultWords: WordGroup = {
  isWords: {
    default: () => defaultPrinting,
    atypical: () => sql`not (${defaultPrinting})`,
  },
};
