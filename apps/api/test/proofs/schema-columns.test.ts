import { getColumns, sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { nameWordAsMatched } from "@/db/fold";
import { rows } from "@/db/query";
import {
  cardPrinting,
  exactNamesOf,
  flavorNameOf,
  indexedRulesText,
  mightGiveType,
} from "@/db/schema";
import { dayOfIso } from "@/db/search/daemon-ops";
import { textWords } from "@/db/search/text";
import { isOfCard, isOfCards } from "@/db/shown-printings";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { MOST_FACES } from "@/lib/scryfall/shapes";
import type { Term } from "@/lib/search/reader";
import { withTestDatabase } from "../import-helpers";
import { runs } from "../properties/runs";
import { editedLine, searchLine } from "../search-fixtures";

// Claim: the generated columns and index expressions of card_printing (src/db/schema.ts)
// read a stored object as their comments say, for every object in the bounds each test
// names. Each runs the real expression over a list of objects, without storing them, and
// test/schema.test.ts holds the database to the same expressions. The inputs left out
// break a law (test/counterexamples/schema.test.ts).
// LCB_PROOFS=full widens the bounds (about a minute).

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 300_000 };

type Card = Record<string, unknown>;
type Column = keyof ReturnType<typeof getColumns<typeof cardPrinting>>;
const formula = (column: Column) => getColumns(cardPrinting)[column].generated!.as as SQL;

const OBJECTS_PER_QUERY = 20_000;

// What an expression over `data` gives for each object.
async function valuesOf<T>(expression: SQL, objects: readonly Card[]): Promise<T[]> {
  const values: T[] = [];
  for (let start = 0; start < objects.length; start += OBJECTS_PER_QUERY) {
    const json = JSON.stringify(objects.slice(start, start + OBJECTS_PER_QUERY));
    const [row] = await database.rows<{ found: T[] }>(sql`
      SELECT json_agg(${expression} ORDER BY place) AS found
      FROM jsonb_array_elements(${json}::text::jsonb) WITH ORDINALITY AS each (data, place)`);
    values.push(...row!.found);
  }
  return values;
}

// Each object whose value isn't the one expected, and both, so a failure names its input.
async function wrong<T>(
  expression: SQL,
  objects: readonly Card[],
  expected: (object: Card) => T,
): Promise<{ object: Card; found: T; wanted: T }[]> {
  const found = await valuesOf<T>(expression, objects);
  return objects
    .map((object, i) => ({ object, found: found[i]!, wanted: expected(object) }))
    .filter(({ found: value, wanted }) => JSON.stringify(value) !== JSON.stringify(wanted))
    .slice(0, 5);
}

// Every list of `length` items out of `items`.
function* lists<T>(items: readonly T[], length: number): Generator<T[]> {
  if (length === 0) yield [];
  else for (const rest of lists(items, length - 1)) for (const item of items) yield [...rest, item];
}
const upTo = <T>(items: readonly T[], length: number) =>
  Array.from({ length: length + 1 }, (_, n) => [...lists(items, n)]).flat();

const withField = (field: string, value: unknown) =>
  value === undefined ? {} : { [field]: value };
// Objects with the field on the card and on each of 0 to `faces` faces.
const placed = (field: string, values: (place: number) => readonly unknown[], faces = MOST_FACES) =>
  Array.from({ length: faces + 1 }, (_, count) =>
    values(0).flatMap((own) => {
      let rows: Card[][] = [[]];
      for (let face = 1; face <= count; face++) {
        rows = rows.flatMap((row) => values(face).map((each) => [...row, withField(field, each)]));
      }
      return rows.map((card_faces) => ({
        ...withField(field, own),
        ...(count > 0 ? { card_faces } : {}),
      }));
    }),
  ).flat() as (Card & { card_faces?: Card[] })[];

const facesOf = (object: Card) => (object.card_faces as Card[] | undefined) ?? [];

