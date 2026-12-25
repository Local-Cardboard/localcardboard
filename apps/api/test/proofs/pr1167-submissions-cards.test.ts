import { SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { onlyAsciiLettersAndDigits } from "@/db/fold";
import { isShortMatchedName, writtenCards } from "@/db/written-cards";
import type { DeckEntry } from "@/lib/deck/deck-list";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import {
  criteriaLines,
  digitalKeywordLines,
  editedLine,
  extrasLines,
  loadPrintings,
  loadSets,
  markMissing,
  printingId,
  searchLine,
  searchLines,
  setIdOf,
  setListLines,
} from "../search-fixtures";

// Claims (#1167): each entry of a deck gets the same card whichever of the three shapes of the
// lookup the rest of the deck selects, and trying the entered set code and exact number first
// picks what the whole set lookup would have.
//
// Bounds: combinations of the field values below, all of them with LCB_PROOFS=full, and every pair
// of printings of the kinds below under one set code and number. LIMIT 1 takes the first of an
// order, so pairs decide it. Runs the statement of db/written-cards.ts with its switches turned.

const full = process.env.LCB_PROOFS === "full";
let database: TestDatabase;

const setLine = (code: string, codes: object = {}, id = setIdOf(code)) =>
  JSON.stringify({
    ...(JSON.parse(setListLines[0]!) as object),
    arena_code: undefined,
    mtgo_code: undefined,
    id,
    code,
    name: code,
    ...codes,
  });
const shock = searchLine("Shock");

// The kinds of printing an entry "Shock (OWN) 7a" could take: its set code's own, by the
// current set, a dropped one or none, or a set with that code in Arena or Magic Online, and
// its number as written or in other letters. The last three can't answer it.
interface Kind {
  set: string;
  set_id: string | null;
  number: string;
  name?: string;
  missing?: true;
}
const OLD_OWN = syntheticId(990);
const KINDS: Kind[] = [
  ...(["7a", "7A"] as const).flatMap((number) => [
    { set: "own", set_id: setIdOf("own"), number },
    { set: "own", set_id: OLD_OWN, number },
    { set: "own", set_id: null, number },
    { set: "are", set_id: setIdOf("are"), number },
    { set: "mgo", set_id: setIdOf("mgo"), number },
    { set: "mgo", set_id: null, number },
  ]),
  { set: "own", set_id: setIdOf("own"), number: "7a", missing: true },
  { set: "own", set_id: setIdOf("own"), number: "7a", name: "Shocker" },
  { set: "own", set_id: setIdOf("own"), number: "7ab" },
];
const PAIRS = KINDS.flatMap((_, one) => KINDS.slice(one).map((__, more) => [one, one + more]));
const numberOf = (pair: number, kind: number) => KINDS[kind]!.number.replace("7", `${pair + 1}00`);
const idOf = (pair: number, place: number) => syntheticId(10_000 + 2 * pair + place);

beforeAll(async () => {
  database = await openTestDatabase();
  // As the site's own reads do (readsBefore). Compiling this statement can take longer than a test may.
  await database.rows(sql`SET jit = off`);
  await resetScryfall(database);
  await loadSets(database, [
    setLine("own"),
    setLine("are", { arena_code: "own" }),
    setLine("mgo", { mtgo_code: "own" }),
  ]);
  const flavored = editedLine(
    criteriaLines.find((line) => line.includes('"Mechagodzilla'))!,
    991,
    {
      flavor_name: "国士無双",
    },
  );
  await loadPrintings(
    database,
    [
      ...searchLines,
      ...extrasLines,
      criteriaLines.find((line) => line.includes('"Mechagodzilla'))!,
      flavored,
      editedLine(shock, 992, { flavor_name: "OX", set: "are", collector_number: "5" }),
      editedLine(shock, 993, { set: "own", collector_number: "A5" }),
      ...PAIRS.flatMap((pair, number) =>
        pair.map((kind, place) =>
          editedLine(shock, 0, {
            id: idOf(number, place),
            set: KINDS[kind]!.set,
            set_id: KINDS[kind]!.set_id ?? setIdOf("own"),
            name: KINDS[kind]!.name ?? "Shock",
            collector_number: numberOf(number, kind),
          }),
        ),
      ),
    ],
    { digital: digitalKeywordLines },
  );
  const paired = PAIRS.flatMap((pair, number) =>
    pair.map((kind, place) => ({ kind: KINDS[kind]!, id: idOf(number, place) })),
  );
  const setless = paired
    .filter(({ kind }) => kind.set_id === null)
    .map(({ id }) => sql`${id}::uuid`);
  await database.rows(sql`UPDATE card_printing SET data = data - 'set_id'
    WHERE scryfall_id IN (${sql.join(setless, sql`, `)})`);
  await markMissing(
    database,
    paired.filter(({ kind }) => kind.missing).map(({ id }) => id),
  );
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

const entry = (written: Partial<DeckEntry> & { name: string }): DeckEntry => ({
  section: "main",
  quantity: 1,
  ...written,
});

type Row = Record<string, unknown> & { place: number };

const chunkText = (chunk: unknown) => String((chunk as { value?: unknown }).value);

// Whether the statement for these entries runs the lookup.
function runs(entries: DeckEntry[], lookup: string): boolean {
  const { queryChunks } = writtenCards(entries);
  const at = queryChunks.findIndex((chunk) =>
    chunkText(chunk).trimEnd().endsWith(`AS ${lookup} ON`),
  );
  return chunkText((queryChunks[at + 1] as SQL).queryChunks[0]) === "true";
}

// The statement for these entries, with the lookups in `on` switched as told.
function switched(entries: DeckEntry[], on: Record<string, boolean>): SQL {
  const chunks = [...writtenCards(entries).queryChunks];
  for (const [lookup, value] of Object.entries(on)) {
    const at = chunks.findIndex((chunk) => chunkText(chunk).trimEnd().endsWith(`AS ${lookup} ON`));
    if (at < 0) throw new Error(`the statement has no switch for ${lookup}`);
    chunks[at + 1] = value ? sql`true` : sql`false`;
  }
  return new SQL(chunks);
}

const WITH_SETS = { by_literal_number: true, entry_set: true, by_number: true };
const EVERY = Object.fromEntries(
  ["by_id", "by_digital", "shown_card", "by_literal_number", "entry_set", "by_number"]
    .concat("short_flavor_match", "by_rebalanced_name")
    .map((lookup) => [lookup, true]),
);

describe("an entry's card", () => {
  const NAMES = [
    "Shock",
    "Lightning Bolt",
    "Fire // Ice",
    "Mechagodzilla, the Weapon",
    "All in Good Time",
    "No Such Card",
  ];
  const FULL_NAMES = ["国士無双", "ox", "ぶどう弾", "…", "A-Shock", "A-No Such Card", "_____"];
  const SETS = full
    ? [undefined, "own", "OWN", "are", "mgo", "m11", "nope"]
    : [undefined, "OWN", "mgo", "m11"];
  const NUMBERS = full ? [undefined, "a5", "A5", "5", "146", "999"] : [undefined, "a5", "146"];
  const digital = JSON.parse(digitalKeywordLines[0]!) as { id: string };
  // A shown printing, one gone from Scryfall whose card has others, a digital one and none.
  const gone = PAIRS.findIndex(([, second]) => KINDS[second!]!.missing);
  const IDS = [printingId("Shock"), idOf(gone, 1), digital.id, syntheticId(999)];
  const SECTIONS = full ? (["main", "schemes"] as const) : (["main"] as const);

  const written = (names: string[], sets: (string | undefined)[], ids: (string | undefined)[]) =>
    SECTIONS.flatMap((section) =>
      names.flatMap((name) =>
        sets.flatMap((setCode) =>
          NUMBERS.flatMap((collectorNumber) =>
            ids.map((scryfallId) => entry({ section, name, setCode, collectorNumber, scryfallId })),
          ),
        ),
      ),
    );

  it("is the same in each of the three shapes of the lookup", async () => {
    const entries = [
      ...written([...NAMES, ...FULL_NAMES], SETS, [undefined]),
      ...written(["Shock", "国士無双", "A-Shock"], SETS, IDS),
    ];
    // Each entry goes with those that select the shape it selects alone, and a deck has the
    // widest shape any of its entries selects.
    const shapeOf = (each: DeckEntry) => {
      if (runs([each], "by_id")) return "full";
      return runs([each], "by_number") ? "with sets" : "names only";
    };
    const inOrder: DeckEntry[] = [];
    const own: Row[] = [];
    for (const shape of ["names only", "with sets", "full"]) {
      const ofShape = entries.filter((each) => shapeOf(each) === shape);
      expect(ofShape.length, shape).toBeGreaterThan(full ? 50 : 15);
      const found = await database.rows<Row>(writtenCards(ofShape));
      expect(found, shape).toEqual(await database.rows<Row>(switched(ofShape, WITH_SETS)));
      expect(found, shape).toEqual(await database.rows<Row>(switched(ofShape, EVERY)));
      inOrder.push(...ofShape);
      own.push(...found);
    }
    expect(inOrder).toHaveLength(entries.length);
    const together = await database.rows<Row>(writtenCards(inOrder));
    expect(together).toEqual(own.map((row, place) => ({ ...row, place })));
    // The values reach every kind of answer.
    for (const answer of [
      "by_id",
      "by_digital",
      "shown_name",
      "by_number",
      "by_name",
      "by_flavor_name",
      "by_rebalanced_name",
    ])
      expect(
        together.some((row) => row[answer] !== null),
        answer,
      ).toBe(true);
  });

  it("counts a name as short exactly where the statement does, for every character", async () => {
    const most = full ? 0x10ffff : 0x2fff;
    const [counted] = await database.rows<{ codes: number[] }>(sql`
      SELECT array_agg(code ORDER BY code) AS codes FROM generate_series(1, ${most}::int) AS code
      WHERE code NOT BETWEEN 55296 AND 57343
        AND length(${onlyAsciiLettersAndDigits(sql`chr(code)`)}) > 0`);
    const kept = Array.from({ length: most + 1 }, (_, code) => code).filter(
      (code) => !isShortMatchedName(String.fromCodePoint(code).repeat(3)),
    );
    expect(counted!.codes).toEqual(kept);
  });

  it("is the printing the whole set lookup takes, when its set and exact number come first", async () => {
    const entries = PAIRS.map((_, number) =>
      entry({ name: "Shock", setCode: "OWN", collectorNumber: `${number + 1}00a` }),
    );
    const quick = await database.rows<Row>(writtenCards(entries));
    const whole = await database.rows<Row>(switched(entries, { by_literal_number: false }));
    const kindOf = (row: Row) => {
      if (row.by_number === null) return "none";
      const { scryfall_id } = JSON.parse(row.by_number as string) as { scryfall_id: string };
      return PAIRS[row.place]!.find((_, place) => idOf(row.place, place) === scryfall_id);
    };
    expect(quick.map(kindOf)).toEqual(whole.map(kindOf));
    // Two printings of one kind tie in both orders, so only the kind is compared.
    const other = (row: Row) => ({ ...row, by_number: null });
    expect(quick.map(other)).toEqual(whole.map(other));
  });
});
