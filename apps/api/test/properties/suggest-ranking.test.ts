import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ROW_KIND, type RowKind } from "@/lib/search/suggest-keys";
import { planOf } from "@/lib/search/suggest-plan";
import { rank, WORD_LIST, type Candidates, type NameRow } from "@/lib/search/suggest-rank";
import { runs } from "./runs";

// The order of the names autocomplete lists, on made-up lists with no database.
// suggest-names.test.ts checks the search daemon's own ranking against this one.

function nameRow(face: string, more: Partial<NameRow>): NameRow {
  const spaced = face.toLowerCase();
  return {
    rowId: more.namedRank!,
    cardKey: face,
    name: face,
    face,
    folded: spaced.replaceAll(" ", ""),
    spaced,
    prior: 1000,
    namedRank: 0,
    rowKind: ROW_KIND.card,
    facePlace: null,
    faceLength: face.length,
    isFront: true,
    sets: 1,
    gameChanger: false,
    wordCount: spaced.split(" ").length,
    ...more,
  };
}

function facesListed(text: string, found: Partial<Candidates>): string[] {
  const plan = planOf({
    typedFolded: text.replaceAll(" ", ""),
    typedSpaced: text,
    readWords: text.split(" "),
    markedWords: [],
    joinedByOr: false,
  });
  const none = { exact: [], prefix: [], sharedFaces: [], theStripped: [], acronyms: [] };
  const candidates = { ...none, spacedPrefix: false, words: [], infix: [], pool: [], ...found };
  return rank(plan, candidates, false).names.map(({ face }) => face);
}

describe("a card with several names that fit the typed text", () => {
  // LOC-140: `inv` listed Invert // Invent by whichever face the query met first.
  it("is listed by its own name, then the shortest, then the front face, in any list", () => {
    const faces = fc.array(
      fc.record({
        rowKind: fc.constantFrom<RowKind>(
          ...[ROW_KIND.face, ROW_KIND.face, ROW_KIND.face],
          ...[ROW_KIND.card, ROW_KIND.flavorName, ROW_KIND.printedName],
        ),
        facePlace: fc.option(fc.nat(3)),
        letters: fc.constantFrom(5, 5, 6),
      }),
      { minLength: 1, maxLength: 4 },
    );
    const lists = {
      prefix: (rows: NameRow[]) => ({ prefix: rows }),
      words: (rows: NameRow[]) => ({
        words: rows.map((row) => ({ row, list: WORD_LIST.one, whole: row.rowId % 2 === 0 })),
      }),
      // It reads the first 20 names alone.
      infix: (rows: NameRow[]) => ({ infix: rows.slice(0, 20) }),
    };
    let tied = 0;
    fc.assert(
      fc.property(
        fc.array(faces, { minLength: 1, maxLength: 12 }),
        fc.constantFrom(...(Object.keys(lists) as (keyof typeof lists)[])),
        (cards, list) => {
          fc.pre(list !== "infix" || cards.length <= 5);
          let made = 0;
          const rows = cards.map((names, card) =>
            names.map(({ letters, ...more }) => {
              const own = String.fromCharCode(97 + Math.floor(made / 26), 97 + (made % 26));
              const face = `Inv${own}`.padEnd(letters, "x");
              return nameRow(face, { ...more, cardKey: `card ${card}`, namedRank: made++ });
            }),
          );
          const isAlias = ({ rowKind }: NameRow) =>
            rowKind === ROW_KIND.flavorName || rowKind === ROW_KIND.printedName;
          const order = (row: NameRow) => [
            Number(isAlias(row)),
            row.faceLength,
            row.rowKind,
            row.facePlace ?? Infinity,
            row.namedRank,
          ];
          const listed = rows.map((names) => {
            const [best, next] = names.toSorted((a, b) => firstDifference(order(a), order(b)));
            tied += Number(
              next !== undefined &&
                best!.facePlace !== next.facePlace &&
                order(best!).slice(0, 3).join() === order(next).slice(0, 3).join(),
            );
            return best!.face;
          });
          expect(facesListed("inv", lists[list](rows.flat()))).toEqual(listed.slice(0, 10));
        },
      ),
      runs(300),
    );
    expect(tied).toBeGreaterThan(30);
  });
});

