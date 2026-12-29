import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rows, type Db } from "@/db/query";
import { findWrittenCards, writtenCards, type WrittenCard } from "@/db/written-cards";
import type { DeckEntry } from "@/lib/deck/deck-list";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import {
  criteriaLines,
  editedLine,
  extrasLines,
  loadPrintings,
  loadSets,
  printingId,
  searchLine,
  searchLines,
  setIdOf,
  setListLines,
} from "../search-fixtures";
import { TIME_TO_SHRINK } from "./deck-clock";
import { runs } from "./runs";

vi.setConfig({ testTimeout: TIME_TO_SHRINK });

type Written = Partial<DeckEntry> & { name: string };
const entry = (written: Written): DeckEntry => ({ section: "main", quantity: 1, ...written });

const shock = searchLine("Shock");
const dracula = readFileSync("test/fixtures/face-flavor-name.jsonl", "utf8").trim();
const superlatorium = criteriaLines.find((line) => line.includes('"The Superlatorium"'))!;
const mechagodzilla = criteriaLines.find((line) => line.includes('"Mechagodzilla, the Weapon"'))!;
const digitalShock = editedLine(shock, 701, { digital: true, games: ["arena"], set: "ana" });
const shockIn = (n: number, set: string, collector_number: string) =>
  editedLine(shock, n, { set, collector_number });

const setLine = (id: string, code: string, changes: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...(JSON.parse(setListLines[0]!) as Record<string, unknown>),
    id,
    code,
    name: code,
    arena_code: undefined,
    mtgo_code: undefined,
    ...changes,
  });

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  // As the site sets it: compiling these statements can take longer than running them.
  await database.rows(sql`SET jit = off`);
  await resetScryfall(database);
  await loadSets(database, [
    setLine(setIdOf("dd1"), "dd1", { arena_code: "evg", mtgo_code: "evg" }),
    setLine(setIdOf("evg"), "evg"),
    setLine(setIdOf("m21"), "m21"),
  ]);
  await loadPrintings(
    database,
    [
      ...searchLines,
      ...extrasLines,
      superlatorium,
      editedLine(superlatorium, 702, { oracle_id: syntheticId(703), set: "zzz" }),
      mechagodzilla,
      dracula,
      shockIn(704, "dd1", "1"),
      shockIn(705, "evg", "1"),
      shockIn(706, "dd1", "26"),
      shockIn(707, "zzz", "S304"),
      editedLine(shock, 708, { flavor_name: "国士無双", set: "rfin" }),
      editedLine(shock, 709, { flavor_name: "OX", set: "rfin" }),
    ],
    { digital: [digitalShock] },
  );
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

// Runs with these printings and sets beside the others, then takes them out again.
async function beside(
  { printings, sets = [] }: { printings: string[]; sets?: string[] },
  work: (db: Db) => Promise<void>,
) {
  const undo = new Error("take them out again");
  const values = (lines: string[]) =>
    sql.join(
      lines.map((line) => sql`(${line}::text::jsonb)`),
      sql`, `,
    );
  const inserting = database.db.transaction(async (tx) => {
    if (sets.length > 0) await tx.execute(sql`INSERT INTO card_set (data) VALUES ${values(sets)}`);
    await tx.execute(sql`INSERT INTO card_printing (data) VALUES ${values(printings)}`);
    await work(tx);
    throw undo;
  });
  await inserting.catch((error: unknown) => {
    if (error !== undo) throw error;
  });
}

// The cards an answer names: one, or each of several that have the name.
const cardsOf = (answer: WrittenCard) =>
  answer.found === "card"
    ? [answer.cardKey]
    : answer.found === "several"
      ? answer.cards.map(({ cardKey }) => cardKey)
      : [];

interface PlanNode {
  "Relation Name"?: string;
  "CTE Name"?: string;
  "Index Name"?: string;
  "Actual Loops": number;
  Plans?: PlanNode[];
}

