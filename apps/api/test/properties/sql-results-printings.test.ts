import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  emptyCatalogue,
  EVERY,
  fill,
  found,
  idsOf,
  madePrinting,
  oracleIdOf,
  printingIdOf,
  setIdFor,
  undone,
  type Catalogue,
  type MadePrinting,
  type MadeSet,
} from "./sql-results-catalogue";
import { databaseRuns, isDefault, isExtra, isJokeCard } from "./sql-results-model";

const here = emptyCatalogue();

const inCatalogue = <T>(
  catalogue: Catalogue,
  work: (tx: Parameters<typeof fill>[0]) => Promise<T>,
) =>
  undone(here.database, async (tx) => {
    await fill(tx, catalogue);
    return work(tx);
  });

const often = <T>(usual: T, ...others: T[]) =>
  fc.oneof({ weight: 4, arbitrary: fc.constant(usual) }, fc.constantFrom(...others));

describe("is:default and is:atypical", () => {
  const promoTypes = [
    ...["embossed", "ripplefoil", "rainbowfoil", "plastic", "thick", "glossy", "surgefoil"],
    ...["galaxyfoil", "fracturefoil", "stamped", "datestamped", "playtest", "serialized"],
    // The last four change nothing: a dazzle foil is a traditional one.
    ...["boosterfun", "upsidedown", "dazzlefoil", "universesbeyond", "bundle", "zzz"],
  ];
  const spec = fc.record({
    finishes: fc.subarray(["nonfoil", "foil", "etched"], { minLength: 1 }),
    promo_types: fc.uniqueArray(fc.constantFrom(...promoTypes), { maxLength: 2 }),
    border_color: often("black", "white", "silver", "gold", "borderless"),
    frame: often("2015", "1993", "1997", "2003", "future"),
    frame_effects: often<string[]>([], ["legendary"], ["showcase"], ["inverted"], ["extendedart"]),
    full_art: often(false, true),
    textless: often(false, true),
    oversized: often(false, true),
    set: often("aaa", "mps", "zzz"),
  });
  const sets: MadeSet[] = [
    { code: "aaa", type: "expansion" },
    { code: "mps", type: "masterpiece" },
  ];

  it("split the printings: a special foil is atypical unless it comes in nonfoil too, an etched one is a foil, and a special edition is always atypical (#95, #104)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(spec, { minLength: 1, maxLength: 150, size: "max" }),
        async (specs) => {
          const printings = specs.map((changes, n) => madePrinting(printingIdOf(n), n, changes));
          const [typical, atypical] = [true, false].map((wanted) =>
            printings
              .filter((printing) => isDefault(printing, sets) === wanted)
              .map(({ id }) => id),
          );
          await inCatalogue({ sets, printings }, async (tx) => {
            expect(idsOf(await found(tx, `is:default ${EVERY}`)).sort()).toEqual(typical);
            expect(idsOf(await found(tx, `is:atypical ${EVERY}`)).sort()).toEqual(atypical);
          });
        },
      ),
      databaseRuns(8),
    );
  });
});

// Un-sets, whose joke cards and sticker sheets are shown, and sets of every type that
// changes what is an extra.
const EXTRA_SETS: MadeSet[] = [
  ...["ust", "unf", "sunf"].map((code) => ({ code, type: "funny" })),
  { code: "sld", type: "box" },
  { code: "aaa", type: "expansion" },
  { code: "hho", type: "funny" },
  { code: "wc97", type: "memorabilia" },
  { code: "tdmu", type: "token" },
  { code: "smin", type: "minigame" },
];

