import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import type { HttpClient } from "@/lib/http-client";
import { fetchSets } from "@/lib/scryfall/api";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { printingShape, setShape } from "@/lib/scryfall/shapes";
import { everyBuiltListedValue } from "@/lib/search/words";
import { resetScryfall } from "../db";
import { withTestDatabase } from "../import-helpers";
import { fixtureSetList, syntheticId, syntheticPrinting } from "../scryfall-fixtures";
import { runs } from "./runs";

// Postgres works out each printing's lookup columns from the stored object as it inserts
// it, all of a night's printings in one statement. So a value the shape check lets through
// that a column can't read once cost the whole night, or was read as nothing.

const database = withTestDatabase(resetScryfall);

// Leaves the field out.
const MISSING = undefined;
const NUMBERS = [
  ...[0, -1, 2147483647, 2147483648, -2147483648, -2147483649, 1.5, 1e21],
  ...[null, MISSING],
];
const ARTIST = "21e10012-06ae-44f2-b38d-3824dd2e73d4";

const isInteger32 = (value: unknown) =>
  value == null ||
  (Number.isInteger(value) && Number(value) >= -(2 ** 31) && Number(value) < 2 ** 31);
const whole = (column: string): Field => ({
  values: fc.constantFrom<unknown[]>(...NUMBERS),
  fits: isInteger32,
  columns: (value) => ({ [column]: value ?? null }),
});
const bitsOf = (letters: unknown, bits: Record<string, number>) =>
  Object.entries(bits).reduce(
    (sum, [letter, bit]) => sum + ((letters as string[] | null)?.includes(letter) ? bit : 0),
    0,
  );
const COLOURS = { W: 1, U: 2, B: 4, R: 8, G: 16 };
const letters = (allowed: string, others: unknown[]) =>
  fc.oneof(
    fc.array(fc.constantFrom<unknown[]>(...allowed), { maxLength: 8 }),
    fc.array(fc.constantFrom<unknown[]>(...allowed, ...others), { maxLength: 4 }),
    fc.constantFrom(null, MISSING),
  );
const eachIn = (value: unknown, allowed: string) =>
  Array.isArray(value) && value.every((letter) => [...allowed].includes(letter));

interface Field {
  values: fc.Arbitrary<unknown>;
  // Whether the lookup columns can read the value.
  fits: (value: unknown) => boolean;
  // What the columns that read it then hold.
  columns: (value: unknown) => Record<string, unknown>;
}
const FIELDS: Record<string, Field> = {
  tcgplayer_id: whole("tcgplayer_id"),
  tcgplayer_etched_id: whole("tcgplayer_etched_id"),
  edhrec_rank: whole("edhrec_rank"),
  penny_rank: whole("penny_rank"),
  cmc: {
    values: fc.constantFrom<unknown[]>(...NUMBERS),
    fits: (value) => typeof value === "number",
    columns: (value) => ({ face_mana_value: [value] }),
  },
  // T is Sole Performer's tap mana, of no colour (#104).
  produced_mana: {
    values: fc.oneof(fc.constant(["T"]), letters("WUBRGCT", ["X", "w", 1, null])),
    fits: (value) => value == null || eachIn(value, "WUBRGCT"),
    columns: (value) => ({ produced_mana: bitsOf(value, { ...COLOURS, C: 32 }) }),
  },
  color_identity: {
    values: letters("WUBRG", ["C", "T"]),
    fits: (value) => eachIn(value, "WUBRG"),
    columns: (value) => ({ color_identity: bitsOf(value, COLOURS) }),
  },
  colors: {
    values: letters("WUBRG", ["C", "T"]),
    fits: (value) => eachIn(value, "WUBRG"),
    columns: (value) => ({ face_colors: [bitsOf(value, COLOURS)] }),
  },
  // The next two may be left out but not null (#951).
  artist_ids: {
    values: fc.constantFrom<unknown[]>(null, MISSING, [], [ARTIST], [ARTIST, ARTIST], ["me"]),
    fits: (value) => value !== null && !(value as string[] | undefined)?.includes("me"),
    columns: (value) => ({ artist_count: (value as unknown[] | undefined)?.length ?? 0 }),
  },
  promo_types: {
    values: fc.oneof(
      fc.constantFrom(null, MISSING),
      fc.subarray(["ffvii", "ffx", "ff", "offxi", "boosterfun"]),
    ),
    fits: (value) => value !== null,
    columns: (value) => ({ promo_types: value ?? [] }),
  },
  frame_effects: {
    values: fc.constantFrom<unknown[]>(null, MISSING, [], ["showcase"], ["legendary", "etched"]),
    fits: () => true,
    columns: (value) => ({ frame_effects: value === MISSING ? [] : value }),
  },
  finishes: {
    values: fc.constantFrom<unknown[]>(null, MISSING, [], ["foil"], ["nonfoil", "etched"]),
    fits: (value) => value != null,
    columns: (value) => ({ finishes: value }),
  },
  keywords: {
    values: fc.constantFrom<unknown[]>(null, MISSING, [], ["Flash"], ["First strike", "Flying"]),
    fits: (value) => value != null,
    columns: (value) => {
      const words = (value as string[]).map((word) => word.toLowerCase().replace(" ", ""));
      const listed = words.join("|");
      return { folded_keywords: `|${listed}|` };
    },
  },
};