// How often Postgres ran each part of looking a list up.
async function lookupWork(db: Db, entries: readonly DeckEntry[]) {
  const [explained] = await rows<{ "QUERY PLAN": unknown }>(
    db,
    sql`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${writtenCards(entries)}`,
  );
  const plan = explained!["QUERY PLAN"];
  const [{ Plan }] = (typeof plan === "string" ? JSON.parse(plan) : plan) as [{ Plan: PlanNode }];
  const nodes = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodes)];
  const all = nodes(Plan);
  const loops = (is: (node: PlanNode) => boolean) =>
    all.reduce((sum, node) => sum + (is(node) ? node["Actual Loops"] : 0), 0);
  return {
    printings: loops((node) => node["Relation Name"] === "card_printing"),
    digital: loops((node) => node["Relation Name"] === "digital_printing"),
    aliases: loops((node) => node["CTE Name"] === "set_alias"),
    setCodes: loops((node) => node["Index Name"] === "card_set_current_code_idx"),
  };
}

const MARKS = Array.from({ length: 0x70 }, (_, n) => String.fromCodePoint(0x300 + n));

describe("a printing's own name", () => {
  // Letters with marks of their own, letters Unicode takes no mark from, ligatures with
  // marks, other alphabets, and marks and spaces that matching drops.
  const letter = fc.constantFrom(
    ...["Ǿ", "Ǽ", "ǿ", "ǣ", "é", "Û", "ế", "Ø", "Ł", "Đ", "ß", "Æ", "œ", "Å", "ŋ", "a", "B", "o"],
    ...["士", "ぶ", "ガ", "Й", "ё", "Ω", "ά", "7"],
  );
  const between = fc.constantFrom("", "", "", " ", "-", "'", ", ", ".");
  const name = fc
    .array(fc.tuple(letter, between), { minLength: 1, maxLength: 6 })
    .map((parts) => parts.flat().join("").trim());
  // One character for each printing, so no two names of a run are the same.
  const OWN = ["国", "双", "Ж", "Д"];

  it("finds its card however many marks are added to its letters, with its set or without", async () => {
    const typed = fc.record({
      marks: fc.array(fc.tuple(fc.nat({ max: 7 }), fc.constantFrom(...MARKS)), { maxLength: 3 }),
      form: fc.constantFrom("NFC", "NFD", "as typed"),
    });
    const printings = fc.array(
      fc.record({ name, own: fc.nat({ max: 6 }), onCard: fc.boolean(), typed }),
      { minLength: 1, maxLength: OWN.length },
    );
    let marked = 0;
    await fc.assert(
      fc.asyncProperty(printings, async (printings) => {
        const stored = printings.map(({ name, own, onCard }, n) => {
          const letters = [...name];
          letters.splice(own, 0, OWN[n]!);
          const text = letters.join("");
          const line = editedLine(shock, 720 + n, {
            oracle_id: syntheticId(730 + n),
            set: "mmq",
            collector_number: `${n}`,
            ...(onCard ? { name: text } : { name: `Zz ${n}`, flavor_name: text }),
          });
          return { text, line };
        });
        await beside({ printings: stored.map(({ line }) => line) }, async (db) => {
          const written = printings.map(({ typed: { marks, form } }, n) => {
            const letters = [...stored[n]!.text];
            for (const [at, mark] of marks) {
              const place = at % letters.length;
              const letter = letters[place]!;
              // A mark typed after a space or a dash belongs to no letter. Ø with an acute
              // is Ǿ, which is matched as ø where a stored Ø is matched as o, and Æ with an
              // acute or a macron as æ where Æ is ae, so those find nothing today.
              const joins =
                /^[ØÆ]/.test(letter) && (letter + mark).normalize("NFC")[0] !== letter[0];
              if (/^\p{L}/u.test(letter) && !joins) letters[place] += mark;
            }
            const text = letters.join("");
            if (text !== stored[n]!.text) marked++;
            return form === "as typed" ? text : text.normalize(form);
          });
          const answers = await findWrittenCards(db, [
            ...written.map((name) => entry({ name })),
            ...written.map((name, n) => entry({ name, setCode: "MMQ", collectorNumber: `${n}` })),
          ]);
          const [alone, placed] = [answers, answers.slice(written.length)];
          for (const n of printings.keys()) {
            expect({ name: written[n], cards: cardsOf(alone[n]!) }).toEqual({
              name: written[n],
              cards: [syntheticId(730 + n)],
            });
            expect(placed[n]).toMatchObject({
              by: "set-and-number",
              printing: { scryfallId: syntheticId(720 + n) },
            });
          }
        });
      }),
      runs(25),
    );
    expect(marked).toBeGreaterThan(2);
  });
});