const extraSpec = fc.record({
  card: fc.nat(60),
  type_line: fc.constantFrom(
    ...["Stickers", "Stickers", "Stickers // Stickers", "Creature — Goblin", "Instant"],
    ...["Card", "Card // Card", "Dungeon", "Dungeon Master", "Token Creature — Elf"],
    ...["Artifact — Attraction", "Goblin // Stickers", "Bumper Stickers"],
  ),
  layout: often("normal", "token", "double_faced_token", "emblem", "art_series", "planar"),
  set: fc.constantFrom(...EXTRA_SETS.map(({ code }) => code), "zzz"),
  legalities: often({ vintage: "legal" }, { vintage: "not_legal" }),
  border_color: often("black", "silver"),
  promo: fc.boolean(),
  promo_types: often<string[]>([], ["playtest"]),
  security_stamp: often<string | null>(null, "acorn"),
});

describe("a search that names no extras", () => {
  it("leaves out exactly the extras, a sticker sheet outside the Un-sets among them (#98, #158)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(extraSpec, { minLength: 1, maxLength: 150, size: "max" }),
        async (specs) => {
          const printings = specs.map(({ card, ...changes }, n) =>
            madePrinting(printingIdOf(n), card, changes),
          );
          const catalogue = { sets: EXTRA_SETS, printings };
          const shown = printings.filter((printing) => !isExtra(printing, catalogue));
          await inCatalogue(catalogue, async (tx) => {
            const plain = await found(tx, "game:paper unique:prints include:unstocked");
            expect(idsOf(plain).sort()).toEqual(shown.map(({ id }) => id));
            const every = await found(tx, `game:paper ${EVERY}`);
            expect(every.total).toBe(printings.length);
          });
        },
      ),
      databaseRuns(8),
    );
  });
});

describe("a printing with two different cards on its sides, which has no oracle ID", () => {
  // Such a printing, a card of its own.
  const twoCards = (id: string, changes: Record<string, unknown>) =>
    madePrinting(id, 0, {
      ...changes,
      name: "Left // Right",
      layout: "reversible_card",
      oracle_id: null,
      cmc: undefined,
      colors: undefined,
      type_line: undefined,
      card_faces: [1, 2].map((side) => ({
        ...{ name: side === 1 ? "Left" : "Right", oracle_id: oracleIdOf(9000 + side) },
        ...{ cmc: 1, colors: [], type_line: "Artifact", oracle_text: "" },
      })),
    });
  const spec = fc.record({
    // Null for a two-card printing.
    card: fc.option(fc.nat(12), { freq: 3 }),
    related: fc.boolean(),
    joke: fc.boolean(),
    reprint: fc.boolean(),
    set: fc.constantFrom("aaa", "ust", "zzz"),
    border_color: fc.constantFrom("black", "silver"),
  });
  const sets: MadeSet[] = [
    { code: "aaa", type: "expansion" },
    { code: "ust", type: "funny" },
  ];
  const others = [
    ...["prints=1", "prints>1", "paperprints=1", "sets=1", "papersets<2", "illustrations=0"],
    ...["in:aaa", "in:funny", "in:rare", "is:reprint", "is:unique", "cheapest:usd", "new:art"],
    ...["new:rarity", "is:extra", "is:default", "is:commander", "is:shockland", "f:vintage"],
  ];

  it("is found by a word or by its negation, and never changes what they find of other cards (#546, #568, #583)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(spec, { minLength: 1, maxLength: 30, size: "max" }),
        fc.subarray(others, { minLength: 2, maxLength: 3 }),
        async (specs, words) => {
          const printings = specs.map(({ card, related, joke, ...changes }, n) => {
            const id = printingIdOf(n);
            const fields = {
              ...changes,
              collector_number: String(n + 1),
              legalities: { vintage: joke ? "not_legal" : "legal" },
              ...(related && {
                all_parts: [{ id, name: "Token", component: "token" }],
              }),
            };
            return card === null ? twoCards(id, fields) : madePrinting(id, card, fields);
          });
          const catalogue = { sets, printings };
          const relatedCards = new Set(
            printings.flatMap((printing) => (printing.all_parts ? (printing.oracle_id ?? []) : [])),
          );
          const cards = printings.filter(({ oracle_id }) => oracle_id !== null);
          const models: Record<string, (printing: MadePrinting) => boolean> = {
            "is:funny": (printing) => isJokeCard(printing, catalogue),
            "is:related": ({ oracle_id }) => relatedCards.has(oracle_id!),
          };
          const answers = (every: MadePrinting[]) =>
            inCatalogue({ sets, printings: every }, async (tx) => {
              const each: Record<string, [string[], string[]]> = {};
              for (const word of [...Object.keys(models), ...words]) {
                const finds = async (text: string) => idsOf(await found(tx, text)).sort();
                each[word] = [await finds(`${word} ${EVERY}`), await finds(`-${word} ${EVERY}`)];
              }
              return each;
            });
          const alone = await answers(cards);
          const together = await answers(printings);
          const isCard = (id: string) => cards.some((printing) => printing.id === id);
          for (const [word, [is, isNot]] of Object.entries(together)) {
            expect([...is, ...isNot].sort(), word).toEqual(printings.map(({ id }) => id));
            expect([is.filter(isCard), isNot.filter(isCard)], word).toEqual(alone[word]);
          }
          for (const [word, holds] of Object.entries(models)) {
            const expected = cards.filter(holds).map(({ id }) => id);
            expect(together[word]![0].filter(isCard), word).toEqual(expected);
          }
          // No joke card has a printing without an oracle ID.
          expect(together["is:funny"]![0].filter((id) => !isCard(id))).toEqual([]);
        },
      ),
      databaseRuns(10),
    );
  });
});

