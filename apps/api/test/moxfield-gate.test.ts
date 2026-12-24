import { setTimeout as delay } from "node:timers/promises";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DeadlineExceeded, type Db } from "@/db/query";
import type { moxfieldPace } from "@/db/schema";
import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";
import { callMoxfield, moxfieldSaves, resetMoxfieldGate } from "@/lib/moxfield/gate";
import { claimMoxfieldSlot } from "@/lib/moxfield/pace";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";
import { DECK_ID } from "./moxfield-stand-in";
import { waitOnSetTimeout } from "./proofs/deck-explore";

// The gate in front of Moxfield while Postgres fails it. No request leaves this file: `send`
// is made up.

let database: TestDatabase;
beforeAll(async () => {
  database = await openTestDatabase();
});
beforeEach(async () => {
  resetMoxfieldGate();
  await database.rows(sql`TRUNCATE moxfield_pace`);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetMoxfieldGate();
});
afterAll(async () => {
  await database.rows(sql`TRUNCATE moxfield_pace`);
  await database.close();
});

const limited = async (): Promise<MoxfieldAnswer> => ({ kind: "limited", retryAfterMs: undefined });
const notFound = async (): Promise<MoxfieldAnswer> => ({ kind: "not-found" });

// Every way to wait runs on this clock. Postgres keeps its own.
async function onFakeClock(work: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const restoreWaits = waitOnSetTimeout();
  try {
    await work();
  } finally {
    restoreWaits();
    vi.useRealTimers();
  }
}

// Passes the time a quarter second at a time, and lets Postgres answer in between.
async function pass(ms: number) {
  for (let passed = 0; passed < ms; passed += 250) {
    await vi.advanceTimersByTimeAsync(250);
    await database.rows(sql`SELECT 1`);
  }
}

/** The database, whose first `times` saves fail as when the connection breaks. */
function failingSaves(times: number): Db {
  let left = times;
  const update: Db["update"] = (table) => {
    if (left-- > 0) throw Object.assign(new Error("a deck"), { code: "ECONNRESET" });
    return database.db.update(table);
  };
  return Object.create(database.db, { update: { value: update } }) as Db;
}

const pace = async () =>
  (
    await database.rows<{ reserved: boolean; paused: number | null; reason: string | null }>(
      sql`SELECT in_flight_until IS NOT NULL AS reserved, last_reason AS reason,
        extract(epoch FROM blocked_until - clock_timestamp())::float8 AS paused
        FROM moxfield_pace`,
    )
  )[0]!;

// Another process, once every reservation has run out.
async function sendsElsewhere() {
  resetMoxfieldGate();
  await database.rows(sql`UPDATE moxfield_pace SET in_flight_until = clock_timestamp()`);
  const send = vi.fn(notFound);
  await callMoxfield(database.db, DECK_ID, send);
  return send.mock.calls.length > 0;
}

describe("the wait Moxfield asks for", () => {
  it("holds every process off for 15 minutes after a 429, even when saving it fails at first", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await onFakeClock(async () => {
      // Each try comes a quarter second after the last.
      const answer = await callMoxfield(failingSaves(20), DECK_ID, limited);
      expect(answer).toMatchObject({ kind: "limited", waitMs: 900_000 });
      expect((await pace()).paused).toBeNull();
      await pass(6_000);
    });
    const { paused } = await pace();
    expect(paused).toBeGreaterThan(890);
    expect(paused).toBeLessThanOrEqual(895);
    // Once each, and without Drizzle's message, which quotes what it saves.
    expect(logged.mock.calls).toEqual([
      ["Moxfield pacing can't be saved yet (ECONNRESET)"],
      ["Moxfield pacing is up to date again"],
    ]);
    expect(await sendsElsewhere()).toBe(false);
  });

  it("is never shortened by a pause saved late", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await onFakeClock(async () => {
      const trouble = async (): Promise<MoxfieldAnswer> => ({ kind: "trouble", problem: "reset" });
      await callMoxfield(failingSaves(1), DECK_ID, trouble);
      // Another process was told to wait longer before this one's 30 seconds were stored.
      await database.rows(sql`UPDATE moxfield_pace
        SET blocked_until = clock_timestamp() + interval '1 hour'`);
      await pass(1_000);
    });
    expect(await pace()).toMatchObject({ reserved: false, reason: "trouble: reset" });
    expect((await pace()).paused).toBeGreaterThan(3_500);
  });
});

