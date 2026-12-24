import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import { openTestDatabase, type TestDatabase } from "../db";
import { DECK_ID, startMoxfieldStandIn, type MoxfieldStandIn } from "../moxfield-stand-in";
import { TIME_TO_SHRINK } from "./deck-clock";
import { runs } from "./runs";

vi.setConfig({ testTimeout: TIME_TO_SHRINK });

const SHORTEST_PAUSE = 900;
const DECK_CONNECTIONS = 2;
// The same deck, sent as four different links. None shares another's answer.
const SAME_DECK = [
  `https://moxfield.com/decks/${DECK_ID}`,
  `https://www.moxfield.com/decks/${DECK_ID}`,
  `moxfield.com/decks/${DECK_ID}/`,
  DECK_ID,
];
const OTHER_DECKS = ["testDeckOther00001", "testDeckOther00002", "testDeckOther00003"];

// The three ways HTTP writes a date (RFC 9110, section 5.6.7).
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const HTTP_DATES = [
  (at: Date) => at.toUTCString(),
  (at: Date) => {
    const [, day, month, year, time] = at.toUTCString().split(" ");
    return `${WEEKDAYS[at.getUTCDay()]}, ${day}-${month}-${year!.slice(2)} ${time} GMT`;
  },
  (at: Date) => {
    const [weekday, day, month, year, time] = at.toUTCString().split(/,? /);
    return `${weekday} ${month} ${day!.replace(/^0/, " ")} ${time} ${year}`;
  },
];

let database: TestDatabase;
let standIn: MoxfieldStandIn;

beforeAll(async () => {
  database = await openTestDatabase();
  standIn = await startMoxfieldStandIn();
});
beforeEach(() => {
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
});
afterEach(async () => {
  anotherProcess();
  vi.unstubAllEnvs();
  await database.rows(sql`TRUNCATE moxfield_pace`);
});
afterAll(async () => {
  await standIn.close();
  await database.close();
});

function anotherProcess() {
  resetDeckSubmissions();
  resetMoxfieldGate();
}

async function post(body: object, deck: Db = database.db) {
  const request = new Request("http://127.0.0.1/api/deck", {
    method: "POST",
    body: JSON.stringify(body),
  });
  const pools = { deck, moxfield: database.db, claims: database.db };
  const { response } = await answerDeck((pool) => pools[pool], request, {
    endpoint: standIn.endpoint,
  });
  const { refusal, retryAfterSeconds } = (await response.json()) as Record<string, unknown>;
  const retryAfter = response.headers.get("Retry-After");
  return { status: response.status, refusal, retryAfterSeconds, retryAfter };
}

