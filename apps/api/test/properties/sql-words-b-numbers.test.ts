import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Finish } from "@/db/schema";
import { loadShops } from "@/db/shops";
import { loadPrices, loadPrintings, loadStock, testShops } from "../search-fixtures";
import { syntheticId } from "../scryfall-fixtures";
import { runs } from "./runs";
import {
  artIdOf,
  compareDecimals,
  COMPARISONS,
  found,
  holds,
  insertPrintings,
  listed,
  oracleIdOf,
  printing,
  searchEngines,
  undone,
  type Compared,
  type Fields,
  type Found,
} from "./sql-words-b";

// A stat as printed, with the number a search compares, or null for one that has none.
const STATS: Record<string, string | null> = {
  "-1": "-1",
  "0": "0",
  ".5": "0.5",
  "1": "1",
  "+1": "1",
  "1.5": "1.5",
  "2": "2",
  "3": "3",
  "84": "84",
  "2020": "2020",
  "*": "0",
  X: "0",
  "?": "0",
  "*²": "0",
  "1+*": "1",
  "7-*": "7",
  "∞": "Infinity",
  "1d4+1": null,
};

interface Face {
  power?: string | undefined;
  toughness?: string | undefined;
  loyalty?: string | undefined;
  cmc?: number | undefined;
}

interface Copy {
  shop: number;
  finish: Finish;
  lang: string;
  price: string | null;
}

interface Made {
  n: number;
  card: number;
  name: string;
  set: string;
  number: string;
  released: string;
  layout: string;
  faceLayouts: (string | undefined)[];
  // The card's own stats, then each face's.
  own: Face;
  faces: Face[];
  mana: string[];
  edhrec: number | null;
  artists: number;
  art: number | null;
  variation: boolean;
  lang: string;
  finishes: Finish[];
  prices: Partial<Record<Finish, string>>;
  copies: Copy[];
}

const made = (n: number, changes: Partial<Made> = {}): Made => ({
  ...{ n, card: n, name: `Card ${n}`, set: "one", number: `${n}`, released: "2019-05-05" },
  ...{ layout: "normal", faceLayouts: [], own: { cmc: 1 }, faces: [], mana: [], edhrec: null },
  ...{ artists: 1, art: null, variation: false, lang: "en", finishes: ["nonfoil", "foil"] },
  ...{ prices: {}, copies: [] },
  ...changes,
});

const stored = (each: Made): Fields =>
  printing(each.n, {
    oracle_id: oracleIdOf(each.card),
    ...{ name: each.name, set: each.set, collector_number: each.number, lang: each.lang },
    set_id: syntheticId(each.set === "one" ? 0x3_0000 : 0x3_0001),
    ...{ released_at: each.released, layout: each.layout, finishes: each.finishes },
    ...{ cmc: undefined, ...each.own },
    ...(each.faces.length > 0 && {
      card_faces: each.faces.map((face, k) => ({
        ...{ name: each.name, type_line: "Creature", oracle_text: "", colors: [] },
        ...{ layout: each.faceLayouts[k], ...face },
      })),
    }),
    produced_mana: each.mana.length > 0 ? each.mana : undefined,
    edhrec_rank: each.edhrec ?? undefined,
    artist_ids: Array.from({ length: each.artists }, (_, k) => syntheticId(0x4_0000 + k)),
    illustration_id: each.art === null ? undefined : artIdOf(each.art),
    variation: each.variation,
  });

// The shops a search counts, by the text a search may name each with, and one it doesn't.
const SHOPS = ["downtown", "midtown", "okc", "unlisted"];
const UNLISTED = 3;
const FINISHES: Finish[] = ["nonfoil", "foil", "etched"];

