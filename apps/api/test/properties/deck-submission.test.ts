import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { keptDeckSubmissions, resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetSubmissionSweep } from "@/lib/deck/submission-claims";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import { openTestDatabase, type TestDatabase } from "../db";
import {
  answerRead,
  now,
  query,
  runClock,
  settled,
  sleep,
  startMoxfieldOnClock,
  statementsOf,
  stopClock,
  TIME_TO_SHRINK,
  type MoxfieldOnClock,
  type Takes,
} from "./deck-clock";
import { runs } from "./runs";

const CLAIM_LIMIT = 1_000;
const WINDOW = 2_000;
const MOST_KEPT = 64;
const LIST = JSON.stringify({ list: "2 Shock" });
const linkTo = (deck: number) =>
  JSON.stringify({ link: `https://moxfield.com/decks/testDeck000000000000${deck}` });
const ids = Array.from({ length: 4 }, (_, n) => `00000000-0000-4000-8000-00000000000${n}`);

let database: TestDatabase;
let moxfield: MoxfieldOnClock;

beforeAll(async () => {
  database = await openTestDatabase();
  moxfield = await startMoxfieldOnClock();
});
beforeEach(() => {
  stopClock();
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
  // Each claim Postgres doesn't confirm is logged.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  anotherProcess();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await database.rows(sql`TRUNCATE deck_submission`);
});
afterAll(async () => {
  await moxfield.close();
  await database.close();
});

/** Forgets what this process holds, as a restart or a second process would. */
function anotherProcess() {
  resetDeckSubmissions();
  resetMoxfieldGate();
  resetSubmissionSweep();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("localcardboard.deckRequests")];
}

interface Copy {
  // Since the copy before it.
  after: number;
  body?: string;
  id?: number;
  recovery?: boolean;
  leavesAfter?: number;
  // How its check ends, if this copy starts one.
  takes?: Takes;
  elsewhere?: boolean;
  hoursLater?: number;
}

// How Postgres answers a claim. A lost one is saved, but its answer never comes.
interface Claiming {
  takes: number;
  ends: "saved" | "fails" | "hangs" | "lost";
}

interface Sending {
  claims?: Claiming[];
  moxfieldTakes?: number;
  repeatWindowMs?: number;
  maxReplyBytes?: number;
}

type Event =
  | { kind: "arrives"; copy: number; at: number }
  | { kind: "starts"; copy: number; at: number }
  | { kind: "ends"; copy: number; at: number }
  | { kind: "confirmed"; id: string; claimed: boolean; at: number }
  // A copy asks for an ID that another copy here holds.
  | { kind: "claimed twice"; id: string; at: number }
  | { kind: "asks Moxfield"; deck: string; at: number }
  | { kind: "answered"; copy: number; at: number; status: number; refusal?: string; body: string };

