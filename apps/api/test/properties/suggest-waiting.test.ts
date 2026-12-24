import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { DaemonConnection, MESSAGES, type Reply } from "@/db/search/daemon-connection";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { searchPublication } from "@/db/schema";
import { runs } from "./runs";

// How long a player waits for autocomplete, on a fake clock with a stand-in database and
// stand-in readers that take the times given.

const LIMIT_MS = 200;
const READERS_MS = LIMIT_MS / 3;

const dialect = new PgDialect();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
});

afterEach(() => {
  closeSearchDaemons();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Read {
  /** How long its connection takes, then its query. */
  opens: number;
  runs: number;
  /** When its connection is lost, from its start. */
  lost?: number;
  onLost?: () => void;
  /** Whether Postgres stalls, so the query neither ends nor is cancelled. */
  stalls?: boolean;
}

const GENERATION = "a".repeat(64);
const PUBLISHED = { generation: GENERATION, revision: 1n, fullRevision: 1n, publishedRevision: 1n };

const NAMES = ["Sol Ring", "Brainstorm", "Lightning Bolt"];
const foldedName = (name: string) => name.toLowerCase().replaceAll(" ", "");

// The one row Postgres finds for a name typed in full.
const exactMatch = (name: string) => ({
  ...{ list: 0, flag: false, word_list: 0, score: 0, row_id: 1, card_key: "1", name, face: name },
  ...{ folded: foldedName(name), spaced: name.toLowerCase(), prior: 1, named_rank: 1 },
  ...{ row_kind: 0, face_place: 0, face_length: name.length, is_front: true, sets: 1 },
  ...{ game_changer: false, word_count: 2, first_count: null, first_min_prior: null },
});

// A database whose reads take the times `next` gives as each one starts. A query past its
// statement timeout is cancelled, as Postgres would.
function slowDatabase(next: () => Read) {
  const started: number[] = [];
  const transaction = async (work: (tx: object) => Promise<unknown>) => {
    const { opens, runs, lost = Infinity, onLost, stalls = false } = next();
    const start = performance.now();
    started.push(start);
    const spend = async (ms: number, timeout: number) => {
      const end = Math.min(ms, timeout);
      const lostIn = start + lost - performance.now();
      await after(Math.min(end, lostIn));
      if (lostIn < end) {
        onLost?.();
        throw Object.assign(new Error("lost"), { code: "CONNECTION_CLOSED" });
      }
      if (timeout < ms) throw Object.assign(new Error("cancelled"), { code: "57014" });
    };
    await spend(opens, Infinity);
    let timeout = Infinity;
    const query = async (rows: unknown[]) => {
      await (stalls ? spend(Infinity, Infinity) : spend(runs, timeout));
      return rows;
    };
    const execute = async (settings: SQL) => {
      timeout = Number(dialect.sqlToQuery(settings).params[0]);
    };
    const from = (source: unknown) => {
      if (source === searchPublication) return query([PUBLISHED]);
      const typed = dialect.sqlToQuery(source as SQL).params[0];
      const rows = NAMES.filter((name) => foldedName(name) === typed).map(exactMatch);
      return { prepare: () => ({ execute: () => query(rows.map((row) => ({ row }))) }) };
    };
    return work({ execute, select: () => ({ from }) });
  };
  return { db: { transaction } as unknown as Db, started };
}

// What a player gets for a name, and how long after they asked.
async function ask(db: Db, name: string) {
  const start = performance.now();
  const request = new Request(`http://127.0.0.1/api/suggest?q=${encodeURIComponent(name)}`);
  const got = await answerSuggest(db, request).then(
    async ({ response, late }) => {
      if (late) return "late";
      const { names } = (await response.json()) as { names: { name: string }[] };
      return names.map((listed) => listed.name).join();
    },
    () => "error",
  );
  return { name, got, waited: performance.now() - start };
}

// Players who each ask for a name at a given time, until every one has an answer.
async function answers(db: Db, players: { at: number; name: string }[]) {
  const all = Promise.all(
    players.map(async ({ at, name }) => {
      if (at > 0) await after(at);
      return ask(db, name);
    }),
  );
  await vi.advanceTimersByTimeAsync(2_000);
  return all;
}

const ms = (min: number, max: number) => fc.integer({ min, max });

describe("players waiting for the same name when its connection is lost", () => {
  const JOINED_BY = 40;

  // Everyone asks while the connection opens. It is lost after that, and may be lost again.
  const read = fc
    .record({ opens: ms(JOINED_BY + 1, 70), runs: ms(1, 28) })
    .chain(({ opens, runs }) => {
      const firstLoss = ms(JOINED_BY + 1, opens + runs - 1);
      const secondLoss = ms(0, opens + runs - 1);
      return fc.record({
        opens: fc.constant(opens),
        runs: fc.constant(runs),
        losses: fc.oneof(
          fc.constant<number[]>([]),
          fc.tuple(firstLoss),
          fc.tuple(firstLoss, secondLoss),
        ),
      });
    });
  const player = fc.record({ at: ms(0, JOINED_BY), name: fc.constantFrom(...NAMES) });

  it("share one more read, and no name is read a third time", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(player, { minLength: 1, maxLength: 20 }),
        fc.tuple(read, read, read),
        async (players, plans) => {
          players.sort((a, b) => a.at - b.at);
          const planOf = (name: string) => plans[NAMES.indexOf(name)]!;
          // The database isn't told the name until its query runs, so work out whose read
          // starts: first each name in the order asked, then each one whose read was lost.
          const reading = [...new Set(players.map(({ name }) => name))];
          const count = new Map(reading.map((name) => [name, 0]));
          const { db } = slowDatabase(() => {
            const name = reading.shift()!;
            const { opens, runs, losses } = planOf(name);
            const nth = count.get(name)!;
            count.set(name, nth + 1);
            const readAgain = nth === 0 ? () => reading.push(name) : undefined;
            return { opens, runs, lost: losses[nth], onLost: readAgain };
          });
          for (const { name, got, waited } of await answers(db, players)) {
            const { length } = planOf(name).losses;
            expect(got).toBe(length === 2 ? "error" : name);
            expect(count.get(name)).toBe(length === 0 ? 1 : 2);
            expect(waited).toBeLessThanOrEqual(LIMIT_MS);
          }
        },
      ),
      runs(150),
    );
  });

  it("each get an answer within their own time, and no error", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ at: ms(0, 400), name: fc.constantFrom(...NAMES) }), {
          minLength: 1,
          maxLength: 20,
        }),
        fc.oneof(ms(1, 45), ms(1, 250)).chain((most) =>
          fc.array(fc.record({ opens: ms(0, most), runs: ms(0, most) }), {
            minLength: 1,
            maxLength: 6,
          }),
        ),
        ms(0, 4),
        // One read loses its connection, some after Postgres stalled.
        fc.oneof(
          fc.record({ lost: ms(0, 250) }),
          fc.record({ opens: ms(0, 199), lost: ms(200, 300), stalls: fc.constant(true) }),
        ),
        async (players, costs, lostRead, loss) => {
          let nth = 0;
          let stalled = false;
          const { db } = slowDatabase(() => {
            const cost = costs[nth % costs.length]!;
            if (nth++ !== lostRead) return cost;
            stalled = "stalls" in loss;
            return { ...cost, ...loss };
          });
          const quick = costs.every(({ opens, runs }) => opens + runs < LIMIT_MS / 2);
          for (const { name, got, waited } of await answers(db, players)) {
            expect(quick && !stalled ? [name] : [name, "late"]).toContain(got);
            // Only a stalled read can keep a player waiting past their own time.
            if (stalled && waited >= LIMIT_MS) continue;
            if (got === "late") expect(waited).toBe(LIMIT_MS);
            expect(waited).toBeLessThanOrEqual(LIMIT_MS);
          }
        },
      ),
      {
        ...runs(150),
        // The second player's read loses its connection just as their time ends.
        examples: [
          [
            [
              { at: 4, name: "Brainstorm" },
              { at: 6, name: "Brainstorm" },
            ],
            [
              { opens: 147, runs: 53 },
              { opens: 0, runs: 0 },
            ],
            1,
            { lost: 0 },
          ],
        ],
      },
    );
  });
});

