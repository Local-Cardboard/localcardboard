import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { Db } from "@/db/query";
import { hasRealPostgres } from "../db";
import { rolledBack } from "./shops-stock-helpers";
import {
  copyOf,
  emptyCatalogue,
  EVERY,
  fill,
  found,
  idsOf,
  madePrinting,
  pictureIdOf,
  printingIdOf,
  type Catalogue,
  type MadePrinting,
  type MadeSet,
} from "./sql-results-catalogue";
import {
  cardOf,
  databaseRuns,
  groupBy,
  inDirection,
  inOrderOf,
  pickOrder,
  PREFERENCES,
  SET_AND_NUMBER,
} from "./sql-results-model";

const here = emptyCatalogue();

// A database sorts text by its own collation unless told otherwise. This one puts letters
// before digits, so a sort that leaves the collation out shows in any set code or number.
async function lettersBeforeDigits(tx: Db): Promise<void> {
  await tx.execute(sql`CREATE COLLATION letters_first
    (provider = icu, locale = 'en-US', rules = '&z<0<1<2<3<4<5<6<7<8<9')`);
  await tx.execute(sql`DROP MATERIALIZED VIEW card_name CASCADE`);
  const columns = ["set_code", "collector_number", "collector_plain", "name", "folded_name"];
  const changes = columns.map(
    (column) => sql`ALTER COLUMN ${sql.identifier(column)} TYPE text COLLATE letters_first`,
  );
  await tx.execute(sql`ALTER TABLE card_printing ${sql.join(changes, sql`, `)}`);
}

// Few dates, so most of a card's printings were released the same day. Text order and
// number order differ between most of these numbers.
const DATES = ["1995-06-01", "2015-03-27", "2099-01-01"];
const NUMBERS = [
  "9",
  "10",
  "63",
  "184",
  "305",
  "J22-9",
  "J22-10",
  "118",
  "118★",
  "118s",
  "118a",
  "S",
];
const CODES = ["2x", "a2", "st"];

const printingSpec = fc.record({
  idOrder: fc.integer({ min: 0, max: 0xffff }),
  date: fc.constantFrom(...DATES),
  set: fc.nat(CODES.length - 1),
  number: fc.constantFrom(...NUMBERS),
  lang: fc.constantFrom("en", "en", "ja"),
  border: fc.constantFrom("black", "black", "borderless"),
  promo: fc.constantFrom(true, true, false, null),
  beyond: fc.boolean(),
  price: fc.constantFrom(null, "0.01", "2.00", "10.00"),
  stocked: fc.constantFrom(false, false, true),
});

const cardSpec = fc.record({
  setTypes: fc.tuple(
    ...CODES.map(() => fc.constantFrom("promo", "expansion", "expansion", "box", null)),
  ),
  // Some share a set and a number.
  printings: fc.array(printingSpec, { minLength: 1, maxLength: 6, size: "max" }),
});

const catalogues = fc
  .array(cardSpec, { minLength: 1, maxLength: 24, size: "max" })
  .map((cards): Catalogue => {
    const sets: MadeSet[] = [];
    const printings: MadePrinting[] = [];
    const stock: Catalogue["stock"] = [];
    const prices: Catalogue["prices"] = [];
    cards.forEach(({ setTypes, printings: specs }, card) => {
      const codes = CODES.map((code) => `${code}${card.toString(36).padStart(2, "0")}`);
      setTypes.forEach((type, k) => type && sets.push({ code: codes[k]!, type }));
      for (const spec of specs) {
        const id = printingIdOf(printings.length, spec.idOrder);
        printings.push(
          madePrinting(id, card, {
            set: codes[spec.set],
            collector_number: spec.number,
            released_at: spec.date,
            lang: spec.lang,
            border_color: spec.border,
            promo: spec.promo,
            promo_types: spec.beyond ? ["universesbeyond"] : [],
          }),
        );
        if (spec.price) prices.push({ scryfallId: id, finish: "nonfoil", price: spec.price });
        if (spec.stocked) stock.push(copyOf(id, "test-downtown"));
      }
    });
    return { sets, printings, stock, prices };
  });

// Change the collation once per property. Each generated catalogue gets its own
// savepoint, and the outer rollback restores the schema even if an assertion fails.
const it = test.extend<{ inCatalogue: typeof here.inCatalogue }>({
  inCatalogue: async ({}, use) => {
    if (!hasRealPostgres) return use(here.inCatalogue);
    await rolledBack(here.database.db, async (schema) => {
      await lettersBeforeDigits(schema);
      await use((catalogue, work) =>
        rolledBack(schema, async (tx) => {
          await fill(tx, catalogue);
          return work(tx);
        }),
      );
    });
  },
});

