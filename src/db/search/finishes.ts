import { sql } from "drizzle-orm";
import { cardPrinting, type Finish } from "@/db/schema";
import { copy } from "./copies";
import type { CopyCondition, WordGroup } from "./word-group";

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
