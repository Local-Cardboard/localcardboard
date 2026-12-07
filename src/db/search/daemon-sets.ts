import { foldAeLigature, straightQuoteMarks } from "@/db/fold";
import { readValue } from "@/lib/search/read";
import type { Part, Term } from "@/lib/search/reader";
import { asNameWord, canonicalValue, setsNamed, valueAsRead } from "@/lib/search/words";
import type { Tables } from "./daemon-client";
import { blockRelated, collectorNumberCompared, groupRelated, type SetTable } from "./daemon-ops";
import { setNicknameOf, squashed as squashedSetValue } from "./set-nicknames";

// The sets a search names, and whether it shows extras, worked out from the search
// daemon's tables (decision 159) as set-lookup.ts and extras.ts work them out in SQL.

const EXTRA_TYPES = new Set([
  "token",
  "emblem",
  "plane",
  "phenomenon",
  "scheme",
  "vanguard",
  "card",
]);
const EXTRA_IS_WORDS = new Set([
  "token",
  "artseries",
  "planar",
  "dfc",
  "doublesided",
  "oversized",
  "playtest",
  "thick",
  "surgefoil",
  "glossy",
  "draculaseries",
  "extra",
  "fbb",
  "watermark",
  "flavorname",
  "related",
  "back",
  "tcgplayer",
  "cardmarket",
]);
const EXTRA_WORDS = new Set(["wm", "a", "layout"]);

// set-lookup.ts setsOf: the codes of the current sets related to a current set the
// values name.
export function setsOf(
  sets: SetTable,
  values: readonly string[],
  related: (member: number, named: number) => boolean,
): Set<string> {
  const out = new Set<string>();
  for (const n of namedSets(sets, values)) {
    for (let m = 0; m < sets.code.length; m++) {
      if (sets.current[m] && related(m, n)) out.add(sets.code[m]!);
    }
  }
  return out;
}

export function aSetNamed(sets: SetTable, value: string): boolean {
  return namedSets(sets, [value]).length > 0;
}

// The current sets the values name by code, name or nickname.
function namedSets(sets: SetTable, values: readonly string[]): number[] {
  const lookups = values.map((v) => {
    const code = straightQuoteMarks(v);
    return {
      code: code.toLowerCase(),
      name: squashedSetValue(code),
      nickname: setNicknameOf(code),
    };
  });
  const codes = new Set(lookups.map((l) => l.code));
  const names = new Set(lookups.map((l) => l.name));
  const nicknames = new Set(lookups.flatMap((l) => (l.nickname === undefined ? [] : [l.nickname])));
  const out: number[] = [];
  for (let k = 0; k < sets.code.length; k++) {
    if (!sets.current[k]) continue;
    const code = sets.code[k]!;
    if (codes.has(code) || names.has(sets.squashed[k]!) || nicknames.has(code)) out.push(k);
  }
  return out;
}

// extras.ts: true when a term of the search asks for extras, so the search shows them.
export function extrasShow(tables: Tables, part: Part, negated = false): boolean {
  const isNegated = negated !== part.negated;
  if (part.type === "term") return termShows(tables, asNameWord(part) ?? part, isNegated);
  return part.parts.some((inner) => extrasShow(tables, inner, isNegated));
}

function termShows(tables: Tables, term: Term, negated: boolean): boolean {
  const value = term.value.toLowerCase();
  const plain = term.form !== "regex";
  if (term.word === "t" && plain && !negated && EXTRA_TYPES.has(value)) return true;
  if (term.word === "border" && !negated && value === "silver") return true;
  if (EXTRA_WORDS.has(term.word)) return true;
  const cnWord = term.word === "cn" && (term.comparison === ":" || term.comparison === "=");
  if (cnWord && (term.negated || !collectorNumberCompared(term))) return true;
  if (term.word === "name" && term.form === "regex") return true;
  if (term.word === "is") {
    const isValue = canonicalValue("is", term.value);
    if (isValue === "funny" && !negated) return true;
    if (isValue !== undefined && EXTRA_IS_WORDS.has(isValue)) return true;
  }
  if (term.word === "s" && plain) return setCodesShow(tables, term.value);
  if ((term.word === "b" || term.word === "g") && plain) {
    const sets = tables.meta.sets;
    const related = term.word === "b" ? blockRelated : groupRelated;
    return anyExtraIn(
      tables,
      setsOf(sets, [term.value], (m, n) => related(sets, m, n)),
    );
  }
  return false;
}

function anyExtraIn(tables: Tables, codes: Set<string>): boolean {
  for (const code of codes) if (tables.extraSetCodes.has(code)) return true;
  return false;
}

function setCodesShow(tables: Tables, value: string): boolean {
  const typed = readValue(setsNamed(value), "s");
  const sets = tables.meta.sets;
  const currentCode = (code: string) => sets.code.some((c, k) => c === code && sets.current[k]);
  const eligible = typed
    .map((v) => {
      const printingCode = foldAeLigature(valueAsRead("s", v));
      const code = straightQuoteMarks(printingCode);
      return {
        typedCode: v.toLowerCase(),
        printingCode: printingCode.toLowerCase(),
        setCode: code.toLowerCase(),
        setName: squashedSetValue(code),
        nickname: setNicknameOf(code),
      };
    })
    .filter((e) => currentCode(e.typedCode) || tables.printingSetCodes.has(e.typedCode));
  if (eligible.length === 0) return false;
  const codes = new Set(eligible.map((e) => e.printingCode));
  for (let k = 0; k < sets.code.length; k++) {
    if (!sets.current[k]) continue;
    const code = sets.code[k]!;
    const named = (e: (typeof eligible)[number]) =>
      code === e.setCode || sets.squashed[k] === e.setName || code === e.nickname;
    if (eligible.some(named)) codes.add(code);
  }
  return anyExtraIn(tables, codes);
}
