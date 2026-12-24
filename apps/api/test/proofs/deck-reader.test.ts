import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { writtenCards } from "@/db/written-cards";
import {
  deckListShape,
  MAX_ENTRIES,
  OPTIONAL_SECTIONS,
  type DeckEntry,
  type DeckList,
} from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";
import moxfieldDeck from "../fixtures/moxfield-deck.json";
import { fixtureLines, full, lists } from "./deck-cases";

// Runs the real paste reader (src/lib/deck/read-paste.ts), Moxfield reader
// (src/lib/moxfield/read-deck.ts) and deck list shape (src/lib/deck/deck-list.ts) on every
// input of a small domain.

function read(lines: readonly string[]): DeckList {
  const result = readPastedDeck(lines.join("\n"));
  if (!result.ok) {
    const start = lines.slice(0, 20).join("\n");
    throw new Error(`${result.message}\n${start}`);
  }
  return result.deck;
}

// Every string of up to `most` of these characters.
function* strings(alphabet: string, most: number, from = ""): Generator<string> {
  yield from;
  if (from.length === most) return;
  for (const letter of alphabet) yield* strings(alphabet, most, from + letter);
}

function* batches<T>(items: Iterable<T>, size: number): Generator<T[]> {
  let batch: T[] = [];
  for (const item of items) {
    batch.push(item);
    if (batch.length === size) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

describe("a pasted card line", () => {
  // The characters that steer readCardLine, a letter it reads as a finish and one it doesn't.
  const STEERING = "1xaF ()*[]^,{";

  function checkNames(lines: Iterable<string>): number {
    let count = 0;
    for (const batch of batches(lines, MAX_ENTRIES)) {
      const { entries, leftOut } = read(batch);
      if (entries.length + leftOut.length !== batch.length) throw new Error("a line was lost");
      count += batch.length;
      for (const { name, setCode, collectorNumber } of entries) {
        const isRead =
          name !== "" &&
          name === name.trim() &&
          (collectorNumber === undefined || (setCode !== undefined && collectorNumber !== "")) &&
          (setCode === undefined || /^(?=.*[a-z])[a-z0-9]{2,6}$/i.test(setCode));
        if (!isRead) throw new Error(JSON.stringify({ name, setCode, collectorNumber }));
      }
      // Only a line with no name at all is left unread: "1" and spaces.
      for (const { detail } of leftOut) if (detail !== "1") throw new Error(detail);
    }
    return count;
  }

  const lineOf = function* (rests: Iterable<string>) {
    for (const rest of rests) yield `1 ${rest}`;
  };

  it("always has a trimmed name, and a number only beside a set", () => {
    // Up to six of the characters, and up to seven of the nine that open or close a part.
    expect(checkNames(lineOf(strings(STEERING, full ? 6 : 3)))).toBe(full ? 5_229_043 : 2_380);
    if (full) expect(checkNames(lineOf(strings("1a (*)[]^", 7)))).toBe(5_380_840);
  }, 600_000);

  // Why a stored name reads back as written: these are the only endings the reader takes for
  // something else, and an open "[" joins a category after it. Scryfall controls the names,
  // so the next test checks the ones we hold.
  const endsAsAnotherPart = (name: string) =>
    /[\]^]$/.test(name) ||
    /\[[^\]]*$/.test(name) ||
    /\s\*[FfEe]\*$/.test(name) ||
    /\s\((?=[^)]*[A-Za-z])(?:[a-z0-9]{2,6}|[A-Z0-9]{2,6})\)(?:\s+[^\s*[\]^]+)?$/.test(name);
  const FORMS = [
    (name: string) => ({ line: `4 ${name}`, set: undefined, number: undefined, finish: undefined }),
    (name: string, set: string, number: string) => ({
      line: `4x ${name} (${set.toUpperCase()}) ${number}`,
      set: set.toUpperCase(),
      number,
      finish: undefined,
    }),
    (name: string, set: string, number: string) => ({
      line: `4 ${name} (${set}) ${number} *F*`,
      set,
      number,
      finish: "foil",
    }),
    (name: string, set: string, number: string) => ({
      line: `4x ${name} (${set}) ${number} *E* [Burn{top},Ramp] ^Have,#37d67a^ ^Want,#ff0000^`,
      set,
      number,
      finish: "etched",
    }),
    (name: string, set: string) => ({
      line: `SB: 4 ${name} (${set})`,
      set,
      number: undefined,
      finish: undefined,
    }),
  ];

  function checkRoundTrip(printings: Iterable<{ name: string; set: string; number: string }>) {
    let count = 0;
    for (const batch of batches(printings, MAX_ENTRIES)) {
      for (const form of FORMS) {
        const written = batch.map(({ name, set, number }) => ({
          name,
          ...form(name, set, number),
        }));
        const { entries } = read(written.map(({ line }) => line));
        written.forEach(({ name, line, set, number, finish }, at) => {
          const entry = entries[at];
          const same =
            entry?.quantity === 4 &&
            entry.name === name &&
            entry.setCode === set &&
            entry.collectorNumber === number &&
            entry.finish === finish;
          if (!same) throw new Error(`${line} was read as ${JSON.stringify(entry)}`);
          count++;
        });
      }
    }
    return count;
  }

  it("gives back every name that doesn't end like a set, a finish, a category or a tag", () => {
    const names = function* () {
      for (const name of strings(STEERING, full ? 5 : 2)) {
        if (name !== "" && name === name.trim() && !endsAsAnotherPart(name)) {
          yield { name, set: "m21", number: "159a" };
        }
      }
      for (const name of ["Opt *a*", "Opt *1*"]) yield { name, set: "m21", number: "1" };
      // A set's code has 2 to 6 letters and digits, one of them a letter.
      for (const set of ["ab", "1a", "a1", "abcdef", "12345a"])
        yield { name: "Opt", set, number: "1" };
    };
    expect(checkRoundTrip(names())).toBeGreaterThan(full ? 100_000 : 500);
  }, 300_000);

  it("gives back every fixture printing's name, faces, set, number and finish", () => {
    const seen = new Set<string>();
    const printings = fixtureLines()
      .map((line) => JSON.parse(line) as FixturePrinting)
      .filter(({ name, set, collector_number }) => Boolean(name && set && collector_number))
      .flatMap(({ name, set, collector_number, card_faces }) => {
        const names = [name, ...(card_faces ?? []).map((face) => face.name)];
        return names.map((each) => ({ name: each, set, number: collector_number }));
      });
    for (const { name, set, number } of printings) {
      if (endsAsAnotherPart(name)) throw new Error(`${name} reads as something else`);
      const fits =
        name.length <= 200 &&
        /^(?=.*[a-z])[a-z0-9]{2,6}$/.test(set) &&
        /^[^\s*[\]^]+$/.test(number);
      if (!fits) throw new Error(JSON.stringify({ name, set, number }));
      seen.add(name);
    }
    expect(seen.size).toBeGreaterThan(full ? 1_000 : 300);
    expect(checkRoundTrip(printings)).toBe(printings.length * FORMS.length);
  });
});

