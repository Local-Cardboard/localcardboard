import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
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
import { resetSubmissionSweep, sweepSubmissions } from "@/lib/deck/submission-claims";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "../db";
import {
  DECK_LINK,
  moxfieldDeck,
  startMoxfieldStandIn,
  type MoxfieldStandIn,
} from "../moxfield-stand-in";
import { turns } from "../proofs/every-order";
import { fakeClock, resetDeckLine, timeLeft } from "../proofs/pr1167-submissions-clock";
import { loadPrintings, printingId, searchLine, testShops } from "../search-fixtures";

// Laws of deck submissions, deck checks and their commands that the code breaks today. Each test
// states the law, and turns red when a fix makes it hold.

const LIST = JSON.stringify({ list: "1 Shock" });
const LINK = JSON.stringify({ link: DECK_LINK });

let database: TestDatabase;
let standIn: MoxfieldStandIn;

beforeAll(async () => {
  database = await openTestDatabase();
  standIn = await startMoxfieldStandIn();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [searchLine("Shock")]);
});

beforeEach(async () => {
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  vi.spyOn(console, "error").mockImplementation(() => {});
  standIn.asked.length = 0;
  const shock = { quantity: 1, name: "Shock", scryfallId: printingId("Shock") };
  standIn.answer(200, moxfieldDeck([shock]));
  await database.rows(sql`TRUNCATE deck_submission, moxfield_pace`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetDeckSubmissions();
  resetSubmissionSweep();
  resetMoxfieldGate();
  resetDeckLine();
});

afterAll(async () => {
  await standIn.close();
  await database.rows(sql`TRUNCATE deck_submission, moxfield_pace`);
  await resetShops(database);
  await resetScryfall(database);
  await database.close();
});

interface Send {
  id?: string;
  signal?: AbortSignal;
  deck?: Db;
  claims?: Db;
  moxfield?: Db;
}

async function send(
  body: string,
  { id, signal, deck = database.db, claims = database.db, moxfield = database.db }: Send = {},
) {
  const headers = id ? { "Deck-Submission-ID": id } : undefined;
  const request = new Request("http://127.0.0.1/api/deck", {
    method: "POST",
    body,
    headers,
    signal,
  });
  const pools = { deck, claims, moxfield };
  const { response } = await answerDeck((pool) => pools[pool], request, {
    endpoint: standIn.endpoint,
  });
  const { refusal } = (await response.json()) as { refusal?: string };
  return refusal ?? "a result";
}

// A pool whose transactions wait to begin until `next` lets the oldest one through, or `all`
// lets every one through from then on.
function held(run: Db["transaction"] = (...work) => database.db.transaction(...work)) {
  const waiting: (() => void)[] = [];
  let begun = 0;
  let open = false;
  const transaction = async (...work: Parameters<Db["transaction"]>) => {
    begun++;
    if (!open) await new Promise<void>((resolve) => waiting.push(resolve));
    return run(...work);
  };
  const reached = (count: number) =>
    vi.waitFor(() => expect(begun).toBeGreaterThanOrEqual(count), { interval: 1 });
  const next = () => waiting.shift()!();
  const all = () => {
    open = true;
    for (const go of waiting.splice(0)) go();
  };
  return { db: { transaction } as unknown as Db, reached, next, all };
}

const hung = { transaction: () => new Promise<never>(() => {}) } as unknown as Db;

describe("a submission ID", () => {
  // Copy one joins another player's check, which ends while Postgres saves the ID. Copy two
  // starts its own check and finds the ID taken, and copy one then takes copy two's refusal.
  it.fails("is refused as already submitted only when something started under it", async () => {
    const id = randomUUID();
    const timedOut = () => Promise.reject(Object.assign(new Error("canceled"), { code: "57014" }));
    const others = held(timedOut);
    const claims = held();
    const deck = vi.fn((...work: Parameters<Db["transaction"]>) =>
      database.db.transaction(...work),
    );
    const under = { id, claims: claims.db, deck: { transaction: deck } as unknown as Db };
    const other = send(LIST, { deck: others.db });
    await others.reached(1);
    const one = send(LIST, under);
    await claims.reached(1);
    others.next();
    expect(await other).toBe("timed-out");
    const two = send(LIST, under);
    await claims.reached(2);
    claims.next();
    claims.all();
    const replies = await Promise.all([one, two]);
    const started = deck.mock.calls.length > 0;
    expect(started || !replies.includes("already-submitted"), `both got: ${replies}`).toBe(true);
  });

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

describe("a deck link sent again after its connection broke", () => {
  // The first copy's departure stops the check for good, and a full line then refuses it at
  // once, though a copy that is still connected joined since.
  it.fails("waits for a place as any other check does", async () => {
    const id = randomUUID();
    const stock = held();
    const read = standIn.hold();
    const broken = new AbortController();
    const first = send(LINK, { id, signal: broken.signal });
    await read.reached;
    broken.abort();
    await turns();
    const again = send(LINK, { id });
    const others = [1, 2, 3, 4].map((n) =>
      send(JSON.stringify({ list: `${n} Firebolt` }), { deck: stock.db }),
    );
    await stock.reached(4);
    read.release();
    // The refusal comes at once.
    await Promise.race([first, again, delay(100)]);
    const later = send(LIST);
    stock.all();
    expect(await Promise.all([...others, later])).toEqual(
      Array.from({ length: 5 }, () => "a result"),
    );
    expect(standIn.asked).toHaveLength(1);
    expect(await again).toBe("a result");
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

  // Moxfield's gate can hold a link for 5 s and its request 5 s more. The check has 5 s of its
  // own. Closing the Moxfield slot in Postgres comes on top.
  it.fails("of a link ends within the time a stopping site gives it", async () => {
    const unit = readFileSync("../../deploy/live/lcb-player-api.service", "utf8");
    const stopMs = 1_000 * Number(/^TimeoutStopSec=(\d+)$/m.exec(unit)![1]);
    fakeClock();
    const slot = held();
    const closing = held();
    const moxfield = {
      transaction: slot.db.transaction,
      update: () => ({ set: () => ({ where: () => closing.db.transaction(async () => {}) }) }),
    } as unknown as Db;
    const stock = held();
    const read = standIn.hold();
    const started = performance.now();
    const link = send(LINK, { moxfield, deck: stock.db });
    const pass = async (ms: number, go: () => void) => {
      await vi.advanceTimersByTimeAsync(ms);
      go();
    };
    await slot.reached(1);
    await pass(4_900, slot.next);
    await read.reached;
    await pass(4_900, read.release);
    await closing.reached(1);
    await pass(500, closing.next);
    await stock.reached(1);
    await pass(4_900, stock.next);
    expect(await link).toBe("a result");
    expect(performance.now() - started).toBeLessThanOrEqual(stopMs);
  });
});

describe("the sweep of deck submission IDs a day old", () => {
  const expired = (count: number) =>
    database.rows(sql`INSERT INTO deck_submission (id, claimed_at)
      SELECT gen_random_uuid(), now() - interval '25 hours' FROM generate_series(1, ${count})`);

  // Postgres last measured the table just after a sweep emptied it, so it expects one row. For each
  // row it compares, it then picks the oldest 1,000 again. The newest ID is compared first and
  // kept, the other 1,001 go, and the sweep takes any count but 1,000 for its last batch. With
  // 6,000 rows one batch takes seconds, past its 1 s limit.
  it.fails("deletes them all, however few rows Postgres expects", async () => {
    await expired(1_000);
    await database.rows(sql`DELETE FROM deck_submission`);
    await database.rows(sql`ANALYZE deck_submission`);
    await expired(1_001);
    await database.rows(sql`INSERT INTO deck_submission (id, claimed_at)
      VALUES ('00000000-0000-4000-8000-000000000000', now() - interval '24 hours')`);
    expect(await sweepSubmissions(() => database.db)).toBe(false);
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
