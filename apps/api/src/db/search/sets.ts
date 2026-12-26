import { sql, type SQL } from "drizzle-orm";
import { escapesAsRead, foldAeLigature } from "@/db/fold";
import { cardPrinting, cardSet } from "@/db/schema";
import { readValue } from "@/lib/search/read";
import type { Comparison, Term } from "@/lib/search/reader";
import { readNumberValue, type StatValue } from "@/lib/search/stats";
import { canonicalValue, setsNamed, valueAsRead } from "@/lib/search/words";
import { cardsWithPrinting } from "./card-printings";
import {
  anyPrintingInSets,
  aSetNamed,
  isCurrent,
  member,
  named,
  setCodesOf,
  setLookupValue,
  setTypeIs,
  squashedName,
} from "./set-lookup";
import { compared, LEFT_OUT_SET_TYPES, operator, placeNamed, splitDecimal } from "./sql-helpers";
import type { SearchContext, ValueCheck, WordGroup } from "./word-group";

// The set words, as Scryfall matches them (research note §2). A set goes by its code, its
// name squashed or a nickname (set-lookup.ts), whatever its capitals. A set the set list
// doesn't have finds nothing, with no warning, as on Scryfall.
export const setWords: WordGroup = {
  conditions: {
    s: setCodeCondition,
    cn: collectorNumberCondition,
    st: (term) => setTypeIs(canonicalValue("st", term.value)!),
    oracleid: (term) =>
      sql`(${cardPrinting.oracleId} IS NOT NULL AND ${cardPrinting.oracleId} = ${term.value}::uuid)`,
    b: (term) => inListedSets(blockSetCodes(term)),
    g: (term) => inListedSets(groupSetCodes(term)),
    in: (term, context) => {
      const setOnly = otherPlace(asRead(term)) === undefined;
      const useIndex =
        setOnly && !context.narrowedByName && !term.negated && !context.underNegation;
      return cardsWithPrinting(printedIn(term), { useIndex });
    },
  },
  checks: {
    in: (term) => setCheck(asRead(term), term.value),
  },
};

// Keep ARRAY. It makes Postgres list the sets once. Without it, when Postgres expects few
// printings, it can look the sets up again for each one. Comparing with the array itself, by
// ANY, made leaving out a big block slower, as each printing is compared with every set.
function inListedSets(codes: SQL): SQL {
  return sql`${cardPrinting.setCode} IN (SELECT unnest(ARRAY(${codes})))`;
}

function setCodeCondition(term: Term, context: SearchContext): SQL {
  const typed = readValue(setsNamed(term.value), "s");
  if (term.negated || context.underNegation) {
    return setsNamedByScan(typed);
  }
  return setsNamedBy(typed);
}

const setValueAsRead = (typed: string): string => foldAeLigature(valueAsRead("s", typed));

// Negated s: terms (like `-s:alpha`) scan card_printing anyway; avoiding ARRAY(SELECT ...)
// keeps Postgres's Parallel Seq Scan eligible instead of serializing behind an InitPlan.
function setsNamedByScan(typed: readonly string[]): SQL {
  const values = typed.map(setValueAsRead);
  const codes = sql.join(
    values.map((value) => sql`lower(${value})`),
    sql`, `,
  );
  const byName = sql`${cardPrinting.setCode} IN (${setCodesOf(values, sql`${member.code} = ${named.code}`)})`;
  return sql`(${cardPrinting.setCode} IN (${codes}) OR ${byName})`;
}

// The printings in any of the sets a positive s: value names, each read without the marks
// s: drops. One array of codes lets Postgres probe card_printing_set_lower_number_idx once.
function setsNamedBy(typed: readonly string[]): SQL {
  const values = typed.map(setValueAsRead);
  const direct = sql.join(
    values.map((value) => sql`SELECT lower(${value})`),
    sql` UNION `,
  );
  const byName = setCodesOf(values, sql`${member.code} = ${named.code}`);
  return sql`${cardPrinting.setCode} = ANY(ARRAY(${direct} UNION ${byName}))`;
}

export function anyPrintingInSetsNamedByCode(
  typed: readonly string[],
  printingCondition: SQL,
): SQL {
  const values = typed.map((value) => {
    const printingCode = setValueAsRead(value);
    const { code, name, nicknameCode } = setLookupValue(printingCode);
    return sql`(lower(${value}), lower(${printingCode}), lower(${code}), ${name}::text, ${nicknameCode ?? null}::text)`;
  });
  const inputs = sql.join(values, sql`, `);
  const codes = sql`WITH eligible AS MATERIALIZED (
      SELECT input.* FROM (VALUES ${inputs}) AS input
        (typed_code, printing_code, set_code, set_name, nickname_code)
      WHERE EXISTS (SELECT FROM ${cardSet} WHERE ${cardSet.code} = input.typed_code AND ${isCurrent(cardSet)})
        OR EXISTS (SELECT FROM ${cardPrinting} WHERE ${cardPrinting.setCode} = input.typed_code)
    )
    SELECT printing_code FROM eligible
    UNION SELECT ${cardSet.code} FROM ${cardSet} WHERE ${isCurrent(cardSet)} AND (
      ${cardSet.code} IN (SELECT set_code FROM eligible)
      OR ${squashedName(cardSet)} IN (SELECT set_name FROM eligible)
      OR ${cardSet.code} IN (SELECT nickname_code FROM eligible)
    )`;
  return anyPrintingInSets(codes, printingCondition);
}