// Rules text, flavour text and mana cost are on the card or on its faces.
interface Text {
  oracle_text?: string | null;
  flavor_text?: string | null;
  mana_cost?: string | null;
}
interface Card extends Text {
  card_faces?: Text[] | null;
}
const some = fc.constantFrom("one", "two", "three (3)", "");
const text = (oracle: fc.Arbitrary<string | null | undefined>): fc.Arbitrary<Text> =>
  fc.record({
    oracle_text: oracle,
    flavor_text: fc.oneof(some, fc.constantFrom(null, MISSING, MISSING)),
    // Not null, which the cost columns hold as a null cost, where no cost is "". Scryfall
    // hasn't sent one.
    mana_cost: fc.constantFrom("{R}", "{2}{G/U}", "", MISSING),
  });
const textOr = (weight: number) =>
  text(
    fc.oneof({ weight, arbitrary: some }, { weight: 1, arbitrary: fc.constantFrom(null, MISSING) }),
  );
const cards: fc.Arbitrary<Card> = fc
  .tuple(
    textOr(3),
    fc.oneof(
      fc.constantFrom(MISSING, MISSING, null),
      fc.array(textOr(8), { maxLength: 6 }),
      fc.array(textOr(20), { minLength: 1, maxLength: 2 }),
    ),
    fc.boolean(),
  )
  // A card with faces repeats a face's flavour text, if it has any.
  .map(([card, faces, repeats]) => ({
    ...card,
    ...(faces?.length && repeats && { flavor_text: faces[0]!.flavor_text }),
    card_faces: faces,
  }));

const textFits = ({ card_faces: faces, ...card }: Card) => {
  if (faces === MISSING) return card.oracle_text != null;
  if (faces === null || faces.length === 0 || faces.length > 5) return false;
  return (
    faces.every((face) => face.oracle_text != null) &&
    (card.flavor_text == null || faces.some((face) => face.flavor_text === card.flavor_text))
  );
};
const textColumns = ({ card_faces: faces, ...card }: Card) => {
  const texts = faces ?? [card];
  const costs = texts.flatMap(({ mana_cost: cost }) => (cost ? [cost] : []));
  return {
    face_full_oracle_text: texts.map(({ oracle_text: rules }) => rules),
    face_flavor_text: texts.flatMap(({ flavor_text: flavour }) => flavour ?? []),
    face_mana_cost: costs.length > 0 ? costs : [""],
  };
};

const changes = fc
  .uniqueArray(fc.constantFrom(...Object.keys(FIELDS)), { minLength: 1, maxLength: 3 })
  .chain((names) =>
    fc.record(Object.fromEntries(names.map((name) => [name, FIELDS[name]!.values]))),
  );
const printings = fc.array(
  fc.oneof(
    { weight: 3, arbitrary: fc.record({ changed: changes }) },
    { weight: 1, arbitrary: fc.record({ changed: fc.constant({}), card: cards }) },
  ),
  { minLength: 1, maxLength: 6 },
);
type Printing = { changed: Record<string, unknown>; card?: Card };

const onlyCard = (card: Card): [Printing[], string] => [[{ changed: {}, card }], "is:ff"];
const only = (changed: Record<string, unknown>): [Printing[], string] => [[{ changed }], "is:ff"];

const isWords = everyBuiltListedValue().filter((word) => word.startsWith("is:"));
const everyPrinting = (word: string) =>
  search(database.db, { text: `${word} unique:prints include:extras include:unstocked` });

