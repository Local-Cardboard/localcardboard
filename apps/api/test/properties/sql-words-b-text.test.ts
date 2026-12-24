import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { replaceTypes } from "@/db/scryfall";
import type { TypeCatalogs } from "@/lib/scryfall/api";
import { hasRealPostgres } from "../db";
import { loadPrintings } from "../search-fixtures";
import { syntheticId } from "../scryfall-fixtures";
import { runs } from "./runs";
import {
  found,
  insertPrintings,
  oracleIdOf,
  onPostgres,
  printing,
  searchEngines,
  undone,
  type Fields,
  type Found,
} from "./sql-words-b";

interface Made {
  n: number;
  name: string;
  layout: string;
  type: string;
  // Each face's, or the card's own when it has one.
  rules: string[];
  flavour: (string | undefined)[];
  // Whether the card itself repeats its first face's flavour text that has one.
  ownFlavour?: boolean;
  keywords: string[];
}

const made = (n: number, changes: Partial<Made> = {}): Made => ({
  ...{ n, name: `Card ${n}`, layout: "normal", type: "Creature", rules: [""] },
  ...{ flavour: [undefined], keywords: [] },
  ...changes,
});

const ownFlavourOf = ({ ownFlavour, flavour }: Made) =>
  ownFlavour ? flavour.find((text) => text !== undefined) : undefined;

function stored(each: Made): Fields {
  const { n, name, layout, type, rules, flavour, keywords } = each;
  const faces = Math.max(rules.length, flavour.length);
  const changes = { oracle_id: oracleIdOf(n), name, layout, type_line: type, keywords };
  if (faces === 1) {
    return printing(n, { ...changes, oracle_text: rules[0], flavor_text: flavour[0] });
  }
  return printing(n, {
    ...{ ...changes, oracle_text: undefined, flavor_text: ownFlavourOf(each) },
    card_faces: Array.from({ length: faces }, (_, k) => ({
      ...{ name: `${name} ${k}`, type_line: type, colors: [] },
      ...{ oracle_text: rules[k] ?? "", flavor_text: flavour[k] },
    })),
  });
}

// The same every run, so one daemon answers for them all.
const drawn = <T>(arbitrary: fc.Arbitrary<T>, count: number) =>
  fc.sample(arbitrary, { numRuns: count, seed: 1 });

// Types that are parts of one another, of two words, and with marks a pattern reads.
const KNOWN_TYPES = [
  ...["Bat", "Battle", "Land", "Lander", "Mount", "Mountain", "Plant", "Power-Plant", "Lord"],
  ...["Time Lord", "Time", "Bolas", "Urza's", "Urza", "Urzan", "Rogue", "Cleric", "Wizard"],
  ...["Warrior", "Pirate", "C+t", "Cat", "Creature", "Artifact"],
];
const PLAIN_WORDS = [
  "Ct",
  "Combat",
  "Islander",
  "Bolas's",
  "Battlecat",
  "Timekeeper",
  "Mountaineer",
];
const typeLines = fc
  .tuple(
    fc.constantFrom("Creature", "Artifact", "Land", "Legendary Creature"),
    fc.array(fc.constantFrom(...KNOWN_TYPES, ...PLAIN_WORDS), { maxLength: 3 }),
  )
  .map(([first, rest]) =>
    rest.length > 0 ? [first, ...rest].join(" — ").replace(/ — (?=.* — )/g, " ") : first,
  );

// "~ is also a …" at the start of a line gives types. After a condition, it doesn't.
const givenTypes = fc
  .record({
    before: fc.constantFrom("", "", "", "Flying\n", "As long as you do, ", "Then "),
    self: fc.constantFrom("NAME", "This creature", "~"),
    article: fc.constantFrom("a", "an"),
    types: fc.array(fc.constantFrom(...KNOWN_TYPES), { minLength: 1, maxLength: 4 }),
    after: fc.constantFrom("", ".", "\n", ".\nTrample", "\nHaste", ". More is said"),
  })
  .map(({ before, self, article, types, after }) => {
    const last = types.length > 2 ? `, and ${types.at(-1)}` : ` and ${types.at(-1)}`;
    const list = types.length === 1 ? types[0]! : types.slice(0, -1).join(", ") + last;
    return `${before}${self} is also ${article} ${list}${after}`;
  });

