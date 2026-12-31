// The text a search matches: each fold and LIKE test that narrows a search lets through all
// its full test finds, a typed mark is only itself, a pattern is checked as it runs, and a
// term's span is where it was typed. The real code runs on every text of a few characters or
// words. LCB_PROOFS=full tries longer texts.

import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { escapesAsRead, foldName } from "@/db/fold";
import { rows } from "@/db/query";
import { mightGiveType } from "@/db/schema";
import { snapshotPlan } from "@/db/search/closed-sql";
import { termCondition } from "@/db/search/engine";
import { termPattern, typesGiven } from "@/db/search/sql-helpers";
import { readSearch, type Term } from "@/lib/search/reader";
import { openTestDatabase, type TestDatabase } from "../db";
import { editedLine, searchLine } from "../search-fixtures";
import {
  FULL,
  inPassing,
  insertPrintings,
  madeUp,
  NOWHERE,
  rendered,
  termOf,
  truths,
  upTo,
} from "./search-sql-rows";

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(() => database.close());

describe("the folds a name search narrows by", () => {
  // The folds agree on each character (schema-folds.test.ts), so a name that passes the full
  // test passes the indexed one if a fold reads a text character by character.
  it("fold a text as its characters one by one (every text of up to 3 of 14)", async () => {
    // Marks that move or combine under Unicode's normal forms, letters read as two, and
    // capitals whose small letter depends on what follows.
    const characters = [..."aZé\u0301\u0327\u0345ÆßΣİ'- "].concat("9");
    const rows = upTo(characters, 3).map((parts) => ({ parts }));
    const table = madeUp({ name: "typed", columns: { parts: "text[]" }, rows });
    const whole = sql`array_to_string(parts, '')`;
    const wrong = await database.rows(sql`WITH ${table}
      SELECT parts FROM typed WHERE ${foldName(whole)} <> (
        SELECT coalesce(string_agg(${foldName(sql`part`)}, '' ORDER BY place), '')
        FROM unnest(parts) WITH ORDINALITY AS each (part, place))`);
    expect(wrong).toEqual([]);
  });
});

describe("o:", () => {
  const [longestText, longestValue] = FULL ? [4, 3] : [3, 2];
  it(`finds LIKE's own marks as typed (every value of up to ${longestValue} characters in every text of up to ${longestText})`, async () => {
    const characters = ["%", "_", "\\", "a", "B"];
    const texts = upTo(characters, longestText).map((text) => text.join(""));
    const values = upTo(characters, longestValue)
      .map((value) => value.join(""))
      .filter(Boolean);
    const found = await truths(
      database,
      [
        {
          name: "card_printing",
          columns: { face_oracle_text: "text[]" },
          rows: texts.map((text) => ({ face_oracle_text: [text] })),
        },
      ],
      values.map((value) =>
        termCondition({ ...termOf('o:"x"'), value, negated: false }, "printing", NOWHERE),
      ),
    );
    const wrong = texts.flatMap((text, i) =>
      values
        .filter((value, k) => {
          const typed = escapesAsRead(value)?.toLowerCase();
          const holds = typed !== undefined && text.toLowerCase().includes(typed);
          return found[i]![k] !== holds;
        })
        .map((value) => ({ text, value })),
    );
    expect(wrong).toEqual([]);
  });

  it("finds the same cards with and without its indexed test (real lookup columns)", async () => {
    // -o: has no indexed test, so it is the full test alone. The rows go through the real
    // table's generated columns, which write a card's own name as ~.
    const words = ["This creature", "Bolt", "enters", "(Bolt enters.)", "\n", "100%"];
    const texts = upTo(words, FULL ? 4 : 2).map((text) => text.join(" "));
    const values = [
      "enters",
      "~ enters",
      "creature enters",
      "bolt",
      "~",
      "100%",
      "ent",
      ...(FULL ? ["~ enters ~"] : []),
    ];
    const shock = searchLine("Shock");
    await inPassing(database, async (tx) => {
      const lines = texts.flatMap((oracle_text, i) => [
        editedLine(shock, 2 * i + 1, { name: "Bolt", oracle_text }),
        editedLine(shock, 2 * i + 2, {
          name: "Bolt // Back",
          card_faces: [
            { name: "Bolt", oracle_text: "Draw a card." },
            { name: "Back", oracle_text },
          ],
        }),
      ]);
      await rows(tx, insertPrintings(lines));
      for (const value of values) {
        const term = termOf(`o:"${value}"`);
        const narrowed = termCondition(term, "printing", NOWHERE);
        const full = termCondition({ ...term, negated: true }, "printing", NOWHERE);
        expect(rendered(narrowed).sql === rendered(full).sql).toBe(value === "~");
        const [row] = await rows<{ wrong: number; found: number }>(
          tx,
          sql`SELECT count(*) FILTER (WHERE (${narrowed}) IS DISTINCT FROM (${full}))::int AS wrong,
              count(*) FILTER (WHERE ${full})::int AS found
            FROM card_printing`,
        );
        expect(row!.wrong, value).toBe(0);
        expect(row!.found, value).toBeGreaterThan(0);
      }
    });
  }, 300_000);
});

