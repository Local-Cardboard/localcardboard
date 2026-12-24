import fc from "fast-check";
import { sql, TransactionRollbackError, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rows, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
import { snapshotPlan } from "@/db/search/closed-sql";
import { prepareSqlSearch, search } from "@/db/search/engine";
import { COLLECTOR_NUMBER_ORDER, collectorNumberColumns } from "@/db/search/sql-helpers";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import { syntheticId } from "../scryfall-fixtures";
import { loadPrintings, loadSets, setListLines } from "../search-fixtures";
import { runs } from "./runs";
import { madeUp, numberOf, onDaemon, onPostgres, type Path } from "./sql-words-a-cards";

// What a printing's stored columns and the is: words make of its card data, against a
// second reading of the same rules written out here.

const daemon = daemonTestGate("test/properties/sql-words-a-printings.test.ts");

type Changes = Record<string, unknown>;

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
});

afterAll(async () => {
  await closeDaemonDatabase(database);
});

// Stores a printing for each of `cards` in a transaction that is rolled back, and reads
// them there.
async function among<T>(cards: readonly Changes[], read: (tx: Db) => Promise<T>): Promise<T> {
  const objects = JSON.stringify(cards.map((card, n) => madeUp(n, card)));
  let result: T | undefined;
  const undone = database.db.transaction(async (tx) => {
    await tx.execute(sql`INSERT INTO card_printing (data)
      SELECT object FROM jsonb_array_elements(${objects}::text::jsonb) AS object`);
    result = await read(tx);
    tx.rollback();
  });
  await undone.catch((error: unknown) => {
    if (!(error instanceof TransactionRollbackError)) throw error;
  });
  return result as T;
}

// Each printing's values, in the order of `cards`.
const valuesOf = <T>(cards: readonly Changes[], columns: Record<string, SQL>) =>
  among(cards, (tx) => {
    const listed = Object.entries(columns).map(
      ([name, value]) => sql`${value} AS ${sql.identifier(name)}`,
    );
    return rows<T>(
      tx,
      sql`SELECT ${sql.join(listed, sql`, `)} FROM ${cardPrinting}
        ORDER BY ${cardPrinting.scryfallId}`,
    );
  });

// Whether each search finds each printing, by its SQL condition: null when it's neither
// true nor false, so that not even its negation finds the printing.
async function answersOf(cards: readonly Changes[], searches: readonly string[]) {
  const conditions: Record<string, SQL> = {};
  for (const text of searches) conditions[text] = await conditionOf(text);
  return valuesOf<Record<string, boolean | null>>(cards, conditions);
}

const prepared = new Map<string, SQL>();
async function conditionOf(text: string): Promise<SQL> {
  if (!prepared.has(text)) {
    const read = <T>(query: (tx: Db) => Promise<T>) => query(database.db);
    const reading = await prepareSqlSearch(read, text, { hiddenTags: [], area: undefined });
    if (!reading.ok) throw new Error(`${text}: refused (${reading.message})`);
    prepared.set(text, sql`(${reading.printing})`);
  }
  return prepared.get(text)!;
}

const many = <T>(card: fc.Arbitrary<T>, maxLength = 40) =>
  fc.array(card, { minLength: 1, maxLength, size: "max" });
const missing = fc.constant(undefined);

