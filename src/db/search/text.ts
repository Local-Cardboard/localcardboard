import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import { postgresPattern } from "@/lib/search/patterns";
import type { Term } from "@/lib/search/reader";

// The type line and text words, as Scryfall matches them (research note §1.3, §2 and
// §6). `t:` matches the whole type line across faces, so `!"Westvale Abbey"
// t:legendary` matches its back. A negated face-level word rejects a card if any face
// matches (`!"Westvale Abbey" -t:creature` matches nothing): the engine's NOT around a
// test that is true when any face matches gives exactly that, so each test here is
// "some face matches", never "every face".

// `t:legend` finds Legendary: a word or quoted phrase matches inside the type line,
// whatever its capitals, " // " and "—" included (Scryfall: t:"creature — elf" finds
// 644 cards, t:"creature elf" none; Oct 30, 2026). Type lines hold only ASCII and
// "—", so nothing is folded. A pattern runs over that same line (q12:
// `!"Westvale Abbey" t:/land.*creature/` matches).
export function typeCondition(term: Term): SQL {
  if (term.form === "regex") return sql`${cardPrinting.typeLine} ~ ${postgresPattern(term.value)}`;
  return sql`${cardPrinting.typeLine} ILIKE ${`%${likeEscaped(term.value)}%`}`;
}

// Text matched as written, with LIKE's own marks (% and _) taken literally, as
// Scryfall takes them (t:% finds nothing).
function likeEscaped(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}
