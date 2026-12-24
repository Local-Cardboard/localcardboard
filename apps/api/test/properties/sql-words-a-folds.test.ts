import fc from "fast-check";
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  escapesAsRead,
  foldName as foldNameInSql,
  marksAsRead,
  nameAsSpaced as nameAsSpacedInSql,
  phraseCaseFolded,
  phraseValueCaseFolded,
} from "@/db/fold";
import { foldName, nameAsSpaced } from "@/db/search/daemon-ops";
import { openTestDatabase, type TestDatabase } from "../db";
import { runs } from "./runs";
import { escapesRead, marksRead } from "./sql-words-a-cards";

// The folds of a typed value and of a stored name, which Postgres and TypeScript each have
// their own copy of: the two agree on every character, whatever the database's locale.

let database: TestDatabase;
let locales: string[];
let characters: string[];
let isKnown: (character: string) => boolean;

beforeAll(async () => {
  database = await openTestDatabase();
  // The locales of a database whose locale is C, of this one, and the two whose capitals
  // differ from the others: Turkish has İ and ı, Lithuanian keeps a lowered letter's dot.
  const found = await database.rows<{ name: string }>(sql`SELECT collname AS name FROM pg_collation
    WHERE collname IN ('C', 'default', 'tr-x-icu', 'lt-x-icu')
      AND collnamespace = 'pg_catalog'::regnamespace`);
  locales = found.map(({ name }) => name);
  characters = await charactersBothKnow();
  const known = new Set(characters);
  isKnown = (character) => known.has(character);
});

afterAll(async () => {
  await database.close();
});

async function inPostgres(texts: readonly string[], fold: (text: SQL) => SQL): Promise<string[]> {
  const found = await database.rows<{ folded: string }>(
    sql`SELECT ${fold(sql`typed.value`)} AS folded
      FROM jsonb_array_elements_text(${JSON.stringify(texts)}::text::jsonb)
        WITH ORDINALITY AS typed (value, place) ORDER BY place`,
  );
  return found.map(({ folded }) => folded);
}

// Every character that has a meaning in the Unicode of both Node and Postgres. A letter in
// the newer of the two alone has its small letter there alone: Node 26 lowers Unicode 17's
// U+A7CE, which Postgres 18 leaves as it is.
async function charactersBothKnow(): Promise<string[]> {
  const known = Array.from({ length: 0x10ffff }, (_, n) => n + 1)
    .filter((code) => code < 0xd800 || code > 0xdfff)
    .map((code) => String.fromCodePoint(code))
    .filter((character) => /\P{Cn}/u.test(character));
  const assigned = await inPostgres(known, (text) => sql`unicode_assigned(${text})::text`);
  return known.filter((_, n) => assigned[n] === "true");
}

// The characters whose two folds differ, by code point. Many go to a row, a space between
// them, and only a row whose folds differ is tried one character at a time.
async function foldedApart(inSql: (text: SQL) => SQL, here: (text: string) => string) {
  const apart = async (groups: string[][]) => {
    const folded = await inPostgres(
      groups.map((group) => group.join(" ")),
      inSql,
    );
    return groups.filter((group, n) => folded[n] !== here(group.join(" ")));
  };
  const perRow = 500;
  const rowsOfMany = Array.from({ length: Math.ceil(characters.length / perRow) }, (_, n) =>
    characters.slice(n * perRow, (n + 1) * perRow),
  );
  const groups = await apart(rowsOfMany);
  const alone = await apart(groups.flat().map((character) => [character]));
  return alone.map(([character]) => character!.codePointAt(0)!.toString(16));
}

