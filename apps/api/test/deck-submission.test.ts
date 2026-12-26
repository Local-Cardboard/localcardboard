import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { setImmediate } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import type { RequestLine } from "@/db/request-line";
import { loadShops } from "@/db/shops";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions, type RepeatLimits } from "@/lib/deck/same-submission";
import { resetSubmissionSweep, sweepSubmissions } from "@/lib/deck/submission-claims";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import { logged } from "@/lib/request-log";
import { inContract } from "./contract-check";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import type { DeckSiteCommand, DeckSiteEvent, DeckSitePost } from "./deck-site";
import {
  DECK_LINK,
  moxfieldDeck,
  startMoxfieldStandIn,
  type MoxfieldStandIn,
} from "./moxfield-stand-in";
import { fakeClock } from "./proofs/pr1167-submissions-clock";
import { loadPrintings, loadStock, printingId, searchLines, testShops } from "./search-fixtures";

const PASTE = JSON.stringify({ list: "2 Shock\n1 Lightning Bolt\n" });
const OTHER_PASTE = JSON.stringify({ list: "3 Firebolt\n" });
const LINK = JSON.stringify({ link: DECK_LINK });
const RECOVERY = { "Deck-Submission-Attempt": "recovery" };
const BUSY = { status: 503, body: { refusal: "busy", retryAfterSeconds: 1 } };
const ALREADY = {
  status: 409,
  body: {
    ok: false,
    refusal: "already-submitted",
    message: "This deck check already started and its answer is gone. Submit the deck again.",
  },
};
const UNAVAILABLE = { status: 503, body: { refusal: "unavailable" } };

let database: TestDatabase;
let standIn: MoxfieldStandIn;
let checks: number;

beforeAll(async () => {
  database = await openTestDatabase();
  standIn = await startMoxfieldStandIn();
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, searchLines);
  await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
});

beforeEach(async () => {
  checks = 0;
  standIn.asked.length = 0;
  standIn.answer(
    200,
    moxfieldDeck([{ quantity: 1, name: "Shock", scryfallId: printingId("Shock") }]),
  );
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  await database.rows(sql`TRUNCATE deck_submission, moxfield_pace`);
});

// What a restart forgets. Only Postgres remembers past it.
function restart() {
  resetDeckSubmissions();
  resetMoxfieldGate();
}

afterEach(() => {
  restart();
  resetSubmissionSweep();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await standIn.close();
  await database.rows(sql`TRUNCATE deck_submission, moxfield_pace`);
  await database.close();
});

interface Send extends RepeatLimits {
  timeLimitMs?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  deck?: Db;
  claims?: Db;
  moxfield?: Db;
}

const asked = (body: string, headers?: Record<string, string>, signal?: AbortSignal) =>
  new Request("http://127.0.0.1/api/deck", { method: "POST", body, headers, signal });

async function send(
  body: string,
  id?: string,
  {
    headers,
    signal,
    deck = database.db,
    claims = database.db,
    moxfield = database.db,
    ...options
  }: Send = {},
) {
  const { response } = await answerDeck(
    (pool) => {
      if (pool === "deck") checks++;
      return { deck, claims, moxfield }[pool];
    },
    asked(body, { ...(id && { "Deck-Submission-ID": id }), ...headers }, signal),
    { endpoint: standIn.endpoint, ...options },
  );
  const reply = inContract("POST /api/deck", response.status, await response.json());
  return { status: response.status, body: reply };
}

const recorded = () =>
  database.rows<{ id: string; recovered: boolean }>(
    sql`SELECT id, recovered_at IS NOT NULL AS recovered FROM deck_submission ORDER BY claimed_at`,
  );

function held() {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let started = 0;
  const db = {
    transaction: async (...work: Parameters<Db["transaction"]>) => {
      started++;
      await released;
      return database.db.transaction(...work);
    },
  } as unknown as Db;
  const reached = (n: number) => vi.waitFor(() => expect(started).toBe(n));
  return { db, release, reached };
}