const stats = fc.option(fc.constantFrom(...Object.keys(STATS)), { nil: undefined, freq: 3 });
const manaValue = fc.constantFrom(0, 0.5, 1, 1.5, 2, 3, 7, 84);
// Prices a cent either side of a stat, as well as on one.
const PRICES = ["0.01", "0.49", "0.50", "0.51", "0.99", "1.00", "1.01", "1.50", "2.00", "3.01"];
const price = fc.constantFrom(...PRICES, "84.00", "2020.00");
const face = fc.record({ power: stats, toughness: stats, loyalty: stats });
const mixed: fc.Arbitrary<Partial<Made>> = fc
  .record({
    card: fc.integer({ min: 9_000, max: 9_030 }),
    set: fc.constantFrom("one", "two", "thr"),
    number: fc.constantFrom("1", "2a", "T1", "0-1", "084", "2020", "★", "118†", "J22-493"),
    released: fc.constantFrom("2019-05-05", "2020-01-01", "2020-12-31"),
    own: fc.tuple(face, manaValue).map(([own, cmc]) => ({ ...own, cmc })),
    faces: fc
      .constantFrom(0, 0, 2)
      .chain((count) => fc.array(face, { minLength: count, maxLength: count })),
    // A reversible card's sides each have a mana value, and the card none.
    sides: fc.option(fc.tuple(manaValue, manaValue), { nil: undefined, freq: 3 }),
    edhrec: fc.constantFrom(null, 1, 2, 3, 84, 2020),
    artists: fc.nat(3),
    art: fc.option(fc.nat(4), { freq: 3 }),
    variation: fc.boolean(),
    lang: fc.constantFrom("en", "ja"),
    finishes: fc.constantFrom<Finish[]>(
      ...([["nonfoil"], ["foil"], ["etched"], ["foil", "etched"], FINISHES] as Finish[][]),
    ),
    prices: fc.record({ nonfoil: price, foil: price, etched: price }, { requiredKeys: [] }),
    copies: fc.oneof(
      { weight: 2, arbitrary: fc.constant<Copy[]>([]) },
      {
        weight: 3,
        arbitrary: fc.uniqueArray(
          fc.record({
            shop: fc.nat(3),
            finish: fc.constantFrom(...FINISHES),
            lang: fc.constantFrom("en", "ja"),
            price: fc.option(price, { freq: 4 }),
          }),
          { maxLength: 3, selector: ({ shop, finish, lang }) => `${shop} ${finish} ${lang}` },
        ),
      },
    ),
  })
  .map(({ sides, ...each }) =>
    sides
      ? {
          ...each,
          own: { ...each.own, cmc: undefined },
          faces: sides.map((cmc, k) => ({ ...each.faces[k], cmc })),
          layout: "reversible_card",
        }
      : each,
  );

// The same every run, so one daemon answers for them all.
const drawn = <T>(arbitrary: fc.Arbitrary<T>, count: number) =>
  fc.sample(arbitrary, { numRuns: count, seed: 1 });

// Every way the card, its first face and its second can have a power and a toughness,
// each its own, so a total shows whose it is.
const OWN_STATS = [
  ["1", "20"],
  ["300", "4000"],
  ["50000", "600000"],
] as const;
const presence = Array.from({ length: 64 }, (_, bits) => {
  const [own, ...faces] = OWN_STATS.map(([power, toughness], k) => ({
    power: (bits >> (2 * k)) & 1 ? power : undefined,
    toughness: (bits >> (2 * k + 1)) & 1 ? toughness : undefined,
  }));
  return made(1_000 + bits, { own: { ...own, cmc: 1 }, ...(bits >> 2 !== 0 && { faces }) });
});

const KINDS_OF_MANA = ["W", "U", "B", "R", "G", "C"];
const producers = Array.from({ length: 64 }, (_, bits) =>
  made(2_000 + bits, { mana: KINDS_OF_MANA.filter((_, k) => (bits >> k) & 1) }),
);

// Scryfall's layouts (https://scryfall.com/docs/api/layouts).
const LAYOUTS = [
  ...["normal", "split", "flip", "transform", "modal_dfc", "meld", "leveler", "class", "case"],
  ...["saga", "adventure", "prepare", "mutate", "prototype", "battle", "planar", "scheme"],
  ...["vanguard", "token", "double_faced_token", "emblem", "augment", "host", "art_series"],
  ...["reversible_card", "front_card"],
];
const laidOut = LAYOUTS.flatMap((layout, k) => [
  made(3_000 + 3 * k, { layout }),
  // On either face of a card laid out as another.
  made(3_001 + 3 * k, { layout: "reversible_card", faces: [{}, {}], faceLayouts: [layout] }),
  made(3_002 + 3 * k, {
    layout: LAYOUTS[(k + 1) % LAYOUTS.length]!,
    faces: [{}, {}],
    faceLayouts: ["normal", layout],
  }),
]);

// Names that hold a number word, or most of one.
const NAMES = [
  ...["Abrupt Decay", "Empower the Sun", "Power Plant", "Loyal Cathar", "Touch of Moonglove"],
  ...["Famous Dragon", "Mac Nulty", "Yearling Drake", "Blueprints", "Setsuna", "Artists' Row"],
  ...["Ptarmigan 1", "Mv 9", "Collector Ouphe", "Fedhrec", "Powtou", "Pow", "Pow. Wow"],
];
const named = NAMES.map((name, k) => made(4_000 + k, { name }));

