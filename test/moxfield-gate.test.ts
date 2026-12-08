import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TIMEOUT_MS, type MoxfieldAnswer } from "@/lib/http-client/moxfield";
import { getMoxfieldDeck, parseMoxfieldDeckUrl } from "@/lib/moxfield/deck";
import { callMoxfield, resetMoxfieldGate, type GateAnswer } from "@/lib/moxfield/gate";
import { claimMoxfieldSlot, finishMoxfieldSlot } from "@/lib/moxfield/pace";
import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";
import { hasRealPostgres, openTestDatabase, resetMoxfieldPace, type TestDatabase } from "./db";
import { refusedPort, startMoxfieldStandIn, type MoxfieldStandIn } from "./moxfield-server";

const DECK_ID = "testDeck00000000000001";
const DECK = readFileSync("test/fixtures/moxfield-deck.json", "utf8");
const notFound: MoxfieldAnswer = { kind: "not-found" };
const json = { "content-type": "application/json; charset=utf-8" };

let database: TestDatabase;
let standIn: MoxfieldStandIn;

beforeAll(async () => {
  database = await openTestDatabase();
  standIn = await startMoxfieldStandIn();
});
afterAll(async () => {
  await standIn.close();
  await database.close();
});
beforeEach(async () => {
  resetMoxfieldGate();
  await resetMoxfieldPace(database);
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  standIn.arrivals.length = 0;
});
afterEach(() => {
  resetMoxfieldGate();
  vi.unstubAllEnvs();
});

const call = (publicId: string, send: () => Promise<MoxfieldAnswer>, signal?: AbortSignal) =>
  callMoxfield(database.db, publicId, send, signal);

function timed(answer: MoxfieldAnswer = notFound) {
  const runs: { start: number; end: number }[] = [];
  const send = vi.fn(async () => {
    const start = performance.now();
    await delay(20);
    runs.push({ start, end: performance.now() });
    return answer;
  });
  return { runs, send };
}

function held(answer: MoxfieldAnswer = notFound) {
  let letGo = () => {};
  const going = new Promise<void>((resolve) => (letGo = resolve));
  const send = vi.fn(async () => {
    await going;
    return answer;
  });
  return { send, letGo: () => letGo() };
}

const unsent = () => vi.fn<() => Promise<MoxfieldAnswer>>();

interface PaceRow {
  blocked_ms: number | null;
  in_flight: boolean;
  last_reason: string | null;
}

async function paceRow(): Promise<PaceRow | undefined> {
  const [row] = await database.rows<PaceRow>(sql`
    SELECT (extract(epoch FROM blocked_until - clock_timestamp()) * 1000)::float8 AS blocked_ms,
      in_flight_until IS NOT NULL AS in_flight, last_reason
    FROM moxfield_pace`);
  return row;
}

function pausedFor(answer: GateAnswer): number {
  if (answer.kind !== "paused") throw new Error(`not paused: ${JSON.stringify(answer)}`);
  return answer.waitMs;
}

