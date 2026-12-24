import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Db } from "@/db/query";
import { search } from "@/db/search/engine";
import { displayOptionsOf } from "@/lib/search/display-options";
import {
  readAnyLength,
  readSearch,
  readSyntax,
  unpairedBracket,
  type SyntaxReading,
} from "@/lib/search/reader";
import {
  asked,
  DISPLAY_OPTION_WORDS,
  INEQUALITIES,
  only,
  read,
  spelled,
} from "./reader-syntax-helpers";
import { runs } from "./runs";

interface Piece {
  kind: "(" | ")" | "or" | "term" | "option";
  text: string;
}

const opening = fc.constantFrom("(", "(", "-(").map((text): Piece => ({ kind: "(", text }));
const closing = fc.constant<Piece>({ kind: ")", text: ")" });
const or = fc.constant<Piece>({ kind: "or", text: "or" });
// Brackets in quotes, patterns and name words pair with nothing.
const term = fc
  .constantFrom(
    ...["goblin", "-goblin", "t:elf", "-t:elf", "c:r", "pow>1", "xyz:1", "!shock", "2"],
    ...['"a ( b"', 'o:"x)"', "o:'(('", "o:/a\\)b/", "-o:/((x/", "dra(gon", "t:elf"],
  )
  .map((text): Piece => ({ kind: "term", text }));

// The pieces as a search text, with or without a space inside each bracket.
const textOf = (pieces: readonly Piece[], spacesInBrackets: boolean) =>
  pieces
    .map(({ text }, i) => {
      const next = pieces[i + 1];
      const joined = !spacesInBrackets && (text.endsWith("(") || next?.kind === ")");
      return next === undefined || joined ? text : `${text} `;
    })
    .join("");

// How many brackets are open at each piece, and which kind has one without a partner. A )
// that closes nothing changes nothing.
function brackets(pieces: readonly Piece[]) {
  let open = 0;
  let closesNothing = false;
  const depths = pieces.map(({ kind }) => {
    if (kind === "(") open += 1;
    else if (kind === ")" && open > 0) open -= 1;
    else if (kind === ")") closesNothing = true;
    return open;
  });
  return { depths, unpaired: closesNothing ? ")" : open > 0 ? "(" : undefined };
}

// Balanced pieces, with brackets to four deep.
const { balanced } = fc.letrec<{ balanced: Piece[]; part: Piece[]; group: Piece[] }>((tie) => ({
  balanced: fc.array(tie("part"), { minLength: 1, maxLength: 3 }).map((parts) => parts.flat()),
  part: fc.oneof(
    { maxDepth: 4, depthSize: "large" },
    fc.tuple(term),
    fc.tuple(term, or, term),
    tie("group"),
  ),
  group: fc
    .tuple(opening, fc.oneof({ weight: 6, arbitrary: tie("balanced") }, fc.constant([])), closing)
    .map(([open, inside, close]) => [open, ...inside, close]),
}));

const insertedAt = (pieces: Piece[], piece: Piece, at: number) => pieces.toSpliced(at, 0, piece);
const withoutOne = (pieces: Piece[], at: number) => {
  const places = pieces.flatMap(({ kind }, i) => (kind === "(" || kind === ")" ? [i] : []));
  return places.length === 0 ? pieces : pieces.toSpliced(places[at % places.length]!, 1);
};

describe("brackets that don't pair (LOC-122)", () => {
  it("refuse the search exactly when one has no partner, and name which", async () => {
    const pieces = fc.oneof(
      balanced,
      fc.tuple(balanced, fc.oneof(opening, closing), fc.nat(12)).map((of) => insertedAt(...of)),
      fc.tuple(balanced, fc.nat(12)).map((of) => withoutOne(...of)),
      fc.array(fc.oneof(opening, closing, term), { minLength: 1, maxLength: 12 }),
    );
    await fc.assert(
      fc.asyncProperty(pieces, fc.boolean(), async (parts, spaced) => {
        const text = textOf(parts, spaced);
        const { unpaired } = brackets(parts);
        expect(unpairedBracket(read(text))).toBe(unpaired);
        const answer = await asked(text);
        if (unpaired === undefined) {
          expect(answer).not.toMatchObject({ refusal: "unpaired-bracket" });
        } else {
          expect(answer).toEqual({
            refusal: "unpaired-bracket",
            message:
              unpaired === ")"
                ? "This search has a ) that closes no bracket."
                : "This search has a ( that no ) closes.",
          });
        }
      }),
      runs(300),
    );
  });
});