describe("a deck submission ID", () => {
  it.each([
    ["list", PASTE, 0],
    ["link", LINK, 1],
  ] as const)(
    "starts a %s once for copies sent during the check, just after it and after a restart",
    async (_, body, reads) => {
      const id = randomUUID();
      const [first, during] = await Promise.all([send(body, id), send(body, id)]);
      expect(first.status).toBe(200);
      expect(during).toEqual(first);
      expect(await send(body, id)).toEqual(first);
      restart();
      expect(await send(body, id)).toEqual(ALREADY);
      expect([checks, standIn.asked.length]).toEqual([1, reads]);

      // Skips the 1.1 s between reads.
      await database.rows(sql`TRUNCATE moxfield_pace`);
      expect((await send(body, randomUUID())).status).toBe(200);
      expect([checks, standIn.asked.length]).toEqual([2, 2 * reads]);
      expect(await recorded()).toHaveLength(2);
    },
  );

  it("changes nothing for a client that sends none", async () => {
    const claims = {
      transaction: () => Promise.reject(new Error("asked to claim")),
    } as unknown as Db;
    expect((await send(PASTE, undefined, { claims })).status).toBe(200);
    restart();
    expect((await send(PASTE, undefined, { claims })).status).toBe(200);
    expect(checks).toBe(2);
    expect(await recorded()).toEqual([]);
  });

  it.each([
    ["text that isn't a UUID", { "Deck-Submission-ID": "deck-1" }],
    ["an empty ID", { "Deck-Submission-ID": "" }],
    ["two IDs", { "Deck-Submission-ID": `${randomUUID()}, ${randomUUID()}` }],
    ["a UUID that isn't random", { "Deck-Submission-ID": "00000000-0000-1000-8000-000000000000" }],
    ["an attempt without an ID", RECOVERY],
    [
      "an unknown attempt",
      { "Deck-Submission-ID": randomUUID(), "Deck-Submission-Attempt": "third" },
    ],
  ])("refuses %s before reading the body", async (_, headers) => {
    const request = asked(PASTE, headers);
    const { response } = await answerDeck(() => database.db, request);
    expect(response.status).toBe(400);
    const id = new Headers(headers).get("Deck-Submission-ID");
    if (id) expect((await response.json()).message).not.toContain(id);
    expect(request.bodyUsed).toBe(false);
    expect(await recorded()).toEqual([]);
  });

  it("refuses another deck under the same ID, during the check and after, revealing no reply", async () => {
    const id = randomUUID();
    const stock = held();
    const first = send(PASTE, id, { deck: stock.db });
    await stock.reached(1);
    const changed = {
      status: 400,
      body: {
        ok: false,
        refusal: "bad-request",
        message: "This submission ID belongs to a different deck check: send a new ID",
      },
    };
    expect(await send(OTHER_PASTE, id)).toEqual(changed);
    stock.release();
    expect((await first).status).toBe(200);
    expect(await send(OTHER_PASTE, id)).toEqual(changed);
    restart();
    expect(await send(OTHER_PASTE, id)).toEqual(ALREADY);
    expect(checks).toBe(1);
  });

  it("lets a known ID join while the line is full, and refuses a new one without using it up", async () => {
    const stock = held();
    const id = randomUUID();
    const first = send(PASTE, id, { deck: stock.db });
    const others = [1, 2, 3].map((n) =>
      send(JSON.stringify({ list: `${n} Shock` }), randomUUID(), { deck: stock.db }),
    );
    await stock.reached(4);
    const leaving = new AbortController();
    const line = Array.from({ length: 44 }, () =>
      answerDeck(() => database.db, asked(PASTE, {}, leaving.signal)),
    );
    const late = randomUUID();
    expect(await send(OTHER_PASTE, late)).toMatchObject(BUSY);
    const copy = send(PASTE, id);
    leaving.abort();
    await Promise.all(line);
    stock.release();
    expect((await first).status).toBe(200);
    expect(await copy).toEqual(await first);
    await Promise.all(others);
    expect(checks).toBe(4);
    expect((await recorded()).map((row) => row.id)).not.toContain(late);
    expect((await send(OTHER_PASTE, late)).status).toBe(200);
  });

  it("records an ID that only joined another's check, so its copy starts nothing after a restart", async () => {
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    const [one, two] = await Promise.all([send(PASTE, first), send(PASTE, second)]);
    expect(two).toEqual(one);
    expect(await send(PASTE, third)).toEqual(one);
    restart();
    for (const id of [second, third, first]) expect(await send(PASTE, id)).toEqual(ALREADY);
    expect(checks).toBe(1);
  });

  it.each([
    ["saved", { status: 200 }, false],
    ["in doubt", UNAVAILABLE, true],
  ])(
    "shares no answer with any copy of a joining ID until its claim is %s",
    async (_, reply, lost) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await send(PASTE);
      const id = randomUUID();
      const saving = held();
      const claims = {
        transaction: async (...work: Parameters<Db["transaction"]>) => {
          const saved = await saving.db.transaction(...work);
          if (lost) throw new Error("lost");
          return saved;
        },
      } as unknown as Db;
      let answered = 0;
      const copies = [1, 2].map(() => send(PASTE, id, { claims }).finally(() => answered++));
      await saving.reached(1);
      // A press with an ID already recorded gets the held answer in the meantime.
      expect((await send(PASTE, randomUUID())).status).toBe(200);
      expect(answered).toBe(0);
      saving.release();
      for (const copy of await Promise.all(copies)) expect(copy).toMatchObject(reply);
      await saving.reached(1);
      expect(checks).toBe(1);
    },
  );

  it("gives a joined press its own check when the ID it joined had already started elsewhere", async () => {
    const used = randomUUID();
    await send(PASTE, used);
    restart();
    const [copy, press, plain] = await Promise.all([
      send(PASTE, used),
      send(PASTE, randomUUID()),
      send(PASTE),
    ]);
    expect(copy).toEqual(ALREADY);
    expect(press.status).toBe(200);
    expect(plain).toEqual(press);
    expect(checks).toBe(2);
  });

  it("gives an ID back when its sender leaves a joined check that never started", async () => {
    const used = randomUUID();
    await send(PASTE, used);
    restart();
    const claiming = held();
    const copy = send(PASTE, used, { claims: claiming.db });
    await claiming.reached(1);
    const id = randomUUID();
    const leaving = new AbortController();
    const left = send(PASTE, id, { signal: leaving.signal });
    await vi.waitFor(async () => expect(await recorded()).toHaveLength(2));
    leaving.abort();
    claiming.release();
    expect(await copy).toEqual(ALREADY);
    await left;
    expect((await send(PASTE, id)).status).toBe(200);
    expect(checks).toBe(2);
  });

  it.each([
    ["both are connected", false],
    ["the first one's connection broke", true],
  ])(
    "starts one check for two copies when the check they joined ends first, if %s",
    async (_, breaks) => {
      const id = randomUUID();
      const late = held();
      const timedOut = Object.assign(new Error("canceled"), { code: "57014" });
      const others = {
        transaction: () => late.db.transaction(() => Promise.reject(timedOut)),
      } as unknown as Db;
      const other = send(PASTE, undefined, { deck: others });
      await late.reached(1);
      const claiming = held();
      const broken = new AbortController();
      const first = send(PASTE, id, { claims: claiming.db, signal: broken.signal });
      await claiming.reached(1);
      if (breaks) broken.abort();
      late.release();
      expect(await other).toMatchObject({ status: 503, body: { refusal: "timed-out" } });
      const second = send(PASTE, id, { claims: claiming.db });
      claiming.release();
      expect((await second).status).toBe(200);
      expect(await first).toEqual(await second);
      expect(checks).toBe(2);
      restart();
      expect(await send(PASTE, id)).toEqual(ALREADY);
    },
  );

  it("lets a recovery start its check when the original attempt it joined is refused", async () => {
    const used = randomUUID();
    await send(PASTE, used);
    restart();
    const [copy, recovery] = await Promise.all([
      send(PASTE, used),
      send(PASTE, used, { headers: RECOVERY }),
    ]);
    expect(copy).toEqual(ALREADY);
    expect(recovery.status).toBe(200);
    expect(checks).toBe(2);
  });

  it("never starts a check again after one failed", async () => {
    const id = randomUUID();
    const down = { transaction: () => Promise.reject(new Error("down")) } as unknown as Db;
    await expect(send(PASTE, id, { deck: down })).rejects.toThrow("down");
    expect(await send(PASTE, id)).toEqual(ALREADY);
    const timedOut = randomUUID();
    expect(await send(PASTE, timedOut, { timeLimitMs: 0 })).toMatchObject({ status: 503 });
    expect(await send(PASTE, timedOut)).toEqual(ALREADY);
    expect(checks).toBe(2);
  });
});