// Printings of one day, in sets of their own.
const SAME_DAY = "2026-10-19";
const collectorNumbers = fc.oneof(
  fc.constantFrom("1", "2", "9", "10", "63", "184", "305", "J22-493", "TDC-217", "84a", "a84"),
  fc.constantFrom("001", "★", "†", "118", "118†", "118†s", "118s", "118-", "118A", "é", "Z"),
  // A run of digits past 2,147,483,647 fails every new: search, so these are cut up.
  fc.constantFrom("999999999-999999999-999999999", "1111-".repeat(7), "a-b", "T"),
  fc
    .array(fc.constantFrom("0", "1", "2", "9", "-", "a", "B", "★", "†"), {
      minLength: 1,
      maxLength: 5,
    })
    .map((letters) => letters.join("")),
);
const sameDay = drawn(
  fc.uniqueArray(collectorNumbers, { minLength: 90, maxLength: 90, size: "max" }),
  1,
)[0]!.map((number, k) =>
  made(5_000 + k, { number, set: k % 3 === 0 ? "nma" : "nmb", released: SAME_DAY }),
);

const PRINTINGS: Made[] = [
  ...drawn(mixed, 150).map((changes, k) => made(1 + k, changes)),
  ...[...presence, ...producers, ...laidOut, ...named, ...sameDay],
];

const engines = searchEngines("test/properties/sql-words-b-numbers.test.ts", async (database) => {
  const { db } = database;
  for (const [k, code] of ["one", "two", "thr", "nma", "nmb"].entries()) {
    const set = { id: syntheticId(0x3_0000 + k), code, name: code, set_type: "expansion" };
    const icon = "https://svgs.scryfall.io/sets/default.svg";
    const data = JSON.stringify({ ...set, digital: false, icon_svg_uri: icon });
    await db.execute(sql`INSERT INTO card_set (data) VALUES (${data}::text::jsonb)`);
  }
  // Scryfall can stop listing a finish we hold a price for. The price import takes none for
  // a finish not listed, so they are loaded while each printing has all three.
  await insertPrintings(
    db,
    PRINTINGS.map((each) => stored({ ...each, finishes: FINISHES })),
  );
  await loadPrices(
    database,
    PRINTINGS.flatMap(({ n, prices }) =>
      FINISHES.flatMap((finish) => {
        const each = prices[finish];
        return each === undefined ? [] : [{ scryfallId: syntheticId(n), finish, price: each }];
      }),
    ),
  );
  const data = JSON.stringify(PRINTINGS.map(stored));
  await db.execute(sql`UPDATE card_printing SET data = each.value
    FROM jsonb_array_elements(${data}::text::jsonb) AS each
    WHERE scryfall_id = (each.value->>'id')::uuid`);
  await loadPrintings(database, []);
  await loadShops(db, testShops);
  await loadStock(
    database,
    PRINTINGS.flatMap(({ n, copies }) =>
      copies.map(({ shop, finish, lang, price: shopPrice }) => ({
        ...{ shop: testShops[shop]!.slug, scryfallId: syntheticId(n) },
        ...{ finish, lang, shopPrice },
      })),
    ),
  );
});

// What the words say of a printing on its own, or of one copy of it at a shop.
interface View {
  of: Made;
  copy?: Copy;
}

const SIDES = {
  pow: ["pow", "power"],
  tou: ["tou", "toughness"],
  pt: ["pt", "powtou"],
  loy: ["loy", "loyalty"],
  mv: ["mv", "manavalue", "cmc"],
};
type Side = keyof typeof SIDES;

const statOf = (text: string | undefined): string | null => {
  if (text === undefined) return null;
  return text in STATS ? STATS[text]! : text;
};
const known = (values: (string | null | undefined)[]) =>
  values.filter((value): value is string => value !== null && value !== undefined);

const plus = (a: string, b: string) => {
  if (a === "Infinity" || b === "Infinity") return "Infinity";
  return String(Number(a) + Number(b));
};

function valuesOf(side: Side, { own, faces }: Made): string[] {
  const everywhere = [own, faces[0] ?? {}, faces[1] ?? {}];
  if (side === "mv") {
    const values = own.cmc === undefined ? faces.map(({ cmc }) => cmc) : [own.cmc];
    return known(values.map((value) => (value === undefined ? null : String(value))));
  }
  if (side === "pow") return known(everywhere.map(({ power }) => statOf(power)));
  if (side === "tou") return known(everywhere.map(({ toughness }) => statOf(toughness)));
  if (side === "loy") return known(everywhere.map(({ loyalty }) => statOf(loyalty)));
  // The card's own total, else its first face's, never a mix or a back's.
  const totals = everywhere.slice(0, 2).map(({ power, toughness }) => {
    const [p, t] = [statOf(power), statOf(toughness)];
    return p === null || t === null ? null : plus(p, t);
  });
  return known(totals).slice(0, 1);
}

