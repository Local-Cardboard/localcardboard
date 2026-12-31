import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { marksAsRead, nameWordAsMatched } from "@/db/fold";
import { unpairedBracket, type Part, type Term } from "@/lib/search/reader";
import { asNameWord, searchWords } from "@/lib/search/words";
import {
  ALL_WORDS,
  asked,
  COMPARISONS,
  DISPLAY_OPTION_WORDS,
  EQUALITIES,
  expectSameWithSpaceAt,
  INEQUALITIES,
  isEquality,
  meaning,
  NUMBER_WORD_SPELLINGS,
  only,
  read,
  spelled,
  WORDS_TAKING_ANY_COMPARISON,
  WORDS_TAKING_EQUALITY,
} from "./reader-syntax-helpers";
import { runs } from "./runs";

const minus = fc.constantFrom("", "", "-");
const comparison = fc.constantFrom(...COMPARISONS);
const oneOf = (characters: string, maxLength: number, minLength = 0) =>
  fc.string({ unit: fc.constantFrom(...characters), minLength, maxLength });

// Words that are no search word, some one letter from one.
const unknownWord = fc
  .oneof(
    fc.constantFrom("drag", "bo", "protection", "lightning", "powe", "powx", "goblin", "Fire"),
    fc.constantFrom(...ALL_WORDS).chain((word) => oneOf("aeqzQ", 1, 1).map((end) => word + end)),
    oneOf("abcdefghijklmnopqrstuvwxyzDGL", 8, 1),
  )
  .filter((word) => !ALL_WORDS.includes(word.toLowerCase()));

// The text search looks for in card names, with the marks and spaces a name word drops
// gone, or undefined for a term that is no name word.
function nameLookedFor(term: Term): string | undefined {
  const word = asNameWord(term) ?? term;
  if (word.word !== "name" || word.form !== "plain" || word.exact) return undefined;
  return nameWordAsMatched(marksAsRead(word.value));
}

describe("the search words written out for these tests", () => {
  it("are every spelling search knows", () => {
    const known = Object.entries(searchWords).flatMap(([word, { aliases = [] }]) => [
      word,
      ...aliases,
    ]);
    expect(ALL_WORDS.toSorted()).toEqual(known.toSorted());
  });
});

