import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { extrasCheck } from "@/db/search/extras";
import { readSearch } from "@/lib/search/reader";
import { searchWords } from "@/lib/search/words";
import { runs } from "./runs";
import {
  copyOf,
  emptyCatalogue,
  fill,
  found,
  idsOf,
  madePrinting,
  printingIdOf,
  undone,
  type MadePrinting,
  type MadeSet,
} from "./sql-results-catalogue";
import { databaseRuns } from "./sql-results-model";

// Which words show extras, as measured on Scryfall. Spelled out here, so a word lost
// from the search's own lists fails.

// `is:` words, by every spelling.
const SHOWING_IS_WORDS = [
  ...["token", "artseries", "planar", "dfc", "doublesided", "oversized", "playtest", "thick"],
  ...["surgefoil", "surge", "glossy", "draculaseries", "extra", "fbb", "watermark"],
  ...["flavorname", "related", "back", "tcgplayer", "cardmarket"],
];

// When a term shows extras: whatever signs come before it, only where it isn't negated
// overall, only with a minus sign of its own, or never.
type When = "always" | "asked for" | "own minus" | "typed minus" | "never";
type Kind = "s" | "b" | "g";
interface Word {
  text: string;
  when: When;
  // A set word leaves it to the sets it names.
  set?: Kind;
}

const each = <T>(...values: T[]) => fc.constantFrom(...values);
const wordOf = (when: When, ...parts: fc.Arbitrary<string>[]) =>
  fc.tuple(...parts).map((typed): Word => ({ text: typed.join(""), when }));
const equals = each(":", "=");
const cn = each("cn", "number", "collector", "collectornumber");
const showing = fc.oneof(
  wordOf("always", each("wm", "watermark"), equals, each("izzet", "nothing", '"x y"', "token")),
  wordOf("always", each("a", "artist"), equals, each("guay", "zzzzq", '"mark poole"')),
  wordOf("always", each("layout"), equals, each("token", "normal", "split")),
  wordOf("always", each("name:", "name="), each("/goblin/", "/^x/", "/./")),
  wordOf("always", each("is:", "has:", "not:", "is="), each(...SHOWING_IS_WORDS)),
  wordOf("always", cn, equals, each('"5"', '"84a"', '"zzz"', '"x"', "t1", "J22-9", "★")),
  wordOf("own minus", cn, equals, each("5", "05", "1.5", "x", "*", "pow")),
  // Without its minus sign cn:84a is cn:84 and the name word a.
  wordOf("typed minus", cn, equals, each("84a", "1★")),
  wordOf("asked for", each("t:", "type:", "t="), each("token", "Emblem", "plane", '"card"')),
  wordOf("asked for", each("t:"), each("phenomenon", "SCHEME", "vanguard")),
  wordOf("asked for", each("border:silver", "border=SILVER", "is:funny", "has:funny")),
);
const silent = fc.oneof(
  wordOf("never", each("goblin", "name:bird", '!"bird"', "o:/./", "t:/token/", "o:token")),
  wordOf("never", each("t:tok", 't:"token creature"', "border:black", "artists>=1", "c:r")),
  wordOf("never", cn, each(">", "<=", "!="), each("5", "1.5")),
  wordOf("never", each("is:", "has:", "not:"), each("foil", "reprint", "commander", "artist")),
  // A comparison the word doesn't take makes the whole term a name word.
  wordOf("never", each("t", "wm", "a", "layout", "is", "border"), each(">", "<"), each("token")),
  wordOf("never", each("s", "b", "g"), each(">", "<", "!="), each("dmu")),
);
const setWord = fc
  .tuple(
    each<[string, Kind]>(["s", "s"], ["e", "s"], ["set", "s"], ["b", "b"], ["group", "g"]),
    equals,
  )
  .map(([[typed, set], sign]): Word => ({ text: `${typed}${sign}dmu`, when: "never", set }));

type Tree = { minus: boolean } & ({ word: Word } | { join: " " | " or "; parts: Tree[] });
const minus = each(false, false, true);
const treeOf = (word: fc.Arbitrary<Word>) =>
  fc.letrec<{ tree: Tree }>((tie) => ({
    tree: fc.oneof(
      { maxDepth: 3, withCrossShrink: true },
      { weight: 2, arbitrary: fc.record({ minus, word }) },
      {
        weight: 1,
        arbitrary: fc.record({
          minus,
          join: each(" " as const, " or " as const),
          parts: fc.array(tie("tree"), { minLength: 1, maxLength: 3 }),
        }),
      },
    ),
  })).tree;