const printingsOf = new Map<number, Made[]>();
for (const each of PRINTINGS) {
  printingsOf.set(each.card, [...(printingsOf.get(each.card) ?? []), each]);
}
const listedPrice = ({ finishes, prices }: Made, finish: Finish) =>
  finishes.includes(finish) ? prices[finish] : undefined;
const digitsOf = (number: string) => number.replace(/[^0-9]/g, "").replace(/^0+(?=\d)/, "");
const distinct = (values: unknown[]) => new Set(values).size;

const NUMBER_WORDS: Record<string, { spellings: string[]; number(view: View): Numbers }> = {
  ...Object.fromEntries(
    (Object.keys(SIDES) as Side[]).map((side) => [
      side,
      { spellings: SIDES[side], number: ({ of }: View) => valuesOf(side, of) },
    ]),
  ),
  usd: {
    spellings: ["usd"],
    number: ({ of, copy }) =>
      copy
        ? known([listedPrice(of, copy.finish)])
        : known(FINISHES.map((finish) => listedPrice(of, finish))).slice(0, 1),
  },
  usdfoil: {
    spellings: ["usdfoil", "foilusd"],
    number: ({ of }) => known([listedPrice(of, "foil")]),
  },
  shopprice: { spellings: ["shopprice"], number: ({ copy }) => copy && known([copy.price]) },
  cn: {
    spellings: ["cn", "number", "collector", "collectornumber"],
    number: ({ of }) => [digitsOf(of.number) || "0"],
  },
  year: { spellings: ["year"], number: ({ of }) => [of.released.slice(0, 4)] },
  edhrec: {
    spellings: ["edhrec", "edhrecrank"],
    number: ({ of }) => (of.edhrec === null ? [] : [String(of.edhrec)]),
  },
  artists: { spellings: ["artists"], number: ({ of }) => [String(of.artists)] },
  ...Object.fromEntries(
    ["prints", "paperprints"].map((word) => [
      word,
      { spellings: [word], number: ({ of }: View) => [String(counted(of).length)] },
    ]),
  ),
  ...Object.fromEntries(
    ["sets", "papersets"].map((word) => [
      word,
      {
        spellings: [word],
        number: ({ of }: View) => [String(distinct(counted(of).map(({ set }) => set)))],
      },
    ]),
  ),
  illustrations: {
    spellings: ["illustrations"],
    number: ({ of }) => {
      const arts = printingsOf.get(of.card)!.flatMap(({ art }) => art ?? []);
      return [String(distinct(arts))];
    },
  },
};
// Undefined where only a shop's copy has the number.
type Numbers = string[] | undefined;
function counted(of: Made): Made[] {
  return printingsOf.get(of.card)!.filter(({ variation }) => !variation);
}

type Truth = boolean | undefined;
const not = (truth: Truth): Truth => (truth === undefined ? undefined : !truth);

const someMeet = (left: Numbers, comparison: Compared, right: string[]): Truth =>
  left?.some((a) => right.some((b) => holds(comparison, compareDecimals(a, b))));

// A printing is found when the search is true of the printing itself or of one copy of it
// at a listed shop.
const findsWhere = (test: (view: View) => Truth): number[] =>
  PRINTINGS.filter((of) => {
    const atShops = of.copies.filter(({ shop }) => shop !== UNLISTED);
    const views: View[] = [{ of }, ...atShops.map((copy) => ({ of, copy }))];
    return views.some((view) => test(view) === true);
  }).map(({ n }) => n);

const words = Object.keys(NUMBER_WORDS);
const COPY_WORDS = ["usd", "shopprice"];
const readsCopies = (word: string) => COPY_WORDS.includes(word);

const anyCase = (word: string) =>
  fc.constantFrom(word, word, word.toUpperCase(), word[0]!.toUpperCase() + word.slice(1));
const spelled = (spellings: readonly string[]) => fc.constantFrom(...spellings).chain(anyCase);
const comparisons = fc.constantFrom(...COMPARISONS);

const FLIPPED: Record<Compared, Compared> = {
  ...{ ":": ":", "=": "=", "!=": "!=" },
  ...{ "<": ">", "<=": ">=", ">": "<", ">=": "<=" },
};

