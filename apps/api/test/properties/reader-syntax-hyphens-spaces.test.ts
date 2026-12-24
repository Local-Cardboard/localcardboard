import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { marksAsRead } from "@/db/fold";
import { canonicalValue, valueAsRead } from "@/lib/search/words";
import { asked, meaning, only, read } from "./reader-syntax-helpers";
import { runs } from "./runs";

// A non-breaking hyphen, which Scryfall reads as a hyphen that joins no other.
const NON_BREAKING = "\u2011";

// Each run of hyphens as em dashes, two hyphens each from the left, and a hyphen left over.
const paired = (run: string) => "—".repeat(run.length >> 1) + "-".repeat(run.length % 2);
const asDashes = (text: string) => text.replace(/-+/g, paired);

const joined = (pieces: readonly string[], maxLength: number) =>
  fc.array(fc.constantFrom(...pieces), { minLength: 1, maxLength }).map((parts) => parts.join(""));

describe("two hyphens together", () => {
  it("read as an em dash everywhere but in a colour word's value (#581)", () => {
    const text = joined(
      [
        ...["-", "--", "--", "---", "a", "blex", " ", " ", "(", ")", "flavor", "flavor", "text:"],
        ...["o:", "is:foil", "is:surge", "t:elf", "x", "pow>", "1", "or", "drag<", "s:", '"', "!"],
      ],
      8,
    );
    const dashed = (reading: ReturnType<typeof meaning>) => asDashes(JSON.stringify(reading));
    fc.assert(
      fc.property(text, (typed) => {
        expect(dashed(meaning(typed))).toBe(dashed(meaning(asDashes(typed))));
      }),
      {
        ...runs(500),
        examples: [["t:pest --blex"], ["flavor--text:x"], ["is:surge--foil"], ["--(blex)"]],
      },
    );
  });
});

