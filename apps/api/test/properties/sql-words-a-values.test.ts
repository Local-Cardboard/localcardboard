import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import { fixtureTypeCatalogs } from "../scryfall-fixtures";
import { loadPrintings, loadSets, setIdOf, setListLines } from "../search-fixtures";
import { runs } from "./runs";
import {
  escapesRead,
  madeUp,
  marksRead,
  onDaemon,
  onPostgres,
  type Path,
} from "./sql-words-a-cards";

// How the text, set, number and date words read a typed value, against a second reading of
// the same rules written out here, on Postgres and on the search daemon alike.

const daemon = daemonTestGate("test/properties/sql-words-a-values.test.ts");

interface MadeUpFace {
  text: string;
  flavor?: string;
  types: string;
  pow?: string;
  tou?: string;
  loy?: string;
}

interface MadeUpValues {
  faces: MadeUpFace[];
  mv: number;
  number: string;
  watermark?: string;
  set: string;
  released: string;
}

const pieces = fc.constantFrom(
  ...["Aether", "aether", "ae", "draw a card", "deals", "n", "d", "b", " ", " ", "3", "75"],
  ...["-", "--", "--", "—", " — ", "'", "'s", '"', ".", ",", "%", "_", "\\", "/", "\n", "😀", "é"],
);
const text = fc.string({ unit: pieces, maxLength: 7 });
const TYPES = [
  "Aetherborn",
  "Creature",
  "Legendary",
  "Artifact",
  "Praetor",
  "Wizard",
  "Power-Plant",
];
const typeLine = fc
  .tuple(fc.subarray(TYPES, { minLength: 1, maxLength: 3 }), fc.subarray(TYPES, { maxLength: 2 }))
  .map(([left, right]) => [left.join(" "), right.join(" ")].filter(Boolean).join(" — "));
const stat = fc.option(fc.constantFrom("0", "1", "2", "1.5", "-1", "3"), { nil: undefined });

const face = fc.record(
  { text, flavor: text, types: typeLine, pow: stat, tou: stat, loy: stat },
  { requiredKeys: ["text", "types"] },
);
const SETS = [
  { code: "usg", name: "Urza's Saga", nickname: "saga" },
  { code: "uds", name: "Urza's Destiny", nickname: "destiny" },
  { code: "cm1", name: "Commander's Arsenal" },
  { code: "zen", name: "Zendikar" },
];
const WATERMARKS = ["maestros", "Maestros", "izzet", "aetherae", "mastros"];
const MONTHS = ["01-01", "02-28", "02-29", "03-01", "07-16", "12-31"];

const printing: fc.Arbitrary<MadeUpValues> = fc.record({
  faces: fc.array(face, { minLength: 1, maxLength: 2 }),
  mv: fc.constantFrom(0, 1, 2, 3, 1.5),
  number: fc.string({
    unit: fc.constantFrom("7", "5", "1", "a", "S", "★", "†", "-", "\\", "Φ"),
    minLength: 1,
    maxLength: 4,
  }),
  watermark: fc.option(fc.constantFrom(...WATERMARKS), { nil: undefined }),
  set: fc.constantFrom(...SETS.map(({ code }) => code)),
  released: fc
    .tuple(fc.constantFrom(1993, 1994, 2009, 2010, 2020, 2021, 2024), fc.constantFrom(...MONTHS))
    .map(([year, day]) => (day === "02-29" && year % 4 !== 0 ? `${year}-02-28` : `${year}-${day}`)),
});

const only = (changes: Partial<MadeUpFace>, card: Partial<MadeUpValues> = {}): MadeUpValues => ({
  faces: [{ text: "", types: "Artifact", ...changes }],
  ...{ mv: 1, number: "1", set: "zen", released: "2010-07-16", ...card },
});
// The printings behind the fixes, then others made up from one seed, so a failure's own
// seed is enough to repeat it.
const CARDS: MadeUpValues[] = [
  only({ text: "Draw a card.", flavor: "/\\/\\r3" }, { number: "75★" }),
  only({ text: "Aether - 1", types: "Creature — Aetherborn", flavor: "Aether" }),
  only({ text: "a -- b", flavor: "a - b — c" }, { watermark: "maestros", set: "usg" }),
  only({ text: "" }, { number: "7i", watermark: "izzet" }),
  {
    ...only({ pow: "1", tou: "1", types: "Creature" }, { set: "uds" }),
    faces: [
      { text: "", types: "Creature", pow: "1", tou: "1" },
      { text: "", types: "Creature", pow: "2", tou: "2" },
    ],
  },
  ...fc.sample(printing, { seed: 717, numRuns: 80 }),
];