describe("a reservation whose request is over", () => {
  it("is freed as soon as Postgres saves again, though the gap after it is long over", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await onFakeClock(async () => {
      expect(await callMoxfield(failingSaves(12), DECK_ID, notFound)).toMatchObject({ sent: true });
      await pass(2_500);
      expect(await pace()).toMatchObject({ reserved: true });
      await pass(1_000);
    });
    expect(await pace()).toMatchObject({ reserved: false, reason: "not-found" });
  });

  it("is left to run out after 8 seconds of failed saves", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await onFakeClock(async () => {
      await callMoxfield(failingSaves(Infinity), DECK_ID, notFound);
      let saved = false;
      void moxfieldSaves().then(() => (saved = true));
      await pass(7_500);
      expect(saved).toBe(false);
      await pass(1_000);
      expect(saved).toBe(true);
    });
    expect(logged.mock.calls.at(-1)).toEqual(["Moxfield pacing is up to date again"]);
  });
});

describe("a player's deck link", () => {
  it("gets the deck Moxfield sent though saving the wait after it fails or never ends", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deck: MoxfieldAnswer = { kind: "deck", body: { name: "deck" } };
    const hung = {
      transaction: database.db.transaction.bind(database.db),
      update: () => ({ set: () => ({ where: () => new Promise(() => {}) }) }),
    } as unknown as Db;
    expect(await callMoxfield(failingSaves(1), DECK_ID, async () => deck)).toEqual({
      ...deck,
      sent: true,
    });
    // Its second try must not come in a later test, whose clock can be behind this one's.
    await moxfieldSaves();
    resetMoxfieldGate();
    await database.rows(sql`TRUNCATE moxfield_pace`);
    expect(await callMoxfield(hung, DECK_ID, async () => deck)).toEqual({ ...deck, sent: true });
  });

  it("is told links are busy within 5 seconds when Postgres never answers", async () => {
    const hung = { transaction: () => new Promise(() => {}) } as unknown as Db;
    const send = vi.fn(notFound);
    await onFakeClock(async () => {
      const answer = callMoxfield(hung, DECK_ID, send);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await answer).toEqual({ kind: "busy", sent: false });
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("is read on a new claim when the first one takes 2 seconds and the site is too busy to notice", async () => {
    let busyMs = 0;
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => clock() + busyMs);
    let claims = 0;
    const transaction = async (...work: Parameters<Db["transaction"]>) => {
      const claimed = await database.db.transaction(...work);
      if (claims++ === 0) busyMs = 2_000;
      return claimed;
    };
    const db = Object.create(database.db, { transaction: { value: transaction } }) as Db;
    const send = vi.fn(async (): Promise<MoxfieldAnswer> => {
      expect(claims).toBeGreaterThan(1);
      return notFound();
    });
    expect(await callMoxfield(db, DECK_ID, send)).toEqual({ kind: "not-found", sent: true });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("is read on a new claim when Postgres stops the first one at its time limit", async () => {
    let claims = 0;
    const transaction = async (...work: Parameters<Db["transaction"]>) => {
      if (claims++ === 0) throw Object.assign(new Error("canceling"), { code: "57014" });
      return database.db.transaction(...work);
    };
    const db = Object.create(database.db, { transaction: { value: transaction } }) as Db;
    expect(await callMoxfield(db, DECK_ID, notFound)).toEqual({ kind: "not-found", sent: true });
    expect(claims).toBe(2);
  });

  it("is read on a new claim when Postgres cancels the first one's commit, which undoes it", async () => {
    let claims = 0;
    const transaction = (...[work, options]: Parameters<Db["transaction"]>) =>
      database.db.transaction(async (tx) => {
        const claimed = await work(tx);
        if (claims++ === 0) throw Object.assign(new Error("canceling"), { code: "57014" });
        return claimed;
      }, options);
    const db = Object.create(database.db, { transaction: { value: transaction } }) as Db;
    const send = vi.fn(async () => {
      expect(await pace()).toMatchObject({ reserved: true });
      return notFound();
    });
    expect(await callMoxfield(db, DECK_ID, send)).toEqual({ kind: "not-found", sent: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(claims).toBe(2);
  });

  it("is read on a new claim when Postgres confirms the first one late, which is given back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The reservation is stored at once, and the connection falls silent before saying so. Then
    // giving it back fails twice.
    let confirm = () => {};
    const silent = new Promise<void>((resolve) => (confirm = resolve));
    let claims = 0;
    const transaction = async (...work: Parameters<Db["transaction"]>) => {
      const claimed = await database.db.transaction(...work);
      if (claims++ === 0) await silent;
      return claimed;
    };
    const db = Object.create(failingSaves(2), { transaction: { value: transaction } }) as Db;
    const send = vi.fn(notFound);
    await onFakeClock(async () => {
      const answer = callMoxfield(db, DECK_ID, send);
      await vi.waitFor(async () => expect(await pace()).toMatchObject({ reserved: true }));
      await pass(2_000);
      // The site's own reservation still holds this link off, too old to send on.
      expect(send).not.toHaveBeenCalled();
      confirm();
      await pass(1_250);
      expect(await answer).toEqual({ kind: "not-found", sent: true });
      await moxfieldSaves();
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await pace()).toMatchObject({ reserved: false, reason: "not-found" });
  });
});

it("reserves nothing when Postgres answers the reservation after its caller stopped waiting", async () => {
  let reserved = () => {};
  const reserving = new Promise<void>((resolve) => (reserved = resolve));
  let reply = () => {};
  const silent = new Promise<void>((resolve) => (reply = resolve));
  let ended: Promise<unknown> | undefined;
  const transaction = (...[work, options]: Parameters<Db["transaction"]>) => {
    const result = database.db.transaction((tx) => {
      const update = (table: typeof moxfieldPace) => ({
        set: (values: object) => ({
          where: (which: SQL) => ({
            async returning(fields: { lease: SQL<string> }) {
              const claimed = await tx.update(table).set(values).where(which).returning(fields);
              reserved();
              await silent;
              return claimed;
            },
          }),
        }),
      });
      return work(Object.create(tx, { update: { value: update } }) as typeof tx);
    }, options);
    ended = result.catch(() => undefined);
    return result;
  };
  const db = Object.create(database.db, { transaction: { value: transaction } }) as Db;
  await onFakeClock(async () => {
    const claim = claimMoxfieldSlot(db, performance.now() + 1_000);
    const late = expect(claim).rejects.toThrow(DeadlineExceeded);
    await reserving;
    await vi.advanceTimersByTimeAsync(1_250);
    await late;
    reply();
    await ended;
  });
  expect(await pace()).toBeUndefined();
});

describe.runIf(hasRealPostgres)("a claim on the pacing row", () => {
  it("ends at its time limit while another session holds the row, and then reserves nothing", async () => {
    await database.rows(sql`INSERT INTO moxfield_pace (id) VALUES (1)`);
    const [found] = await database.rows<{ name: string }>(sql`SELECT current_database() AS name`);
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${found!.name}`;
    const client = postgres(url.href, { max: 1, onnotice: () => {} });
    const claim = (ms: number) => claimMoxfieldSlot(drizzle({ client }), performance.now() + ms);
    try {
      await client`SELECT 1`;
      await database.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM moxfield_pace FOR UPDATE`);
        // The row is let go in the end, so that a claim without a limit fails here and hangs nothing.
        const limited = Promise.race([claim(50), delay(3_000)]);
        await expect(limited).rejects.toMatchObject({ cause: { code: "57014" } });
      });
      expect(await pace()).toMatchObject({ reserved: false });
      expect(await claim(1_000)).toMatchObject({ ok: true });
    } finally {
      await client.end();
    }
  });
});
