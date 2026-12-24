// Claims: a pool's gate never loses a place, admits waiting reads in turn and sends no BEGIN
// for a read whose time has passed. A read ends by its deadline, or 250 ms later if Postgres
// stops answering in the middle of it, and keeps its place until Postgres answers. The search
// line counts exactly the lookups that run, leaves nobody waiting beside a free place, and gives
// players waiting with the same search one lookup, each answered by their own deadline. Players
// typing the same text share a read only until it begins, and a list cut short is never cached.
// The health answer always comes, and one run ends before the next can start.
// Bounds: every sequence of the events listed in each part, up to the length given there.
// LCB_PROOFS=full plays longer ones.
// Stands for: src/db/query.ts (readsBefore), src/db/request-line.ts,
// src/db/search/search-endpoint.ts, src/db/search/suggest-endpoint.ts and
// src/lib/health/index.ts. verify-invariants/tla/SearchLine.tla covers longer interleavings.
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { isTimedOut, lostConnection, readsBefore, type Db } from "@/db/query";
import type { RequestLine } from "@/db/request-line";
import * as engine from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { createHealth, HEALTH_LIMIT_MS, type HealthEntry } from "@/lib/health";
import { deferred, VirtualLoop } from "./virtual-loop";

const full = process.env.LCB_PROOFS === "full";

const loop = new VirtualLoop();
beforeAll(() => loop.install());
afterAll(() => loop.restore());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// Runs `play` with every sequence of `length` events, and returns how many there were.
async function everySequence<E>(
  events: readonly E[],
  length: number,
  play: (sequence: readonly E[]) => Promise<void>,
): Promise<number> {
  const sequence: E[] = [];
  let played = 0;
  const from = async (): Promise<void> => {
    if (sequence.length === length) {
      played++;
      return play(sequence);
    }
    for (const event of events) {
      sequence.push(event);
      await from();
      sequence.pop();
    }
  };
  await from();
  return played;
}

const rest = () => loop.pass(loop.now);

describe("a pool's gate", () => {
  // A stall is time passing while Node is busy, so the next event comes before any timer.
  const EVENTS = [
    ...["read", "short read", "begin", "no begin", "answer", "fail", "wait", "stall"],
    "silence",
  ] as const;
  const GRACE_MS = 250;

  interface Read {
    until: number;
    transaction?: Transaction;
    ended?: "answered" | "late" | "failed";
  }

  interface Transaction {
    stage: "begin" | "running" | "over";
    begin(): void;
    end(error?: Error): void;
  }

  // A pool whose transactions begin and end when the test says so.
  function pool(max: number) {
    const transactions: Transaction[] = [];
    const reads: Read[] = [];
    const faults: string[] = [];
    const db = {
      $client: { options: { max } },
      transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        const begun = deferred<void>();
        const query = deferred<void>();
        const transaction: Transaction = {
          stage: "begin",
          begin: () => {
            transaction.stage = "running";
            begun.resolve();
          },
          end: (error) => {
            const waiting = transaction.stage === "begin" ? begun : query;
            transaction.stage = "over";
            if (error) waiting.reject(error);
            else waiting.resolve();
          },
        };
        transactions.push(transaction);
        const next = reads.find(
          (read) => !read.ended && !read.transaction && read.until > loop.now,
        );
        if (next) next.transaction = transaction;
        else faults.push("sends BEGIN too late");
        const answer = (read: Read) => {
          if (read !== next) faults.push("admits out of turn");
          return query.promise;
        };
        try {
          await begun.promise;
          return await work({ execute: async () => [], answer });
        } finally {
          transaction.stage = "over";
        }
      },
    };
    return { db: db as unknown as Db, transactions, reads, faults };
  }

  async function play(max: number, events: readonly (typeof EVENTS)[number][]) {
    const { db, transactions, reads, faults } = pool(max);
    const ask = (limit: number) => {
      const read: Read = { until: loop.now + limit };
      reads.push(read);
      void readsBefore(
        db,
        read.until,
      )((tx) => (tx as unknown as { answer(read: Read): Promise<void> }).answer(read)).then(
        () => (read.ended = "answered"),
        (error: unknown) => (read.ended = isTimedOut(error) ? "late" : "failed"),
      );
    };
    const live = (stage: Transaction["stage"]) =>
      transactions.filter((transaction) => transaction.stage === stage);
    const lost = new Error("lost");
    for (const event of events) {
      if (event === "read") ask(1_000);
      else if (event === "short read") ask(10);
      else if (event === "begin") live("begin")[0]?.begin();
      else if (event === "no begin") live("begin")[0]?.end(lost);
      else if (event === "answer") live("running")[0]?.end();
      else if (event === "fail") live("running")[0]?.end(lost);
      else if (event === "wait") await loop.pass(loop.now + 11);
      else if (event === "silence") await loop.pass(loop.now + 10 + GRACE_MS);
      else {
        loop.now += 11;
        continue;
      }
      await rest();
      const label = `after ${event} in ${events.join(", ")} on ${max}`;
      if (faults[0]) throw new Error(`${faults[0]} ${label}`);
      const running = live("begin").length + live("running").length;
      const waiting = reads.filter((read) => !read.ended && !read.transaction).length;
      if (running > max) throw new Error(`runs ${running} at once ${label}`);
      if (waiting > 0 && running < max) throw new Error(`waits beside a free place ${label}`);
      const stale = reads.some(({ until, transaction, ended }) => {
        const answering = transaction && transaction.stage !== "begin";
        return !ended && until + (answering ? GRACE_MS : 0) <= loop.now;
      });
      if (stale) throw new Error(`waits past its time ${label}`);
    }
    // Ends what runs, and what that lets in.
    const clear = async () => {
      for (let open = live("begin").concat(live("running")); open.length > 0;) {
        for (const transaction of open) transaction.end(lost);
        await rest();
        open = live("begin").concat(live("running"));
      }
    };
    await clear();
    await loop.pass(loop.now + 2_000);
    if (reads.some(({ ended }) => !ended)) throw new Error(`never ends: ${events.join(", ")}`);
    const before = transactions.length;
    for (let k = 0; k <= max; k++) ask(1_000);
    await rest();
    const free = transactions.length - before;
    if (free !== max) throw new Error(`has ${free} of ${max} places left: ${events.join(", ")}`);
    await clear();
  }

  it.each([1, 2])(
    "keeps all its places on a pool of %i",
    async (max) => {
      const length = full ? 6 : 3;
      expect(await everySequence(EVENTS, length, (events) => play(max, events))).toBe(9 ** length);
      // A read can also run out of time in line, behind one that is slow to begin.
      const late = ["read", "short read", "begin", "stall"] as const;
      expect(await everySequence(late, 4, (events) => play(max, events))).toBe(4 ** 4);
    },
    600_000,
  );
});