const objects = CARDS.map(({ faces, mv, number, watermark, set, released }, n) => {
  const fields = faces.map((side) => ({
    type_line: side.types,
    oracle_text: side.text,
    flavor_text: side.flavor,
    power: side.pow,
    toughness: side.tou,
    loyalty: side.loy,
  }));
  return madeUp(n, {
    name: `Card ${n}`,
    ...{ cmc: mv, collector_number: number, watermark, released_at: released },
    ...{ set, set_id: setIdOf(set) },
    ...(faces.length === 1
      ? fields[0]
      : {
          type_line: faces.map(({ types }) => types).join(" // "),
          card_faces: fields.map((side, i) => ({ name: `Face ${i}`, ...side })),
        }),
  });
});
const setLines = [
  ...setListLines.filter((line) => !SETS.some(({ code }) => JSON.parse(line).code === code)),
  ...SETS.map(({ code, name }) =>
    JSON.stringify({
      ...JSON.parse(setListLines[0]!),
      ...{ id: setIdOf(code), code, name, block_code: null, parent_set_code: null },
    }),
  ),
];

let database: TestDatabase;
let running: RunningDaemon;
let paths: [string, Path][];

beforeAll(async () => {
  if (daemon.skip) return;
  const binary = daemon.requireBinary();
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadSets(database, setLines);
  await loadPrintings(
    database,
    objects.map((object) => JSON.stringify(object)),
  );
  running = await startSearchDaemon(binary, "lcb-properties-values-");
  await verified(database, running.checkedGeneration());
  vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
  vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  paths = [
    ["Postgres", onPostgres(database)],
    ["the search daemon", onDaemon(database)],
  ];
});

afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    await running?.stop();
  } finally {
    await closeDaemonDatabase(database);
  }
});

// The search finds the printings this is true of and its negation every other one, on both
// paths, with no warning.
async function expectSplit(searched: string, matches: (card: MadeUpValues) => boolean) {
  for (const [path, find] of paths) {
    for (const typed of [searched, `-${searched}`]) {
      const { found, warnings } = await find(typed);
      const named = (missed: boolean) =>
        CARDS.flatMap((card, n) => {
          const wanted = matches(card) === (typed === searched);
          return wanted === missed && found.includes(n) !== missed
            ? [`${n}: ${JSON.stringify(card)}`]
            : [];
        });
      expect({ path, typed, warnings, missed: named(true), extra: named(false) }).toEqual({
        ...{ path, typed, warnings: [], missed: [], extra: [] },
      });
    }
  }
}

const oneSpace = (typed: string) => typed.replace(/\s+/g, " ");
const textRead = (typed: string) => {
  const read = escapesRead(aeRead(marksRead(typed)));
  return read === undefined ? undefined : oneSpace(read).toLowerCase();
};
const aeRead = (typed: string) => typed.replaceAll("Æ", "AE").replaceAll("æ", "ae");