const RULES = [
  ...["+1: Draw a card.", "−2: Destroy it.", "−12]: Take an extra turn", "It gets -1/-1."],
  ...["-X: End — then", "—a−b-c", "2-2−2", "a−", "−", "-", "non-Bat"],
];
const rulesTexts = fc.oneof(
  { weight: 3, arbitrary: givenTypes },
  { weight: 2, arbitrary: fc.constantFrom(...RULES) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(...[0, 1].map(() => fc.constantFrom(...RULES)))
      .map((all) => all.join("\n")),
  },
  {
    weight: 1,
    arbitrary: fc.string({
      unit: fc.constantFrom("-", "−", "—", "1", ":", "a", " "),
      maxLength: 6,
    }),
  },
);

const FLAVOUR = ["moon", "the moon\nrose", "Sun and moon", "sun", "dark sun", "a —b"];
const flavourTexts = fc.option(fc.constantFrom(...FLAVOUR), { nil: undefined, freq: 2 });
const FACED = ["transform", "reversible_card", "art_series", "double_faced_token", "split"];

const KEYWORDS = [
  ...["Flying", "First strike", "Peaceful Coexistence", "Deathtouch", "Double strike", "Haste"],
  ...["Megamorph", "Aether Rush", "Horsemanship", "Banding", "Bushido", "Oldest Skill"],
];

const texts = fc
  .record({
    faces: fc.constantFrom(1, 1, 2, 2, 3),
    layout: fc.constantFrom(...FACED),
    // One name for both faces, or each face's own.
    named: fc.constantFrom("Eaten Alive", "Alive // Eaten", "Tajuru Paragon"),
    type: typeLines,
    rules: fc.array(rulesTexts, { minLength: 3, maxLength: 3 }),
    flavour: fc.array(flavourTexts, { minLength: 3, maxLength: 3 }),
    ownFlavour: fc.boolean(),
    keywords: fc.uniqueArray(fc.constantFrom(...KEYWORDS), { maxLength: 3 }),
  })
  .map(({ faces, layout, named, rules, flavour, ownFlavour, type, keywords }): Partial<Made> => ({
    ...{ name: named, type, keywords, layout: faces === 1 ? "normal" : layout },
    rules: rules.slice(0, faces).map((text) => text.replaceAll("NAME", named)),
    ...{ flavour: flavour.slice(0, faces), ownFlavour },
  }));

const PRINTINGS: Made[] = [
  ...drawn(texts, 220).map((changes, k) => made(1 + k, changes)),
  ...KEYWORDS.map((keyword, k) => made(500 + k, { keywords: [keyword] })),
  made(600, {
    rules: ["Tajuru Paragon is also a Cleric, Rogue, Warrior, and Wizard."],
    name: "Tajuru Paragon",
  }),
];

const engines = searchEngines("test/properties/sql-words-b-text.test.ts", async (database) => {
  const set = { id: syntheticId(0x3_0000), code: "one", name: "Set One", set_type: "expansion" };
  const icon = "https://svgs.scryfall.io/sets/default.svg";
  const data = JSON.stringify({ ...set, digital: false, icon_svg_uri: icon });
  await database.db.execute(sql`INSERT INTO card_set (data) VALUES (${data}::text::jsonb)`);
  await insertPrintings(database.db, PRINTINGS.map(stored));
  await loadPrintings(database, []);
  const catalogs = { "creature-types": KNOWN_TYPES } as Partial<TypeCatalogs>;
  await replaceTypes(database.db, catalogs as TypeCatalogs);
});

