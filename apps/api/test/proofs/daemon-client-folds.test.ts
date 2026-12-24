// Claims: the client folds a typed name, tag and phrase as Postgres folds the stored ones, and
// scores "did you mean" names as pg_trgm does, so a search means the same whichever answers.
// Bounds: every character of the alphabets that fold, and every pair of the awkward ones
// listed below. LCB_PROOFS=full reads all 1,112,063 characters Postgres can store and every
// run of three. Scores are compared for every count of shared and different trigrams up to
// 400, and word breaks at every Latin character. Known differences are left out by name.
// counterexamples/daemon-client.test.ts holds those a player can meet.
// Stands for: src/db/search/daemon-ops.ts, src/db/fold.ts (both sides) and the database's
// squashed_tag_name.
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fold from "@/db/fold";
import * as client from "@/db/search/daemon-ops";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "../db";

const full = process.env.LCB_PROOFS === "full";

interface Fold {
  typed: (text: string) => string;
  stored: (text: SQL) => SQL;
  // What the two sides are known to read apart.
  except?: (text: string) => boolean;
}

// JavaScript writes a word's last Σ as ς, and Postgres always as σ.
const greek = (text: string) => text.includes("Σ");
// Only typed words are read by nameWordAsMatched. One that holds two colons together, a mark
// on its own or a sign built from one, as ≠ is, finds no name.
const marked = (text: string) => /[\s\p{M}]/u.test(text.normalize("NFD"));
const otherDigit = (text: string) => /(?![0-9])\p{Nd}/u.test(text);
const letters = (text: string) => client.unaccentedLower(fold.nameLettersAsRead(text));

const FOLDS: Record<string, Fold> = {
  "without accents": { typed: client.unaccentedLower, stored: fold.unaccentedLower, except: greek },
  "a keyword": { typed: client.foldLettersAndDigits, stored: fold.foldLettersAndDigits },
  "a name": { typed: client.foldName, stored: fold.foldName },
  "a name in words": { typed: client.nameAsSpaced, stored: fold.nameAsSpaced },
  "a name to compare": { typed: letters, stored: fold.nameLowered, except: greek },
  "a name word": {
    typed: fold.nameWordAsMatched,
    stored: fold.nameAsMatched,
    except: (text) => marked(text) || greek(text) || text.includes("::"),
  },
  "a phrase": { typed: fold.phraseValueCaseFolded, stored: fold.phraseCaseFolded },
  "a tag": {
    typed: client.squashTag,
    stored: (text) => sql`squashed_tag_name(${text})`,
    except: (text) => otherDigit(text) || greek(text),
  },
};

const LAST = 0x10ffff;
// Latin, Greek, Cyrillic and Armenian, their extended blocks and signs, and ligatures.
const FOLDING = [
  [1, 0x58f],
  [0x1c80, 0x24ff],
  [0xfb00, 0xfb1f],
  [0xff00, 0xffff],
] as const;
const ranges = full
  ? Array.from({ length: 34 }, (_, k) => [Math.max(1, k * 32_768), k * 32_768 + 32_767] as const)
  : FOLDING;

const AWKWARD = [
  ..."aIisSΣΑσςİıßẞÆæĳŉéÉØKÅﬁΐᾳ가각絶꞉ -'’1½²\u0085\u200b.:·ŀĿ",
  ...["\u0300", "\u0301", "\u0307", "\u0308", "\u0327", "\u0345", "\u200d"],
];
const pairs = AWKWARD.flatMap((a) => AWKWARD.map((b) => a + b));
const runs = full ? pairs.flatMap((pair) => AWKWARD.map((c) => pair + c)) : pairs;

// PGlite lowers no letters but the English ones.
describe.runIf(hasRealPostgres)("a search the daemon reads as Postgres would", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });

  afterAll(() => database.close());

  const columns = sql.join(
    Object.values(FOLDS).map(({ stored }, k) => sql`${stored(sql`t`)} AS ${sql.raw(`f${k}`)}`),
    sql`, `,
  );

  function differences(rows: Record<string, unknown>[]) {
    const apart: string[] = [];
    for (const { t, known, ...folded } of rows) {
      const text = t as string;
      Object.entries(FOLDS).forEach(([name, { typed, except }], k) => {
        // Node can know letters this Postgres doesn't yet.
        if (typed(text) === folded[`f${k}`] || !known || except?.(text)) return;
        apart.push(`${name}: ${JSON.stringify([text, typed(text), folded[`f${k}`]])}`);
      });
    }
    return apart;
  }

  it("folds every character as Postgres folds it", async () => {
    let read = 0;
    for (const [from, to] of ranges) {
      const rows = await database.rows<Record<string, unknown>>(sql`
        SELECT t, unicode_assigned(t) AS known, ${columns}
        FROM generate_series(${from}::int, ${Math.min(to, LAST)}::int) AS n, LATERAL chr(n) AS t
        WHERE n NOT BETWEEN 55296 AND 57343`);
      read += rows.length;
      expect(differences(rows)).toEqual([]);
    }
    expect(read).toBe(full ? 1_112_063 : 3_887);
  }, 300_000);

  it("folds runs of characters that change each other as Postgres does", async () => {
    for (let k = 0; k < runs.length; k += 20_000) {
      const some = sql.param(runs.slice(k, k + 20_000));
      const rows = await database.rows<Record<string, unknown>>(
        sql`SELECT t, true AS known, ${columns} FROM unnest(${some}::text[]) AS t`,
      );
      expect(differences(rows)).toEqual([]);
    }
    expect(runs.length).toBe(AWKWARD.length ** (full ? 3 : 2));
  }, 300_000);

  it("rounds every share of trigrams as Postgres does", async () => {
    const rows = await database.rows<{ shared: number; union: number; score: number }>(sql`
      SELECT shared, "union", (shared::float4 / "union"::float4)::float8 AS score
      FROM generate_series(1, 400) AS "union", generate_series(0, "union") AS shared`);
    const apart = rows.filter(({ shared, union, score }) => Math.fround(shared / union) !== score);
    expect(apart).toEqual([]);
    expect(rows.length).toBe(80_600);
  });

  // English card names hold no other characters. The two read some marks and signs of other
  // alphabets apart, and ¹ ² ³ ¼ ½ ¾, which a player can type.
  it("splits words where pg_trgm does, at every Latin letter and mark", async () => {
    const rows = await database.rows<{ t: string; score: number }>(sql`
      SELECT t, similarity(${fold.nameLowered(sql`('ab' || t || 'cd')`)}, 'ab cd')::float8 AS score
      FROM (SELECT * FROM generate_series(1, 591) UNION SELECT * FROM generate_series(8192, 8303))
        AS wanted (n), LATERAL chr(n) AS t
      WHERE t !~ '[¹²³¼½¾⁰ⁱ⁴⁵⁶⁷⁸⁹ⁿ]'`);
    const apart = rows.filter(
      ({ t, score }) => client.similarity(letters(`ab${t}cd`), "ab cd") !== score,
    );
    expect(apart).toEqual([]);
    expect(rows.length).toBeGreaterThan(680);
  });
});