async function expectEach(cases: { word: string; text: string; expected: Found }[]) {
  const [copies, facts] = [true, false].map((readsCopy) =>
    cases
      .filter(({ word }) => readsCopies(word) === readsCopy)
      .map(({ text, expected }) => [text, expected] as const),
  );
  await engines.expectFound(facts!);
  await engines.expectFound(copies!, { copies: true });
}

describe("a number word", () => {
  // A number as typed, with the number Scryfall reads from it.
  const digits = fc.oneof(
    fc.constantFrom("0", "1", "2", "3", "84", "2020", "00012", "22493", "1000000000000"),
    fc.nat(130).map(String),
  );
  const typedNumbers = fc.oneof(
    fc
      .record({
        minus: fc.constantFrom("", "", "-"),
        whole: digits,
        fraction: fc.constantFrom("", "", "0", "00", "01", "5", "50", "49", "4999999999999", "51"),
        // Scryfall reads the first number of a run of digits and dots.
        rest: fc.constantFrom("", "", "", ".5", "..1"),
      })
      .map(({ minus, whole, fraction, rest }) => {
        const typed = `${minus}${whole}${fraction && `.${fraction}`}${fraction && rest}`;
        const number = `${minus}${whole}.${fraction || "0"}`;
        return { typed, number };
      }),
    fc.constantFrom(
      ...[".5", "-.5", "5.", "2461449600", "-2461449600.0"].map((typed) => ({
        typed,
        number: typed.replace(/\.$/, ".0").replace(/^(-?)\./, "$10."),
      })),
      ...["*", "x", "Y", "z", ".", "-.", "..5"].map((typed) => ({ typed, number: "0" })),
    ),
  );
  // Scryfall ignores a number past this one either side of 0.
  const outOfRange = (number: string) => compareDecimals(number.replace("-", ""), "2461449600") > 0;

  it("finds the printings whose number fits the one typed, exactly, with every comparison (#40, #559)", async () => {
    const searches = fc.array(
      fc.constantFrom(...words, "cn", "usdfoil").chain((word) =>
        fc.record({
          word: fc.constant(word),
          spelling: spelled(NUMBER_WORDS[word]!.spellings),
          comparison: comparisons,
          value: typedNumbers,
          negated: fc.boolean(),
        }),
      ),
      { minLength: 20, maxLength: 20 },
    );
    await fc.assert(
      fc.asyncProperty(searches, async (batch) => {
        await expectEach(
          batch.map(({ word, spelling, comparison, value: { typed, number }, negated }) => {
            const text = `${negated ? "-" : ""}${spelling}${comparison}${typed}`;
            if (outOfRange(number)) {
              const reason = `${word}: "${typed}" is out of range`;
              return { word, text, expected: { printings: "all-ignored", warnings: [reason] } };
            }
            const meets = (view: View) =>
              someMeet(NUMBER_WORDS[word]!.number(view), comparison, [number]);
            const finds = findsWhere((view) => (negated ? not(meets(view)) : meets(view)));
            return { word, text, expected: found(finds) };
          }),
        );
      }),
      {
        ...runs(6),
        examples: [
          [
            [
              {
                word: "cn",
                spelling: "cn",
                comparison: ">=",
                value: { typed: "-1", number: "-1" },
              },
              {
                ...{ word: "cn", spelling: "cn", comparison: "<" },
                value: { typed: "83.5", number: "83.5" },
              },
              {
                ...{ word: "usdfoil", spelling: "foilusd", comparison: "<" },
                value: { typed: "5", number: "5" },
              },
            ].map((each) => ({ ...each, comparison: each.comparison as Compared, negated: false })),
          ],
        ],
      },
    );
  });

  it("compares its number with every value of the stat typed, on any face, and the same turned round (#559, #628)", async () => {
    // Every word by every stat, each by one of its spellings and a comparison.
    const pairs = words.flatMap((word) =>
      (Object.keys(SIDES) as Side[]).map((side) => ({ word, side })),
    );
    const searches = fc.tuple(
      ...pairs.map(({ word, side }) =>
        fc.record({
          ...{ word: fc.constant(word), side: fc.constant(side), comparison: comparisons },
          ...{ left: spelled(NUMBER_WORDS[word]!.spellings), right: spelled(SIDES[side]) },
          negated: fc.boolean(),
        }),
      ),
    );
    await fc.assert(
      fc.asyncProperty(searches, async (every) => {
        await expectEach(
          every.flatMap(({ word, side, comparison, left, right, negated }) => {
            const minus = negated ? "-" : "";
            const text = `${minus}${left}${comparison}${right}`;
            if (word === side) {
              const reason = `${word}: the two sides compare the same stat`;
              return [{ word, text, expected: { printings: "all-ignored", warnings: [reason] } }];
            }
            const meets = (view: View) =>
              someMeet(NUMBER_WORDS[word]!.number(view), comparison, valuesOf(side, view.of));
            const expected = found(
              findsWhere((view) => (negated ? not(meets(view)) : meets(view))),
            );
            // Only a stat or the mana value can stand on the left of a stat word's own term.
            return word in SIDES
              ? [
                  { word, text, expected },
                  { word, text: `${minus}${right}${FLIPPED[comparison]}${left}`, expected },
                ]
              : [{ word, text, expected }];
          }),
        );
      }),
      runs(2),
    );
  });

  it("takes pt as the card's own power and toughness, else its first face's, never a mix or a back's (#161)", async () => {
    // Every total some power and some toughness make, over every way a printing can have them.
    const totals = OWN_STATS.flatMap(([power]) =>
      OWN_STATS.map(([, toughness]) => plus(power, toughness)),
    );
    const searches = [...totals, "0"].flatMap((total) =>
      COMPARISONS.flatMap((comparison) =>
        ["", "-"].map((minus): [string, Found] => {
          const meets = ({ of }: View) => someMeet(valuesOf("pt", of), comparison, [total]);
          const finds = findsWhere((view) => (minus ? not(meets(view)) : meets(view)));
          return [`${minus}pt${comparison}${total}`, found(finds)];
        }),
      ),
    );
    await engines.expectFound(searches);
  });

  it("is searched as a name when its value is quoted, but with : or =, which ignore it (LOC-26)", async () => {
    const fold = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
    const QUOTES = ['""', "''", "“”"];
    const cases = fc.constantFrom(...words).chain((word) =>
      fc.constantFrom(...NUMBER_WORDS[word]!.spellings).chain((spelling) => {
        // What follows the word in a name that holds it.
        const rest = NAMES.flatMap((name) => {
          const after = fold(name).split(spelling)[1];
          return after ? [after, after.slice(0, 1), after.slice(0, 2), `${after[0]} `] : [];
        });
        return fc.record({
          ...{ word: fc.constant(word), spelling: anyCase(spelling) },
          comparison: fc.constantFrom(...COMPARISONS, "<" as const, ">" as const),
          value: fc.oneof(
            { weight: 3, arbitrary: fc.constantFrom("1", ...rest) },
            { weight: 1, arbitrary: fc.constantFrom("1", "0", "zz", ".", "5", "tou") },
          ),
          quotes: fc.constantFrom(...QUOTES),
        });
      }),
    );
    let byName = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(cases, { minLength: 20, maxLength: 20 }), async (batch) => {
        await expectEach(
          batch.map(({ word, spelling, comparison, value, quotes }) => {
            const text = `${spelling}${comparison}${quotes[0]}${value}${quotes[1]}`;
            if (comparison === ":" || comparison === "=") {
              // As a whole collector number.
              const numbered = PRINTINGS.filter(({ number }) => number === value);
              if (word === "cn") return { word, text, expected: found(numbered.map(({ n }) => n)) };
              const reason = `${word}: "${value}" is in quotes`;
              return { word, text, expected: { printings: "all-ignored", warnings: [reason] } };
            }
            // A name word drops < > and !, dots and spaces, but no name holds an =.
            const names = PRINTINGS.filter(
              ({ name }) =>
                !comparison.includes("=") && fold(name).includes(fold(`${spelling}${value}`)),
            );
            byName += names.length;
            return { word, text, expected: found(names.map(({ n }) => n)) };
          }),
        );
      }),
      {
        ...runs(10),
        examples: [
          [
            [
              { word: "pow", spelling: "pow", comparison: ">", value: "er", quotes: '""' },
              { word: "pt", spelling: "pt", comparison: ">", value: "d", quotes: '""' },
              { word: "pow", spelling: "pow", comparison: ">=", value: "1", quotes: '""' },
              { word: "pow", spelling: "pow", comparison: "=", value: "1", quotes: '""' },
            ],
          ],
        ],
      },
    );
    expect(byName).toBeGreaterThan(runs(10).numRuns / 5);
  });
});

