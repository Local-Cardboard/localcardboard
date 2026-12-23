import { once } from "node:events";
import { createServer, type Server, type Socket } from "node:net";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import { gzipSync } from "node:zlib";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import {
  moxfieldDeckId,
  sendDeckRequest,
  TIMEOUT_MS,
  type LoopbackEndpoint,
  type MoxfieldAnswer,
} from "@/lib/http-client/moxfield";
import { callMoxfield, resetMoxfieldGate } from "@/lib/moxfield/gate";
import * as pace from "@/lib/moxfield/pace";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "../db";
import { DECK_ID } from "../moxfield-stand-in";
import { selfSigned } from "../self-signed";
import { full } from "./deck-cases";
import {
  everyOrder,
  finishTimers,
  law,
  settle,
  timerEvents,
  waitOnSetTimeout,
  type World,
} from "./deck-explore";

// Runs the real Moxfield gate, pacing row and HTTP client (src/lib/moxfield/gate.ts, pace.ts
// and src/lib/http-client/moxfield.ts) against stand-ins. The order test takes every order of
// callers, leavers, claims, answers and timers up to its depth (see deck-explore.ts). What
// several processes do together is proved in verify-invariants/tla/DeckGate.tla.
const MINUTES = 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetMoxfieldGate();
});

interface Gate {
  running: boolean;
  waiting: unknown[];
  timer: unknown;
  calls: Map<string, { call: { requests: number; sent: boolean } }>;
}
const gateIfAny = () =>
  (globalThis as unknown as Record<symbol, Gate | undefined>)[
    Symbol.for("localcardboard.moxfield")
  ];
const gateNow = () => gateIfAny()!;