// A plain character typed in quotes or not: no quote mark that would end the value.
const canQuote = (typed: string) => !/["“”]/.test(typed);
const canStandPlain = (typed: string) => !/[\s()]|^["“”'‘’/]|^$/.test(typed);
const written = (typed: string) =>
  canQuote(typed) ? `"${typed}"` : canStandPlain(typed) ? typed : undefined;

// A piece of a printed text typed again: capitals, other forms of its marks, æ for ae, and
// backslashes, some of them at its end.
const pieceTyped = (texts: readonly string[]) =>
  fc
    .tuple(fc.constantFrom(...texts), fc.nat(), fc.integer({ min: 1, max: 12 }))
    .chain(([whole, from, length]) => {
      const characters = [...whole];
      const start = from % characters.length;
      const cut = characters.slice(start, start + length).join("");
      const units = cut.match(/ae|[^]/giu)!;
      return fc
        .tuple(
          ...units.map((unit) => {
            const forms = { "-": ["\u2011", "--"], "—": ["–", "--", "-"], "'": ["’", "‘"] }[unit];
            const same = /^ae$/i.test(unit) ? ["æ", "Æ"] : [unit.toUpperCase()];
            return fc.oneof(
              { weight: 6, arbitrary: fc.constant(unit) },
              { weight: 3, arbitrary: fc.constantFrom(...(forms ?? same)) },
              { weight: 1, arbitrary: fc.constant(`\\${unit}`) },
            );
          }),
          fc.oneof(
            { weight: 9, arbitrary: fc.constant("") },
            fc.constantFrom("\\", "\\\\", "\\\\\\"),
          ),
        )
        .map((typed) => typed.join(""));
    });

describe.skipIf(daemon.skip)("a text word's value", () => {
  const TEXTS = CARDS.flatMap(({ faces }) => faces.flatMap((side) => [side.text, side.flavor]));
  const printedTexts = [...new Set(TEXTS)].filter((whole) => whole !== undefined && whole !== "");

  it("matches inside one face's text, its marks and backslashes read and æ as ae", async () => {
    const word = fc.constantFrom("o", "fo", "ft");
    // ~ in a value is the card's own name, and none of these texts holds one.
    const value = pieceTyped(printedTexts as string[]).filter(
      (typed) => written(typed) !== undefined,
    );
    await fc.assert(
      fc.asyncProperty(word, value, (typedWord, typed) => {
        const wanted = textRead(typed);
        return expectSplit(`${typedWord}:${written(typed)}`, ({ faces }) =>
          faces.some(
            (side) =>
              wanted !== undefined &&
              (typedWord === "ft" ? side.flavor : side.text)?.toLowerCase().includes(wanted),
          ),
        );
      }),
      {
        ...runs(40),
        // A backslash that makes a letter plain and one with nothing after it (LOC-37), a
        // non-breaking hyphen beside a hyphen (LOC-27) and æ (LOC-86).
        examples: [
          ["o", "dr\\aw a card"],
          ["ft", "/\\"],
          ["ft", "/\\\\r3"],
          ["o", "-\u2011"],
          ["fo", "\u2011-"],
          ["ft", "æther"],
        ],
      },
    );
  });

  it("matches a type line, a type Scryfall knows whole, its backslashes read and æ as ae", async () => {
    const known = new Set(
      Object.values(fixtureTypeCatalogs).flatMap(({ data }) =>
        data.map((type) => type.toLowerCase()),
      ),
    );
    const lines = objects.map((object) => object.type_line as string);
    const value = fc
      .oneof(pieceTyped(lines), pieceTyped(TYPES))
      .filter((typed) => written(typed) !== undefined);
    await fc.assert(
      fc.asyncProperty(value, (typed) => {
        const wanted = textRead(typed);
        const type = wanted?.trim() ?? "";
        return expectSplit(`t:${written(typed)}`, ({ faces }) => {
          const line = faces.map(({ types }) => types.toLowerCase()).join(" // ");
          if (wanted === undefined) return false;
          return known.has(type) ? ` ${line} `.includes(` ${type} `) : line.includes(wanted);
        });
      }),
      // æ (LOC-86) and a backslash (LOC-37).
      { ...runs(40), examples: [["ætherborn"], ["Ætherb"], ["a\\etherborn"], ["creature\\"]] },
    );
  });

  it("reads æ as ae in a pattern", async () => {
    const pattern = fc.constantFrom(
      ...["AE", "AEther", "(AE)", "^AE", "AE.", "x|AE", "[dAE]", "a?AEt", "AE+", "AE{1}"],
    );
    const form = fc.constantFrom(["æ", "ae"], ["Æ", "AE"], ["Æ", "ae"]);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("t", "o", "fo", "ft"), pattern, form, async (...given) => {
        const [word, shape, [ligature, letters]] = given;
        for (const [, find] of paths) {
          const plain = await find(`${word}:/${shape.replaceAll("AE", letters!)}/`);
          expect(plain.found.length).toBeGreaterThan(0);
          expect(await find(`${word}:/${shape.replaceAll("AE", ligature!)}/`)).toEqual(plain);
        }
      }),
      { ...runs(30), examples: [["o", "AEther", ["æ", "ae"]]] },
    );
  });
});

describe.skipIf(daemon.skip)("cn: with a value in quotes", () => {
  it("finds that whole collector number, its backslashes read", async () => {
    const numbers = CARDS.map(({ number }) => number);
    const typedNumber = fc
      .constantFrom(...numbers)
      .chain((number) =>
        fc
          .tuple(
            ...[...number].map((mark) => fc.constantFrom(mark, `\\${mark}`, mark.toUpperCase())),
            fc.oneof({ weight: 6, arbitrary: fc.constant("") }, fc.constantFrom("\\", "\\\\", "a")),
          )
          .map((marks) => marks.join("")),
      );
    await fc.assert(
      fc.asyncProperty(typedNumber, (typed) => {
        const wanted = escapesRead(typed)?.replaceAll("İ", "i").toLowerCase();
        return expectSplit(`cn:"${typed}"`, ({ number }) => number.toLowerCase() === wanted);
      }),
      { ...runs(40), examples: [["75\\★"], ["75★\\"], ["7İ"]] },
    );
  });
});