describe("a stored printing", () => {
  const SAME = "5089ec1a-f881-4d55-af14-5d996171203b";
  const oracleIds = fc.constantFrom(SAME, SAME, "22222222-2222-4222-8222-222222222222");

  it("takes its card's oracle ID, or the one its two sides share, or none (#24)", async () => {
    const side = fc.oneof({ weight: 5, arbitrary: oracleIds }, missing);
    const card = fc.record({
      own: fc.option(oracleIds, { nil: undefined, freq: 1 }),
      sides: fc.oneof(
        { weight: 4, arbitrary: fc.array(side, { minLength: 2, maxLength: 2 }) },
        fc.array(side, { maxLength: 3 }),
        missing,
      ),
    });
    await fc.assert(
      fc.asyncProperty(many(card), async (cards) => {
        const stored = await valuesOf<{ id: string | null }>(
          cards.map(({ own, sides }) => ({
            oracle_id: own,
            card_faces: sides?.map((id) => ({ name: "Side", oracle_id: id })),
          })),
          { id: sql`${cardPrinting.oracleId}` },
        );
        expect(stored.map(({ id }) => id)).toEqual(
          cards.map(({ own, sides }) => {
            const [front, back] = sides?.length === 2 ? sides : [];
            return own ?? (front === back ? (front ?? null) : null);
          }),
        );
      }),
      { ...runs(15), examples: [[[{ own: undefined, sides: [SAME, SAME] }]]] },
    );
  });

  it("has a flag only where the card data says true, and otherwise false (#81)", async () => {
    const FLAGS = [
      ...["content_warning", "game_changer", "reserved", "booster", "promo", "story_spotlight"],
      ...["reprint", "full_art", "highres_image", "textless", "oversized", "variation"],
    ];
    const flag = fc.constantFrom(true, false, null, undefined);
    const card = fc.record(Object.fromEntries(FLAGS.map((name) => [name, flag])));
    const columns = Object.fromEntries(FLAGS.map((name) => [name, sql.identifier(name)]));
    await fc.assert(
      fc.asyncProperty(many(card), async (cards) => {
        const stored = await valuesOf(
          cards,
          Object.fromEntries(Object.entries(columns).map(([name, of]) => [name, sql`${of}`])),
        );
        expect(stored).toEqual(
          cards.map((given) =>
            Object.fromEntries(FLAGS.map((name) => [name, given[name] === true])),
          ),
        );
      }),
      runs(15),
    );
  });

  // Related cards list the first printing's IDs, so a reprint finds its entry by name.
  it("has the meld role its card's entry gives, whatever IDs the entries have (#81, #546)", async () => {
    const names = [
      "Brisela",
      "brisela",
      'Urza "Lord"',
      "Back\\slash",
      "$name",
      "Titania's",
      "Ragnarök",
    ];
    const name = fc.constantFrom(...names);
    const entry = fc.record({
      name,
      own: fc.boolean(),
      component: fc.constantFrom("meld_part", "meld_result", "token", "combo_piece"),
    });
    const parts = fc.oneof({ weight: 6, arbitrary: fc.array(entry, { maxLength: 4 }) }, missing);
    const card = fc.tuple(name, parts, fc.integer({ min: -1, max: 3 })).map(([own, list, at]) => ({
      name: own,
      // The card's own name in one entry more often than chance would put it there.
      parts: list?.map((part, n) => (n === at ? { ...part, name: own } : part)),
    }));
    await fc.assert(
      fc.asyncProperty(many(card), async (cards) => {
        const objects = cards.map(({ name: own, parts: list }, n) => ({
          name: own,
          all_parts: list?.map((part, i) => ({
            id: syntheticId(part.own ? n : 1_000 + i),
            name: part.name,
            component: part.component,
          })),
        }));
        const roles = cards.map(({ name: own, parts: list }) => {
          const itself = list?.filter((part) => part.name === own).map((part) => part.component);
          return itself?.find((component) => component.startsWith("meld_"));
        });
        const answers = await answersOf(objects, [
          ...["is:meldpart", "-is:meldpart", "not:meldpart"],
          ...["is:meldresult", "-is:meldresult", "not:meldresult"],
        ]);
        expect(answers).toEqual(
          roles.map((role) => ({
            "is:meldpart": role === "meld_part",
            "-is:meldpart": role !== "meld_part",
            "not:meldpart": role !== "meld_part",
            "is:meldresult": role === "meld_result",
            "-is:meldresult": role !== "meld_result",
            "not:meldresult": role !== "meld_result",
          })),
        );
      }),
      runs(15),
    );
  });
});