describe("the print counts", () => {
  // Codes a paper set, a digital set the set list leaves out, and a dropped set can share.
  const sets: MadeSet[] = [
    { code: "aaa", type: "expansion" },
    { code: "bbb", type: "expansion" },
    { code: "ccc", type: "expansion" },
    { code: "ddd", type: "expansion", missing: true },
    // It took ddd's code after the set list dropped the set above.
    { code: "ddd", type: "expansion", id: setIdFor("ddd2") },
  ];
  const current = new Set(
    sets.filter((set) => !set.missing).map((set) => set.id ?? setIdFor(set.code)),
  );
  // Each printing's set as its code and own ID: a digital set can have a paper set's code.
  const places = [
    ["aaa", setIdFor("aaa")],
    ["bbb", setIdFor("bbb")],
    ["ddd", setIdFor("ddd")],
    ["ddd", setIdFor("ddd2")],
    ["ccc", setIdFor("digit")],
    ["prm", setIdFor("prm")],
  ] as const;
  const spec = fc.record({
    paper: fc.boolean(),
    place: fc.constantFrom(...places),
    variation: often(false, true),
    missing: often(false, true),
  });
  const compare: Record<string, (a: number, b: number) => boolean> = {
    "=": (a, b) => a === b,
    ">": (a, b) => a > b,
    "<=": (a, b) => a <= b,
  };
  const question = fc.record({
    word: fc.constantFrom("prints", "paperprints", "sets", "papersets"),
    comparison: fc.constantFrom(...Object.keys(compare)),
    count: fc.integer({ min: 0, max: 4 }),
  });

  it("count a card's printings in every game, and as paper its paper ones and those whose own set is a current paper one (#166, LCB-240)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(spec, { minLength: 1, maxLength: 6 }), {
          minLength: 1,
          maxLength: 30,
          size: "max",
        }),
        fc.uniqueArray(question, {
          minLength: 3,
          maxLength: 5,
          selector: (q) => JSON.stringify(q),
        }),
        async (cards, questions) => {
          const rows = cards.flatMap((specs, card) => specs.map((each) => ({ ...each, card })));
          const made = rows.map((row, n) => ({ ...row, id: printingIdOf(n) }));
          const paper = made.filter((row) => row.paper);
          const catalogue: Catalogue = {
            sets,
            printings: paper.map(({ id, card, place, variation }) =>
              madePrinting(id, card, { set: place[0], set_id: place[1], variation }),
            ),
            missing: paper.filter(({ missing }) => missing).map(({ id }) => id),
            digital: made
              .filter((row) => !row.paper)
              .map(({ id, card, place, variation }) => ({
                ...{ id, oracleId: oracleIdOf(card), set: place[0], setId: place[1], variation },
              })),
          };
          const shown = paper.filter(({ missing }) => !missing);
          const countOf = (word: string, card: number) => {
            const counted = made.filter(
              (row) =>
                row.card === card &&
                !row.variation &&
                !(row.paper && row.missing) &&
                (!word.startsWith("paper") || row.paper || current.has(row.place[1])),
            );
            if (word.endsWith("prints")) return counted.length;
            return new Set(counted.map(({ place }) => place[0])).size;
          };
          const cardsWith = (holds: (card: number) => boolean) =>
            shown.filter(({ card }) => holds(card)).map(({ id }) => id);
          await inCatalogue(catalogue, async (tx) => {
            for (const { word, comparison, count } of questions) {
              const text = `${word}${comparison}${count}`;
              expect(idsOf(await found(tx, `${text} ${EVERY}`)).sort(), text).toEqual(
                cardsWith((card) => compare[comparison]!(countOf(word, card), count)),
              );
            }
            expect(idsOf(await found(tx, `is:unique ${EVERY}`)).sort()).toEqual(
              cardsWith((card) => countOf("sets", card) === 1),
            );
          });
        },
      ),
      databaseRuns(15),
    );
  });
});