const findsWhere = (test: (each: Made) => boolean): number[] =>
  PRINTINGS.filter(test).map(({ n }) => n);

describe("t: with a type Scryfall knows (#101, #102)", () => {
  const lowered = KNOWN_TYPES.map((type) => type.toLowerCase());
  const whole = (line: string, type: string) => ` ${line.toLowerCase()} `.includes(` ${type} `);
  // The types a card's text gives it: listed after "~ is also a" at the start of a line.
  const gives = ({ name, rules }: Made, type: string) =>
    rules
      .flatMap((text) => text.split("\n"))
      .some((line) => {
        const [, listed] =
          /^(?:~|this creature|(.*?)) is also an? (.*)$/i.exec(line)?.slice(1) ?? [];
        const self = /^(?:~|this creature) /i.test(line) || line.startsWith(`${name} is`);
        if (!self || listed === undefined) return false;
        const sentence = listed.split(".")[0]!.replaceAll(",", " ");
        return whole(sentence, type);
      });
  const has = (each: Made, type: string) => whole(each.type, type) || gives(each, type);
  // Scryfall's t:urza finds Urza's lands and an Urzan token too.
  const finds = (each: Made, type: string) =>
    (type === "urza" ? ["urza", "urza's", "urzan"] : [type]).some((one) => has(each, one));

  it("matches that whole type, in the type line or given by the text, and any other text inside the type line", async () => {
    const parts = fc
      .tuple(
        fc.constantFrom(...PRINTINGS.map(({ type }) => type)),
        fc.nat(),
        fc.integer({ min: 1, max: 9 }),
      )
      .map(([line, at, length]) => line.slice(at % line.length).slice(0, length))
      .filter((part) => part.trim() !== "");
    const typed = fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom(...KNOWN_TYPES) },
      { weight: 1, arbitrary: parts },
      { weight: 1, arbitrary: fc.constantFrom("ba", "tle", "plan", "time  lord", " bat ", "lan") },
    );
    const searches = fc.array(
      fc.record({ value: typed, capitals: fc.boolean(), minus: fc.constantFrom("", "-") }),
      { minLength: 12, maxLength: 12 },
    );
    let given = 0;
    await fc.assert(
      fc.asyncProperty(searches, async (batch) => {
        await engines.expectFound(
          batch.map(({ value, capitals, minus }): [string, Found] => {
            const type = value.replace(/\s+/g, " ").trim().toLowerCase();
            const known = lowered.includes(type);
            const inside = value.replace(/\s+/g, " ").toLowerCase();
            const matches = (each: Made) =>
              known ? finds(each, type) : each.type.toLowerCase().includes(inside);
            if (known && PRINTINGS.some((each) => gives(each, type) && !whole(each.type, type))) {
              given += 1;
            }
            const text = capitals ? value.toUpperCase() : value;
            return [
              `${minus}t:"${text}"`,
              found(findsWhere((each) => matches(each) !== (minus === "-"))),
            ];
          }),
        );
      }),
      runs(12),
    );
    expect(given).toBeGreaterThan(runs(12).numRuns);

    const party = ["cleric", "rogue", "warrior", "wizard"];
    const outlaws = ["assassin", "mercenary", "pirate", "rogue", "warlock"];
    await engines.expectFound([
      [
        "is:party",
        found(
          findsWhere(
            (each) => /\bCreature\b/.test(each.type) && party.some((one) => has(each, one)),
          ),
        ),
      ],
      ["is:outlaw", found(findsWhere((each) => outlaws.some((one) => has(each, one))))],
    ]);
  });
});

// The marks of a typed value as Scryfall reads them.
const marksRead = (typed: string) =>
  typed.replace(/–|--/g, "—").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replaceAll("\u2011", "-");

