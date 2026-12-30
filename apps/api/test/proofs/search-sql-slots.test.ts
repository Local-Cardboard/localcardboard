// The places searches hold and the players who wait for one, on random schedules of
// arrivals, slow and failing searches and players who leave: the real answerSearch
// (src/db/search/search-endpoint.ts) and RequestLine, with a made-up search behind them.
// tools/proofs/verify-invariants/tla/SearchSlots.tla proves the same for every order of
// events of a few players. LCB_PROPERTY_SCALE tries that many times more schedules.

import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as engine from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { runs } from "../properties/runs";

const DAEMON_SLOTS = 24;
const POSTGRES_SLOTS = 4;
const SLOTS_PER_VISITOR = 6;
const LONGEST_WAIT_MS = 4_000;
const TIME_LIMIT_MS = 5_000;
// A timer of the page's own time limit may fire this long after it.
const TICK_MS = 2;
const SEARCHES = 12;

interface Visit {
  after: number;
  search: number;
  leavesAfter: number | undefined;
}
interface Work {
  ms: number;
  silentMs: number | undefined;
  losesConnection: boolean;
}

const visit = fc.record({
  after: fc.constantFrom(0, 0, 0, 0, 1, 40, 300),
  // Half of them ask for one of two searches, so that many wait for the same one.
  search: fc.oneof(fc.nat({ max: 1 }), fc.nat({ max: SEARCHES - 1 })),
  leavesAfter: fc.option(fc.constantFrom(0, 1, 40, 700, 4_500), { nil: undefined, freq: 8 }),
});
const work = fc.record({
  ms: fc.constantFrom(0, 1, 40, 300, 1_500, 9_000),
  // How long the daemon stays silent before the search goes to Postgres, if it does.
  silentMs: fc.option(fc.constantFrom(0, 1, 40), { nil: undefined, freq: 4 }),
  losesConnection: fc.boolean(),
});

// Schedules random ones seldom hold: who asks for which search, how long after the last, and
// each search's work. A search not listed ends at once.
const schedule = (asks: [after: number, search: number][], works: Record<number, Partial<Work>>) =>
  [
    asks.map(([after, search]) => ({ after, search, leavesAfter: undefined })),
    Array.from({ length: SEARCHES }, (_, search) => ({
      ...{ ms: 0, silentMs: undefined, losesConnection: false },
      ...works[search],
    })),
  ] satisfies [Visit[], Work[]];
const together = (...searches: number[]) => searches.map((search): [number, number] => [0, search]);
const RARE = [
  // The end of the search on Postgres lets several in at once. Two of them wait for the same
  // search, so one shares the other's read and gives its place back.
  schedule(together(5, 4, 0, 0, 0, 1, 1), { 0: { ms: 9_000 }, 4: { silentMs: 0 }, 5: { ms: 40 } }),
  // More searches turn to Postgres at once than may.
  schedule(
    together(0, 1, 2, 3, 4),
    Object.fromEntries([0, 1, 2, 3, 4].map((search) => [search, { ms: 300, silentMs: 40 }])),
  ),
  // Two players wait for one search that takes too long, and one came earlier.
  schedule([...together(2, 3, 4, 5, 1), [300, 1]], {
    ...{ 1: { ms: 9_000 }, 2: { ms: 1_500, silentMs: 0 } },
    ...{ 3: { ms: 1_500 }, 4: { ms: 1_500 }, 5: { ms: 1_500 } },
  }),
];

interface Held {
  line: { active: number; waiting: Set<unknown> };
  postgres: number;
  visitors: Map<string, { line: Held["line"]; onPostgres: boolean }>;
  waitingForTurn: number;
}
const held = () =>
  (globalThis as unknown as Record<symbol, Held>)[Symbol.for("localcardboard.searchRequests")]!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  vi.stubEnv("LCB_SEARCH_SOCKET", "@main");
  vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", "@standby");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const VISITORS = 4;