describe("a printing the shape check takes", () => {
  it("is stored with each lookup column holding its field, and leaves every is: word an answer", async () => {
    await fc.assert(
      fc.asyncProperty(printings, fc.constantFrom(...isWords), async (some, word) => {
        await database.rows(sql`DELETE FROM card_printing`);
        const taken: { id: string; columns: Record<string, unknown> }[] = [];
        for (const [n, { changed, card }] of (some as Printing[]).entries()) {
          const own = { name: `Card ${n}`, oracle_id: syntheticId(100 + n) };
          const faces = card?.card_faces?.map((face, i) => ({ name: `Face ${i}`, ...face }));
          const line = syntheticPrinting(n, {
            ...own,
            ...changed,
            ...card,
            ...(faces && { card_faces: faces }),
          });
          const result = processPrintingLine(line, n + 1);
          const fits =
            Object.entries(changed).every(([name, value]) => FIELDS[name]!.fits(value)) &&
            (!card || textFits(card));
          expect(result.kind, JSON.stringify({ ...changed, ...card })).toBe(
            fits ? "printing" : "odd",
          );
          if (result.kind !== "printing") continue;
          await database.rows(
            sql`INSERT INTO card_printing (data) VALUES (${result.printing.json}::text::jsonb)`,
          );
          const columns = Object.entries(changed).map(([name, value]) =>
            FIELDS[name]!.columns(value),
          );
          taken.push({
            id: syntheticId(n),
            columns: Object.assign({}, ...columns, card && textColumns(card)),
          });
        }
        const stored = new Map(
          (
            await database.rows<{ id: string; stored: Record<string, unknown> }>(sql`
              SELECT scryfall_id AS id, to_jsonb(p) - 'data' AS stored FROM card_printing p`)
          ).map((row) => [row.id, row.stored]),
        );
        expect(stored.size).toBe(taken.length);
        for (const { id, columns } of taken) expect(stored.get(id)).toMatchObject(columns);

        const finalFantasy = taken.flatMap(({ id, columns }) =>
          ["ffvii", "ffx"].some((game) =>
            (columns.promo_types as string[] | undefined)?.includes(game),
          )
            ? [id]
            : [],
        );
        const found = await everyPrinting("is:ff");
        expect(found.ok && found.cards.map(({ printing }) => printing.scryfallId).sort()).toEqual(
          finalFantasy.sort(),
        );
        expect(await everyPrinting(word)).toMatchObject({ ok: true });
      }),
      {
        ...runs(36),
        examples: [
          only({ tcgplayer_id: 2147483648 }),
          only({ produced_mana: ["T"] }),
          only({ artist_ids: null }),
          only({ promo_types: null }),
          onlyCard({ oracle_text: "one", card_faces: null }),
          onlyCard({ oracle_text: "one", card_faces: [] }),
        ],
      },
    );
  });
});

const setList = (sets: unknown[]): Pick<HttpClient, "getJson"> => ({
  getJson: async () => ({ object: "list", has_more: false, data: sets }),
});

describe("a set the shape check takes", () => {
  it("is stored with its TCGplayer group ID, and one whose ID fits no column fails the list by name", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom(...NUMBERS), { maxLength: 4 }), async (groups) => {
        await database.rows(sql`DELETE FROM card_set`);
        const sets = groups.map((group, n) => ({
          ...fixtureSetList.data.find(({ code }) => code === "m11"),
          id: syntheticId(n),
          code: `t${n}`,
          tcgplayer_id: group,
        }));
        const reading = fetchSets(setList(sets) as HttpClient);
        const bad = groups.findIndex((group) => !isInteger32(group));
        if (bad >= 0) {
          await expect(reading).rejects.toThrow(`Scryfall set list: set 't${bad}': tcgplayer_id`);
          return;
        }
        for (const set of await reading)
          await database.rows(
            sql`INSERT INTO card_set (data) VALUES (${JSON.stringify(set)}::text::jsonb)`,
          );
        expect(
          await database.rows(sql`SELECT code, tcgplayer_id AS group FROM card_set ORDER BY code`),
        ).toEqual(groups.map((group, n) => ({ code: `t${n}`, group: group ?? null })));
      }),
      runs(25),
    );
  });
});

describe("a date from Scryfall", () => {
  // Every month and day of years at each edge, day 0, 31 February and year 0 included (#26).
  it("is taken exactly when Postgres reads it as that same day", async () => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const years = ["0000", "0001", "0999", "1900", "2000", "2023", "2024", "9999"];
    const written = years.flatMap((year) =>
      Array.from({ length: 14 }, (_, month) =>
        Array.from({ length: 33 }, (_, day) => `${year}-${pad(month)}-${pad(day)}`),
      ).flat(),
    );
    const others = ["", "2024", "2024-1-5", "24-01-05", "12024-01-05", "+2024-01-05", "-2024-01-05"]
      .concat(["2024-01-05 ", " 2024-01-05", "2024-01-05T00:00:00Z", "20240105", "2024/01/05"])
      .concat(["infinity", "today", "epoch", "2024-01-05 BC", "January 5, 2024"]);
    const dates = [...written, ...others];
    const read = await database.rows<{ date: string; day: string | null }>(sql`
      SELECT date, CASE WHEN date ~ '^\\d{4}-\\d{2}-\\d{2}$' AND pg_input_is_valid(date, 'date')
        THEN to_char(date::date, 'YYYY-MM-DD') END AS day
      FROM jsonb_array_elements_text(${JSON.stringify(dates)}::text::jsonb) AS dates (date)`);
    const same = read.filter(({ date, day }) => date === day).map(({ date }) => date);
    // 5 common years and 2 leap ones.
    expect(same).toHaveLength(5 * 365 + 2 * 366);

    const fields = {
      "a printing's release": (date: string) => printingShape.shape.released_at.safeParse(date),
      "a printing's preview": (date: string) =>
        printingShape.shape.preview.safeParse({ previewed_at: date }),
      "a set's release": (date: string) => setShape.shape.released_at.safeParse(date),
    };
    for (const [field, parse] of Object.entries(fields)) {
      expect(
        dates.filter((date) => parse(date).success),
        field,
      ).toEqual(same);
    }
  });
});
