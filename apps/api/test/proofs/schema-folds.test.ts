import fc from "fast-check";
import { getColumns, sql, type SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  foldLettersAndDigits,
  foldName,
  nameAsMatched,
  nameAsSpaced,
  nameLettersAsRead,
  nameLowered,
  nameWordAsMatched,
  onlyAsciiLettersAndDigits,
  phraseAsMatched,
  phraseCaseFolded,
  phraseValueCaseFolded,
} from "@/db/fold";
import { cardPrinting } from "@/db/schema";
import * as typed from "@/db/search/daemon-ops";
import { withTestDatabase } from "../import-helpers";
import { runs } from "../properties/runs";

// Claim: Postgres folds a stored name, tag or keyword to the text TypeScript folds the
// typed one to (src/db/fold.ts, daemon-ops.ts, squashed_tag_name, card_printing's folded
// columns), and the folded-name prefilter in search/names.ts drops no match.
// Bounds: with LCB_PROOFS=full (about 45 s), all 1,112,063 code points but U+0000 and the
// surrogates. Otherwise the blocks that hold most Latin letters and their other forms. Each
// fold works one character at a time (normalize only reorders marks, which every fold but
// the phrase's drops), so equal characters give equal texts. Random texts check that step.

const database = withTestDatabase();
const full = process.env.LCB_PROOFS === "full";

const everyCodePoint = Array.from({ length: 0x10ffff }, (_, i) => i + 1).filter(
  (point) => point < 0xd800 || point > 0xdfff,
);
const points = everyCodePoint.filter(
  (point) =>
    full ||
    point < 0x2500 ||
    (point >= 0xa640 && point < 0xa800) ||
    (point >= 0xf900 && point <= 0xffff),
);

const POINTS_PER_QUERY = 60_000;

// The characters Postgres's `stored` and TypeScript's `expected` read differently, as
// U+ numbers. Only characters both know when `known`: each has its own Unicode version.
async function readDifferently(
  stored: (character: SQL) => SQL,
  expected: (character: string) => string,
  { among = points, known = false } = {},
): Promise<string[]> {
  const asked = known
    ? among.filter((point) => !/\p{Unassigned}/u.test(String.fromCodePoint(point)))
    : among;
  const found: string[] = [];
  for (let start = 0; start < asked.length; start += POINTS_PER_QUERY) {
    const part = asked.slice(start, start + POINTS_PER_QUERY);
    const wanted = JSON.stringify(part.map((point) => expected(String.fromCodePoint(point))));
    const rows = await database.rows<{ point: string }>(sql`
      SELECT 'U+' || upper(lpad(to_hex(point), 4, '0')) AS point
      FROM ROWS FROM (unnest(${`{${part.join(",")}}`}::text::int[]),
        jsonb_array_elements_text(${wanted}::text::jsonb)) AS each (point, expected)
      WHERE ${stored(sql`chr(point)`)} IS DISTINCT FROM expected
        AND ${known ? sql`unicode_assigned(chr(point))` : sql`true`}
      ORDER BY each.point`);
    found.push(...rows.map((row) => row.point));
  }
  return found;
}

const inLocale = {
  "the database's locale": (text: SQL) => text,
  C: (text: SQL) => sql`(${text}) COLLATE "C"`,
  pg_c_utf8: (text: SQL) => sql`(${text}) COLLATE pg_c_utf8`,
};
const TIMEOUT = { timeout: 300_000 };

