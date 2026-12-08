import { foldAeLigature, straightQuoteMarks } from "@/db/fold";
import { readValue } from "@/lib/search/read";
import type { Part } from "@/lib/search/reader";
import { setsNamed, valueAsRead } from "@/lib/search/words";
import type { Tables } from "./daemon-client";
import { blockRelated, groupRelated, type SetTable } from "./daemon-ops";
import { extrasCheck } from "./extras";
import { setNicknameOf, squashed as squashedSetValue } from "./set-nicknames";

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

export function extrasShow(tables: Tables, part: Part): boolean {
  const check = extrasCheck(part);
  if (check === true) return true;
  const sets = tables.meta.sets;
  return check.some(({ kind, term }) => {
    if (kind === "s") return setCodesShow(tables, term.value);
    const related = kind === "b" ? blockRelated : groupRelated;
    return anyExtraIn(
      tables,
      setsOf(sets, [term.value], (m, n) => related(sets, m, n)),
    );
  });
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
