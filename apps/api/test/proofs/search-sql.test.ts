// The search's own conditions, orders and lists (src/db/search), proved on small domains: each
// real condition runs on every row of a made-up table, and its answers are compared with the
// law written out here. Each test's name gives its bounds, which LCB_PROOFS=full widens. The
// laws for costs and orders of any size are in
// .agents/skills/verify-invariants/smt/search-sql.py.

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RESULT_KEYS, termCondition, WORD_GROUPS } from "@/db/search/engine";
import { rows } from "@/db/query";
import { extrasCondition } from "@/db/search/extras";
import { colourPlace, resultOrder } from "@/db/search/order";
import { representativeOrder } from "@/db/search/representative";
import { ownSetIsOne } from "@/db/search/set-lookup";
import { SET_NICKNAMES, setNicknameOf, squashed } from "@/db/search/set-nicknames";
import { cardPrinting, cardSet } from "@/db/schema";
import { defaultDirection } from "@/lib/search/display-options";
import { type Comparison, readSearch } from "@/lib/search/reader";
import { everyBuiltListedValue, searchWords } from "@/lib/search/words";
import { openTestDatabase, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import { editedLine, searchLine } from "../search-fixtures";
import {
  compare,
  COMPARISONS,
  conditionOf,
  FULL,
  inPassing,
  inState,
  insertPrintings,
  NOWHERE,
  range,
  rendered,
  type Row,
  sequences,
  stateColumns,
  STATES,
  termOf,
  truths,
  upTo,
} from "./search-sql-rows";

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(() => database.close());

const comparisonsOf = (word: string) => searchWords[word]!.comparisons ?? COMPARISONS;
const builtValues = (word: string) =>
  Object.entries(searchWords[word]!.values ?? {})
    .filter(([, value]) => value.built && !value.noData)
    .map(([value]) => value);

describe("the lists behind the search words", () => {
  // engine.ts joins the word groups with Object.assign, where a second builder for a
  // word would silently replace the first.
  it("give each word and each is: value one builder", () => {
    const named = (...kinds: (keyof (typeof WORD_GROUPS)[number])[]) =>
      WORD_GROUPS.flatMap((group) => kinds.flatMap((kind) => Object.keys(group[kind] ?? {})));
    for (const names of [
      named("conditions", "copyConditions"),
      named("isWords", "copyIsWords"),
      named("checks"),
      named("keptWarnings"),
    ]) {
      expect(names).toEqual([...new Set(names)]);
    }
  });

  it("give every listed value a condition, on a printing and on a copy", () => {
    const searches = everyBuiltListedValue().filter((text) => !text.includes(" "));
    expect(searches.length).toBeGreaterThan(300);
    for (const text of searches) {
      const [, word = "", value] = /^(\w+):(.+)$/.exec(text)!;
      for (const comparison of comparisonsOf(word)) {
        const term = termOf(`${word}${comparison}${value}`);
        for (const side of ["printing", "pair"] as const) {
          expect(() => rendered(termCondition(term, side, NOWHERE)), text).not.toThrow();
        }
      }
    }
  });

  it("give every order:, direction:, prefer: and unique: value its SQL", () => {
    const orders = builtValues("order");
    expect(orders).toHaveLength(14);
    for (const order of orders) {
      for (const direction of [...builtValues("direction"), defaultDirection(order)]) {
        const { by, pick } = resultOrder(order, direction as "asc" | "desc");
        // The last key is the printing's ID, so no two results share a place.
        expect(rendered(by).sql).toMatch(/, scryfall_id$/);
        expect(() => representativeOrder(pick)).not.toThrow();
      }
    }
    for (const prefer of [undefined, ...builtValues("prefer")]) {
      expect(() => representativeOrder(prefer)).not.toThrow();
    }
    expect(Object.keys(RESULT_KEYS).sort()).toEqual(builtValues("unique").sort());
  });

  it("give each set nickname one set, as a player can type it", () => {
    const listed = Object.entries(SET_NICKNAMES).flatMap(([code, nicknames]) =>
      nicknames.map((nickname) => ({ code, nickname })),
    );
    const names = listed.map(({ nickname }) => nickname);
    expect(names).toEqual([...new Set(names)]);
    for (const { code, nickname } of listed) {
      expect(squashed(nickname)).toBe(nickname);
      expect(setNicknameOf(nickname)).toBe(code);
    }
    // So a name squashed twice is the name squashed once, whatever character it holds.
    const last = FULL ? 0x10ffff : 0x2fff;
    const changed = range(0, last)
      .map((character) => squashed(`a${String.fromCodePoint(character)}b`))
      .filter((name) => squashed(name) !== name);
    expect(changed).toEqual([]);
  });
});

describe("a colour word", () => {
  const LETTERS = "wubrg";
  const lettersOf = (bits: number, letters: string) =>
    [...letters].filter((_, i) => bits & (1 << i)).join("");
  const kinds = (bits: number) => range(0, 5).filter((i) => bits & (1 << i)).length;
  // The colours as sets, spelled out without the SQL's bit tricks.
  const compareSets = (a: number, comparison: Comparison, b: number): boolean => {
    const each = range(0, 5).map((i) => [Boolean(a & (1 << i)), Boolean(b & (1 << i))] as const);
    const within = each.every(([inA, inB]) => !inA || inB);
    const covers = each.every(([inA, inB]) => inA || !inB);
    if (comparison === ":" || comparison === "=") return within && covers;
    if (comparison === "!=") return !(within && covers);
    if (comparison === "<=") return within;
    if (comparison === "<") return within && !covers;
    return comparison === ">=" ? covers : covers && !within;
  };
  // `:` is "fits a deck of these" for id:, "at least these" for c: and produces:, and
  // "exactly" for no colour at all.
  const read = (word: string, comparison: Comparison, bits: number): Comparison => {
    if (comparison !== ":") return comparison;
    if (word === "id") return "<=";
    return word === "c" && bits === 0 ? "=" : ">=";
  };
  const multicolour = (comparison: Comparison, count: number) =>
    comparison === "<=" || (comparison === "<" || comparison === "!=" ? count < 2 : count >= 2);

  it("compares every pair of colour sets as sets (32 by 32 by 7, on c: and id:)", async () => {
    const rows = range(0, 31).map((bits) => ({ face_colors: [bits], color_identity: bits }));
    const columns = { face_colors: "smallint[]", color_identity: "smallint" };
    const cases = ["c", "id"].flatMap((word) =>
      COMPARISONS.flatMap((comparison) => [
        ...range(0, 31).map((bits) => ({
          text: `${word}${comparison}${lettersOf(bits, LETTERS) || "c"}`,
          holds: (own: number) => compareSets(own, read(word, comparison, bits), bits),
        })),
        ...range(0, 5).map((count) => ({
          text: `${word}${comparison}${count}`,
          holds: (own: number) => compare(kinds(own), comparison, count),
        })),
        {
          text: `${word}${comparison}m`,
          holds: (own: number) => multicolour(comparison, kinds(own)),
        },
      ]),
    );
    const found = await truths(
      database,
      [{ name: "card_printing", columns, rows }],
      cases.map(({ text }) => conditionOf(text)),
    );
    expect(found).toEqual(range(0, 31).map((own) => cases.map(({ holds }) => holds(own))));
  });

  it("finds a two-faced card when either face matches (1,024 pairs of faces)", async () => {
    const pairs = sequences(range(0, 31), 2);
    const texts = COMPARISONS.flatMap((comparison) =>
      ["c", "w", "ub", "wubrg"].map((value) => `c${comparison}${value}`),
    );
    const conditions = texts.map((text) => conditionOf(text));
    const table = (rows: Row[]) =>
      [{ name: "card_printing", columns: { face_colors: "smallint[]" }, rows }] as const;
    const one = await truths(
      database,
      [...table(range(0, 31).map((bits) => ({ face_colors: [bits] })))],
      conditions,
    );
    const two = await truths(
      database,
      [...table(pairs.map((pair) => ({ face_colors: pair })))],
      conditions,
    );
    expect(two).toEqual(
      pairs.map(([front, back]) => texts.map((_, k) => one[front!]![k]! || one[back!]![k]!)),
    );
  });

  it("compares every pair of mana sets as sets (64 by 64 by 7, on produces:)", async () => {
    const MANA = `${LETTERS}c`;
    const rows = range(0, 63).map((bits) => ({ produced_mana: bits }));
    const cases = COMPARISONS.flatMap((comparison) => [
      ...range(1, 63).map((bits) => ({
        text: `produces${comparison}${lettersOf(bits, MANA)}`,
        holds: (own: number) =>
          compareSets(own, read("produces", comparison, bits), bits) &&
          (own !== 0 || (comparison !== "<" && comparison !== "<=")),
      })),
      ...range(0, 6).map((count) => ({
        text: `produces${comparison}${count}`,
        holds: (own: number) => compare(kinds(own), comparison, count),
      })),
      {
        text: `produces${comparison}m`,
        holds: (own: number) => own !== 0 && multicolour(comparison, kinds(own)),
      },
    ]);
    const found = await truths(
      database,
      [{ name: "card_printing", columns: { produced_mana: "smallint" }, rows }],
      cases.map(({ text }) => conditionOf(text)),
    );
    expect(found).toEqual(range(0, 63).map((own) => cases.map(({ holds }) => holds(own))));
  });
});

it("order:color gives every card a place (32 colours by 32 identities by 3 type lines)", async () => {
  const typeLines = ["Creature — Bear", "Land Creature — Dryad", "Creature — Elf // Land"];
  const rows = typeLines.flatMap((type_line) =>
    sequences(range(0, 31), 2).map(([front, identity]) => ({
      type_line,
      face_colors: [front, 31],
      color_identity: identity,
    })),
  );
  const columns = { type_line: "text", face_colors: "smallint[]", color_identity: "smallint" };
  const asked = [{ name: "card_printing", columns, rows }];
  const places = await database.rows<{ row: string }>(sql`WITH card_printing AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(asked[0]!.rows)}::text::jsonb)
        AS made_up (type_line text, face_colors smallint[], color_identity smallint))
    SELECT json_build_object('type', type_line, 'front', face_colors[1],
      'identity', color_identity, 'place', ${colourPlace})::text AS row FROM card_printing`);
  const placeOf = new Map<string, number>();
  for (const { row } of places) {
    const { type, front, identity, place } = JSON.parse(row);
    expect(place).toEqual(expect.any(Number));
    // Coloured cards go by their front, colourless ones and lands by their identity.
    const kind = /^Land/.test(type) ? "3 land" : front ? "1 coloured" : "2 colourless";
    const key = `${kind} ${front && kind[0] === "1" ? front : identity}`;
    expect(placeOf.get(key) ?? place, key).toBe(place);
    placeOf.set(key, place);
  }
  expect(placeOf.size).toBe(31 + 32 + 32);
  const inOrder = [...placeOf].sort(([, a], [, b]) => a - b).map(([key]) => key[0]);
  expect(new Set(placeOf.values()).size).toBe(placeOf.size);
  expect(inOrder.join("")).toBe("1".repeat(31) + "2".repeat(32) + "3".repeat(32));
});

describe("a number word", () => {
  // A star is 0, as the lookup columns read it, and ∞ is above every number.
  const STATS = [null, "-1", "0", "0.5", "1", "2", "Infinity"];
  const NUMBERS = ["-1", "0", ".5", "1", "2", "3"];
  const matches = (stats: (string | null)[], comparison: Comparison, wanted: string) =>
    stats.some((stat) => stat !== null && compare(Number(stat), comparison, Number(wanted)));

  it("finds a card when one face's stat meets it (343 cards by 42 comparisons by 4 words)", async () => {
    const faces = sequences(STATS, 3);
    const rows = faces.map((stats) => ({
      face_power: stats,
      face_toughness: stats,
      face_loyalty: stats,
      face_mana_value: stats,
    }));
    const columns = Object.fromEntries(Object.keys(rows[0]!).map((name) => [name, "numeric[]"]));
    const cases = COMPARISONS.flatMap((comparison) =>
      NUMBERS.flatMap((number) =>
        ["pow", "tou", "loy", "mv"].map((word) => ({ word, comparison, number })),
      ),
    );
    const found = await truths(
      database,
      [{ name: "card_printing", columns, rows }],
      cases.map(({ word, comparison, number }) => conditionOf(`${word}${comparison}${number}`)),
    );
    expect(found).toEqual(
      faces.map((stats) =>
        cases.map(({ comparison, number }) => matches(stats, comparison, number)),
      ),
    );
  });

  it("compares two stats face by face (49 by 49 pairs of stats by 7 comparisons)", async () => {
    const pairs = sequences(sequences(STATS, 2), 2);
    const rows = pairs.map(([power, toughness]) => ({
      face_power: power,
      face_toughness: toughness,
    }));
    const columns = { face_power: "numeric[]", face_toughness: "numeric[]" };
    const found = await truths(
      database,
      [{ name: "card_printing", columns, rows }],
      COMPARISONS.map((comparison) => conditionOf(`pow${comparison}tou`)),
    );
    expect(found).toEqual(
      pairs.map(([power, toughness]) =>
        COMPARISONS.map((comparison) =>
          toughness!.some((stat) => stat !== null && matches(power!, comparison, stat)),
        ),
      ),
    );
  });
});

describe("m:", () => {
  const SYMBOLS = ["{0}", "{1}", "{2}", "{X}", "{W}", "{U}", "{W/U}", "{2/W}"];
  const costOf = (symbols: string[]) => {
    const counts = new Map<string, number>();
    let generic = 0;
    for (const symbol of symbols) {
      if (/^\{\d+\}$/.test(symbol)) generic += Number(symbol.slice(1, -1));
      else counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
    }
    return { empty: symbols.length === 0, generic, counts };
  };
  type Cost = ReturnType<typeof costOf>;
  const holds = (own: Cost, comparison: Comparison, wanted: Cost) => {
    const each = [...new Set([...own.counts.keys(), ...wanted.counts.keys()])].map(
      (symbol) => [own.counts.get(symbol) ?? 0, wanted.counts.get(symbol) ?? 0] as const,
    );
    each.push([own.generic, wanted.generic]);
    // A card with no cost at all has less than {0}.
    const atLeast = !own.empty && each.every(([a, b]) => a >= b);
    const atMost = each.every(([a, b]) => a <= b);
    if (comparison === ":" || comparison === ">=") return atLeast;
    if (comparison === "<=") return atMost;
    if (comparison === "=") return atLeast && atMost;
    if (comparison === "!=") return !(atLeast && atMost);
    return comparison === ">" ? atLeast && !atMost : atMost && !atLeast;
  };

  const [longestCost, longestValue] = FULL ? [4, 3] : [2, 2];
  it(`compares costs symbol by symbol (up to ${longestCost} against up to ${longestValue} of 8 symbols)`, async () => {
    const costs = upTo(SYMBOLS, longestCost);
    // The order of the symbols in a value doesn't reach the SQL, which counts them.
    const values = upTo(SYMBOLS, longestValue).filter(
      (symbols) =>
        symbols.length > 0 &&
        symbols.every((s, i) => i === 0 || SYMBOLS.indexOf(symbols[i - 1]!) <= SYMBOLS.indexOf(s)),
    );
    const cases = COMPARISONS.flatMap((comparison) =>
      values.map((value) => ({ comparison, value: value.join(""), wanted: costOf(value) })),
    );
    const found = await truths(
      database,
      [
        {
          name: "card_printing",
          columns: { face_mana_cost: "jsonb" },
          rows: costs.map((cost) => ({ face_mana_cost: [cost.join("")] })),
        },
      ],
      cases.map(({ comparison, value }) => conditionOf(`m${comparison}${value}`)),
    );
    const wrong = costs.flatMap((cost, i) => {
      const own = costOf(cost);
      return cases
        .filter(({ comparison, wanted }, k) => found[i]![k] !== holds(own, comparison, wanted))
        .map(({ comparison, value }) => `${cost.join("")} m${comparison}${value}`);
    });
    expect(wrong).toEqual([]);
  }, 300_000);
});

describe("a set a printing belongs to", () => {
  // Each world is a few sets with their own codes: each holds code a or b, and once held
  // any of the two. A dropped set's code can pass to a new one.
  const codes = ["a", "b"];
  const kindsOfSet = codes.flatMap((code) =>
    [[], ["a"], ["b"], ["a", "b"]].map((former) => ({ code, former })),
  );
  const setId = (world: number, set: number) => syntheticId(world * 10 + set + 1);
  const size = FULL ? 3 : 2;
  const places = range(0, size - 1);
  const worlds = sequences(kindsOfSet, size);

  it(`is one set at most, and the one its set ID names (${worlds.length} worlds of ${size} sets)`, async () => {
    const sets = worlds.flatMap((world, w) =>
      world.map(({ code, former }, s) => ({
        scryfall_id: setId(w, s),
        code: `${code}${w}`,
        former_codes: former.map((name) => `${name}${w}`),
        set_type: `kind${s}`,
      })),
    );
    // Its set ID names a set of its world, one no set has, or none is stored.
    const rows = worlds.flatMap((_, w) =>
      codes.flatMap((code) =>
        [...places, size, null].map((s) => ({
          world: w,
          set_code: `${code}${w}`,
          set_id: s === null ? null : setId(w, s),
          own: s,
        })),
      ),
    );
    const found = await truths(
      database,
      [
        { name: "card_printing", columns: { set_code: "text", set_id: "uuid" }, rows },
        {
          name: "card_set",
          columns: {
            scryfall_id: "uuid",
            code: "text",
            former_codes: "text[]",
            set_type: "text",
          },
          rows: sets,
        },
      ],
      places.map((s) => ownSetIsOne(cardPrinting, sql`${cardSet.setType} = ${`kind${s}`}`)),
    );
    rows.forEach(({ world, own, set_code }, i) => {
      const belongs = places.filter((s) => found[i]![s]);
      expect(found[i]).not.toContain(null);
      if (own !== null) {
        expect(belongs).toEqual(own < size ? [own] : []);
        return;
      }
      const code = set_code[0]!;
      const holders = places.filter((s) => {
        const set = worlds[world]![s]!;
        return set.code === code || set.former.includes(code);
      });
      const current = holders.filter((s) => worlds[world]![s]!.code === code);
      expect(belongs).toEqual(holders.length === 1 ? current : []);
    });
  });

  it("is one current set for each code, whose date date: reads (16 pairs)", async () => {
    const states = sequences(["qqa", "qqb"], 2).flatMap((pair) =>
      sequences([false, true], 2).map((missing) => ({ pair, missing })),
    );
    expect(states).toHaveLength(16);
    await inPassing(database, async (tx) => {
      const printing = editedLine(searchLine("Shock"), 1, { released_at: "2021-01-01" });
      await tx.execute(insertPrintings([printing]));
      for (const { pair, missing } of states) {
        let after: { after: boolean }[] = [];
        const tried = tx.transaction(async (step) => {
          for (const [i, code] of pair.entries()) {
            const data = JSON.stringify({
              id: syntheticId(900_000 + i),
              code,
              name: code,
              set_type: "expansion",
              icon_svg_uri: "https://svgs.scryfall.io/sets/default.svg",
              // Only the current set came out before the printing.
              released_at: missing[i] ? "2030-01-01" : "2020-01-01",
            });
            await step.execute(sql`INSERT INTO card_set (data, missing_since)
              VALUES (${data}::text::jsonb, ${missing[i] ? "2026-01-01" : null}::date)`);
          }
          after = await rows(
            step,
            sql`SELECT ${conditionOf(`date>=${pair[0]}`)} IS TRUE AS after FROM card_printing`,
          );
          step.rollback();
        });
        const twice = pair[0] === pair[1] && !missing[0] && !missing[1];
        const ended = await tried.catch((error: Error) => String(error.cause ?? error));
        expect(ended).toMatch(twice ? /card_set_current_code_idx/ : /Rollback/);
        if (twice) continue;
        const isCurrent = pair.some((code, i) => code === pair[0] && !missing[i]);
        expect(after).toEqual([{ after: isCurrent }]);
      }
    });
  });
});

describe("new:", () => {
  // Every printing's date, reprint flag, promo flag, number and variation, then some that
  // can't be new: not shown, or a picture. new:artist isn't here: it finds every printing
  // with old art too (printing-words.ts).
  const DATES = ["2001-01-01", "2002-01-01"];
  const BOTH = [false, true];
  const usual = { reprint: false, promo: false, collector_number: "1", variation: false };
  const kindsOfPrinting = [
    ...DATES.flatMap((released_at) =>
      BOTH.flatMap((reprint) =>
        BOTH.flatMap((promo) =>
          (FULL ? ["1", "20261231001", "A"] : ["1", "20261231001"]).flatMap((collector_number) =>
            (FULL ? BOTH : [false]).map((variation) => ({
              ...{ released_at, reprint, promo, collector_number, variation },
              kind: "shown",
            })),
          ),
        ),
      ),
    ),
    ...["warned", "missing", "art_series", "front_card"].flatMap((kind) =>
      (FULL ? DATES : ["2001-01-01"]).map((released_at) => ({ ...usual, released_at, kind })),
    ),
  ];
  type Printing = (typeof kindsOfPrinting)[number] & { id: string; value: number };
  const number = (p: Printing) => (p.collector_number === "A" ? Infinity : +p.collector_number);
  const byDate = (p: Printing) => [p.released_at, p.reprint, number(p), p.variation, p.id];
  const newFirst = (p: Printing) => [
    ...[p.reprint, p.released_at, p.promo, number(p), p.variation, p.id],
  ];
  const first = (printings: Printing[], key: (p: Printing) => (string | number | boolean)[]) =>
    printings.reduce((best, printing) => {
      const [a, b] = [key(printing), key(best)];
      const k = a.findIndex((part, i) => part !== b[i]);
      return k !== -1 && a[k]! < b[k]! ? printing : best;
    });
  const pairs = sequences(kindsOfPrinting, 2);
  const cards = [
    ...kindsOfPrinting.map((printing) => [{ ...printing, value: 0 }]),
    // The two share a rarity, picture, text and frame, or neither.
    ...[0, 1].flatMap((second) =>
      pairs.map(([a, b]) => [
        { ...a!, value: 0 },
        { ...b!, value: second },
      ]),
    ),
  ].map((printings, card) =>
    printings.map((printing, i): Printing => ({ ...printing, id: syntheticId(card * 2 + i) })),
  );

  it(`marks one printing for each card and value, the first by every step (${cards.length} cards)`, async () => {
    const rows = cards.flatMap((printings, card) =>
      printings.map(({ id, kind, value, ...printing }) => ({
        ...printing,
        ...inState(STATES.find((state) => state === kind) ?? "shown"),
        scryfall_id: id,
        oracle_id: syntheticId(1_000_000 + card),
        layout: ["art_series", "front_card"].includes(kind) ? kind : "normal",
        name: "Card",
        rarity: ["rare", "common"][value],
        frame: ["2015", "2003"][value],
        illustration_ids: [syntheticId(5 + value)],
        face_flavor_text: [`Words ${value}.`],
        face_full_oracle_text: [""],
        data: {},
      })),
    );
    const columns = {
      ...{ ...stateColumns, scryfall_id: "uuid", oracle_id: "uuid", released_at: "date" },
      ...{ reprint: "boolean", promo: "boolean", variation: "boolean", data: "jsonb" },
      ...{ collector_number: "text", layout: "text", rarity: "text", frame: "text" },
      ...{ illustration_ids: "uuid[]", face_flavor_text: "text[]" },
      ...{ face_full_oracle_text: "text[]", name: "text" },
    };
    const words = ["rarity", "art", "flavor", "frame"];
    const found = await truths(
      database,
      [{ name: "card_printing", columns, rows }],
      words.map((word) => conditionOf(`new:${word}`)),
    );
    let from = 0;
    for (const printings of cards) {
      const able = [0, 1]
        .map((value) => printings.filter((p) => p.kind === "shown" && p.value === value))
        .filter((alike) => alike.length > 0);
      for (const [k, word] of words.entries()) {
        const marked = printings.filter((_, i) => found[from + i]![k]);
        expect(marked).toEqual(able.map((of) => first(of, word === "rarity" ? newFirst : byDate)));
      }
      from += printings.length;
    }
  }, 300_000);
});

describe("a print count", () => {
  // A card's printings: ours in the paper set A or B, shown or not, or digital only in A,
  // B or the digital set D. Each is a variation or not.
  const kindsOfPrinting = [false, true].flatMap((variation) => [
    ...STATES.flatMap((state) => ["A", "B"].map((set) => ({ state, set, variation }))),
    ...["A", "B", "D"].map((set) => ({ state: "digital" as const, set, variation })),
  ]);
  const most = FULL ? 3 : 2;
  const cards = upTo(kindsOfPrinting, most).filter((printings) =>
    printings.some(({ state }) => state === "shown"),
  );

  it(`and its negation split the cards (every card of 1 to ${most} of 18 kinds of printing)`, async () => {
    const setIdOf = (code: string) => syntheticId("ABD".indexOf(code) + 1);
    const printings = cards.flatMap((all, card) => all.map((printing) => ({ ...printing, card })));
    const rows = printings.map(({ card, state, set, variation }, i) => ({
      ...inState(state === "digital" ? "shown" : state),
      state,
      card,
      scryfall_id: syntheticId(100 + i),
      oracle_id: syntheticId(1_000_000 + card),
      set_code: set,
      set_id: setIdOf(set),
      variation,
      illustration_ids: [setIdOf(set)],
    }));
    const ours = rows.filter(({ state }) => state !== "digital");
    const shared = {
      ...{ scryfall_id: "uuid", oracle_id: "uuid", set_code: "text", set_id: "uuid" },
      variation: "boolean",
    };
    const countsOf = cards.map((all): Record<string, number> => {
      const read = all.filter(({ state }) => state === "shown" || state === "digital");
      const counted = read.filter(({ variation }) => !variation);
      const paper = counted.filter(({ set }) => set !== "D");
      const pictures = read.filter(({ state }) => state === "shown");
      const setsOf = (each: typeof read) => new Set(each.map(({ set }) => set)).size;
      return {
        ...{ prints: counted.length, paperprints: paper.length, sets: setsOf(counted) },
        ...{ papersets: setsOf(paper), illustrations: setsOf(pictures) },
      };
    });
    const cases = Object.keys(countsOf[0]!).flatMap((word) =>
      COMPARISONS.flatMap((comparison) =>
        [0, 1, 2, 3, "pow"].map((value) => ({ word, comparison, value })),
      ),
    );
    for (const power of [null, 0, 1, 2]) {
      const tried = cases.filter(({ value }) => power === null || value === "pow");
      const found = await truths(
        database,
        [
          {
            name: "card_printing",
            columns: {
              ...{ ...shared, ...stateColumns },
              ...{ illustration_ids: "uuid[]", face_power: "numeric[]" },
            },
            rows: ours.map((row) => ({ ...row, face_power: [power] })),
          },
          {
            name: "digital_printing",
            columns: shared,
            rows: rows.filter(({ state }) => state === "digital"),
          },
          {
            name: "card_set",
            columns: {
              ...{ scryfall_id: "uuid", code: "text", former_codes: "text[]" },
              missing_since: "date",
            },
            rows: ["A", "B"].map((code) => ({
              scryfall_id: setIdOf(code),
              code,
              former_codes: [],
              missing_since: null,
            })),
          },
        ],
        tried.map(({ word, comparison, value }) => conditionOf(`${word}${comparison}${value}`)),
      );
      const wrong = ours.flatMap(({ card, state }, i) =>
        // A search reads no other printing.
        state !== "shown"
          ? []
          : tried.filter(({ word, comparison, value }, k) => {
              const against = value === "pow" ? power : Number(value);
              const holds =
                against !== null && compare(countsOf[card]![word]!, comparison, against);
              return found[i]![k] !== holds;
            }),
      );
      expect(wrong).toEqual([]);
    }
  }, 300_000);
});

describe("function: and art:", () => {
  // Each world is a graph of tags with child links between any two, themselves included,
  // and some of them hidden. The first tag is the one named, and a tag of the other kind
  // has its name.
  const size = FULL ? 4 : 3;
  const places = range(0, size - 1);
  const graphs = range(0, 2 ** (size * size) - 1);
  const hiddenSets = FULL ? range(0, 2 ** size - 1) : [0, 1, 2];

  it(`reach every shown tag under the one named, and stop on a loop (${graphs.length} graphs by ${hiddenSets.length} hidden sets)`, async () => {
    const children = (graph: number, tag: number) =>
      places.filter((child) => graph & (1 << (tag * size + child)));
    const reached = (graph: number, hidden: number) => {
      if (hidden & 1) return [];
      const seen = new Set([0]);
      for (const tag of seen) for (const child of children(graph, tag)) seen.add(child);
      return [...seen].filter((tag) => !(hidden & (1 << tag))).sort();
    };
    const GRAPHS_A_QUERY = 1_024;
    const tagId = (w: number, tag: number) => syntheticId(w * 10 + tag + 1);
    const pictureId = (w: number, tag: number) => syntheticId(5_000_000 + w * 10 + tag);
    for (const hidden of hiddenSets) {
      const [word, other] = hidden % 2 ? ["function", "art"] : ["art", "function"];
      for (let from = 0; from < graphs.length; from += GRAPHS_A_QUERY) {
        const some = graphs.slice(from, from + GRAPHS_A_QUERY);
        const each = some.flatMap((graph, w) =>
          [...places, size].map((tag) => ({
            id: tagId(w, tag),
            picture: pictureId(w, tag),
            kind: tag === size ? other : word,
            hidden: Boolean(hidden & (1 << tag)),
            child_ids: tag === size ? [] : children(graph, tag).map((child) => tagId(w, child)),
            squashed_names: [tag === 0 || tag === size ? "named" : "other"],
          })),
        );
        const hiddenTags = each.filter((tag) => tag.hidden).map(({ id }) => id);
        const found = await truths(
          database,
          [
            {
              name: "card_printing",
              columns: { oracle_id: "uuid", illustration_ids: "uuid[]" },
              rows: each.map(({ picture }) => ({
                oracle_id: picture,
                illustration_ids: [picture],
              })),
            },
            {
              name: "tag",
              columns: {
                ...{ id: "uuid", kind: "text", child_ids: "uuid[]", squashed_names: "text[]" },
              },
              rows: each,
            },
            {
              name: "tagging",
              columns: { tag_id: "uuid", oracle_id: "uuid", illustration_id: "uuid" },
              rows: each.map(({ id, picture }) => ({
                tag_id: id,
                [word === "art" ? "illustration_id" : "oracle_id"]: picture,
              })),
            },
          ],
          [conditionOf(`${word}:named`, { hiddenTags })],
        );
        const wrong = some.filter((graph, w) => {
          const tags = [...places, size].filter((tag) => found[w * (size + 1) + tag]![0]);
          return tags.join() !== reached(graph, hidden).join();
        });
        expect(wrong).toEqual([]);
      }
    }
  }, 600_000);
});

describe("unique:art's key", () => {
  it("is the same exactly when the pictures and the repeated back are (122 lists by 8 cards)", async () => {
    const ids = [1, 2, 3, 4, 5].map((n) => syntheticId(n));
    const lists = upTo(ids.slice(0, 3), 4).concat([ids]);
    const faces = [
      [null, null],
      [ids[0], ids[0]],
      [ids[0], ids[1]],
      [ids[0], null],
    ];
    const rows = lists.flatMap((illustration_ids) =>
      faces.flatMap((pictures) =>
        ["One", "One // Two"].map((name) => ({
          illustration_ids,
          name,
          data: { card_faces: pictures.map((illustration_id) => ({ illustration_id })) },
        })),
      ),
    );
    const numbered = JSON.stringify(rows.map((row, place) => ({ ...row, place })));
    const found = await database.rows<{ key: string | null }>(sql`WITH card_printing AS (
        SELECT * FROM jsonb_to_recordset(${numbered}::text::jsonb)
          AS made_up (place int, illustration_ids uuid[], name text, data jsonb))
      SELECT ${RESULT_KEYS.art!} AS key FROM card_printing ORDER BY place`);
    const keyOf = new Map<string, string>();
    rows.forEach(({ illustration_ids, name, data }, i) => {
      const [front, back] = data.card_faces;
      const repeats =
        illustration_ids.length === 1 &&
        name.includes(" // ") &&
        front!.illustration_id !== null &&
        front!.illustration_id === back!.illustration_id;
      const law = `${illustration_ids.join()} ${repeats}`;
      const { key } = found[i]!;
      expect(key).toEqual(expect.any(String));
      expect(keyOf.get(law) ?? key).toBe(key);
      keyOf.set(law, key!);
    });
    expect(new Set(keyOf.values()).size).toBe(keyOf.size);
    expect(keyOf.size).toBe(lists.length + 3);
  });
});

describe("a search with a name in it", () => {
  // Such a search tests extras and types another way (narrowedByName), for speed alone.
  const typeLines = ["Creature", "Dungeon — Cave", "Card", "Stickers", "Token Creature"];
  const sets = ["expansion", "funny", "memorabilia", "un-set"];
  const kindsOfPrinting = typeLines
    .flatMap((type_line) =>
      sets.flatMap((set) =>
        ["normal", "token", "emblem"].flatMap((layout) =>
          ["black", "silver"].flatMap((border_color) =>
            [false, true].flatMap((promo) =>
              ["not_legal", "legal", undefined].flatMap((legality) =>
                [[], ["playtest"]].flatMap((promo_types) =>
                  ["own", "shared", "none", "lone"].map((oracle) => ({
                    ...{ type_line, set, layout, border_color, promo, legality, promo_types },
                    oracle,
                  })),
                ),
              ),
            ),
          ),
        ),
      ),
    )
    .filter((_, i) => FULL || i % 7 === 0);
  // One word of another kind, and set words for a set with extras and for no set.
  const parts = ["mv=1", "s:funny", "-s:nowhere", "b:memorabilia", "(b:nowhere or g:nowhere)"];

  it(`leaves out the same extras as any other (${kindsOfPrinting.length} printings by ${parts.length} searches)`, async () => {
    const setIdOf = (set: string) => syntheticId(sets.indexOf(set) + 1);
    const codeOf = (set: string) => (set === "un-set" ? "ust" : set);
    const rows = kindsOfPrinting.map(({ set, legality, oracle, ...printing }, i) => ({
      ...printing,
      scryfall_id: syntheticId(1_000 + i),
      set_id: oracle === "lone" ? null : setIdOf(set),
      set_code: codeOf(set),
      legalities: legality ? { vintage: legality } : {},
      security_stamp: i % 3 ? null : "acorn",
      ...inState(STATES[i % 5] ?? "shown"),
      // Its own card, a card of many printings, or no oracle ID.
      oracle_id:
        oracle === "own" || oracle === "lone"
          ? syntheticId(100_000 + i)
          : oracle === "shared"
            ? syntheticId(200_000 + (i % 97))
            : null,
    }));
    const columns = {
      ...{ scryfall_id: "uuid", oracle_id: "uuid", type_line: "text", layout: "text" },
      ...{ set_code: "text", set_id: "uuid", border_color: "text", promo: "boolean" },
      ...{ promo_types: "jsonb", legalities: "jsonb", security_stamp: "text" },
      ...stateColumns,
    };
    const found = await truths(
      database,
      [
        { name: "card_printing", columns, rows },
        {
          name: "card_set",
          columns: {
            ...{ scryfall_id: "uuid", code: "text", former_codes: "text[]", set_type: "text" },
            ...{ name: "text", block_code: "text", parent_set_code: "text", missing_since: "date" },
          },
          rows: sets.map((set) => ({
            scryfall_id: setIdOf(set),
            code: codeOf(set),
            name: `The ${set}`,
            former_codes: [],
            set_type: set === "un-set" ? "funny" : set,
          })),
        },
      ],
      parts.flatMap((text) => {
        const reading = readSearch(text);
        if (!reading.ok || !reading.root) throw new Error(text);
        return [extrasCondition(reading.root, false), extrasCondition(reading.root, true)];
      }),
    );
    const shown = parts.map((text, k) => {
      const plain = found.map((row) => row[2 * k]);
      expect(plain, text).not.toContain(null);
      expect(
        found.map((row) => row[2 * k + 1]),
        text,
      ).toEqual(plain);
      return plain.filter(Boolean).length;
    });
    // A set with an extra shows them all. Any other search shows some of the printings.
    const [some] = shown;
    expect(some).toBeGreaterThan(rows.length / 50);
    expect(shown).toEqual([some, rows.length, some, rows.length, some]);
    expect(some).toBeLessThan(rows.length);
  }, 300_000);

  const longest = FULL ? 3 : 2;
  it(`finds the same types and rules text as any other (type lines of up to ${longest} of 7 words)`, async () => {
    const words = ["Creature", "Creatures", "Urza's", "Urza", "—", "//", "Goblin"];
    const given = [
      "",
      "~ is also a Goblin.",
      "It is also a Goblin.",
      "~ is also an Urza, Creature",
    ];
    const rows = upTo(words, longest).flatMap((line) =>
      given.map((text) => ({
        type_line: line.join(" "),
        face_oracle_text: [text.replace("~", "This card")],
        face_tilde_oracle_text: ["Flying", text],
      })),
    );
    const texts = ["creature", "creat", "urza", "goblin", "gob", "urza's", '"— goblin"'];
    const searches = [...texts.map((text) => `t:${text}`), "o:also", 'o:"is also a gob"', "o:~"];
    const context = { ...NOWHERE, narrowedByName: true };
    const found = await truths(
      database,
      [
        {
          name: "card_printing",
          columns: {
            ...{ scryfall_id: "uuid", type_line: "text" },
            ...{ face_oracle_text: "text[]", face_tilde_oracle_text: "text[]" },
          },
          rows: rows.map((row, i) => ({ ...row, scryfall_id: syntheticId(i + 1) })),
        },
        {
          name: "card_type",
          columns: { lowered: "text" },
          rows: ["creature", "urza", "goblin"].map((lowered) => ({ lowered })),
        },
      ],
      searches.flatMap((text) => [conditionOf(text), conditionOf(text, context)]),
    );
    searches.forEach((text, k) => {
      const plain = found.map((row) => row[2 * k]);
      expect(new Set(plain), text).toEqual(new Set([true, false]));
      expect(
        found.map((row) => row[2 * k + 1]),
        text,
      ).toEqual(plain);
    });
  });
});