/** Sends each copy at its moment and returns what happened, in order. */
async function send(
  copies: Copy[],
  { claims = [], moxfieldTakes = 0, ...limits }: Sending = {},
): Promise<Event[]> {
  const events: Event[] = [];
  const planned = [...claims];
  const holding = new Set<string>();
  // Claims share one connection, as they do in production.
  const claimsDb = {
    $client: { options: { max: 1 } },
    async transaction(run: Parameters<Db["transaction"]>[0]) {
      const [settings, change] = await statementsOf(run);
      const id = String(change!.params[0]);
      const saved = () => query(database.db.transaction(run));
      if (!change!.text.startsWith("INSERT")) {
        holding.delete(id);
        return saved();
      }
      if (holding.has(id)) events.push({ kind: "claimed twice", id, at: now() });
      const { takes, ends } = planned.shift() ?? { takes: 0, ends: "saved" };
      const limitMs = Number(settings!.params[0]);
      if (ends === "hangs" || takes >= limitMs) {
        await sleep(limitMs + (ends === "hangs" ? 300 : 0));
        throw Object.assign(new Error("canceling statement"), { code: "57014" });
      }
      await sleep(takes);
      if (ends === "fails") throw Object.assign(new Error("closed"), { code: "CONNECTION_CLOSED" });
      const rows = await saved();
      if (ends === "lost") {
        await sleep(CLAIM_LIMIT);
        throw Object.assign(new Error("closed"), { code: "CONNECTION_CLOSED" });
      }
      const claimed = (rows as unknown[]).length > 0;
      if (claimed) holding.add(id);
      events.push({ kind: "confirmed", id, claimed, at: now() });
      return rows;
    },
  } as unknown as Db;

  moxfield.takes = moxfieldTakes;
  moxfield.onAsked = (deck) => void events.push({ kind: "asks Moxfield", deck, at: now() });

  const post = async (sent: Copy, copy: number) => {
    const { body = LIST, id, recovery = false, leavesAfter, takes = 0 } = sent;
    const deck = {
      async transaction(read: Parameters<Db["transaction"]>[0]) {
        events.push({ kind: "starts", copy, at: now() });
        try {
          return await answerRead(read, takes);
        } finally {
          events.push({ kind: "ends", copy, at: now() });
        }
      },
    } as unknown as Db;
    const leaves = new AbortController();
    if (leavesAfter !== undefined) setTimeout(() => leaves.abort(), leavesAfter);
    const headers = {
      ...(id !== undefined && { "Deck-Submission-ID": ids[id]! }),
      ...(recovery && { "Deck-Submission-Attempt": "recovery" }),
    };
    const request = new Request("http://127.0.0.1/api/deck", {
      method: "POST",
      body,
      headers,
      signal: leaves.signal,
    });
    events.push({ kind: "arrives", copy, at: now() });
    try {
      const pools = { deck, claims: claimsDb, moxfield: moxfield.db };
      const { response } = await answerDeck((pool) => pools[pool], request, {
        endpoint: moxfield.endpoint,
        ...limits,
      });
      const text = await response.text();
      const { refusal } = JSON.parse(text) as { refusal?: string };
      const { status } = response;
      events.push({ kind: "answered", copy, at: now(), status, refusal, body: text });
    } catch {
      events.push({ kind: "answered", copy, at: now(), status: 500, body: "" });
    }
  };

  let end = now();
  for (const [index, copy] of copies.entries()) {
    await runClock(now() + copy.after);
    if (copy.elsewhere) anotherProcess();
    if (copy.hoursLater) await letHoursPass(copy.hoursLater);
    void post(copy, index);
    await settled();
    end = now();
  }
  // Longer than any answer still to come, and shorter than the wait before a sweep.
  await runClock(end + 60_000);
  return events;
}

const letHoursPass = (hours: number) =>
  query(
    database.rows(
      sql`UPDATE deck_submission SET claimed_at = claimed_at - ${hours}::float8 * interval '1 hour',
        recovered_at = recovered_at - ${hours}::float8 * interval '1 hour'`,
    ),
  );

async function freshStart() {
  anotherProcess();
  await query(database.rows(sql`DELETE FROM deck_submission`));
}

const answers = (events: Event[]) => events.filter((event) => event.kind === "answered");
const starts = (events: Event[]) => events.filter((event) => event.kind === "starts");

const claimingOr = (...unsure: Claiming["ends"][]): fc.Arbitrary<Claiming> =>
  fc.record({
    takes: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 900 })),
    ends: fc.oneof(
      { weight: 4, arbitrary: fc.constant<Claiming["ends"]>("saved") },
      { weight: 3, arbitrary: fc.constantFrom(...unsure) },
    ),
  });
const claiming = claimingOr("fails", "hangs", "lost");
const soon = fc.oneof(
  { weight: 3, arbitrary: fc.constant(0) },
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 400 }) },
  { weight: 1, arbitrary: fc.constantFrom(1_000, WINDOW - 1, WINDOW, WINDOW + 1) },
);
const leaving = fc.option(fc.integer({ min: 0, max: 1_200 }), { nil: undefined, freq: 1 });

// One list sent under several IDs, by several copies of each.
interface Crowd {
  copies: Copy[];
  claims: Claiming[];
  // IDs another process recorded before.
  used: number[];
  // Four other checks run first and end after this long, so this list's check waits.
  held?: number;
}