describe("the one recovery of a pasted list", () => {
  it("uses the held reply, then starts one check of its own, and no copy starts a third", async () => {
    const id = randomUUID();
    const first = await send(PASTE, id);
    expect(await send(PASTE, id, { headers: RECOVERY })).toEqual(first);
    expect(checks).toBe(1);
    restart();
    const [recovered, copy] = await Promise.all([
      send(PASTE, id, { headers: RECOVERY }),
      send(PASTE, id, { headers: RECOVERY }),
    ]);
    expect(recovered).toEqual(first);
    expect(copy).toEqual(first);
    restart();
    expect(await send(PASTE, id)).toEqual(ALREADY);
    expect(await send(PASTE, id, { headers: RECOVERY })).toEqual(ALREADY);
    expect(checks).toBe(2);
    expect(await recorded()).toEqual([{ id, recovered: true }]);
  });

  it("runs the only check after a busy refusal, and closes the original attempt", async () => {
    const id = randomUUID();
    const stock = held();
    const others = [1, 2, 3, 4].map((n) =>
      send(JSON.stringify({ list: `${n} Shock` }), undefined, { deck: stock.db }),
    );
    await stock.reached(4);
    expect(await send(PASTE, id)).toMatchObject(BUSY);
    stock.release();
    await Promise.all(others);
    expect((await send(PASTE, id, { headers: RECOVERY })).status).toBe(200);
    restart();
    expect(await send(PASTE, id)).toEqual(ALREADY);
    expect(checks).toBe(5);
  });
});

