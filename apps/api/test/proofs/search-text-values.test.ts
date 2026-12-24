import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { snapshotPlan } from "@/db/search/closed-sql";
import type { SearchDaemon, Tables } from "@/db/search/daemon-client";
import { copyWordOf, dayOfIso, termKey } from "@/db/search/daemon-ops";
import { testSearch } from "@/db/search/daemon-search";
import { RESULT_KEYS, termCondition } from "@/db/search/engine";
import { resultOrder } from "@/db/search/order";
import { readText } from "@/db/search/refusals";
import { representativeOrder } from "@/db/search/representative";
import { SET_NICKNAMES, setNicknameOf, squashed } from "@/db/search/set-nicknames";
import { readDate } from "@/lib/search/dates";
import { defaultDirection, withoutDisplayOptions } from "@/lib/search/display-options";
import { readLanguage } from "@/lib/search/languages";
import { readDevotion, readManaCost } from "@/lib/search/mana";
import { readSearch, readSyntax, type Comparison, type Part, type Term } from "@/lib/search/reader";
import { isOutOfRange, PLUS_SIGNED, readNumberValue } from "@/lib/search/stats";
import {
  asNameWord,
  canonicalValue,
  isDisplayOption,
  leadingValue,
  readsComparisonAsName,
  readsNoNumber,
  resolveSearchWord,
  searchWords,
} from "@/lib/search/words";
import { fixtureSymbolList } from "../scryfall-fixtures";
import { TABLES } from "../search-daemon-fixture";
import { suggestSetLines } from "../search-fixtures";
import { CHARACTERS, Checked, eachText, full, LONG } from "./search-text-cases";

// Claims about what a search word and its value mean, each checked by running the real
// functions on every value of a bounded set. The bounds stand beside each claim, and
// LCB_PROOFS=full runs the larger ones.
// - A searched term builds a condition in both engines (termCondition in
//   src/db/search/engine.ts, Query.printingOp and leaf in src/db/search/daemon-search.ts),
//   and a term read as a name is one everywhere (src/lib/search/words.ts).
// - Numbers, dates, mana symbols and listed values are read exactly (stats.ts, dates.ts,
//   mana.ts, words.ts, languages.ts and set-nicknames.ts).
// - One display option of each kind counts (display-options.ts).
// The Z3 claims in .agents/skills/verify-invariants/smt/search-text.py cover the number
// grammar for values of any length.

const COMPARISONS: Comparison[] = [":", "=", "!=", "<", "<=", ">", ">="];

interface DaemonQuery {
  printingOp(term: Term): object;
  copyPairSide(term: Term, copy: string): object;
  leaf(term: Term): number;
  readonly leaves: object[];
}

// The daemon's side of a search, with the closed terms a real snapshot holds. The query
// sends its request as a method of its own, which hands it to the stand-in here.
async function daemonQuery(): Promise<DaemonQuery> {
  const tables: Tables = {
    meta: { ...TABLES, generation: "" },
    closedIndex: new Map(snapshotPlan().terms.map(({ key }, k) => [key, k])),
    keywords: new Set(),
    cardTypes: new Set(["goblin"]),
    printingSetCodes: new Set(),
    extraSetCodes: new Set(),
    dateFormat: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }),
  };
  const queries: DaemonQuery[] = [];
  const reader = {
    withTables: (_: number, work: (tables: Tables, send: unknown) => Promise<unknown>) =>
      work(tables, function (this: DaemonQuery) {
        queries.push(this);
        return Promise.reject(new Error("only the query is wanted"));
      }),
  };
  await expect(testSearch(reader as unknown as SearchDaemon, 0, "")).rejects.toThrow(
    "only the query is wanted",
  );
  return queries[0]!;
}