describe("o: and fo: with hyphens and minus signs (#598)", () => {
  // o: reads the text's minus signs as hyphens when the value may hold one.
  const read = (word: string, text: string) => (word === "o" ? text.replaceAll("−", "-") : text);
  const someFace = (test: (text: string) => boolean) =>
    found(findsWhere(({ rules }) => rules.some(test)));

  it("find a word's hyphens at the text's minus signs with o:, and only as written with fo:", async () => {
    const holding = PRINTINGS.flatMap(({ rules }) => rules).filter((text) => /[-−]/.test(text));
    const values = fc
      .tuple(
        fc.constantFrom(...holding),
        fc.nat(),
        fc.integer({ min: 1, max: 8 }),
        fc.constantFrom("−", "-", "-", "\u2011"),
      )
      .map(([text, at, length, mark]) => {
        const from = Math.max(0, text.search(/[-−]/) - (at % 3));
        return text.slice(from).split("\n")[0]!.slice(0, length).replace(/[-−]/, mark);
      })
      .filter((value) => value.trim() === value && value !== "");
    let hyphens = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(values, { minLength: 8, maxLength: 8 }), async (batch) => {
        await engines.expectFound(
          batch.flatMap((value) =>
            ["o", "fo"].map((word): [string, Found] => {
              // Several spaces are read as one.
              const wanted = marksRead(value).replace(/ +/g, " ").toLowerCase();
              const holds = (text: string) => text.toLowerCase().includes(wanted);
              const finds = someFace((text) => holds(read(word, text)));
              if (finds.printings.length > someFace(holds).printings.length) hyphens += 1;
              return [`${word}:"${value}"`, finds];
            }),
          ),
        );
      }),
      { ...runs(12), examples: [[["-2:", "−2:", "-12]: Take", "1:", "-", "−", "-X", "-c"]]] },
    );
    expect(hyphens).toBeGreaterThan(runs(12).numRuns);
  });

  it("find a pattern's hyphens there too, however the pattern reaches one", async () => {
    const piece = fc.constantFrom(
      ...["-", "−", "[+-]", "[-—]", "[^a]", "(\\x2d)", "\\u002d", "\\u2212", ".", "\\d", "2", ":"],
      ...["a", "^", "$", "(-|x)", "-?", "[+−]"],
    );
    const patterns = fc
      .array(piece, { minLength: 1, maxLength: 4 })
      .map((pieces) => pieces.join(""))
      .filter((pattern) => !/[$^][?]|--/.test(pattern));
    await fc.assert(
      fc.asyncProperty(fc.array(patterns, { minLength: 8, maxLength: 8 }), async (batch) => {
        await engines.expectFound(
          batch.flatMap((pattern) =>
            ["o", "fo"].map((word): [string, Found] => {
              // In Postgres's newline mode [^a] never matches a newline.
              const matches = new RegExp(pattern.replaceAll("[^a]", "[^a\\n]"), "im");
              return [`${word}:/${pattern}/`, someFace((text) => matches.test(read(word, text)))];
            }),
          ),
        );
      }),
      { ...runs(8), examples: [[["[+-]2:", "(\\x2d)2:", "\\u002d2:", "^-2", "−2", "\\u22122"]]] },
    );
  });
});