describe("one process's Moxfield gate", () => {
  // The agreed most is one request a second (docs/agents/data-sources.md), and a link waits at
  // most 5 seconds for its turn.
  const SECOND = 1_000;
  const LONGEST_WAIT_MS = 5_000;

  let restoreWaits: () => void;
  beforeAll(() => void (restoreWaits = waitOnSetTimeout()));
  afterAll(() => restoreWaits());

  type Claim = Awaited<ReturnType<typeof pace.claimMoxfieldSlot>>;
  interface Caller {
    deck: string;
    left: AbortController;
    leftUnsent?: boolean;
    kind?: string;
    sent?: boolean;
  }

  // Up to `most` callers for these decks. `filled` more callers for other decks came first, so
  // the line is nearly full.
  const start = (decks: string[], most: number, filled: number) => (): World => {
    resetMoxfieldGate();
    const callers: Caller[] = [];
    const claims = new Set<(claim: Claim) => void>();
    const sends = new Set<{ deck: string; end(answer: MoxfieldAnswer | Error): void }>();
    const finishes = new Set<(saved: boolean) => void>();
    const requests = new Map<string, number>();
    const reads = new Map<string, number>();
    const readSince = new Map<string, number>();
    const inLineSince = new Map<unknown, number>();
    let lastEnded = -Infinity;
    let sentForNobody = false;
    let sentTooSoon = false;
    let sentTooLate = false;
    let savedShortGap = false;
    vi.mocked(pace.claimMoxfieldSlot).mockImplementation(
      () =>
        new Promise((resolve) => {
          const end = (claim: Claim) => {
            claims.delete(end);
            resolve(claim);
          };
          claims.add(end);
        }),
    );
    vi.mocked(pace.finishMoxfieldSlot).mockImplementation(
      (_db, _lease, { gapMs, reason }) =>
        new Promise((resolve, reject) => {
          savedShortGap ||= reason !== "unsent" && gapMs < SECOND;
          const end = (saved: boolean) => {
            finishes.delete(end);
            if (saved) resolve();
            else reject(new Error("not saved"));
          };
          finishes.add(end);
        }),
    );
    const call = (deck: string) => {
      const caller: Caller = { deck, left: new AbortController() };
      callers.push(caller);
      if (!gateIfAny()?.calls.has(deck)) {
        reads.set(deck, (reads.get(deck) ?? 0) + 1);
        readSince.set(deck, performance.now());
      }
      const send = () =>
        new Promise<MoxfieldAnswer>((resolve, reject) => {
          requests.set(deck, (requests.get(deck) ?? 0) + 1);
          const now = performance.now();
          sentTooSoon ||= now < lastEnded + SECOND;
          sentTooLate ||= now > readSince.get(deck)! + LONGEST_WAIT_MS;
          sentForNobody ||= !waiting().some((one) => one.deck === deck && !one.left.signal.aborted);
          const sending = {
            deck,
            end(answer: MoxfieldAnswer | Error) {
              sends.delete(sending);
              lastEnded = performance.now();
              if (answer instanceof Error) reject(answer);
              else resolve(answer);
            },
          };
          sends.add(sending);
        });
      callMoxfield({} as Db, deck, send, caller.left.signal).then(
        ({ kind, sent }) => Object.assign(caller, { kind, sent }),
        () => (caller.kind = "failed"),
      );
    };
    const waiting = () => callers.filter(({ kind }) => kind === undefined);
    const leave = (caller: Caller) => {
      caller.leftUnsent = !gateNow().calls.get(caller.deck)?.call.sent;
      caller.left.abort();
    };
    const check = () => {
      const { running, waiting: line, timer, calls } = gateNow();
      law(claims.size + sends.size + finishes.size <= 1, "lets one caller past at a time");
      law(running || claims.size + sends.size + finishes.size === 0, "knows when one is past");
      law(line.length <= 4, "lets at most four decks wait");
      law(!sentForNobody, "sends nothing for a deck everyone has left");
      law(!sentTooSoon && !savedShortGap, "leaves a second between requests");
      law(!sentTooLate, "sends nothing once the longest wait is over");
      const now = performance.now();
      for (const [place, since] of inLineSince) {
        law(now <= since + LONGEST_WAIT_MS, "keeps nobody in line for longer");
        if (!line.includes(place)) inLineSince.delete(place);
      }
      for (const place of line) if (!inLineSince.has(place)) inLineSince.set(place, now);
      law(line.length === 0 || running || timer !== undefined, "forgets nobody who waits");
      for (const [deck, count] of requests) {
        law(count <= reads.get(deck)!, "sends one request for each shared read");
      }
      for (const { deck, left, leftUnsent, kind, sent } of callers) {
        if (kind === "aborted") law(left.signal.aborted, "stops only a caller who left");
        if (kind === "aborted") law(leftUnsent === true && !sent, "stops no read already sent");
        if (kind === undefined) law(calls.has(deck), "keeps the read a caller waits for");
      }
    };
    for (let n = 0; n < filled; n++) call(`other${n}`);
    const answers: [string, MoxfieldAnswer | Error][] = [
      ["a deck", { kind: "deck", body: {} }],
      ["a 429", { kind: "limited", retryAfterMs: undefined }],
      ["an error", new Error("reset")],
    ];
    const claimed: [string, Claim][] = [
      ["stored", { ok: true, lease: "lease" }],
      ["paused", { ok: false, why: "paused", waitMs: 60_000 }],
      ["in flight", { ok: false, why: "in-flight", waitMs: 8_000 }],
      ["too soon", { ok: false, why: "too-soon", waitMs: 1_100 }],
    ];
    return {
      events: () => [
        ...(callers.length < most + filled
          ? decks.map((deck) => ({ name: `call ${deck}`, run: () => call(deck) }))
          : []),
        ...waiting()
          .filter(({ left }) => !left.signal.aborted)
          .slice(filled > 0 ? -2 : 0)
          .map((one) => ({ name: `leave ${callers.indexOf(one)}`, run: () => leave(one) })),
        ...[...claims].flatMap((end) =>
          claimed.map(([name, claim]) => ({ name: `claim ${name}`, run: () => end(claim) })),
        ),
        ...[...sends].flatMap(({ end }) =>
          answers.map(([name, answer]) => ({ name, run: () => end(answer) })),
        ),
        ...[...finishes].flatMap((end) =>
          [true, false].map((saved) => ({ name: `finish ${saved}`, run: () => end(saved) })),
        ),
        ...timerEvents(),
      ],
      check,
      async finish() {
        for (let rounds = 0; waiting().length > 0 || gateNow().running; rounds++) {
          law(rounds < 200, "answers every caller");
          for (const end of claims) end({ ok: true, lease: "lease" });
          for (const { end } of sends) end({ kind: "deck", body: {} });
          for (const end of finishes) end(true);
          await settle();
          check();
          if (claims.size + sends.size + finishes.size === 0) {
            for (const { run } of timerEvents()) run();
            await settle();
          }
        }
        await finishTimers();
        const { running, waiting: line, calls } = gateNow();
        law(!running && line.length === 0 && calls.size === 0, "ends empty");
      },
    };
  };

  it(
    "lets one request out at a time, a second apart, shares a deck's read and answers every caller in time, in every order",
    async () => {
      vi.spyOn(pace, "claimMoxfieldSlot");
      vi.spyOn(pace, "finishMoxfieldSlot");
      // Four callers for two decks, then three more where the line of four is full.
      const few = await everyOrder(full ? 8 : 4, start(["a", "b"], 4, 0));
      const many = await everyOrder(full ? 7 : 3, start(["a", "b"], 3, 4));
      expect(few).toBeGreaterThan(full ? 100_000 : 100);
      expect(many).toBeGreaterThan(full ? 100_000 : 25);
    },
    10 * MINUTES,
  );
});

