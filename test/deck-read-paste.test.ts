import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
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

  // Starts the command, and pauses after each part, once the command has taken it, as a
  // pipe from a slow program does. A part larger than the pipe holds is still being read
  // when the pause starts.
  const deckThroughPipe = async (parts: string[]) => {
    const child = spawn(resolve("node_modules/.bin/tsx"), [
      resolve("src/lib/deck/command.ts"),
      "--paste",
      "-",
      "--parse-only",
    ]);
    const closed = once(child, "close");
    let out = "";
    let error = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (error += chunk));
    for (const part of parts) {
      if (!child.stdin.write(part)) await once(child.stdin, "drain");
      await setTimeout(300);
    }
    child.stdin.end();
    const [status] = await closed;
    return { status, out: out.trim().split("\n"), error: error.trim() };
  };

  it("reads a large deck list from standard input that arrives slowly", async () => {
    // Comment lines, which the reader skips, make the first part 2 MB.
    const comments = Array.from({ length: 20_000 }, () => `// ${"x".repeat(100)}`);
    const first = ["4 Shock", ...comments, ""].join("\n");
    expect(await deckThroughPipe([first, "1 Opt\n"])).toEqual({
      status: 0,
      out: [
        "Counted: 5 copies in 2 entries",
        "main: 5 copies in 2 entries",
        "  4 Shock",
        "  1 Opt",
      ],
      error: "",
    });
  });

  it("refuses a deck list from standard input past 1,000 entries", async () => {
    expect(await deckThroughPipe(["1 Shock\n".repeat(350_000)])).toEqual({
      status: 1,
      out: [""],
      error:
        "deck: The pasted deck list can't be read: entries: Too big: expected array to have <=1000 items",
    });
  });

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
      error: "deck: --saved and --paste each name a deck to read: give one",
    });
  });
});
