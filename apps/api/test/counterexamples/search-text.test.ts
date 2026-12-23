import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { readText, warningsFor } from "@/db/search/refusals";
import { setNicknameOf } from "@/db/search/set-nicknames";
import { findWrittenCards } from "@/db/written-cards";
import { inPaper } from "@/lib/scryfall/search";
import { readLanguage } from "@/lib/search/languages";
import { postgresPattern } from "@/lib/search/patterns";
import { readSearch, readSyntax } from "@/lib/search/reader";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import { cardNames } from "../search-data";
import { editedLine, loadPrintings, searchLine, searchLines } from "../search-fixtures";

// Laws that reading a search or a deck list should keep and doesn't yet. Each test states
// the law and is expected to fail. When a fix turns one red, make it a plain `it` in the
// test file for the code it covers.

let database: TestDatabase;

const shock = searchLine("Shock");
const fireAndIce = searchLine("Fire // Ice");
const [fire, ice] = (JSON.parse(fireAndIce) as { card_faces: object[] }).card_faces;

// Two printings of Shock that share a set and collector number, as the glossary allows.
const TIED = [syntheticId(705), syntheticId(706)];
const tied = { set: "zzz", collector_number: "11" };

const madeUp = [
  editedLine(shock, 701, { name: 'Meet and Greet "Sisay"', oracle_id: syntheticId(711) }),
  editedLine(shock, 702, { flavor_name: "Big\u3000Blast" }),
  editedLine(shock, 704, { name: "Wide\u00a0Name", oracle_id: syntheticId(714) }),
  editedLine(fireAndIce, 703, {
    flavor_name: "Ash // Sleet // Smoke",
    card_faces: [
      { ...fire, flavor_name: "Bonfire" },
      { ...ice, flavor_name: "Glacier" },
    ],
  }),
  editedLine(shock, 705, tied),
  editedLine(shock, 706, tied),
];

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  await loadPrintings(database, [...searchLines, ...madeUp]);
});

afterAll(async () => {
  await resetScryfall(database);
  await database.close();
});

