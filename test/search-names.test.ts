import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { search, type SearchRequest } from "@/db/search/engine";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  editedLine,
  loadPrintings,
  markMissing,
  printingId,
  searchLine,
  searchLines,
} from "./search-fixtures";
import { researchNoteIsWords, researchNoteWords } from "./search-words";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
  await loadPrintings(database, searchLines);
});

afterAll(async () => {
  await database.close();
});

// These tests load no stock, so they search every card (decision 60).
async function find(text: string, options: Omit<SearchRequest, "text"> = {}) {
  const result = await search(database.db, { text: `${text} include:unstocked`, ...options });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return result;
}

const names = async (text: string) => (await find(text)).cards.map((card) => card.name);

const BOLTS = [
  "Boltwing Marauder",
  "Emeritus of Conflict // Lightning Bolt",
  "Firebolt",
  "Lightning Bolt",
];

describe("searching names", () => {
  it("matches plain words inside names, ignoring accents, hyphens, punctuation and capitals", async () => {
    const limDul = ["Lim-Dûl's Hex", "Lim-Dûl the Necromancer"];
    expect(await names("limdul")).toEqual(limDul);
    expect(await names("lim-dul")).toEqual(limDul);
    expect(await names("LIM-DÛL")).toEqual(limDul);
    expect(await names("name:limdul")).toEqual(limDul);
    expect(await names("bolt")).toEqual(BOLTS);
  });

  // Old printings spell Aether with Æ, and players still type it.
  it("reads Æ as ae", async () => {
    expect(await names("æther")).toEqual(["Aether Vial"]);
    expect(await names('!"Æther Vial"')).toEqual(["Aether Vial"]);
  });

  it("matches a quoted phrase as one piece", async () => {
    expect(await names('"lightning bolt"')).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Lightning Bolt",
    ]);
    expect(await names('"bolt lightning"')).toEqual([]);
  });

  it("matches ! with the exact name, or one face's name, ignoring capitals and accents", async () => {
    const bolts = ["Emeritus of Conflict // Lightning Bolt", "Lightning Bolt"];
    expect(await names('!"Lightning Bolt"')).toEqual(bolts);
    expect(await names('!"lightning bolt"')).toEqual(bolts);
    expect(await names("!fire")).toEqual(["Fire // Ice"]);
    expect(await names('!"fire // ice"')).toEqual(["Fire // Ice"]);
    expect(await names('!"lim-dul the necromancer"')).toEqual(["Lim-Dûl the Necromancer"]);
    expect(await names("!bolt")).toEqual([]);
  });

  // Each worked out on Scryfall, Oct 30, 2026: name:/^lightning bolt$/ gave Lightning
  // Bolt alone, name:/fire \/\/ ice/ gave Fire // Ice, and name:/lim-dul/ nothing.
  it("runs a name: pattern over the whole name, as written", async () => {
    expect(await names("name:/^lightning bolt$/")).toEqual(["Lightning Bolt"]);
    expect(await names("name:/fire \\/\\/ ice/")).toEqual(["Fire // Ice"]);
    expect(await names("name:/LIM-DÛL/")).toEqual(["Lim-Dûl's Hex", "Lim-Dûl the Necromancer"]);
    expect(await names("name:/lim-dul/")).toEqual([]);
    expect(await names("name:/\\bbolt\\b/")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Lightning Bolt",
    ]);
    expect(await names("bolt -name:/^fire/")).toEqual([
      "Boltwing Marauder",
      "Emeritus of Conflict // Lightning Bolt",
      "Lightning Bolt",
    ]);
  });

  it("ignores a name: pattern that isn't valid, with a warning, and searches the rest", async () => {
    const result = await find("name:/bolt(/ shock");
    expect(result.cards.map((card) => card.name)).toEqual(["Shock"]);
    expect(result.warnings).toEqual([
      {
        text: "name:/bolt(/",
        kind: "invalid",
        reason: "invalid pattern: parentheses () not balanced",
      },
    ]);
  });

  it("keeps spaces and punctuation in an exact name", async () => {
    const wasteLand = editedLine(searchLine("Wasteland"), 1, {
      name: "Waste Land",
      oracle_id: "00000000-0000-4000-8000-0000000000a1",
    });
    await loadPrintings(database, [wasteLand]);
    expect(await names("wasteland")).toEqual(["Waste Land", "Wasteland"]);
    expect(await names("!wasteland")).toEqual(["Wasteland"]);
  });

  it("combines words with and, or, brackets and minus signs, and binds and tighter than or", async () => {
    expect(await names("bolt or shock")).toEqual([...BOLTS, "Shock"]);
    expect(await names("(bolt or shock) -fire")).toEqual([
      "Boltwing Marauder",
      "Emeritus of Conflict // Lightning Bolt",
      "Lightning Bolt",
      "Shock",
    ]);
    expect(await names("bolt -lightning")).toEqual(["Boltwing Marauder", "Firebolt"]);
    expect(await names("fire or lightning bolt")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      "Fire // Ice",
      "Lightning Bolt",
    ]);
    expect(await names("(fire or lightning) bolt")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Firebolt",
      "Lightning Bolt",
    ]);
  });
});