describe("the board a pasted card goes to", () => {
  const isOptional = (section: string) =>
    (OPTIONAL_SECTIONS as readonly string[]).includes(section);

  it("is an optional one only when the nearest heading names it", () => {
    // Only headings the reader knows. Under one it doesn't, cards stay on the last board.
    let cards = 0;
    for (const lines of lists(
      ["1 Opt", "", "Maybeboard", "Sideboard", "Deck", "Tokens:"],
      full ? 7 : 4,
    )) {
      let heading = "";
      const expected = lines.flatMap((line) => {
        if (line !== "" && line !== "1 Opt") heading = line;
        return line === "1 Opt" ? [heading === "Maybeboard" || heading === "Tokens:"] : [];
      });
      const { entries } = read(lines);
      const optional = entries.filter(({ section }) => isOptional(section)).length;
      if (entries.length !== expected.length || optional !== expected.filter(Boolean).length) {
        throw new Error(JSON.stringify(lines));
      }
      cards += entries.length;
    }
    expect(cards).toBeGreaterThan(full ? 100_000 : 500);
  }, 120_000);
});

describe("a companion written again in the sideboard", () => {
  it("loses one copy for each companion line, and at most one line, so 2,001 card lines never fit 1,000 entries", () => {
    // smt/deck.py carries this bound to every length.
    let lines = 0;
    const cards = [
      "SB: 1 Lurrus",
      "SB: 2 Lurrus",
      "1 Lurrus [Companion]",
      "SB: 1 Opt",
      "1 Opt [Companion]",
      "1 Shock",
    ];
    for (const written of lists(cards, full ? 7 : 4)) {
      if (written.length === 0) continue;
      const { entries } = read(written);
      const companions = written.filter((line) => line.endsWith("[Companion]")).length;
      const sideboard = written.filter((line) => line.startsWith("SB:")).length;
      const dropped = written.length - entries.length;
      if (dropped < 0 || dropped > Math.min(companions, sideboard)) throw new Error(written.join());
      for (const name of ["Lurrus", "Opt"]) {
        const of = written.filter((line) => line.includes(name));
        const repeats = of.filter((line) => line.endsWith("[Companion]")).length;
        const once = Math.min(repeats, of.length - repeats);
        const copies = of.reduce((sum, line) => sum + (line.includes("2") ? 2 : 1), 0) - once;
        const counted = entries.filter((entry) => entry.name === name);
        const read = counted.reduce((sum, { quantity }) => sum + quantity, 0);
        if (read !== copies) throw new Error(written.join());
      }
      lines++;
    }
    expect(lines).toBe(full ? 335_922 : 1_554);
  }, 120_000);
});