describe.skipIf(daemon.skip)("wm:", () => {
  it("finds a whole watermark with æ in place of any ae, in any capitals", async () => {
    const spelled = new Set(WATERMARKS.flatMap((mark) => [mark, mark.toUpperCase()]));
    for (const plain of [...spelled]) {
      const parts = plain.split(/ae/i);
      for (const ligature of ["æ", "Æ"]) {
        spelled.add(parts.join(ligature));
        spelled.add([parts.slice(0, 2).join(ligature), ...parts.slice(2)].join("ae"));
      }
    }
    for (const near of ["mæstro", "mœstros", "æstros", "İzzet"]) spelled.add(near);
    for (const typed of spelled) {
      const wanted = aeRead(typed).replaceAll("İ", "i").toLowerCase();
      await expectSplit(`wm:${typed}`, ({ watermark }) => watermark?.toLowerCase() === wanted);
    }
  });
});

describe.skipIf(daemon.skip)("a set's name or nickname", () => {
  it("finds the same printings with curly quote marks as with straight ones", async () => {
    const spellings = SETS.flatMap(({ code, name, nickname }) =>
      [name.replaceAll("'", ""), name.replace(/[' ]/g, ""), ...(nickname ? [nickname] : [])].map(
        (value) => ({ code, value }),
      ),
    );
    const word = fc.constantFrom("s", "e", "set", "b", "block", "g", "group", "in");
    const places = fc.array(fc.tuple(fc.nat(), fc.constantFrom("‘", "’", "“", "”")), {
      minLength: 1,
      maxLength: 3,
    });
    await fc.assert(
      fc.asyncProperty(word, fc.constantFrom(...spellings), places, async (...given) => {
        const [typedWord, { code, value }, marks] = given;
        let curly = value;
        for (const [at, mark] of marks) {
          const place = at % (curly.length + 1);
          curly = curly.slice(0, place) + mark + curly.slice(place);
        }
        const [single, double] = [/[‘’]/.test(curly), /[“”]/.test(curly)];
        // Each kind of mark would end a value typed in quotes of its kind.
        fc.pre(!(single && double) && !/^["'“”‘’]/.test(curly));
        const quote = single ? '"' : "'";
        const straight = curly.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
        for (const [path, find] of paths) {
          const answers = [];
          for (const typed of [curly, straight]) {
            const answer = await find(`${typedWord}:${quote}${typed}${quote}`);
            answers.push({ ...answer, warnings: answer.warnings.length });
          }
          expect({ path, ...answers[0] }).toEqual({ path, ...answers[1] });
          // A set's name and nickname drop an apostrophe anywhere (#167).
          if (single) {
            expect({ path, ...answers[0] }).toEqual({
              ...{ path, warnings: 0 },
              found: CARDS.flatMap((card, n) => (card.set === code ? [n] : [])),
            });
          }
        }
      }),
      {
        ...runs(35),
        examples: [
          ["b", spellings[0]!, [[4, "’"]]],
          ["s", spellings[0]!, [[4, "’"]]],
        ],
      },
    );
  });
});

const COMPARISONS = [":", "=", "!=", "<", "<=", ">", ">="] as const;
const meets = (order: number, comparison: string) =>
  ({
    ...{ ":": order === 0, "=": order === 0, "!=": order !== 0 },
    ...{ "<": order < 0, "<=": order <= 0, ">": order > 0, ">=": order >= 0 },
  })[comparison]!;

describe.skipIf(daemon.skip)("year:", () => {
  it("compares the release year with any number exactly", async () => {
    const whole = fc.oneof(
      { weight: 4, arbitrary: fc.constantFrom("1993", "1994", "2009", "2010", "2020", "2021") },
      fc.constantFrom("0", "1", "02010", "2461449599", ""),
    );
    const fraction = fc.oneof(
      { weight: 2, arbitrary: fc.constant("") },
      fc.constantFrom(".5", ".0", ".", `.${"0".repeat(29)}1`, `.${"9".repeat(30)}`),
    );
    const number = fc
      .tuple(fc.constantFrom("", "", "-"), whole, fraction)
      .filter(([, digits, rest]) => digits !== "" || /\d/.test(rest))
      .map((parts) => parts.join(""));
    // The number times 10^30, a whole one.
    const exactly = (typed: string) => {
      const [digits, rest = ""] = typed.replace("-", "").split(".");
      const size = BigInt((digits || "0") + rest.padEnd(30, "0"));
      return typed.startsWith("-") ? -size : size;
    };
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...COMPARISONS), number, (comparison, typed) => {
        const wanted = exactly(typed);
        return expectSplit(`year${comparison}${typed}`, ({ released }) => {
          const year = exactly(released.slice(0, 4));
          return meets(year < wanted ? -1 : year > wanted ? 1 : 0, comparison);
        });
      }),
      {
        ...runs(35),
        // LOC-25.
        examples: [
          [">", "2020.5"],
          ["<", "2020.5"],
          [">", "-1"],
        ],
      },
    );
  });
});

describe.skipIf(daemon.skip)("date:", () => {
  it("compares the release date with any day, month or year from 0000 on", async () => {
    const two = (n: number) => String(n).padStart(2, "0");
    const year = fc.oneof(
      { weight: 2, arbitrary: fc.constant(0) },
      fc.constantFrom(1, 4, 100, 1992, 1993, 1994, 2009, 2010, 2020, 2021, 9999),
    );
    const month = fc.oneof(fc.constantFrom(1, 2, 7, 12), fc.integer({ min: 1, max: 12 }));
    const day = fc.oneof(fc.constantFrom(1, 28, 29, 30, 31), fc.integer({ min: 1, max: 31 }));
    const monthLength = (y: number, m: number) =>
      m === 2
        ? y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
          ? 29
          : 28
        : [4, 6, 9, 11].includes(m)
          ? 30
          : 31;
    const typedDate = fc.tuple(year, fc.option(month), fc.option(day)).map(([y, m, d]) => {
      const typedYear = String(y).padStart(4, "0");
      if (m === null)
        return { typed: typedYear, first: `${typedYear}-01-01`, last: `${typedYear}-12-31` };
      const typedMonth = `${typedYear}-${two(m)}`;
      const length = monthLength(y, m);
      if (d === null) {
        return { typed: typedMonth, first: `${typedMonth}-01`, last: `${typedMonth}-${length}` };
      }
      // A day past the month's end runs on into the next month.
      const only =
        d > length ? `${typedYear}-${two(m + 1)}-${two(d - length)}` : `${typedMonth}-${two(d)}`;
      return { typed: `${typedMonth}-${two(d)}`, first: only, last: only };
    });
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...COMPARISONS), typedDate, (comparison, period) => {
        const { typed, first, last } = period;
        // Days written year first compare as their text does.
        return expectSplit(`date${comparison}${typed}`, ({ released }) =>
          meets(released < first ? -1 : released > last ? 1 : 0, comparison),
        );
      }),
      {
        ...runs(35),
        // #550.
        examples: [
          [">", { typed: "0000", first: "0000-01-01", last: "0000-12-31" }],
          ["=", { typed: "0000-02-29", first: "0000-02-29", last: "0000-02-29" }],
        ],
      },
    );
  });
});

describe.skipIf(daemon.skip)("one stat against another", () => {
  // The values each stat word reads: any face's, but the front face's alone for the total.
  const values = ({ faces, mv }: MadeUpValues, word: string): number[] => {
    if (word === "mv") return [mv];
    if (word === "pt") {
      const { pow, tou } = faces[0]!;
      return pow === undefined || tou === undefined ? [] : [Number(pow) + Number(tou)];
    }
    return faces.flatMap((side) => {
      const value = side[word as "pow" | "tou" | "loy"];
      return value === undefined ? [] : [Number(value)];
    });
  };

  it("matches when any face's meets any other face's, every pair of stats and comparison", async () => {
    const STATS = ["pow", "tou", "loy", "pt", "mv"];
    for (const left of STATS) {
      for (const right of STATS.filter((stat) => stat !== left)) {
        for (const comparison of COMPARISONS) {
          await expectSplit(`${left}${comparison}${right}`, (card) =>
            values(card, left).some((a) =>
              values(card, right).some((b) => meets(a - b, comparison)),
            ),
          );
        }
      }
    }
  });
});