describe("a printing's flavour name", () => {
  const flavor = flavorNameOf({
    data: sql`data`,
    presentFields: sql`(${formula("presentFields")})`,
  });
  const all = placed("flavor_name", (place) => [undefined, null, "", `Name ${place}`]);
  const read = all.filter((object) => object.flavor_name !== "");

  // 4 values on the card and on each of 0 to 5 faces, but for an empty one on the card.
  it("is the card's own, or its faces' joined, and is there when a field says so", async () => {
    const whole = (object: Card) =>
      (object.flavor_name as string | null | undefined) ??
      (facesOf(object)
        .map((face) => face.flavor_name as string | null | undefined)
        .filter((name) => name != null)
        .join(" // ") ||
        null);
    expect(await wrong(flavor.whole, read, whole)).toEqual([]);
    const present = (object: Card) =>
      [object, ...facesOf(object)].some(({ flavor_name: name }) => name != null && name !== "");
    expect(await wrong(flavor.present, all, present)).toEqual([]);
    const missing = read.filter((object) => present(object) && !whole(object));
    expect(missing).toEqual([]);
  });
});

describe("a printing's mana costs", () => {
  // A cost, no cost or an empty one, on a permanent or not, on the card and on each face.
  const costs = [{}, { mana_cost: "" }, { mana_cost: "{R}" }].flatMap((cost) =>
    ["Land", "Instant"].map((type_line) => ({ ...cost, type_line })),
  );
  const objects = upTo(costs, full ? MOST_FACES : 3).flatMap((card_faces) =>
    costs.map((card) => (card_faces.length > 0 ? { ...card, card_faces } : card) as Card),
  );
  const list = (passes: (face: Card) => boolean) => (object: Card) => {
    const own = object.card_faces ? facesOf(object) : [object];
    const found = own
      .filter((face) => face.mana_cost && passes(face))
      .map((face) => face.mana_cost);
    return found.length > 0 ? found : [""];
  };

  it("are the faces' that have one, or one empty cost, and always text", TIMEOUT, async () => {
    expect(
      await wrong(
        formula("faceManaCost"),
        objects,
        list(() => true),
      ),
    ).toEqual([]);
    expect(
      await wrong(
        formula("permanentManaCost"),
        objects,
        list((face) => face.type_line === "Land"),
      ),
    ).toEqual([]);
  });
});

describe("a card's name in its own rules text", () => {
  const words = [", ", " of ", " the ", "Ann", ".", "(", "\\", "*", "|", "é"];
  const names = upTo(words, full ? 4 : 3).map((name) => name.join(""));

  // A name starting with ", ", " of " or " the " has an empty short name.
  it("never changes a text that doesn't hold it", TIMEOUT, async () => {
    const text = "Draw 1 card.";
    const objects = names
      .filter((name) => name !== "" && !/^(?:, | of | the )/.test(name))
      .flatMap((name) => [
        { name, oracle_text: text },
        { name: `${name} // Bob`, card_faces: [{ name, oracle_text: text }] },
      ]);
    const unmarked = objects.filter(({ name }) => /[a-z]/i.test(name));
    expect(await wrong(formula("faceTildeFullOracleText"), unmarked, () => [text])).toEqual([]);
  });

  // Each character is a name of its own, in a pattern that must compile and match it.
  it("is found whatever characters it holds", TIMEOUT, async () => {
    const last = full ? 0x10ffff : 0x7ff;
    const lost: string[] = [];
    for (let start = 1; start <= last; start += 50_000) {
      const end = Math.min(start + 49_999, last);
      const found = await database.rows<{ point: string }>(sql`
        SELECT to_hex(point) AS point FROM (
          SELECT point, jsonb_build_object('name', chr(point) || 'x', 'oracle_text',
            '. ' || chr(point) || 'x .') AS data
          FROM generate_series(${start}::int, ${end}::int) AS point
          WHERE point NOT BETWEEN 55296 AND 57343) AS each
        WHERE (${formula("faceTildeFullOracleText")})[1]
          <> CASE WHEN chr(point) IN ('.', '!') THEN data->>'oracle_text' ELSE '. ~ .' END`);
      lost.push(...found.map((row) => row.point));
    }
    expect(lost).toEqual([]);
  });
});