describe("a Moxfield deck's copies", () => {
  // One flagged sideboard entry a name, as Moxfield keys a board by card. A second one would
  // lose the companion's copies twice.
  it("are each board's count, with a companion's taken off its sideboard entry once", () => {
    const empty = { count: 0, cards: {} };
    const blank = Object.fromEntries(Object.keys(moxfieldDeck.boards).map((key) => [key, empty]));
    const cardOf = (name: string, printing: number) => ({
      scryfall_id: `00000000-0000-4000-8000-00000000000${printing}`,
      name,
    });
    // The copies of up to two printings.
    const holdings = [...lists(full ? [1, 2, 3] : [1, 2], 2)];
    const entryOf = (name: string, copies: number[], isCompanion: boolean) => ({
      quantity: copies.reduce((sum, n) => sum + n, 0),
      isCompanion,
      card: cardOf(name, 1),
      printingData: copies.map((quantity, at) => ({
        quantity,
        finish: "nonFoil",
        card: cardOf(name, at + 1),
      })),
    });
    const boardOf = (entries: ReturnType<typeof entryOf>[]) => ({
      count: entries.reduce((sum, { quantity }) => sum + quantity, 0),
      cards: Object.fromEntries(entries.map((entry, at) => [`c${at}`, entry])),
    });
    let decks = 0;
    for (const companion of holdings) {
      for (const sideboard of holdings) {
        for (const other of [[], [2]]) {
          for (const flagged of [true, false]) {
            const held = (entries: [string, number[], boolean][]) =>
              boardOf(entries.filter(([, n]) => n.length > 0).map((entry) => entryOf(...entry)));
            const boards = {
              ...blank,
              mainboard: held([["Lurrus", [1], true]]),
              companions: held([["Lurrus", companion, true]]),
              sideboard: held([
                ["Lurrus", sideboard, flagged],
                ["Opt", other, false],
              ]),
            };
            const result = readMoxfieldDeck({ ...moxfieldDeck, boards });
            if (!result.ok) throw new Error(result.message);
            const copies = (section: string, name?: string) =>
              result.deck.entries
                .filter((entry) => entry.section === section && (!name || entry.name === name))
                .reduce((sum, { quantity }) => {
                  if (quantity < 1) throw new Error("an entry of no copies");
                  return sum + quantity;
                }, 0);
            const total = (held: number[]) => held.reduce((sum, n) => sum + n, 0);
            const taken = flagged ? Math.min(total(companion), total(sideboard)) : 0;
            expect(copies("main")).toBe(1);
            expect(copies("companion")).toBe(total(companion));
            expect(copies("sideboard", "Lurrus")).toBe(total(sideboard) - taken);
            expect(copies("sideboard", "Opt")).toBe(total(other));
            decks++;
          }
        }
      }
    }
    expect(decks).toBe(holdings.length ** 2 * 2 * 2);
  });
});