describe("the search line", () => {
  const places = 4;
  const db = {} as Db;
  const slots = (globalThis as unknown as Record<symbol, unknown>)[
    Symbol.for("localcardboard.searchRequests")
  ] as { postgres: number; line: RequestLine };
  const line = slots.line as unknown as { active: number; waiting: Set<unknown> };

  const EVENTS = [
    ...["bolt", "ring", "postgres", "found", "lost", "leave", "wait", "stall"],
  ] as const;

  interface Lookup {
    text: string;
    asked: number;
    until: number;
    postgres: boolean;
    retried: boolean;
    usePostgres(): unknown;
    end(result: engine.SearchResult | "full" | Error): void;
  }

  interface Player {
    text: string;
    arrived: number;
    waited: boolean;
    leave: AbortController;
    group: number | undefined;
    answer?: { at: number; status: number; page?: number; refusal?: string };
    failed?: unknown;
  }

  const found = (page: number): engine.SearchResult => ({
    ok: true,
    cards: [],
    coverage: { status: "no-shops", countedShops: 0, shopsWithArrivals: 0 },
    leftOut: 0,
    page,
    pageSize: 1,
    total: 0,
    warnings: [],
  });

  // Groups in which more than one player got the cards.
  let shared = 0;

  async function play(events: readonly (typeof EVENTS)[number][]) {
    const running: Lookup[] = [];
    let asked = 0;
    let groups = 0;
    let refilled = false;
    let lostOne: Lookup | undefined;
    let arriving = false;
    const waitingGroup = new Map<string, number>();
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation((_, { text }, ms, usePostgres) => {
      const { promise, resolve, reject } = deferred<engine.SearchResult | "full">();
      asked++;
      // A lookup that lost its connection reads once more in the same place.
      const before = lostOne?.text === text && !lostOne.retried ? lostOne : undefined;
      lostOne = undefined;
      const lookup: Lookup = {
        text,
        asked,
        until: loop.now + ms,
        postgres: before?.postgres ?? false,
        retried: before !== undefined,
        usePostgres: usePostgres!,
        end(result) {
          running.splice(running.indexOf(lookup), 1);
          if (result instanceof Error) reject(result);
          else resolve(result);
        },
      };
      // One who finds a free place searches alone, though others may wait with that text.
      if (!before && !arriving) waitingGroup.delete(text);
      running.push(lookup);
      loop.arrive(lookup.until, () => {
        if (running.includes(lookup)) {
          lookup.end({ ok: false, refusal: "timed-out", message: "", warnings: [] });
        }
      });
      return promise as Promise<engine.SearchResult>;
    });
    const askPostgres = (lookup: Lookup | undefined) => {
      if (!lookup) return;
      if (lookup.usePostgres() === "full") {
        refilled = true;
        lookup.end("full");
      } else lookup.postgres = true;
    };
    const lost = Object.assign(new Error("lost"), { code: "ECONNRESET" });
    const players: Player[] = [];
    const arrive = async (text: string) => {
      const before = line.waiting.size;
      const player: Player = {
        text,
        arrived: loop.now,
        waited: false,
        leave: new AbortController(),
        group: undefined,
      };
      players.push(player);
      const request = new Request(`http://127.0.0.1/api/search?q=${text}`, {
        signal: player.leave.signal,
      });
      arriving = true;
      const answer = answerSearch(db, request);
      arriving = false;
      void answer.then(
        async ({ response }) => {
          const body = (await response.json()) as { page?: number; refusal?: string };
          player.answer = { at: loop.now, status: response.status, ...body };
        },
        (error: unknown) => (player.failed = error),
      );
      if (line.waiting.size > before) {
        player.waited = true;
        if (!waitingGroup.has(text)) waitingGroup.set(text, ++groups);
        player.group = waitingGroup.get(text);
      }
      await rest();
    };

    for (let k = 0; k < places; k++) await arrive(`held${k}`);
    askPostgres(running[0]);
    await arrive("bolt");
    await arrive("ring");
    if (line.waiting.size !== 2) throw new Error("starts with nobody waiting");
    let active = line.active;
    for (const event of events) {
      if (event === "bolt" || event === "ring") await arrive(event);
      else if (event === "postgres") askPostgres(running.find(({ postgres }) => !postgres));
      else if (event === "found") {
        const next = running.find(({ text }) => !text.startsWith("held")) ?? running[0];
        next?.end(found(next.asked));
      } else if (event === "lost") {
        lostOne = running[0];
        lostOne?.end(lost);
      } else if (event === "leave") {
        players.find((player) => player.waited && !settled(player))?.leave.abort();
      } else if (event === "wait") await loop.pass(loop.now + 2_000);
      else {
        loop.now += 4_100;
        continue;
      }
      await rest();
      lostOne = undefined;
      const label = `after ${event} in ${events.join(", ")}`;
      const onPostgres = running.filter(({ postgres }) => postgres).length;
      if (line.active !== running.length) {
        throw new Error(`counts ${line.active} of ${running.length} lookups ${label}`);
      }
      if (slots.postgres !== onPostgres) {
        throw new Error(`counts ${slots.postgres} of ${onPostgres} on Postgres ${label}`);
      }
      const limit = onPostgres > 0 ? places : 24;
      if (line.active > Math.max(active, limit)) {
        throw new Error(`lets ${line.active} in ${label}`);
      }
      active = line.active;
      // Once a group's lookup starts, none of its players still holds a place in the line.
      const inLine = players.filter(
        (player) =>
          !settled(player) &&
          player.group !== undefined &&
          player.group === waitingGroup.get(player.text),
      ).length;
      if (line.waiting.size !== inLine && !refilled) {
        throw new Error(`${line.waiting.size} wait, not ${inLine}, ${label}`);
      }
      if (onPostgres > places) throw new Error(`${onPostgres} on Postgres ${label}`);
      if (line.waiting.size > 0 && line.active < limit) {
        throw new Error(`waits beside a free place ${label}`);
      }
    }
    await loop.pass(loop.now + 20_000);
    const label = events.join(", ");
    const stalled = 4_100 * events.filter((event) => event === "stall").length;
    if (line.active || slots.postgres || line.waiting.size) throw new Error(`not empty: ${label}`);
    const byGroup = new Map<number, number[]>();
    for (const player of players) {
      if (!settled(player)) throw new Error(`never answers: ${label}`);
      const { answer, arrived, group, leave, failed } = player;
      if (failed && failed !== lost) throw failed;
      if (!answer) continue;
      const took = answer.at - arrived;
      if (took > engine.TIME_LIMIT_MS + stalled) throw new Error(`answers late: ${label}`);
      if (answer.refusal === "busy" && !leave.signal.aborted && took < 4_000) {
        throw new Error(`refuses a player after ${took} ms: ${label}`);
      }
      if (group !== undefined && answer.page) {
        byGroup.set(group, [...(byGroup.get(group) ?? []), answer.page]);
      }
    }
    // A lookup that finds Postgres full sends its players back to the line on their own.
    if (refilled) return;
    for (const pages of byGroup.values()) {
      const reads = new Set(pages).size;
      if (reads > 1) throw new Error(`answers one group from ${reads} reads: ${label}`);
      if (pages.length > 1) shared++;
    }
  }

  const settled = ({ answer, failed }: Player) => Boolean(answer ?? failed);

  it("counts every lookup once and answers a waiting group from one", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
    const length = full ? 6 : 3;
    expect(await everySequence(EVENTS, length, play)).toBe(8 ** length);
    expect(shared).toBeGreaterThan(0);
  }, 600_000);
});