describe("a display option inside brackets", () => {
  const shorthand = fc.constantFrom("++", "@@").map((typed) => ({ typed, text: typed }));
  const worded = fc
    .tuple(
      spelled(DISPLAY_OPTION_WORDS),
      fc.constantFrom("cmc", "desc", "extras", "unstocked", "prints", "art", "zzz", '"cmc"', "="),
    )
    .map(([word, value]) => ({ typed: `${word.toLowerCase()}:`, text: `${word}:${value}` }));
  const option = fc
    .tuple(fc.constantFrom("", "", "-"), fc.oneof({ weight: 1, arbitrary: shorthand }, worded))
    .map(([minus, { typed, text }]) => ({ kind: "option" as const, text: minus + text, typed }));

  it("refuses the search, naming the first as typed, and refuses none outside them", async () => {
    const inserted = fc.array(fc.tuple(option, fc.nat(14)), { minLength: 1, maxLength: 3 });
    const leftOpen = fc.option(fc.nat(6));
    await fc.assert(
      fc.asyncProperty(
        balanced,
        inserted,
        leftOpen,
        fc.boolean(),
        async (parts, options, open, spaced) => {
          let pieces: (Piece & { typed?: string })[] = parts;
          for (const [piece, at] of options) pieces = pieces.toSpliced(at, 0, piece);
          if (open !== null) pieces = pieces.toSpliced(open, 0, { kind: "(", text: "(" });
          const { depths } = brackets(pieces);
          const first = pieces.find(({ kind }, i) => kind === "option" && depths[i]! > 0);
          const answer = await asked(textOf(pieces, spaced));
          if (first) {
            expect(answer).toEqual({
              refusal: "option-in-brackets",
              message: `${first.typed} may not be used inside brackets.`,
            });
          } else {
            expect(answer).not.toMatchObject({ refusal: "option-in-brackets" });
          }
        },
      ),
      runs(300),
    );
  });

  it("is no display option with another comparison than a colon, so it reads as outside brackets", async () => {
    for (const word of [...DISPLAY_OPTION_WORDS, "ORDER"]) {
      for (const comparison of ["=", ...INEQUALITIES]) {
        for (const value of ["oldest", "cmc", "extras", "unstocked", "zzz", '"cmc"']) {
          const option = `${word}${comparison}${value}`;
          const outside = await asked(`${option} t:elf mv>1`);
          expect(outside, option).not.toHaveProperty("refusal");
          for (const text of [`(${option}) t:elf mv>1`, `((${option} t:elf mv>1))`]) {
            expect(await asked(text), text).toEqual(outside);
          }
        }
      }
    }
  });
});

describe("the display options that show more printings", () => {
  it("show the extras for any unique:art or include:extras, whatever comes after (#139)", async () => {
    const showing = ["unique:art", "unique:arts", "@@", "-@@", "UNIQUE:Art", "include:extras"];
    const others = ["unique:prints", "++", "unique:cards", "unique:zzz", "unique=art", "goblin"];
    const option = fc.oneof(
      fc.constantFrom(...showing, "-include:extras", "include:extra"),
      fc.constantFrom(
        ...others,
        "include:unstocked",
        'unique:"art"',
        "include=extras",
        "order:cmc",
      ),
    );
    const isShowing = (text: string) =>
      showing.includes(text) || text === "-include:extras" || text === "include:extra";
    await fc.assert(
      fc.asyncProperty(fc.array(option, { maxLength: 5 }), fc.nat(5), async (options, at) => {
        const text = options.toSpliced(at, 0, "t:elf").join(" ");
        const shown = options.some(isShowing);
        expect(displayOptionsOf(read(text)).extrasShown, text).toBe(shown);
        const { extras } = (await asked(text)) as { extras: { sql: string } };
        expect(extras.sql === "true", text).toBe(shown);
      }),
      { ...runs(200), examples: [[["unique:art", "unique:prints"], 0]] },
    );
  });

  it("show unstocked cards for an include:unstocked under an even number of minus signs (#466)", () => {
    interface Built {
      text: string;
      // Whether each include:unstocked in the text has an even number of minus signs over it.
      shows: boolean[];
    }
    const negated = ({ text, shows }: Built): Built => ({
      text: `-${text}`,
      shows: shows.map((shown) => !shown),
    });
    const others = ["include:extras", "order:cmc", "unique:art", "goblin", "t:elf"];
    const unstocked = fc.constant<Built>({ text: "include:unstocked", shows: [true] });
    const other = fc.constantFrom(...others).map((text): Built => ({ text, shows: [] }));
    const minus = fc.constantFrom(false, false, true);
    const { search: searches } = fc.letrec<{ search: Built; part: Built }>((tie) => ({
      search: fc
        .tuple(fc.array(tie("part"), { minLength: 1, maxLength: 3 }), fc.constantFrom(" ", " or "))
        .map(([parts, join]) => ({
          text: parts.map(({ text }) => text).join(join),
          shows: parts.flatMap(({ shows }) => shows),
        })),
      part: fc
        .tuple(
          fc.oneof(
            { maxDepth: 4, depthSize: "large" },
            unstocked,
            other,
            tie("search").map(({ text, shows }) => ({ text: `(${text})`, shows })),
          ),
          minus,
        )
        .map(([built, sign]) => (sign ? negated(built) : built)),
    }));
    fc.assert(
      fc.property(searches, ({ text, shows }) => {
        expect(displayOptionsOf(read(text)).unstockedShown, text).toBe(shows.includes(true));
      }),
      {
        ...runs(300),
        examples: [
          [{ text: "shock -(include:unstocked order:cmc)", shows: [false] }],
          [{ text: "shock -(-include:unstocked order:cmc)", shows: [true] }],
        ],
      },
    );
  });
});