describe("the rules-text index prefilter", () => {
  // Random names, texts and values: each value is cut from a text o: reads, then typed with
  // other capitals, spaces or escapes.
  it("keeps every card whose rules text holds the typed value", TIMEOUT, async () => {
    const pick = fc.constantFrom;
    const name = fc
      .array(pick("Alirios", "Bjørn", ", ", " of ", " the ", "Æther", "(x)", "C++", "Ann!", "II"), {
        minLength: 1,
        maxLength: 4,
      })
      .map((pieces) => pieces.join(""));
    const text = (own: string) =>
      fc
        .array(
          pick(
            ...[own, own.replace(/(?:, | of | the ).*$/, ""), "~", "This creature", "this land"],
            ...["Draw 100% cards", "İstanbul ΣΑΣ", "under_score", "back\\slash", "{T}: Add {C}"],
            ...["(It can't block.)", "(a (b) c)", "\n", ". ", " ", "—", "−1"],
          ),
          { minLength: 1, maxLength: 8 },
        )
        .map((pieces) => pieces.join(" "));
    const card = fc.tuple(name, name, fc.boolean()).chain(([front, back, twoFaced]) =>
      fc.tuple(text(front), text(back)).map(([own, other]): Card =>
        twoFaced
          ? {
              name: `${front} // ${back}`,
              card_faces: [
                { name: front, oracle_text: own },
                { name: back, oracle_text: other },
              ],
            }
          : { name: front, oracle_text: own },
      ),
    );
    const cards = fc.sample(card, 150);
    const read = [
      ...(await valuesOf<string[]>(formula("faceOracleText"), cards)),
      ...(await valuesOf<string[]>(formula("faceTildeOracleText"), cards)),
    ].flat();
    const cut = fc
      .record({
        text: pick(...read),
        from: fc.nat(60),
        length: fc.integer({ min: 3, max: 25 }),
        typed: pick<(value: string) => string>(
          (value) => value,
          (value) => value.toUpperCase(),
          (value) => value.toLowerCase(),
          (value) => value.replace(/ /g, "  "),
          (value) => value.replace(/[a-z\\]/i, "\\$&"),
        ),
      })
      .map(({ text: from, from: at, length, typed }) =>
        typed(from.slice(at % Math.max(1, from.length)).slice(0, length)),
      );
    const values = fc.sample(cut, runs(150).numRuns).filter((value) => value.trim() !== "");
    const dialect = new PgDialect();
    let matches = 0;
    let narrowed = 0;
    await database.db.transaction(async (tx) => {
      await tx.execute(sql`CREATE TEMP TABLE card_printing ON COMMIT DROP AS
        SELECT data, ${formula("faceOracleText")} AS face_oracle_text,
          ${formula("faceTildeOracleText")} AS face_tilde_oracle_text
        FROM jsonb_array_elements(${JSON.stringify(cards)}::text::jsonb) AS each (data)`);
      for (const value of values) {
        const term = { word: "o", comparison: ":", form: "quoted", value, negated: false } as Term;
        const [asked, every] = [false, true].map((narrowedByName) =>
          textWords.conditions!.o!(term, { narrowedByName, hiddenTags: [] }),
        ) as [SQL, SQL];
        const [row] = await rows<{ matched: number; lost: unknown[] | null }>(
          tx,
          sql`SELECT count(*) FILTER (WHERE ${every})::int AS matched,
              json_agg(data) FILTER (WHERE (${every}) IS DISTINCT FROM (${asked})) AS lost
            FROM card_printing`,
        );
        expect({ value, lost: row!.lost }).toEqual({ value, lost: null });
        matches += row!.matched;
        if (dialect.sqlToQuery(asked).sql !== dialect.sqlToQuery(every).sql) narrowed += 1;
      }
    });
    // More than half the values match a card and hold a word long enough for the index.
    expect(Math.min(matches, narrowed)).toBeGreaterThan(values.length / 4);
  });
});