describe("a pause Moxfield asks for", () => {
  it("is told to everyone it refuses, the first included, with how long it lasts", async () => {
    // What Retry-After says, and the seconds it means.
    const seconds = fc.constantFrom(0, 1, 30, 899, 900, 901, 1_200, 86_400);
    const dated = (form: (at: Date) => string, s: number) => ({
      header: () => form(new Date(Date.now() + s * 1_000)),
      means: s,
    });
    const eachForm = HTTP_DATES.map((form): [429, ReturnType<typeof dated>, 1, []] => {
      return [429, dated(form, 86_400), 1, []];
    });
    const retryAfter = fc.oneof(
      seconds.map((s) => ({ header: () => String(s), means: s })),
      fc.tuple(fc.constantFrom(...HTTP_DATES), seconds).map((date) => dated(...date)),
      fc
        .constantFrom(undefined, "", "soon", "-5", "1.5", "3600.5", "1e3", "Dec 2060")
        .map((junk) => ({ header: () => junk, means: 0 })),
      // Nine digits of seconds is the longest pause read.
      fc.constantFrom("999999999", "Fri, 31 Dec 9999 23:59:59 GMT").map((longest) => ({
        header: () => longest,
        means: 999_999_999,
      })),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(429, 403),
        retryAfter,
        fc.integer({ min: 1, max: 4 }),
        fc.array(
          fc.record({
            link: fc.constantFrom(...SAME_DECK, ...OTHER_DECKS),
            elsewhere: fc.boolean(),
          }),
          { maxLength: 4 },
        ),
        async (status, { header, means }, together, later) => {
          anotherProcess();
          await database.rows(sql`DELETE FROM moxfield_pace`);
          standIn.asked.length = 0;
          const started = performance.now();
          const said = header();
          standIn.answer(status, {}, said === undefined ? {} : { "Retry-After": said });
          // Only a 429 says how long. A shorter wait than ours never shortens it.
          const pause = Math.max(SHORTEST_PAUSE, status === 429 ? means : 0);

          const first = await Promise.all(
            SAME_DECK.slice(0, together).map((link) => post({ link })),
          );
          const next: typeof first = [];
          for (const { link, elsewhere } of later) {
            if (elsewhere) anotherProcess();
            next.push(await post({ link }));
          }
          for (const { status, refusal, retryAfterSeconds, retryAfter } of [...first, ...next]) {
            expect({ status, refusal }).toEqual({ status: 503, refusal: "paused" });
            expect(retryAfter).toBe(String(retryAfterSeconds));
            // An HTTP date drops its milliseconds, and the case itself takes some.
            const tookSeconds = (performance.now() - started) / 1_000;
            expect(Number(retryAfter)).toBeGreaterThanOrEqual(pause - 2 - tookSeconds);
            expect(Number(retryAfter)).toBeLessThanOrEqual(pause);
          }
          expect(standIn.asked).toHaveLength(1);
        },
      ),
      { ...runs(25), examples: eachForm },
    );
  });

  it("is recorded for other processes, however many deck reads are stuck", async () => {
    // Four stuck reads would fill the line, so the link couldn't come this far.
    for (const stuck of [0, 1, 2, 3]) {
      for (const status of [429, 403]) {
        anotherProcess();
        await database.rows(sql`DELETE FROM moxfield_pace`);
        standIn.answer(status, {});
        let letGo = () => {};
        const freed = new Promise<void>((resolve) => (letGo = resolve));
        const { db, taken } = deckPool(freed);
        const reads = Array.from({ length: stuck }, (_, n) => post({ list: `${n + 1} Shock` }, db));
        await vi.waitFor(() => expect(taken()).toBe(Math.min(stuck, DECK_CONNECTIONS)));
        const link = post({ link: SAME_DECK[0] }, db);
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise((resolve) => {
          // Long past what a busy machine takes. Reads that hold the answer up never end by then.
          timer = setTimeout(resolve, 10_000, "held up by deck reads");
        });
        try {
          expect(await Promise.race([link, late])).toMatchObject({ refusal: "paused" });
          const paused = sql`SELECT blocked_until > clock_timestamp() AS paused FROM moxfield_pace`;
          await vi.waitFor(async () =>
            expect(await database.rows(paused)).toEqual([{ paused: true }]),
          );
        } finally {
          clearTimeout(timer);
          letGo();
          await Promise.all([link, ...reads]);
        }
      }
    }
  });
});

/** The deck checks' own connections. Each read keeps one until `freed`. */
function deckPool(freed: Promise<void>) {
  let taken = 0;
  const waiting: (() => void)[] = [];
  const db = {
    $client: { options: { max: DECK_CONNECTIONS } },
    async transaction(...work: Parameters<Db["transaction"]>) {
      if (taken < DECK_CONNECTIONS) taken++;
      else await new Promise<void>((resolve) => waiting.push(resolve));
      try {
        await freed;
        return await database.db.transaction(...work);
      } finally {
        const next = waiting.shift();
        if (next) next();
        else taken--;
      }
    },
    update: (...table: Parameters<Db["update"]>) => database.db.update(...table),
  } as unknown as Db;
  return { db, taken: () => taken };
}