describe("the text a deck sends to Postgres", () => {
  const NUL = "\0";
  // Half a surrogate pair has no UTF-8, so it comes back as another character.
  const storable = (text: string) =>
    !text.includes(NUL) && Buffer.from(text, "utf8").toString("utf8") === text;
  const entry = (name: string): DeckEntry => ({ section: "main", quantity: 1, name });
  const shapeTakes = (changes: Partial<DeckEntry>) =>
    deckListShape.safeParse({
      source: { kind: "paste" },
      entries: [{ ...entry("Opt"), ...changes }],
      leftOut: [],
    }).success;

  it("never starts with a NUL or half a character: the deck list refuses every one", () => {
    const bads = [NUL];
    for (let half = 0xd800; half < 0xe000; half += full ? 1 : 0x55) {
      bads.push(String.fromCharCode(half));
    }
    bads.push("\udfff");
    for (const bad of bads) {
      for (const field of ["name", "setCode", "collectorNumber"] as const) {
        for (const text of [bad, `a${bad}`, `${bad}a`]) {
          if (shapeTakes({ [field]: text })) throw new Error(`${field} ${JSON.stringify(text)}`);
        }
      }
    }
    expect(shapeTakes({ name: "a\u{1f600}", setCode: "\u{10ffff}" })).toBe(true);
  });

  it("holds neither after folding: every character, alone, in a word, before a mark and after A-", () => {
    const dialect = new PgDialect();
    const names = function* () {
      // Every character in a full run, and otherwise those the fold treats apart from others.
      for (let code = 1; code <= 0x10ffff; code++) {
        if (code >= 0xd800 && code <= 0xdfff) continue;
        if (!full && code >= 0x500 && code < 0x10ff00) continue;
        const letter = String.fromCodePoint(code);
        yield letter;
        yield `a${letter}b`;
        yield `${letter}\u0301`;
        yield `A-${letter}`;
      }
    };
    let count = 0;
    for (const batch of batches(names(), 4_000)) {
      const { params } = dialect.sqlToQuery(writtenCards(batch.map(entry)));
      const sent = params.filter((param): param is string => typeof param === "string");
      const written = sent.find((param) => param.startsWith("["))!;
      const lookups = JSON.parse(written) as Record<string, unknown>[];
      for (const lookup of lookups) {
        for (const value of Object.values(lookup)) {
          if (typeof value === "string" && !storable(value))
            throw new Error(JSON.stringify(lookup));
        }
      }
      if (!storable(written)) throw new Error("the lookups' own text");
      count += lookups.reduce((sum, { places }) => sum + (places as number[]).length, 0);
    }
    expect(count).toBe(full ? 1_112_063 * 4 : (0x4ff + 0x100) * 4);
  }, 300_000);

  it("takes a Scryfall ID only as 32 hex digits in the usual groups", () => {
    const id = "e768c957-3a1f-42f5-853a-96942f645df5";
    const put = (at: number, text: string) => id.slice(0, at) + text + id.slice(at + 1);
    let taken = 0;
    for (let at = 0; at <= id.length; at++) {
      for (let code = 0; code < (full ? 0x180 : 0x80); code++) {
        const changed = put(at, String.fromCharCode(code));
        if (!shapeTakes({ scryfallId: changed })) continue;
        if (
          !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(changed) ||
          changed.endsWith("\n")
        ) {
          throw new Error(JSON.stringify(changed));
        }
        taken++;
      }
    }
    expect(taken).toBeGreaterThan(300);
  });
});

interface FixturePrinting {
  name: string;
  set: string;
  collector_number: string;
  card_faces?: { name: string }[];
}