describe("a pattern", () => {
  it("is ignored exactly when it can't be read with its marks read, as it runs (#609)", async () => {
    const marks = ["--", "–", "—", "-", "\u2011", "’", "“", "æ", "Æ"];
    const pieces = fc.constantFrom(
      ...marks,
      ...["[a--]", "[--z]", "[+--]", "[–-a]", "[z–]", "(", ")", "[", "]", "{", "}", "{2}", "|"],
      ...["*", "+", "?", "\\", "\\-", "a", "b", "2", "^", "$", "."],
    );
    const patterns = fc
      .array(pieces, { minLength: 1, maxLength: 5 })
      .map((all) => all.join(""))
      // A backslash left at the end would take in the pattern's closing slash.
      .filter((pattern) => !/(?:^|[^\\])(?:\\\\)*\\$/.test(pattern))
      // -‑- reads as --, which typed so is an em dash.
      .filter((pattern) => marksRead(marksRead(pattern)) === marksRead(pattern));
    const terms = fc.record({
      word: fc.constantFrom("o", "fo", "ft", "t", "name"),
      pattern: patterns,
    });
    const invalid = (warnings: string[]) => warnings.length > 0;
    let ignored = 0;
    let readAsAnother = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(terms, { minLength: 8, maxLength: 8 }), async (batch) => {
        const pairs = batch.map(({ word, pattern }) => {
          const marksOnly = marksRead(pattern);
          const plain =
            word === "name" ? marksOnly : marksOnly.replaceAll("æ", "ae").replaceAll("Æ", "AE");
          return [`${word}:/${pattern}/`, `${word}:/${plain}/`] as const;
        });
        await engines.each(async (reader, name) => {
          for (const [typed, plain] of pairs) {
            const [one, other] = [await reader(typed), await reader(plain)];
            expect(one, `${typed} and ${plain}, ${name}`).toEqual(other);
            if (invalid(one.warnings)) ignored += 1;
            else if (typed !== plain) readAsAnother += 1;
          }
        });
      }),
      {
        ...runs(6),
        examples: [
          [
            [
              { word: "o", pattern: "[a--]" },
              { word: "ft", pattern: "[a--]b" },
              { word: "t", pattern: "[--z]" },
              { word: "name", pattern: "[+--]" },
            ],
          ],
        ],
      },
    );
    expect(ignored).toBeGreaterThan(0);
    expect(readAsAnother).toBeGreaterThan(runs(6).numRuns);
  });
});

describe("ft: patterns", () => {
  const patterns = fc.constantFrom(
    ...["moon", "sun", "^sun", "moon$", "^the", "rose", "o", "dark|moon", "s.n", "nothing", "—b"],
  );
  // The front face's text, or the card's own when the front has none.
  const front = (each: Made) => each.flavour[0] ?? ownFlavourOf(each);

  it("read the front face's flavour text alone, whatever the card's name and layout (#635)", async () => {
    let backOnly = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(patterns, { minLength: 6, maxLength: 6 }), async (batch) => {
        await engines.expectFound(
          batch.flatMap((pattern): [string, Found][] => {
            const meets = (text: string | undefined) =>
              text !== undefined && new RegExp(pattern, "im").test(text);
            backOnly += findsWhere(
              (each) => each.flavour.slice(1).some(meets) && !meets(front(each)),
            ).length;
            return [
              [`ft:/${pattern}/`, found(findsWhere((each) => meets(front(each))))],
              [`-ft:/${pattern}/`, found(findsWhere((each) => !meets(front(each))))],
            ];
          }),
        );
      }),
      runs(4),
    );
    expect(backOnly).toBeGreaterThan(runs(4).numRuns);
  });

  // Reading the card's JSON for every printing ran past the time limit.
  it.runIf(hasRealPostgres)(
    "read the card's JSON only where the flavour text column matches and the layout isn't normal (#583)",
    async () => {
      await fc.assert(
        fc.asyncProperty(patterns, async (pattern) => {
          const search = [`ft:/${pattern}/`, `-ft:/${pattern}/`];
          await undone(engines.db, async (tx) => {
            // A copy with plain columns, where a printing's JSON can say what they don't.
            await tx.execute(
              sql`CREATE TEMP TABLE card_printing ON COMMIT DROP AS TABLE public.card_printing`,
            );
            const before = await onPostgres(tx, search);
            const unread = PRINTINGS.filter(({ layout, flavour }) => {
              // The column's first entry.
              const first = flavour.find((text) => text !== undefined);
              return layout === "normal" || !new RegExp(pattern, "im").test(first ?? "");
            });
            expect(unread.length).toBeGreaterThan(PRINTINGS.length / 4);
            const numbers = JSON.stringify(unread.map(({ n }) => syntheticId(n)));
            // Text that turns each answer round, were it read.
            const matched = new Set(before[0]!.printings as number[]);
            const matching = JSON.stringify([...matched].map((n) => syntheticId(n)));
            await tx.execute(sql`UPDATE card_printing
              SET data = data - 'card_faces' || jsonb_build_object('flavor_text',
                CASE WHEN ${matching}::text::jsonb ? scryfall_id::text THEN 'zz'
                  ELSE 'the moon rose' || chr(10) || 'sun' || chr(10) || 'dark sun —b' || chr(10) || 'moon' END)
              WHERE ${numbers}::text::jsonb ? scryfall_id::text`);
            expect(await onPostgres(tx, search)).toEqual(before);
          });
        }),
        runs(8),
      );
    },
  );
});