// `cn` compares numbers when its value is a plain number, as Scryfall does: a collector
// number's number is every digit in it, joined, or 0 when it has none. A lone star, X, Y
// or Z is 0 (LOC-142). Any other value, or one in quotes, matches the whole collector
// number with : or =, whatever its capitals, with its escapes read (escapesAsRead). With
// any other comparison the engine searches such a value as a name word (asNameWord;
// LOC-69).
function collectorNumberCondition(term: Term): SQL {
  const number = collectorNumberCompared(term);
  if (number) {
    if (number.kind === "number") {
      return collectorDigitsCondition(term.comparison, number.number);
    }
    return compared(sql`coalesce(${cardPrinting.collectorDigits}, 0)`, term.comparison, number);
  }
  const typed = escapesAsRead(term.value);
  if (typed === null) return sql`false`;
  return sql`lower(${cardPrinting.collectorNumber}) = lower(${typed})`;
}

export function collectorNumberCompared(term: Term): StatValue | undefined {
  if (term.form !== "plain") return undefined;
  const number = readNumberValue(term.value);
  return number.ok ? number.value : undefined;
}

function collectorDigitsCondition(comparison: Comparison, number: string): SQL {
  const { floor, hasFraction } = splitDecimal(number);
  const zeroOrder = floor > 0n || (floor === 0n && hasFraction) ? -1 : floor < 0n ? 1 : 0;
  const zeroMatches =
    comparison === ":" || comparison === "="
      ? zeroOrder === 0
      : comparison === "!="
        ? zeroOrder !== 0
        : comparison === "<"
          ? zeroOrder < 0
          : comparison === "<="
            ? zeroOrder <= 0
            : comparison === ">"
              ? zeroOrder > 0
              : zeroOrder >= 0;
  const compare = sql`${cardPrinting.collectorDigits} ${operator(comparison)} ${number}::numeric`;
  if (zeroMatches) return sql`(${cardPrinting.collectorDigits} IS NULL OR ${compare})`;
  return sql`(${cardPrinting.collectorDigits} IS NOT NULL AND ${compare})`;
}

// `b:wwk` finds the printings of every set in Worldwake's block. A set in no block stands
// for itself and its parent, but not its children, as on Scryfall.
export function blockSetCodes(term: Term): SQL {
  return setCodesOf(
    [term.value],
    sql`${member.blockCode} = ${named.blockCode}
      OR (${named.blockCode} IS NULL AND ${member.code} IN (${named.code}, ${named.parentSetCode}))`,
  );
}

// `g:ecc` finds the set, its parent, its siblings and its children, but neither a
// grandchild nor a grandparent, as on Scryfall.
export function groupSetCodes(term: Term): SQL {
  return setCodesOf(
    [term.value],
    sql`${member.code} IN (${named.code}, ${named.parentSetCode})
      OR ${member.parentSetCode} IN (${named.code}, ${named.parentSetCode})`,
  );
}

// in: (#124) finds the cards that ever had a printing in a set, a set type, a game or at
// a rarity, on every printing of the card, whatever the rest of the search matches. Its
// value is read without underscores and hyphens, whatever it names.
function asRead(term: Term): Term {
  return { ...term, value: valueAsRead(term.word, term.value) };
}

// A set by its code or whole name comes first, as Scryfall's in:planechase is the set
// named Planechase, not st:planechase. Then a game, set type or rarity.
function printedIn(typed: Term): SQL {
  const term = asRead(typed);
  const inSet = sql`${cardPrinting.setCode} = ANY(ARRAY(${setCodesOf([term.value], sql`${member.code} = ${named.code}`)}))`;
  const other = otherPlace(term);
  if (other === undefined) return inSet;
  return sql`CASE WHEN ${aSetNamed(term.value)} THEN ${inSet} ELSE ${other} END`;
}

function otherPlace(term: Term): SQL | undefined {
  const place = placeNamed(term.value);
  if (place === undefined) return undefined;
  if ("game" in place) return sql`${cardPrinting.games} ? ${place.game}`;
  if ("setType" in place) return setTypeIs(place.setType);
  return sql`${cardPrinting.rarity} = ${place.rarity} AND NOT ${rarityLeftOut}`;
}

// The printings whose rarity in: leaves out, as Scryfall's does: those in promo,
// masterpiece, From the Vault and memorabilia sets, and in Secret Lair Drop.
const rarityLeftOut = sql`(${cardPrinting.setCode} = 'sld' OR ${setTypeIs(...LEFT_OUT_SET_TYPES)})`;

// Any other value must be a set's code or whole name, as for s:. Scryfall finds nothing
// for in:zzz, with no warning; we ignore it with one.
function setCheck(term: Term, typed: string): ValueCheck | undefined {
  if (placeNamed(term.value) !== undefined) return undefined;
  return {
    known: aSetNamed(term.value),
    reason: `in: "${typed}" isn't a set, set type, game, rarity or language`,
  };
}