describe("a deck link's submission ID", () => {
  it("refuses a recovery, reading nothing", async () => {
    const reply = await send(LINK, randomUUID(), { headers: RECOVERY });
    expect(reply).toMatchObject({ status: 400, body: { refusal: "bad-request" } });
    expect(standIn.asked).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  it.each([
    ["the check after the read timed out", 200, { timeLimitMs: 0 }, 503],
    ["the read failed", 500, { repeatWindowMs: 0 }, 502],
    ["Moxfield asked us to stop", 429, {}, 503],
  ])("reads nothing more once %s", async (_, answers, options, status) => {
    if (answers !== 200) standIn.answer(answers, {});
    const id = randomUUID();
    expect((await send(LINK, id, options)).status).toBe(status);
    // Lift the pause, so only the ID can stop a second read.
    restart();
    await database.rows(sql`TRUNCATE moxfield_pace`);
    expect(await send(LINK, id)).toEqual(ALREADY);
    expect(standIn.asked).toHaveLength(1);
  });

  it("keeps the ID used when a sent read's outcome is lost", async () => {
    const id = randomUUID();
    const deck = { transaction: () => Promise.reject(new Error("connection lost")) };
    const first = send(LINK, id, { deck: deck as unknown as Db });
    await expect(first).rejects.toThrow("connection lost");
    expect(await send(LINK, id)).toEqual(ALREADY);
    expect(standIn.asked).toHaveLength(1);
  });

  it("ends its check within the time a stopping site gives it, though the wait after its read is never saved", async () => {
    const unit = readFileSync("../../deploy/live/lcb-player-api.service", "utf8");
    const stopMs = 1_000 * Number(/^TimeoutStopSec=(\d+)$/m.exec(unit)![1]);
    fakeClock();
    try {
      const slot = held();
      const stock = held();
      const update = () => ({ set: () => ({ where: () => new Promise(() => {}) }) });
      const read = standIn.hold();
      const started = performance.now();
      const moxfield = { transaction: slot.db.transaction, update } as unknown as Db;
      const link = send(LINK, randomUUID(), { moxfield, deck: stock.db });
      // The gate, the request and the stock read each take just under their 5 seconds. Each
      // claim on the gate has 1.5.
      await slot.reached(1);
      await vi.advanceTimersByTimeAsync(4_900);
      slot.release();
      await read.reached;
      await vi.advanceTimersByTimeAsync(4_900);
      read.release();
      await stock.reached(1);
      await vi.advanceTimersByTimeAsync(4_900);
      stock.release();
      expect((await link).status).toBe(200);
      expect(performance.now() - started).toBeLessThanOrEqual(stopMs);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits in a full line for a copy sent again after the first one's connection broke", async () => {
    const id = randomUUID();
    const stock = held();
    const read = standIn.hold();
    const broken = new AbortController();
    const first = send(LINK, id, { signal: broken.signal });
    await read.reached;
    broken.abort();
    const again = send(LINK, id);
    const others = [1, 2, 3, 4].map((n) =>
      send(JSON.stringify({ list: `${n} Shock` }), undefined, { deck: stock.db }),
    );
    await stock.reached(4);
    const { line } = (globalThis as unknown as Record<symbol, { line: RequestLine }>)[
      Symbol.for("localcardboard.deckRequests")
    ]!;
    const wait = vi.spyOn(line, "wait");
    read.release();
    await vi.waitFor(() => expect(wait).toHaveBeenCalled());
    stock.release();
    expect((await again).status).toBe(200);
    expect(await first).toEqual(await again);
    for (const other of await Promise.all(others)) expect(other.status).toBe(200);
    expect(standIn.asked).toHaveLength(1);
  });

  it("gives the ID back when nothing was sent, so the same submission can still read once", async () => {
    const id = randomUUID();
    await database.rows(
      sql`INSERT INTO moxfield_pace (id, blocked_until) VALUES (1, now() + interval '1 hour')`,
    );
    expect(await send(LINK, id)).toMatchObject({ status: 503, body: { refusal: "paused" } });
    expect(await recorded()).toEqual([]);
    restart();
    await database.rows(sql`TRUNCATE moxfield_pace`);
    expect((await send(LINK, id)).status).toBe(200);
    expect(standIn.asked).toHaveLength(1);
  });
});

describe("when Postgres can't confirm a submission", () => {
  const failing = (work: Db["transaction"]) => ({ transaction: work }) as unknown as Db;

  it.each([
    ["list", PASTE],
    ["link", LINK],
  ])("starts nothing for a %s, even if the record was saved", async (_, body) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = randomUUID();
    const lostReply = failing(async (...work) => {
      await database.db.transaction(...work);
      throw Object.assign(new Error("lost"), { code: "CONNECTION_CLOSED" });
    });
    expect(await send(body, id, { claims: lostReply })).toMatchObject(UNAVAILABLE);
    expect(await send(body, id)).toEqual(ALREADY);
    expect([checks, standIn.asked.length]).toEqual([0, 0]);
  });

  it("answers within a second and gives the place back while a commit hangs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let tried = 0;
    const hung = failing(() => {
      tried++;
      return new Promise<never>(() => {});
    });
    fakeClock();
    try {
      const replies = [1, 2, 3, 4].map((n) =>
        send(JSON.stringify({ list: `${n} Shock` }), randomUUID(), { claims: hung }),
      );
      while (tried < 4) await setImmediate();
      await vi.advanceTimersByTimeAsync(1_000);
      for (const reply of await Promise.all(replies)) expect(reply).toMatchObject(UNAVAILABLE);
    } finally {
      vi.useRealTimers();
    }
    expect(checks).toBe(0);
    expect((await send(PASTE)).status).toBe(200);
  });

  it("asks once for every copy of one submission while a commit hangs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let tried = 0;
    const hung = failing(() => {
      tried++;
      return new Promise<never>(() => {});
    });
    const id = randomUUID();
    fakeClock();
    try {
      const replies = [1, 2, 3].map(() => send(PASTE, id, { claims: hung }));
      while (tried < 1) await setImmediate();
      await vi.advanceTimersByTimeAsync(1_000);
      for (const reply of await Promise.all(replies)) expect(reply).toMatchObject(UNAVAILABLE);
    } finally {
      vi.useRealTimers();
    }
    expect([tried, checks]).toEqual([1, 0]);
  });

  it("still plans the sweep, since the record may have been saved, and says when a sweep fails", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const lostReply = failing(async (...work) => {
      await database.db.transaction(...work);
      throw Object.assign(new Error("lost"), { code: "CONNECTION_CLOSED" });
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(await send(PASTE, randomUUID(), { claims: lostReply })).toMatchObject(UNAVAILABLE);
      await database.rows(sql`UPDATE deck_submission SET claimed_at = now() - interval '1 day'`);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(async () => expect(await recorded()).toEqual([]));
    await vi.waitFor(() =>
      expect(said).toHaveBeenCalledWith(
        "Expired deck submissions can't be deleted (CONNECTION_CLOSED)",
      ),
    );
  });
});

describe("recorded submissions", () => {
  const age = (id: string, hours: string) =>
    database.rows(
      sql`UPDATE deck_submission SET claimed_at = now() - ${hours}::interval WHERE id = ${id}`,
    );

  it("count as used for 24 hours, then as new", async () => {
    const id = randomUUID();
    await send(PASTE, id);
    restart();
    await send(PASTE, id, { headers: RECOVERY });
    restart();
    await age(id, "23 hours 59 minutes");
    expect(await send(PASTE, id)).toEqual(ALREADY);
    expect(await send(PASTE, id, { headers: RECOVERY })).toEqual(ALREADY);
    await age(id, "24 hours");
    expect((await send(PASTE, id)).status).toBe(200);
    expect(await recorded()).toEqual([{ id, recovered: false }]);
    expect(checks).toBe(3);
  });

  it("are swept once expired, in batches, by one timer that stops when none are left", async () => {
    await database.rows(sql`INSERT INTO deck_submission (id, claimed_at)
      SELECT gen_random_uuid(), now() - interval '25 hours' FROM generate_series(1, 5)`);
    const kept = randomUUID();
    await send(PASTE, kept);
    expect(await sweepSubmissions(() => database.db, 2)).toBe(true);
    expect(await recorded()).toEqual([{ id: kept, recovered: false }]);

    resetSubmissionSweep();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await send(OTHER_PASTE, randomUUID());
      await send(OTHER_PASTE + " ", randomUUID());
      await database.rows(sql`UPDATE deck_submission SET claimed_at = now() - interval '1 day'`);
      resetDeckSubmissions();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(async () => expect(await recorded()).toEqual([]));
  });

  // Postgres last measured the table just after a sweep emptied it, so it expects one row. A
  // subquery that picks the rows would then run again for each row it compares, and leave one.
  it("are all swept, however few rows Postgres expects", async () => {
    const expired = (count: number) =>
      database.rows(sql`INSERT INTO deck_submission (id, claimed_at)
        SELECT gen_random_uuid(), now() - interval '25 hours' FROM generate_series(1, ${count})`);
    await expired(1_000);
    await database.rows(sql`DELETE FROM deck_submission`);
    await database.rows(sql`ANALYZE deck_submission`);
    await expired(1_001);
    await database.rows(sql`INSERT INTO deck_submission (id, claimed_at)
      VALUES ('00000000-0000-4000-8000-000000000000', now() - interval '24 hours')`);
    expect(await sweepSubmissions(() => database.db)).toBe(false);
  });

  it("hold only the ID and times", async () => {
    const columns = await database.rows<{ name: string }>(sql`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_name = 'deck_submission' ORDER BY ordinal_position`);
    expect(columns.map(({ name }) => name)).toEqual(["id", "claimed_at", "recovered_at"]);
  });

  it("stay out of the request log and every error line, with the deck and its digest", async () => {
    const written: string[] = [];
    const keep = (...parts: unknown[]) => void written.push(parts.map(String).join(" "));
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (keep(chunk), true));
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (keep(chunk), true));
    for (const level of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, level).mockImplementation(keep);
    let claims: Db = database.db;
    const post = logged("/api/deck", (request) =>
      answerDeck((pool) => (pool === "claims" ? claims : database.db), request),
    );
    const id = randomUUID();
    const deliver = async (body: string) =>
      (await post(asked(body, { "Deck-Submission-ID": id }))).status;
    const statuses = [await deliver(PASTE), await deliver(PASTE), await deliver(OTHER_PASTE)];
    resetDeckSubmissions();
    statuses.push(await deliver(PASTE));
    // Drizzle's message for a failed query quotes the ID.
    const wrong = sql`SELECT ${id}::uuid FROM no_such_table`;
    claims = { transaction: () => database.db.execute(wrong) } as unknown as Db;
    statuses.push(await deliver(PASTE));
    expect(statuses).toEqual([200, 200, 400, 409, 503]);
    const log = written.join("\n");
    expect(log).toContain("Deck submissions can't be recorded (42P01)");
    expect(log).not.toContain(id);
    expect(log).not.toMatch(/[a-f0-9]{64}|Shock|Bolt/);
    expect(log.match(/"route"/g)).toHaveLength(5);
  });
});