describe("a face's flavour name", () => {
  it("finds its printing whole, with its other face, and by no piece of itself (#1162)", async () => {
    const word = fc.constantFrom("Ember", "Ash", "Ǿ", "Ǽ", "Straße", "国士", "Ōkami", "x");
    // Words, some with " // " between them, at the start or at the end.
    const faceName = fc
      .record({
        words: fc.array(word, { minLength: 1, maxLength: 3 }),
        split: fc.boolean(),
        start: fc.constantFrom("", "", "// "),
        end: fc.constantFrom("", "", " //"),
      })
      .map(({ words, split, start, end }) => start + words.join(split ? " // " : " ") + end);
    const faces = fc.oneof(
      fc.tuple(faceName).map(([whole]) => [whole]),
      fc.tuple(faceName, faceName),
      fc.tuple(faceName, faceName),
    );
    const [front, back] = (JSON.parse(dracula) as { card_faces: object[] }).card_faces;
    let pieces = 0;
    await fc.assert(
      fc.asyncProperty(faces, async (faces) => {
        const line =
          faces.length === 1
            ? editedLine(shock, 740, { set: "mmq", collector_number: "1", flavor_name: faces[0] })
            : editedLine(dracula, 740, {
                set: "mmq",
                collector_number: "1",
                card_faces: [
                  { ...front, flavor_name: faces[0] },
                  { ...back, flavor_name: faces[1] },
                ],
              });
        // What matching reads of a name made of these words: its spaces and slashes don't
        // count, nor a capital.
        const plain = (name: string) => name.replace(/[ /]/g, "").toLowerCase();
        const whole = faces.join(" // ");
        const names = [...new Set([whole, ...faces])];
        const known = new Set(names.map(plain));
        const others = [
          ...new Set(whole.split("//").flatMap((part) => [part.trim(), ...part.trim().split(" ")])),
        ].filter((piece) => piece !== "" && !known.has(plain(piece)));
        if (others.length > 0) pieces++;
        const at = { setCode: "mmq", collectorNumber: "1" };
        await beside({ printings: [line] }, async (db) => {
          const asked = [...names, ...others];
          const answers = await findWrittenCards(db, [
            ...asked.map((name) => entry({ name })),
            ...asked.map((name) => entry({ name, ...at })),
          ]);
          const found = asked.map((name, n) => ({
            name,
            alone: answers[n]!.found === "card",
            placed: answers[asked.length + n]!.found === "card",
          }));
          expect(found).toEqual(
            asked.map((name) => ({
              name,
              alone: names.includes(name),
              placed: names.includes(name),
            })),
          );
        });
      }),
      { ...runs(25), examples: [[["Straße", "Ǿ // Ǽ"]], [["Ash // Ǿ"]]] },
    );
    expect(pieces).toBeGreaterThan(1);
  });
});

describe("a name matching drops whole", () => {
  it("finds its printing only as written, with its own set and number (#1162)", async () => {
    const dropped = fc.constantFrom("_", "_", "_", ".", "-", "!", "?", "'", ",", "…", "®");
    const name = fc.array(dropped, { minLength: 1, maxLength: 10 }).map((marks) => marks.join(""));
    await fc.assert(
      fc.asyncProperty(name, fc.array(name, { maxLength: 3 }), async (name, more) => {
        const line = editedLine(shock, 750, {
          name,
          oracle_id: syntheticId(751),
          set: "unh",
          collector_number: "23",
        });
        const at = { setCode: "UNH", collectorNumber: "23" };
        const near = [`${name}_`, name.slice(1), ...more].filter(
          (other) => other !== "" && other !== name,
        );
        const lost: Written[] = [
          ...near.map((other) => ({ name: other, ...at })),
          { name, ...at, collectorNumber: "24" },
          { name, ...at, setCode: "UND" },
          { name, setCode: "UNH" },
          { name },
        ];
        await beside({ printings: [line] }, async (db) => {
          const [found, ...others] = await findWrittenCards(
            db,
            [{ name, ...at }, ...lost].map(entry),
          );
          expect(found).toMatchObject({
            found: "card",
            by: "set-and-number",
            cardKey: syntheticId(751),
          });
          expect(others.map((answer, n) => ({ ...lost[n], ...answer }))).toEqual(
            lost.map((written) => ({ ...written, found: "none" })),
          );
        });
      }),
      { ...runs(20), examples: [["_____", ["______", "…"]]] },
    );
  });
});