it.each([
  ["", "counting nobody"],
  ["cloudflare-tunnel", "with a share for each visitor"],
])(
  "answers every player in time, and gets back every place a search held (%j, %s)",
  async (source) => {
    vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", source);
    await fc.assert(
      fc.asyncProperty(
        fc.array(visit, { minLength: 10, maxLength: 60 }),
        fc.array(work, { minLength: SEARCHES, maxLength: SEARCHES }),
        async (visits: Visit[], works: Work[]) => {
          // A schedule that failed may have left places held.
          vi.clearAllTimers();
          held().line.active = 0;
          held().line.waiting.clear();
          held().postgres = 0;
          held().visitors.clear();
          held().waitingForTurn = 0;
          const running = new Set<{ postgres: boolean; again: boolean }>();
          const dropped = new Set<number>();
          vi.spyOn(engine, "searchWithTimeLimit").mockImplementation((async (
            _db: unknown,
            { text }: { text: string },
            limitMs: number,
            beforePostgres: () => "full" | undefined,
          ) => {
            const start = performance.now();
            const search = Number(text);
            const { ms, silentMs, losesConnection } = works[search]!;
            const place = { postgres: false, again: dropped.has(search) };
            running.add(place);
            try {
              if (silentMs !== undefined) {
                if (silentMs > 0) await pause(silentMs);
                const refused = beforePostgres();
                if (refused) return refused;
                place.postgres = true;
              }
              if (losesConnection && !dropped.has(search)) {
                dropped.add(search);
                await pause(Math.min(ms, 40));
                throw Object.assign(new Error("lost"), { code: "ECONNRESET" });
              }
              const left = limitMs - (performance.now() - start);
              await pause(Math.min(ms, left));
              if (ms >= left) {
                return { ok: false, refusal: "timed-out", message: "", warnings: [] };
              }
              return { ok: true, cards: [], total: search, pageSize: 1, warnings: [] };
            } finally {
              running.delete(place);
            }
          }) as unknown as typeof engine.searchWithTimeLimit);

          const checkPlaces = () => {
            const { line, postgres } = held();
            expect(line.active).toBe(running.size);
            const onPostgres = [...running].filter((place) => place.postgres).length;
            // A read tried again after a lost connection keeps its place on Postgres.
            const mayBe = [...running].filter((place) => place.postgres || place.again).length;
            expect(postgres).toBeGreaterThanOrEqual(onPostgres);
            expect(postgres).toBeLessThanOrEqual(mayBe);
            expect(postgres).toBeLessThanOrEqual(POSTGRES_SLOTS);
            expect(line.active).toBeLessThanOrEqual(DAEMON_SLOTS);
            if (line.waiting.size > 0) {
              const most = postgres > 0 ? POSTGRES_SLOTS : DAEMON_SLOTS;
              expect(line.active).toBeGreaterThanOrEqual(most);
            }
            const visitors = [...held().visitors.values()];
            // One who waits, or whose search is on Postgres, always has a search that will end.
            for (const { line, onPostgres } of visitors) {
              expect(line.active).toBeGreaterThanOrEqual(1);
              expect(line.active).toBeLessThanOrEqual(SLOTS_PER_VISITOR);
              if (onPostgres) expect(postgres).toBeGreaterThanOrEqual(1);
            }
            if (source) {
              expect(visitors.filter(({ onPostgres }) => onPostgres)).toHaveLength(postgres);
            } else expect(visitors).toEqual([]);
            const waiting = visitors.reduce((sum, { line }) => sum + line.waiting.size, 0);
            expect(held().waitingForTurn).toBe(waiting);
          };
          const database = {} as Parameters<typeof answerSearch>[0];
          const answers = visits.map(async ({ search, leavesAfter }, i) => {
            await pause(visits.slice(0, i + 1).reduce((sum, { after }) => sum + after, 0));
            const start = performance.now();
            const leaving = new AbortController();
            if (leavesAfter !== undefined) setTimeout(() => leaving.abort(), leavesAfter);
            const url = `https://test.invalid/api/search?q=${search}`;
            const headers = { "CF-Connecting-IP": `192.0.2.${i % VISITORS}` };
            const request = new Request(url, { headers, signal: leaving.signal });
            const answer = await answerSearch(database, request, TIME_LIMIT_MS).catch((error) => {
              // A lost connection isn't tried again for players who all left.
              if (!leaving.signal.aborted) throw error;
            });
            if (!answer) return;
            const { response } = answer;
            const took = performance.now() - start;
            const body = (await response.json()) as {
              ok: boolean;
              total?: number;
              refusal?: string;
            };
            expect(took).toBeLessThanOrEqual(TIME_LIMIT_MS + TICK_MS);
            // Nobody is given another search's answer, or turned away before their time is up
            // because someone else left.
            if (body.ok) {
              expect(body.total).toBe(search);
              return;
            }
            if (body.refusal === "left") {
              expect(response.status).toBe(499);
              expect(leaving.signal.aborted).toBe(true);
              return;
            }
            expect(["busy", "too-slow"]).toContain(body.refusal);
            if (leavesAfter !== undefined) return;
            const allowed = body.refusal === "busy" ? LONGEST_WAIT_MS : TIME_LIMIT_MS;
            expect(took).toBeGreaterThanOrEqual(allowed);
          });
          const everyone = Promise.all(answers);
          // Watched as it goes, so a failed check below isn't an unhandled rejection too.
          everyone.catch(() => {});
          const total = visits.reduce((sum, { after }) => sum + after, 0) + 2 * TIME_LIMIT_MS;
          for (let ms = 0; ms <= total; ms += ms < 50 ? 1 : 150) {
            await vi.advanceTimersByTimeAsync(ms < 50 ? 1 : 150);
            checkPlaces();
          }
          await everyone;
          expect(held().line.active).toBe(0);
          expect(held().postgres).toBe(0);
          expect(held().line.waiting.size).toBe(0);
          expect(held().visitors.size).toBe(0);
          expect(held().waitingForTurn).toBe(0);
        },
      ),
      { ...runs(40), examples: RARE },
    );
  },
  600_000,
);