const words = fc.oneof(
  { weight: 1, arbitrary: showing },
  { weight: 3, arbitrary: silent },
  { weight: 1, arbitrary: setWord },
);

function textOf(tree: Tree): string {
  const sign = tree.minus ? "-" : "";
  if ("word" in tree) return sign + tree.word.text;
  const inside = tree.parts.map(textOf).join(tree.join);
  return `${sign}(${inside})`;
}

interface Placed {
  word: Word;
  typed: boolean;
  own: boolean;
  negated: boolean;
}
// Each word with the minus signs on it: the one typed, its own, which brackets round it
// alone share, and all of them.
function placed(tree: Tree, outside = false, alone = false): Placed[] {
  const own = tree.minus !== alone;
  if ("word" in tree) {
    return [{ word: tree.word, typed: tree.minus, own, negated: own !== outside }];
  }
  const [only, ...rest] = tree.parts;
  if (rest.length === 0) return placed(only!, outside, own);
  return tree.parts.flatMap((part) => placed(part, own !== outside));
}
const shows = ({ word, typed, own, negated }: Placed) =>
  word.when === "always" ||
  (word.when === "asked for" && !negated && !word.text.startsWith("not")) ||
  (word.when === "own minus" && own) ||
  (word.when === "typed minus" && typed);

const checked = (text: string) => {
  const reading = readSearch(text);
  if (!("root" in reading) || !reading.root) throw new Error(`${text}: no reading`);
  return extrasCheck(reading.root);
};