describe("a deck's entries together", () => {
  // Each entry beside the answer the plain rule gives: its ID, else its set and number, else
  // a card's whole name, a face's, a flavour name, then the paper card of an Arena one.
  // `looksUp`: what it needs read besides names.
  const POOL: { written: Written; found: string; looksUp?: "id" | "set" | "alias" }[] = [
    { written: { name: "Shock" }, found: "name Shock" },
    { written: { name: "lim-dul's hex" }, found: "name Lim-Dûl's Hex" },
    { written: { name: "Ice" }, found: "name Fire // Ice" },
    { written: { name: "Fire/Ice" }, found: "name Fire // Ice" },
    { written: { name: "Not A Card" }, found: "none" },
    { written: { name: "…" }, found: "none" },
    { written: { name: "Mechagodzilla, the Weapon" }, found: "flavor-name Crystalline Giant" },
    { written: { name: "国士無双" }, found: "flavor-name Shock" },
    { written: { name: "ox" }, found: "flavor-name Shock" },
    { written: { name: "稲妻" }, found: "none" },
    { written: { name: "A-Shock" }, found: "rebalanced-name Shock" },
    { written: { name: "All in Good Time" }, found: "none" },
    {
      written: { name: "All in Good Time", section: "schemes" },
      found: "name All in Good Time",
    },
    { written: { name: "Gifts Given" }, found: "none" },
    { written: { name: "Gifts Given", section: "tokens" }, found: "name Gifts Given" },
    { written: { name: "The Superlatorium", section: "attractions" }, found: "several" },
    {
      written: { name: "The Superlatorium", section: "attractions", setCode: "ZZZ" },
      found: "name The Superlatorium",
      looksUp: "alias",
    },
    {
      written: { name: "The Superlatorium", section: "attractions", setCode: "nope" },
      found: "several",
      looksUp: "alias",
    },
    {
      written: { name: "Shock", setCode: "M21", collectorNumber: "159" },
      found: "set-and-number Shock m21 159",
      looksUp: "set",
    },
    {
      written: { name: "Shock", setCode: "EVG", collectorNumber: "1" },
      found: "set-and-number Shock evg 1",
      looksUp: "set",
    },
    {
      written: { name: "Shock", setCode: "EVG", collectorNumber: "26" },
      found: "set-and-number Shock dd1 26",
      looksUp: "alias",
    },
    {
      written: { name: "Shock", setCode: "zzz", collectorNumber: "s304" },
      found: "set-and-number Shock zzz S304",
      looksUp: "alias",
    },
    {
      written: { name: "Shock", setCode: "m21", collectorNumber: "160" },
      found: "name Shock",
      looksUp: "alias",
    },
    {
      written: { name: "Ice", scryfallId: printingId("Shock"), setCode: "m21" },
      found: "id Shock m21 159",
      looksUp: "id",
    },
    {
      written: { name: "Shock", scryfallId: syntheticId(701) },
      found: "digital-id Shock",
      looksUp: "id",
    },
    {
      written: { name: "Shock", scryfallId: syntheticId(999) },
      found: "name Shock",
      looksUp: "id",
    },
  ];
  const describeAnswer = (answer: WrittenCard) => {
    if (answer.found !== "card") return answer.found;
    const { by, name, printing } = answer;
    return [by, name, ...(printing ? [printing.setCode, printing.collectorNumber] : [])].join(" ");
  };

  it("get the answers the plain rule gives, reading sets and IDs only for those that name one", async () => {
    const namesOnly = POOL.filter(({ looksUp }) => !looksUp);
    const some = (pool: typeof POOL) =>
      fc.array(fc.constantFrom(...pool), { minLength: 1, maxLength: 8 });
    const lists = fc.oneof(
      some(namesOnly),
      some(POOL.filter(({ looksUp }) => looksUp !== "id" && looksUp !== "alias")),
      some(POOL),
    );
    await fc.assert(
      fc.asyncProperty(lists, async (list) => {
        const entries = list.map(({ written }) => entry(written));
        const answers = await findWrittenCards(database.db, entries);
        expect(answers.map(describeAnswer)).toEqual(list.map(({ found }) => found));

        const work = await lookupWork(database.db, entries);
        const different = [...new Set(list)];
        const needing = (...kinds: (string | undefined)[]) =>
          different.filter(({ looksUp }) => kinds.includes(looksUp)).length;
        expect(work.digital).toBeLessThanOrEqual(needing("id"));
        expect(work.aliases).toBeLessThanOrEqual(needing("alias"));
        // The sets' own codes: at most twice for each entry with one, and once for the aliases.
        const inSets = different.filter(({ written }) => written.setCode !== undefined).length;
        expect(work.setCodes).toBeLessThanOrEqual(2 * inSets + needing("alias"));
      }),
      { ...runs(12), examples: [[namesOnly.slice(0, 5)], [POOL]] },
    );
  });

  it("read the short flavour names once, however many names have under three ASCII letters or digits", async () => {
    // Stored flavour names, near misses and names just under and over the three.
    const short = fc.oneof(
      fc.constantFrom(
        "国士無双",
        "国士無",
        "OX",
        "ox",
        "OX1",
        "Xo",
        "稲妻",
        "Молния",
        "Шок",
        "🐉",
        "é",
      ),
      fc
        .array(fc.constantFrom("ぶ", "士", "ж", "Ω", "a", "9", "́"), { minLength: 1, maxLength: 4 })
        .map((letters) => letters.join("")),
    );
    const alone = new Map<string, WrittenCard>();
    await fc.assert(
      fc.asyncProperty(fc.array(short, { minLength: 2, maxLength: 15 }), async (names) => {
        const entries = names.map((name) => entry({ name }));
        for (const written of entries) {
          if (!alone.has(written.name))
            alone.set(written.name, (await findWrittenCards(database.db, [written]))[0]!);
        }
        const answers = await findWrittenCards(database.db, entries);
        expect(answers).toEqual(names.map((name) => alone.get(name)));

        const different = [...new Set(names)];
        const hits = different.filter((name) => cardsOf(alone.get(name)!).length > 0).length;
        const one = await lookupWork(database.db, [entry({ name: "稲" })]);
        const all = await lookupWork(database.db, entries);
        // Each name is looked for once among card names, and one of three letters or digits
        // again in the flavour names' index. A hit reads its printing and looks for a joke
        // printing of its card.
        const long = different.filter((name) => name.replace(/[^a-z0-9]/gi, "").length >= 3);
        expect(all.printings - one.printings).toBeLessThanOrEqual(
          different.length + long.length + 2 * hits,
        );
      }),
      {
        ...runs(6),
        examples: [[["稲妻", "思案", "定業", "Шок", "Пустошь", "国士無双", "ぶどう弾"]]],
      },
    );
  });
});

