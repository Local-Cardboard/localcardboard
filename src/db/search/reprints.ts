import { sql } from "drizzle-orm";
import { cardsWhoseEveryGame, reprint, setCount } from "./card-printings";
import type { WordGroup } from "./word-group";

// Reprints and first prints (#125), as Scryfall answers them (research note §2,
// "Reprints and first prints").
export const reprintWords: WordGroup = {
  isWords: {
    reprint: () => reprint,
    // Exactly not:reprint on Scryfall, both ways (Nov 2, 2026): it reads the printing's
    // own flag, not the card's release dates. So two printings new in one set the same
    // day are both first prints, and a promo dated before the set (pths 75★) or beside
    // it (paer 48) is not.
    firstprint: () => sql`NOT ${reprint}`,
    // Exactly sets=1 on Scryfall, both ways (Nov 2, 2026): printed in one set alone,
    // however many times in it, digital sets counted (#166).
    unique: () => cardsWhoseEveryGame(sql`${setCount} = 1`),
    // Every printing on Scryfall, digital ones and those with no art included, and
    // -is:paperart none (Nov 2, 2026). Ours are all paper printings (decision 31).
    paperart: () => sql`true`,
  },
};