describe("kw: with a keyword's letters written as others", () => {
  // Letters Scryfall reads as plain ones, by the ones it reads them as.
  const LETTERS: [plain: string, others: string][] = [
    ...([
      ["ae", "æÆ"],
      ["oe", "œŒ"],
      ["ij", "ĳĲ"],
      ["th", "þÞ"],
      ["ss", "ßẞ"],
    ] as [string, string][]),
    ...([
      ["ng", "ŋŊ"],
      ["a", "áâäÅ"],
      ["c", "çĆ"],
      ["d", "ðÐđĐ"],
      ["e", "éèêË"],
    ] as [string, string][]),
    ...([
      ["g", "ğ"],
      ["h", "ħĦ"],
      ["i", "ıíïÎ"],
      ["k", "ĸ"],
      ["l", "łŁŀĿ"],
    ] as [string, string][]),
    ...([
      ["n", "ŉñÑ"],
      ["o", "øØóÖ"],
      ["r", "ř"],
      ["s", "šŞ"],
      ["t", "ŧŦ"],
      ["u", "üÚ"],
    ] as [string, string][]),
  ];

  it("finds that keyword, whatever its capitals, spaces and hyphens, and warns of an unknown one (LOC-86)", async () => {
    // Every letter of the table that the keyword holds, each replaced or not.
    const rewritten = (keyword: string) =>
      fc
        .tuple(
          fc.infiniteStream(fc.nat({ max: 7 })),
          fc.constantFrom("as written", "all", "none"),
          fc.constantFrom(" ", "-", "", "  "),
        )
        .map(([choices, capitals, between]) => {
          let out = "";
          let rest = keyword;
          while (rest !== "") {
            const [plain, others] = LETTERS.find(([letters]) =>
              rest.toLowerCase().startsWith(letters),
            ) ?? [rest[0]!, ""];
            const choice = choices.next().value;
            out += choice < others.length ? others[choice] : rest.slice(0, plain.length);
            rest = rest.slice(plain.length);
          }
          const typed = out.replaceAll(" ", between);
          if (capitals === "as written") return typed;
          // Capitals of ŉ and ß take two letters, so they stay small.
          return capitals === "none"
            ? typed.toLowerCase()
            : [...typed]
                .map((letter) => (/[ŉß]/.test(letter) ? letter : letter.toUpperCase()))
                .join("");
        });
    const typed = fc.tuple(
      ...KEYWORDS.map((keyword) =>
        rewritten(keyword).map((value) => ({ value, keyword: keyword as string | undefined })),
      ),
      ...["Flyin", "Hastes", "Strike", "Deathtoch"].map((unknown) =>
        rewritten(unknown).map((value) => ({ value, keyword: undefined as string | undefined })),
      ),
    );
    await fc.assert(
      fc.asyncProperty(typed, async (every) => {
        await engines.expectFound(
          every.map(({ value, keyword }): [string, Found] => {
            if (keyword === undefined) {
              const reason = `unknown keyword "${value}"`;
              return [`kw:"${value}"`, { printings: "all-ignored", warnings: [reason] }];
            }
            const having = findsWhere(({ keywords }) => keywords.includes(keyword));
            return [`kw:"${value}"`, found(having)];
          }),
        );
      }),
      runs(6),
    );
  });
});
