import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rows, type Db } from "@/db/query";
import * as engine from "@/db/search/engine";
import { snapshotPlan } from "@/db/search/closed-sql";
import { answerSearch } from "@/db/search/search-endpoint";
import { openTestDatabase, type TestDatabase } from "../db";
import { inPassing, insertPrintings } from "../proofs/search-sql-rows";
import { syntheticId } from "../scryfall-fixtures";
import { editedLine, loadSets, searchLine, setIdOf } from "../search-fixtures";

// Laws the search breaks today. Each it.fails states the right behaviour and goes red when
// someone fixes it. Turn it into a plain test then.

const MADE_UP_SET = "zzz";

describe("a search on Postgres", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await openTestDatabase();
  });
  afterAll(() => database.close());

  // Works on Shock, Lightning Bolt and printings like Shock but for `changes`, which the
  // import takes.
  const shock = searchLine("Shock");
  const having = (changes: Record<string, unknown>[], work: (db: Db) => Promise<void>) =>
    inPassing(database, async (tx) => {
      const lines = changes.map((change, n) => editedLine(shock, n + 1, change));
      await rows(tx, insertPrintings([shock, searchLine("Lightning Bolt", "m11"), ...lines]));
      await work(tx);
    });

  const found = async (db: Db, text: string, unique = "prints") => {
    const result = await engine.search(db, {
      text: `${text} unique:${unique}`,
      includeUnstocked: true,
    });
    if (!result.ok) throw new Error(`${text}: ${result.message}`);
    expect(result.warnings, text).toEqual([]);
    return result.cards.map(({ printing }) => printing);
  };
  const numbers = async (db: Db, text: string) =>
    (await found(db, text)).map(({ collectorNumber }) => collectorNumber);

  const isFoundOnce = async (db: Db, text: string) => {
    const either = [...(await numbers(db, text)), ...(await numbers(db, `-(${text})`))];
    expect(either.sort()).toEqual((await numbers(db, "mv>=0")).sort());
  };

  // The kept warnings are looked up in a plain object, which has names of its own.
  it.fails("answers a word it doesn't know, whatever the word", async () => {
    await expect(engine.search(database.db, { text: "__proto__!=x" })).resolves.toMatchObject({
      ok: true,
      warnings: [],
    });
  });

  it.fails("gives each warning a kind and a reason", async () => {
    const { warnings } = await engine.search(database.db, { text: "constructor<=x" });
    for (const warning of warnings) {
      expect(warning).toMatchObject({ kind: expect.any(String), reason: expect.any(String) });
    }
  });

  // is: words already count a missing format as neither legal nor banned (is-words.ts).
  it.fails.each(["f", "banned", "restricted"])(
    "finds a printing with %s: or with a minus sign when its card data lacks the format",
    async (word) => {
      const { modern } = JSON.parse(shock).legalities;
      await having([{ legalities: { modern } }], (db) => isFoundOnce(db, `${word}:vintage`));
    },
  );

  it.fails("finds each printing with date: or -date: for a set with no release date", async () => {
    await having([], async (db) => {
      const set = {
        ...{ id: setIdOf(MADE_UP_SET), code: MADE_UP_SET, name: "No Date Yet" },
        ...{ set_type: "expansion", icon_svg_uri: "https://svgs.scryfall.io/sets/default.svg" },
        digital: false,
      };
      await loadSets({ ...database, rows: (query) => rows(db, query) }, [JSON.stringify(set)]);
      await isFoundOnce(db, `date:${MADE_UP_SET}`);
    });
  });

  it.fails("finds each printing with is:hybrid or -is:hybrid when a cost is null", async () => {
    await having([{ mana_cost: null }], (db) => isFoundOnce(db, "is:hybrid"));
  });

  // The search index is built from the same SQL, so it can't be rebuilt either.
  it.fails("answers new: whatever the size of a collector number", async () => {
    await having([{ collector_number: "20261231001" }], async (db) => {
      expect(await found(db, "new:art")).not.toEqual([]);
    });
  });

  it.fails("builds the search index whatever the size of a collector number", async () => {
    const newArt = snapshotPlan().terms.find(({ key }) => key === "new|:|art")!;
    await having([{ collector_number: "20261231001" }], async (db) => {
      const query = sql`SELECT (${sql.raw(newArt.sql)}) AS new FROM card_printing`;
      expect(await rows(db, query)).toHaveLength(3);
    });
  });

  it.fails("compares new:flavor by the front's flavour text in a layout it doesn't list", async () => {
    const side = {
      ...{ object: "card_face", name: "Shock", mana_cost: "{R}" },
      ...{ type_line: "Instant", oracle_text: "" },
    };
    const onlyBack = [side, { ...side, flavor_text: "Seen before." }];
    const change = { layout: "new_layout", card_faces: onlyBack, flavor_text: undefined };
    await having([change], async (db) => {
      expect(await numbers(db, "new:flavor")).not.toContain("s1");
    });
  });

  // The index's test for "is also a" minds capitals, and the full test doesn't.
  it.fails("finds a type the rules text gives, whatever its capitals", async () => {
    const change = { oracle_id: syntheticId(90), oracle_text: "This card Is also a Cleric." };
    await having([change], async (db) => {
      expect(await numbers(db, "o:/^~ is also a cleric/")).toEqual(["s1"]);
      expect(await numbers(db, "t:cleric")).toEqual(["s1"]);
    });
  });

  // The daemon's snapshot ranks the numbers in one direction and turns the rank round.
  it.fails.each(["set", "released"])(
    "gives order:%s direction:desc the daemon's order when a number has no digit",
    async (order) => {
      const changes = ["12", "VS", "3"].map((n) => ({ collector_number: n, set: MADE_UP_SET }));
      await having(changes, async (db) => {
        const ranks = await rows<{ sid: string; setnum_rank: string }>(
          db,
          sql.raw(snapshotPlan().queries.printingRanks!),
        );
        const rankOf = new Map(ranks.map(({ sid, setnum_rank }) => [sid, Number(setnum_rank)]));
        const given = await found(db, `s:${MADE_UP_SET} order:${order} direction:desc`);
        const daemons = given.toSorted(
          (a, b) => rankOf.get(b.scryfallId)! - rankOf.get(a.scryfallId)!,
        );
        expect(given.map((p) => p.collectorNumber)).toEqual(daemons.map((p) => p.collectorNumber));
      });
    },
  );

  // Two printings can share a set, a number and a day (GLOSSARY.md, "Printing").
  it.fails("pictures the same printing however the rows are stored", async () => {
    const twin = { set: MADE_UP_SET, collector_number: "5", oracle_id: syntheticId(91) };
    await having(
      [
        { ...twin, lang: "ja" },
        { ...twin, lang: "de" },
      ],
      async (db) => {
        const pictured = async () =>
          (await found(db, `s:${MADE_UP_SET}`, "cards")).map(({ scryfallId }) => scryfallId);
        const before = await pictured();
        expect(before).toHaveLength(1);
        // Writes the row again elsewhere, as an import does, and changes nothing in it.
        await rows(
          db,
          sql`UPDATE card_printing SET updated_at = updated_at WHERE scryfall_id = ${before[0]}`,
        );
        expect(await pictured()).toEqual(before);
      },
    );
  });

  it.fails("refuses a page number too large to read, not with a Postgres error", async () => {
    await expect(engine.search(database.db, { text: "shock", page: 1e18 })).rejects.toBeInstanceOf(
      RangeError,
    );
  });
});
describe("players waiting for a search", () => {
  const nowhere = {} as Parameters<typeof answerSearch>[0];
  const empty: engine.SearchResult = {
    ok: true,
    cards: [],
    coverage: { status: "no-shops", countedShops: 0, shopsWithArrivals: 0 },
    leftOut: 0,
    page: 1,
    pageSize: 175,
    total: 0,
    warnings: [],
  };

  // With a search on Postgres, 4 searches may run. Without one, 24 may.
  it.fails("start as soon as the last search on Postgres ends", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
    const started: string[] = [];
    const lookup = vi
      .spyOn(engine, "searchWithTimeLimit")
      .mockImplementation(async (_, { text }, _ms, beforePostgres) => {
        started.push(text);
        if (text === "postgres") beforePostgres!();
        const ms = text === "postgres" ? 100 : 1_000;
        await new Promise((resolve) => setTimeout(resolve, ms));
        return empty;
      });
    const ask = (q: string) =>
      answerSearch(nowhere, new Request(`https://test.invalid/api/search?q=${q}`));
    const answers: ReturnType<typeof ask>[] = [];
    try {
      for (const q of ["a", "b", "c", "d", "postgres", "waiting"]) {
        answers.push(ask(q));
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(started).not.toContain("waiting");
      await vi.advanceTimersByTimeAsync(101);
      expect(started).toContain("waiting");
    } finally {
      await vi.advanceTimersByTimeAsync(5_000);
      await Promise.all(answers);
      lookup.mockRestore();
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
});