describe("produces:", () => {
  it("counts the kinds of mana a printing makes, and takes m as two or more (#559)", async () => {
    const kinds = ({ of }: View) => of.mana.length;
    const byNumber = [0, 1, 2, 3, 4, 5, 6].flatMap((count) =>
      COMPARISONS.map((comparison): [string, Found] => [
        `produces${comparison}${count}`,
        found(findsWhere((view) => holds(comparison, kinds(view) - count))),
      ]),
    );
    // A printing that makes no mana is neither.
    const several: Record<Compared, (count: number) => boolean> = {
      ...{ ":": (n) => n >= 2, "=": (n) => n >= 2, ">": (n) => n >= 2, ">=": (n) => n >= 2 },
      ...{ "<": (n) => n === 1, "!=": (n) => n === 1, "<=": (n) => n >= 1 },
    };
    const byName = ["m", "multi", "Multicolor", "multicolour", "multicolored", "MULTICOLOURED"];
    const multicolour = byName.flatMap((value) =>
      COMPARISONS.map((comparison): [string, Found] => [
        `produces${comparison}${value}`,
        found(findsWhere((view) => several[comparison](kinds(view)))),
      ]),
    );
    await engines.expectFound([...byNumber, ...multicolour]);
  });
});

describe("layout:", () => {
  it("finds the printings with that layout, or with a face of it, extras too (#559)", async () => {
    const spellings = LAYOUTS.map((layout) =>
      fc.tuple(fc.constantFrom("", "_", "-", " ", "."), fc.boolean()).map(([between, capitals]) => {
        const value = layout.replaceAll("_", between);
        return { layout, value: capitals ? value.toUpperCase() : value };
      }),
    );
    await fc.assert(
      fc.asyncProperty(fc.tuple(...spellings), async (every) => {
        await engines.expectFound(
          every.flatMap(({ layout, value }): [string, Found][] => {
            const has = ({ of }: View) => of.layout === layout || of.faceLayouts.includes(layout);
            return [
              [`layout:"${value}"`, found(findsWhere(has))],
              [`-(pow=99 or layout="${value}")`, found(findsWhere((view) => !has(view)))],
            ];
          }),
          { extras: false },
        );
      }),
      runs(2),
    );
  });
});