describe("reminder text", () => {
  // Every text over "(", ")", a space and "a" whose brackets are balanced and at most one
  // pair deep inside another.
  function texts(length: number): string[] {
    const found: string[] = [];
    const grow = (text: string, depth: number) => {
      if (depth === 0) found.push(text);
      if (text.length === length) return;
      for (const character of "( a)") {
        const next = depth + (character === "(" ? 1 : character === ")" ? -1 : 0);
        if (next >= 0 && next <= 2) grow(text + character, next);
      }
    };
    grow("", 0);
    return found;
  }

  function withoutBrackets(text: string): string {
    let depth = 0;
    let kept = "";
    for (const [i, character] of [...text].entries()) {
      if (character === "(" && depth++ === 0 && text[i - 1] === " ") kept = kept.slice(0, -1);
      if (depth === 0) kept += character;
      if (character === ")") depth--;
    }
    return kept;
  }

  it("goes whole from the text o: reads, with the space before it", TIMEOUT, async () => {
    const objects = texts(full ? 10 : 7).map((oracle_text) => ({ oracle_text }));
    expect(
      await wrong(formula("faceOracleText"), objects, ({ oracle_text }) => [
        withoutBrackets(oracle_text as string),
      ]),
    ).toEqual([]);
  });
});

describe("a printed stat", () => {
  // Every text of up to 4 characters (6 with LCB_PROOFS=full, 1,948,717 texts) over those a
  // stat or a number holds. The shape check refuses one over 100 bytes, as a number of more
  // than 131,072 digits would fail the import.
  const longest = full ? 6 : 4;
  const symbols = ["0", "1", "+", "-", ".", "*", "X", "?", "²", "∞", "e"];
  const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

  it("reads as a number or as none when it is short", TIMEOUT, async () => {
    const stat = (text: string) => {
      if (text === "∞") return "Infinity";
      const plain = text.replace(/[*X?²]/g, "").replace(/[+-]$/, "");
      if (plain === "") return 0;
      return NUMBER.test(plain) ? Number(plain) + 0 : null;
    };
    const wrongStats: unknown[] = [];
    for (let length = 0; length <= longest; length++) {
      let batch: Card[] = [];
      const check = async () => {
        wrongStats.push(
          ...(await wrong(sql`(${formula("facePower")})[1]`, batch, ({ power }) =>
            stat(power as string),
          )),
        );
        batch = [];
      };
      for (const text of lists(symbols, length)) {
        batch.push({ power: text.join("") });
        if (batch.length === OBJECTS_PER_QUERY) await check();
      }
      if (batch.length > 0) await check();
    }
    expect(wrongStats).toEqual([]);
  });
});