describe("a word and a comparison with no value", () => {
  // Words that take every comparison, and shop, which makes no name word with any.
  const SKIPPED = new Set([...WORDS_TAKING_ANY_COMPARISON, "shop"]);
  const UNKNOWN = ["protection", "goblin", "drag", "powe", "or", "and"];

  // Every search word, by each spelling, with every comparison.
  it("is a name word, but skipped with = or where the word takes the comparison", () => {
    for (const word of [...ALL_WORDS, ...UNKNOWN, "T", "Pow"]) {
      for (const op of COMPARISONS) {
        const skips = op === "=" || (op !== ":" && SKIPPED.has(word));
        // What follows, and how many terms it reads as. A pattern is a term of its own only
        // after a word and comparison that make a name word.
        const followed: [string, number][] = [
          ["", 0],
          [" t:elf", 1],
          ["\tt:elf", 1],
        ];
        if (op !== ":" && !skips) followed.push(["/goblin/", 1], ["/goblin", 1]);
        for (const [after, others] of followed) {
          for (const [before, end] of [
            ["", ""],
            ["-", ""],
            ["(", ")"],
          ]) {
            const piece = `${before === "-" ? "-" : ""}${word}${op}`;
            const text = `${before}${word}${op}${after}${end}`;
            const { terms, skipped } = read(text);
            if (skips) {
              const reasons = new Map(skipped.map((of) => [of.text, of.reason]));
              expect(reasons.get(piece), text).toBe("has no value");
              expect(terms.length, text).toBe(others);
              continue;
            }
            expect(skipped, text).toEqual([]);
            expect(terms.length, text).toBe(1 + others);
            const [term] = terms;
            expect(term, text).toMatchObject({ negated: before === "-", form: "plain" });
            expect(term!.treatment, text).toEqual({ kind: "searched" });
            const looked = word.toLowerCase() + (op.includes("=") ? "=" : "");
            expect(nameLookedFor(term!), text).toBe(looked);
          }
        }
      }
    }
  });

  it("is skipped with empty quotes too, except where they make a name word (LOC-70)", () => {
    const words = [...ALL_WORDS, ...UNKNOWN, "POW"];
    for (const word of words) {
      for (const op of COMPARISONS) {
        const skips = isEquality(op) || SKIPPED.has(word);
        for (const quotes of ['""', "''", "“”", "‘’", '”"', '"']) {
          for (const sign of ["", "-"]) {
            const text = `${sign}${word}${op}${quotes}`;
            const { terms, skipped } = read(text);
            if (skips) {
              expect(terms, text).toEqual([]);
              expect(skipped, text).toMatchObject([{ text, reason: "has no value" }]);
              continue;
            }
            expect(skipped, text).toEqual([]);
            const term = only(text);
            expect(term, text).toMatchObject({
              negated: sign === "-",
              treatment: { kind: "searched" },
            });
            const looked = word.toLowerCase() + (op.includes("=") ? "=" : "");
            expect(nameLookedFor(term), text).toBe(looked);
          }
        }
      }
    }
  });

  it("reads each word of a card name with a colon in it as a name word", () => {
    const names = fc.constantFrom(
      ...["Circle of Protection: Red", "Rune of Protection: Lands", "Hanna, Ship's Navigator"],
      ...["Circle of Protection: Art", "Look at Me, I'm the DCI", "Mu Yanling: Sky Dancer"],
      ...["Goblin: t: x:", "Type: Date: Pow: And: x"],
    );
    fc.assert(
      fc.property(names, fc.boolean(), (name, lower) => {
        const { terms, skipped } = read(lower ? name.toLowerCase() : name);
        expect(skipped).toEqual([]);
        expect(terms.map(({ word }) => word)).toEqual(name.split(" ").map(() => "name"));
        const looked = terms.map((term) => nameLookedFor(term)).join("");
        expect(looked).toBe(name.toLowerCase().replace(/[^a-z]/g, ""));
      }),
      runs(50),
    );
  });
});

describe("a word search doesn't know", () => {
  it("makes a name word of the whole text with < > or !=, and is ignored with : or = (#650)", () => {
    const value = oneOf("abgonz019.,;?!+*#&~-_<>=:★", 6, 1);
    fc.assert(
      fc.property(minus, unknownWord, comparison, value, (sign, word, op, after) => {
        // Two colons together are no comparison.
        fc.pre(op !== ":" || !after.startsWith(":"));
        const text = `${sign}${word}${op}${after}`;
        expect(read(text).skipped).toEqual([]);
        const term = only(text);
        expect(term).toMatchObject({ negated: sign === "-", span: { end: text.length } });
        if (isEquality(op)) {
          const reason = `unknown search word "${word.toLowerCase()}"`;
          expect(term).toMatchObject({ value: after, treatment: { kind: "unknown", reason } });
        } else {
          expect(term.treatment).toEqual({ kind: "searched" });
          expect(asNameWord(term) ?? term).toMatchObject({
            word: "name",
            comparison: ":",
            value: text.slice(sign.length),
            form: "plain",
          });
        }
      }),
      {
        ...runs(300),
        examples: [
          ["", "drag", "<", "on"],
          ["", "drag", "<=", "on"],
          ["", "bo", "<", ">lt"],
        ],
      },
    );
  });
});