describe("a non-breaking hyphen", () => {
  // A search's reading, where the text of what was skipped shows a hyphen as typed.
  const shown = (typed: string) => {
    const { text: _, skipped, ...reading } = read(typed);
    const plain = (text: string) => text.replaceAll(NON_BREAKING, "-");
    return { ...reading, skipped: skipped.map((part) => ({ ...part, text: plain(part.text) })) };
  };

  it("reads exactly as a hyphen where no other hyphen is beside it (#616)", () => {
    const text = joined(
      [
        ...["-", "-", "-t:goblin", "flavor-text:x", "is:surge-foil", "pow>-1", "lim-dul", "-1"],
        ...['"lim-dul"', "o:/a-b/", "-(", ")", " ", " ", "c:r-g", "st:duel-deck", "--", "x", "a"],
        ...["o:'-'", NON_BREAKING.repeat(2), "cn:-", "prefer:usd-low", "is:foil-"],
      ],
      7,
    );
    fc.assert(
      fc.property(text, fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }), (typed, swap) => {
        let hyphen = 0;
        const swapped = typed.replace(/(?<![-\u2011])-(?![-\u2011])/g, () =>
          swap[hyphen++ % swap.length] ? NON_BREAKING : "-",
        );
        expect(shown(swapped), JSON.stringify(swapped)).toEqual(shown(typed));
      }),
      {
        ...runs(400),
        examples: [
          ["t:elf -t:goblin", Array.from({ length: 30 }, () => true)],
          ["flavor-text:x is:surge-foil pow>-1", Array.from({ length: 30 }, () => true)],
        ],
      },
    );
  });

  // Runs of one to four hyphens of both kinds.
  const run = fc.oneof(
    fc.constantFrom(NON_BREAKING.repeat(2), `-${NON_BREAKING}`, `${NON_BREAKING}-`, "--", "-"),
    fc.string({ unit: fc.constantFrom("-", NON_BREAKING), minLength: 1, maxLength: 4 }),
  );
  const asHyphens = (text: string) => text.replaceAll(NON_BREAKING, "-");

  it("pairs with no hyphen into an em dash (LOC-27)", () => {
    const typed = fc.string({ unit: fc.constantFrom("-", "-", NON_BREAKING, "a"), maxLength: 8 });
    fc.assert(
      fc.property(typed, (value) => {
        const read = value.split(NON_BREAKING).map(asDashes).join("-");
        expect(marksAsRead(value)).toBe(read);
      }),
      { ...runs(200), examples: [[`-${NON_BREAKING}`], [NON_BREAKING.repeat(2)]] },
    );
  });

  it("may stand in a word's name with others, where two plain hyphens make a name word", () => {
    const names = fc.constantFrom(
      ...([
        ["flavor", "text", "ft"],
        ["set", "type", "st"],
        ["full", "oracle", "fo"],
        ["key", "word", "kw"],
        ["oracle", "tag", "function"],
        ["lang", "uage", "lang"],
      ] as const),
    );
    fc.assert(
      fc.property(names, run, ([start, end, word], hyphens) => {
        const term = only(`${start}${hyphens}${end}:en`);
        if (hyphens.includes("--")) {
          expect(term.word).toBe("name");
          expect(asHyphens(term.value)).toBe(asHyphens(`${start}${hyphens}${end}:en`));
        } else {
          expect(term).toMatchObject({ word, value: "en" });
        }
      }),
      { ...runs(100), examples: [[["flavor", "text", "ft"], NON_BREAKING.repeat(2)]] },
    );
  });

  it("is dropped with others from a value, though two plain hyphens end an is: value", () => {
    const values = fc.constantFrom(
      ...([
        ["is", "surge", "foil", "surgefoil"],
        ["is", "extended", "art", "extended"],
        ["frame", "show", "case", "showcase"],
        ["frame", "extended", "art", "extendedart"],
        ["st", "duel", "deck", "duel_deck"],
        ["layout", "modal", "dfc", "modal_dfc"],
        ["prefer", "usd", "low", "usd-low"],
        ["in", "duel", "deck", ""],
        ["s", "d", "tk", ""],
      ] as const),
    );
    const place = fc.constantFrom("start", "middle", "middle", "end");
    fc.assert(
      fc.property(values, place, run, ([word, start, end, canonical], where, hyphens) => {
        const left = { start: "", middle: start, end: start + end }[where];
        const right = { start: start + end, middle: end, end: "" }[where];
        const [term, ...others] = read(`${word}:${left}${hyphens}${right}`).terms;
        const pair = hyphens.indexOf("--");
        if (word === "is" && pair !== -1) {
          // The value ends before the two hyphens, unless they start it.
          const kept = left + hyphens.slice(0, pair);
          const rest = hyphens.slice(pair) + right;
          expect(asHyphens(term!.value)).toBe(asHyphens(kept || rest));
          expect(others.map(({ value }) => asHyphens(value))).toEqual(
            kept ? [asHyphens(rest)] : [],
          );
          return;
        }
        expect(others).toEqual([]);
        if (canonical === "") expect(valueAsRead(word, term!.value)).toBe(start + end);
        else {
          expect(canonicalValue(word, term!.value)).toBe(canonical);
          expect(term!.treatment).toEqual({ kind: "searched" });
        }
      }),
      {
        ...runs(300),
        examples: [
          [["is", "surge", "foil", "surgefoil"], "middle", NON_BREAKING.repeat(2)],
          [["is", "surge", "foil", "surgefoil"], "middle", "--"],
        ],
      },
    );
  });

  it("is dropped from a colour word's value, beside a plain hyphen or not", async () => {
    const values = fc.constantFrom(
      ...([
        ["c", "r", "g"],
        ["id", "azo", "rius"],
        ["produces", "w", "u"],
      ] as const),
    );
    await fc.assert(
      fc.asyncProperty(values, run, async ([word, start, end], hyphens) => {
        const plain = await asked(`${word}:${start}${end}`);
        expect(await asked(`${word}:${start}${hyphens}${end}`)).toEqual(plain);
      }),
      runs(100),
    );
  });

  it("is one minus sign however many stand before a term, where two plain hyphens are none", () => {
    fc.assert(
      fc.property(run, fc.constantFrom("t:elf", "o:draw", "blex", "s:lea"), (hyphens, typed) => {
        const term = only(hyphens + typed);
        const minus = !hyphens.startsWith("--");
        expect(term.negated).toBe(minus);
        const after = minus ? hyphens.slice(1) : hyphens;
        const isName = typed === "blex" || after.includes("--");
        expect(term.word).toBe(isName ? "name" : typed.split(":")[0]);
        expect(asHyphens(term.value)).toBe(isName ? asHyphens(after + typed) : typed.split(":")[1]);
      }),
      {
        ...runs(100),
        examples: [
          [NON_BREAKING.repeat(2), "blex"],
          ["--", "blex"],
        ],
      },
    );
  });
});