describe("the pacing row", () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await openTestDatabase();
  });
  beforeEach(async () => {
    await database.rows(sql`TRUNCATE moxfield_pace`);
  });
  afterAll(async () => {
    await database.rows(sql`TRUNCATE moxfield_pace`);
    await database.close();
  });
  const row = async () =>
    (
      await database.rows<{ lease: string | null; gap: number | null; paused: number | null }>(
        sql`SELECT in_flight_until::text AS lease,
          extract(epoch FROM next_allowed_at - clock_timestamp())::float8 AS gap,
          extract(epoch FROM blocked_until - clock_timestamp())::float8 AS paused
          FROM moxfield_pace`,
      )
    )[0]!;

  it("answers each of its 8 states as DeckGate.tla's Claim does, with a wait that is long enough", async () => {
    // Each time is past or 5 seconds ahead.
    for (const [paused, inFlight, tooSoon] of [0, 1, 2, 3, 4, 5, 6, 7].map((n) => [
      n & 4,
      n & 2,
      n & 1,
    ])) {
      const at = (ahead: number | undefined) =>
        ahead ? sql`clock_timestamp() + interval '5 seconds'` : sql`clock_timestamp()`;
      await database.rows(sql`INSERT INTO moxfield_pace (id, blocked_until, in_flight_until, next_allowed_at)
        VALUES (1, ${at(paused)}, ${at(inFlight)}, ${at(tooSoon)})
        ON CONFLICT (id) DO UPDATE SET blocked_until = excluded.blocked_until,
          in_flight_until = excluded.in_flight_until, next_allowed_at = excluded.next_allowed_at`);
      const before = performance.now();
      const claim = await pace.claimMoxfieldSlot(database.db);
      const tookMs = performance.now() - before;
      const why = paused ? "paused" : inFlight ? "in-flight" : tooSoon ? "too-soon" : undefined;
      expect(claim).toMatchObject(why ? { ok: false, why } : { ok: true });
      if (claim.ok) continue;
      expect(Number.isInteger(claim.waitMs)).toBe(true);
      expect(claim.waitMs).toBeGreaterThan(5_000 - tookMs - 1_000);
      expect(claim.waitMs).toBeLessThanOrEqual(5_000);
    }
  });

  it("frees only the finishing call's own reservation, and never shortens a wait or a pause", async () => {
    const first = await pace.claimMoxfieldSlot(database.db);
    if (!first.ok) throw new Error(first.why);
    // The first call's process stalled until its reservation ran out, and another took it.
    await database.rows(sql`UPDATE moxfield_pace SET in_flight_until = clock_timestamp()`);
    const second = await pace.claimMoxfieldSlot(database.db);
    if (!second.ok) throw new Error(second.why);
    expect(second.lease).not.toBe(first.lease);
    const long = { gapMs: 1_100, pauseMs: 900_000, reason: "limited" };
    await pace.finishMoxfieldSlot(database.db, first.lease, long);
    expect((await row()).lease).toBe(second.lease);
    const short = { gapMs: 1, pauseMs: 30_000, reason: "trouble" };
    await pace.finishMoxfieldSlot(database.db, second.lease, short);
    const { lease, gap, paused } = await row();
    expect(lease).toBeNull();
    expect(gap).toBeGreaterThan(0.5);
    expect(paused).toBeGreaterThan(890);
  });

  it("rounds what is left of a wait up to a whole millisecond", async () => {
    // smt/deck.py proves that such a wait is never too short. This ties it to pace.ts, whose
    // expression is taken from the claim itself.
    let waits: { tooSoon: SQL } | undefined;
    const seen = new Error("seen");
    const claiming = {
      insert: () => ({ values: () => ({ onConflictDoNothing: async () => {} }) }),
      select: (columns: typeof waits) => {
        waits = columns;
        throw seen;
      },
    };
    const db = { transaction: (claim: (tx: object) => unknown) => claim(claiming) };
    await expect(pace.claimMoxfieldSlot(db as unknown as Db)).rejects.toBe(seen);
    const written = new PgDialect().sqlToQuery(waits!.tooSoon).sql;
    const wait = written
      .replace('"moxfield_pace"."next_allowed_at"', "clock + us * interval '1 microsecond'")
      .replace("clock_timestamp()", "clock");
    expect(wait).not.toMatch(/moxfield_pace|clock_timestamp/);
    const wrong = await database.rows(sql`SELECT us, ${sql.raw(wait)}::int AS wait
      FROM generate_series(-2000, 3000) AS us,
        (VALUES (timestamptz '2028-02-29 23:59:59.999Z')) AS now (clock)
      WHERE ${sql.raw(wait)} <> CASE WHEN us <= 0 THEN 0 ELSE (us + 999) / 1000 END`);
    expect(wrong).toEqual([]);
  });

  it(
    "reads a lease back as the same instant in every time zone Postgres knows",
    async () => {
      // Every hour of a leap year with microseconds, so both sides of each clock change. A
      // normal run takes three zones that change theirs.
      const some = ["America/Chicago", "Australia/Lord_Howe", "Europe/Dublin"];
      const zones = full
        ? (await database.rows<{ name: string }>(sql`SELECT name FROM pg_timezone_names`)).map(
            ({ name }) => name,
          )
        : some;
      expect(zones).toEqual(expect.arrayContaining(some));
      try {
        for (const zone of zones) {
          await database.rows(sql`SELECT set_config('TimeZone', ${zone}, false)`);
          const [found] = await database.rows<{ n: number; lost: number }>(
            sql`SELECT count(*)::int AS n,
              (count(*) FILTER (WHERE lease::text::timestamptz <> lease))::int AS lost
            FROM (SELECT timestamptz '2028-01-01 00:00:00.123457Z' + n * interval '1 hour' AS lease
              FROM generate_series(0, 8783) AS n) AS leases`,
          );
          expect([zone, found]).toEqual([zone, { n: 8_784, lost: 0 }]);
        }
      } finally {
        await database.rows(sql`RESET TimeZone`);
      }
    },
    2 * MINUTES,
  );

  it.runIf(hasRealPostgres)(
    "never gives too short a wait to a claim that waited for the row",
    async () => {
      const url = new URL(process.env.DATABASE_URL!);
      const [found] = await database.rows<{ name: string }>(sql`SELECT current_database() AS name`);
      url.pathname = `/${found!.name}`;
      const other = postgres(url.href, { max: 1, onnotice: () => {} });
      try {
        const db = drizzle({ client: other });
        await pace.finishMoxfieldSlot(db, "infinity", { gapMs: 0, pauseMs: 0, reason: "none" });
        for (const changes of [true, false]) {
          await database.rows(sql`TRUNCATE moxfield_pace`);
          await database.rows(sql`INSERT INTO moxfield_pace (id, blocked_until)
          VALUES (1, clock_timestamp() + interval '30 seconds')`);
          // The second claim waits 50 ms for the row, whose holder may change it.
          let waited!: ReturnType<typeof pace.claimMoxfieldSlot>;
          await database.db.transaction(async (tx) => {
            await tx.execute(sql`SELECT 1 FROM moxfield_pace FOR UPDATE`);
            waited = pace.claimMoxfieldSlot(db);
            await tx.execute(sql`SELECT pg_sleep(0.05)`);
            if (changes) {
              await tx.execute(sql`UPDATE moxfield_pace
              SET blocked_until = clock_timestamp() + interval '900 seconds'`);
            }
          });
          const claim = await waited;
          const left = (await row()).paused! * 1_000;
          if (claim.ok) throw new Error("the row was paused");
          expect(claim.why).toBe("paused");
          expect(claim.waitMs).toBeGreaterThanOrEqual(left);
          if (changes) expect(claim.waitMs).toBeGreaterThan(890_000);
        }
      } finally {
        await other.end();
      }
    },
  );
});