const letters = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom(
      ...["Σ", "Σ", "σ", "ς", "Α", "İ", "I", "ı", "Û", "Æ", "æ", "É", "ǅ", "ẞ", "ß", "K", "Å", "Д"],
      ...["Ø", "Þ", "Đ", "Ĳ", "Œ", "Ŋ", "ĸ", "ŉ"],
    ),
  },
  { weight: 2, arbitrary: fc.constantFrom(" ", " ", "-", "'", "’", ",", "\u0301", "\u0307") },
  { weight: 2, arbitrary: fc.constantFrom("a", "S", "t", "9") },
  { weight: 1, arbitrary: fc.string({ unit: "binary", minLength: 1, maxLength: 1 }) },
);
const text = fc.string({ unit: letters, maxLength: 12 }).map((typed) => typed.replaceAll("\0", ""));
const manyTexts = fc.array(text, { minLength: 1, maxLength: 60, size: "max" });
const known = (typed: readonly string[]) =>
  typed.map((one) => [...one].filter((character) => isKnown(character)).join(""));

describe("a quoted phrase and a stored name", () => {
  // A typed phrase is composed when it is read (phraseAsMatched).
  const composed = (typed: string) => typed.normalize("NFC");
  const phraseFolded = (typed: string) => phraseValueCaseFolded(composed(typed));
  const inLocale = (locale: string) => (value: SQL) =>
    phraseCaseFolded(sql`(${value} COLLATE ${sql.identifier(locale)})`);

  it("lower every character alike, in a database of any locale (LCB-159)", async () => {
    for (const locale of locales) {
      const apart = await foldedApart(inLocale(locale), phraseFolded);
      expect({ locale, apart }).toEqual({ locale, apart: [] });
    }
  });

  it("lower each letter on its own, whatever stands beside it (LCB-159)", async () => {
    await fc.assert(
      fc.asyncProperty(manyTexts, fc.constantFrom(...locales), async (drawn, locale) => {
        const typed = known(drawn);
        const names = await inPostgres(typed, inLocale(locale));
        expect(names).toEqual(typed.map(phraseFolded));
        const letterByLetter = (phrase: string) =>
          [...composed(phrase)].map(phraseValueCaseFolded).join("");
        expect(names).toEqual(typed.map(letterByLetter));
      }),
      {
        ...runs(25),
        examples: locales.map((locale) => [
          ["ΑΣ ΟΔΟΣ", "İSTANBUL", "LIM-DÛL", "LIM-DU\u0302L", "ÆTHER"],
          locale,
        ]),
      },
    );
  });
});

describe("a name folded to its letters and digits", () => {
  it("is the same in Postgres and in TypeScript, for every character (#616, #652)", async () => {
    expect(await foldedApart(foldNameInSql, foldName)).toEqual([]);
    expect(await foldedApart(nameAsSpacedInSql, nameAsSpaced)).toEqual([]);
  });

  it("is the same in Postgres and in TypeScript, whatever stands beside a letter", async () => {
    await fc.assert(
      fc.asyncProperty(manyTexts, async (drawn) => {
        const names = known(drawn);
        expect(await inPostgres(names, foldNameInSql)).toEqual(names.map(foldName));
        expect(await inPostgres(names, nameAsSpacedInSql)).toEqual(names.map(nameAsSpaced));
      }),
      runs(25),
    );
  });
});

// Every text of up to `longest` of these characters.
function everyText(characters: readonly string[], longest: number): string[] {
  let latest = [""];
  const all = [...latest];
  for (let length = 1; length <= longest; length += 1) {
    latest = latest.flatMap((start) => characters.map((character) => start + character));
    all.push(...latest);
  }
  return all;
}

describe("a typed value's marks", () => {
  it("are read as Scryfall reads them, however hyphens and dashes stand together (#616, LOC-27)", () => {
    for (const typed of everyText(["-", "\u2011", "–", "—", "’", "a"], 6)) {
      const read = marksAsRead(typed);
      if (read !== marksRead(typed)) expect([typed, read]).toEqual([typed, marksRead(typed)]);
    }
  });

  it("are plain after a backslash, and a lone one at the end matches nothing (LOC-37)", () => {
    for (const typed of everyText(["\\", "a", '"', "\n", "😀"], 6)) {
      const read = escapesAsRead(typed);
      const wanted = escapesRead(typed) ?? null;
      if (read !== wanted) expect([typed, read]).toEqual([typed, wanted]);
    }
  });
});
