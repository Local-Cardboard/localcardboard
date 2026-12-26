import { describe, expect, it } from "vitest";
import { deckListShape, includedSections, type DeckList } from "@/lib/deck/deck-list";
import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";
import fixture from "./fixtures/moxfield-deck.json";

const PUBLIC_ID = "testDeck00000000000001";

const body = () => structuredClone(fixture);

// The test deck with `change` made to it.
const edited = (change: (deck: ReturnType<typeof body>) => unknown) => {
  const deck = body();
  change(deck);
  return deck;
};

function read(rawBody: unknown, expectedPublicId?: string): DeckList {
  const result = readMoxfieldDeck(rawBody, expectedPublicId);
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

const why = (rawBody: unknown, expectedPublicId?: string) => {
  const result = readMoxfieldDeck(rawBody, expectedPublicId);
  return result.ok ? "read" : result.why;
};

const lines = ({ entries }: DeckList) =>
  entries.map(
    ({ section, quantity, name, setCode, collectorNumber, finish, lang }) =>
      `${section} ${quantity} ${name} ${setCode} ${collectorNumber} ${finish} ${lang}`,
  );

const lurrusIn = (deck: unknown) =>
  read(deck).entries.filter(({ name }) => name === "Lurrus of the Dream-Den");

const copiesIn = (deck: DeckList, sections: ReadonlySet<string>) =>
  deck.entries
    .filter(({ section }) => sections.has(section))
    .reduce((copies, { quantity }) => copies + quantity, 0);

describe("readMoxfieldDeck on the test deck", () => {
  it("reads every board's printings, the companion once, and nothing from tokens or main", () => {
    expect(lines(read(body()))).toEqual([
      "main 2 Plains m21 309 nonfoil en",
      "main 1 Plains rex 21 nonfoil en",
      "main 1 Plains neo 293 foil ja",
      "main 1 Swamp scd 344 nonfoil en",
      "main 1 Order of Midnight // Alter Fate eld 99 nonfoil en",
      "main 1 Dark Ritual sum 99 nonfoil en",
      "main 1 Swords to Plowshares sta 10 nonfoil ja",
      "main 1 Nezumi Graverobber // Nighteyes the Desecrator chk 129 nonfoil en",
      "main 1 Graf Rats emn 91 nonfoil en",
      "main 1 Revival // Revenge rna 228 nonfoil en",
      "main 1 Path to Exile acr 178 etched en",
      "commander 1 Ayli, Eternal Pilgrim fdn 652 nonfoil en",
      "companion 1 Lurrus of the Dream-Den iko 226 nonfoil en",
      "sideboard 1 Swamp scd 344 nonfoil en",
      "sideboard 1 Duress ema 86 nonfoil en",
      "attractions 1 The Superlatorium unf 230a nonfoil en",
      "stickers 1 Carnival Elephant Meteor sunf 7 nonfoil en",
      "maybe 1 Vindicate trc 482 nonfoil en",
    ]);
  });

  it("counts 18 copies in 17 entries by default and 19 with the maybeboard", () => {
    const deck = read(body());
    const counted = includedSections();
    expect(deck.entries.filter(({ section }) => counted.has(section))).toHaveLength(17);
    expect(copiesIn(deck, counted)).toBe(18);
    expect(copiesIn(deck, includedSections(new Set(["maybe"])))).toBe(19);
  });

  it("keeps each printing's own Scryfall id, the reversible Plains with its empty type line too", () => {
    const plains = read(body()).entries.filter(({ name }) => name === "Plains");
    expect(plains.map(({ scryfallId }) => scryfallId)).toEqual([
      "2f6778ff-6c1c-498a-bbfa-46c35b77a72a",
      "6620b5f4-b1e5-4d1b-bbf2-c6ad9c8284c5",
      "ca8fb179-7e81-4b20-8b81-ea1aa97afe58",
    ]);
  });

  it("names the deck by its name, format and visibility, from its public id", () => {
    expect(read(body(), PUBLIC_ID).source).toEqual({
      kind: "moxfield",
      publicId: PUBLIC_ID,
      name: "Fixture Test Deck",
      format: "commander",
      visibility: "unlisted",
    });
  });

  it("reads the same deck list whatever tokens, main and the price fields hold", () => {
    const noisy = { ...body(), tokens: "x", main: null, tokensToCards: 1, prices: [] };
    expect(read(noisy)).toEqual(read(body()));
  });
});

describe("a companion in companions and the sideboard", () => {
  it("leaves a second copy played in the sideboard there", () => {
    const deck = edited(({ boards: { sideboard } }) => {
      sideboard.cards.Yx1bG.quantity = 2;
      sideboard.count = 4;
    });
    const lurrus = lurrusIn(deck).map(({ section, quantity }) => `${section} ${quantity}`);
    expect(lurrus).toEqual(["companion 1", "sideboard 1"]);
  });

  it("takes the companion's own printing first when the sideboard's entry holds several", () => {
    const deck = body();
    const mirror = deck.boards.sideboard.cards.Yx1bG;
    const other = { ...mirror.card, scryfall_id: "00000000-0000-4000-8000-000000000001", cn: "1" };
    const printingData = [other, mirror.card].map((card) => ({ ...mirror, quantity: 1, card }));
    Object.assign(mirror, { quantity: 2, printingData });
    deck.boards.sideboard.count = 4;
    const sideboard = read(deck).entries.filter(({ section }) => section === "sideboard");
    expect(sideboard.map(({ name, collectorNumber }) => `${name} ${collectorNumber}`)).toEqual([
      "Swamp 344",
      "Duress 86",
      "Lurrus of the Dream-Den 1",
    ]);
  });

  it("takes off the companion's finish first when the sideboard holds its printing in two", () => {
    const deck = body();
    const mirror = deck.boards.sideboard.cards.Yx1bG;
    const printingData = [
      { ...mirror, quantity: 1, finish: "foil", isFoil: true },
      { ...mirror, quantity: 1 },
    ];
    Object.assign(mirror, { quantity: 2, printingData });
    deck.boards.sideboard.count = 4;
    const lurrus = lurrusIn(deck).map(({ section, finish }) => `${section} ${finish}`);
    expect(lurrus).toEqual(["companion nonfoil", "sideboard foil"]);
  });

  it("finds the companion by its name when the sideboard files it under another key", () => {
    const deck = body();
    const { Yx1bG, ...others } = deck.boards.sideboard.cards;
    const sideboard = { count: 3, cards: { ...others, elsewhere: Yx1bG } };
    const lurrus = lurrusIn({ ...deck, boards: { ...deck.boards, sideboard } });
    expect(lurrus.map(({ section }) => section)).toEqual(["companion"]);
  });

  it("finds the companion by its name when the sideboard holds another printing of it", () => {
    const deck = edited(({ boards }) => {
      const mirror = boards.sideboard.cards.Yx1bG;
      mirror.card = { ...mirror.card, scryfall_id: "00000000-0000-4000-8000-000000000002" };
    });
    expect(lurrusIn(deck).map(({ section }) => section)).toEqual(["companion"]);
  });

  it("checks the sideboard's count with the companion still in it", () => {
    expect(why(edited(({ boards }) => (boards.sideboard.count = 2)))).toBe("shape");
  });

  it("checks the sideboard's copies against the bounds before the companion's come off", () => {
    const badId = edited(({ boards }) => (boards.sideboard.cards.Yx1bG.card.scryfall_id = "Yx1bG"));
    expect(why(badId)).toBe("shape");
    const tooMany = edited(({ boards: { sideboard } }) => {
      sideboard.cards.Yx1bG.quantity = 1_000;
      sideboard.count = 1_002;
    });
    expect(why(tooMany)).toBe("shape");
  });
});

describe("readMoxfieldDeck refuses", () => {
  it("another deck than the one asked for", () => {
    expect(why(body(), "someOtherDeck000000001")).toBe("mismatch");
  });

  it("a private deck, and a visibility it doesn't know", () => {
    expect(why({ ...body(), visibility: "private" })).toBe("private");
    expect(why({ ...body(), visibility: "friends" })).toBe("shape");
    expect(why({ ...body(), visibility: "public" })).toBe("read");
  });

  it("a board whose count isn't its entries' copies", () => {
    expect(why(edited(({ boards }) => (boards.mainboard.count = 11)))).toBe("shape");
  });

  it("printings whose copies aren't their entry's", () => {
    const deck = edited(
      ({ boards }) => (boards.mainboard.cards.EbPg6.printingData[0]!.quantity = 3),
    );
    expect(why(deck)).toBe("shape");
  });

  it("a body that isn't a deck, or a board that isn't a board", () => {
    const deck = body();
    const notDecks = [null, [], "deck", { ...deck, boards: undefined }];
    expect(notDecks.map((value) => why(value))).toEqual(Array(4).fill("shape"));
    expect(why({ ...deck, boards: { ...deck.boards, mainboard: { count: -1, cards: {} } } })).toBe(
      "shape",
    );
    expect(why({ ...deck, boards: { ...deck.boards, sideboard: { count: 0 } } })).toBe("shape");
  });

  it("a deck past the deck list's bounds", () => {
    const deck = body();
    const [plains] = Object.values(deck.boards.mainboard.cards);
    const cards = Object.fromEntries(
      Array.from({ length: 1_001 }, (_, index) => [
        `card${index}`,
        { ...plains, printingData: [] },
      ]),
    );
    const mainboard = { count: 4 * 1_001, cards };
    expect(why({ ...deck, boards: { ...deck.boards, mainboard } })).toBe("shape");
  });
});

describe("readMoxfieldDeck on a collector number with an unpaired surrogate", () => {
  const withNumber = (cn: string) =>
    edited(({ boards }) => (boards.mainboard.cards.EbPg6.printingData[0]!.card.cn = cn));

  it("refuses the deck, naming the entry, whichever half it holds", () => {
    for (const half of ["\ud800", "\udc00"]) {
      expect(readMoxfieldDeck(withNumber(half))).toEqual({
        ok: false,
        why: "shape",
        message:
          "Moxfield's deck is not in the shape we read: entries.0.collectorNumber: holds an unpaired surrogate",
      });
    }
  });

  it("keeps a pair whole", () => {
    expect(read(withNumber("\u{1d7d9}")).entries[0]?.collectorNumber).toBe("\u{1d7d9}");
  });
});

describe("readMoxfieldDeck's finishes", () => {
  const finishOf = (change: Record<string, unknown>) => {
    const result = readMoxfieldDeck(
      edited(({ boards }) => Object.assign(boards.mainboard.cards.EJ51g, change)),
    );
    if (!result.ok) return result.why;
    return result.deck.entries.find(({ name }) => name === "Dark Ritual")?.finish;
  };

  it("reads nonFoil and nonfoil as nonfoil, and foil and etched as they are", () => {
    const finishes = ["nonFoil", "nonfoil", "foil", "etched"].map((finish) => finishOf({ finish }));
    expect(finishes).toEqual(["nonfoil", "nonfoil", "foil", "etched"]);
  });

  it("goes by isFoil when there is no finish", () => {
    expect(finishOf({ finish: null, isFoil: true })).toBe("foil");
    expect(finishOf({ finish: undefined, isFoil: false })).toBe("nonfoil");
    expect(finishOf({ finish: "", isFoil: true })).toBe("foil");
    expect(finishOf({ finish: "", isFoil: false })).toBe("nonfoil");
  });

  it("refuses a finish it doesn't know", () => {
    expect(finishOf({ finish: "shiny" })).toBe("shape");
  });
});

describe("readMoxfieldDeck fast path and Zod fallback parity", () => {
  it("trims source and entry names while preserving printingData and unknown boards", () => {
    const deck = edited((d) => {
      d.name = "  Fixture Test Deck  ";
      d.boards.mainboard.cards.EJ51g.card.name = "  Dark Ritual  ";
      // Outer entry holds 1,000 copies split across two valid printings of 500 each.
      const split = d.boards.mainboard.cards.EbPg6;
      split.quantity = 1_000;
      split.printingData = [
        { ...split.printingData[0]!, quantity: 500 },
        { ...split.printingData[1]!, quantity: 500 },
      ];
      d.boards.mainboard.count = 1_008;
      (d.boards as Record<string, unknown>).uncounted = { cards: {} };
    });
    const parsed = read(deck);
    expect(parsed.source.kind === "moxfield" && parsed.source.name).toBe("Fixture Test Deck");
    expect(parsed.entries.find(({ setCode }) => setCode === "sum")?.name).toBe("Dark Ritual");
    expect(parsed.leftOut).toEqual([
      { kind: "unknown-board", label: "uncounted", detail: "not read" },
    ]);
    expect(deckListShape.parse(parsed)).toEqual(parsed);
  });

  it("falls back to Zod with exact error messages on malformed entries and text", () => {
    const badOuter = edited(({ boards }) => {
      (boards.mainboard.cards.EbPg6.card as Record<string, unknown>).name = 42;
    });
    expect(readMoxfieldDeck(badOuter)).toEqual({
      ok: false,
      why: "shape",
      message: expect.stringContaining("boards.mainboard:"),
    });

    const nulInLang = edited(({ boards }) => {
      boards.mainboard.cards.EJ51g.card.lang = "e\0n";
    });
    expect(readMoxfieldDeck(nulInLang)).toEqual({
      ok: false,
      why: "shape",
      message: expect.stringContaining("holds a NUL character"),
    });

    const badSurrogateInSet = edited(({ boards }) => {
      boards.mainboard.cards.EJ51g.card.set = "s\ud800m";
    });
    expect(readMoxfieldDeck(badSurrogateInSet)).toEqual({
      ok: false,
      why: "shape",
      message: expect.stringContaining("holds an unpaired surrogate"),
    });

    const blankDeckName = edited((d) => {
      d.name = "   ";
    });
    expect(readMoxfieldDeck(blankDeckName)).toEqual({
      ok: false,
      why: "shape",
      message: expect.stringContaining("source.name:"),
    });
  });
});

describe("readMoxfieldDeck's boards", () => {
  it("leaves out and names a board it doesn't know", () => {
    const deck = body();
    const holidays = { count: 2, cards: {} };
    const result = read({ ...deck, boards: { ...deck.boards, holidays } });
    expect(result.leftOut).toEqual([
      { kind: "unknown-board", label: "holidays", detail: "2 copies, not read" },
    ]);
    expect(result.entries).toEqual(read(body()).entries);
  });

  it("refuses a deck missing one of the twelve, even an empty one", () => {
    for (const board of ["mainboard", "schemes"]) {
      expect(why(edited(({ boards }) => Reflect.deleteProperty(boards, board)))).toBe("shape");
    }
    expect(why({ ...body(), boards: {} })).toBe("shape");
  });
});

describe("deckListShape", () => {
  const entry = { section: "main", quantity: 1, name: "Plains" };
  const deckList = (entries: object[]) => ({ source: { kind: "paste" }, entries, leftOut: [] });
  const fits = (entries: object[]) => deckListShape.safeParse(deckList(entries)).success;

  it("takes up to 1,000 entries", () => {
    expect(fits(Array.from({ length: 1_000 }, () => entry))).toBe(true);
    expect(fits(Array.from({ length: 1_001 }, () => entry))).toBe(false);
  });

  it("takes 1 to 999 copies of an entry", () => {
    const taken = [0, 1, 999, 1_000, 1.5].map((quantity) => fits([{ ...entry, quantity }]));
    expect(taken).toEqual([false, true, true, false, false]);
  });

  it("takes a name of 1 to 200 characters, trimmed", () => {
    const names = ["", "   ", "a".repeat(200), "a".repeat(201)];
    expect(names.map((name) => fits([{ ...entry, name }]))).toEqual([false, false, true, false]);
    const parsed = deckListShape.parse(deckList([{ ...entry, name: "  Plains " }]));
    expect(parsed.entries[0]?.name).toBe("Plains");
  });

  it("refuses a NUL character in any text", () => {
    expect(fits([{ ...entry, name: "Pla\0ins" }])).toBe(false);
    expect(fits([{ ...entry, setCode: "m2\0" }])).toBe(false);
  });

  it("refuses an unpaired surrogate in the text a lookup sends, and takes a pair", () => {
    const [high, low, pair] = ["\ud800", "\udc00", "\u{1d7d9}"];
    const lookupFields = ["name", "setCode", "collectorNumber"];
    for (const field of lookupFields) {
      const taken = [high, low, pair].map((text) => fits([{ ...entry, [field]: `a${text}` }]));
      expect(taken, field).toEqual([false, false, true]);
    }
  });

  it("takes a Scryfall id only in its UUID shape", () => {
    const scryfallId = "2f6778ff-6c1c-498a-bbfa-46c35b77a72a";
    expect(fits([{ ...entry, scryfallId }])).toBe(true);
    expect(fits([{ ...entry, scryfallId: "EPKwp" }])).toBe(false);
  });

  it("refuses a field it doesn't name", () => {
    expect(fits([{ ...entry, price: 1 }])).toBe(false);
  });
});

describe("includedSections", () => {
  it("counts eight boards by default, and adds the optional boards asked for", () => {
    const defaults = [
      "main",
      "commander",
      "companion",
      "signature_spell",
      "sideboard",
      "attractions",
      "stickers",
      "contraptions",
    ];
    expect([...includedSections()]).toEqual(defaults);
    const asked = [...includedSections(new Set(["maybe", "tokens"]))];
    expect(asked).toEqual([...defaults, "maybe", "tokens"]);
  });
});