describe("two colons together (#651)", () => {
  it("are part of a name word no card name fits, after any word or none", () => {
    fc.assert(
      fc.property(
        minus,
        fc.oneof(spelled(ALL_WORDS), unknownWord, fc.constant("")),
        fc.integer({ min: 2, max: 4 }),
        oneOf("adrgon0=:<.-", 5),
        (sign, word, colons, after) => {
          const text = `${sign}${word}${":".repeat(colons)}${after}`;
          expect(read(text).skipped).toEqual([]);
          const term = only(text);
          expect(term).toMatchObject({ word: "name", form: "plain", negated: sign === "-" });
          expect(term.treatment).toEqual({ kind: "searched" });
          expect(term.value).toBe(text.slice(sign.length));
          expect(nameLookedFor(term)).toContain("::");
        },
      ),
      {
        ...runs(200),
        examples: [
          ["", "name", 2, "dragon"],
          ["", "c", 2, "r"],
          ["", "", 2, ""],
        ],
      },
    );
  });

  it("stay in the name looked for, where a lone colon and the other marks go", () => {
    fc.assert(
      fc.property(oneOf("ab:::-/!. ", 8), (typed) => {
        const runsOfColons = typed.match(/:+|[^:]+/g) ?? [];
        const kept = runsOfColons.map((run) => (run === ":" ? "" : run.replace(/[-/!. ]/g, "")));
        expect(nameWordAsMatched(typed)).toBe(kept.join(""));
      }),
      { ...runs(200), examples: [["::"], [":"], [":-:"]] },
    );
  });
});

describe("an opening bracket (LOC-32)", () => {
  it("is part of the name word it stands in, except right after an em dash or two hyphens", () => {
    const parts = fc.constantFrom(
      ...["a", "b1", "(", "(", "(", "-", "--", "---", "—", "\u2011", "'", ".", "—(", "--(", "-("],
    );
    const word = fc.array(parts, { minLength: 1, maxLength: 7 }).map((all) => `d${all.join("")}`);
    const after = fc.constantFrom("", "", " t:elf", ")", "t:elf)", " or x)");
    fc.assert(
      fc.property(word, after, (typed, rest) => {
        // Without a bracket, `dt:elf` is a search word.
        fc.pre(typed.includes("(") || !rest.startsWith("t"));
        const text = typed + rest;
        // The word ends at a space, a closing bracket, or a bracket after an em dash, which
        // an even run of hyphens ends in.
        const end = /[ )]|(?<=—|(?<!-)(?:--)+)\(|$/.exec(text)!.index;
        const [term] = read(text).terms;
        expect(term).toMatchObject({ word: "name", form: "plain", span: { start: 0, end } });
        expect(term!.value.replaceAll("\u2011", "-")).toBe(
          text.slice(0, end).replaceAll("\u2011", "-"),
        );
        if (end < text.length) expectSameWithSpaceAt(text, end);
      }),
      {
        ...runs(400),
        examples: [
          ["dra(gon", ""],
          ["dragon(", "t:elf)"],
          ["d--(", "a)"],
        ],
      },
    );
  });

  it("right after a comparison or ! is part of that piece, and leaves its ) without a partner", () => {
    const word = fc.oneof(spelled(ALL_WORDS), unknownWord, fc.constantFrom("or", "and"));
    const start = fc.oneof(
      { weight: 5, arbitrary: fc.tuple(word, comparison).map((of) => of.join("")) },
      { weight: 1, arbitrary: fc.constant("!") },
    );
    const inside = fc.oneof(
      fc.constantFrom("", "dragon", "t:legendary", "t:instant", "pow>1", "a(b", '"a"', "1", "::"),
      oneOf("abc:=>1.'", 5),
    );
    fc.assert(
      fc.property(minus, start, inside, (sign, typed, after) => {
        const text = `${sign}${typed}(${after}`;
        const reading = read(text);
        expect(reading.brackets).toEqual([]);
        const pieces = [...reading.terms, ...reading.skipped];
        expect(pieces.map(({ span }) => span)).toEqual([{ start: 0, end: text.length }]);
        expect(unpairedBracket(reading)).toBeUndefined();
        expect(unpairedBracket(read(`${text})`))).toBe(")");
      }),
      {
        ...runs(400),
        examples: [
          ["", "t:", "t:legendary"],
          ["", "!", "t:instant"],
          ["", "!", "dragon"],
        ],
      },
    );
  });
});