describe("two names a slip away from the typed text", () => {
  // Two words of eight letters or more, in which no letter stands twice together.
  const syllables = fc
    .array(fc.tuple(fc.constantFrom(..."bcdfghjklmnprstvwz"), fc.constantFrom(..."aeiou")), {
      minLength: 4,
      maxLength: 5,
    })
    .map((pairs) => pairs.flat().join(""));
  const typedNames = fc.tuple(syllables, syllables).map((words) => words.join(" "));
  const slip = fc.record({
    kind: fc.constantFrom("swap", "drop", "add"),
    at: fc.nat(),
    letter: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"),
  });
  type Slip = { kind: string; at: number; letter: string };

  function slipped(text: string, { kind, at, letter }: Slip): string {
    // Inside a word, so a slip leaves its first and last letters.
    const places = [...text].flatMap((_, i) =>
      /^[a-z]{3}/.test(text.slice(i - 1, i + 2)) ? [i] : [],
    );
    const i = places[at % places.length]!;
    if (kind === "drop") return text.slice(0, i) + text.slice(i + 1);
    if (kind === "add") return text.slice(0, i) + letter + text.slice(i);
    return text.slice(0, i) + text.charAt(i + 1) + text.charAt(i) + text.slice(i + 2);
  }

  const found = (names: { face: string; prior: number | null }[]): Partial<Candidates> => {
    const byPrior = names.toSorted((a, b) => (a.prior ?? Infinity) - (b.prior ?? Infinity));
    const row = ({ face, prior }: (typeof names)[number], namedRank: number) =>
      nameRow(face, { prior, namedRank });
    return { pool: byPrior.map((name, n) => ({ row: row(name, n), score: 1, firstWord: null })) };
  };

  const popular = fc.integer({ min: 1, max: 100 });
  const obscure = fc.option(fc.integer({ min: 20_000, max: 40_000 }));

  // LOC-108: `poner` didn't list Ponder first, nor `counterpell` Counterspell.
  it("list the well-known one first, though the other is a little closer", () => {
    fc.assert(
      fc.property(typedNames, slip, slip, popular, obscure, (typed, a, b, low, high) => {
        const [known, rare] = [slipped(typed, a), slipped(typed, b)];
        // A letter doubled or halved is hardly a slip.
        fc.pre(known !== rare && ![typed, known, rare].some((text) => /(.)\1/.test(text)));
        const names = [
          { face: rare, prior: high },
          { face: known, prior: low },
        ];
        expect(facesListed(typed, found(names))).toEqual([known, rare]);
      }),
      runs(300),
    );
  });

  it("never list a name lower for being better known", () => {
    const priors = fc.option(fc.integer({ min: 0, max: 40_000 }), { freq: 8 });
    const names = fc.array(fc.tuple(fc.array(slip, { minLength: 1, maxLength: 3 }), priors), {
      minLength: 2,
      maxLength: 8,
    });
    fc.assert(
      fc.property(typedNames, names, fc.nat(), fc.nat(), (typed, others, which, better) => {
        const list = others.map(([slips, prior]) => ({
          face: slips.reduce(slipped, typed),
          prior,
        }));
        fc.pre(new Set(list.map(({ face }) => face)).size === list.length);
        const { face, prior } = list[which % list.length]!;
        const risen = better % ((prior ?? 40_000) + 1);
        const before = facesListed(typed, found(list));
        const after = facesListed(
          typed,
          found(list.map((name) => (name.face === face ? { face, prior: risen } : name))),
        );
        expect(before).toContain(face);
        expect(after.indexOf(face)).toBeLessThanOrEqual(before.indexOf(face));
      }),
      runs(300),
    );
  });
});

function firstDifference(a: number[], b: number[]): number {
  const at = a.findIndex((value, i) => value !== b[i]);
  return at < 0 ? 0 : a[at]! - b[at]!;
}
