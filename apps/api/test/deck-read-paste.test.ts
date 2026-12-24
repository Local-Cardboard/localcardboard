import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runDeckCommand } from "@/lib/deck/command";
import type { DeckList } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { errorMessage } from "@/lib/error-message";

function read(...lines: string[]): DeckList {
  const result = readPastedDeck(lines.join("\n"));
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

const entries = (deck: DeckList) =>
  deck.entries.map(({ section, quantity, name, setCode, collectorNumber, finish }) =>
    [section, quantity, name, setCode, collectorNumber, finish].filter(Boolean).join(" "),
  );

const why = (text: string) => {
  const result = readPastedDeck(text);
  return result.ok ? "read" : result.why;
};

// Moxfield's Copy Plain Text and Copy for MTGO of the test deck gave this text (the
// research note for #207, "Moxfield").
const MOXFIELD_PLAIN_TEXT = [
  "1 Dark Ritual",
  "1 Graf Rats",
  "1 Nezumi Graverobber",
  "1 Order of Midnight",
  "1 Path to Exile",
  "2 Plains",
  "1 Plains",
  "1 Plains",
  "1 Revival/Revenge",
  "1 Swamp",
  "1 Swords to Plowshares",
  "",
  "SIDEBOARD:",
  "1 Duress",
  "1 Lurrus of the Dream-Den",
  "1 Swamp",
  "",
  "ATTRACTIONS:",
  "1 The Superlatorium",
  "",
  "STICKERS:",
  "1 Carnival Elephant Meteor",
  "",
  "1 Ayli, Eternal Pilgrim",
];

// And its MTG Arena export.
const MTG_ARENA = [
  "About",
  "Name Sample Test Deck",
  "",
  "Companion",
  "1 Lurrus of the Dream-Den",
  "",
  "Commander",
  "1 Ayli, Eternal Pilgrim",
  "",
  "Deck",
  "1 Dark Ritual",
  "1 Graf Rats",
  "1 Order of Midnight",
  "1 Path to Exile",
  "2 Plains",
  "1 Plains",
  "1 Plains",
  "1 Revival // Revenge",
  "1 Swamp",
  "1 Swords to Plowshares",
  "",
  "Sideboard",
  "1 Duress",
  "1 Swamp",
];

describe("Moxfield's Plain Text and MTGO export", () => {
  it("reads each board, and the last block with no header as the commander", () => {
    const deck = read(...MOXFIELD_PLAIN_TEXT);
    expect(deck.source).toEqual({ kind: "paste" });
    expect(entries(deck)).toEqual([
      "main 1 Dark Ritual",
      "main 1 Graf Rats",
      "main 1 Nezumi Graverobber",
      "main 1 Order of Midnight",
      "main 1 Path to Exile",
      "main 2 Plains",
      "main 1 Plains",
      "main 1 Plains",
      "main 1 Revival/Revenge",
      "main 1 Swamp",
      "main 1 Swords to Plowshares",
      "commander 1 Ayli, Eternal Pilgrim",
      "sideboard 1 Duress",
      "sideboard 1 Lurrus of the Dream-Den",
      "sideboard 1 Swamp",
      "attractions 1 The Superlatorium",
      "stickers 1 Carnival Elephant Meteor",
    ]);
    expect(deck.leftOut).toEqual([]);
  });

  it("reads two single copies after a headed board as the commanders", () => {
    const deck = read("4 Shock", "", "SIDEBOARD:", "2 Duress", "", "1 Thrasios", "1 Tymna");
    expect(entries(deck)).toEqual([
      "main 4 Shock",
      "commander 1 Thrasios",
      "commander 1 Tymna",
      "sideboard 2 Duress",
    ]);
  });

  it("reads a last block that can't be a commander back into the main deck", () => {
    const threeCards = read("SIDEBOARD:", "2 Duress", "", "1 Shock", "1 Opt", "1 Ponder");
    expect(entries(threeCards)).toEqual([
      "main 1 Shock",
      "main 1 Opt",
      "main 1 Ponder",
      "sideboard 2 Duress",
    ]);
    const twoCopies = read("ATTRACTIONS:", "1 The Superlatorium", "", "2 Shock");
    expect(entries(twoCopies)).toEqual(["main 2 Shock", "attractions 1 The Superlatorium"]);
    const afterCommander = read(
      "Commander",
      "1 Ayli, Eternal Pilgrim",
      "",
      "STICKERS:",
      "1 Carnival Elephant Meteor",
      "",
      "1 Shock",
    );
    expect(entries(afterCommander)).toEqual([
      "main 1 Shock",
      "commander 1 Ayli, Eternal Pilgrim",
      "stickers 1 Carnival Elephant Meteor",
    ]);
  });
});

describe("MTG Arena's export", () => {
  it("skips About and the deck's name, and reads each board under its header", () => {
    const deck = read(...MTG_ARENA);
    expect(entries(deck)).toEqual([
      "main 1 Dark Ritual",
      "main 1 Graf Rats",
      "main 1 Order of Midnight",
      "main 1 Path to Exile",
      "main 2 Plains",
      "main 1 Plains",
      "main 1 Plains",
      "main 1 Revival // Revenge",
      "main 1 Swamp",
      "main 1 Swords to Plowshares",
      "commander 1 Ayli, Eternal Pilgrim",
      "companion 1 Lurrus of the Dream-Den",
      "sideboard 1 Duress",
      "sideboard 1 Swamp",
    ]);
    expect(deck.leftOut).toEqual([]);
  });

  it("reads a companion written again under Sideboard once, and another printing of it twice", () => {
    const lurrus = "1 Lurrus of the Dream Den (IKO) 226";
    const repeated = ["Companion", lurrus, "", "Deck", "4 Shock (M21) 159", "", "Sideboard"];
    expect(entries(read(...repeated, lurrus, "2 Duress"))).toEqual([
      "main 4 Shock M21 159",
      "companion 1 Lurrus of the Dream Den IKO 226",
      "sideboard 2 Duress",
    ]);
    expect(entries(read(...repeated, "1 Lurrus of the Dream Den (SLD) 1"))).toEqual([
      "main 4 Shock M21 159",
      "companion 1 Lurrus of the Dream Den IKO 226",
      "sideboard 1 Lurrus of the Dream Den SLD 1",
    ]);
  });

  it("takes each companion line's copies off one sideboard line of that card", () => {
    // A link of this deck asks shops for 2 copies: Moxfield's sideboard count holds the
    // companion too.
    const lurrus = "Lurrus of the Dream-Den (IKO) 226";
    const written = (...sideboard: string[]) =>
      entries(read("Companion", `1 ${lurrus}`, "", "Sideboard", ...sideboard));
    const companion = "companion 1 Lurrus of the Dream-Den IKO 226";
    const other = "sideboard 1 Lurrus of the Dream-Den IKO 226";
    expect(written(`2 ${lurrus}`)).toEqual([companion, other]);
    expect(written(`2 ${lurrus}`, `1 ${lurrus}`)).toEqual([companion, other, other]);
  });

  it("reads a block after Deck with no header as the sideboard", () => {
    expect(entries(read("Deck", "4 Shock", "", "2 Duress"))).toEqual([
      "main 4 Shock",
      "sideboard 2 Duress",
    ]);
  });
});

describe("Archidekt's export", () => {
  it("reads 4x, the set and number, the finish and a category naming a board", () => {
    const deck = read(
      "1x Shock (m21) 159 *F* [Burn] ^Have,#37d67a^",
      "4X Lightning Bolt (2x2) 117 [Burn,Removal]",
      "1x Atraxa, Praetors' Voice (2x2) 190 *E* [Commander{top}]",
      "1x Duress [Sideboard{noDeck}]",
      "1x Opt (xln) 65 [Maybeboard{noDeck}{noPrice}] ^Want,#ff0000^ ^Trade,#000000^",
    );
    expect(entries(deck)).toEqual([
      "main 1 Shock m21 159 foil",
      "main 4 Lightning Bolt 2x2 117",
      "commander 1 Atraxa, Praetors' Voice 2x2 190 etched",
      "sideboard 1 Duress",
      "maybe 1 Opt xln 65",
    ]);
  });

  it("keeps a card in a category named like an optional board in its own board", () => {
    const deck = read(
      "1x Doubling Season [Tokens]",
      "1x Cloakwood Hermit [Tokens,Creature]",
      "1x Tazeem [Planes]",
      "1x All in Good Time [Schemes]",
      "1x The Superlatorium [Attractions]",
    );
    expect(entries(deck)).toEqual([
      "main 1 Doubling Season",
      "main 1 Cloakwood Hermit",
      "main 1 Tazeem",
      "main 1 All in Good Time",
      "main 1 The Superlatorium",
    ]);
  });
});

describe("Magic Online's and Cockatrice's text", () => {
  it("reads the block after the first blank line as the sideboard, and SB: lines too", () => {
    const deck = read("4 Shock", "4 Opt", "", "2 Duress", "", "1 Negate", "SB: 2 Abrade");
    expect(entries(deck)).toEqual([
      "main 4 Shock",
      "main 4 Opt",
      "sideboard 2 Duress",
      "sideboard 1 Negate",
      "sideboard 2 Abrade",
    ]);
  });

  it("keeps the cards after a blank line in an optional board, which doesn't count them", () => {
    expect(entries(read("Maybeboard", "1 Opt", "", "1 Shock"))).toEqual([
      "maybe 1 Opt",
      "maybe 1 Shock",
    ]);
    expect(entries(read("4 Shock", "Tokens", "1 Treasure", "", "1 Clue", "1 Food"))).toEqual([
      "main 4 Shock",
      "tokens 1 Treasure",
      "tokens 1 Clue",
      "tokens 1 Food",
    ]);
  });

  it("reads a blank line after a header with no cards yet as part of that board", () => {
    expect(entries(read("Sideboard", "", "2 Duress"))).toEqual(["sideboard 2 Duress"]);
  });
});

describe("a pasted line", () => {
  it("names a board in any capitals, with a colon and a count", () => {
    const deck = read(
      "COMMANDERS:",
      "1 Thrasios",
      "Companions (1)",
      "1 Lurrus of the Dream-Den",
      "signature spells:",
      "1 Opt",
      "Mainboard",
      "1 Shock",
      "Main (1):",
      "1 Ponder",
      "Maybeboard (1)",
      "1 Abrade",
      "Considering",
      "1 Negate",
      "Contraptions",
      "1 Pointy Finger of Doom",
      "Planes",
      "1 Tazeem",
      "Schemes",
      "1 All in Good Time",
      "Tokens",
      "1 Treasure",
    );
    expect(entries(deck)).toEqual([
      "main 1 Shock",
      "main 1 Ponder",
      "commander 1 Thrasios",
      "companion 1 Lurrus of the Dream-Den",
      "signature_spell 1 Opt",
      "contraptions 1 Pointy Finger of Doom",
      "maybe 1 Abrade",
      "maybe 1 Negate",
      "tokens 1 Treasure",
      "planes 1 Tazeem",
      "schemes 1 All in Good Time",
    ]);
  });

  it("takes a set code in one case with a letter, so a name may end in brackets", () => {
    const deck = read(
      "1 Hazmat Suit (Used)",
      "1 Janosch Kühn Bio (2000)",
      "1 The Superlatorium (unf) 230a",
      "1 Cloud Sprite (10E) 75★",
      "1 Shock (m21)",
      "4 Xenagos, God of Revels",
    );
    expect(entries(deck)).toEqual([
      "main 1 Hazmat Suit (Used)",
      "main 1 Janosch Kühn Bio (2000)",
      "main 1 The Superlatorium unf 230a",
      "main 1 Cloud Sprite 10E 75★",
      "main 1 Shock m21",
      "main 4 Xenagos, God of Revels",
    ]);
  });

  it("is skipped as a comment, and read across Windows line ends and a byte order mark", () => {
    const deck = readPastedDeck("﻿// Burn\r\n# made for testing\r\n4 Shock\r\n\r\n2 Duress");
    expect(deck.ok && entries(deck.deck)).toEqual(["main 4 Shock", "sideboard 2 Duress"]);
    expect(deck.ok && deck.deck.leftOut).toEqual([]);
  });

  it("is left out with its line number when it isn't a card or a board", () => {
    const long = `Notes ${"x".repeat(300)}`;
    const deck = read("Creatures (20)", "4 Shock", "Lightning Bolt", "0 Opt", "Name Burn", long);
    expect(entries(deck)).toEqual(["main 4 Shock"]);
    expect(deck.leftOut).toEqual([
      { kind: "unparsed-line", label: "line 1", detail: "Creatures (20)" },
      { kind: "unparsed-line", label: "line 3", detail: "Lightning Bolt" },
      { kind: "unparsed-line", label: "line 4", detail: "0 Opt" },
      { kind: "unparsed-line", label: "line 5", detail: "Name Burn" },
      { kind: "unparsed-line", label: "line 6", detail: long.slice(0, 200) },
    ]);
  });

  it("is shown to its first 200 characters when it is long, never half of one", () => {
    const shown = (line: string) => read(line).leftOut[0]!.detail;
    expect(shown(`!${"a".repeat(198)}\u{1f600} tail`)).toBe(`!${"a".repeat(198)}`);
    expect(shown(`!${"a".repeat(197)}\u{1f600} tail`)).toBe(`!${"a".repeat(197)}\u{1f600}`);
  });
});

describe("a pasted line made to slow a reader that tries each place a name could end", () => {
  // The regular expressions this reader once used took seconds to minutes on each line, as
  // their time grew with the square of its length or faster. The long lines are near the
  // deck check's 200,000-byte cap.
  it.each([
    ["a header's spaces", `A${" ".repeat(4_096)}!`, "read"],
    ["a header's spaces before a colon", `A${" ".repeat(199_000)}:x`, "read"],
    ["a card's spaces", `1 a${" ".repeat(199_000)}!`, "shape"],
    ["a card's tags", `1 a${" ^x^".repeat(49_750)}!`, "shape"],
    ["a card's carets", `1 a${"^".repeat(199_000)}!`, "shape"],
    ["a category's flags", `1 a [${"{".repeat(199_000)}]`, "read"],
  ])("is read in under 50 ms: %s", (_, line, outcome) => {
    const start = performance.now();
    expect(why(line)).toBe(outcome);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("a pasted deck list made to slow a reader that looks back over each entry", () => {
  // Looking back over every entry for each block and each sideboard card took 180 ms and
  // 150 ms on these lists. The fastest of three runs is timed, so a pause on a busy machine
  // doesn't fail it.
  const cards = (prefix: string) => Array.from({ length: 7_000 }, (_, i) => `1 ${prefix}${i}`);
  it.each([
    ["20,000 blocks between blank lines", Array.from({ length: 20_000 }, () => "1 a").join("\n\n")],
    [
      "7,000 companions and 7,000 other sideboard cards",
      ["Companion", ...cards("c"), "Sideboard", ...cards("s")].join("\n"),
    ],
  ])("is refused in under 50 ms: %s", (_, text) => {
    const times = [0, 1, 2].map(() => {
      const start = performance.now();
      expect(why(text)).toBe("shape");
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});

describe("a pasted deck list past the deck list's bounds", () => {
  it("is refused as the wrong shape", () => {
    expect(why(Array.from({ length: 1_000 }, () => "1 Shock").join("\n"))).toBe("read");
    expect(why(Array.from({ length: 1_001 }, () => "1 Shock").join("\n"))).toBe("shape");
    expect(why("999 Shock")).toBe("read");
    expect(why("1000 Shock")).toBe("shape");
    expect(why("1 Sh\0ck")).toBe("shape");
    expect(why("4 Shock\n// a n\0te")).toBe("shape");
    expect(why(`4 Shock\nNotes ${"x".repeat(300)}\0`)).toBe("shape");
    expect(why(`1 ${"x".repeat(201)}`)).toBe("shape");
  });

  const cards = Array.from({ length: 1_000 }, (_, i) => "1 c" + i);
  const paired = ["Companion", ...cards, "Sideboard", ...cards];

  it("counts 1,000 companion pairs once, whichever board comes first", () => {
    const expected = cards.map((card) => "companion " + card);
    expect(entries(read(...paired))).toEqual(expected);
    expect(entries(read("Sideboard", ...cards, "Companion", ...cards))).toEqual(expected);
    const interleaved = cards.flatMap((card) => ["SB: " + card, card + " [Companion]"]);
    expect(entries(read(...interleaved))).toEqual(expected);
  });

  it("still checks each field and the final count after dropping companion repeats", () => {
    const invalid = ["1000 Bad", ...cards.slice(1)];
    expect(why(["Companion", ...invalid, "Sideboard", ...invalid].join("\n"))).toBe("shape");
    expect(why(["Companion", ...cards, "Sideboard", ...cards.map(() => "1 Opt")].join("\n"))).toBe(
      "shape",
    );
    expect(why(["Mainboard", ...cards, "Maybeboard", "1 Extra"].join("\n"))).toBe("shape");
  });

  it("refuses the first card past 1,000 pairs, but reports a NUL anywhere first", () => {
    const tooMany = [...paired, "1 Extra"].join("\n");
    expect(readPastedDeck(tooMany)).toEqual({
      ok: false,
      why: "shape",
      message: "The pasted deck list can't be read: it holds more than 1000 entries",
    });
    expect(readPastedDeck(tooMany + "\n1 b\0ad")).toMatchObject({
      ok: false,
      message: "The pasted deck list can't be read: it holds a NUL character",
    });
  });

  it("counts unparsed lines separately and skips Arena names, headings, comments and blanks", () => {
    const noise = "About\r\nName Deck\r// comment\n\nSideboard\n".repeat(1_200);
    const notes = Array.from({ length: 1_000 }, (_, i) => "note " + i);
    const lines = [noise, ...paired, ...notes];
    const deck = read(...lines);
    expect(deck.entries).toHaveLength(1_000);
    expect(deck.leftOut).toHaveLength(1_000);
    expect(readPastedDeck([...lines, "another note"].join("\n"))).toEqual({
      ok: false,
      why: "shape",
      message: "The pasted deck list can't be read: it holds more than 1000 unparsed lines",
    });
  });

  it("is refused for an unpaired surrogate in a card line, and reads a pair", () => {
    for (const half of ["\ud800", "\udc00"]) {
      expect(readPastedDeck(`1 Plains (abc) ${half}`)).toEqual({
        ok: false,
        why: "shape",
        message:
          "The pasted deck list can't be read: entries.0.collectorNumber: holds an unpaired surrogate",
      });
      expect(why(`1 Pla${half}ins`)).toBe("shape");
    }
    expect(entries(read("1 Plains (abc) \u{1d7d9}"))).toEqual(["main 1 Plains abc \u{1d7d9}"]);
    expect(read("4 Shock", "Notes \ud800").leftOut).toEqual([
      { kind: "unparsed-line", label: "line 2", detail: "Notes \ud800" },
    ]);
  });
});

describe("npm run deck --paste --parse-only", { timeout: 30_000 }, () => {
  const folder = mkdtempSync(join(tmpdir(), "deck-paste-"));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  // Runs in this process, with `input` as standard input, a thrown error printed as the
  // command prints it.
  const deck = async (args: string[], input = "") => {
    let out = "";
    const lines = () => out.trim().split("\n");
    try {
      await runDeckCommand([...args, "--parse-only"], {
        withDb: () => {
          throw new Error("--parse-only connects to no database");
        },
        readStdin: async () => input,
        print: (text) => (out += `${text}\n`),
      });
      return { status: 0, out: lines(), error: "" };
    } catch (error) {
      return { status: 1, out: lines(), error: `deck: ${errorMessage(error)}` };
    }
  };

  it("reads a deck list from standard input", async () => {
    const { status, out } = await deck(["--paste", "-"], MOXFIELD_PLAIN_TEXT.join("\n"));
    expect(status).toBe(0);
    expect(out.filter((line) => !line.startsWith("  "))).toEqual([
      "Counted: 18 copies in 17 entries",
      "main: 12 copies in 11 entries",
      "commander: 1 copy in 1 entry",
      "sideboard: 3 copies in 3 entries",
      "attractions: 1 copy in 1 entry",
      "stickers: 1 copy in 1 entry",
    ]);
  });

  it("reads a deck list from a file, printing the lines it left out", async () => {
    const path = join(folder, "arena.txt");
    writeFileSync(path, ["About", "Name Burn", "", "Deck", "4 Shock", "Creatures (20)"].join("\n"));
    expect(await deck(["--paste", path])).toEqual({
      status: 0,
      out: [
        "Counted: 4 copies in 1 entry",
        "main: 4 copies in 1 entry",
        "  4 Shock",
        "Left out: line 6, Creatures (20)",
      ],
      error: "",
    });
  });

  it("reads Cockatrice's deck list, its SB: lines into the sideboard", async () => {
    const path = join(folder, "cockatrice.txt");
    writeFileSync(
      path,
      ["4 Plains", "2X Path to Exile", "SB: 1 Duress", "SB: 1 Lurrus of the Dream-Den"].join("\n"),
    );
    expect(await deck(["--paste", path])).toEqual({
      status: 0,
      out: [
        "Counted: 8 copies in 4 entries",
        "main: 6 copies in 2 entries",
        "  4 Plains",
        "  2 Path to Exile",
        "sideboard: 2 copies in 2 entries",
        "  1 Duress",
        "  1 Lurrus of the Dream-Den",
      ],
      error: "",
    });
  });

  it("refuses --saved with --paste", async () => {
    expect(await deck(["--saved", "deck.json", "--paste", "-"], "4 Shock")).toEqual({
      status: 1,
      out: [""],
      error: "deck: --saved, --paste and --link each name a deck to read: give one",
    });
  });
});