describe("players typing the same text", () => {
  const LIMIT = 200;
  const dialect = new PgDialect();

  interface Situation {
    arrivals: { at: number; text: string }[];
    held: number;
    reading: Record<string, number>;
    lost: boolean;
  }

  // Postgres with one connection, busy for `held` ms, whose reads take as long as said and
  // stop at their statement_timeout.
  function postgres({ held, reading, lost }: Situation) {
    const after = (ms: number) =>
      new Promise<void>((resolve) => loop.arrive(loop.now + ms, resolve));
    const reads: { text: string; began: number; ended?: number }[] = [];
    let losing = lost;
    const transaction = async (work: (tx: unknown) => Promise<unknown>) => {
      let timeout = Infinity;
      return work({
        execute: async (query: SQL) => {
          timeout = dialect.sqlToQuery(query).params.find((param) => typeof param === "number")!;
          return [];
        },
        select: () => ({
          from: (query: SQL) => ({ prepare: () => ({ execute: () => suggest(query) }) }),
        }),
      });
      async function suggest(query: SQL) {
        const { params } = dialect.sqlToQuery(query);
        const text = params.some((param) => String(param).includes("bolt")) ? "bolt" : "ring";
        const read: (typeof reads)[number] = { text, began: loop.now };
        reads.push(read);
        if (losing) {
          losing = false;
          await after(1);
          throw Object.assign(new Error("lost"), { code: "57P01" });
        }
        await after(Math.min(reading[text]!, timeout));
        if (reading[text]! > timeout) throw Object.assign(new Error("slow"), { code: "57014" });
        read.ended = loop.now;
        return [];
      }
    };
    const db = { $client: { options: { max: 1 } }, transaction } as unknown as Db;
    if (held > 0) {
      void readsBefore(db, loop.now + 10_000)(() => after(held));
    }
    return { db, reads };
  }

  // Situations where players shared a read that ended in time.
  let shared = 0;

  async function play(situation: Situation) {
    const label = JSON.stringify(situation);
    const { db, reads } = postgres(situation);
    const start = loop.now;
    const players = situation.arrivals.map(({ at, text }) => ({
      text,
      at: start + at,
      joined: false,
      failed: undefined as unknown,
      answer: undefined as { at: number; late: boolean; caching: string | null } | undefined,
    }));
    for (const player of players) {
      loop.arrive(player.at, () => {
        player.joined = !reads.some(({ text }) => text === player.text);
        const request = new Request(`http://127.0.0.1/api/suggest?q=${player.text}`);
        void answerSuggest(db, request).then(
          ({ response, late }) => {
            player.answer = { at: loop.now, late, caching: response.headers.get("Cache-Control") };
          },
          (error: unknown) => (player.failed = error),
        );
      });
    }
    await loop.pass(start + 2_000);
    for (const { text, at, answer, failed } of players) {
      // A connection lost at the deadline leaves no time to read again.
      if (failed && lostConnection(failed)) continue;
      if (!answer) throw new Error(`never answers: ${label}`, { cause: failed });
      if (answer.at > at + LIMIT) throw new Error(`answers ${answer.at - at} ms on: ${label}`);
      // The third player's own retry may join the second's, which ends sooner.
      const ahead = players.filter((other) => other.text === text && other.at <= at).length - 1;
      if (answer.late && answer.at < at + LIMIT && ahead < 2) {
        throw new Error(`gives up early: ${label}`);
      }
      const kept = answer.caching !== "no-store";
      if (kept === answer.late) throw new Error(`caches a late answer: ${label}`);
      const own = reads.some(
        (read) => read.text === text && read.began >= at && read.ended! <= answer.at,
      );
      if (kept && !own) throw new Error(`answers from no read begun since: ${label}`);
    }
    for (const text of ["bolt", "ring"]) {
      const sharing = players.filter((player) => player.text === text && player.joined);
      if (situation.lost || sharing.some(({ answer }) => answer!.late)) continue;
      const until = Math.max(...sharing.map(({ answer }) => answer!.at));
      const began = reads.filter((read) => read.text === text && read.began < until);
      const others = players.filter((player) => player.text === text && !player.joined);
      if (sharing.length > 1) shared++;
      if (sharing.length > 0 && began.length > 1 + others.length) {
        throw new Error(`reads ${text} ${began.length} times: ${label}`);
      }
    }
  }

  it("share a read only until it begins, and a list cut short is never cached", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const later = full ? [0, 1, 40, 100, 150, 199, 200, 201, 260] : [0, 40, 150];
    const times = full ? [1, 60, 130, 199, 200, 201] : [60, 250];
    let played = 0;
    for (const second of later) {
      for (const third of later) {
        for (const texts of [
          ["bolt", "bolt", "bolt"],
          ["bolt", "ring", "bolt"],
          ...(full ? [["bolt", "bolt", "ring"]] : []),
        ]) {
          for (const held of full ? [0, 70, 120, 199, 250] : [0, 70, 199]) {
            for (const bolt of times) {
              for (const ring of texts.includes("ring") ? times : [5]) {
                for (const lost of [false, true]) {
                  const arrivals = [0, second, third].map((at, k) => ({ at, text: texts[k]! }));
                  await play({ arrivals, held, reading: { bolt, ring }, lost });
                  played++;
                }
              }
            }
          }
        }
      }
    }
    expect(played).toBe(full ? 63_180 : 324);
    expect(shared).toBeGreaterThan(0);
  }, 600_000);
});