describe("order:released", () => {
  // Every digit as one number, one with none last either way. Then the number with its
  // symbols as spaces, then as printed, byte by byte.
  const inOrder = (printings: readonly Made[], direction: "asc" | "desc") => {
    const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
    const plain = (number: string) =>
      [...number].map((mark) => (/[0-9A-Za-z-]/.test(mark) ? mark : " ")).join("");
    const way = direction === "asc" ? 1 : -1;
    const compare = (a: Made, b: Made) => {
      const before = bytes(a.released, b.released) || bytes(a.set, b.set);
      if (before) return way * before;
      const [x, y] = [digitsOf(a.number), digitsOf(b.number)];
      if (!x !== !y) return x ? -1 : 1;
      const byNumber = x === y ? 0 : BigInt(x) < BigInt(y) ? -1 : 1;
      const then = bytes(plain(a.number), plain(b.number)) || bytes(a.number, b.number);
      return way * (byNumber || then);
    };
    return printings.toSorted(compare).map(({ n }) => n);
  };
  const DIRECTIONS = ["asc", "desc"] as const;

  it("lists one day's printings by set, then by the number their collector number's digits make (#164)", async () => {
    for (const direction of DIRECTIONS) {
      await engines.each(async (read, name) => {
        const options = `order:released direction:${direction}`;
        const { printings } = await read(`date=${SAME_DAY}`, { options });
        // The daemon lists a number with no digits first with direction:desc, where
        // Postgres lists it last.
        const unlike = new Set(
          direction === "desc" ? sameDay.filter((each) => !digitsOf(each.number)) : [],
        );
        const alike = (numbers: number[]) =>
          numbers.filter((n) => ![...unlike].some((each) => each.n === n));
        expect(alike(printings as number[]), `${name}, ${options}`).toEqual(
          alike(inOrder(sameDay, direction)),
        );
      });
    }

    const catalogues = fc.uniqueArray(
      fc.record({
        number: collectorNumbers,
        set: fc.constantFrom("nma", "nmb", "nmb", "nmb"),
        released: fc.constantFrom("2031-01-01", "2031-01-01", "2031-01-02"),
      }),
      { minLength: 8, maxLength: 24, selector: ({ number, set }) => `${set} ${number}` },
    );
    await fc.assert(
      fc.asyncProperty(catalogues, fc.constantFrom(...DIRECTIONS), async (drawnNow, direction) => {
        const all = drawnNow.map((each, k) => made(8_000 + k, each));
        await undone(engines.db, async (tx) => {
          await insertPrintings(tx, all.map(stored));
          const options = `order:released direction:${direction}`;
          const { printings } = await listed(tx, "year=2031", { options });
          expect(printings).toEqual(inOrder(all, direction));
        });
      }),
      runs(30),
    );
  });
});

