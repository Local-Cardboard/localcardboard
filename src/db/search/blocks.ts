import { sql, type SQL } from "drizzle-orm";
import type { Term } from "@/lib/search/reader";
import { member, named, setsOf } from "./set-lookup";
import type { WordGroup } from "./word-group";

// Blocks and set groups (#71), as Scryfall matches them (research note §1.6 and §2),
// from the set table (decision 52).
export const blockWords: WordGroup = {
  conditions: {
    b: blockCondition,
    g: setGroupCondition,
  },
};

// `b:` and `g:` name a set by its code, its name squashed or a nickname
// (set-lookup.ts), whatever its capitals, as on Scryfall (b:"rise of the eldrazi" works
// as b:roe; Oct 30, 2026). A set the set list doesn't have finds nothing, with no
// warning (b:zzz and g:zzz on Scryfall).

// `b:wwk` finds the printings of every set in Worldwake's block. A set in no block
// stands for itself and its parent, but not its children, as on Scryfall (b:pecl finds
// pecl and ecl, b:ecl ecl alone; Oct 30, 2026).
export function blockCondition(term: Term): SQL {
  return setsOf(
    [term.value],
    sql`${member.blockCode} = ${named.blockCode}
      OR (${named.blockCode} IS NULL AND ${member.code} IN (${named.code}, ${named.parentSetCode}))`,
  );
}

// `g:ecc` finds the set, its parent, its siblings and its children: ecl, pecl, aecl,
// tecl, tecc and ecc on Scryfall (Oct 30, 2026), but neither a grandchild (g:ecl leaves
// out tecc) nor a grandparent (g:tecc leaves out ecl).
export function setGroupCondition(term: Term): SQL {
  return setsOf(
    [term.value],
    sql`${member.code} IN (${named.code}, ${named.parentSetCode})
      OR ${member.parentSetCode} IN (${named.code}, ${named.parentSetCode})`,
  );
}