describe("the layout words", () => {
  const LAYOUTS = [
    ...["normal", "split", "flip", "transform", "modal_dfc", "meld", "leveler", "class", "case"],
    ...["saga", "adventure", "prepare", "mutate", "prototype", "battle", "planar", "scheme"],
    ...["vanguard", "token", "double_faced_token", "emblem", "augment", "host", "art_series"],
    ...["reversible_card", "front_card"],
  ];
  const TWO_SIDED = [
    ...["transform", "modal_dfc", "reversible_card", "art_series", "double_faced_token"],
  ];
  const WORDS: Record<string, string[]> = {
    ...Object.fromEntries(LAYOUTS.map((layout) => [`layout:${layout}`, [layout]])),
    ...Object.fromEntries(
      [
        "split",
        "flip",
        "transform",
        "meld",
        "leveler",
        "adventure",
        "class",
        "prepare",
        "planar",
      ].map((layout) => [`is:${layout}`, [layout]]),
    ),
    "is:augmentation": ["augment", "host"],
    "is:reversible": ["reversible_card"],
    "is:artseries": ["art_series"],
    "is:mdfc": ["modal_dfc"],
    "is:dfc": TWO_SIDED,
    "is:doublesided": TWO_SIDED,
  };

  it("find every printing with the layout, or with a face of it on any side (#103)", async () => {
    const cards = LAYOUTS.flatMap((own) => [
      { layout: own, card_faces: undefined },
      ...LAYOUTS.map((other, n) => ({
        layout: own,
        card_faces: [undefined, null, undefined].map((none, side) => ({
          name: "Side",
          layout: side === n % 3 ? other : none,
        })),
      })),
    ]);
    const answers = await answersOf(cards, Object.keys(WORDS));
    const wanted = cards.map(({ layout, card_faces }) => {
      const has = [layout, ...(card_faces ?? []).map((side) => side.layout)];
      return Object.fromEntries(
        Object.entries(WORDS).map(([word, layouts]) => [
          word,
          layouts.some((one) => has.includes(one)),
        ]),
      );
    });
    expect(answers).toEqual(wanted);
  });
});

const NUMBER_PARTS = ["", "", "†", "★", "s", "S", "a", "-", "Φ", "†s", "Z", "_", "é"];
const collectorNumber = fc
  .tuple(
    fc.constantFrom("", "", "A-", "s", "★"),
    fc.constantFrom("118", "118", "118", "0118", "11", ""),
    fc.constantFrom(...NUMBER_PARTS),
    fc.constantFrom(...NUMBER_PARTS),
  )
  .map((parts) => parts.join("") || "118");

// A set's printings go by every digit of their number as one number, then by the number
// with each symbol as a space, then by the number itself, each byte by byte. One without a
// digit comes last.
const byNumber =
  (direction: "asc" | "desc") =>
  (left: string, right: string): number => {
    const digits = (number: string) => number.replace(/\D/g, "");
    const plain = (number: string) => number.replace(/[^\dA-Za-z-]/g, " ");
    const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
    const [a, b] = [digits(left), digits(right)];
    if (!a !== !b) return a ? -1 : 1;
    const ascending =
      Number(a) - Number(b) || bytes(plain(left), plain(right)) || bytes(left, right);
    return direction === "asc" ? ascending : -ascending;
  };

describe("a set's collector numbers", () => {
  it("go in one order, a symbol before a letter, whatever the database's collation (#164)", async () => {
    // These sort letters and symbols each in their own way. PGlite has only the first.
    const collations = await database.rows<{ name: string }>(sql`SELECT collname AS name
      FROM pg_collation WHERE collname IN ('C', 'en-x-icu', 'sv-x-icu', 'en_US.utf8')
        AND collnamespace = 'pg_catalog'::regnamespace`);
    const property = fc.asyncProperty(
      fc.uniqueArray(collectorNumber, { minLength: 2, maxLength: 40, size: "max" }),
      fc.constantFrom(...collations.map(({ name }) => name)),
      async (numbers, collation) => {
        const collated = sql.join(
          ["collector_number", "collector_plain"].map(
            (column) =>
              sql`${sql.identifier(column)} COLLATE ${sql.identifier(collation)} AS ${sql.identifier(column)}`,
          ),
          sql`, `,
        );
        const cards = numbers.map((number) => ({ collector_number: number }));
        const ordered = await among(cards, (tx) =>
          rows<{ number: string }>(
            tx,
            sql`SELECT collector_number AS number
              FROM (SELECT ${collated}, collector_digits
                FROM (SELECT ${collectorNumberColumns} FROM ${cardPrinting}) AS numbers) AS collated
              ORDER BY ${sql.join(COLLECTOR_NUMBER_ORDER, sql`, `)}`,
          ),
        );
        expect(ordered.map(({ number }) => number)).toEqual([...numbers].sort(byNumber("asc")));
      },
    );
    await fc.assert(property, {
      ...runs(20),
      examples: collations.map(({ name }) => [["118s", "118†s", "118†", "118"], name]),
    });
  });
});