const crowdOf = (
  leavesAfter: fc.Arbitrary<number | undefined>,
  idFreq: number,
  claim: fc.Arbitrary<Claiming>,
): fc.Arbitrary<Crowd> =>
  fc.record({
    copies: fc.array(
      fc.record({
        after: soon,
        id: fc.option(fc.nat(2), { nil: undefined, freq: idFreq }),
        recovery: fc.constantFrom(false, false, false, true),
        leavesAfter,
        takes: fc.constantFrom<Takes>(0, 100, 700, "hangs"),
      }),
      { minLength: 1, maxLength: 9, size: "max" },
    ),
    claims: fc.array(claim, { maxLength: 6, size: "max" }),
    used: fc.oneof(
      { weight: 1, arbitrary: fc.constant<number[]>([]) },
      { weight: 1, arbitrary: fc.subarray([0, 1, 2]) },
    ),
    held: fc.option(fc.integer({ min: 1, max: 199 }), { nil: undefined, freq: 1 }),
  });
const crowd = crowdOf(leaving, 5, claiming);
// Most leave while Postgres still records their ID. No claim hangs, as it would keep the
// one connection until the others can't give their IDs back.
const leavers = crowdOf(
  fc.option(fc.integer({ min: 0, max: 300 }), { nil: undefined, freq: 12 }),
  20,
  claimingOr("fails"),
);
const HELD = 4;
const UNANSWERED = new Set<string | undefined>(["unavailable", "aborted", "already-submitted"]);
const isHolder = (copy: number, { held }: Crowd) => held !== undefined && copy < HELD;

async function sendCrowd({ copies, claims, used, held }: Crowd) {
  await freshStart();
  for (const id of used) {
    await query(database.rows(sql`INSERT INTO deck_submission (id) VALUES (${ids[id]!})`));
  }
  const holders = Array.from({ length: held === undefined ? 0 : HELD }, (_, n) => ({
    after: 0,
    takes: held,
    body: JSON.stringify({ list: `${n + 1} Firebolt` }),
  }));
  const sent: Copy[] = [
    ...holders,
    ...copies.map((copy) => ({ ...copy, recovery: copy.id !== undefined && copy.recovery })),
  ];
  return { sent, events: await send(sent, { claims }) };
}

/** Each copy, when it arrived, when it left and what it was answered. */
function heard(sent: Copy[], events: Event[]) {
  return sent.map((copy, index) => {
    const arrived = events.find((event) => event.kind === "arrives" && event.copy === index)!.at;
    const answer = answers(events).find((event) => event.copy === index)!;
    return { ...copy, index, arrived, left: arrived + (copy.leavesAfter ?? Infinity), answer };
  });
}