describe("the gate", () => {
  it("starts each call at least 1,100 ms after the last one ended", async () => {
    const { runs, send } = timed();
    await Promise.all(["deck-a", "deck-b", "deck-c"].map((id) => call(id, send)));
    expect(runs).toHaveLength(3);
    expect(runs[1]!.start - runs[0]!.end).toBeGreaterThanOrEqual(1_100);
    expect(runs[2]!.start - runs[1]!.end).toBeGreaterThanOrEqual(1_100);
  });

  it("gives requests for one deck the answer of one call, and keeps nothing after", async () => {
    const { runs, send } = timed({ kind: "deck", body: { publicId: "deck-a" } });
    const [first, second] = await Promise.all([call("deck-a", send), call("deck-a", send)]);
    expect(runs).toHaveLength(1);
    expect(second).toBe(first);
    await call("deck-a", send);
    expect(runs).toHaveLength(2);
  });

  it("drops a waiting call whose request is aborted, before it is sent", async () => {
    const first = held();
    const running = call("deck-a", first.send);
    await vi.waitFor(() => expect(first.send).toHaveBeenCalled());
    const leaving = new AbortController();
    const dropped = unsent();
    const aborted = call("deck-b", dropped, leaving.signal);
    const next = timed();
    const after = call("deck-c", next.send);
    leaving.abort();
    expect(await aborted).toEqual({ kind: "aborted" });
    first.letGo();
    await Promise.all([running, after]);
    expect(dropped).not.toHaveBeenCalled();
    expect(next.runs).toHaveLength(1);
  });

  it("keeps a shared call while another request for the deck still waits on it", async () => {
    const first = held();
    const running = call("deck-a", first.send);
    await vi.waitFor(() => expect(first.send).toHaveBeenCalled());
    const shared = timed();
    const leaving = new AbortController();
    const aborted = call("deck-b", shared.send, leaving.signal);
    const staying = call("deck-b", shared.send);
    leaving.abort();
    expect(await aborted).toEqual({ kind: "aborted" });
    first.letGo();
    await running;
    expect(await staying).toEqual(notFound);
    expect(shared.runs).toHaveLength(1);
  });

  it("sends for a request made beside one for its deck that arrived aborted", async () => {
    const { runs, send } = timed();
    const [aborted, answered] = await Promise.all([
      call("deck-a", send, AbortSignal.abort()),
      call("deck-a", send),
    ]);
    expect(aborted).toEqual({ kind: "aborted" });
    expect(answered).toEqual(notFound);
    expect(runs).toHaveLength(1);
  });

  it("sends for a request that arrives as its deck's last one aborts while the row is taken", async () => {
    const transaction = database.db.transaction.bind(database.db);
    let letGo = () => {};
    const released = new Promise<void>((resolve) => (letGo = resolve));
    const claiming = vi
      .spyOn(database.db, "transaction")
      .mockImplementationOnce(async (...args) => {
        await released;
        return transaction(...args);
      });
    try {
      const leaving = new AbortController();
      const dropped = unsent();
      const aborted = call("deck-a", dropped, leaving.signal);
      await vi.waitFor(() => expect(claiming).toHaveBeenCalled());
      leaving.abort();
      const next = timed();
      const answered = call("deck-a", next.send);
      letGo();
      expect(await aborted).toEqual({ kind: "aborted" });
      expect(await answered).toEqual(notFound);
      expect(dropped).not.toHaveBeenCalled();
      expect(next.runs).toHaveLength(1);
    } finally {
      letGo();
      claiming.mockRestore();
    }
  });

  it("sends for a request that arrives as its deck's last one aborts in the queue, and shares that call", async () => {
    const first = held();
    const running = call("deck-a", first.send);
    await vi.waitFor(() => expect(first.send).toHaveBeenCalled());
    const leaving = new AbortController();
    const dropped = unsent();
    const aborted = call("deck-b", dropped, leaving.signal);
    leaving.abort();
    const next = held();
    const answered = call("deck-b", next.send);
    first.letGo();
    expect(await aborted).toEqual({ kind: "aborted" });
    await vi.waitFor(() => expect(next.send).toHaveBeenCalled(), { timeout: 3_000 });
    const joined = call("deck-b", next.send);
    next.letGo();
    expect(await Promise.all([answered, joined, running])).toEqual([notFound, notFound, notFound]);
    expect(dropped).not.toHaveBeenCalled();
    expect(next.send).toHaveBeenCalledTimes(1);
  });

  it("turns a request away while four calls wait", async () => {
    const first = held();
    const running = call("deck-0", first.send);
    await vi.waitFor(() => expect(first.send).toHaveBeenCalled());
    const leaving = new AbortController();
    const waiting = [1, 2, 3, 4].map((n) => call(`deck-${n}`, unsent(), leaving.signal));
    const extra = unsent();
    expect(await call("deck-5", extra)).toEqual({ kind: "busy" });
    expect(extra).not.toHaveBeenCalled();
    leaving.abort();
    expect(await Promise.all(waiting)).toEqual(Array(4).fill({ kind: "aborted" }));
    first.letGo();
    await running;
  });

  it("turns a request away when the row says to wait more than 5 seconds", async () => {
    await database.rows(
      sql`INSERT INTO moxfield_pace (id, next_allowed_at) VALUES (1, clock_timestamp() + interval '6 seconds')`,
    );
    const send = unsent();
    expect(await call("deck-a", send)).toEqual({ kind: "busy" });
    expect(send).not.toHaveBeenCalled();
  });

  it("waits out the lease of a process that died mid-call", async () => {
    // Before the INSERT, which starts the lease on the database's clock: a slow round trip
    // after it would shorten the wait this sees (LOC-193).
    const started = performance.now();
    await database.rows(
      sql`INSERT INTO moxfield_pace (id, in_flight_until) VALUES (1, clock_timestamp() + interval '600 milliseconds')`,
    );
    const { runs, send } = timed();
    expect(await call("deck-a", send)).toEqual(notFound);
    expect(runs[0]!.start - started).toBeGreaterThanOrEqual(590);
    expect(await paceRow()).toMatchObject({ in_flight: false, blocked_ms: null });
  });

  it.each([
    ["Retry-After is shorter", 5_000, 900_000],
    ["Retry-After is longer", 3_600_000, 3_600_000],
    ["Retry-After is the longest the transport reads", 999_999_999_000, 999_999_999_000],
  ])(
    "pauses after a 429 for 15 minutes or Retry-After, whichever is longer (%s), across a restart",
    async (_case, retryAfterMs, pauseMs) => {
      const limited: MoxfieldAnswer = { kind: "limited", retryAfterMs };
      expect(await call("deck-a", async () => limited)).toEqual(limited);
      const later = unsent();
      expect(pausedFor(await call("deck-b", later))).toBeGreaterThan(pauseMs - 1_000);
      const row = await paceRow();
      expect(row?.blocked_ms).toBeGreaterThan(pauseMs - 1_000);
      expect(row?.blocked_ms).toBeLessThanOrEqual(pauseMs);
      expect(row?.last_reason).toBe("limited");

      resetMoxfieldGate();
      expect(pausedFor(await call("deck-c", later))).toBeGreaterThan(pauseMs - 1_000);
      expect(later).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a 403", async (): Promise<MoxfieldAnswer> => ({ kind: "refused" }), 900_000],
    [
      "a 5xx",
      async (): Promise<MoxfieldAnswer> => ({ kind: "trouble", problem: "HTTP 503" }),
      30_000,
    ],
    [
      "a send that throws",
      async (): Promise<MoxfieldAnswer> => {
        throw new Error("socket hang up");
      },
      30_000,
    ],
  ])("pauses after %s, across a restart", async (_case, send, pauseMs) => {
    await call("deck-a", send);
    const row = await paceRow();
    expect(row?.blocked_ms).toBeGreaterThan(pauseMs - 1_000);
    expect(row?.blocked_ms).toBeLessThanOrEqual(pauseMs);
    resetMoxfieldGate();
    const later = unsent();
    expect(pausedFor(await call("deck-b", later))).toBeGreaterThan(pauseMs - 1_000);
    expect(later).not.toHaveBeenCalled();
  });

  it("keeps going after a deck not found or too large, at the usual gap", async () => {
    const missing = timed(notFound);
    const large = timed({ kind: "too-large" });
    expect(await call("deck-a", missing.send)).toEqual(notFound);
    expect(await call("deck-b", large.send)).toEqual({ kind: "too-large" });
    expect(large.runs[0]!.start - missing.runs[0]!.end).toBeGreaterThanOrEqual(1_100);
    expect(await paceRow()).toMatchObject({ blocked_ms: null, in_flight: false });
  });
});