describe("the printing shown for a card", () => {
  // Searches that match every printing or some of them, each with what it matches.
  const filters: [string, (printing: MadePrinting) => boolean][] = [
    ["game:paper", () => true],
    ["year>2000", ({ released_at }) => released_at > "2001"],
    ["-is:promo", ({ promo }) => !promo],
  ];

  it("is one a shop has, then the first by prefer:'s own rules, whatever the database's collation (#164, LOC-33, LOC-137, LOC-145)", async ({
    inCatalogue,
  }) => {
    await fc.assert(
      fc.asyncProperty(catalogues, fc.constantFrom(...filters), async (catalogue, filter) => {
        const [text, matches] = filter;
        const stocked = new Set(catalogue.stock!.map((copy) => copy.scryfallId));
        const cards = groupBy(catalogue.printings.filter(matches), cardOf);
        await inCatalogue(catalogue, async (tx) => {
          for (const prefer of PREFERENCES) {
            const picked = pickOrder(prefer, catalogue);
            const first = inOrderOf<MadePrinting>(({ id }) => !stocked.has(id));
            const expected = [...cards.values()].map(
              (printings) => printings.toSorted((a, b) => first(a, b) || picked(a, b))[0]!.id,
            );
            const shown = await found(tx, `${text} include:unstocked prefer:${prefer}`);
            expect(idsOf(shown).sort(), prefer).toEqual(expected.sort());
          }
        });
      }),
      databaseRuns(10),
    );
  });
});

describe("a search with unique:prints", () => {
  it("shows every matching printing once, in the order asked for and whatever prefer: says (#48, #164, #895)", async ({
    inCatalogue,
  }) => {
    const displays = fc.record({
      prefer: fc.constantFrom(...PREFERENCES),
      direction: fc.constantFrom("asc", "desc"),
    });
    const name = ({ name: typed }: MadePrinting) => typed.toLowerCase().replaceAll(" ", "");
    await fc.assert(
      fc.asyncProperty(catalogues, displays, async (catalogue, { prefer, direction }) => {
        const stocked = new Set(catalogue.stock!.map((copy) => copy.scryfallId));
        // One card's printings go in the default pick's order, those a shop has first.
        const ties = inOrderOf<MadePrinting>(name, ({ id }) => !stocked.has(id));
        const last = pickOrder("best", catalogue);
        const orders = {
          released: inDirection<MadePrinting>(
            direction,
            ({ released_at }) => released_at,
            ...SET_AND_NUMBER,
          ),
          set: inDirection(direction, ...SET_AND_NUMBER),
        };
        await inCatalogue(catalogue, async (tx) => {
          for (const [order, by] of Object.entries(orders)) {
            const expected = catalogue.printings.toSorted(
              (a, b) => by(a, b) || ties(a, b) || last(a, b),
            );
            const shown = await found(
              tx,
              `game:paper ${EVERY} order:${order} direction:${direction} prefer:${prefer}`,
            );
            expect(idsOf(shown), order).toEqual(expected.map(({ id }) => id));
            expect(shown.total, order).toBe(expected.length);
          }
        });
      }),
      databaseRuns(10),
    );
  });
});