// A type line's words, some of them only like a type, with the marks between them.
const SPELLS = [
  ...["Creature", "Instant", "Sorcery", "Enchantment", "Artifact", "Planeswalker", "Battle"],
  "Summon",
];
const NEVER_CAST = ["Land", "Token", "Attraction", "Contraption"];
const LASTING = [
  ...["Artifact", "Battle", "Creature", "Enchantment", "Land", "Planeswalker", "Summon"],
];
const OTHERS = ["Legendary", "Basic", "Snow", "Dinosaur", "Vehicle", "Saga"];
const LIKE_ONE = [
  ...["Landfall", "Artifacts", "Summoner", "Summoning", "Créature", "Tokens", "Island", "Battle_1"],
];
const capitals = (word: string) =>
  fc.constantFrom(word, word, word.toLowerCase(), word.toUpperCase());
const typeWord = fc
  .oneof(
    { weight: 5, arbitrary: fc.constantFrom(...SPELLS) },
    { weight: 2, arbitrary: fc.constantFrom(...NEVER_CAST) },
    { weight: 2, arbitrary: fc.constantFrom(...OTHERS) },
    { weight: 1, arbitrary: fc.constantFrom(...LIKE_ONE) },
  )
  .chain(capitals);
const betweenWords = fc.constantFrom(" ", " ", " ", " — ", " - ", "-", "’");
const faceTypes = (word: fc.Arbitrary<string>) =>
  fc
    .tuple(word, fc.array(fc.tuple(betweenWords, word), { maxLength: 3 }))
    .map(([first, rest]) => [first, ...rest.flat()].join(""));
const spellLayout = fc.constantFrom(
  ...["normal", "normal", "transform", "transform", "split", "modal_dfc", "flip", "adventure"],
  ...["token", "double_faced_token", "reversible_card", "emblem"],
);
const typed = fc.record({
  layout: spellLayout,
  faces: fc.array(faceTypes(typeWord), { minLength: 1, maxLength: 3 }),
});

// A reversible printing has a type line on each side alone.
const typedCard = ({ layout, faces }: { layout: string; faces: readonly string[] }): Changes => {
  const sides = layout === "reversible_card" && faces.length === 2;
  return {
    layout,
    type_line: sides ? undefined : faces.join(" // "),
    card_faces: sides ? faces.map((types) => ({ name: "Side", type_line: types })) : undefined,
  };
};
const wordsOf = (types: string) => types.toLowerCase().match(/[\p{L}\p{N}_]+/gu)!;
const holdsOne = (types: string, words: readonly string[]) =>
  wordsOf(types).some((word) => words.some((type) => type.toLowerCase() === word));