describe("a deck submission ID", () => {
  it(
    "starts its check once in a day, and its recovery once more, wherever its copies arrive",
    async () => {
      const copy: fc.Arbitrary<Copy> = fc.record({
        after: soon,
        recovery: fc.boolean(),
        leavesAfter: leaving,
        takes: fc.constantFrom<Takes>(0, 100, 1_000, "fails", "hangs"),
        elsewhere: fc.boolean(),
      });
      await fc.assert(
        fc.asyncProperty(
          fc.array(copy, { minLength: 1, maxLength: 8, size: "max" }),
          fc.array(claiming, { maxLength: 8, size: "max" }),
          fc.boolean(),
          fc.option(fc.nat(7)),
          async (copies, claims, isLink, late) => {
            await freshStart();
            const body = isLink ? linkTo(1) : LIST;
            const sent = copies.map((copy, index) => ({
              ...copy,
              id: 0,
              body,
              // Copies up to just before the ID is a day old.
              ...(index === late && { hoursLater: 23.9 }),
            }));
            const events = await send(sent, { claims, moxfieldTakes: 150 });
            const started = starts(events).map(({ copy }) => Boolean(sent[copy]!.recovery));
            expect(started.filter((recovery) => !recovery).length).toBeLessThanOrEqual(1);
            expect(started.filter((recovery) => recovery).length).toBeLessThanOrEqual(
              isLink ? 0 : 1,
            );
            const reads = events.filter(({ kind }) => kind === "asks Moxfield");
            expect(reads.length).toBeLessThanOrEqual(isLink ? 1 : 0);
            // Nothing starts before Postgres says so.
            const firstWork = events.findIndex(
              ({ kind }) => kind === "starts" || kind === "asks Moxfield",
            );
            const firstClaim = events.findIndex(
              (event) => event.kind === "confirmed" && event.claimed,
            );
            if (firstWork >= 0) expect(firstClaim).toBeGreaterThanOrEqual(0);
            if (firstWork >= 0) expect(firstClaim).toBeLessThan(firstWork);
            // A day later the ID is free again.
            const again = [{ after: 0, id: 0, body, elsewhere: true, hoursLater: 24 }];
            expect(answers(await send(again))).toMatchObject([{ status: 200 }]);
          },
        ),
        runs(25),
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "gets a check it shares only once Postgres has recorded the ID",
    async () => {
      await fc.assert(
        fc.asyncProperty(crowd, async (crowd) => {
          const { sent, events } = await sendCrowd(crowd);
          const recorded = new Set<string>();
          const already = new Set<string>();
          for (const event of events) {
            if (event.kind === "confirmed") recorded.add(event.id);
            if (event.kind === "confirmed" && !event.claimed) already.add(event.id);
            if (event.kind !== "answered") continue;
            const { id } = sent[event.copy]!;
            if (id === undefined) continue;
            if (event.status === 200) expect(recorded).toContain(ids[id]);
            if (event.refusal === "already-submitted") expect(already).toContain(ids[id]);
          }
        }),
        {
          ...runs(30),
          examples: [
            [
              {
                copies: [
                  { after: 0, takes: 0 },
                  { after: 100, id: 1 },
                  { after: 100, id: 1 },
                ],
                claims: [{ takes: 0, ends: "hangs" }],
                used: [],
              },
            ],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "is refused for all its copies at once, with the first refusal",
    async () => {
      await fc.assert(
        fc.asyncProperty(crowd, async (crowd) => {
          const { sent, events } = await sendCrowd(crowd);
          const copies = heard(sent, events);
          const over = copies.flatMap(({ answer: { at } }) => [at, at + WINDOW]);
          for (const { index, id, recovery, arrived, answer } of copies) {
            if (answer.refusal !== "unavailable" && answer.refusal !== "already-submitted")
              continue;
            for (const other of copies) {
              if (other.index === index || other.id !== id || other.recovery !== recovery) continue;
              if (other.arrived >= answer.at || other.answer.at < answer.at) continue;
              // Nobody hears the answer to a copy that has left.
              if (other.left <= other.answer.at) continue;
              // The check the first one joined can be over, and its held reply gone, before the
              // second arrives. The second then claims the ID itself.
              const [earlier, later] = [arrived, other.arrived].toSorted((a, b) => a - b);
              if (over.some((at) => at >= earlier! && at <= later!)) continue;
              const { at, status, body } = other.answer;
              expect({ at, status, body }).toEqual({
                at: answer.at,
                status: answer.status,
                body: answer.body,
              });
            }
          }
        }),
        {
          ...runs(30),
          examples: [
            [
              {
                copies: [0, 100, 100].map((after) => ({ after, id: 0 })),
                claims: [{ takes: 0, ends: "hangs" }],
                used: [],
              },
            ],
            [
              {
                copies: [
                  { after: 0 },
                  { after: 1_200, id: 2, leavesAfter: 0 },
                  { after: 1, id: 2 },
                ],
                claims: [{ takes: 900, ends: "saved" }],
                used: [2],
              },
            ],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "starts no check once everyone who sent its list has left",
    async () => {
      await fc.assert(
        fc.asyncProperty(crowd, async (crowd) => {
          const { sent, events } = await sendCrowd(crowd);
          const copies = heard(sent, events).filter(({ index }) => !isHolder(index, crowd));
          for (const { copy, at } of starts(events)) {
            if (isHolder(copy, crowd)) continue;
            const there = copies.filter(({ arrived, left }) => arrived <= at && at <= left);
            expect(there).not.toEqual([]);
          }
        }),
        {
          ...runs(30),
          examples: [
            [
              {
                copies: [{ after: 0, id: 0, leavesAfter: 100 }],
                claims: [{ takes: 500, ends: "saved" }],
                used: [],
              },
            ],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "can be sent again when no check ran for it and it shared no answer",
    async () => {
      let free = 0;
      await fc.assert(
        fc.asyncProperty(leavers, async (crowd) => {
          const { sent, events } = await sendCrowd(crowd);
          const copies = heard(sent, events).filter(({ index }) => !isHolder(index, crowd));
          const checked = starts(events).filter(({ copy }) => !isHolder(copy, crowd));
          for (const id of new Set(copies.map(({ id }) => id))) {
            if (id === undefined || crowd.used.includes(id)) continue;
            const own = copies.filter((copy) => copy.id === id);
            const first = Math.min(...own.map(({ arrived }) => arrived));
            if (checked.some(({ at }) => at >= first)) continue;
            // An answer shared with someone else uses the ID up, even a refusal.
            const alone = own.length === copies.length;
            if (!alone && own.some(({ answer }) => !UNANSWERED.has(answer.refusal))) continue;
            // Left out: the check an ID joined ends while Postgres still records the ID, and
            // then another copy of the ID comes. That copy claims the ID again, for a check of
            // its own. Both get its refusal, and the first one's claim is never given back.
            if (events.some((event) => event.kind === "claimed twice" && event.id === ids[id])) {
              continue;
            }
            free++;
            // A recovery closes the original attempt.
            const recovery = own.some(({ recovery }) => recovery);
            const again = await send([{ after: 0, id, recovery, elsewhere: true }]);
            expect(answers(again)).toMatchObject([{ status: 200 }]);
          }
        }),
        {
          ...runs(35),
          examples: [
            // Both leave while their IDs are recorded, so the check they share never starts.
            [
              {
                copies: [
                  { after: 0, id: 0, leavesAfter: 100 },
                  { after: 10, id: 1, leavesAfter: 50 },
                ],
                claims: [{ takes: 500, ends: "saved" }],
                used: [],
              },
            ],
          ],
        },
      );
      expect(free).toBeGreaterThan(0);
    },
    TIME_TO_SHRINK,
  );
});

describe("deck checks sent without an ID", () => {
  it(
    "share one check exactly when their bodies are the same, and it runs or ended in the last 2 s",
    async () => {
      // One space or one option more makes another check. Three can't fill the line, which
      // would refuse a fourth before reading its body.
      const bodies = [
        '{"list":"2 Shock"}',
        '{"list": "2 Shock"}',
        `{"list":"2 ${"Shock".repeat(30)}","mode":"exact"}`,
      ];
      const copy: fc.Arbitrary<Copy> = fc.record({
        after: soon,
        body: fc.constantFrom(...bodies),
        takes: fc.constantFrom<Takes>(0, 0, 1, 150, 1_000, "fails", "hangs"),
        leavesAfter: fc.option(fc.integer({ min: 1, max: 300 }), { nil: undefined, freq: 1 }),
      });
      const others = fc.oneof(
        { weight: 5, arbitrary: fc.constant(0) },
        { weight: 1, arbitrary: fc.integer({ min: MOST_KEPT - 3, max: MOST_KEPT + 1 }) },
      );
      let shared = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(copy, { minLength: 1, maxLength: 12, size: "max" }),
          others,
          fc.nat(12),
          fc.constantFrom(undefined, 150, 250, 400, 600),
          async (some, others, place, maxReplyBytes) => {
            await freshStart();
            const between = Array.from({ length: others }, (_, n) => ({
              after: 0,
              takes: 0,
              body: `{"list":"${n + 1} Firebolt"}`,
            }));
            const copies: Copy[] = some.toSpliced(place, 0, ...between);
            const events = await send(copies, { maxReplyBytes });
            const given = heard(copies, events);
            const starters = new Set(starts(events).map(({ copy }) => copy));

            // What the server holds, worked out from when each check ends.
            const running = new Map<string, { starter: number; ends: number }>();
            let kept: { body: string; starter: number; ends: number; bytes: number }[] = [];
            const finish = (until: number) => {
              const ended = [...running].filter(([, { ends }]) => ends <= until);
              for (const [body, { starter, ends }] of ended.toSorted(
                ([, a], [, b]) => a.ends - b.ends,
              )) {
                running.delete(body);
                kept = kept.filter((reply) => reply.ends + WINDOW > ends);
                const { status, body: reply } = given[starter]!.answer;
                const bytes = Buffer.byteLength(reply);
                if (status !== 200 || bytes > (maxReplyBytes ?? Infinity)) continue;
                const full = () =>
                  kept.length >= MOST_KEPT ||
                  kept.reduce((sum, { bytes }) => sum + bytes, bytes) > (maxReplyBytes ?? Infinity);
                while (full()) kept.shift();
                kept.push({ body, starter, ends, bytes });
              }
              kept = kept.filter((reply) => reply.ends + WINDOW > until);
            };
            for (const { index, body = LIST, takes = 0, arrived, answer } of given) {
              finish(arrived);
              const held = running.get(body) ?? kept.find((reply) => reply.body === body);
              expect({ index, starts: starters.has(index) }).toEqual({ index, starts: !held });
              if (held) {
                shared++;
                const { status, body } = given[held.starter]!.answer;
                expect({ status: answer.status, body: answer.body }).toEqual({ status, body });
              } else {
                const ms = takes === "fails" ? 0 : takes === "hangs" ? 5_000 : takes;
                running.set(body, { starter: index, ends: arrived + ms });
              }
            }
            expect(keptDeckSubmissions()).toEqual({ answers: 0, bytes: 0 });
          },
        ),
        {
          ...runs(40),
          examples: [
            [
              [0, 0, 1_999].map((after) => ({
                after,
                body: bodies[0]!,
                takes: 0,
                leavesAfter: undefined,
              })),
              0,
              0,
              undefined,
            ],
          ],
        },
      );
      expect(shared).toBeGreaterThan(0);
    },
    TIME_TO_SHRINK,
  );
});

describe("a deck link", () => {
  it(
    "is read once for everyone who sends it, even if they leave, and never if they leave first",
    async () => {
      const copy: fc.Arbitrary<Copy> = fc.record({
        after: fc.oneof(fc.constantFrom(0, 1, 1_100), fc.integer({ min: 0, max: 1_500 })),
        leavesAfter: fc.option(
          fc.oneof(fc.constantFrom(0, 1, 1_100), fc.integer({ min: 0, max: 1_500 })),
          { nil: undefined, freq: 3 },
        ),
      });
      await fc.assert(
        fc.asyncProperty(
          fc.array(copy, { minLength: 1, maxLength: 5 }),
          // Another link just read makes this one wait 1.1 s for its turn.
          fc.boolean(),
          fc.integer({ min: 0, max: 600 }),
          async (copies, waits, moxfieldTakes) => {
            await freshStart();
            const sent: Copy[] = copies.map((copy) => ({ ...copy, body: linkTo(1) }));
            if (waits) sent.unshift({ after: 0, body: linkTo(2) });
            const events = await send(sent, { moxfieldTakes });
            const given = heard(sent, events).filter(({ body }) => body === linkTo(1));
            const reads = events.flatMap((event) =>
              event.kind === "asks Moxfield" && event.deck.endsWith("1") ? [event.at] : [],
            );
            for (const [index, at] of reads.entries()) {
              const there = given.filter(({ arrived, left }) => arrived <= at && at <= left);
              expect(there).not.toEqual([]);
              if (index > 0) {
                expect(at).toBeGreaterThanOrEqual(reads[index - 1]! + moxfieldTakes + WINDOW);
              }
            }
            for (const { leavesAfter, answer } of given) {
              if (leavesAfter === undefined) expect(answer.status).toBe(200);
            }
          },
        ),
        {
          ...runs(30),
          examples: [
            // The only reader leaves once the read is sent, then sends the link again.
            [
              [
                { after: 0, leavesAfter: 100 },
                { after: 400, leavesAfter: undefined },
              ],
              false,
              300,
            ],
            [[{ after: 0, leavesAfter: 500 }], true, 300],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );
});