describe("a space", () => {
  // What Scryfall reads as a space, a zero-width one among them, one character each.
  const SPACES = [
    ...["\u200b", "\u200b", "\u200b", "\u00a0", "\u3000", "\t", "\n", "\u2009", "\u202f"],
    ...["\ufeff", "\u2028"],
  ];

  it("may be any of Scryfall's outside quotes and patterns, a zero-width one too (LOC-31)", async () => {
    const piece = fc.constantFrom(
      ...["bolt", "goblin", "-goblin", "t:elf", "c:r", "-c:wu", "or", "and", "or", "(", "-(", ")"],
      ...["order:cmc", "++", "unique:art", "include:extras", '"a b"', "o:'x y'", "o:/a b/", "-"],
      ...["pow>1", "pow>er", "cn:84a", "t:", "mv=", "is:foil.x", "drag<", "!shock", "s>ro/e/"],
      ...["xyz:1", 't>"gob lin"', "protection:"],
    );
    // One to three spaces as typed plainly, with what each is swapped for.
    const gap = fc.array(fc.constantFrom(" ", ...SPACES), { minLength: 1, maxLength: 3 });
    const outer = fc.oneof(fc.constant([]), gap);
    const pieces = fc.array(fc.tuple(piece, gap), { minLength: 1, maxLength: 6 });
    // A quote inside a comparison that makes a name word is ordinary text, spaces too.
    const plain = (text: string) => text.replace(/[^\S ]|\u200b/g, " ");
    await fc.assert(
      fc.asyncProperty(outer, pieces, outer, async (start, middle, end) => {
        const swapped = [
          ...start,
          ...middle.flatMap(([typed, spaces], i) =>
            i === middle.length - 1 ? [typed] : [typed, ...spaces],
          ),
          ...end,
        ].join("");
        const typed = plain(swapped);
        const readings = [swapped, typed].map((text) => {
          const { text: _, skipped, ...reading } = read(text);
          return { ...reading, skipped: skipped.map((of) => ({ ...of, text: plain(of.text) })) };
        });
        expect(readings[0], JSON.stringify(swapped)).toEqual(readings[1]);
        expect(await asked(swapped)).toEqual(await asked(typed));
      }),
      {
        ...runs(300),
        examples: [
          [
            [],
            [
              ["bolt", ["\u200b"]],
              ["or", ["\u200b"]],
              ["goblin", [" "]],
            ],
            [],
          ],
          [
            [],
            [
              ["t:elf", ["\u200b"]],
              ["c:r", [" "]],
            ],
            ["\u200b"],
          ],
        ],
      },
    );
  });

  it("is not U+0085, which stays in the word (#633)", () => {
    const words = fc.array(fc.constantFrom("bolt", "or", "x", "gob"), {
      minLength: 2,
      maxLength: 4,
    });
    fc.assert(
      fc.property(words, (parts) => {
        const text = parts.join("\u0085");
        expect(only(text)).toMatchObject({ word: "name", value: text });
      }),
      runs(50),
    );
  });
});