describe("the terms that show extras", () => {
  it("show them for the whole search wherever they stand, and no other term does (#98, #159, #160, #162, #169, LOC-34, LOC-134, LOC-138)", () => {
    fc.assert(
      fc.property(treeOf(words), (tree) => {
        const all = placed(tree);
        const expected = all.some(shows) || all.flatMap(({ word }) => word.set ?? []);
        const check = checked(textOf(tree));
        expect(check === true || check.map(({ kind }) => kind), textOf(tree)).toEqual(expected);
      }),
      runs(1_000),
    );
  });

  // Every is: word the search knows, by every spelling, prefix and sign.
  it("are, of the is: words, the measured ones and is:funny without a minus sign, however spelled (#163, #605, #621, #623)", () => {
    const spellings = Object.entries(searchWords.is!.values!).flatMap(([value, spec]) =>
      spec.noData ? [] : [value, ...(spec.aliases ?? [])],
    );
    expect(spellings).toEqual(expect.arrayContaining(SHOWING_IS_WORDS));
    const wrong = [];
    for (const spelling of spellings) {
      for (const prefix of ["is:", "is=", "has:", "not:"]) {
        for (const sign of ["", "-"]) {
          const funny = spelling === "funny" && (prefix === "not:") === (sign === "-");
          const expected = SHOWING_IS_WORDS.includes(spelling) || funny;
          const text = `${sign}${prefix}${spelling}`;
          if ((checked(text) === true) !== expected) wrong.push(text);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

const here = emptyCatalogue();

describe("a search that names extras", () => {
  // Two sets with a nickname, and two without.
  const NAMES: Record<string, { name: string; nickname?: string }> = {
    dmu: { name: "Dominaria United" },
    afr: { name: "Adventures in the Forgotten Realms", nickname: "dnd" },
    "2ed": { name: "Unlimited Edition", nickname: "unlimited" },
    tdm: { name: "Tarkir: Dragonstorm" },
  };
  const CODES = Object.keys(NAMES);
  const squashed = (name: string) => name.toLowerCase().replace(/[ :]/g, "");
  const spellings = CODES.flatMap((code) => {
    const { name, nickname } = NAMES[code]!;
    // A name typed whole finds no set where it holds a colon, as on Scryfall.
    const whole = { typed: `"${name}"`, code: name.includes(":") ? "" : code };
    const others = [code, code.toUpperCase(), squashed(name), ...(nickname ? [nickname] : [])];
    return [whole, ...others.map((typed) => ({ typed, code }))];
  });
  const setSpec = fc.record({
    block: each(null, null, "blk"),
    parent: each(null, null, ...CODES),
    extra: each(true, false, false),
    missing: each(false, false, false, true),
  });
  type Sets = (MadeSet & { extra: boolean })[];

  // The sets a word names, then those of their block or group.
  const setsShown = (sets: Sets, kind: Kind, { typed, code }: (typeof spellings)[number]) => {
    const current = sets.filter((set) => !set.missing);
    const isCode = typed.toLowerCase() === code;
    if (kind === "s") return isCode ? sets.filter((set) => set.code === code) : [];
    return current
      .filter((set) => set.code === code)
      .flatMap(({ block, parent }) =>
        current.filter((set) => {
          const near = [code, parent].filter((each) => each !== null);
          if (kind === "g") return near.includes(set.code) || near.includes(set.parent!);
          return block === null ? near.includes(set.code) : set.block === block;
        }),
      );
  };

  it("finds the same as with include:extras, and any other search finds that less the extras; b: and g: name a set's extras by any name, s: by its code (#98, #167)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(setSpec, setSpec, setSpec, setSpec),
        fc.array(
          fc.oneof(
            { weight: 1, arbitrary: fc.record({ tree: treeOf(words.filter(({ set }) => !set)) }) },
            {
              weight: 3,
              arbitrary: fc.record({
                kind: each<Kind>("s", "b", "g"),
                sign: each("", "-"),
                named: each(...spellings),
              }),
            },
          ),
          { minLength: 6, maxLength: 6 },
        ),
        async (specs, asked) => {
          const sets: Sets = specs.map((spec, n) => ({
            ...spec,
            ...{ code: CODES[n]!, name: NAMES[CODES[n]!]!.name, type: "expansion" },
          }));
          const extras: string[] = [];
          const printings: MadePrinting[] = sets.flatMap(({ code, extra }, n) => {
            const plain = madePrinting(printingIdOf(2 * n), 2 * n, { set: code });
            if (!extra) return [plain];
            const token = madePrinting(printingIdOf(2 * n + 1), 2 * n + 1, {
              ...{ set: code, layout: "token", collector_number: "2" },
            });
            extras.push(token.id);
            return [plain, token];
          });
          await undone(here.database, async (tx) => {
            await fill(tx, { sets, printings });
            for (const ask of asked) {
              // `game:paper or` finds every printing, so any extra left out shows.
              const word =
                "tree" in ask ? textOf(ask.tree) : `${ask.sign}${ask.kind}:${ask.named.typed}`;
              const text = `(game:paper or ${word}) unique:prints include:unstocked`;
              const shown =
                "tree" in ask
                  ? placed(ask.tree).some(shows)
                  : setsShown(sets, ask.kind, ask.named).some(({ extra }) => extra);
              const every = idsOf(await found(tx, `${text} include:extras`));
              expect(every.length, text).toBe(printings.length);
              const expected = every.filter((id) => shown || !extras.includes(id));
              expect(idsOf(await found(tx, text)), text).toEqual(expected);
            }
          });
        },
      ),
      databaseRuns(10),
    );
  });
});

describe("a comparison a word doesn't take", () => {
  // Each with the name word it is. Read as its own word, the first shows extras, kw
  // warns of an unknown keyword and usd asks about copies.
  const TERMS: [string, string][] = [
    ["t>token", "ttoken"],
    ["type<emblem", "typeemblem"],
    ["kw<fly", "kwfly"],
    ["usd>abc", "usdabc"],
    ["shopprice<abc", "shoppriceabc"],
    ["wm>izzet", "wmizzet"],
    ["is<foil", "isfoil"],
    ["lang>ja", "langja"],
  ];
  const beside = ["game:paper", "is:foil", "-is:foil", "usd<5", "t:elf", "lang:en"];

  it("makes the term a name word in every way: what it finds, the copies, the extras and the warnings (LOC-138)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            word: fc.nat(TERMS.length - 1),
            token: each(false, false, true),
            finish: each("nonfoil" as const, "foil" as const),
            stocked: each(true, true, false),
          }),
          { minLength: 1, maxLength: 16 },
        ),
        fc.array(
          fc.record({
            term: each(...TERMS),
            sign: each("", "-"),
            other: each(...beside),
            join: each(" ", " or "),
          }),
          { minLength: 5, maxLength: 5 },
        ),
        async (specs, asked) => {
          const printings = specs.map(({ word, token }, n) =>
            madePrinting(printingIdOf(n), n, {
              name: `${TERMS[word]![1]} ${n}`,
              type_line: "Creature — Elf",
              layout: token ? "token" : "normal",
              finishes: ["nonfoil", "foil"],
            }),
          );
          const stock = specs.flatMap(({ finish, stocked }, n) =>
            stocked ? [copyOf(printings[n]!.id, "test-downtown", { finish })] : [],
          );
          await undone(here.database, async (tx) => {
            await fill(tx, { printings, stock });
            for (const { term, sign, other, join } of asked) {
              const [typed, plain] = term.map((word) =>
                found(tx, `(${other}${join}${sign}${word}) include:unstocked`),
              );
              expect(await typed, `${other}${join}${sign}${term[0]}`).toEqual(await plain);
            }
          });
        },
      ),
      databaseRuns(10),
    );
  });
});