describe("a printing's faces", () => {
  const face = (place: number) => ({
    name: `Face${place}`,
    oracle_text: `Rules${place}. ~ is also a Kind${place}.`,
    flavor_text: `Flavour${place}`,
    flavor_name: `Alias${place}`,
    mana_cost: `{${place}}`,
    type_line: "Land",
    watermark: `Mark${place}`,
    layout: `layout${place}`,
    illustration_id: `00000000-0000-4000-8000-00000000000${place}`,
  });
  const faces = Array.from({ length: MOST_FACES }, (_, i) => face(i + 1));
  const places = faces.map((_, i) => i + 1);
  const object = { name: faces.map((each) => each.name).join(" // "), card_faces: faces };
  const printing = { name: sql`(data->>'name')`, data: sql`data` };

  // Each expression that names the faces by number reads as many as a printing can have.
  it.each<[string, SQL, (place: number) => string]>([
    ["rules texts", formula("faceOracleText"), (place) => `Rules${place}.`],
    ["full rules texts", formula("faceFullOracleText"), (place) => `Rules${place}.`],
    ["flavour texts", formula("faceFlavorText"), (place) => `Flavour${place}`],
    ["mana costs", formula("faceManaCost"), (place) => `{${place}}`],
    ["permanents' mana costs", formula("permanentManaCost"), (place) => `{${place}}`],
    ["watermarks", formula("watermarks"), (place) => `mark${place}`],
    ["layouts", formula("faceLayouts"), (place) => `layout${place}`],
    ["pictures", formula("illustrationIds"), (place) => face(place).illustration_id],
    ["exact names", exactNamesOf(printing), (place) => `face${place}`],
    [
      "flavour names",
      flavorNameOf({ data: sql`data`, presentFields: sql`ARRAY['flavor_name']` }).whole,
      (place) => `Alias${place}`,
    ],
    [
      "indexed rules texts",
      indexedRulesText({ faceOracleText: sql`${formula("faceOracleText")}` }),
      (place) => `Rules${place}.`,
    ],
  ])("are all read for its %s", async (_, expression, mark) => {
    const [value] = await valuesOf(expression, [object]);
    const text = JSON.stringify(value);
    expect(places.filter((place) => !text.includes(mark(place)))).toEqual([]);
  });

  it("are all read for a type their rules text gives", async () => {
    const gives = places.map((place) => ({
      name: object.name,
      card_faces: places.map((each) => ({
        name: `Face${each}`,
        oracle_text: each === place ? "~ is also a Kind." : "",
      })),
    }));
    const might = mightGiveType({ faceTildeOracleText: sql`(${formula("faceTildeOracleText")})` });
    expect(await valuesOf(might, gives)).toEqual(places.map(() => true));
  });

  it("are refused past the number read, as are stats past the second", () => {
    const line = (card_faces: Card[], changes: Card = {}) =>
      processPrintingLine(
        editedLine(searchLine("Shock"), 1, { flavor_text: null, card_faces, ...changes }),
        1,
      );
    const plain = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ name: `Face${i}`, oracle_text: "" }));
    for (let count = 1; count <= MOST_FACES; count++)
      expect(line(plain(count)).kind).toBe("printing");
    expect(line(plain(MOST_FACES + 1)).kind).toBe("odd");
    for (const field of ["power", "toughness", "loyalty"]) {
      const withStat = (at: number) =>
        plain(3).map((each, i) => (i === at ? { ...each, [field]: "1" } : each));
      expect([0, 1, 2].map((at) => line(withStat(at)).kind)).toEqual([
        "printing",
        "printing",
        "odd",
      ]);
    }
    // Only the first two faces' own colours, mana values and type lines are read.
    for (const [field, value] of Object.entries({ colors: ["R"], cmc: 1, type_line: "Land" })) {
      const withOwn = (count: number) =>
        line(
          plain(count).map((each) => ({ ...each, [field]: value })),
          { [field]: undefined },
        ).kind;
      expect([1, 2, 3].map(withOwn), field).toEqual(["odd", "printing", "odd"]);
    }
  });
});

describe("a printing's pictures", () => {
  // Every way the card and up to 5 faces can share illustration IDs or have none: each
  // place is empty or the nth picture seen so far. Every other repeat is in capitals.
  const patterns = (length: number): number[][] =>
    length === 0
      ? [[]]
      : patterns(length - 1).flatMap((before) =>
          Array.from({ length: Math.max(0, ...before) + 2 }, (_, picture) => [...before, picture]),
        );
  const id = (picture: number) => `aaaaaaaa-0000-4000-8000-00000000000${picture}`;

  it("are listed once each, the card's own first and then by face", async () => {
    const objects = Array.from({ length: MOST_FACES + 1 }, (_, i) => patterns(i + 1))
      .flat()
      .flatMap((pattern) =>
        [undefined, null].map((none) => {
          const [own, ...faces] = pattern.map((picture, place) => {
            if (picture === 0) return withField("illustration_id", none);
            const text = id(picture);
            return { illustration_id: place % 2 ? text.toUpperCase() : text };
          });
          return { ...own, pattern, ...(faces.length > 0 ? { card_faces: faces } : {}) };
        }),
      );
    expect(objects).toHaveLength(2 * (2 + 5 + 15 + 52 + 203 + 877));
    expect(
      await wrong(formula("illustrationIds"), objects, ({ pattern }) =>
        [...new Set(pattern as number[])].filter((picture) => picture > 0).map(id),
      ),
    ).toEqual([]);
  });
});

