import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { DeckEntry, DeckSection } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { runs } from "./runs";

function read(text: string) {
  const result = readPastedDeck(text);
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

const spaces = (most: number) =>
  fc.oneof(
    { weight: 4, arbitrary: fc.constant(1) },
    { weight: 1, arbitrary: fc.integer({ min: 1, max: most }) },
  );
const gap = fc
  .tuple(spaces(2_000), fc.constantFrom(" ", " ", "\t"))
  .map(([count, space]) => space.repeat(count));
const maybeGap = fc.oneof(fc.constant(""), gap);

// Written out here, not read from the reader's own table, which could hold a mistake.
const HEADERS: [string, DeckSection][] = [
  ["Deck", "main"],
  ["Mainboard", "main"],
  ["Main", "main"],
  ["Commander", "commander"],
  ["Commanders", "commander"],
  ["Companion", "companion"],
  ["Companions", "companion"],
  ["Signature Spell", "signature_spell"],
  ["Signature Spells", "signature_spell"],
  ["Sideboard", "sideboard"],
  ["Maybeboard", "maybe"],
  ["Considering", "maybe"],
  ["Attractions", "attractions"],
  ["Stickers", "stickers"],
  ["Contraptions", "contraptions"],
  ["Planes", "planes"],
  ["Schemes", "schemes"],
  ["Tokens", "tokens"],
];
const inSomeCase = (text: string) => fc.constantFrom(text, text.toUpperCase(), text.toLowerCase());
const header = fc.constantFrom(...HEADERS).chain(([name, section]) =>
  fc.record({
    section: fc.constant(section),
    name: inSomeCase(name),
    beforeColon: maybeGap,
    colon: fc.constantFrom("", ":"),
    count: fc.option(fc.tuple(maybeGap, fc.nat({ max: 200 }))),
    lastColon: fc.constantFrom("", ":"),
  }),
);
type Header = typeof header extends fc.Arbitrary<infer T> ? T : never;
const written = ({ name, beforeColon, colon, count, lastColon }: Header) =>
  name + beforeColon + colon + (count ? `${count[0]}(${count[1]})${lastColon}` : "");

// The processor time one call takes, in microseconds: unlike a clock, it doesn't run on
// while a busy machine gives this thread no turn.
function cost(work: () => unknown): number {
  const start = process.threadCpuUsage();
  work();
  const { user, system } = process.threadCpuUsage(start);
  return user + system;
}

// Whether a text four times as long takes about four times the work, each time it grows.
// Work that grows with the square of the length takes sixteen times. This clock moves in
// steps, so a few milliseconds can read as none, and any shorter work counts as this much.
const LEAST_US = 4_000;
const MOST_GROWTH = 10;
function growthPastLinear(textOf: (length: number) => string): string | undefined {
  let before = LEAST_US;
  for (let length = 48; length <= 49_152; length *= 4) {
    const text = textOf(length);
    const most = MOST_GROWTH * before;
    let took = Infinity;
    // Read it again only when it looks slow, as the first read also compiles the reader.
    for (let tries = 0; tries < 4 && took > most; tries++) {
      took = Math.min(
        took,
        cost(() => readPastedDeck(text)),
      );
    }
    if (took > most)
      return `${length} characters took ${took} us, after ${before} us for a quarter`;
    before = Math.max(took, LEAST_US);
  }
  return undefined;
}

describe("a pasted line", () => {
  it("takes work in step with its length, whatever it repeats", () => {
    const token = fc.constantFrom(
      ...[" ", "\t", "(", ")", "[", "]", "^", "*", "{", "}", ":", ",", "1", "a", "m21"],
    );
    // Each kind of line beside what can repeat in it, and any repeat after any start.
    const repeats = fc.oneof(
      fc.record({
        start: fc.constantFrom("A", "Sideboard", "Sideboard (1)"),
        repeated: fc.constantFrom(" ", " ", "\t", ":", "(1)"),
      }),
      fc.record({
        start: fc.constantFrom("1 a", "SB: 1 a", "1 a (m21) 1"),
        repeated: fc.constantFrom(" ", "(", " (a) ", " ^x^", "^", "[", " *F*"),
      }),
      fc.record({
        start: fc.constantFrom("1 a [", "1 a [Commander"),
        repeated: fc.constantFrom("{", "{", "{}", ",", " "),
      }),
      fc.record({
        start: fc.constantFrom("", "A", "1 a", "1 a [", "1 a ("),
        repeated: fc.array(token, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("")),
      }),
    );
    const end = fc.constantFrom("", "!", "!", "]", ")", "^", ":x", "*F*", " [Burn]");
    fc.assert(
      fc.property(repeats, end, ({ start, repeated }, end) => {
        expect(
          growthPastLinear(
            (length) => start + repeated.repeat(Math.ceil(length / repeated.length)) + end,
          ),
        ).toBeUndefined();
      }),
      {
        ...runs(120),
        endOnFailure: true,
        // The lines that took seconds before #921.
        examples: [
          [{ start: "A", repeated: " " }, "!"],
          [{ start: "1 a", repeated: " " }, "!"],
          [{ start: "1 a", repeated: " ^x^" }, "!"],
          [{ start: "1 a", repeated: "(" }, ""],
          [{ start: "1 a [", repeated: "{" }, "]"],
        ],
      },
    );
  });

  it("is a header exactly when it is a board's name, its spaces, colons and count aside", () => {
    const spoiler = fc.constantFrom("!", "x", "1", "(", "(x)", ": x", "-");
    fc.assert(
      fc.property(header, fc.option(spoiler), (line, spoiled) => {
        const text = written(line) + (spoiled ?? "");
        const { entries, leftOut } = read(`${text}\n1 Shock`);
        expect(entries).toEqual([
          { section: spoiled === null ? line.section : "main", quantity: 1, name: "Shock" },
        ]);
        expect(leftOut).toHaveLength(spoiled === null ? 0 : 1);
      }),
      runs(300),
    );
  });

  it("gives back the quantity, name, set, number, finish and board it was written with", () => {
    const name = fc.oneof(
      fc
        .array(fc.constantFrom("Shock", "of", "the", "Lim-Dûl's", "//", "+2", "(Used)", "_____"), {
          minLength: 1,
          maxLength: 5,
        })
        .map((words) => words.join(" ")),
      fc.constantFrom("B.F.M. (Big Furry Monster)", "Hazmat Suit (Used)", "Janosch (2000)", "1996"),
    );
    const card = fc.record({
      sideboard: fc.constantFrom("", "", "", "SB: ", "sb:"),
      quantity: fc.integer({ min: 1, max: 999 }),
      times: fc.constantFrom("", "x", "X"),
      name,
      printing: fc.option(
        fc.record({
          set: fc.constantFrom("M21", "m21", "PLST", "4ED", "one"),
          number: fc.option(fc.constantFrom("159", "159★", "S304", "KTK-12", "a", "(1)")),
        }),
      ),
      finish: fc.option(fc.constantFrom("F", "f", "E", "e")),
      category: fc.option(
        fc.record({
          text: fc.constantFrom(
            "Burn",
            "Ramp,Removal",
            "Sideboard",
            "Commander",
            "Draw,Maybeboard",
          ),
          flags: fc.constantFrom("", "{top}", "{noDeck}{noPrice}", "{", "}", "{{x}"),
        }),
      ),
      tags: fc.array(fc.constantFrom("^Have,#37d67a^", "^^", "^x^"), { maxLength: 3 }),
      gaps: fc.array(gap, { minLength: 8, maxLength: 8 }),
    });
    fc.assert(
      fc.property(card, (parts) => {
        const { sideboard, quantity, times, printing, finish, category, tags, gaps } = parts;
        const line = [
          `${sideboard}${quantity}${times}${gaps[0]}${parts.name}`,
          printing && `${gaps[1]}(${printing.set})`,
          printing?.number && `${gaps[2]}${printing.number}`,
          finish && `${gaps[3]}*${finish}*`,
          category && `${gaps[4]}[${category.text}${category.flags}]`,
          ...tags.map((tag, n) => `${gaps[5 + n]}${tag}`),
        ];
        // An unclosed "{" stays, as does a "}" with none open, so the name beside it is no
        // board's.
        const closed =
          category !== null && ["", "{top}", "{noDeck}{noPrice}", "{{x}"].includes(category.flags);
        const board = category && closed ? category.text.split(",").at(-1)! : "";
        const boards: Record<string, DeckSection> = {
          Sideboard: "sideboard",
          Commander: "commander",
          Maybeboard: "maybe",
        };
        const finishes: Record<string, DeckEntry["finish"]> = { f: "foil", e: "etched" };
        expect(read(line.filter((part) => part !== null).join("")).entries).toEqual([
          {
            section: sideboard ? "sideboard" : (boards[board] ?? "main"),
            quantity,
            name: parts.name,
            ...(printing && { setCode: printing.set }),
            ...(printing?.number && { collectorNumber: printing.number }),
            ...(finish && { finish: finishes[finish.toLowerCase()] }),
          },
        ]);
      }),
      runs(300),
    );
  });

  it("names a board by a category with each {flag} taken out of it", () => {
    const part = fc
      .array(
        fc.constantFrom(..."{}", "{top}", "{", "side", "board", "Sideboard", "Commander", " ", "x"),
        { maxLength: 8 },
      )
      .map((tokens) => tokens.join(""));
    // Each "{" up to the next "}", one character at a time.
    const withoutFlags = (text: string) => {
      let kept = "";
      for (let at = 0; at < text.length; at++) {
        const close = text[at] === "{" ? text.indexOf("}", at) : -1;
        if (close < 0) kept += text[at];
        else at = close;
      }
      return kept;
    };
    fc.assert(
      fc.property(fc.array(part, { minLength: 1, maxLength: 3 }), (parts) => {
        const category = parts.join(",");
        fc.pre(category !== "");
        const named = parts
          .map((text) => withoutFlags(text).trim().toLowerCase())
          .find((name) => name === "sideboard" || name === "commander");
        expect(read(`1 Shock [${category}]`).entries[0]).toEqual({
          section: named ?? "main",
          quantity: 1,
          name: "Shock",
        });
      }),
      {
        ...runs(400),
        examples: [[["Commander{top}"]], [["{{{Commander"]], [["x", "{a}Side{b}board"]]],
      },
    );
  });
});

// How many array elements the work looks at. Looking back over every entry for each line
// shows here as work that grows with the square of the list, on any machine.
function elementsVisited(work: () => unknown): number {
  let visited = 0;
  const prototype = Array.prototype as unknown as Record<
    string,
    (this: unknown[], ...args: unknown[]) => unknown
  >;
  const own: [string, (typeof prototype)[string]][] = [];
  const replace = (
    name: string,
    count: (list: unknown[], args: unknown[], result: unknown) => number,
  ) => {
    const original = prototype[name]!;
    own.push([name, original]);
    prototype[name] = function (...args) {
      const length = this.length;
      const result = original.apply(this, args);
      visited += count({ length } as unknown[], args, result);
      return result;
    };
  };
  const all = (list: unknown[]) => list.length;
  const upTo = (list: unknown[], _: unknown[], place: unknown) =>
    (place as number) < 0 ? list.length : (place as number) + 1;
  for (const name of ["filter", "map", "flatMap", "forEach", "reduce", "every", "shift", "unshift"])
    replace(name, all);
  // These can stop early, but on these lists a match is rare or last.
  for (const name of ["some", "find", "includes"]) replace(name, all);
  for (const name of ["indexOf", "findIndex"]) replace(name, upTo);
  replace("splice", (list, [start]) => list.length - Number(start));
  try {
    work();
  } finally {
    for (const [name, original] of own) prototype[name] = original;
  }
  return visited;
}

interface Card {
  quantity: number;
  name: string;
  set?: "M21" | "LEA";
  // The board its own category or "SB:" names, which its block and header don't change.
  own?: "sideboard" | "commander" | "maybe";
}
interface Block {
  header?: [string, DeckSection];
  // A header can also stand in the middle of a block.
  lines: (Card | [string, DeckSection])[];
}

const line = ({ quantity, name, set, own }: Card) =>
  `${own === "sideboard" ? "SB: " : ""}${quantity} ${name}${set ? ` (${set}) 1` : ""}` +
  (own === "commander" ? " [Commander{top}]" : own === "maybe" ? " [Maybeboard]" : "");
const textOf = (blocks: Block[]) =>
  blocks
    .map(({ header: head, lines }) =>
      [
        ...(head ? [head[0]] : []),
        ...lines.map((each) => (Array.isArray(each) ? each[0] : line(each))),
      ].join("\n"),
    )
    .join("\n\n");

const entryOf = ({ quantity, name, set }: Card, section: DeckSection): DeckEntry => ({
  section,
  quantity,
  name,
  ...(set && { setCode: set, collectorNumber: "1" }),
});

// Where each card goes, by the plain rules, looking back over every entry each time.
function placed(blocks: Block[]): DeckEntry[] {
  const optional: DeckSection[] = ["maybe", "tokens", "planes", "schemes"];
  const entries: DeckEntry[] = [];
  let section: DeckSection = "main";
  let underHeader = false;
  let inSection = 0;
  for (const { header: head, lines } of blocks) {
    const cards = lines.filter((each): each is Card => !Array.isArray(each) && !each.own);
    let first = true;
    for (const each of [...(head ? [head] : []), ...lines]) {
      if (Array.isArray(each)) {
        section = each[1];
        [underHeader, inSection, first] = [true, 0, false];
      } else if (each.own) {
        entries.push(entryOf(each, each.own));
      } else {
        if (first && inSection > 0) {
          const commander =
            entries.every((entry) => entry.section !== "commander") &&
            cards.length <= 2 &&
            cards.every(({ quantity }) => quantity === 1);
          if (section === "main") section = "sideboard";
          else if (underHeader && !optional.includes(section))
            section = commander ? "commander" : "main";
          [underHeader, inSection] = [false, 0];
        }
        first = false;
        entries.push(entryOf(each, section));
        inSection++;
      }
    }
  }
  return entries;
}

// Each companion line's copies taken off one sideboard line of the same card.
function withoutRepeats(entries: DeckEntry[]): DeckEntry[] {
  const same = (a: DeckEntry, b: DeckEntry) =>
    JSON.stringify({ ...a, section: "", quantity: 0 }) ===
    JSON.stringify({ ...b, section: "", quantity: 0 });
  const companions = entries.filter(({ section }) => section === "companion");
  return entries.flatMap((entry) => {
    if (entry.section !== "sideboard") return [entry];
    const repeat = companions.findLastIndex((companion) => same(companion, entry));
    const taken = repeat < 0 ? 0 : companions.splice(repeat, 1)[0]!.quantity;
    return entry.quantity > taken ? [{ ...entry, quantity: entry.quantity - taken }] : [];
  });
}

const BOARD_ORDER: DeckSection[] = [
  ...(["main", "commander", "companion", "signature_spell", "sideboard"] as const),
  ...(["attractions", "stickers", "contraptions", "maybe", "tokens", "planes", "schemes"] as const),
];
const byBoard = (entries: DeckEntry[]) =>
  BOARD_ORDER.flatMap((section) => entries.filter((entry) => entry.section === section));

describe("a pasted list", () => {
  const someHeader = fc.constantFrom(
    ...HEADERS,
    ...HEADERS.filter(([, section]) => section === "sideboard" || section === "companion"),
  );
  const card: fc.Arbitrary<Card> = fc.record(
    {
      quantity: fc.constantFrom(1, 1, 1, 2, 3),
      name: fc.constantFrom("Lurrus", "Shock", "Forest"),
      set: fc.constantFrom("M21" as const, "LEA" as const),
      own: fc.constantFrom("sideboard" as const, "commander" as const, "maybe" as const),
    },
    { requiredKeys: ["quantity", "name"] },
  );
  const plainCard = card.map(({ own: _own, ...rest }) => rest);
  const block: fc.Arbitrary<Block> = fc.record(
    {
      header: someHeader,
      lines: fc.array(
        fc.oneof(
          { weight: 8, arbitrary: plainCard },
          { weight: 2, arbitrary: card },
          { weight: 1, arbitrary: someHeader },
        ),
        { minLength: 1, maxLength: 4 },
      ),
    },
    { requiredKeys: ["lines"] },
  );

  it("puts each card on its header's board, or the board its block's place gives it", () => {
    let guessed = 0;
    fc.assert(
      fc.property(fc.array(block, { maxLength: 8 }), (blocks) => {
        const expected = placed(blocks);
        if (blocks.some(({ header: head }, n) => !head && blocks[n - 1]?.header)) guessed++;
        expect(read(textOf(blocks)).entries).toEqual(byBoard(withoutRepeats(expected)));
      }),
      runs(500),
    );
    expect(guessed).toBeGreaterThan(20);
  });

  it("looks at each card a few times at most, however many blocks or companions it has", () => {
    const shapes = fc.record({
      cards: fc.integer({ min: 200, max: 1_000 }),
      blockSize: fc.constantFrom(1, 1, 2, 5, 1_000),
      headers: fc.constantFrom(
        [],
        ["Commander"],
        ["Companion", "Sideboard"],
        ["Sideboard", "Companion"],
      ),
      // The boards under two headers hold the same cards, or none the same.
      repeated: fc.boolean(),
    });
    fc.assert(
      fc.property(shapes, ({ cards, blockSize, headers, repeated }) => {
        const boards = headers.length === 0 ? [""] : headers;
        const each = Math.floor(cards / boards.length);
        const text = boards
          .map((head, board) => {
            const names = Array.from(
              { length: each },
              (_, n) =>
                `1 ${repeated ? "c" : `b${board}c`}${n}${n % blockSize === blockSize - 1 ? "\n" : ""}`,
            );
            return [head, ...names].join("\n");
          })
          .join("\n");
        expect(elementsVisited(() => read(text))).toBeLessThan(30 * cards + 1_000);
      }),
      {
        ...runs(40),
        examples: [
          [{ cards: 1_000, blockSize: 1, headers: [], repeated: false }],
          [{ cards: 1_000, blockSize: 1_000, headers: ["Companion", "Sideboard"], repeated: true }],
          [
            {
              cards: 1_000,
              blockSize: 1_000,
              headers: ["Companion", "Sideboard"],
              repeated: false,
            },
          ],
        ],
      },
    );
  });

  // The rules and companion pairs a deck list may hold: 1,000 entries, 1,000 lines left out.
  const near = (limit: number) => fc.integer({ min: limit - 2, max: limit + 2 });
  const nearLimit = fc.record({
    pairs: fc.oneof(fc.constant(0), near(500), near(1_000)),
    cards: fc.oneof(fc.constant(0), near(500), near(1_000)),
    unparsed: fc.oneof(fc.constant(0), near(1_000)),
    others: fc.constantFrom("", "// a note\n", "\n\n", "About\nName My Deck\n"),
    // Where a NUL stands, as a part of the text, or nowhere.
    nul: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { freq: 6 }),
  });
  type NearLimit = typeof nearLimit extends fc.Arbitrary<infer T> ? T : never;
  const listOf = ({ pairs, cards, unparsed, others, nul }: NearLimit) => {
    const lines = (count: number, of: (n: number) => string) =>
      Array.from({ length: count }, (_, n) => of(n));
    const text = [
      ...lines(cards, (n) => `1 m${n}`),
      others,
      ...lines(unparsed, (n) => `what is ${n}`),
      "Companion",
      ...lines(pairs, (n) => `1 c${n}`),
      others,
      "Sideboard",
      ...lines(pairs, (n) => `1 c${n}`),
    ].join("\n");
    if (nul === null) return text;
    const at = Math.floor(nul * text.length);
    return `${text.slice(0, at)}\0${text.slice(at)}`;
  };

  it("is refused exactly when it holds a NUL, over 1,000 entries or over 1,000 unparsed lines", () => {
    fc.assert(
      fc.property(nearLimit, (list) => {
        const result = readPastedDeck(listOf(list));
        // A NUL is named first, as the player can't see it.
        if (list.nul !== null) {
          expect(result).toMatchObject({ ok: false, message: expect.stringContaining("NUL") });
          return;
        }
        expect(result.ok).toBe(list.cards + list.pairs <= 1_000 && list.unparsed <= 1_000);
        if (result.ok) expect(result.deck.entries).toHaveLength(list.cards + list.pairs);
      }),
      runs(60),
    );
  });

  // The times the reader runs a regular expression, as it does at least once for each line.
  function patternsRun(work: () => unknown): number {
    const original = RegExp.prototype.exec;
    let count = 0;
    RegExp.prototype.exec = function (text) {
      count++;
      return original.call(this, text);
    };
    try {
      work();
    } finally {
      RegExp.prototype.exec = original;
    }
    return count;
  }

  it("is read no further than the line that takes it past a limit", () => {
    const over = fc.record({
      kind: fc.constantFrom("cards", "unparsed"),
      others: fc.constantFrom("", "// a note", "Sideboard", "About\nName My Deck"),
      more: fc.integer({ min: 1, max: 3_000 }),
    });
    fc.assert(
      fc.property(over, ({ kind, others, more }) => {
        // A card can be a companion's repeat, so 2,000 cards can still make 1,000 entries.
        const most = kind === "cards" ? 2_000 : 1_000;
        const each = kind === "cards" ? "1 Shock\n" : "what is this\n";
        const upTo = `${others}\n${each.repeat(most + 1)}`;
        const readUpTo = patternsRun(() => expect(readPastedDeck(upTo).ok).toBe(false));
        const readAll = patternsRun(() =>
          expect(readPastedDeck(upTo + each.repeat(more)).ok).toBe(false),
        );
        expect(readUpTo).toBeGreaterThan(most);
        expect(readAll).toBe(readUpTo);
      }),
      runs(15),
    );
  });
});