describe("a name folded for a plain word", () => {
  it.each(Object.entries(inLocale))(
    "is folded alike in both engines (%s)",
    TIMEOUT,
    async (...[, locale]) => {
      expect(await readDifferently((c) => foldName(locale(c)), typed.foldName)).toEqual([]);
      const between = (text: SQL) => nameAsSpaced(locale(sql`'a' || ${text} || 'b'`));
      expect(await readDifferently(between, (c) => typed.nameAsSpaced(`a${c}b`))).toEqual([]);
    },
  );

  it("reads only the letters listed as others, each as one or two ASCII letters", () => {
    const read = points
      .map((point) => String.fromCodePoint(point))
      .filter((letter) => nameLettersAsRead(letter) !== letter);
    expect(read.join("")).toBe("ÆÐØÞßæðøþĐđĦħıĲĳĸĿŀŁłŉŊŋŒœŦŧẞ");
    expect(read.filter((letter) => !/^[a-z]{1,2}$/.test(nameLettersAsRead(letter)))).toEqual([]);
  });

  it("reads those letters in Postgres as TypeScript does", TIMEOUT, async () => {
    expect(
      await readDifferently(
        (c) => nameLowered(sql`${c} COLLATE pg_c_utf8`),
        (c) => typed.unaccentedLower(nameLettersAsRead(c)),
        { known: true },
      ),
    ).toEqual([]);
  });
});

describe("a name matched with its marks", () => {
  // The stored name keeps these where the typed one doesn't, so a name holding one can't
  // be found by it (test/counterexamples/schema.test.ts).
  const KEPT = /^(?:(?![ \u0085\u200b])\s|\p{M})$/u;
  // An accent alone is stripped from the stored name, and so is the stroke of a sign such
  // as ≠. The typed one keeps both.
  const STROKE = /[\u0300-\u036f]/u;

  it(
    "matches every character as typed but spaces, lone marks and struck-through signs",
    TIMEOUT,
    async () => {
      const usual = points.filter((point) => {
        const character = String.fromCodePoint(point);
        const letter = /\p{L}/u.test(character);
        return !KEPT.test(character) && (letter || !STROKE.test(character.normalize("NFD")));
      });
      const matched = (c: SQL) => nameAsMatched(sql`${c} COLLATE pg_c_utf8`);
      expect(
        await readDifferently(matched, nameWordAsMatched, { among: usual, known: true }),
      ).toEqual([]);
    },
  );
});

describe("the folded-name prefilter", () => {
  const letters = (text: string) => text.replace(/[^a-z0-9]/g, "");

  it("folds a character to the letters and digits it is matched with", TIMEOUT, async () => {
    expect(
      await readDifferently((c) => onlyAsciiLettersAndDigits(nameAsMatched(c)), typed.foldName),
    ).toEqual([]);
    expect(await readDifferently((c) => foldName(phraseCaseFolded(c)), typed.foldName)).toEqual([]);
    const typedDifferently = points.filter((point) => {
      const character = String.fromCodePoint(point);
      const phrase = phraseAsMatched(character);
      const fold = typed.foldName(character);
      return (
        letters(nameWordAsMatched(character)) !== fold ||
        (phrase !== null && typed.foldName(phraseValueCaseFolded(phrase)) !== fold)
      );
    });
    expect(typedDifferently).toEqual([]);
  });

  it("keeps every name that holds the typed word or phrase", async () => {
    const piece = fc.constantFrom(
      ...["b", "o", "l", "T", "2", "ø", "Þ", "ß", "Æ", "é", "e\u0301", "\u0301", "Σ", "İ", "ı"],
      ...["+", "#", "=", "≠", "★", "Ω", " ", " // ", "'", "’", "-", "—", ":", "…", "%", "_", "\\"],
      ...["\u0085", "\u200b", "\u00a0", "ﬁ", "²", "Ⓐ", "ナ", "\u{16ea0}"],
    );
    const name = fc.array(piece, { minLength: 1, maxLength: 10 });
    const cases = fc.sample(
      fc.record({
        name,
        from: fc.nat(9),
        length: fc.integer({ min: 1, max: 5 }),
        upper: fc.boolean(),
      }),
      runs(4_000).numRuns,
    );
    const asked = cases.map(({ name: pieces, from, length, upper }) => {
      const at = from % pieces.length;
      const cut = pieces.slice(at, at + length).join("");
      const value = upper ? cut.toUpperCase() : cut;
      const phrase = phraseAsMatched(value);
      return {
        name: pieces.join(""),
        word: nameWordAsMatched(value),
        folded: typed.foldName(nameLettersAsRead(value)),
        phrase: phrase === null ? null : phraseValueCaseFolded(phrase),
        phrase_folded: typed.foldName(value),
      };
    });
    const json = JSON.stringify(asked);
    const [row] = await database.rows<{ words: number; phrases: number; lost: unknown[] | null }>(
      sql`WITH each AS (
          SELECT *, strpos(${nameAsMatched(sql`name`)}, word) > 0 AS holds_word,
            COALESCE(strpos(${phraseCaseFolded(sql`name`)}, phrase) > 0, false) AS holds_phrase,
            ${foldName(sql`name`)} AS stored
          FROM jsonb_to_recordset(${json}::text::jsonb)
            AS row (name text, word text, folded text, phrase text, phrase_folded text)
        )
        SELECT count(*) FILTER (WHERE holds_word)::int AS words,
          count(*) FILTER (WHERE holds_phrase)::int AS phrases,
          json_agg(each) FILTER (WHERE (holds_word AND stored NOT LIKE '%' || folded || '%')
            OR (holds_phrase AND stored NOT LIKE '%' || phrase_folded || '%')) AS lost
        FROM each`,
    );
    expect(row!.lost).toBeNull();
    expect(Math.min(row!.words, row!.phrases)).toBeGreaterThan(cases.length / 4);
  });
});