describe("a name asked of two search daemons", () => {
  type Reader = { does: "answers" | "fails" | "times out" | "stalls"; at: number };

  const names = [{ name: "Sol Ring" }];
  const replies = { syntax: false, names, confident: true, readKeys: [] };

  async function reply({ does, at }: Reader, body: Record<string, unknown>, waitMs: number) {
    const time = does === "stalls" ? Infinity : does === "times out" ? body.timeLimitMs : at;
    await after(Math.min(Number(time), waitMs));
    if (Number(time) >= waitMs) throw new Error("the search daemon didn't answer");
    if (does === "fails") throw new Error("the search daemon closed the connection");
    if (does === "times out") return { id: 1, ok: false, error: "timed out", timedOut: true };
    return { id: 1, ok: true, messages: MESSAGES, ...replies };
  }

  const reader = fc.record({
    does: fc.constantFrom<Reader["does"]>("answers", "fails", "times out", "stalls"),
    at: fc.oneof(ms(0, LIMIT_MS), ms(65, 68)),
  });

  it("goes to Postgres after a third of the time, so its names still arrive", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "@first");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@second");
    vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
    await fc.assert(
      fc.asyncProperty(
        fc.record({ "@first": reader, "@second": reader }),
        fc.oneof(ms(0, 5), ms(0, LIMIT_MS)),
        ms(0, LIMIT_MS),
        async (readers: Record<string, Reader>, publicationMs, postgresMs) => {
          closeSearchDaemons();
          const call = vi.spyOn(DaemonConnection.prototype, "call");
          call.mockImplementation(function (this: DaemonConnection, body, waitMs) {
            const { address } = this as unknown as { address: string };
            return reply(readers[address]!, body, waitMs) as Promise<Reply>;
          });
          const reads = [publicationMs, postgresMs];
          const { db, started } = slowDatabase(() => ({ opens: 0, runs: reads.shift()! }));
          const start = performance.now();
          const [player] = await answers(db, [{ at: 0, name: "Sol Ring" }]);
          expect(player!.waited).toBeLessThanOrEqual(LIMIT_MS);
          const askedPostgres = started[1];
          if (askedPostgres !== undefined) {
            expect(askedPostgres - start - publicationMs).toBeLessThanOrEqual(READERS_MS);
          }
          const inTime = publicationMs + READERS_MS + postgresMs < LIMIT_MS;
          expect(inTime ? ["Sol Ring"] : ["Sol Ring", "late"]).toContain(player!.got);
        },
      ),
      runs(150),
    );
  });
});