describe("a lone ! or minus sign (#620)", () => {
  it("is a name every card has, or one none has, and an empty quoted name is skipped", () => {
    // Whether a card fits the search, where it fits t:a, t:b and t:c as `fits` says.
    const matches = (part: Part, fits: Record<string, boolean>): boolean => {
      const test =
        part.type === "group"
          ? part.parts[part.join === "or" ? "some" : "every"]((inner) => matches(inner, fits))
          : nameWordAsMatched(part.value) === "" || fits[part.value]!;
      return test !== part.negated;
    };
    const term = fc.constantFrom("t:a", "t:b", "-t:b", "t:c", "-t:c");
    const searched = fc
      .array(fc.tuple(term, fc.constantFrom(" ", " or ")), { minLength: 1, maxLength: 4 })
      .map((terms) => terms.map(([typed, join], i) => (i === 0 ? typed : join + typed)).join(""));
    const mark = fc.constantFrom(
      ...(["!", "-!", "-", "(!)", "( ! )", "(-)", "( - )", "-(!)", "-( - )"] as const),
      ...(['!""', '""', '-""', "!''"] as const),
    );
    const places = fc.constantFrom("before", "after", "between", "inside");
    const fitting = fc.record({ a: fc.boolean(), b: fc.boolean(), c: fc.boolean() });
    fc.assert(
      fc.property(searched, mark, places, fitting, (search, typed, place, fits) => {
        const text = {
          before: `${typed} (${search})`,
          after: `(${search}) ${typed}`,
          between: `(${search}) ${typed} (${search})`,
          inside: `((${search}) ${typed})`,
        }[place];
        const { root, skipped } = read(text);
        const empty = /["']/.test(typed);
        expect(skipped.map((piece) => piece.text)).toEqual(empty ? [typed] : []);
        // A lone ! fits every card, and an odd number of minus signs turns that around.
        const none = !empty && typed.split("-").length % 2 === 0;
        const alone = matches(read(search).root!, fits);
        expect(matches(root!, fits), `${text} on ${JSON.stringify(fits)}`).toBe(alone && !none);
      }),
      {
        ...runs(300),
        examples: [
          ["t:a", "!", "after", { a: true, b: false, c: false }],
          ["t:a", "-", "after", { a: true, b: false, c: false }],
        ],
      },
    );
  });

  it("asks Postgres for every name and for none", async () => {
    expect(await asked("!")).toMatchObject({ printing: { sql: "TRUE", params: [] } });
    for (const text of ["-", "-!"]) {
      expect(await asked(text)).toMatchObject({ printing: { sql: "NOT (TRUE)", params: [] } });
    }
  });
});

describe("a slash joined to a name word (LCB-221)", () => {
  it("reads as a space", () => {
    const piece = fc.constantFrom(
      ...["power", "x", "-power", "fire", "pow>er", "-pow>er", "s>ro", "is>land", "t>", "pow>5"],
      ...["cn:5", "drag<on", "++", "@@", "-++", '"lightning bolt"', "-'a b'", '!"a b"', "or"],
      ...["and", "OR", "or", "-", "(", "-(", ")", "f>1x", "!(fire", "t:(fire", "-t>(", "t=("],
    );
    const separator = fc.constantFrom("/", "/", "//", " /", "/ ", " / ", " ");
    const ends = fc.constantFrom("", "", "/", "//", " /");
    const asSpaces = (reading: ReturnType<typeof meaning>) =>
      JSON.stringify(reading).replaceAll("/", " ");
    fc.assert(
      fc.property(
        ends,
        fc.array(fc.tuple(piece, separator), { minLength: 1, maxLength: 6 }),
        ends,
        (start, pieces, end) => {
          const joined = pieces.map((of, i) => (i === pieces.length - 1 ? of[0] : of.join("")));
          const text = start + joined.join("") + end;
          expect(asSpaces(meaning(text)), text).toBe(asSpaces(meaning(text.replaceAll("/", " "))));
        },
      ),
      {
        ...runs(500),
        examples: [
          [
            "",
            [
              ["power", "/"],
              ["x", "/"],
            ],
            "/",
          ],
          [
            "",
            [
              ["pow>er", "/"],
              ["x", "/"],
            ],
            "/",
          ],
          [
            "",
            [
              ["++", "/"],
              ["fire", "/"],
            ],
            "",
          ],
          [
            "",
            [
              ["!(fire", "/"],
              ["x", "/"],
            ],
            "",
          ],
          [
            "",
            [
              ["power", "/"],
              ["or", "/"],
              ["fire", " "],
            ],
            "",
          ],
        ],
      },
    );
  });

  it("stays in a value after : or =", () => {
    const words = fc.constantFrom("o", "t", "name", "ft", "kw", "border", "shop", "wm");
    fc.assert(
      fc.property(words, fc.constantFrom(...EQUALITIES), oneOf("ab/", 6), (word, op, value) => {
        const text = `${word}${op}a${value}`;
        expect(only(text)).toMatchObject({ form: "plain", value: `a${value}` });
      }),
      runs(100),
    );
  });
});

describe("quote marks", () => {
  const DOUBLE = ['"', "“", "”"];
  const SINGLE = ["'", "‘", "’"];
  const kind = fc.constantFrom(
    { marks: DOUBLE, others: SINGLE },
    { marks: SINGLE, others: DOUBLE },
  );
  const opened = kind.chain(({ marks, others }) =>
    fc.record({
      open: fc.constantFrom(...marks),
      close: fc.constantFrom(...marks),
      straight: fc.constant(marks[0]!),
      inner: fc
        .array(fc.constantFrom("a", "bolt", " ", " ", "(", ")", "/", ":", "-", "or", ...others), {
          minLength: 1,
          maxLength: 6,
        })
        .map((parts) => parts.join("")),
    }),
  );
  const head = fc.constantFrom("", "", "!", "-", "-!", "o:", "-o:", "s:", "name:", "t=", "is:");

  it("of one kind open and close a value, whichever of the kind each is", () => {
    const after = fc.constantFrom("", " t:elf", ")", "x", " or bolt", "(t:elf)", "/x");
    fc.assert(
      fc.property(head, opened, after, (before, { open, close, straight, inner }, rest) => {
        const typed = read(before + open + inner + close + rest);
        const { terms } = typed;
        expect(terms[0]).toMatchObject({
          value: inner,
          form: "quoted",
          quote: straight,
          span: { start: 0, end: before.length + inner.length + 2 },
        });
        const { text: _, ...reading } = typed;
        const { text: __, ...plain } = read(before + straight + inner + straight + rest);
        expect(reading).toEqual(plain);
      }),
      {
        ...runs(300),
        examples: [
          ["!", { open: "“", close: "”", straight: '"', inner: "Lightning Bolt" }, ""],
          ["o:", { open: "'", close: "'", straight: "'", inner: "enters tapped" }, ""],
        ],
      },
    );
  });

  it('with none of their kind after them are part of the word, but " takes in the rest', () => {
    fc.assert(
      fc.property(head, opened, (before, { open, inner }) => {
        const text = `${before}${open}cause ${inner}`;
        const { terms, unclosed } = read(text);
        if (open === '"') {
          expect(terms).toMatchObject([{ value: `cause ${inner}`, form: "quoted" }]);
          expect(unclosed).toBe('"');
        } else {
          const value = `${open}cause`;
          const span = { start: 0, end: before.length + value.length };
          expect(terms[0]).toMatchObject({ value, form: "plain", span });
        }
      }),
      runs(200),
    );
  });
});

describe("a quoted value after a comparison (LCB-168)", () => {
  const body = fc
    .record({
      quote: fc.constantFrom('"', '"', '"', "'", "“", "”", "‘", "’"),
      // Which mark of the same kind closes it.
      shut: fc.nat(2),
      first: fc.constantFrom("", "ire", "gob", "e"),
      words: fc.array(
        fc.tuple(
          fc.constantFrom(" ", " ", "/", " / "),
          fc.constantFrom(
            "dragon",
            "x",
            "or bolt",
            "t:goblin",
            "-bolt",
            "and y",
            "(a or b)",
            "lin",
            "-",
            "!",
            "o:",
          ),
        ),
        { maxLength: 3 },
      ),
      // Where the closing mark goes: nowhere, inside a word, at its end or alone.
      closing: fc.constantFrom("none", "in", "end", "end", "alone"),
      at: fc.nat(3),
      more: fc.constantFrom(
        ...["", " t:phoenix", " mv>1 or c:r", " pow>1", ' o:"a b"', ' o:"a b', ' "a b'],
      ),
    })
    .map(({ quote, shut, first, words, closing, at, more }) => {
      const close = (/["“”]/.test(quote) ? '"“”' : "'‘’").charAt(shut);
      const pieces = [first, ...words.map((word) => word.join(""))];
      const place = at % pieces.length;
      const closed = pieces.map((piece, i) => {
        if (i !== place || closing === "none") return piece;
        if (closing === "alone") return `${piece} ${close}`;
        return closing === "in" ? `${piece}${close}zz` : `${piece}${close}`;
      });
      return {
        quote,
        inner: closed.join("") + (closing === "none" && more.includes('"') ? "" : more),
      };
    });
  // Each comparison the word doesn't take, or a number word doesn't take in quotes.
  const makesName = fc.oneof(
    fc
      .tuple(
        fc.oneof(
          fc.constantFrom(...WORDS_TAKING_EQUALITY),
          fc.constantFrom(...NUMBER_WORD_SPELLINGS),
          fc.constantFrom(...DISPLAY_OPTION_WORDS),
        ),
        fc.constantFrom(...INEQUALITIES),
      )
      .map((of) => of.join("")),
    fc.constantFrom("drag<", "drag>", "drag<=", "drag>=", "drag!=", "powe>="),
  );

  it("is ordinary text when the comparison makes a name word", () => {
    fc.assert(
      fc.property(minus, makesName, body, (sign, start, { quote, inner }) => {
        const text = `${sign}${start}${quote}${inner}`;
        const typed = sign.length + start.length;
        const end = /[ /)]|$/.exec(text.slice(typed))!.index + typed;
        const [term] = read(text).terms;
        expect(term).toMatchObject({ form: "plain", negated: sign === "-", span: { end } });
        expect((asNameWord(term!) ?? term!).value).toBe(text.slice(sign.length, end));
        // Then the rest reads as it does after any word. A " that no mark closes, left by a
        // value cut before its closing mark, is a space, or a mark like ” in the value it
        // starts. In a /pattern/ it is part of it. Any other still opens a quote (#165).
        let rest = text.slice(end);
        const cut = text.slice(typed, end).split(/["“”]/).length === 2;
        const inPattern = /[:=<>]\/[^/]*["“”][^/]*\//.test(rest);
        if (cut && !inPattern && rest.split(/["“”]/).length === 2) {
          rest = rest.replace(/(?<=[ /)])"/, " ").replaceAll('"', "”");
        }
        const straight = (of: ReturnType<typeof meaning>) =>
          JSON.stringify(of).replaceAll("”", String.raw`\"`);
        expect(straight(meaning(text, "any"))).toEqual(
          straight(meaning(`${sign}zz${rest}`, "any")),
        );
      }),
      {
        ...runs(500),
        examples: [
          ["", "t>", { quote: '"', inner: 'gob lin"' }],
          ["", "f>", { quote: '"', inner: 'ire or bolt"' }],
          ["", "f>", { quote: '"', inner: 'ire"bolt' }],
          ["", "f>", { quote: '"', inner: 'ire x " t:phoenix' }],
          ["", "drag>", { quote: '"', inner: 'on x " t:phoenix' }],
          ["", "f>", { quote: '"', inner: 'ire -" t:phoenix' }],
          ["", "f>", { quote: '"', inner: 'ire o:" t:phoenix' }],
          ["", "f>", { quote: '"', inner: "ire x" }],
          ["", "f>", { quote: '"', inner: 'ire o:/dragon " / x' }],
          ["", "f>", { quote: '"', inner: 'ire x" o:"a b' }],
          ["", "drag>", { quote: '"', inner: 'on x" "a b' }],
        ],
      },
    );
  });

  it("stays whole when the word takes the comparison", () => {
    const takes = fc.oneof(
      fc
        .tuple(fc.constantFrom(...ALL_WORDS, "drag"), fc.constantFrom(...EQUALITIES))
        .map((of) => of.join("")),
      fc
        .tuple(fc.constantFrom(...WORDS_TAKING_ANY_COMPARISON, "shop"), comparison)
        .map((of) => of.join("")),
    );
    const value = fc
      .array(fc.constantFrom("a", "gob", " ", "/", "(", ")", "or", "1"), { minLength: 1 })
      .map((parts) => parts.join(""));
    fc.assert(
      fc.property(takes, fc.constantFrom('"', "'", "“", "’"), value, (start, quote, inner) => {
        const text = `${start}${quote}${inner}${quote}`;
        const { terms, skipped } = read(`${text} t:elf`);
        expect(skipped).toEqual([]);
        expect(terms.length).toBe(2);
        expect(terms[0]).toMatchObject({
          value: inner,
          form: "quoted",
          span: { end: text.length },
        });
      }),
      runs(200),
    );
  });
});

describe("an is:, has: or not: value (#608)", () => {
  const typed = fc
    .tuple(minus, spelled(["is", "has", "not"]), fc.constantFrom(...EQUALITIES))
    .map((of) => of.join(""));
  const value = fc.oneof(
    fc.constantFrom("foil", "surgefoil", "surge_foil", "surge-foil", "b", "dfc", "Full_Art"),
    oneOf("abz019_", 6, 1),
  );
  const MARKS = [...`.,!'"“‘;:+=<>&#*~/\\—–()@$%`, "--", "---", "★", "é"];

  it("ends before the first mark that can't be in one, and the rest is more search text", () => {
    const rest = fc
      .array(
        fc.constantFrom("a", "b", ".", "-", " ", " ", "t:elf", "or", "1", "bolt", ")", ":", "x"),
        { maxLength: 5 },
      )
      .map((parts) => parts.join(""));
    fc.assert(
      fc.property(typed, value, fc.constantFrom(...MARKS), rest, (start, kept, mark, after) => {
        const text = `${start}${kept}${mark}${after}`;
        const end = start.length + kept.length;
        expect(read(text).terms[0]).toMatchObject({ word: "is", value: kept, span: { end } });
        expectSameWithSpaceAt(text, end);
      }),
      {
        ...runs(400),
        examples: [
          ["is:", "surgefoil", ".", ""],
          ["is:", "b", ".", "a.b"],
          ["is:", "surgefoil", "--", ""],
        ],
      },
    );
  });

  it("is ignored whole when it starts with such a mark", () => {
    const first = fc.constantFrom(...MARKS.filter((mark) => !/["“'‘:/()]/.test(mark)));
    fc.assert(
      fc.property(typed, first, value, first, (start, mark, inner, later) => {
        const text = `${start}${mark}${inner}${later}`;
        const whole = `${mark}${inner}${later}`;
        expect(only(text)).toMatchObject({
          value: whole,
          treatment: { kind: "unknown", reason: `unknown value "${whole}" for is:` },
        });
      }),
      runs(100),
    );
  });
});
