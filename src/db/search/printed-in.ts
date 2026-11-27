import { sql, type SQL } from "drizzle-orm";
import { cardPrinting } from "@/db/schema";
import type { Term } from "@/lib/search/reader";
import { canonicalValue, valueAsRead } from "@/lib/search/words";
import { cardsWhose } from "./card-printings";
import { aSetNamed, member, named, setsOf, setTypeIs } from "./set-lookup";
import type { ValueCheck, WordGroup } from "./word-group";

// in: (#124), as Scryfall matches it (research note §2, "Printed in"): the cards that
// ever had a printing in a set, a set type, a game or at a rarity, found on every
// printing of the card, whatever the rest of the search matches (in:lea s:m15 finds
// Shivan Dragon's m15 printing). The words module has already set aside a language,
// which we can't answer, and any comparison but : and =.
export const printedInWords: WordGroup = {
  conditions: {
    in: (term) => cardsWhose(sql`bool_or(${printedIn(term)})`),
  },
  checks: {
    in: (term) => setCheck(asRead(term), term.value),
  },
};

// The term with its value as in: reads it: without underscores and hyphens, whatever it
// names (Scryfall's in:le_a, in:are_na and in:my_thic are in:lea, in:arena and
// in:mythic, though r:my_thic is an unknown rarity; Nov 23, 2026).
function asRead(term: Term): Term {
  return { ...term, value: valueAsRead(term.word, term.value) };
}

// The printings in the place the term names. A set by its code or whole name comes
// first: Scryfall's in:planechase is in:hop, the set named Planechase (146 cards), not
// st:planechase (274), and in:archenemy is in:arc (141, not 234; Nov 2, 2026), the only
// sets on its list named like a game, set type, rarity or language. Then a game, set
// type or rarity.
function printedIn(typed: Term): SQL {
  const term = asRead(typed);
  const inSet = setsOf([term.value], sql`${member.code} = ${named.code}`);
  const other = otherPlace(term);
  if (other === undefined) return inSet;
  return sql`CASE WHEN ${aSetNamed(term.value)} THEN ${inSet} ELSE ${other} END`;
}

// The printings in the game, set type or rarity the value names, read in that order;
// none for any other value.
function otherPlace(term: Term): SQL | undefined {
  const game = canonicalValue("game", term.value);
  if (game !== undefined) return sql`${cardPrinting.games} ? ${game}`;
  const setType = canonicalValue("st", term.value);
  if (setType !== undefined) return setTypeIs(setType);
  const rarity = rarityNamed(term);
  if (rarity !== undefined) return sql`${cardPrinting.rarity} = ${rarity} AND NOT ${rarityLeftOut}`;
  return undefined;
}

// The printings whose rarity in: leaves out, as Scryfall's does: those in promo,
// masterpiece, From the Vault and memorabilia sets, and in Secret Lair Drop, though not
// in other box sets. Scryfall: !"Abrade" in:rare finds nothing, its rare printings all
// in sld; nor do !"Access Tunnel" (pw26), !"Power Depot" (eos), !"Dragon Whelp" (drb)
// and !"Dark Banishing" (olep); !"Beta Ray Bill" (slc), !"Eternity Vessel" (slz) and
// !"Bull Elephant" (mgb) are found. So in:special finds 244 cards, as Scryfall's does,
// not 370 (Nov 2, 2026; research note §2, "Printed in").
const LEFT_OUT_SET_TYPES = ["promo", "masterpiece", "from_the_vault", "memorabilia"];
const rarityLeftOut = sql`(${cardPrinting.setCode} = 'sld' OR ${setTypeIs(...LEFT_OUT_SET_TYPES)})`;

// A rarity by its whole name, whatever its capitals: Scryfall's in:r and in:m find
// nothing, though r:r and r:m are r:rare and r:mythic (Nov 2, 2026).
function rarityNamed(term: Term): string | undefined {
  const rarity = canonicalValue("r", term.value);
  return rarity === term.value.toLowerCase() ? rarity : undefined;
}

// Any other value must be a set's code or whole name, as for s:. Scryfall finds nothing
// for in:zzz, with no warning (t:pest or in:zzz finds the 8 Pests; Nov 2, 2026); we
// ignore it with one (docs/agents/search-words.md, step 2).
function setCheck(term: Term, typed: string): ValueCheck | undefined {
  if (otherPlace(term) !== undefined) return undefined;
  return {
    known: aSetNamed(term.value),
    reason: `in: "${typed}" isn't a set, set type, game, rarity or language`,
  };
}
