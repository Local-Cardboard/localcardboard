import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { asNameWord } from "@/lib/search/words";
import {
  asked,
  COMPARISONS,
  EQUALITIES,
  expectSameWithSpaceAt,
  INEQUALITIES,
  isEquality,
  NUMBER_WORD_SPELLINGS,
  NUMBER_WORDS,
  only,
  read,
  SIDE_OF,
  spelled,
} from "./reader-syntax-helpers";
import { runs } from "./runs";

const DIGITS_AND_DOTS = new Set("0123456789.");
const LONE_LETTERS = new Set("*xXyYzZ");

// Where Scryfall ends a number word's value: after a run of digits and dots, one lone star,
// X, Y or Z, or the longest stat it starts with. Undefined where the value stays whole.
function leadingPart(value: string): string | undefined {
  const digitsFrom = value.startsWith("-") ? 1 : 0;
  let end = digitsFrom;
  while (DIGITS_AND_DOTS.has(value.charAt(end))) end += 1;
  if (end > digitsFrom) return value.slice(0, end);
  if (LONE_LETTERS.has(value.charAt(0))) return value.charAt(0);
  const lower = value.toLowerCase();
  const stats = Object.keys(SIDE_OF).filter((spelling) => lower.startsWith(spelling));
  if (stats.length === 0) return undefined;
  return value.slice(0, Math.max(...stats.map((spelling) => spelling.length)));
}

// The number a run of digits and dots stands for: its longest start with a digit in it and
// one dot at most, or 0.
function numberAtStart(run: string): string {
  const sign = run.startsWith("-") ? "-" : "";
  for (let end = run.length; end > sign.length; end -= 1) {
    const digits = run.slice(sign.length, end);
    if (/\d/.test(digits) && digits.split(".").length <= 2) return sign + digits;
  }
  return "0";
}

const numberWord = spelled(NUMBER_WORD_SPELLINGS);
const comparison = fc.constantFrom(...COMPARISONS);
const digits = (maxLength: number) =>
  fc.string({ unit: fc.constantFrom(..."0123456789"), minLength: 1, maxLength });
const digitsAndDots = fc.oneof(
  digits(4),
  fc.constantFrom(...[".", "..", "..5", ".5", "5.", "5..", "1.2.3", "0.5.5", ".5.5", "00.10"]),
  fc.string({ unit: fc.constantFrom(..."0123456789...."), minLength: 1, maxLength: 12 }),
);
const signedRun = fc
  .tuple(fc.constantFrom("", "", "-"), digitsAndDots)
  .map(([sign, run]) => sign + run);
const loneLetter = fc.constantFrom(...LONE_LETTERS);
const stat = spelled(Object.keys(SIDE_OF));