describe("the health answer", () => {
  const BEHAVIOURS = {
    ok: async (name: string): Promise<HealthEntry[]> => [{ name, status: "ok" }],
    stale: async (name: string): Promise<HealthEntry[]> => [{ name, status: "stale" }],
    unused: async (name: string): Promise<HealthEntry[]> => [{ name, status: "unused" }],
    rejects: () => Promise.reject(new Error("refused")),
    throws: () => {
      throw new Error("unset");
    },
    "never ends": () => new Promise<HealthEntry[]>(() => {}),
    "is just in time": async (name: string) => {
      await new Promise<void>((resolve) => loop.arrive(loop.now + 1_999, resolve));
      return [{ name, status: "ok" }] as HealthEntry[];
    },
    "is late": async (name: string) => {
      await new Promise<void>((resolve) => loop.arrive(loop.now + 2_001, resolve));
      return [{ name, status: "ok" }] as HealthEntry[];
    },
  };
  type Does = keyof typeof BEHAVIOURS;
  const every = Object.keys(BEHAVIOURS) as Does[];
  const works = (does: Does) => does === "ok" || does === "is just in time";

  it("comes within its limit for every way the checks can go, and names the path", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
    let played = 0;
    const fallbacks = full ? ["postgres", "off", "of"] : ["postgres", "off"];
    for (const fallback of fallbacks) {
      vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
      for (const postgres of every) {
        for (const daemon of every) {
          for (const standby of every) {
            const does = { postgres, daemon, standby };
            let runs = 0;
            const health = createHealth({
              checks: Object.entries(does).map(([name, way]) => ({
                name,
                unusedWhenPostgresDown: false,
                run: () => {
                  runs++;
                  return BEHAVIOURS[way](name);
                },
              })),
            });
            const label = JSON.stringify({ fallback, ...does });
            const start = loop.now;
            const answered = await loop.settle(health());
            if (!answered.value) throw new Error(`gives no answer: ${label}`);
            if (answered.at > start + HEALTH_LIMIT_MS) throw new Error(`comes late: ${label}`);
            const readers = [daemon, standby];
            const postgresDown = !works(postgres) && postgres !== "stale" && postgres !== "unused";
            const path = postgresDown
              ? "unavailable"
              : readers.some(works)
                ? "daemon"
                : readers.every((way) => way === "unused") || fallback === "postgres"
                  ? "postgres"
                  : "unavailable";
            expect(answered.value.report.searches, label).toBe(path);
            await loop.pass(start + 4_999);
            await loop.settle(health());
            expect(runs, label).toBe(3);
            await loop.pass(start + 5_000);
            await loop.settle(health());
            expect(runs, label).toBe(6);
            played++;
          }
        }
      }
    }
    expect(played).toBe(fallbacks.length * 8 ** 3);
  });
});
