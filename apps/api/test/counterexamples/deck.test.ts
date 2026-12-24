import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import type { CopiesAtShop } from "@/db/stock";
import { findWrittenCards } from "@/db/written-cards";
import { coverDeck, type Need } from "@/lib/deck/cover";
import type { DeckList } from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { moxfieldDeckId, sendDeckRequest } from "@/lib/http-client/moxfield";
import { callMoxfield, resetMoxfieldGate } from "@/lib/moxfield/gate";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { DECK_ID, startMoxfieldStandIn, type MoxfieldStandIn } from "../moxfield-stand-in";
import { waitOnSetTimeout } from "../proofs/deck-explore";
import { editedLine, loadPrintings, loadSets, searchLine, setListLines } from "../search-fixtures";

// Laws of the deck check that the code breaks today. Each test asserts the right behaviour
// and is expected to fail. When a fix makes one pass, Vitest reports it: move the test to the
// ordinary suite as a plain `it`.

let database: TestDatabase;
let standIn: MoxfieldStandIn;

beforeAll(async () => {
  database = await openTestDatabase();
  standIn = await startMoxfieldStandIn();
});

beforeEach(async () => {
  resetMoxfieldGate();
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  await database.rows(sql`TRUNCATE moxfield_pace`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetMoxfieldGate();
});

afterAll(async () => {
  await standIn.close();
  await database.rows(sql`TRUNCATE moxfield_pace`);
  await database.close();
});

function pasted(...lines: string[]): DeckList {
  const result = readPastedDeck(lines.join("\n"));
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

describe("the copies a shop's cover takes", () => {
  it.fails("give each entry the printing it names when every copy costs the same", () => {
    const line = ([scryfallId, quantity]: [string, number]): CopiesAtShop => ({
      shop: "shop",
      cardKey: "bolt",
      scryfallId,
      setCode: scryfallId,
      collectorNumber: "1",
      finish: "nonfoil",
      condition: "near_mint",
      lang: "en",
      quantity,
      shopPriceCents: 100,
      lastUpdated: new Date("2026-11-03T08:00:00Z"),
      madeUp: false,
    });
    const need = ([quantity, printing]: [number, string]): Need => ({
      entry: { section: "main", quantity, name: "Lightning Bolt" },
      cardKey: "bolt",
      printing,
    });
    // The first entry wants one m11 more than the shop has. The copy it takes instead must be
    // one the other entries can spare: the m21 nobody names, then the second lea.
    const cases: { asks: [number, string][]; stock: [string, number][] }[] = [
      {
        asks: [
          [2, "m11"],
          [1, "lea"],
        ],
        stock: [
          ["lea", 1],
          ["m21", 1],
          ["m11", 1],
        ],
      },
      {
        asks: [
          [2, "m11"],
          [1, "lea"],
          [1, "m21"],
        ],
        stock: [
          ["m11", 1],
          ["lea", 2],
          ["m21", 1],
        ],
      },
    ];
    for (const { asks, stock } of cases) {
      for (const order of [stock, stock.toReversed()]) {
        const cover = coverDeck(asks.map(need), order.map(line), [{ slug: "shop" }], "any");
        const [, ...others] = cover.shops[0]!.needs;
        const given = others.map(({ lines }) => lines.map(({ scryfallId }) => scryfallId));
        expect(given).toEqual(asks.slice(1).map(([, printing]) => [printing]));
      }
    }
  });
});

describe("a pasted deck list", () => {
  it.fails("counts a companion written again in the sideboard once, whatever the count there", () => {
    // MTG Arena writes the companion under both headings, and a link's sideboard count holds
    // it too. The paste reader drops the second line only when the two lines are equal, so
    // this list asks shops for 3 copies where the same deck's link asks for 2.
    const deck = pasted(
      "Companion",
      "1 Lurrus of the Dream-Den (IKO) 226",
      "",
      "Deck",
      "4 Shock (M21) 159",
      "",
      "Sideboard",
      "2 Lurrus of the Dream-Den (IKO) 226",
    );
    const lurrus = deck.entries.filter(({ name }) => name === "Lurrus of the Dream-Den");
    expect(lurrus.reduce((copies, { quantity }) => copies + quantity, 0)).toBe(2);
  });

  it.fails("shows a long line it can't read in whole characters", () => {
    const deck = pasted(`!${"a".repeat(198)}\u{1f600} tail`);
    expect(deck.leftOut).toHaveLength(1);
    // Half a surrogate pair has no UTF-8, so it comes back as another character.
    const { detail } = deck.leftOut[0]!;
    expect(Buffer.from(detail, "utf8").toString("utf8")).toBe(detail);
  });
});

describe("two printings with one name, set and collector number", () => {
  it.fails("are told apart the same way whichever was imported first", async () => {
    // GLOSSARY.md allows two such printings. No printing in the test fixtures has a twin.
    const twins = (collector_number: string, ids: number[]) =>
      ids.map((id) => editedLine(searchLine("Shock"), id, { set: "m21", collector_number }));
    const numbers = { "777": twins("777", [901, 902]), "778": twins("778", [903, 904]) };
    const imported = [...numbers["777"], ...numbers["778"].toReversed()];
    const idOf = (line: string) => (JSON.parse(line) as { id: string }).id;
    await resetScryfall(database);
    try {
      await loadSets(database, setListLines);
      for (const line of imported) await loadPrintings(database, [line]);
      const entry = { section: "main", quantity: 1, name: "Shock", setCode: "m21" } as const;
      const found = await findWrittenCards(
        database.db,
        Object.keys(numbers).map((collectorNumber) => ({ ...entry, collectorNumber })),
      );
      // Which of its pair, by Scryfall ID, each entry got.
      const picked = Object.values(numbers).map((pair, at) => {
        const card = found[at]!;
        if (card.found !== "card") throw new Error("the printing was not found");
        return pair.map(idOf).indexOf(card.printing!.scryfallId);
      });
      expect(picked[1]).toBe(picked[0]);
    } finally {
      await resetScryfall(database);
    }
  });
});

describe("the wait between Moxfield requests", () => {
  // The connection breaks as Moxfield answers: the reservation is stored, and the first try at
  // saving the answer fails. Later ones work.
  const failsOneSave = () => {
    let failed = false;
    const update: Db["update"] = (table) => {
      if (failed) return database.db.update(table);
      failed = true;
      throw new Error("connection lost");
    };
    return Object.create(database.db, { update: { value: update } }) as Db;
  };

  // Every way to wait runs on this clock, so a fix may use any of them.
  const onFakeClock = async (work: () => Promise<void>) => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const restoreWaits = waitOnSetTimeout();
    try {
      await work();
    } finally {
      restoreWaits();
      vi.useRealTimers();
    }
  };

  it.fails("lasts 15 minutes after a 429 for every process, even when saving the pause fails", async () => {
    await onFakeClock(async () => {
      const limited = async () => ({ kind: "limited" as const, retryAfterMs: undefined });
      await callMoxfield(failsOneSave(), DECK_ID, limited).catch(() => {});
      // The reservation holds everyone off for 8 seconds, time enough to save the pause again.
      for (let second = 0; second < 8; second++) {
        await vi.advanceTimersByTimeAsync(1_000);
        await database.rows(sql`SELECT 1`);
      }
    });
    // Another process, once the reservation has run out.
    resetMoxfieldGate();
    await database.rows(sql`UPDATE moxfield_pace SET in_flight_until = clock_timestamp()`);
    const send = vi.fn(async () => ({ kind: "not-found" as const }));
    await callMoxfield(database.db, DECK_ID, send);
    expect(send).not.toHaveBeenCalled();
  });

  it.fails("never costs a player the deck Moxfield already sent", async () => {
    const answer = { kind: "deck" as const, body: { name: "deck" } };
    const read = await callMoxfield(failsOneSave(), DECK_ID, async () => answer).catch(
      (error: Error) => error.message,
    );
    expect(read).toMatchObject(answer);
  });

  it.fails("ends for each player within 10 seconds, even when Postgres never answers", async () => {
    // At most 5 seconds for a turn and 5 for Moxfield's answer.
    const never = new Promise<never>(() => {});
    const claims = { transaction: () => never };
    const saves = {
      transaction: async () => ({ ok: true, lease: "lease" }),
      update: () => ({ set: () => ({ where: () => never }) }),
    };
    await onFakeClock(async () => {
      const ended: string[] = [];
      for (const [stuck, db] of Object.entries({ claims, saves })) {
        resetMoxfieldGate();
        const end = () => void ended.push(stuck);
        const send = async () => ({ kind: "not-found" as const });
        void callMoxfield(db as unknown as Db, DECK_ID, send).then(end, end);
        await vi.advanceTimersByTimeAsync(10_000);
      }
      expect(ended).toEqual(["claims", "saves"]);
    });
  });

  it.fails("is never longer than Moxfield asked: a Retry-After of 3600.5 is not 1,573 years", async () => {
    standIn.answer(429, {}, { "retry-after": "3600.5" });
    const answer = await sendDeckRequest(moxfieldDeckId(DECK_ID)!, { endpoint: standIn.endpoint });
    if (answer.kind !== "limited") throw new Error(answer.kind);
    expect(answer.retryAfterMs ?? 0).toBeLessThanOrEqual(3_601_000);
  });
});