describe("search results", () => {
  it("give one result per card, in name order ignoring spaces, punctuation, accents and capitals", async () => {
    expect(await names('agent or "good day"')).toEqual([
      "Agents of HYDRA",
      "Agent Venom",
      "A Good Day to Die",
    ]);
    // Lightning Bolt has two printings here.
    expect(await names("lightning")).toEqual([
      "Emeritus of Conflict // Lightning Bolt",
      "Lightning Bolt",
    ]);
  });

  it("show each card by its newest released printing", async () => {
    const preview = editedLine(searchLine("Lightning Bolt", "m11"), 2, {
      released_at: "2099-01-01",
    });
    await loadPrintings(database, [preview]);
    const bolt = (await find('!"lightning bolt"')).cards.find(
      (card) => card.name === "Lightning Bolt",
    );
    expect(bolt?.printing).toMatchObject({
      setCode: "m11",
      collectorNumber: "149",
      releasedAt: "2010-07-16",
    });
    expect(bolt?.oracleId).toBe(JSON.parse(searchLine("Lightning Bolt", "lea")).oracle_id);
  });

  it("never show a printing with a content warning, and is:contentwarning matches nothing", async () => {
    expect(await names("invoke prejudice")).toEqual([]);

    // A newer printing with a content warning still loses to an older one without.
    const withoutWarning = editedLine(searchLine("Invoke Prejudice"), 3, {
      released_at: "1994-01-01",
      content_warning: undefined,
    });
    await loadPrintings(database, [withoutWarning]);
    const { cards } = await find("invoke prejudice");
    expect(cards.map((card) => [card.name, card.printing.collectorNumber])).toEqual([
      ["Invoke Prejudice", "s3"],
    ]);

    expect(await names("is:contentwarning")).toEqual([]);
    expect(await names("is:contentwarning or shock")).toEqual(["Shock"]);
    expect(await names("shock not:contentwarning")).toEqual(["Shock"]);
  });

  it("read has: as is:, and not: as -is:", async () => {
    // Scryfall: is:watermark and has:watermark both give 4,701 printings, not:x is
    // -is:x, and -not:x is is:x (research note §4 and §2).
    expect(await names("has:contentwarning")).toEqual(await names("is:contentwarning"));
    expect(await names("has:contentwarning or shock")).toEqual(["Shock"]);
    const withoutContentWarning = await names("-is:contentwarning");
    expect(withoutContentWarning).toContain("Shock");
    expect(withoutContentWarning).not.toContain("Invoke Prejudice");
    expect(await names("not:contentwarning")).toEqual(withoutContentWarning);
    expect(await names("NOT:ContentWarning")).toEqual(withoutContentWarning);
    expect(await names("-not:contentwarning")).toEqual(await names("is:contentwarning"));
  });

  it("never show a missing printing, even to a search naming it exactly (decision 77)", async () => {
    await markMissing(database, [printingId("Shock")]);
    expect(await names('!"shock"')).toEqual([]);
    expect(await names("shock or firebolt")).toEqual(["Firebolt"]);
    expect(await names("-shock firebolt")).toEqual(["Firebolt"]);
  });

  it("show a card with a missing printing by one Scryfall still lists", async () => {
    // m11's is the newer of Lightning Bolt's two printings.
    await markMissing(database, [printingId("Lightning Bolt", "m11")]);
    const bolt = (await find('!"lightning bolt"')).cards.find(
      (card) => card.name === "Lightning Bolt",
    );
    expect(bolt?.printing.setCode).toBe("lea");
  });

  it("ignore a pattern after is:, not: or has:, with a warning", async () => {
    // Scryfall: `t:pest is:/spell/` gives the 8 Pests, and says "Unknown regular
    // expression keyword “is”"; so too not: and has: (Oct 30, 2026).
    for (const text of ["is:/contentwarning/", "not:/contentwarning/", "has:/watermark/"]) {
      const result = await find(`shock ${text}`);
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Shock"]);
      expect(result.warnings, text).toEqual([
        { text, kind: "unknown", reason: "is: takes no pattern" },
      ]);
    }
  });

  it("come a page at a time, with the total", async () => {
    const page = async (n: number) => {
      const result = await find("bolt or shock", { page: n, pageSize: 2 });
      return { names: result.cards.map((card) => card.name), total: result.total };
    };
    expect(await page(1)).toEqual({ names: BOLTS.slice(0, 2), total: 5 });
    expect(await page(2)).toEqual({ names: BOLTS.slice(2, 4), total: 5 });
    expect(await page(3)).toEqual({ names: ["Shock"], total: 5 });
    expect(await page(4)).toEqual({ names: [], total: 5 });
  });
});