describe("where a number word's value ends", () => {
  // Marks and the tails of longer stat names among them, as in `pow>tou` and `ghness`.
  const rest = fc
    .array(
      fc.oneof(
        fc.constantFrom(...["a", "x", "X", "y", "zz", "*", "e5", "tou", "ghness", "er", "alty"]),
        fc.constantFrom(...["-", "-1", "--", "5", ".", "/", "(", ")", '"', "'", "“", "or", "★"]),
        fc.constantFrom(...["t:elf", " t:elf", " or ", ":", "=", ">", "+", "\u200b"]),
      ),
      { minLength: 1, maxLength: 4 },
    )
    .map((parts) => parts.join(""));

  it("is after its number, its lone letter or its stat, and the rest is more search text", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("", "", "(", "goblin or ", "-("),
        numberWord,
        comparison,
        fc.oneof(signedRun, loneLetter, stat),
        rest,
        (before, word, op, start, after) => {
          const value = start + after;
          const kept = leadingPart(value)!;
          fc.pre(value !== kept);
          const typed = `${before}${word}${op}`;
          const split = typed.length + kept.length;
          const term = read(typed + value).terms.find((read) => read.typed === word);
          expect(term?.value, typed + value).toBe(kept);
          expectSameWithSpaceAt(typed + value, split);
        },
      ),
      {
        ...runs(600),
        examples: [
          ["", "cn", ":", "84", "a"],
          ["", "pow", "=", "0", "-1"],
          ["", "cn", ":", "z", "zz"],
          ["", "pow", "=", "x", "x"],
          ["", "usd", ">", "x", "a"],
          ["", "cn", "=", "x", "5"],
          ["", "pow", "=", "y", "y"],
          ["", "pow", ">", "tou", "x"],
          ["", "pow", ">", "tou", "ghness"],
          ["", "pow", "=", "cmc", "1"],
          ["", "usd", ">", "0.5.5", "x"],
          ["", "pow", "=", ".", "x"],
        ],
      },
    );
  });

  it("is the end of the word when the term has a minus sign or no number to end at", () => {
    const wholeRest = fc.string({
      unit: fc.constantFrom(..."0159..**xyzXae-+'★:="),
      maxLength: 6,
    });
    const whole = fc.oneof(
      fc
        .tuple(fc.constantFrom("+", "+", "++", "+.", "+0", "+x", "+tou"), wholeRest)
        .map(([start, end]) => ({ minus: false, value: start + end })),
      fc
        .tuple(fc.oneof(signedRun, loneLetter, stat, fc.constantFrom("a", "+")), wholeRest)
        .map(([start, end]) => ({ minus: true, value: start + end })),
      fc
        .tuple(fc.constantFrom("a", "e", "?", "-x", "-*", "-tou", "#"), wholeRest)
        .map(([start, end]) => ({ minus: false, value: start + end })),
    );
    fc.assert(
      fc.property(numberWord, comparison, whole, (word, op, { minus, value }) => {
        const text = `${minus ? "-" : ""}${word}${op}${value}`;
        expect(only(text)).toMatchObject({
          typed: word,
          comparison: op,
          value,
          negated: minus,
          span: { start: 0, end: text.length },
        });
      }),
      {
        ...runs(300),
        examples: [
          ["pow", "=", { minus: false, value: "+0e" }],
          ["pow", "=", { minus: false, value: "+1-2" }],
          ["cn", ":", { minus: true, value: "84a" }],
        ],
      },
    );
  });
});