describe("a printing's colours", () => {
  const BITS: Record<string, number> = { W: 1, U: 2, B: 4, R: 8, G: 16, C: 32, T: 0 };
  const sets = (letters: string) =>
    Array.from({ length: 2 ** letters.length }, (_, bits) =>
      [...letters].filter((_letter, i) => bits & (1 << i)),
    );
  const sum = (letters: unknown) =>
    [...new Set((letters as string[] | undefined) ?? [])].reduce(
      (all, letter) => all + BITS[letter]!,
      0,
    );

  // Every set of letters, also backwards with its first letter twice.
  it("are one bit a letter, whatever the list's order", async () => {
    const forms = (set: string[]) => [set, [...set, ...set.slice(0, 1)].reverse()];
    const colours = sets("WUBRG").flatMap(forms);
    const mana = sets("WUBRGCT").flatMap(forms);
    const identity = colours.map((color_identity) => ({ color_identity }));
    expect(await wrong(formula("colorIdentity"), identity, (o) => sum(o.color_identity))).toEqual(
      [],
    );
    const cards = colours.map((colors) => ({ colors }));
    expect(await wrong(formula("faceColors"), cards, (o) => [sum(o.colors)])).toEqual([]);
    const faces = colours.flatMap((front) =>
      colours.map((back) => ({ card_faces: [{ colors: front }, { colors: back }] })),
    );
    expect(
      await wrong(formula("faceColors"), faces, (o) => facesOf(o).map((face) => sum(face.colors))),
    ).toEqual([]);
    const produced = mana.map((produced_mana) => ({ produced_mana }));
    expect(await wrong(formula("producedMana"), produced, (o) => sum(o.produced_mana))).toEqual([]);
    expect(Math.max(...produced.map((o) => sum(o.produced_mana)))).toBe(63);
  });
});

describe("a day", () => {
  // The full run reads each day the shape check takes. A normal run's years include 2000, a
  // leap year, and 2100, which isn't one.
  const [first, last] = full ? ["0001-01-01", "9999-12-31"] : ["1990-01-01", "2109-12-31"];

  it("is the same in Postgres, in the daemon's words and in the calendar", TIMEOUT, async () => {
    const DAY = 86_400_000;
    const from = Date.parse(first) / DAY;
    const to = Date.parse(last) / DAY;
    const days = 100_000;
    for (let start = from; start <= to; start += days) {
      const count = Math.min(days, to - start + 1);
      const isoDays = Array.from({ length: count }, (_, i) =>
        new Date((start + i) * DAY).toISOString().slice(0, 10),
      );
      expect(isoDays.findIndex((iso, i) => dayOfIso(iso) !== start + i)).toBe(-1);
      const wrongDays = await database.rows(sql`
        SELECT n, data FROM (
          SELECT n, jsonb_build_object('released_at', iso) AS data
          FROM unnest(${`{${isoDays.join(",")}}`}::text::text[]) WITH ORDINALITY AS each (iso, n)
        ) AS each
        WHERE ${formula("releasedAt")} <> DATE '1970-01-01' + (${start}::int + n::int - 1)
        LIMIT 5`);
      expect(wrongDays).toEqual([]);
    }
  });
});