describe("a type line's quick test", () => {
  const WORDS = ["Creature", "Land", "Instant", "Token", "Card", "Dungeon", "Stickers"];
  const typeLines = upTo([...WORDS, "—", "//", "Master"], FULL ? 5 : 3).map((line) =>
    line.join(" "),
  );
  const table = (rows: { type_line: string }[]) => {
    const columns = { type_line: "text", layout: "text" };
    const both = rows.flatMap((row) =>
      ["normal", "transform"].map((layout) => ({ ...row, layout })),
    );
    return madeUp({ name: "card_printing", columns, rows: both });
  };
  const BATCH = 20_000;
  const wrongWhere = async (test: SQL) => {
    const wrong: unknown[] = [];
    for (let from = 0; from < typeLines.length; from += BATCH) {
      const rows = typeLines.slice(from, from + BATCH).map((type_line) => ({ type_line }));
      wrong.push(
        ...(await database.rows(sql`WITH ${table(rows)}
          SELECT type_line, layout FROM card_printing WHERE ${test} LIMIT 5`)),
      );
    }
    return wrong;
  };
  const { terms } = snapshotPlan();
  const extras = JSON.stringify(snapshotPlan());

  it(`lets every line through that its pattern finds (${typeLines.length} lines)`, async () => {
    const pairs = [
      ...extras.matchAll(
        /type_line\\" LIKE '([^']+)'\s*(?:\\n)?\s*AND [^']*type_line\\" ~ ('[^']+')/g,
      ),
    ].map(([, like, pattern]) => ({ like: like!, pattern: JSON.parse(`"${pattern}"`) as string }));
    const each = new Map(pairs.map((pair) => [pair.like, pair]));
    expect([...each.keys()].sort()).toEqual(["%Card%", "%Dungeon%", "%Stickers%"]);
    for (const { like, pattern } of each.values()) {
      const lost = sql`type_line ~ ${sql.raw(pattern)} AND type_line NOT LIKE ${like}`;
      expect(await wrongWhere(lost)).toEqual([]);
    }
  }, 300_000);

  it(`calls no other line a spell (is:spell on ${typeLines.length} lines)`, async () => {
    const spell = terms.find(({ key }) => key === "is|:|spell")!.sql;
    const slow = spell.replace(/WHEN \(' ' \|\|[\s\S]*? THEN true/, "WHEN false THEN true");
    expect(slow).not.toBe(spell);
    const differs = sql`(${sql.raw(spell)}) IS DISTINCT FROM (${sql.raw(slow)})`;
    expect(await wrongWhere(differs)).toEqual([]);
  }, 300_000);
});

describe("a type given by the rules text", () => {
  const parts = [
    ...["~", ...(FULL ? [" is", " also"] : [" is also"]), " a", " an", "\n"],
    ...[" Goblin", ".", " (x)"],
  ];
  const mostParts = FULL ? 6 : 4;
  it(`passes the indexed test when it is written as Scryfall writes it (every text of up to ${mostParts} of ${parts.length} parts)`, async () => {
    const texts = upTo(parts, mostParts).map((text) => text.join(""));
    const printing = { faceTildeOracleText: sql`texts` };
    let found = 0;
    const BATCH = 50_000;
    for (let from = 0; from < texts.length; from += BATCH) {
      const table = madeUp({
        name: "card",
        columns: { texts: "text[]" },
        // On the last face a card can have, the hardest one to reach.
        rows: texts.slice(from, from + BATCH).map((text) => ({ texts: ["", "", "", "", text] })),
      });
      const gives = sql`array_to_string(texts, E'\\n') ~* ${typesGiven(["goblin"])}`;
      const [row] = await database.rows<{ given: number; lost: number }>(sql`WITH ${table}
        SELECT count(*)::int AS given,
          count(*) FILTER (WHERE (${mightGiveType(printing)}) IS NOT TRUE)::int AS lost
        FROM card WHERE ${gives}`);
      expect(row!.lost).toBe(0);
      found += row!.given;
    }
    expect(found).toBeGreaterThan(0);
  }, 300_000);
});

describe("a pattern in a search", () => {
  const CHARACTERS = [..."()[]{}*+?\\^$|.,1ab-:~é−"];
  const WORDS = ["name", "t", "o", "fo", "ft"];
  const termWith = (word: string, value: string): Term => ({ ...termOf(`${word}:/x/`), value });

  it("is the one checked before the search runs (every pattern of up to 2 characters)", () => {
    const patterns = [
      ...upTo(CHARACTERS, 2).map((pattern) => pattern.join("")),
      ...["\\sm", "\\smr", "\\spt+", "æther", "“x”", "a--b", "–", "\u2011", "[\\sm]", "[[:alpha:]"],
    ];
    for (const word of WORDS) {
      for (const pattern of patterns) {
        const term = termWith(word, pattern);
        const { sql: text, params } = rendered(termCondition(term, "printing", NOWHERE));
        const run = [...text.matchAll(/ ~ \$(\d+)/g)].map(([, place]) => params[Number(place) - 1]);
        expect(run.length).toBeGreaterThan(0);
        expect(new Set(run)).toEqual(new Set([termPattern(term)]));
      }
    }
  });

  const [every, some] = FULL ? [4, 4] : [2, 3];
  const tried = upTo(CHARACTERS, some).filter(
    (pattern, i) => pattern.length <= every || i % 8 === 0,
  );
  it(`fails on no text when it doesn't on an empty one (${tried.length} patterns of up to ${some} of ${CHARACTERS.length} characters)`, async () => {
    const patterns = tried.map((pattern) => termPattern(termWith("o", pattern.join(""))));
    const texts = ["a", "ab\n1b", "é−-(1)", "[a]{1}\\"];
    await inPassing(database, async (tx) => {
      await tx.execute(sql`CREATE FUNCTION pg_temp.problem(subject text, pattern text) RETURNS text
        LANGUAGE plpgsql AS $$ BEGIN
          PERFORM subject ~ pattern; RETURN NULL;
        EXCEPTION WHEN invalid_regular_expression THEN RETURN SQLERRM; END $$`);
      const [row] = await rows<{ valid: number; invalid: number; differing: number }>(
        tx,
        sql`SELECT count(*) FILTER (WHERE empty_problem IS NULL)::int AS valid,
            count(*) FILTER (WHERE empty_problem IS NOT NULL)::int AS invalid,
            count(*) FILTER (WHERE EXISTS (
              SELECT FROM jsonb_array_elements_text(${JSON.stringify(texts)}::text::jsonb) AS subject
              WHERE pg_temp.problem(subject, pattern) IS DISTINCT FROM empty_problem))::int AS differing
          FROM (
            SELECT DISTINCT pattern, pg_temp.problem('', pattern) AS empty_problem
            FROM jsonb_array_elements_text(${JSON.stringify(patterns)}::text::jsonb) AS pattern
          ) AS tried`,
      );
      expect(row!.differing).toBe(0);
      expect(row!.valid).toBeGreaterThan(patterns.length / 5);
      expect(row!.invalid).toBeGreaterThan(patterns.length / 5);
    });
  }, 600_000);
});

describe("a term's place in the search", () => {
  const KEPT = ["word", "typed", "value", "form", "comparison", "exact"] as const;
  const PIECES = [..."a:/\"'()-!<=\\"].concat("or", " ", "é", "\u{1f0cf}", "\u2011", "\u200b");

  const longest = FULL ? 5 : 3;
  it(`is where the player typed it (every search of up to ${longest} of ${PIECES.length} pieces)`, () => {
    const inTurn = (text: string, left: number) => {
      const reading = readSearch(text);
      if (reading.ok) {
        for (const term of reading.terms) {
          const { span } = term;
          const typed = text.slice(span.start, span.end);
          if (!(span.start >= 0 && span.start < span.end && span.end <= text.length)) {
            expect({ text, span }).toBe("a place in the text");
          }
          const again = readSearch(typed);
          const alone = again.ok && again.terms.length === 1 ? again.terms[0]! : undefined;
          if (!KEPT.every((key) => alone?.[key] === term[key])) {
            expect({ text, typed, alone }).toBe(term);
          }
        }
      }
      if (left > 0) for (const piece of PIECES) inTurn(text + piece, left - 1);
    };
    inTurn("", longest);
  }, 600_000);
});