describe("the number a number word's value stands for", () => {
  it("is 0 for a lone star, X, Y, Z or dot, in every number word with every comparison (LOC-142)", async () => {
    for (const word of NUMBER_WORD_SPELLINGS) {
      for (const op of COMPARISONS) {
        const zero = await asked(`t:elf ${word}${op}0`);
        for (const value of [".", ...LONE_LETTERS]) {
          const text = `t:elf ${word}${op}${value}`;
          expect(await asked(text), text).toEqual(zero);
          expect(read(text).terms[1]!.treatment, text).toEqual(
            read(`${word}=0`).terms[0]!.treatment,
          );
        }
      }
    }
  });

  it("is the number at the start of its digits and dots, or 0 where they hold none", async () => {
    await fc.assert(
      fc.asyncProperty(numberWord, comparison, signedRun, async (word, op, run) => {
        const text = `t:elf ${word}${op}${run}`;
        expect(await asked(text)).toEqual(await asked(`t:elf ${word}${op}${numberAtStart(run)}`));
      }),
      {
        ...runs(300),
        examples: [
          ["pow", "=", "."],
          ["usd", ">", "0.5.5"],
          ["pow", "=", "1..5"],
          ["tou", "<", "-..5"],
        ],
      },
    );
  });

  it("is ignored exactly when it is past 2,461,449,600 either side of 0", () => {
    const LARGEST = "2461449600";
    // Compared as whole numbers, both with as many digits after the dot.
    const isPast = (number: string) => {
      const [whole = "", fraction = ""] = number.replace("-", "").split(".");
      return BigInt(whole + fraction) > BigInt(LARGEST + "0".repeat(fraction.length));
    };
    const wholePart = fc.oneof(
      fc.constantFrom("2461449599", LARGEST, LARGEST, "2461449601", "0"),
      digits(40),
      fc.integer({ min: 0, max: 5_000_000_000 }).map(String),
    );
    const fraction = fc.constantFrom("", ".", ".0", ".000", ".0000000001", ".9", ".0.1", ".5.5");
    const words = Object.entries(NUMBER_WORDS)
      .filter(([word]) => word !== "eur" && word !== "tix")
      .flatMap(([word, spellings]) => [word, ...spellings].map((typed) => ({ word, typed })));
    fc.assert(
      fc.property(
        fc.constantFrom(...words),
        comparison,
        fc.tuple(fc.constantFrom("", "-"), fc.constantFrom("", "", "00"), wholePart, fraction),
        ({ word, typed }, op, parts) => {
          const value = parts.join("");
          const { treatment } = only(`${typed}${op}${value}`);
          expect(treatment).toEqual(
            isPast(numberAtStart(value))
              ? { kind: "unknown", reason: `${word}: "${value}" is out of range` }
              : { kind: "searched" },
          );
        },
      ),
      {
        ...runs(300),
        examples: [
          [{ word: "pow", typed: "pow" }, "<", ["", "", "9999999999", ""]],
          [{ word: "pow", typed: "pow" }, ">", ["", "", LARGEST, ".0000000001"]],
          [{ word: "pow", typed: "pow" }, "=", ["-", "", LARGEST, ".0"]],
        ],
      },
    );
  });

  it("is no number after a plus sign: ignored with : or =, and matching nothing otherwise", async () => {
    // What makes a plus sign a number's: a digit, a dot, a star, X, Y or Z after it.
    const signed = fc.constantFrom(...["0", "1", "9", ".", "*", "x", "X", "y", "Y", "z", "Z"]);
    const unsigned = fc.constantFrom("", "+1", "a", "e", "tou", "?");
    const tail = fc.oneof(
      fc.constant(""),
      fc.string({ unit: fc.constantFrom(..."019.*xyzae-+★"), maxLength: 5 }),
    );
    // cn: takes any text with : or =, and eur: and tix: are ignored whatever the value.
    const words = Object.entries(NUMBER_WORDS)
      .filter(([word]) => !["cn", "eur", "tix"].includes(word))
      .flatMap(([word, spellings]) => [word, ...spellings].map((typed) => ({ word, typed })));
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...words),
        comparison,
        fc.oneof(
          { weight: 5, arbitrary: signed.map((first) => ({ first, isSigned: true })) },
          { weight: 1, arbitrary: unsigned.map((first) => ({ first, isSigned: false })) },
        ),
        tail,
        async ({ word, typed }, op, { first, isSigned }, end) => {
          fc.pre(isSigned || first !== "" || end === "");
          const value = `+${first}${end}`;
          const text = `${typed}${op}${value}`;
          const term = only(text);
          const { treatment } = term;
          if (isEquality(op)) {
            const reason = `${word}: "${value}" has a plus sign`;
            if (isSigned) expect(treatment).toEqual({ kind: "unknown", reason });
            else expect(treatment).not.toEqual({ kind: "unknown", reason });
          } else {
            expect(treatment).toEqual({ kind: "searched" });
            expect(asNameWord(term)?.value).toBe(isSigned ? undefined : text);
            const nothing = { sql: "false", params: [] };
            if (isSigned) expect(await asked(text)).toMatchObject({ printing: nothing });
          }
        },
      ),
      {
        ...runs(300),
        examples: [
          [{ word: "pow", typed: "pow" }, "=", { first: "y", isSigned: true }, ""],
          [{ word: "pow", typed: "pow" }, ">", { first: "y", isSigned: true }, ""],
          [{ word: "pow", typed: "pow" }, "=", { first: ".", isSigned: true }, ""],
          [{ word: "pow", typed: "pow" }, ">", { first: "x", isSigned: true }, ""],
        ],
      },
    );
  });
});

describe("a stat compared with a stat", () => {
  it("is ignored with a warning when both sides are the same one, and searched otherwise", async () => {
    const without = await asked("t:elf mv>1");
    const spellings = Object.keys(SIDE_OF);
    for (const [word, spelling] of spellings.flatMap((w) => spellings.map((s) => [w, s]))) {
      for (const op of [...EQUALITIES, ...INEQUALITIES]) {
        for (const value of [spelling!, spelling!.toUpperCase()]) {
          const text = `t:elf mv>1 ${word}${op}${value}`;
          const { treatment } = read(text).terms[2]!;
          if (SIDE_OF[word!] === SIDE_OF[spelling!]) {
            const reason = `${SIDE_OF[word!]}: the two sides compare the same stat`;
            expect(treatment, text).toEqual({ kind: "unknown", reason });
            expect(await asked(text), text).toEqual(without);
          } else {
            expect(treatment, text).toEqual({ kind: "searched" });
            expect(await asked(text), text).not.toEqual(without);
          }
        }
      }
    }
  });
});