describe.runIf(hasRealPostgres)("two site processes", () => {
  class Site {
    checks = 0;
    private replies = new Map<number, (reply: { status: number; refusal?: string }) => void>();
    private onCheck = () => {};
    private onReset = () => {};
    private sent = 0;

    private constructor(private readonly child: ChildProcess) {
      child.on("message", (message: DeckSiteEvent) => {
        if (message.event === "check") {
          this.checks++;
          this.onCheck();
        }
        if (message.event === "reset") {
          this.onReset();
        }
        if (message.event === "reply") {
          const { refusal } = message.body;
          this.replies.get(message.number)!({
            status: message.status,
            ...(refusal && { refusal }),
          });
        }
      });
    }

    get alive(): boolean {
      return this.child.exitCode === null && this.child.signalCode === null;
    }

    async reset(): Promise<void> {
      this.checks = 0;
      this.replies.clear();
      this.onCheck = () => {};
      const done = new Promise<void>((resolve) => (this.onReset = resolve));
      this.child.send({ reset: true } satisfies DeckSiteCommand);
      await done;
    }

    static async start() {
      const child = fork(fileURLToPath(new URL("./deck-site.ts", import.meta.url)), {
        execArgv: ["--import", "tsx"],
        env: { ...process.env, MOXFIELD_USER_AGENT: "LocalCardboardTest/1.0" },
        // Keeps the stand-in's certificate a Buffer.
        serialization: "advanced",
      });
      const site = new Site(child);
      await once(child, "message");
      return site;
    }

    post(body: string, id: string, { hang, headers }: Pick<DeckSitePost, "hang"> & Send = {}) {
      const number = ++this.sent;
      const { endpoint } = standIn;
      const message: DeckSitePost = {
        number,
        headers: { "Deck-Submission-ID": id, ...headers },
        body,
        endpoint,
        hang,
      };
      this.child.send(message);
      return new Promise<{ status: number; refusal?: string }>((resolve) =>
        this.replies.set(number, resolve),
      );
    }

    checking = () => new Promise<void>((resolve) => (this.onCheck = resolve));

    async stop(signal?: "SIGKILL") {
      if (this.child.exitCode !== null || this.child.signalCode !== null) return;
      const exited = once(this.child, "exit");
      if (signal) this.child.kill(signal);
      else this.child.disconnect();
      await exited;
    }
  }

  const OK = { status: 200 };
  const USED = { status: 409, refusal: "already-submitted" };
  let one: Site;
  let two: Site;

  beforeAll(async () => {
    [one, two] = await Promise.all([Site.start(), Site.start()]);
  });
  beforeEach(async () => {
    one = one.alive ? (await one.reset(), one) : await Site.start();
    two = two.alive ? (await two.reset(), two) : await Site.start();
  });
  afterAll(() => Promise.all([one?.stop(), two?.stop()]));

  it.each([
    ["list", PASTE, 0, 10],
    ["link", LINK, 1, 2],
  ] as const)(
    "start one %s between them for copies that arrive together",
    async (_, body, reads, presses) => {
      for (let press = 1; press <= presses; press++) {
        if (reads && press > 1) {
          // Skips the 1.1 s between reads.
          await Promise.all([one.reset(), two.reset()]);
          await database.rows(sql`TRUNCATE moxfield_pace`);
        }
        const id = randomUUID();
        // A space keeps the press before from sharing its reply.
        const deck = body + " ".repeat(press);
        const replies = await Promise.all([one.post(deck, id), two.post(deck, id)]);
        expect(replies.sort((a, b) => a.status - b.status)).toEqual([OK, USED]);
        const checked = reads ? 1 : press;
        expect([one.checks + two.checks, standIn.asked.length]).toEqual([checked, press * reads]);
      }
    },
  );

  it("start two checks at most when an initial post and its recovery are both replayed", async () => {
    const id = randomUUID();
    const recovery = { headers: RECOVERY };
    expect(await one.post(PASTE, id)).toEqual(OK);
    const recoveries = [two.post(PASTE, id, recovery), two.post(PASTE, id, recovery)];
    expect(await Promise.all(recoveries)).toEqual([OK, OK]);
    await one.stop();
    one = await Site.start();
    expect(await one.post(PASTE, id)).toEqual(USED);
    expect(await one.post(PASTE, id, recovery)).toEqual(USED);
    expect([one.checks, two.checks]).toEqual([0, 1]);
  });

  it("start nothing for a second ID that joined a check on the other process", async () => {
    const joined = randomUUID();
    const replies = [one.post(PASTE, randomUUID()), one.post(PASTE, joined)];
    expect(await Promise.all(replies)).toEqual([OK, OK]);
    expect(await two.post(PASTE, joined)).toEqual(USED);
    expect([one.checks, two.checks]).toEqual([1, 0]);
  });

  it("start nothing again after one is killed between recording the ID and answering", async () => {
    const pasted = randomUUID();
    const checking = one.checking();
    void one.post(PASTE, pasted, { hang: true });
    await checking;
    const linked = randomUUID();
    const read = standIn.hold();
    void one.post(LINK, linked);
    await read.reached;
    await one.stop("SIGKILL");
    read.release();
    expect(await two.post(PASTE, pasted)).toEqual(USED);
    expect(await two.post(LINK, linked)).toEqual(USED);
    expect([two.checks, standIn.asked.length]).toEqual([0, 1]);
    // The list's one recovery still works.
    expect(await two.post(PASTE, pasted, { headers: RECOVERY })).toEqual(OK);
  });
});