describe("an entry's set code", () => {
  const CODES = ["aaa", "bbb", "ccc", "ddd"];
  const code = fc.constantFrom(...CODES);
  // At most one current set for each code, and one that lost it.
  const sets = fc.record({
    current: fc.uniqueArray(fc.record({ code, arena: fc.option(code), online: fc.option(code) }), {
      minLength: 1,
      maxLength: 4,
      selector: (set) => set.code,
    }),
    dropped: fc.uniqueArray(fc.record({ code, arena: fc.option(code), online: fc.option(code) }), {
      maxLength: 2,
      selector: (set) => set.code,
    }),
  });
  // `ofSet`: whether the printing names its set's ID, as all but the oldest rows do.
  const printings = fc.array(
    fc.record({
      set: fc.nat({ max: 5 }),
      number: fc.constantFrom("1", "a1", "A1"),
      ofSet: fc.constantFrom(true, true, false),
    }),
    { minLength: 1, maxLength: 7 },
  );
  const asked = fc.record({
    code: code.chain((text) => fc.constantFrom(text, text.toUpperCase())),
    number: fc.constantFrom("1", "a1", "A1", "2"),
  });

  it("finds its own set's printing first, then only those of sets that have it as an Arena or Magic Online code (#806)", async () => {
    const seen = { own: 0, alias: 0, neither: 0 };
    const ONE_SET = { current: [{ code: "aaa", arena: "ccc", online: null }], dropped: [] };
    const ONE_PRINTING = [{ set: 0, number: "1" as const, ofSet: true }];
    const TWO_LETTERS = (["A1", "a1"] as const).map((number) => ({ set: 0, number, ofSet: true }));
    const ASKED: { code: string; number: "1" | "a1" } = { code: "aaa", number: "1" };
    await fc.assert(
      fc.asyncProperty(sets, printings, asked, async ({ current, dropped }, printings, asked) => {
        const all = [
          ...current.map((set) => ({ ...set, missing: false })),
          ...dropped.map((set) => ({ ...set, missing: true })),
        ].map((set, n) => ({ ...set, id: syntheticId(800 + n) }));
        const stored = printings
          .map(({ set, number, ofSet }, n) => ({
            set: all[set % all.length]!,
            number,
            ofSet,
            id: syntheticId(810 + n),
          }))
          // A set holds each number once, and a printing that names no set counts as one of
          // each set that had its code.
          .filter(
            ({ set, number, ofSet }, n, every) =>
              !every
                .slice(0, n)
                .some(
                  (other) =>
                    other.number === number &&
                    (other.set === set || (other.set.code === set.code && !(ofSet && other.ofSet))),
                ),
          );
        const lines = stored.map(({ set, number, ofSet, id }) =>
          editedLine(shock, 0, {
            id,
            set: set.code,
            set_id: ofSet ? set.id : undefined,
            collector_number: number,
          }),
        );
        const answer = async (lines: string[]) => {
          let found!: WrittenCard;
          const setLines = all.map(({ id, code, arena, online }) =>
            setLine(id, code, { arena_code: arena ?? undefined, mtgo_code: online ?? undefined }),
          );
          // A dropped set leaves its code before the current one takes it.
          const isDropped = sql.join(
            [syntheticId(0), ...all.filter(({ missing }) => missing).map(({ id }) => id)].map(
              (id) => sql`${id}::uuid`,
            ),
            sql`, `,
          );
          const later = setLines.slice(0, current.length);
          await beside({ printings: lines, sets: setLines.slice(current.length) }, async (db) => {
            await db.execute(sql`UPDATE card_set SET missing_since = '2026-10-30'
              WHERE scryfall_id IN (${isDropped})`);
            for (const line of later)
              await db.execute(sql`INSERT INTO card_set (data) VALUES (${line}::text::jsonb)`);
            const written = { name: "Shock", setCode: asked.code, collectorNumber: asked.number };
            [found] = (await findWrittenCards(db, [entry(written)])) as [WrittenCard];
          });
          return found;
        };
        const found = await answer(lines);
        const printing =
          found.found === "card" && found.by === "set-and-number" ? found.printing : null;

        const entered = asked.code.toLowerCase();
        const numbered = stored.filter(
          ({ number }) => number.toLowerCase() === asked.number.toLowerCase(),
        );
        const own = numbered.filter(({ set }) => set.code === entered);
        // A printing that names no set is its code's, if no other set ever held that code.
        const held = (code: string) => all.filter((set) => set.code === code).length;
        const aliased = numbered.filter(
          ({ set, ofSet }) =>
            !set.missing &&
            (set.arena === entered || set.online === entered) &&
            (ofSet || held(set.code) === 1),
        );
        const kind = own.length > 0 ? "own" : aliased.length > 0 ? "alias" : "neither";
        seen[kind]++;
        const right = { own, alias: aliased, neither: [] }[kind];
        expect(right.map(({ id }) => id)).toEqual(
          printing ? expect.arrayContaining([printing.scryfallId]) : [],
        );
        // Of one set's printings, the number as written comes before one in other letters.
        const exact = right.some(
          ({ set, number }) => set.code === printing?.setCode && number === asked.number,
        );
        if (exact) expect(printing!.collectorNumber).toBe(asked.number);
        expect(await answer(lines.toReversed())).toEqual(found);
      }),
      {
        ...runs(18),
        // A printing of a dropped set whose code another set took, with an Arena code.
        examples: [
          [
            {
              current: [{ code: "aaa", arena: "ccc", online: null }],
              dropped: [{ code: "aaa", arena: null, online: null }],
            },
            [{ set: 1, number: "1", ofSet: true }],
            { code: "ccc", number: "1" },
          ],
          // The same printing's own code, and its set's Arena code.
          ...["aaa", "ccc"].map((code): [typeof ONE_SET, typeof ONE_PRINTING, typeof ASKED] => [
            ONE_SET,
            ONE_PRINTING,
            { ...ASKED, code },
          ]),
          // Two printings whose numbers differ only in their letters, by either code.
          ...["aaa", "ccc"].map((code): [typeof ONE_SET, typeof TWO_LETTERS, typeof ASKED] => [
            ONE_SET,
            TWO_LETTERS,
            { number: "a1", code },
          ]),
        ],
      },
    );
    expect(seen.alias).toBeGreaterThan(0);
    expect(seen.own).toBeGreaterThan(0);
    expect(seen.neither).toBeGreaterThan(0);
  });
});