describe("a quoted phrase", () => {
  it("is folded as a stored name for every character both engines know", TIMEOUT, async () => {
    // A typed phrase is composed when it is read (phraseAsMatched).
    const typedFold = (character: string) => phraseValueCaseFolded(character.normalize("NFC"));
    expect(await readDifferently(phraseCaseFolded, typedFold, { known: true })).toEqual([]);
  });
});

describe("a tag name", () => {
  const squashed = (name: SQL) => sql`squashed_tag_name(${name})`;

  it("is squashed alike in both engines, other alphabets' digits dropped", TIMEOUT, async () => {
    expect(await readDifferently(squashed, typed.squashTag, { known: true })).toEqual([]);
    expect(typed.squashTag("ramp２")).toBe("ramp");
  });

  it("is squashed one letter at a time, a word's last Σ too", async () => {
    const [row] = await database.rows<{ tag: string }>(
      sql`SELECT ${squashed(sql`${"ΟΔΟΣ"}::text`)} AS tag`,
    );
    expect(typed.squashTag("ΟΔΟΣ")).toBe(row!.tag);
  });
});

describe("a keyword", () => {
  const generated = getColumns(cardPrinting).foldedKeywords.generated!.as as SQL;
  const storedList = (list: SQL) =>
    sql`(SELECT ${generated} FROM (SELECT jsonb_build_object('keywords', ${list}) AS data) AS row)`;
  // The shape check refuses a bar, a quote and a backslash. It takes a control character,
  // which JSON writes as an escape (test/counterexamples/schema.test.ts).
  const allowed = points.filter(
    (point) => point >= 0x20 && !'|"\\'.includes(String.fromCodePoint(point)),
  );

  it("is stored between bars as its own fold, alone or among others", TIMEOUT, async () => {
    const fold = typed.foldLettersAndDigits;
    expect(
      await readDifferently(
        (c) => storedList(sql`jsonb_build_array(${c})`),
        (c) => `|${fold(c)}|`,
        { among: allowed },
      ),
    ).toEqual([]);
    expect(
      await readDifferently(
        (c) => storedList(sql`jsonb_build_array('First strike', ${c} || ',', 'a' || ${c})`),
        (c) => `|firststrike|${fold(c)}|${fold(`a${c}`)}|`,
        { among: allowed },
      ),
    ).toEqual([]);
  });

  it(
    "is folded when typed as when stored, but for the letters read as others",
    TIMEOUT,
    async () => {
      const usual = points.filter((point) => {
        const letter = String.fromCodePoint(point);
        return /æ/i.test(letter) || nameLettersAsRead(letter) === letter;
      });
      expect(
        await readDifferently(
          foldLettersAndDigits,
          (c) => typed.foldLettersAndDigits(nameLettersAsRead(c)),
          { among: usual },
        ),
      ).toEqual([]);
    },
  );
});