const LISTED = [
  ...new Set(
    Object.values(searchWords).flatMap(({ values = {} }) =>
      Object.entries(values).flatMap(([value, { aliases = [] }]) => [value, ...aliases]),
    ),
  ),
];
// Numbers, stats, dates, colours, mana, marks and text each word reads in its own way.
const AWKWARD = [
  ...["x", "zzz", "0", "1", "6", "-1", "1.5", ".", "-.", "5.", "-.5", "1a", "0-1", "toux", "*"],
  ...["+1", "+x", "+a", "even", "odd", "pow", "mv", "pt", "2461449600", "2461449601", "9999999999"],
  ...["2021", "0000", "2021-13", "2021-02-30", "now", "lea", "w", "wu", "wc", "{w}", "{g/w}"],
  ...["{2/g}w", "ww", "{", "a,b", ",", "a-b", "a_b", "--", "\u2011\u2011", "—", "û", "Æ", "~", "%"],
  ...[
    "\\",
    "a\\",
    "\u0001",
    "11111111-2222-4333-8444-555555555555",
    "unstocked",
    "simplified chinese",
  ],
];
const FORMS = [
  (value: string) => value,
  (value: string) => `"${value}"`,
  (value: string) => `'${value}'`,
  (value: string) => `/${value}/`,
];

describe("a term marked searched", () => {
  let query: DaemonQuery;

  beforeAll(async () => {
    query = await daemonQuery();
  });

  // Each word by its name with every value, or one in 29 in a normal run, and in a full one by
  // its other spellings too. Then names alone, exact ones and those typed as name:.
  function eachTerm(visit: (term: Term, text: string) => void) {
    const read = (text: string) => {
      const found = readText(text);
      if (!("reading" in found)) throw new Error(`${text}: ${found.message}`);
      for (const term of found.reading.terms) visit(term, text);
    };
    const values = full ? [...AWKWARD, ...LISTED] : AWKWARD;
    let at = 0;
    const readEach = (word: string, typed: readonly string[]) => {
      for (const comparison of COMPARISONS) {
        for (const value of typed) {
          for (const form of FORMS) {
            if (full || at++ % 29 === 0) read(`${word}${comparison}${form(value)}`);
          }
        }
      }
    };
    for (const [word, { aliases = [] }] of [...Object.entries(searchWords), ["zzz", {}] as const]) {
      readEach(word, values);
      if (full) for (const alias of aliases) readEach(alias, AWKWARD);
    }
    for (const before of ["", "!", "-!", "name:", "name=", "name>"]) {
      for (const value of AWKWARD) for (const form of FORMS) read(before + form(value));
    }
  }

  // Display options leave the search before a condition is built, but for one read as a name.
  const isBuilt = (term: Term) =>
    term.treatment.kind === "searched" &&
    (!isDisplayOption(term.word) || readsComparisonAsName(term));

  it(
    "builds a condition in both engines, and shares a daemon leaf only with a term that builds the same",
    LONG,
    () => {
      const checked = new Checked();
      const context = { hiddenTags: [] };
      let exact = 0;
      eachTerm((typed, text) => {
        if (!isBuilt(typed)) return;
        if (typed.exact) exact++;
        try {
          termCondition(typed, "printing", context);
          termCondition(typed, "pair", context);
          const term = asNameWord(typed) ?? typed;
          const shared = query.leaves[query.leaf(term)];
          const copy = readsNoNumber(term) ? undefined : copyWordOf(term);
          const own = {
            p: query.printingOp(term),
            ...(copy && { q: query.copyPairSide(term, copy) }),
          };
          checked.that(JSON.stringify(shared) === JSON.stringify(own), `${text}: ${termKey(term)}`);
        } catch (error) {
          checked.that(false, `${text}: ${String(error)}`);
        }
      });
      expect(checked.broken).toEqual([]);
      expect(checked.count).toBeGreaterThan(full ? 500_000 : 2_000);
      expect(exact).toBeGreaterThan(300);
    },
  );

  // eur: and tix: are ignored whole, for lack of prices, whatever their value.
  it("is read as a name everywhere or nowhere, and is searched if it is one", LONG, () => {
    const checked = new Checked();
    eachTerm((term, text) => {
      const isName = readsComparisonAsName(term);
      const findsNothing =
        readsNoNumber(term) && term.comparison !== ":" && term.comparison !== "=";
      const { kind } = term.treatment;
      const kept = withoutDisplayOptions(term) !== null;
      checked.that(
        isName === (asNameWord(term) !== undefined) &&
          (!isName || asNameWord(asNameWord(term)!) === undefined) &&
          (!isName || kind === "searched") &&
          (!findsNothing || kind === "searched" || Boolean(searchWords[term.word]?.noData)) &&
          (!isName || kept),
        `${text}: ${term.word}${term.comparison}${term.value} ${kind}`,
      );
    });
    expect(checked.broken).toEqual([]);
  });
});