describe("is:spell", () => {
  it("finds a printing by one face it is cast by, with a spell type and no land, token, Attraction or Contraption (#85, #87, #987)", async () => {
    await fc.assert(
      fc.asyncProperty(many(typed), async (cards) => {
        const answers = await answersOf(cards.map(typedCard), ["is:spell", "-is:spell"]);
        expect(answers).toEqual(
          cards.map(({ layout, faces }) => {
            const cast = layout === "transform" ? faces.slice(0, 1) : faces;
            const isSpell =
              !["token", "double_faced_token"].includes(layout) &&
              cast.some((face) => holdsOne(face, SPELLS) && !holdsOne(face, NEVER_CAST));
            return { "is:spell": isSpell, "-is:spell": !isSpell };
          }),
        );
      }),
      {
        ...runs(25),
        examples: [
          [
            [
              { layout: "normal", faces: ["Summon — Dinosaur"] },
              { layout: "flip", faces: ["Token Enchantment — Aura", "Token Enchantment — Aura"] },
              { layout: "modal_dfc", faces: ["Land", "Artifact"] },
              { layout: "transform", faces: ["Land", "Creature"] },
            ],
          ],
        ],
      },
    );
  });

  it("finds no printing that is:token finds (#85)", async () => {
    // As Scryfall types a token: its layout is a token's, or each face says Token.
    const plain = fc.constantFrom(...SPELLS, ...OTHERS);
    const card = fc
      .tuple(
        fc.constantFrom("normal", "flip", "transform", "reversible_card", "token", "emblem"),
        fc.array(faceTypes(plain), { minLength: 1, maxLength: 2 }),
        capitals("Token"),
        fc.boolean(),
      )
      .map(([layout, faces, token, saysToken]) => ({
        layout,
        faces: saysToken ? faces.map((face) => `${token} ${face}`) : faces,
      }));
    await fc.assert(
      fc.asyncProperty(many(card), async (cards) => {
        const answers = await answersOf(cards.map(typedCard), ["is:spell", "is:token"]);
        const both = cards.filter((_, n) => answers[n]!["is:spell"] && answers[n]!["is:token"]);
        expect(both).toEqual([]);
      }),
      runs(12),
    );
  });

  it("tests a printing's own row, with no subquery for each (#987)", async () => {
    for (const text of ["is:spell", "-is:spell", "(is:spell or is:promo)"]) {
      const condition = await conditionOf(text);
      const plan = await among([typedCard({ layout: "normal", faces: ["Instant"] })], (tx) =>
        rows<Record<string, unknown>>(
          tx,
          sql`EXPLAIN (FORMAT JSON) SELECT count(*) FROM ${cardPrinting} WHERE ${condition}`,
        ),
      );
      expect.soft(JSON.stringify(plan), text).not.toMatch(/SubPlan|InitPlan|Function Scan/);
    }
  });
});

describe("is:permanent", () => {
  it("finds a printing by a permanent type on any face, a whole word in any capitals (#87)", async () => {
    await fc.assert(
      fc.asyncProperty(many(typed), async (cards) => {
        const answers = await answersOf(cards.map(typedCard), ["is:permanent", "-is:permanent"]);
        expect(answers).toEqual(
          cards.map(({ faces }) => {
            const lasts = faces.slice(0, faces.length).some((face) => holdsOne(face, LASTING));
            return { "is:permanent": lasts, "-is:permanent": !lasts };
          }),
        );
      }),
      { ...runs(15), examples: [[[{ layout: "normal", faces: ["Summon — Dinosaur"] }]]] },
    );
  });

  it("and is:spell read an old card's Summon as Creature (#87)", async () => {
    const word = fc.oneof(
      { weight: 3, arbitrary: capitals("Creature") },
      { weight: 1, arbitrary: typeWord.filter((other) => !/^summon$/i.test(other)) },
    );
    const card = fc.record({
      layout: spellLayout,
      faces: fc.array(faceTypes(word), { minLength: 1, maxLength: 2 }),
    });
    const summons: Record<string, string> = {
      ...{ Creature: "Summon", creature: "summon", CREATURE: "SUMMON" },
    };
    await fc.assert(
      fc.asyncProperty(many(card, 20), async (cards) => {
        const old = cards.map(({ layout, faces }) => ({
          layout,
          faces: faces.map((face) =>
            face.replace(/(?<![\p{L}\p{N}_])creature(?![\p{L}\p{N}_])/giu, (as) => summons[as]!),
          ),
        }));
        const answers = await answersOf([...cards, ...old].map(typedCard), [
          "is:spell",
          "is:permanent",
        ]);
        expect(answers.slice(cards.length)).toEqual(answers.slice(0, cards.length));
      }),
      runs(12),
    );
  });
});