describe("a search with unique:art", () => {
  // Three pictures, so printings often share one. A two-faced printing has its pictures on
  // its faces, and some cards repeat the first face's on the card itself.
  const picture = fc.option(fc.integer({ min: 1, max: 3 }));
  const artSpec = fc.record({
    card: fc.nat(5),
    own: picture,
    faces: fc.option(fc.tuple(picture, picture)),
    stocked: fc.boolean(),
  });
  const idOf = (n: number | null) => (n === null ? null : pictureIdOf(n));

  it("shows two printings as one result exactly when they have the same pictures, front and back (#48)", async ({
    inCatalogue,
  }) => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(artSpec, { minLength: 1, maxLength: 40, size: "max" }),
        async (specs) => {
          const printings = specs.map(({ card, own, faces }, n) =>
            madePrinting(printingIdOf(n, specs.length - n), card, {
              collector_number: String(n + 1),
              illustration_id: idOf(own),
              ...(faces && {
                name: `Card ${card} // Back ${card}`,
                layout: "modal_dfc",
                card_faces: faces.map((face) => ({
                  name: `Card ${card}`,
                  oracle_text: "",
                  illustration_id: idOf(face),
                })),
              }),
            }),
          );
          const stocked = new Set(
            printings.filter((_, n) => specs[n]!.stocked).map(({ id }) => id),
          );
          const pictures = ({ id }: MadePrinting) => {
            const { own, faces } = specs[printings.findIndex((printing) => printing.id === id)]!;
            const shown = [...new Set([own, ...(faces ?? [])])].filter((n) => n !== null);
            const backRepeatsFront = faces !== null && faces[0] !== null && faces[0] === faces[1];
            return JSON.stringify([shown, shown.length === 1 && backRepeatsFront]);
          };
          const catalogue: Catalogue = {
            printings,
            stock: [...stocked].map((scryfallId) => copyOf(scryfallId, "test-downtown")),
          };
          const stockedFirst = inOrderOf<MadePrinting>(({ id }) => !stocked.has(id));
          const picked = pickOrder("best", catalogue);
          const expected = [...groupBy(printings, pictures).values()].map(
            (group) => group.toSorted((a, b) => stockedFirst(a, b) || picked(a, b))[0]!.id,
          );
          await inCatalogue(catalogue, async (tx) => {
            const shown = await found(tx, "game:paper unique:art include:unstocked");
            expect(idsOf(shown).sort()).toEqual(expected.sort());
            const inStock = await found(tx, "game:paper unique:art");
            expect([inStock.total, inStock.total + inStock.leftOut]).toEqual([
              expected.filter((id) => stocked.has(id)).length,
              expected.length,
            ]);
          });
        },
      ),
      databaseRuns(12),
    );
  });
});

describe("order:color", () => {
  // Scryfall's order goes round the colour wheel: each colour, then neighbours, then colours
  // two apart, and so on up to all five. No colour comes last.
  const wheel = "WUBRG";
  const round = (...steps: number[]) =>
    [...wheel].map((_, start) =>
      steps
        .map((step) => wheel[(start + step) % 5]!)
        .toSorted()
        .join(""),
    );
  const places = [
    ...[round(0), round(0, 1), round(0, 2), round(0, 1, 2), round(0, 2, 4), round(0, 1, 2, 3)],
    ["BGRUW", ""],
  ].flat();
  const placeOf = (colours: string[]) => places.indexOf(colours.toSorted().join(""));

  const colours = fc.subarray([...wheel]);
  const spec = fc.record({
    front: fc.oneof({ weight: 2, arbitrary: colours }, fc.constant<string[]>([])),
    back: fc.option(colours),
    identity: colours,
    type: fc.constantFrom("Artifact", "Creature — Elf", "Land", "Land Creature — Dryad"),
    backType: fc.constantFrom("Sorcery", "Land"),
    name: fc.integer({ min: 10, max: 13 }),
  });

  it("sorts by the shown printing's colours, then colourless cards and lands by their colour identity, then by name (#143, #895)", async ({
    inCatalogue,
  }) => {
    expect(new Set(places).size).toBe(32);
    await fc.assert(
      fc.asyncProperty(
        fc.array(spec, { minLength: 2, maxLength: 60, size: "max" }),
        fc.constantFrom("asc" as const, "desc" as const),
        async (specs, direction) => {
          const cards = specs.map((card, n) => ({
            ...card,
            id: printingIdOf(n),
            printing: madePrinting(printingIdOf(n), n, {
              name: `Card ${card.name}${card.back ? " // Back" : ""}`,
              color_identity: card.identity,
              ...(card.back === null
                ? { colors: card.front, type_line: card.type }
                : {
                    colors: undefined,
                    layout: "transform",
                    type_line: `${card.type} // ${card.backType}`,
                    card_faces: [
                      { name: `Card ${card.name}`, colors: card.front, oracle_text: "" },
                      { name: "Back", colors: card.back, oracle_text: "" },
                    ],
                  }),
            }),
          }));
          const place = ({ type, front, identity }: (typeof cards)[number]) => {
            if (type.startsWith("Land")) return 200 + placeOf(identity);
            return front.length > 0 ? placeOf(front) : 100 + placeOf(identity);
          };
          const byPlace = inDirection<(typeof cards)[number]>(direction, place);
          const byName = inOrderOf<(typeof cards)[number]>(
            ({ printing }) => printing.name.toLowerCase().replace(/[^a-z0-9]/g, ""),
            ({ printing }) => cardOf(printing),
          );
          const expected = cards.toSorted((a, b) => byPlace(a, b) || byName(a, b));
          await inCatalogue({ printings: cards.map(({ printing }) => printing) }, async (tx) => {
            const text = `game:paper include:unstocked order:color direction:${direction}`;
            expect(idsOf(await found(tx, text))).toEqual(expected.map(({ id }) => id));
          });
        },
      ),
      databaseRuns(12),
    );
  });
});
