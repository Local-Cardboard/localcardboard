import { sql } from "drizzle-orm";
import { cardPrinting, type Finish } from "@/db/schema";
import { copy } from "./copies";
import type { CopyCondition, WordGroup } from "./word-group";

// The finishes (#107; decision 65): copy words, so is:foil finds a card through a shop's
// foil copy, and a card with no fitting copy through a printing that comes in foil.
// has: and not: follow is:, as for any is: word. Research note §2, "Finishes".
export const finishWords: WordGroup = {
  copyIsWords: {
    foil: () => finish("foil"),
    nonfoil: () => finish("nonfoil"),
    etched: () => finish("etched"),
  },
};

function finish(name: Finish): CopyCondition {
  return {
    pair: sql`${copy.finish} = ${name}`,
    printing: sql`${cardPrinting.finishes} ? ${name}`,
  };
}
