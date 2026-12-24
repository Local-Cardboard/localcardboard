import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { rows, type Db } from "@/db/query";
import { runSearchCommand } from "@/db/search/command";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { runDeckCommand } from "@/lib/deck/command";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetSubmissionSweep } from "@/lib/deck/submission-claims";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import { turns } from "../proofs/every-order";
import { fakeClock, resetDeckLine, timeLeft } from "../proofs/pr1167-submissions-clock";
import { loadPrintings, printingId, searchLine, testShops } from "../search-fixtures";

// Laws of deck submissions, deck checks and their commands that the code breaks today. Each test
// states the law, and turns red when a fix makes it hold.

const LIST = JSON.stringify({ list: "1 Shock" });

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [searchLine("Shock")]);
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await database.rows(sql`TRUNCATE deck_submission`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetDeckSubmissions();
  resetSubmissionSweep();
  resetDeckLine();
});

afterAll(async () => {
  await database.rows(sql`TRUNCATE deck_submission`);
  await resetShops(database);
  await resetScryfall(database);
  await database.close();
});

async function send(body: string, { id, claims = database.db }: { id?: string; claims?: Db } = {}) {
  const headers = id ? { "Deck-Submission-ID": id } : undefined;
  const request = new Request("http://127.0.0.1/api/deck", { method: "POST", body, headers });
  const { response } = await answerDeck(
    (pool) => (pool === "claims" ? claims : database.db),
    request,
  );
  const { refusal } = (await response.json()) as { refusal?: string };
  return refusal ?? "a result";
}

const hung = { transaction: () => new Promise<never>(() => {}) } as unknown as Db;

describe("a submission ID", () => {
  // The wait may take 4 s and saving the ID 1 s, which is all of the check's 5 s. No guide says
  // how long a check must have.
  it.fails("is used up only by a check with a second to run, as one without an ID has", async () => {
    fakeClock();
    expect(await timeLeft({ first: 3_990, upload: 0 })).toBe(1_010);
    const left = await timeLeft({ first: 3_990, upload: 0, claim: 990 });
    if (left !== undefined) expect(left).toBeGreaterThanOrEqual(1_000);
  });

  // A claim holds one of the four places for up to a second, and the line counts as stalled
  // after 200 ms. pools.test.ts shows other decks going on beside three such claims.
  it.fails("that Postgres is slow to save costs no player without an ID a check", async () => {
    fakeClock();
    for (const n of [1, 2, 3, 4])
      void send(JSON.stringify({ list: `${n} Firebolt` }), { id: randomUUID(), claims: hung });
    await turns();
    const plain = send(LIST);
    await turns();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await plain).toBe("a result");
  });
});

describe("a deck check", () => {
  it.runIf(hasRealPostgres).fails("is refused as unavailable when Postgres drops it", async () => {
    const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const site = drizzle({ client });
    // The server closes the check's connection, as a restart or an operator does.
    const transaction = (work: (tx: Db) => Promise<unknown>) =>
      site.transaction(async (tx) => {
        const [{ pid }] = (await rows<{ pid: number }>(
          tx as unknown as Db,
          sql`SELECT pg_backend_pid() AS pid`,
        )) as [{ pid: number }];
        await database.rows(sql`SELECT pg_terminate_backend(${pid})`);
        return work(tx as unknown as Db);
      });
    const deck = { transaction } as unknown as Db;
    let status: number | string;
    try {
      const request = new Request("http://127.0.0.1/api/deck", { method: "POST", body: LIST });
      // What the route runs.
      const answer = answerOrRefuse(() => answerDeck(() => deck, request), "Deck checks");
      status = await answer.then(
        ({ response }) => response.status,
        (error: { cause?: { code?: string }; code?: string }) =>
          `an empty 500 (${error.cause?.code ?? error.code})`,
      );
    } finally {
      await client.end();
    }
    expect(status).toBe(503);
  });
});

describe("the commands", () => {
  const stock = (source: string, shopPrice: string) =>
    writeShopStock(database.db, {
      shop: "test-downtown",
      source,
      arrivedAt: new Date(),
      lines: [
        {
          scryfallId: printingId("Shock"),
          finish: "nonfoil",
          condition: "near_mint",
          lang: "en",
          shopPrice,
          quantity: 1,
        },
      ],
    });

  // An import replaces the shop's made-up stock right after the command read it, before the
  // command asks which shops hold made-up stock.
  async function whileImported(run: (db: Db) => Promise<unknown>): Promise<void> {
    await stock("made-up", "0.35");
    const db = Object.create(database.db) as Db;
    db.execute = (async (query: Parameters<Db["execute"]>[0]) => {
      await stock("test", "0.99");
      return database.db.execute(query);
    }) as unknown as Db["execute"];
    await run(db);
  }

  it.fails.each<[string, (db: Db, print: (text: string) => void) => Promise<unknown>]>([
    ["search", (db, print) => runSearchCommand(["shock"], { withDb: (work) => work(db), print })],
    [
      "deck",
      (db, print) =>
        runDeckCommand(["--paste", "-"], {
          withDb: (work) => work(db),
          readStdin: () => Promise.resolve("1 Shock"),
          print,
        }),
    ],
  ])("npm run %s says that prices are made up exactly when they are", async (_, run) => {
    let text = "";
    await whileImported((db) => run(db, (printed) => (text += printed)));
    const line = text.split("\n").find((each) => each.includes("$0."))!;
    expect(line.includes("made-up stock"), line).toBe(line.includes("$0.35"));
  });
});