describe("the text a search is read from", () => {
  // Any character between any two, in quotes, where the reader gives the text back whole. The
  // reader changes a character by looking at those beside it alone, so this covers any text.
  it("keeps every character in its place, but for a lone U+2011, read as a hyphen", () => {
    const HYPHEN = /[-\u2011]/;
    const checked = new Checked();
    const beside = ["-", "\u2011", "x"];
    for (const char of CHARACTERS) {
      if (/["“”]/.test(char)) continue;
      for (const before of beside) {
        for (const after of beside) {
          const typed = before + char + after;
          const [term] = readSyntax(`"${typed}"`).terms;
          const read = term?.value ?? "";
          const expected = [0, 1, 2].map((i) =>
            typed[i] === "\u2011" &&
            !HYPHEN.test(typed[i - 1] ?? "") &&
            !HYPHEN.test(typed[i + 1] ?? "")
              ? "-"
              : typed[i],
          );
          checked.that(read === expected.join(""), JSON.stringify(typed));
        }
      }
    }
    expect(checked.broken).toEqual([]);
    expect(checked.count).toBe((CHARACTERS.length - 3) * 9);
  });

  it("refuses NUL, which keeps apart the fields of a daemon leaf's key, and no other character", () => {
    const refused = CHARACTERS.filter((char) => !readSearch(char).ok);
    expect(refused).toEqual(["\0"]);
  });
});

describe("a number", () => {
  const NUMBER_TEXT = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

  // Every string of up to 4 characters below, or 6 with LCB_PROOFS=full.
  it("is cut from a value once, as a number the engines can read", LONG, () => {
    const checked = new Checked();
    eachText([..."019.-+*xtoupe"], full ? 6 : 4, (value) => {
      const leading = leadingValue(value);
      const read = readNumberValue(value);
      const cutsOnce =
        leading === undefined ||
        (leading !== "" &&
          value.startsWith(leading) &&
          readNumberValue(leading).ok &&
          leadingValue(leading) === leading &&
          !PLUS_SIGNED.test(value));
      const isWhole = !read.ok || leading === value;
      const isNumber =
        !read.ok || read.value.kind === "stat" || NUMBER_TEXT.test(read.value.number);
      checked.that(cutsOnce && isWhole && isNumber, value);
    });
    expect(checked.broken).toEqual([]);
    expect(checked.count).toBe(full ? 5_229_042 : 30_940);
  });

  it("names a stat in ASCII letters alone, wherever another character stands", () => {
    const spellings = "pow power tou toughness pt powtou loy loyalty mv manavalue cmc".split(" ");
    const checked = new Checked();
    for (const spelling of spellings) {
      for (let at = 0; at < spelling.length; at++) {
        for (const char of CHARACTERS) {
          const value = spelling.slice(0, at) + char + spelling.slice(at + 1);
          if (!readNumberValue(value).ok) continue;
          checked.that(leadingValue(value) === value && /^[a-z]+$/i.test(value), value);
        }
      }
    }
    expect(checked.broken).toEqual([]);
  });

  it("is out of range exactly past 2,461,449,600 either side of 0", () => {
    const checked = new Checked();
    const PLACES = 6;
    const wholes = ["", "0", "7", "2461449599", "2461449600", "2461449601", "02461449600"];
    const more = [
      "24614496000",
      "99999999999999999999",
      "00000000000000000000",
      "9007199254740993",
    ];
    const fractions = ["", ".", ".0", ".000000", ".000001", ".1", ".10", ".9", ".999999"];
    for (const sign of ["", "-"]) {
      for (const whole of [...wholes, ...more]) {
        for (const fraction of fractions) {
          const value = `${sign}${whole}${fraction}`;
          const digits = fraction.slice(1).padEnd(PLACES, "0");
          const scaled = BigInt(`${whole || "0"}${digits}`);
          checked.that(isOutOfRange(value) === scaled > 2_461_449_600_000_000n, value);
        }
      }
    }
    expect(checked.broken).toEqual([]);
  });
});

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const daysIn = (year: number, month: number) =>
  month === 2 ? (isLeap(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
const two = (n: number) => String(n).padStart(2, "0");
const iso = (year: number, month: number, day: number) =>
  `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;

describe("a date", () => {
  const years = full
    ? Array.from({ length: 10_000 }, (_, year) => year)
    : [0, 1, 4, 99, 100, 400, 1900, 1993, 1999, 2000, 2023, 2024, 2026, 2100, 9999];

  // A day past its month's end is a day of the next month. No month before a December is
  // that short, so none leaves the year.
  function expected(year: number, month?: number, day?: number) {
    if (month === undefined) return { first: iso(year, 1, 1), last: iso(year, 12, 31) };
    if (month < 1 || month > 12) return "invalid";
    const length = daysIn(year, month);
    if (day === undefined) return { first: iso(year, month, 1), last: iso(year, month, length) };
    if (day < 1 || day > 31) return "invalid";
    const date = day > length ? iso(year, month + 1, day - length) : iso(year, month, day);
    return { first: date, last: date };
  }

  it("is its first and last day, for every year, month and day", LONG, () => {
    const checked = new Checked();
    const check = (text: string, year: number, month?: number, day?: number) => {
      const read = readDate(text);
      const want = expected(year, month, day);
      const same =
        typeof read === "object" && typeof want === "object"
          ? read.first === want.first && read.last === want.last
          : read === want;
      checked.that(same, text);
    };
    for (const year of years) {
      const yyyy = String(year).padStart(4, "0");
      check(yyyy, year);
      for (let month = 0; month <= 99; month = month === 13 ? 99 : month + 1) {
        check(`${yyyy}-${two(month)}`, year, month);
        for (let day = 0; day <= 99; day = day === 32 ? 99 : day + 1) {
          check(iso(year, month, day), year, month, day);
        }
      }
    }
    expect(checked.broken).toEqual([]);
    expect(checked.count).toBe(years.length * (1 + 15 + 15 * 34));
  });

  it("counts one more than the day before it", LONG, () => {
    const checked = new Checked();
    let before = dayOfIso("0000-01-01") - 1;
    let last = years[0]!;
    for (const year of years) {
      if (year > last + 1) before = dayOfIso(iso(year, 1, 1)) - 1;
      last = year;
      for (let month = 1; month <= 12; month++) {
        for (let day = 1; day <= daysIn(year, month); day++) {
          const count = dayOfIso(iso(year, month, day));
          checked.that(count === before + 1, iso(year, month, day));
          before = count;
        }
      }
    }
    expect(checked.broken).toEqual([]);
    expect(dayOfIso("1970-01-01")).toBe(0);
    expect(dayOfIso("0000-01-01")).toBe(-719_528);
    if (full) expect(checked.count).toBe(3_652_425);
  });
});

describe("a listed word or value", () => {
  // The spelling with one of the marks at each place.
  const marked = (spelling: string, marks: readonly string[]) =>
    marks.flatMap((mark) =>
      Array.from(
        { length: spelling.length + 1 },
        (_, at) => spelling.slice(0, at) + mark + spelling.slice(at),
      ),
    );

  it("is named by each spelling, and by one with marks only where the word drops them", () => {
    const checked = new Checked();
    for (const [word, spec] of Object.entries(searchWords)) {
      for (const spelling of [word, ...(spec.aliases ?? [])]) {
        checked.that(resolveSearchWord(spelling.toUpperCase())?.word === word, spelling);
        for (const typed of marked(spelling, ["-", "_", "\u2011"])) {
          const named = resolveSearchWord(typed)?.word;
          checked.that(named === (spec.dropsFromName ? word : undefined), typed);
        }
      }
    }
    expect(checked.broken).toEqual([]);
  });

  it("is one value for each spelling, capitals and dropped marks included", () => {
    const checked = new Checked();
    for (const [word, { values = {}, dropsFromValue }] of Object.entries(searchWords)) {
      const marks = [" ", "_", "-", "\u2011", ".", "–", "'", "“", "!", "\u200b"].filter(
        (mark) => dropsFromValue && mark.replace(dropsFromValue, "") === "",
      );
      for (const [value, { aliases = [] }] of Object.entries(values)) {
        checked.that(canonicalValue(word, value) === value, `${word}:${value}`);
        for (const spelling of [value, ...aliases]) {
          for (const typed of [spelling, spelling.toUpperCase(), ...marked(spelling, marks)]) {
            checked.that(canonicalValue(word, typed) === value, `${word}:${typed}`);
          }
        }
      }
    }
    expect(checked.broken).toEqual([]);
  });

  it("is one language for each spelling, and one set for each nickname, whatever mark it drops", () => {
    // The table is the module's own, so its spellings are read from the source.
    const source = readFileSync("src/lib/search/languages.ts", "utf8");
    const table = [...source.matchAll(/^ {2}(\w+): \[(.*)\],$/gm)];
    const languages = table.flatMap(([, code, list]) =>
      [code!, ...[...list!.matchAll(/"(\w+)"/g)].map(([, spelling]) => spelling!)].map(
        (spelling) => ({ code, spelling }),
      ),
    );
    const typed = (spelling: string, marks: readonly string[]) =>
      [spelling, ...marked(spelling, marks)].flatMap((each) => [each, each.toUpperCase()]);
    expect(
      languages.filter(({ code, spelling }) =>
        typed(spelling, [" ", "\u200b", "_", "-", "\u2011"]).some((each) => {
          const read = readLanguage(each);
          return !read.ok || read.value !== code;
        }),
      ),
    ).toEqual([]);
    expect(new Set(languages.map(({ code }) => code)).size).toBe(20);
    const nicknames = Object.entries(SET_NICKNAMES).flatMap(([code, names]) =>
      names.map((name) => ({ code, name })),
    );
    expect(
      nicknames.filter(({ code, name }) =>
        typed(name, [" ", "\u200b", "_", "-", "\u2011", ".", "'"]).some(
          (each) => setNicknameOf(each) !== code || squashed(each) !== name,
        ),
      ),
    ).toEqual([]);
  });
});

describe("an in: value", () => {
  // in: reads a language before a set, and refuses it for lack of data. Its languages are the
  // list in words.ts, shorter than the one lang: reads. The sets are a sample: the rest
  // depends on Scryfall's set list.
  it("that names a game, set type, rarity, set nickname or test set is no language", () => {
    const places = ["game", "st", "r"].flatMap((word) =>
      Object.entries(searchWords[word]!.values!).flatMap(([value, { aliases = [] }]) => [
        value,
        ...aliases,
      ]),
    );
    const sets = suggestSetLines.map((line) => JSON.parse(line) as { code: string; name: string });
    const named = [
      ...places,
      ...Object.values(SET_NICKNAMES).flat(),
      ...sets.flatMap(({ code, name }) => [code, name, name.replace(/[ &',./:-]/g, "")]),
    ];
    const refused = named.filter((value) => {
      const reading = readSearch(`in:"${value}"`);
      return !reading.ok || reading.terms.some(({ treatment }) => treatment.kind !== "searched");
    });
    expect(refused).toEqual([]);
    expect(sets.length).toBeGreaterThan(100);
  });
});

describe("a card symbol", () => {
  const symbols = fixtureSymbolList.data as { symbol: string; represents_mana: boolean }[];
  const lettered = symbols
    .filter(({ symbol, represents_mana: mana }) => mana && !/^\{\d+\}$/.test(symbol))
    .map(({ symbol }) => symbol);
  const ordersOf = (parts: string[]): string[][] =>
    parts.length < 2
      ? [parts]
      : parts.flatMap((part, i) => ordersOf(parts.toSpliced(i, 1)).map((rest) => [part, ...rest]));

  // Scryfall's whole symbol list of Oct 29, 2026.
  it("that stands for mana is read by m:, as one symbol whatever the order of its parts", () => {
    const readAs = new Map<string, string>();
    for (const symbol of lettered) {
      for (const parts of ordersOf(symbol.slice(1, -1).split("/"))) {
        const typed = `{${parts.join("/")}}`;
        const read = readManaCost(typed);
        expect(read.ok && Object.entries(read.value.symbols), typed).toEqual([[symbol, 1]]);
        expect(readAs.get(typed) ?? symbol, typed).toBe(symbol);
        readAs.set(typed, symbol);
      }
    }
    expect(lettered).toHaveLength(52);
    const others = symbols.filter(({ represents_mana: mana }) => !mana);
    expect(others.filter(({ symbol }) => readManaCost(symbol).ok)).toEqual([]);
  });

  it("read by devotion: is one or two colours, at least once", LONG, () => {
    const checked = new Checked();
    let read = 0;
    const visit = (value: string) => {
      const devotion = readDevotion(value);
      if (!devotion.ok) return;
      read++;
      const { colours, count } = devotion.value;
      const isColours = colours.every((colour) => /^[WUBRG]$/.test(colour));
      const distinct = new Set(colours).size === colours.length;
      checked.that(
        isColours && distinct && colours.length >= 1 && colours.length <= 2 && count >= 1,
        value,
      );
    };
    const every = symbols.map(({ symbol }) => symbol);
    eachText([...every, ..."WUBRGCSXYZLHP2/{}\n "], full ? 3 : 2, visit);
    eachText([..."WUBRGCP2/{} "], full ? 6 : 3, visit);
    expect(checked.broken).toEqual([]);
    expect(read).toBeGreaterThan(40);
  });
});

describe("display options", () => {
  const TOKENS = [
    ...["order:name ", "order:cmc ", "sort:usd ", "order:zzz ", "order>x ", "direction:desc "],
    ...[
      "unique:art ",
      "++ ",
      "@@ ",
      "prefer:oldest ",
      "include:extras ",
      "a ",
      "or ",
      "-",
      "(",
      ")",
    ],
  ];

  it("count once each, the last searched, and leave the filter", LONG, () => {
    const checked = new Checked();
    const isOption = (term: Term) => isDisplayOption(term.word) && !readsComparisonAsName(term);
    const holdsOption = (part: Part | null): boolean =>
      part !== null && (part.type === "group" ? part.parts.some(holdsOption) : isOption(part));
    eachText(TOKENS, full ? 5 : 3, (text) => {
      const read = readText(text);
      if (!("reading" in read)) throw new Error(read.message);
      const { reading, displayOptions } = read;
      const listed = reading.terms.filter(
        (term) =>
          isOption(term) &&
          term.word !== "include" &&
          (term.treatment.kind === "searched" || term.treatment.kind === "replaced"),
      );
      const holds = listed.every((term, i) => {
        const isLast = !listed.slice(i + 1).some(({ word }) => word === term.word);
        return (term.treatment.kind === "searched") === isLast;
      });
      const inOrder = listed.filter(({ word }) => word === "order").at(-1);
      const order = inOrder ? canonicalValue("order", inOrder.value) : "name";
      checked.that(
        holds &&
          displayOptions.order === order &&
          !holdsOption(withoutDisplayOptions(reading.root)),
        text,
      );
    });
    expect(checked.broken).toEqual([]);
    expect(checked.count).toBe(full ? 1_118_480 : 4_368);
  });

  it("each have an order, direction, pick or result in Postgres", () => {
    const built = (word: string) =>
      Object.entries(searchWords[word]!.values!).flatMap(([value, spec]) =>
        spec.built ? [value] : [],
      );
    for (const order of built("order")) {
      expect(["asc", "desc"]).toContain(defaultDirection(order));
      for (const direction of ["asc", "desc"] as const) {
        expect(() => resultOrder(order, direction), order).not.toThrow();
      }
    }
    for (const prefer of built("prefer")) {
      expect(() => representativeOrder(prefer), prefer).not.toThrow();
    }
    expect(Object.keys(RESULT_KEYS).toSorted()).toEqual(built("unique").toSorted());
    expect([built("order"), built("prefer"), built("unique")].map(({ length }) => length)).toEqual([
      14, 10, 3,
    ]);
  });
});
