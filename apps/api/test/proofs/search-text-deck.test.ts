import { describe, expect, it } from "vitest";
import { MAX_ENTRIES, type DeckEntry } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { CHARACTERS, Checked, eachText, full, LONG, printingsIn } from "./search-text-cases";

// Claims about reading a pasted deck list (src/lib/deck/read-paste.ts), each checked by
// running the real readPastedDeck on every text of a bounded set:
// - Each line is an entry, a left-out line or one that names no card (blocksOf), but each
//   companion line's copies come off one sideboard line of its card (withoutRepeatedCompanions).
//   Decks have up to 3 lines of 15 kinds, or 5 with LCB_PROOFS=full, and up to 4 lines of the
//   6 kinds a companion's repeats depend on, or 7.
// - A printing written as deck sites write it reads back as itself, and no part cut from a
//   line's end leaves an empty name (readCardLine), for names of up to 3 characters, or 6.
// The Z3 claims in .agents/skills/verify-invariants/smt/search-text.py carry the last one to
// lines of any length.

function readDeck(text: string) {
  const read = readPastedDeck(text);
  if (!read.ok) throw new Error(`${JSON.stringify(text)}: ${read.message}`);
  return read.deck;
}

describe("a pasted deck list", () => {
  type Kind = "card" | "nothing" | "unparsed" | "about" | "name";
  const LINES: [string, Kind][] = [
    ["1 Shock", "card"],
    ["2 Shock", "card"],
    ["1 Opt (inv) 64 *F*", "card"],
    ["SB: 1 Shock", "card"],
    ["1 Shock [Sideboard]", "card"],
    ["1 Shock [Companion{top}]", "card"],
    ["Deck", "nothing"],
    ["Companion", "nothing"],
    ["Sideboard (15)", "nothing"],
    ["Commander:", "nothing"],
    ["", "nothing"],
    ["// 3 Shock", "nothing"],
    ["About", "about"],
    ["Name 4 Shock", "name"],
    ["Shock", "unparsed"],
  ];
  const REPEATS: [string, Kind][] = [
    ["SB: 1 Shock", "card"],
    ["SB: 2 Shock", "card"],
    ["1 Shock [Companion]", "card"],
    ["SB: 1 Opt", "card"],
    ["1 Opt [Companion]", "card"],
    ["1 Shock", "card"],
  ];

  const cardOf = (entry: DeckEntry) => JSON.stringify({ ...entry, section: "", quantity: 0 });

  // The deck with each card given a name of its own, so that no line repeats another. It
  // shows the board of each line, a repeated one too.
  function entriesApart(deck: [string, Kind][]): DeckEntry[] {
    const lines = deck.map(([line, kind], i) =>
      kind === "card" ? line.replace(/Shock|Opt/, `$& n${i}n`) : line,
    );
    return readDeck(lines.join("\n")).entries.map((entry) => ({
      ...entry,
      name: entry.name.replace(/ n\d+n$/, ""),
    }));
  }

  function withoutRepeats(entries: DeckEntry[]): DeckEntry[] {
    const companions = entries.filter(({ section }) => section === "companion");
    return entries.flatMap((entry) => {
      if (entry.section !== "sideboard") return entry;
      const at = companions.findLastIndex((companion) => cardOf(companion) === cardOf(entry));
      const [companion] = at === -1 ? [] : companions.splice(at, 1);
      const quantity = entry.quantity - (companion?.quantity ?? 0);
      return quantity > 0 ? { ...entry, quantity } : [];
    });
  }

  it(
    "makes an entry or a left-out line of each line, less the copies a companion repeats",
    LONG,
    () => {
      const checked = new Checked();
      const visit = (deck: [string, Kind][]) => {
        const text = deck.map(([line]) => line).join("\n");
        const { entries, leftOut } = readDeck(text);
        const apart = entriesApart(deck);
        const unparsed = deck.flatMap(([, kind], i) =>
          kind === "unparsed" || (kind === "name" && deck[i - 1]?.[1] !== "about")
            ? [`line ${i + 1}`]
            : [],
        );
        checked.that(
          apart.length === deck.filter(([, kind]) => kind === "card").length &&
            JSON.stringify(entries) === JSON.stringify(withoutRepeats(apart)) &&
            JSON.stringify(leftOut.map(({ label }) => label)) === JSON.stringify(unparsed),
          text,
        );
      };
      const extend = (lines: [string, Kind][], deck: [string, Kind][], left: number) => {
        for (const line of lines) {
          const longer = [...deck, line];
          visit(longer);
          if (left > 1) extend(lines, longer, left - 1);
        }
      };
      extend(LINES, [], full ? 5 : 3);
      extend(REPEATS, [], full ? 7 : 4);
      expect(checked.broken).toEqual([]);
      expect(checked.count).toBe(full ? 813_615 + 335_922 : 3_615 + 1_554);
    },
  );

  // smt/deck.py proves for decks of any length that over 2,000 card lines never fit.
  it(
    "is refused past the most entries counted, never for the lines a companion repeats",
    LONG,
    () => {
      const deckOf = (companions: number, repeats: number, others: number) =>
        [
          "Companion",
          ...Array<string>(companions).fill("1 Shock"),
          "Sideboard",
          ...Array<string>(repeats).fill("1 Shock"),
          ...Array<string>(others).fill("1 Opt"),
        ].join("\n");
      const near = full ? [0, 1, 2, 499, 500, 501, 998, 999, 1_000, 1_001] : [0, 1, 1_000];
      for (const companions of near) {
        for (const repeats of near) {
          for (const others of near) {
            const counted = companions + Math.max(0, repeats - companions) + others;
            const read = readPastedDeck(deckOf(companions, repeats, others));
            const what = `${companions} companions, ${repeats} repeats, ${others} others`;
            expect(read.ok, what).toBe(counted <= MAX_ENTRIES);
            if (read.ok) expect(read.deck.entries, what).toHaveLength(counted);
          }
        }
      }
    },
  );
});