// A search as typed, and what it says of a printing or a copy.
interface Asked {
  text: string;
  test: (view: View) => Truth;
  // The words of the shops it names that no shop has.
  missing: string[];
}

describe("shop: and shopprice", () => {
  const shopWord = fc
    .constantFrom("downtown", "MIDTOWN", "okc", "test", "nowhere", "hobby")
    .map((value): Asked => {
      const named = SHOPS.map((_, k) => k).filter(
        (k) => k !== UNLISTED && testShops[k]!.name.toLowerCase().includes(value.toLowerCase()),
      );
      return {
        text: `shop:${value}`,
        test: ({ copy }) => copy && named.includes(copy.shop),
        missing: named.length === 0 ? [value] : [],
      };
    });
  const compared = (word: string) =>
    fc
      .tuple(comparisons, fc.constantFrom("0", "0.5", "1", "2", "1.005"))
      .map(([comparison, value]): Asked => ({
        text: `${word}${comparison}${value}`,
        test: (view) => someMeet(NUMBER_WORDS[word]!.number(view), comparison, [value]),
        missing: [],
      }));
  const finishWord = fc.constantFrom(...FINISHES).map((finish): Asked => ({
    text: `is:${finish}`,
    test: ({ of, copy }) => (copy ? copy.finish === finish : of.finishes.includes(finish)),
    missing: [],
  }));
  const languageWord = fc.constantFrom("en", "ja").map((lang): Asked => ({
    text: `lang:${lang}`,
    test: ({ of, copy }) => (copy ?? of).lang === lang,
    missing: [],
  }));
  const needsACopy = fc.oneof(shopWord, compared("shopprice"));
  const anyWord = fc.oneof(
    { weight: 4, arbitrary: needsACopy },
    { weight: 1, arbitrary: compared("usd") },
    { weight: 1, arbitrary: finishWord },
    { weight: 1, arbitrary: languageWord },
    { weight: 2, arbitrary: fc.constantFrom("cn", "pow", "usdfoil").chain(compared) },
  );

  const minus = ({ text, test, missing }: Asked): Asked => ({
    text: `-(${text})`,
    test: (view) => not(test(view)),
    missing,
  });
  const joined = (join: "and" | "or", parts: Asked[]): Asked => {
    const texts = parts.map(({ text }) => text).join(join === "or" ? " or " : " ");
    return {
      text: `(${texts})`,
      test: (view) => {
        const truths = parts.map(({ test }) => test(view));
        if (truths.includes(join === "or")) return join === "or";
        return truths.includes(undefined) ? undefined : join !== "or";
      },
      missing: parts.flatMap(({ missing }) => missing),
    };
  };
  const { search } = fc.letrec<{ search: Asked }>((tie) => ({
    search: fc.oneof(
      { maxDepth: 4, depthSize: "small", withCrossShrink: true },
      anyWord,
      tie("search").map(minus),
      fc
        .tuple(
          fc.constantFrom("and" as const, "or" as const),
          fc.array(tie("search"), { minLength: 2, maxLength: 3 }),
        )
        .map(([join, parts]) => joined(join, parts)),
    ),
  }));

  const expectAll = (searches: Asked[]) =>
    engines.expectFound(
      searches.map(({ text, test, missing }) => {
        const warnings = missing.map((value) => `no shop matches "${value}"`);
        return [text, found(findsWhere(test), warnings)];
      }),
      { copies: true },
    );

  it("test a shop's copy, so a printing with none matches neither them nor their negation (#110)", async () => {
    const unstocked = PRINTINGS.filter(({ copies }) =>
      copies.every(({ shop }) => shop === UNLISTED),
    ).map(({ n }) => n);
    await fc.assert(
      fc.asyncProperty(needsACopy, anyWord, search, async (word, other, tree) => {
        // By the oracle first: no search of these words alone finds an unstocked printing,
        // and "or" leaves the other part's printings as they were.
        for (const each of [word, minus(word)]) {
          const finds = new Set(findsWhere(each.test));
          expect(unstocked.filter((n) => finds.has(n))).toEqual([]);
        }
        await expectAll([
          ...[word, minus(word), minus(minus(word)), joined("or", [other, word])],
          ...[joined("or", [other, minus(word)]), minus(joined("and", [other, word])), tree],
        ]);
      }),
      runs(8),
    );
  });
});