describe("deeply nested brackets (#905)", () => {
  // A reader that calls itself once a bracket overflows the call stack at 50,000.
  const DEPTHS = [0, 1, 2, 1_000, 10_000, 50_000, 50_000, 100_000];

  it("read at any depth, open or closed", () => {
    const count = (text: string, what: string) => text.split(what).length - 1;
    fc.assert(
      fc.property(
        fc.constantFrom(...DEPTHS),
        fc.array(fc.constantFrom("(", "-(", "a (", "a or ("), { minLength: 1, maxLength: 4 }),
        fc.constantFrom("bolt", '"bolt'),
        fc.constantFrom("closed", "one short", "half open", "all open"),
        (depth, openers, inside, ending) => {
          const opened = openers.join("").repeat(Math.ceil(depth / openers.length));
          const opens = count(opened, "(");
          const left = { closed: 0, "one short": 1, "half open": opens >> 1, "all open": opens };
          const quoted = inside.startsWith('"');
          const missing = quoted ? opens : Math.min(left[ending], opens);
          const text = opened + inside + ")".repeat(opens - Math.min(left[ending], opens));
          for (const reading of [readSyntax(text), readAnyLength(text)] as SyntaxReading[]) {
            expect(reading.brackets.length).toBe(opens);
            expect(reading.unclosed === (quoted ? '"' : "") + ")".repeat(missing)).toBe(true);
            expect(reading.terms.length).toBe(count(opened, "a") + 1);
            // Down to the innermost term, with the minus signs over it.
            let part = reading.root!;
            let negated = part.negated;
            while (part.type === "group") {
              part = part.parts.at(-1)!;
              negated = negated !== part.negated;
            }
            expect(part.value.startsWith("bolt")).toBe(true);
            expect(negated).toBe(count(opened, "-") % 2 === 1);
          }
        },
      ),
      {
        ...runs(12),
        examples: [
          [50_000, ["("], "bolt", "closed"],
          [50_000, ["("], "bolt", "all open"],
        ],
      },
    );
  });
});

describe("a NUL character in a search (#551)", () => {
  const MESSAGE = "A search can't include a NUL character (U+0000); this one does.";
  // Fails the test when the search asks the database for anything.
  const noDatabase = new Proxy({} as Db, {
    get: (_, name) => {
      throw new Error(`the search read ${String(name)} of the database`);
    },
  });

  it("refuses the search for it, whatever else it holds, and asks the database nothing", async () => {
    const text = fc.oneof(
      fc.string({ unit: "binary", maxLength: 30 }),
      fc.constantFrom("bolt", "lang:ja", 'o:"', "o:/", "t:elf (", "a".repeat(999)),
      fc.constantFrom("a".repeat(1000), "🔥".repeat(1001), "t:elf ".repeat(850)),
    );
    await fc.assert(
      fc.asyncProperty(text, text, async (before, after) => {
        const searched = `${before}\0${after}`;
        const refused = { ok: false, message: MESSAGE };
        expect(readSearch(searched)).toEqual({ ...refused, reason: "nul-character" });
        expect(await search(noDatabase, { text: searched })).toEqual({
          ...refused,
          refusal: "nul-character",
          warnings: [],
        });
      }),
      {
        ...runs(200),
        examples: [
          ["bolt", ""],
          ["a".repeat(1000), ""],
          ["lang:ja", ""],
        ],
      },
    );
  });

  it("is the only thing refused so", () => {
    const text = fc.oneof(
      fc.string({ unit: "binary" }),
      fc.constantFrom("\u0001", "\\u0000", "\\0", "bolt\u0001", "%00", "␀", "0"),
      fc.integer({ min: 990, max: 1010 }).map((length) => "a".repeat(length)),
    );
    fc.assert(
      fc.property(text, (typed) => {
        const searched = typed.replaceAll("\0", "");
        expect(readSearch(searched)).not.toMatchObject({ reason: "nul-character" });
      }),
      runs(200),
    );
    expect(only("\\u0000").value).toBe("\\u0000");
  });
});