describe("a card line", () => {
  const isTrimmed = (name: string) => name !== "" && name.trim() === name;

  // As Moxfield, Arena and Archidekt write a printing, with what each can add after it.
  const WRITTEN = [
    (name: string, set: string, number: string) => `1 ${name} (${set.toUpperCase()}) ${number}`,
    (name: string, set: string, number: string) => `1 ${name} (${set.toUpperCase()}) ${number} *F*`,
    (name: string, set: string, number: string) => `1x ${name} (${set}) ${number} *E* [Ramp]`,
    (name: string, set: string, number: string) =>
      `1x ${name} (${set}) ${number} *F* [Burn,Sideboard{noDeck}] ^Have,#37d67a^`,
  ];

  function readsBack(name: string, set: string, number: string): boolean {
    return WRITTEN.every((write, form) => {
      const [entry, ...others] = readDeck(write(name, set, number)).entries;
      return (
        others.length === 0 &&
        entry?.name === name &&
        entry.setCode === (form < 2 ? set.toUpperCase() : set) &&
        entry.collectorNumber === number &&
        entry.finish === [undefined, "foil", "etched", "foil"][form]
      );
    });
  }

  const PART_AT_END =
    /(?:\s\((?=[^)]*[A-Za-z])(?:[a-z0-9]{2,6}|[A-Z0-9]{2,6})\)(?:\s+[^\s*[\]^]+)?|.\s\*[FfEe]\*|[^]\[[^\]]*\]|[^]\^[^^]*\^)$/;
  // A category starts at the first "[" after the last "]", so one left open in the name takes
  // the rest of the line. No card's name holds one.
  const LEFT_OPEN = /[^]\[[^\]]*$/;

  it("gives back any name, set and number, and never an empty name", LONG, () => {
    const checked = new Checked();
    eachText([..." ^[]*()Fa1"], full ? 6 : 3, (name) => {
      if (!isTrimmed(name)) return;
      const alone = readDeck(`1 ${name}`).entries;
      // Cut parts leave the name's first characters, and only a name that ends in one is cut.
      const kept = alone[0]?.name ?? "";
      const isKept =
        alone.length === 1 &&
        kept !== "" &&
        name.startsWith(kept) &&
        (kept === name || PART_AT_END.test(name));
      checked.that(isKept && (LEFT_OPEN.test(name) || readsBack(name, "m21", "159a★")), name);
    });
    expect(checked.broken).toEqual([]);
    expect(checked.count).toBe(full ? 900_000 : 900);
  });

  it("never starts or ends a name in any kind of space", () => {
    const checked = new Checked();
    for (const char of CHARACTERS) {
      if (/[\0\r\n\u2028\u2029\ud800-\udfff]/.test(char)) continue;
      const names = [`1 ${char}`, `1${char}a`, `1 a${char}(m21)`, `1 a${char} [b]`].map(
        (line) => readDeck(line).entries[0]?.name,
      );
      checked.that(
        names.every((name) => name === undefined || isTrimmed(name)),
        JSON.stringify(char),
      );
    }
    expect(checked.broken).toEqual([]);
  });

  // The rest depends on Scryfall: a set code of 2 to 6 letters and digits that holds a
  // letter, a number with no space or mark of a part, and no name that ends in a part or leaves a
  // "[" open.
  it("reads back each printing of the test cards", () => {
    const folders = ["test/fixtures/search", "test/fixtures/scryfall", "test/fixtures"];
    const printings = folders
      .flatMap((folder) => printingsIn(folder).map(({ printing }) => printing))
      .filter((_, i) => full || i % 4 === 0);
    const broken = printings.filter(
      ({ name, set, collector_number }) =>
        !readsBack(name, set, collector_number) ||
        readDeck(`1 ${name}`).entries[0]?.name !== name ||
        readDeck(`1 ${name}`).entries[0]?.setCode !== undefined,
    );
    expect(broken).toEqual([]);
    // No test printing has a code of 2 or 6 characters.
    expect(["a1", "abcd12"].filter((code) => !readsBack("Shock", code, "1"))).toEqual([]);
    expect(new Set(printings.map(({ name }) => name)).size).toBeGreaterThan(full ? 1_000 : 250);
  });
});