describe("is:modal", () => {
  it("finds a card with a line that starts with a mode: a bullet, Spree's + cost, or any number of paw prints (#131)", async () => {
    const line = fc.oneof(
      {
        weight: 4,
        arbitrary: fc
          .tuple(
            fc.constantFrom("", "", "", "", "Pay ", " ", "{G}"),
            fc.nat({ max: 5 }),
            fc.constantFrom(" — ", " — ", " — ", "—", " - ", " ", " –"),
          )
          .map(([before, paws, dash]) => `${before}${"{P}".repeat(paws)}${dash}Draw a card.`),
      },
      {
        weight: 1,
        arbitrary: fc.constantFrom("• Draw a card.", "+ {2} — Draw a card.", "Choose • one", "+2"),
      },
      { weight: 4, arbitrary: fc.constantFrom("Spree", "Choose up to five {P}.", "", "Flying") },
    );
    const text = fc.array(line, { minLength: 1, maxLength: 4 }).map((lines) => lines.join("\n"));
    const card = fc.array(text, { minLength: 1, maxLength: 2 });
    const startsMode = (one: string) => {
      let rest = one;
      while (rest.startsWith("{P}")) rest = rest.slice(3);
      const paws = rest !== one && rest.startsWith(" —");
      return paws || one.startsWith("•") || one.startsWith("+ {");
    };
    await fc.assert(
      fc.asyncProperty(many(card), async (cards) => {
        const objects = cards.map((faces) => ({
          oracle_text: faces.length === 1 ? faces[0] : undefined,
          card_faces:
            faces.length === 1
              ? undefined
              : faces.map((rules) => ({ name: "Side", oracle_text: rules })),
        }));
        const answers = await answersOf(objects, ["is:modal", "-is:modal"]);
        expect(answers).toEqual(
          cards.map((faces) => {
            const modal = faces.join("\n").split("\n").some(startsMode);
            return { "is:modal": modal, "-is:modal": !modal };
          }),
        );
      }),
      {
        ...runs(15),
        examples: [[[["Choose up to five {P} worth of modes.\n{P}{P} — Draw a card."]]]],
      },
    );
  });
});

// The card data gives a card banned as commander in Duel Commander or Competitive Brawl as
// restricted there. A format it leaves out bans nothing.
describe("is:brawler and is:duelcommander", () => {
  it("leave out the cards banned as commander, for every mix of the formats' legalities (#168)", async () => {
    const MARKS = ["legal", "restricted", "banned", "not_legal", undefined];
    const cards = MARKS.flatMap((brawl) =>
      MARKS.flatMap((competitivebrawl) =>
        MARKS.flatMap((duel) =>
          ["Legendary Creature — Elf", "Legendary Planeswalker — Jace", "Creature — Elf"].map(
            (type_line) => ({ type_line, legalities: { brawl, competitivebrawl, duel } }),
          ),
        ),
      ),
    );
    const answers = await answersOf(cards, [
      ...["is:brawler", "-is:brawler", "is:duelcommander", "-is:duelcommander"],
    ]);
    expect(answers).toEqual(
      cards.map(({ type_line, legalities: { brawl, competitivebrawl, duel } }) => {
        const brawler =
          type_line.startsWith("Legendary") &&
          (brawl === "legal" || brawl === "restricted") &&
          competitivebrawl !== "restricted";
        const duels = type_line.startsWith("Legendary Creature") && duel === "legal";
        return {
          "is:brawler": brawler,
          "-is:brawler": !brawler,
          "is:duelcommander": duels,
          "-is:duelcommander": !duels,
        };
      }),
    );
  });
});