async function find(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

async function written(name: string, more: { setCode?: string; collectorNumber?: string } = {}) {
  const [card] = await findWrittenCards(database.db, [{ section: "main", name, ...more }]);
  return card;
}

const matches = async (text: string, pattern: string) => {
  const [row] = await database.rows<{ matches: boolean }>(
    sql`SELECT ${text}::text ~ ${postgresPattern(pattern)}::text AS matches`,
  );
  return row!.matches;
};

describe("a search word named like a property every JavaScript object has", () => {
  it.fails("gives no warning before !=, as any other unknown word", async () => {
    expect((await find("unknown!=x bolt")).warnings).toEqual([]);
    expect((await find("constructor!=x bolt")).warnings).toEqual([]);
  });

  it.fails("never makes the search throw", async () => {
    await expect(find("__proto__!=x bolt")).resolves.toMatchObject({ warnings: [] });
  });
});

describe("a spelling suggestion", () => {
  it.fails("offers a search that finds its card, whatever marks the name holds", async () => {
    const { didYouMean } = await find("meat and greet sisay");
    expect(didYouMean?.name).toBe('Meet and Greet "Sisay"');
    expect(cardNames(await find(didYouMean!.search))).toEqual(['Meet and Greet "Sisay"']);
  });

  // o>"rmendahl is a name word, and after it the reader takes a quote mark no mark closes for
  // a space. The suggestion drops o> but keeps the quote mark, which then opens a phrase.
  it.fails("is left out or can be read, whatever quote marks the search holds", async () => {
    const { didYouMean } = await find('o>"rmendahl profane prnce ("t:creature)');
    const offered = didYouMean && (await search(database.db, { text: didYouMean.search }));
    expect(offered ?? { ok: true }).toMatchObject({ ok: true });
  });

  // The rule in names.ts. The suggestion it leaves out here is a good one, so the fix may be
  // to change the rule.
  it.fails("is left out for name words in brackets, a phrase alone in them included", async () => {
    expect((await find("(lightening bolt) t:instant")).didYouMean).toBeUndefined();
    expect((await find('("lightening bolt") t:instant')).didYouMean).toBeUndefined();
  });
});

describe("a warning", () => {
  it.fails("quotes the search as typed, a non-breaking hyphen included (#179)", () => {
    const text = "bolt \u2011()";
    const read = readText(text);
    if (!("reading" in read)) throw new Error(read.message);
    const [warning] = warningsFor(read.reading, []);
    expect(warning!.span).toEqual({ start: 5, end: 8 });
    expect(warning!.text).toBe(text.slice(5, 8));
  });
});

describe("a pattern", () => {
  // It is sent as \12, which Postgres reads as a line break and the daemon as \1 and a 2.
  it.fails("reads a digit after \\smr as that digit", async () => {
    expect(await matches("{W}{W}", "\\smr")).toBe(true);
    expect(await matches("{W}{W}2", "\\smr2")).toBe(true);
  });

  it.fails("keeps a typed back-reference on the group the player numbered", async () => {
    expect(await matches("{W}{W} aa", "(\\w)\\1")).toBe(true);
    expect(await matches("{W}{W} aa", "\\smr (\\w)\\1")).toBe(true);
  });
});

describe("a search value", () => {
  it.fails("ignores a mana cost of nothing but a line break, as one of a space", () => {
    const treatment = (text: string) => {
      const reading = readSearch(text);
      return reading.ok && reading.terms[0]!.treatment.kind;
    };
    expect(treatment('m:" "')).toBe("unknown");
    expect(treatment('m:"\n"')).toBe("unknown");
  });

  // A non-breaking hyphen beside a hyphen is a hyphen, and U+200B a space (LOC-27, LOC-31).
  it.fails("names a language with a non-breaking hyphen or a zero-width space in it", () => {
    const japanese = { ok: true, value: "ja" };
    expect(readLanguage("ja-jp")).toEqual(japanese);
    expect([readLanguage("ja\u2011\u2011jp"), readLanguage("ja\u200bjp")]).toEqual([
      japanese,
      japanese,
    ]);
  });

  it.fails("names a b: or g: set with a non-breaking hyphen or a zero-width space in it", () => {
    expect(setNicknameOf("al-pha")).toBe("lea");
    expect([setNicknameOf("al\u2011\u2011pha"), setNicknameOf("al\u200bpha")]).toEqual([
      "lea",
      "lea",
    ]);
  });
});

describe("the search a side-by-side check sends Scryfall", () => {
  it.fails("asks for paper cards when the search leaves a quote open", () => {
    const words = (query: string) =>
      readSyntax(inPaper(query))
        .terms.map(({ word, value }) => `${word}:${value}`)
        .toSorted();
    expect(words("foo")).toEqual(["game:paper", "name:foo"]);
    expect(words('"foo')).toEqual(["game:paper", "name:foo"]);
  });
});

describe("a card written in a deck list", () => {
  it.fails("is found by a name with any kind of space in it, written the same", async () => {
    const names = ["Big\u3000Blast", "Wide\u00a0Name"];
    const found = [await written(names[0]!), await written(names[1]!)];
    expect(found).toMatchObject([
      { found: "card", name: "Shock" },
      { found: "card", name: "Wide\u00a0Name" },
    ]);
  });

  it.fails("is found by a face's flavour name the whole flavour name lacks", async () => {
    expect(await written("Sleet")).toMatchObject({ found: "card", name: "Fire // Ice" });
    expect(await written("Glacier")).toMatchObject({ found: "card", name: "Fire // Ice" });
  });

  it.fails("names the same printing each time when two share a set and number", async () => {
    const printing = async () => {
      const card = await written("Shock", { setCode: "zzz", collectorNumber: "11" });
      return card?.found === "card" ? card.printing?.scryfallId : undefined;
    };
    const first = await printing();
    expect(TIED).toContain(first);
    // Rewriting the row moves it behind the other in the table, as an import does.
    await database.rows(sql`UPDATE card_printing SET data = data || '{"edhrec_rank": 1}'
      WHERE scryfall_id = ${first!}`);
    expect(await printing()).toBe(first);
  });
});