describe("the moxfield_pace row", () => {
  it("leases the row for longer than the transport lets a call run", async () => {
    expect((await claimMoxfieldSlot(database.db)).ok).toBe(true);
    const [row] = await database.rows<{ lease_ms: number }>(sql`
      SELECT (extract(epoch FROM in_flight_until - clock_timestamp()) * 1000)::float8 AS lease_ms
      FROM moxfield_pace`);
    expect(row!.lease_ms).toBeGreaterThan(TIMEOUT_MS + 1_000);
  });

  it("clears only its own lease", async () => {
    const claim = await claimMoxfieldSlot(database.db);
    if (!claim.ok) throw new Error(`no slot: ${claim.why}`);
    await database.rows(
      sql`UPDATE moxfield_pace SET in_flight_until = in_flight_until + interval '1 second'`,
    );
    await finishMoxfieldSlot(database.db, claim.lease, {
      gapMs: 1_100,
      pauseMs: 0,
      reason: "deck",
    });
    expect(await paceRow()).toMatchObject({ in_flight: true, last_reason: "deck" });
  });

  it.skipIf(!hasRealPostgres)(
    "sends nothing when the last request aborts while the row is being taken",
    async () => {
      await database.rows(sql`INSERT INTO moxfield_pace (id) VALUES (1)`);
      const holder = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      const watcher = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      let letGo = () => {};
      const released = new Promise<void>((resolve) => (letGo = resolve));
      try {
        let locked = () => {};
        const holdingLock = new Promise<void>((resolve) => (locked = resolve));
        const holding = holder.begin(async (tx) => {
          await tx`SELECT id FROM moxfield_pace WHERE id = 1 FOR UPDATE`;
          locked();
          await released;
        });
        await holdingLock;
        const leaving = new AbortController();
        const send = unsent();
        const answer = call("deck-a", send, leaving.signal);
        await vi.waitFor(async () => {
          const [waiting] = await watcher<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event = 'transactionid'`;
          expect(waiting?.n).toBe(1);
        });
        leaving.abort();
        letGo();
        await holding;
        expect(await answer).toEqual({ kind: "aborted" });
        await vi.waitFor(async () =>
          expect(await paceRow()).toMatchObject({ in_flight: false, last_reason: "unsent" }),
        );
        expect(send).not.toHaveBeenCalled();
      } finally {
        letGo();
        await Promise.all([holder.end(), watcher.end()]);
      }
    },
  );

  it.skipIf(!hasRealPostgres)("gives the row to one session of several at once", async () => {
    const sessions = [1, 2, 3].map(() =>
      postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} }),
    );
    try {
      const claims = await Promise.all(
        sessions.map((client) => claimMoxfieldSlot(drizzle({ client }))),
      );
      expect(claims.filter((claim) => claim.ok)).toHaveLength(1);
      expect(claims.flatMap((claim) => (claim.ok ? [] : [claim.why]))).toEqual([
        "in-flight",
        "in-flight",
      ]);
    } finally {
      await Promise.all(sessions.map((client) => client.end()));
    }
  });
});

describe("getMoxfieldDeck", () => {
  const get = (address: string, signal?: AbortSignal) =>
    getMoxfieldDeck(database.db, address, { endpoint: standIn.endpoint, signal });

  it.each([
    DECK_ID,
    `https://moxfield.com/decks/${DECK_ID}`,
    `https://www.moxfield.com/decks/${DECK_ID}/`,
    `moxfield.com/decks/${DECK_ID}?utm_source=x#top`,
    ` HTTP://MOXFIELD.COM/decks/${DECK_ID} `,
  ])("reads a deck's id from %s", (address) => {
    expect(parseMoxfieldDeckUrl(address)).toBe(DECK_ID);
  });

  it.each([
    "",
    "short",
    `https://moxfield.com/decks/${DECK_ID}/primer`,
    `https://moxfield.com/deck/${DECK_ID}`,
    `https://moxfield.com:8443/decks/${DECK_ID}`,
    `https://someone@moxfield.com/decks/${DECK_ID}`,
    `https://moxfield.com.example.com/decks/${DECK_ID}`,
    `https://notmoxfield.com/decks/${DECK_ID}`,
    `https://archidekt.com/decks/${DECK_ID}`,
    `ftp://moxfield.com/decks/${DECK_ID}`,
    "https://moxfield.com/decks/../../v2/users",
  ])("finds no deck in %s", (address) => {
    expect(parseMoxfieldDeckUrl(address)).toBeUndefined();
  });

  it("sends nothing for an address that isn't a deck's, or without the user-agent", async () => {
    expect(await get(`https://example.com/decks/${DECK_ID}`)).toMatchObject({ why: "link" });
    vi.stubEnv("MOXFIELD_USER_AGENT", undefined);
    expect(await get(DECK_ID)).toMatchObject({
      why: "unconfigured",
      message: expect.stringContaining("nothing was sent"),
    });
    expect(standIn.arrivals).toEqual([]);
    expect(await paceRow()).toBeUndefined();
  });

  it("reads the deck its address names", async () => {
    standIn.answer((_request, response) => response.writeHead(200, json).end(DECK));
    expect(await get(`https://moxfield.com/decks/${DECK_ID}`)).toEqual(
      readMoxfieldDeck(JSON.parse(DECK), DECK_ID),
    );
    expect(standIn.arrivals).toHaveLength(1);
  });

  it("says a deck is not found or private, and pauses nothing", async () => {
    const answer = JSON.stringify({ title: "Not Found", status: 404 });
    standIn.answer((_request, response) => response.writeHead(404, json).end(answer));
    expect(await get(DECK_ID)).toMatchObject({ ok: false, why: "not-found-or-private" });
    expect(await paceRow()).toMatchObject({ blocked_ms: null, last_reason: "not-found" });
  });

  it("names each address's reason when every address of Moxfield's host refuses", async () => {
    const port = await refusedPort();
    const endpoint = { ...standIn.endpoint, addresses: ["127.0.0.1", "::1"] as const, port };
    const refused = `connect ECONNREFUSED 127.0.0.1:${port}; connect ECONNREFUSED ::1:${port}`;
    expect(await getMoxfieldDeck(database.db, DECK_ID, { endpoint })).toEqual({
      ok: false,
      why: "trouble",
      message: `Moxfield didn't answer properly (${refused}): try again in a minute, or paste the deck list`,
    });
    expect(await paceRow()).toMatchObject({ last_reason: `trouble: ${refused}` });
  });

  it("pauses deck links after a 429 and sends nothing more", async () => {
    standIn.answer((_request, response) =>
      response.writeHead(429, { "content-type": "text/html", "retry-after": "5" }).end("slow"),
    );
    expect(await get(DECK_ID)).toMatchObject({ ok: false, why: "paused" });
    expect(await get(DECK_ID)).toMatchObject({
      why: "paused",
      message: expect.stringContaining("about 15 minutes"),
    });
    expect(standIn.arrivals).toHaveLength(1);
  });

  it.skipIf(!hasRealPostgres)(
    "spaces calls from two processes, and a third process keeps a pause another set",
    { timeout: 60_000 },
    async () => {
      const endpoint = JSON.stringify({ ...standIn.endpoint, ca: standIn.endpoint.ca.toString() });
      standIn.answer((_request, response) => response.writeHead(200, json).end(DECK));
      expect(await Promise.all([inChild(endpoint), inChild(endpoint)])).toEqual(["ok", "ok"]);
      const [first, second] = standIn.arrivals.map(({ at }) => at).sort((a, b) => a - b);
      expect(second! - first!).toBeGreaterThanOrEqual(1_100);

      standIn.answer((_request, response) => response.writeHead(429, { "retry-after": "5" }).end());
      expect(await inChild(endpoint)).toBe("paused");
      expect((await paceRow())?.blocked_ms).toBeGreaterThan(899_000);
      expect(await inChild(endpoint)).toBe("paused");
      expect(standIn.arrivals).toHaveLength(3);
    },
  );
});

function inChild(endpoint: string): Promise<string> {
  const deckModule = pathToFileURL(resolve("src/lib/moxfield/deck.ts")).href;
  const script = `
    import postgres from "postgres";
    import { drizzle } from "drizzle-orm/postgres-js";
    const { getMoxfieldDeck } = await import(${JSON.stringify(deckModule)});
    const client = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });
    const endpoint = JSON.parse(${JSON.stringify(endpoint)});
    const result = await getMoxfieldDeck(drizzle({ client }), ${JSON.stringify(DECK_ID)}, { endpoint });
    await client.end();
    process.stdout.write(result.ok ? "ok" : result.why);`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve(output) : reject(new Error(`exit ${code}`)),
    );
  });
}