describe.skipIf(daemon.skip)("stored printings on both search paths", () => {
  const COMPONENTS = ["meld_part", "meld_result", "token"];
  const LEGALITIES = (JSON.parse(JSON.stringify(madeUp(0, {}))) as { legalities: object })
    .legalities;
  // Every field here that a printing may lack is left out of some of them. The legalities
  // stay whole: neither f:brawl nor -f:brawl finds a card whose data leaves brawl out.
  const maybe = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined, freq: 2 });
  const sometimes = maybe(fc.boolean());
  const printing = fc.record({
    collector_number: collectorNumber,
    all_parts: maybe(
      fc
        .constantFrom(...COMPONENTS)
        .map((component) => [{ id: syntheticId(9_999), name: "Shock", component }]),
    ),
    oracle_id: fc.option(fc.uuid(), { nil: undefined, freq: 5 }),
    artist: maybe(fc.constantFrom("", "Rebecca Guay")),
    watermark: maybe(fc.constant("izzet")),
    flavor_name: maybe(fc.constant("Zap")),
    security_stamp: maybe(fc.constantFrom("oval", "acorn")),
    card_back_id: maybe(fc.uuid()),
    illustration_id: maybe(fc.uuid()),
    frame_effects: maybe(fc.constantFrom([], ["showcase"])),
    promo_types: maybe(fc.constantFrom([], ["ffvii"], ["glossy"])),
    prices: fc.constantFrom({}, { usd: null }, { usd: "1.00" }),
    preview: maybe(fc.constantFrom({}, { source: "Scryfall", previewed_at: "2020-01-01" })),
    keywords: fc.constantFrom([], ["Flying"]),
    power: maybe(fc.constantFrom("2", "*")),
    toughness: maybe(fc.constantFrom("2", "1+*")),
    oracle_text: fc.constantFrom("", "Flying", "Draw a card."),
    type_line: fc.constantFrom("Creature — Elf", "Instant", "Legendary Artifact", "Land"),
    ...{ game_changer: sometimes, reserved: sometimes, promo: sometimes, textless: sometimes },
    legalities: fc.constantFrom(LEGALITIES, { ...LEGALITIES, vintage: "not_legal" }),
  });
  const cards: Changes[] = fc
    .sample(printing, { seed: 546, numRuns: 100 })
    // Only a reversible printing may lack an oracle ID.
    .map((card) => {
      const side = { name: "Shock", oracle_text: card.oracle_text };
      return card.oracle_id
        ? card
        : { ...card, layout: "reversible_card", card_faces: [side, side] };
    });
  const everyCard = cards.map((_, n) => n);

  let running: RunningDaemon | undefined;
  let paths: [string, Path][];

  beforeAll(async () => {
    await loadSets(database, setListLines);
    await loadPrintings(
      database,
      cards.map((card, n) => JSON.stringify(madeUp(n, card))),
    );
    running = await startSearchDaemon(daemon.requireBinary(), "lcb-properties-printings-");
    await verified(database, running.checkedGeneration());
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    paths = [
      ["Postgres", onPostgres(database)],
      ["the search daemon", onDaemon(database)],
    ];
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await running?.stop();
    await resetScryfall(database);
  });

  // The terms are the words with a short list of values, the ones the daemon is given an
  // answer for in its snapshot.
  it("fall on one side of each word with listed values, never on neither (#81, #546)", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", running!.socket);
    const words = snapshotPlan().terms.map(({ key }) => key.split("|").join(""));
    expect(words).toContain("is:meldpart");
    const groups: string[][] = [[]];
    for (const word of words) {
      const group = groups.at(-1)!;
      if (group.join(" ").length + word.length < 400 && group.length < 24) group.push(word);
      else groups.push([word]);
    }
    for (const [path, find] of paths) {
      for (const group of groups) {
        const each = group.map((word) => `(${word} or -${word})`).join(" ");
        const both = group.map((word) => `(${word} -${word})`).join(" or ");
        const answers = { path, group, each: await find(each), both: await find(both) };
        expect(answers).toMatchObject({ each: { found: everyCard }, both: { found: [] } });
      }
    }
  });

  it("go in the order of their collector numbers for order:set, both ways (#164)", async () => {
    const numbers = cards.map((card, n) => madeUp(n, card).collector_number as string);
    for (const [path, socket] of [
      ["Postgres", ""],
      ["the search daemon", running!.socket],
    ] as const) {
      vi.stubEnv("LCB_SEARCH_SOCKET", socket);
      for (const direction of ["asc", "desc"] as const) {
        const text = `mv=1 order:set direction:${direction} unique:prints include:extras include:unstocked`;
        const result = await search(database.db, { text, pageSize: 1_000 });
        if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
        const found = result.cards.map(
          ({ printing: { scryfallId } }) => numbers[numberOf(scryfallId)]!,
        );
        // With direction:desc the daemon puts a number without a digit first and Postgres last.
        const compared = (number: string) => direction === "asc" || /\d/.test(number);
        expect(found.filter(compared), path).toEqual(
          numbers.filter(compared).sort(byNumber(direction)),
        );
      }
    }
  });
});