describe("a card's key", () => {
  // Three IDs stand for every way an oracle ID, a printing's ID and a key can agree.
  it("finds the printings that are a card's, alone and in a list", async () => {
    const [row] = await database.rows<{
      cases: number;
      found: number;
      wrong: unknown[] | null;
    }>(sql`
      WITH ids (id) AS (SELECT ('0000000' || n || '-0000-4000-8000-000000000000')::uuid
          FROM generate_series(1, 3) AS n),
        printing AS (SELECT o.id AS oracle_id, s.id AS scryfall_id, k.id AS key, l.id AS other
          FROM (SELECT id FROM ids UNION ALL SELECT NULL) AS o, ids AS s, ids AS k, ids AS l),
        tested AS (SELECT *, COALESCE(oracle_id, scryfall_id) = key AS wanted,
          ${isOfCard(sql`key`, { oracleId: sql`oracle_id`, scryfallId: sql`scryfall_id` })} AS found
          FROM printing)
      SELECT count(*)::int AS cases, count(*) FILTER (WHERE found)::int AS found,
        json_agg(tested) FILTER (WHERE found IS TRUE <> wanted
          OR (found IS NULL) <> (oracle_id IS NULL AND scryfall_id <> key)) AS wrong
      FROM tested`);
    expect(row).toEqual({ cases: 108, found: 36, wrong: null });
  });

  it("finds the same printings in a list as one by one", async () => {
    const [row] = await database.rows<{ cases: number; wrong: unknown[] | null }>(sql`
      WITH ids (id) AS (SELECT ('0000000' || n || '-0000-4000-8000-000000000000')::uuid
          FROM generate_series(1, 3) AS n),
        card_printing AS (SELECT o.id AS oracle_id, s.id AS scryfall_id
          FROM (SELECT id FROM ids UNION ALL SELECT NULL) AS o, ids AS s),
        asked AS (SELECT ARRAY(SELECT id FROM ids WHERE id::text LIKE ANY (likes)) AS keys
          FROM (VALUES (ARRAY[]::text[]), (ARRAY['00000001%']), (ARRAY['00000001%', '00000002%']),
            (ARRAY['0000000%'])) AS each (likes))
      SELECT count(*)::int AS cases, json_agg(card_printing) FILTER (WHERE
        ${isOfCards(sql`keys`)} IS DISTINCT FROM (COALESCE(oracle_id, scryfall_id) = ANY(keys))) AS wrong
      FROM card_printing, asked`);
    expect(row).toEqual({ cases: 48, wrong: null });
  });

  // Both sides name one card when their oracle IDs are written alike.
  it("is a reversible card's sides' oracle ID when they have the same one", async () => {
    const ids = ["aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE"];
    const other = "11111111-2222-4333-8444-555555555555";
    const objects = placed(
      "oracle_id",
      (place) => (place === 0 ? [undefined, null] : [undefined, null, ...ids, other]),
      2,
    )
      .filter((object) => facesOf(object).length === 2)
      .filter(
        (object) =>
          new Set(facesOf(object).map((face) => face.oracle_id)).size !== 2 ||
          !facesOf(object).every((face) => ids.includes(face.oracle_id as string)),
      );
    expect(objects).toHaveLength(2 * (25 - 2));
    expect(
      await wrong(formula("oracleId"), objects, (object) => {
        const [front, back] = facesOf(object).map((face) => face.oracle_id as string | undefined);
        return front && front === back ? front.toLowerCase() : null;
      }),
    ).toEqual([]);
  });
});

describe("a printing's exact names", () => {
  // Names over plain words, a separator and what a name drops, on 1 to 5 faces, where the
  // card's name is its faces' joined, as Scryfall writes it.
  it("hold every face's name and the whole name", async () => {
    const names = ["Ann", "Bob // Cy", "Dé, the +2", "//"];
    const objects = Array.from({ length: MOST_FACES }, (_, i) => [...lists(names, i + 1)])
      .flat()
      .map((faces) => ({ name: faces.join(" // "), card_faces: faces.map((name) => ({ name })) }));
    const held = await valuesOf<string[]>(
      exactNamesOf({ name: sql`(data->>'name')`, data: sql`data` }),
      objects,
    );
    const lost = objects.filter((object, i) =>
      [object.name, ...object.card_faces.map((face) => face.name)].some(
        (name) => !held[i]!.includes(nameWordAsMatched(name)),
      ),
    );
    expect(lost).toEqual([]);
  });
});