describe("one request to Moxfield", () => {
  const { key, cert } = selfSigned("moxfield stand-in", ["*.moxfield.com"]);
  const servers: Server[] = [];
  const sockets = new Set<Socket>();
  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    for (const server of servers.splice(0)) {
      server.close();
      await once(server, "close");
    }
  });

  async function listen(server: Server): Promise<LoopbackEndpoint> {
    servers.push(server);
    server.on("connection", (socket) => {
      sockets.add(socket.on("error", () => {}));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    return { addresses: ["127.0.0.1"], port: address.port, ca: cert };
  }

  const JSON_HEAD = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n";
  const huge = gzipSync(Buffer.alloc(11 * 1024 * 1024, 0x20));
  type Stage = [string, ((socket: TLSSocket) => void) | "no TLS", string, boolean];
  // What the server does, the answer's kind, and whether only the time limit ends it.
  const STAGES: Stage[] = [
    ["says nothing before TLS", "no TLS", "trouble", true],
    ["says nothing after TLS", () => {}, "trouble", true],
    ["stops inside the head", (s) => s.write("HTTP/1.1 200 OK\r\ncontent-ty"), "trouble", true],
    [
      "stops before the body",
      (s) => s.write(`${JSON_HEAD}content-length: 9\r\n\r\n`),
      "trouble",
      true,
    ],
    [
      "stops inside the body",
      (s) => s.write(`${JSON_HEAD}content-length: 9\r\n\r\n{"a"`),
      "trouble",
      true,
    ],
    [
      "never ends a chunked body",
      (s) => s.write(`${JSON_HEAD}transfer-encoding: chunked\r\n\r\n1\r\n{\r\n`),
      "trouble",
      true,
    ],
    ["hangs up at once", (s) => s.destroy(), "trouble", false],
    [
      "hangs up inside the body",
      (s) => s.end(`${JSON_HEAD}content-length: 9\r\n\r\n{"a"`),
      "trouble",
      false,
    ],
    ["sends no HTTP", (s) => s.end("hello\r\n\r\n"), "trouble", false],
    [
      "redirects",
      (s) => s.end("HTTP/1.1 302 Found\r\nlocation: /elsewhere\r\ncontent-length: 0\r\n\r\n"),
      "trouble",
      false,
    ],
    ["sends broken JSON", (s) => s.end(`${JSON_HEAD}content-length: 1\r\n\r\n{`), "trouble", false],
    [
      "sends broken gzip",
      (s) => s.end(`${JSON_HEAD}content-encoding: gzip\r\ncontent-length: 2\r\n\r\nhi`),
      "trouble",
      false,
    ],
    [
      "sends broken UTF-8",
      (s) =>
        s.end(
          Buffer.concat([
            Buffer.from(`${JSON_HEAD}content-length: 3\r\n\r\n"`),
            Buffer.from([0xff, 0x22]),
          ]),
        ),
      "trouble",
      false,
    ],
    [
      "sends 11 MB packed small",
      (s) =>
        s.end(
          Buffer.concat([
            Buffer.from(
              `${JSON_HEAD}content-encoding: gzip\r\ncontent-length: ${huge.length}\r\n\r\n`,
            ),
            huge,
          ]),
        ),
      "too-large",
      false,
    ],
    [
      "sends 11 MB plain",
      (s) =>
        s.end(
          Buffer.concat([
            Buffer.from(`${JSON_HEAD}content-length: ${11 * 1024 * 1024}\r\n\r\n`),
            Buffer.alloc(11 * 1024 * 1024, 0x20),
          ]),
        ),
      "too-large",
      false,
    ],
    ["sends a deck", (s) => s.end(`${JSON_HEAD}content-length: 2\r\n\r\n{}`), "deck", false],
  ];

  it.each(STAGES)(
    "settles once, in its time limit, when the server %s",
    async (_, act, kind, byTimeout) => {
      vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
      let asked = 0;
      let reached = () => {};
      const stalled = new Promise<void>((resolve) => (reached = resolve));
      const server =
        act === "no TLS"
          ? createServer(() => reached())
          : createTlsServer({ key, cert }, (socket) => {
              sockets.add(socket.on("error", () => {}));
              socket.once("data", () => {
                asked++;
                act(socket);
                reached();
              });
            });
      const endpoint = await listen(server);
      // Only the request's own time limit runs on this clock. The sockets are real.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let answers = 0;
        const answer = sendDeckRequest(moxfieldDeckId(DECK_ID)!, { endpoint }).finally(
          () => answers++,
        );
        if (byTimeout) {
          await stalled;
          await settle();
          vi.advanceTimersByTime(TIMEOUT_MS - 1);
          for (let n = 0; n < 5; n++) await settle();
          expect(answers).toBe(0);
          vi.advanceTimersByTime(1);
        }
        expect((await answer).kind).toBe(kind);
        expect(vi.getTimerCount()).toBe(0);
        expect(asked).toBe(act === "no TLS" ? 0 : 1);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