describe("a printing's pictures", () => {
  const sizes = ["thumb", "grid", "display"] as const;
  const address = fc.constantFrom(
    ...["https://cards.scryfall.io/thumb/a.webp", "https://cards.scryfall.io/grid/a.webp?1"],
    ...["http://cards.scryfall.io/a.webp", "https://cards.scryfall.io:8443/a.webp"],
    ...["https://cards.scryfall.io.example.com/a.webp", "https://example.com/a.webp"],
  );
  const good = fc.constantFrom("https://cards.scryfall.io/thumb/b.webp");
  const uris = fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    fc.record({ thumb: good, grid: good, display: good }),
    fc.record({ thumb: address, grid: good, display: address }),
  );
  type Uris = Record<(typeof sizes)[number], string> | null | undefined;
  const spec = fc.record({ own: uris, faces: fc.option(fc.tuple(uris, uris)) });
  const allowed = (links: Uris): links is NonNullable<Uris> =>
    links != null && sizes.every((size) => links[size].startsWith("https://cards.scryfall.io/"));

  it("are a list, empty when it has none, of those Scryfall hosts, one for each face that has one (#1021)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(spec, { minLength: 1, maxLength: 60, size: "max" }),
        async (specs) => {
          const printings = specs.map(({ own, faces }, n) =>
            madePrinting(printingIdOf(n), n, {
              image_uris: own,
              ...(faces && {
                card_faces: faces.map((image_uris, face) => ({
                  ...{ name: `Face ${face}`, oracle_text: "", image_uris },
                })),
              }),
            }),
          );
          const expected = specs.map(({ own, faces }, n) => {
            const parts = own ? [own] : (faces ?? []);
            return parts.flatMap((urls, face) => {
              if (!allowed(urls)) return [];
              return [{ face, name: own ? `Card ${n}` : `Face ${face}`, urls }];
            });
          });
          await inCatalogue({ printings }, async (tx) => {
            const shown = await found(tx, `game:paper ${EVERY}`);
            const images = new Map(
              shown.cards.map(({ printing }) => [printing.scryfallId, printing.images]),
            );
            expect(printings.map(({ id }) => images.get(id))).toEqual(expected);
          });
        },
      ),
      databaseRuns(10),
    );
  });
});
