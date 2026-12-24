import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { suggest } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { planOf } from "@/lib/search/suggest-plan";
import { runs } from "./runs";

// How autocomplete reads a typed text, checked on a database that holds no names and notes
// what it is asked for.
const dialect = new PgDialect();

function emptyDatabase() {
  const asked: { sql: string; params: unknown[] }[] = [];
  const execute = async (query: SQL) => {
    const { sql, params } = dialect.sqlToQuery(query);
    asked.push({ sql, params });
    return [];
  };
  // The endpoint reads in a transaction, a common name's candidates with a prepared query.
  const prepared = { from: () => ({ prepare: () => ({ execute: async () => [] }) }) };
  const tx = { execute, select: () => prepared };
  const db = { ...tx, transaction: (work: (db: typeof tx) => Promise<unknown>) => work(tx) };
  return { asked, db: db as unknown as Db };
}

async function read(text: string) {
  const { asked, db } = emptyDatabase();
  const answer = await suggest(db, text);
  return { mode: answer.mode, query: answer.query, asked };
}

beforeEach(() => {
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// Search words that take only : and =, and number words, which take any comparison with a
// number or a stat.
const WORDS_WITHOUT_COMPARISONS = [
  ...["name", "t", "type", "o", "oracle", "fo", "kw", "keyword", "ft", "flavor", "s", "e", "set"],
  ...["edition", "st", "b", "block", "g", "group", "f", "format", "legal", "banned", "game"],
  ...["restricted", "a", "artist", "wm", "border", "frame", "stamp", "new", "in", "layout", "is"],
  ...["has", "art", "otag", "function", "lang", "cube", "lore", "order", "sort", "prefer"],
  ...["unique", "direction", "display", "oracleid", "cheapest"],
];
const NUMBER_WORDS = [
  ...["cn", "number", "mv", "cmc", "pow", "power", "tou", "loyalty", "edhrec", "prints", "sets"],
  ...["usd", "usdfoil", "shopprice", "artists", "illustrations", "eur", "tix"],
];
const NOT_COMPARING = ["!=", "<", "<=", ">", ">="];

// Pieces of names. None starts with a number or a stat's name, as zombie and power do: a
// number word reads a lone X, Y or Z as a number (LOC-142).
const PIECES = ["rnithopter", "armogoyf", "ish", "er", "goblin", "Ûlk", "rebolt", "ice"];
const NUMBERS = ["1", "10", "0.5", "-1", "x", "Y", "z", "*", "tou", "toughness"];

const comparedWord = fc.tuple(
  fc.constantFrom(...WORDS_WITHOUT_COMPARISONS, ...NUMBER_WORDS),
  fc.constantFrom(...NOT_COMPARING),
  fc.constantFrom(...PIECES),
);

describe("a comparison a search word doesn't take", () => {
  // LOC-169: `cn>ish` and `o>rnithopter` got search syntax and no names.
  it("is read as part of the name, so the text without it asks for the same names", async () => {
    const words = fc.oneof(
      { arbitrary: comparedWord, weight: 2 },
      {
        arbitrary: fc.constantFrom(...PIECES).map((piece) => ["", "", piece] as const),
        weight: 1,
      },
    );
    await fc.assert(
      fc.asyncProperty(fc.array(words, { minLength: 1, maxLength: 3 }), async (typed) => {
        const marked = await read(typed.map((parts) => parts.join("")).join(" "));
        const plain = await read(typed.map(([word, , piece]) => `${word}${piece}`).join(" "));
        expect(marked.mode).toBe("name");
        expect(plain.mode).toBe("name");
        expect(marked.asked).toEqual(plain.asked);
      }),
      {
        ...runs(300),
        examples: [[[["cn", ">", "ish"]]], [[["o", ">", "rnithopter"]]], [[["pow", ">", "er"]]]],
      },
    );
  });

  // LCB-168: `o>"rnithopter"` got search syntax and no names.
  it("is read as part of the name with its value in quotes or between slashes too", async () => {
    const around = fc.constantFrom('""', "''", "“”", "//", '"', "'", "“");
    const quoted = fc.array(fc.constantFrom(...PIECES), { minLength: 1, maxLength: 2 });
    await fc.assert(
      fc.asyncProperty(comparedWord, quoted, around, async ([word, comparison], pieces, marks) => {
        const [open, close = ""] = marks;
        const marked = await read(`${word}${comparison}${open}${pieces.join(" ")}${close}`);
        expect(marked.mode).toBe("name");
        // The names whose letters and digits are the typed ones, or start with them.
        const letters = `${word}${pieces.join("")}`.toLowerCase().replaceAll("û", "u");
        expect(marked.asked.map(({ params }) => params[0])).toEqual([letters]);
      }),
      {
        ...runs(200),
        examples: [
          [["o", ">", ""], ["rnithopter"], '""'],
          [["o", ">", ""], ["rnithopter"], "//"],
          [["pow", ">", ""], ["er"], "//"],
        ],
      },
    );
  });

  it("is search syntax when it is negated, or when the word takes it", async () => {
    const compared = fc.tuple(
      fc.constantFrom(...NUMBER_WORDS),
      fc.constantFrom(...NOT_COMPARING),
      fc.constantFrom(...NUMBERS),
    );
    const taken = fc.constantFrom(
      ...["c>wu", "id<=esper", "r>=rare", "m>2ww", "date>2020", "devotion>uu", "produces>=wu"],
    );
    const syntax = fc.oneof(
      comparedWord.map((parts) => `-${parts.join("")}`),
      compared.map((parts) => parts.join("")),
      taken,
      comparedWord.map(([word, , piece]) => `${word}:${piece}`),
    );
    await fc.assert(
      fc.asyncProperty(syntax, fc.constantFrom("", "bolt "), async (typed, before) => {
        const { mode, asked } = await read(`${before}${typed}`);
        expect(mode).toBe("syntax");
        expect(asked).toEqual([]);
      }),
      runs(300),
    );
  });
});

describe("a text with slashes", () => {
  // LCB-221: `o>/rnithopter/` got search syntax and no names.
  it("is search syntax only when a word starts with one, before another character", async () => {
    const piece = fc.constantFrom("fire", "ice", "o>", "usd>=", "t<", "rnithopter", "er", "drag>");
    const slashes = fc.constantFrom("", "", "/", "//");
    const words = fc
      .array(fc.tuple(slashes, piece), { minLength: 1, maxLength: 3 })
      .chain((parts) => slashes.map((end) => parts.map((part) => part.join("")).join("") + end));
    const texts = fc.array(fc.oneof({ arbitrary: words, weight: 4 }, fc.constantFrom("/", "//")), {
      minLength: 1,
      maxLength: 3,
    });
    let syntax = 0;
    await fc.assert(
      fc.asyncProperty(texts, async (typed) => {
        const slashed = typed.some((word) => word.startsWith("/") && /[^/]/.test(word));
        syntax += Number(slashed);
        expect((await read(typed.join(" "))).mode).toBe(slashed ? "syntax" : "name");
      }),
      {
        ...runs(300),
        examples: [
          [["o>/rnithopter/"]],
          [["t>/armogoyf/"]],
          [["pow>/er/"]],
          [["fire//ice"]],
          [["/fire/"]],
          [["fire", "/ice/"]],
        ],
      },
    );
    expect(syntax).toBeGreaterThan(30);
  });
});

describe("the answer", () => {
  // LOC-120: without it the page couldn't tell a late answer from the newest one.
  it("says which text it answers, whatever that text is read as", async () => {
    const name = fc.constantFrom("lightning bolt", "Lim-Dûl's Hex", "tarm", "fire // ice", "o>rn");
    const syntax = fc.constantFrom("t:", "t:goblin", '"bolt', "(bolt", "bolt or shock", "-x", "or");
    const nothing = fc.constantFrom("", " ", "b", " b ", "&", "bolt\0", "a".repeat(1001));
    const texts = fc
      .tuple(
        fc.constantFrom("", " ", "\t", "\u200b"),
        fc.oneof(name, syntax, nothing, fc.string({ unit: "grapheme", maxLength: 40 })),
        fc.constantFrom("", " ", "\u200b", "🔥"),
      )
      .map((parts) => parts.join(""));
    const seen = { name: 0, syntax: 0 };
    await fc.assert(
      fc.asyncProperty(texts, async (text) => {
        const { mode, query } = await read(text);
        seen[mode]++;
        expect(query).toBe(text);
        const asked = new Request(`http://127.0.0.1/api/suggest?q=${encodeURIComponent(text)}`);
        const { response } = await answerSuggest(emptyDatabase().db, asked);
        expect(await response.json()).toMatchObject({ ok: true, mode, query: text });
      }),
      { ...runs(300), examples: [["t:"], ["tarm"], ["bolt or shock"]] },
    );
    expect(Math.min(seen.name, seen.syntax)).toBeGreaterThan(30);
  });
});

describe("a text that repeats its words", () => {
  const planFor = (typed: readonly string[]) =>
    planOf({
      typedFolded: typed.join(""),
      typedSpaced: typed.join(" "),
      readWords: [...typed],
      markedWords: [],
      joinedByOr: false,
    });

  // LOC-181: `of` typed 300 times took 1.3 seconds, so the player got no names.
  it("looks up each word once, in the order first typed, and at most eight for typos", () => {
    const word = fc.constantFrom(
      ...["of", "the", "a", "to", "lightning", "bolt", "brainstrom", "colour", "xqz", "goyf"],
      ...["counterspell", "aether"],
    );
    const counts = fc.oneof(fc.constant(1), fc.nat(4), fc.integer({ min: 100, max: 400 }));
    const texts = fc
      .uniqueArray(fc.tuple(word, counts), { minLength: 1, maxLength: 12, selector: ([w]) => w })
      .chain((counted) =>
        fc.tuple(
          fc.constant(counted.map(([text]) => text)),
          // The words after their first time, in any order.
          fc.shuffledSubarray(
            counted.flatMap(([text, count]) => Array<string>(count).fill(text)).slice(0, 200),
          ),
        ),
      );
    fc.assert(
      fc.property(texts, ([once, again]) => {
        const typed = [...once, ...again];
        const plan = planFor(typed);
        expect(plan.words).toEqual(once);
        expect(plan.readWords).toEqual(again.length > 0 ? once : []);
        // Past the letters typed, a text with each word once looks up the same.
        const plain = planOf({
          typedFolded: typed.join(""),
          typedSpaced: once.join(" "),
          readWords: once,
          markedWords: [],
          joinedByOr: false,
        });
        expect(plan.fuzzy).toEqual(plain.fuzzy);
        expect(plan.trigramKeys).toEqual(plain.trigramKeys);
        // A single letter looks up no typos.
        if (typed.join("").length > 1) expect(plan.fuzzy?.words).toEqual(once.slice(0, 8));
      }),
      { ...runs(60), examples: [[[["of"], Array<string>(299).fill("of")]]] },
    );
  });
});