describe("words search ignores", () => {
  it("come back as warnings naming each word and its reason, and the rest of the search runs", async () => {
    const result = await find("bolt cube:vintage foo:bar is:fwb )");
    expect(result.cards.map((card) => card.name)).toEqual(BOLTS);
    expect(result.warnings).toEqual([
      { text: "cube:vintage", kind: "no-data", reason: expect.stringMatching(/cube/) },
      { text: "foo:bar", kind: "unknown", reason: expect.stringMatching(/foo/) },
      { text: "is:fwb", kind: "no-data", reason: expect.stringMatching(/every language/) },
      { text: ")", kind: "skipped", reason: expect.any(String) },
    ]);
  });

  // A word the reader marks as searched needs a condition in the engine too.
  it("never make a search fail: every word in the research note runs or is ignored", async () => {
    const texts = [
      ...researchNoteWords.map(([typed, , value]) => `${typed}:${value}`),
      ...researchNoteIsWords.flatMap((value) => [`is:${value}`, `not:${value}`]),
    ];
    for (const text of texts) {
      const result = await search(database.db, { text });
      // An include:, prefer:, unique:, order: or direction: word alone, such as
      // include:extras, is an empty search.
      expect(result.ok || result.refusal, text).toSatisfy(
        (outcome) =>
          outcome === true ||
          outcome === "all-ignored" ||
          (outcome === "empty" && /^(include|prefer|unique|order|sort|direction):/.test(text)),
      );
    }
    // One search per word, twice for an is: word: past 5 s on PGlite once #44's
    // nicknames were built (5.2 s, Nov 2).
  }, 30_000);

  it("refuse the search when every word is ignored", async () => {
    const result = await search(database.db, { text: "cube:vintage -is:fwb" });
    expect(result).toMatchObject({ ok: false, refusal: "all-ignored" });
    expect(result.warnings.map((warning) => warning.text)).toEqual(["cube:vintage", "-is:fwb"]);
  });
});

describe("refusals", () => {
  it("refuse an empty search", async () => {
    expect(await search(database.db, { text: "   " })).toMatchObject({
      ok: false,
      refusal: "empty",
    });
  });

  it("refuse text over 1,000 characters (decision 71)", async () => {
    expect(await search(database.db, { text: "bolt ".repeat(201) })).toMatchObject({
      ok: false,
      refusal: "too-long",
      message: expect.stringMatching(/1,000/),
    });
  });

  // PGlite doesn't enforce statement timeouts. Holding a lock on the printings makes
  // the search wait past its 5 seconds.
  it.runIf(hasRealPostgres)(
    "stop a search still running after 5 seconds, and ask for a narrower one (decision 71)",
    { timeout: 20_000 },
    async () => {
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const result = await other.begin(async (tx) => {
          await tx`LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE`;
          return search(database.db, { text: "bolt" });
        });
        expect(result).toMatchObject({
          ok: false,
          refusal: "timed-out",
          message: expect.stringMatching(/narrow your search/i),
        });
      } finally {
        await other.end();
      }
    },
  );
});

describe("search", () => {
  it("never calls Scryfall (decision 58)", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("search went online"));
    try {
      await names("bolt or shock");
      await names('!"Lightning Bolt"');
      await search(database.db, { text: "cube:vintage t:instant" });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
});
