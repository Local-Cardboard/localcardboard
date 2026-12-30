import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import { DECK_LINK } from "../moxfield-stand-in";
import {
  answerRead,
  now,
  runClock,
  settled,
  sleep,
  startMoxfieldOnClock,
  stopClock,
  TIME_TO_SHRINK,
  timeLimitOf,
  type MoxfieldOnClock,
  type Takes,
} from "./deck-clock";
import { runs } from "./runs";

const PLACES = 4;
const PLACES_PER_ADDRESS = 2;
const LINE = 44;
const LONGEST_WAIT = 4_000;
const LONGEST_STALL = 200;
const BUDGET = 5_000;

// Each visitor in every spelling the tunnel could send. An IPv6 one can use any address of its /64.
const ADDRESSES = [
  ["192.0.2.7", "::ffff:192.0.2.7", "::FFFF:c000:207"],
  ["198.51.100.20", "::ffff:c633:6414"],
  ["2001:db8::1", "2001:DB8:0:0:0:0:0:1", "2001:0db8::0001", "2001:db8::a:b:c:d"],
  ["2001:db8:0:1::1", "2001:db8:0:1:0:0:1:0"],
];

interface Post {
  // Since the post before it.
  after: number;
  takes: Takes;
  // How long its body takes to arrive once asked for. An endless body never does.
  upload?: number | "endless";
  // How long Moxfield takes, for a link. A post without it holds a list.
  moxfield?: number;
  address?: number;
  spelling?: number;
  leavesAfter?: number;
}

interface Event {
  kind: "arrives" | "reads" | "starts" | "ends" | "answered";
  post: number;
  at: number;
  status?: number;
  refusal?: string;
  // The time the check gave Postgres.
  limitMs?: number;
}

function startAgain() {
  resetDeckSubmissions();
  resetMoxfieldGate();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("localcardboard.deckRequests")];
}

let moxfieldSite: MoxfieldOnClock;
beforeAll(async () => {
  moxfieldSite = await startMoxfieldOnClock();
});
afterAll(() => moxfieldSite.close());
beforeEach(() => {
  stopClock();
  vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
});
afterEach(() => {
  startAgain();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Sends each post at its moment and returns what happened, in order. */
async function play(posts: Post[]): Promise<Event[]> {
  startAgain();
  const events: Event[] = [];
  const start = now();
  const add = (kind: Event["kind"], post: number, more: Partial<Event> = {}) =>
    events.push({ kind, post, at: now() - start, ...more });

  const send = async (sending: Post, post: number) => {
    const { takes, upload = 0, moxfield, address, spelling = 0, leavesAfter } = sending;
    // Each list differs, so no two posts share an answer.
    const deckSent = moxfield === undefined ? { list: `${post + 1} Shock` } : { link: DECK_LINK };
    const bytes = new TextEncoder().encode(JSON.stringify(deckSent));
    if (moxfield !== undefined) moxfieldSite.takes = moxfield;
    let sent = false;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          if (sent) return controller.close();
          sent = true;
          add("reads", post);
          if (upload === "endless") return new Promise<void>(() => {});
          if (upload > 0) await sleep(upload);
          controller.enqueue(bytes);
        },
      },
      { highWaterMark: 0 },
    );
    const deck = {
      async transaction(read: Parameters<Db["transaction"]>[0]) {
        add("starts", post, { limitMs: await timeLimitOf(read) });
        try {
          return await answerRead(read, takes);
        } finally {
          add("ends", post);
        }
      },
    } as unknown as Db;
    const leaves = new AbortController();
    if (leavesAfter !== undefined) setTimeout(() => leaves.abort(), leavesAfter);
    const spellings = ADDRESSES[address ?? 0]!;
    add("arrives", post);
    try {
      const { response } = await answerDeck(
        (pool) => (pool === "moxfield" ? moxfieldSite.db : deck),
        new Request("http://127.0.0.1/api/deck", {
          method: "POST",
          body,
          duplex: "half",
          signal: leaves.signal,
          headers:
            address === undefined
              ? {}
              : { "CF-Connecting-IP": spellings[spelling % spellings.length]! },
        } as RequestInit),
        { endpoint: moxfieldSite.endpoint },
      );
      const reply = (await response.json()) as { refusal?: string };
      add("answered", post, { status: response.status, refusal: reply.refusal });
    } catch {
      add("answered", post, { status: 500 });
    }
  };

  let at = 0;
  let last = 0;
  for (const [index, post] of posts.entries()) {
    at += post.after;
    const upload = post.upload === "endless" ? 0 : (post.upload ?? 0);
    last = Math.max(last, at + upload + (post.moxfield ?? 0) + 2 * BUDGET);
    await runClock(start + at);
    void send(post, index);
    await settled();
  }
  await runClock(start + last);
  return events;
}

const moment = fc.oneof(
  { weight: 6, arbitrary: fc.constant(0) },
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 60 }) },
  { weight: 1, arbitrary: fc.constantFrom(199, 200, 201, 1_000) },
);
const duration: fc.Arbitrary<Takes> = fc.oneof(
  { weight: 6, arbitrary: fc.integer({ min: 0, max: 250 }) },
  { weight: 3, arbitrary: fc.constantFrom(0, 199, 200, 201, 1_000) },
  { weight: 1, arbitrary: fc.constantFrom<Takes>("fails", "hangs") },
);
const crowd = (post: fc.Arbitrary<Post>): fc.Arbitrary<Post[]> =>
  fc.oneof(
    { weight: 2, arbitrary: fc.array(post, { minLength: 1, maxLength: 12, size: "max" }) },
    { weight: 1, arbitrary: fc.array(post, { minLength: 40, maxLength: 60, size: "max" }) },
  );
const together = (count: number, takes: Takes): Post[] =>
  Array.from({ length: count }, () => ({ after: 0, takes }));

interface Line {
  running: Set<number>;
  waiting: Set<number>;
  // When a check last ended, or when the line last filled from empty.
  lastProgress: number;
}

/** Follows the events in order, with the line just before each and before its moment. */
function* follow(events: Event[]) {
  const line: Line = { running: new Set(), waiting: new Set(), lastProgress: -Infinity };
  const copy = (): Line => ({
    running: new Set(line.running),
    waiting: new Set(line.waiting),
    lastProgress: line.lastProgress,
  });
  let before = copy();
  let moment = 0;
  for (const event of events) {
    if (event.at > moment) before = copy();
    moment = event.at;
    yield { event, ...line, before };
    if (event.kind === "arrives") {
      if (line.waiting.size === 0) line.lastProgress = event.at;
      line.waiting.add(event.post);
    }
    if (event.kind === "starts") line.running.add(event.post);
    if (event.kind === "starts" || event.kind === "answered") line.waiting.delete(event.post);
    if (event.kind === "ends") {
      line.running.delete(event.post);
      line.lastProgress = event.at;
    }
  }
}

const arrivals = (events: Event[]) =>
  new Map(events.filter(({ kind }) => kind === "arrives").map(({ post, at }) => [post, at]));

const kindsAt = (events: Event[], post: number, at: number) =>
  events.filter((event) => event.post === post && event.at === at).map(({ kind }) => kind);
const answerTo = (events: Event[], post: number) =>
  events.find((event) => event.kind === "answered" && event.post === post);

describe("the line for deck checks", () => {
  it(
    "runs four checks at once, and starts the longest waiting as soon as one ends",
    async () => {
      const post: fc.Arbitrary<Post> = fc.record({ after: moment, takes: duration });
      await fc.assert(
        fc.asyncProperty(crowd(post), async (posts) => {
          const events = await play(posts);
          let latest = -1;
          for (const { event, running, before } of follow(events)) {
            if (event.kind === "starts") {
              expect(running.size).toBeLessThan(PLACES);
              expect(event.post).toBeGreaterThan(latest);
              latest = event.post;
            }
            expect(before.waiting.size).toBeLessThanOrEqual(LINE);
            if (before.waiting.size > 0) expect(before.running.size).toBe(PLACES);
          }
          const answered = events.filter(({ kind }) => kind === "answered");
          expect(answered).toHaveLength(posts.length);
        }),
        {
          ...runs(40),
          examples: [[together(40, 100)], [together(49, 30)], [together(5, "hangs")]],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "turns a check away only when 44 already wait, its 4 s are over or none has ended for 200 ms",
    async () => {
      const post: fc.Arbitrary<Post> = fc.record({
        after: moment,
        takes: duration,
        leavesAfter: fc.option(fc.integer({ min: 0, max: 300 }), { nil: undefined, freq: 6 }),
      });
      await fc.assert(
        fc.asyncProperty(crowd(post), async (posts) => {
          const events = await play(posts);
          const arrived = arrivals(events);
          for (const { event, waiting, before } of follow(events)) {
            const { kind, post, at, refusal } = event;
            const waited = at - arrived.get(post)!;
            if (kind === "starts") expect(waited).toBeLessThan(LONGEST_WAIT);
            if (refusal === "left") {
              expect(waited).toBeGreaterThanOrEqual(posts[post]!.leavesAfter ?? Infinity);
            }
            if (kind !== "answered" || refusal !== "busy") continue;
            const why = {
              full: waited === 0 && waiting.size > LINE,
              tooLong: waited === LONGEST_WAIT,
              stalled: waited > 0 && at - before.lastProgress >= LONGEST_STALL,
            };
            expect(Object.values(why)).toContain(true);
          }
        }),
        {
          ...runs(40),
          examples: [
            [together(5, 150)],
            [together(5, 200)],
            [together(5, 201)],
            [together(48, 199)],
            [together(49, 199)],
            // Three checks hang and the line moves through one place, too slowly for the last.
            [[...together(3, "hangs"), ...together(30, 199)]],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "reads no byte of a body before its check can have a place",
    async () => {
      const post: fc.Arbitrary<Post> = fc.record({
        after: moment,
        takes: duration,
        upload: fc.constantFrom<NonNullable<Post["upload"]>>(0, 0, 0, 99, 100, 101, "endless"),
      });
      await fc.assert(
        fc.asyncProperty(crowd(post), async (posts) => {
          const events = await play(posts);
          for (const { event, running } of follow(events)) {
            const { kind, post, at } = event;
            if (kind === "reads") expect(running.size).toBeLessThan(PLACES);
            if (kind === "arrives" && answerTo(events, post)?.at === at) {
              const refusedAtOnce = answerTo(events, post)!.refusal === "busy";
              if (refusedAtOnce) expect(kindsAt(events, post, at)).toEqual(["arrives", "answered"]);
            }
          }
        }),
        {
          ...runs(40),
          examples: [
            [[...together(4, 1_000), { after: 1, takes: 0, upload: "endless" }]],
            [[...together(48, 1_000), { after: 1, takes: 0, upload: "endless" }]],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "gives one address two places at most, however it is written, and leaves the rest to others",
    async () => {
      vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
      const post: fc.Arbitrary<Post> = fc.record({
        after: moment,
        takes: duration,
        address: fc.integer({ min: 0, max: ADDRESSES.length - 1 }),
        spelling: fc.nat(2),
      });
      // By now every check has ended, so all four places are free for two addresses.
      const later = [0, 0, 1, 1].map((address, index) => ({
        after: index === 0 ? 2 * BUDGET : 0,
        takes: 0,
        address,
        spelling: index,
      }));
      await fc.assert(
        fc.asyncProperty(fc.array(post, { maxLength: 20, size: "max" }), async (posts) => {
          const sent = [...posts, ...later];
          const events = await play(sent);
          for (const { event, running, waiting } of follow(events)) {
            if (event.kind !== "arrives") continue;
            const { post, at } = event;
            const order = events.indexOf(event);
            const places = [...running, ...waiting].filter(
              (other) => sent[other]!.address === sent[post]!.address,
            );
            const now = kindsAt(events, post, at);
            if (places.length >= PLACES_PER_ADDRESS) {
              expect(now).toEqual(["arrives", "answered"]);
              expect(answerTo(events, post)!.refusal).toBe("busy");
            } else if (running.size < PLACES) {
              expect(now).toContain("starts");
            } else if (
              !events.some((other, n) => other.kind === "ends" && other.at === at && n > order)
            ) {
              // Unless a check ends at the same moment, it waits.
              expect(now).toEqual(["arrives"]);
            }
          }
        }),
        {
          ...runs(40),
          examples: [
            [
              [0, 1, 2, 0, 1].map((spelling, index) => ({
                after: 0,
                takes: 150,
                address: index === 4 ? 1 : 0,
                spelling,
              })),
            ],
            // The fifth waits for the first to end, then ends just after the sixth arrives.
            [
              [
                { after: 0, takes: 75, address: 0 },
                { after: 0, takes: 76, address: 1 },
                { after: 0, takes: 76, address: 1 },
                { after: 0, takes: 76, address: 2 },
                { after: 0, takes: 0, address: 2 },
                { after: 75, takes: 0, address: 3 },
              ],
            ],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );

  it(
    "takes only a check's time in line off its 5 s, not its upload or Moxfield's time",
    async () => {
      const upload = fc.oneof(
        { weight: 3, arbitrary: fc.constant(0) },
        { weight: 2, arbitrary: fc.constantFrom(99, 100, 101, 3_999, 4_000, 5_000, 60_000) },
        { weight: 1, arbitrary: fc.integer({ min: 1, max: 6_000 }) },
      );
      const post: fc.Arbitrary<Post> = fc.record({ after: moment, takes: duration, upload });
      const lists = fc.array(post, { maxLength: 14, size: "max" });
      const linked: fc.Arbitrary<Post> = fc.record({
        after: moment,
        takes: duration,
        upload,
        moxfield: fc.constantFrom(0, 1, 150, 3_999, 4_000, 4_999),
      });
      await fc.assert(
        fc.asyncProperty(lists, fc.option(linked), async (lists, link) => {
          const posts: Post[] = link ? [...lists, link] : lists;
          const events = await play(posts);
          const arrived = arrivals(events);
          for (const { kind, post, at, limitMs } of events) {
            if (kind !== "starts") continue;
            const { upload = 0, moxfield = 0 } = posts[post]!;
            const inLine = at - arrived.get(post)! - Number(upload) - moxfield;
            expect({ post, limitMs }).toEqual({ post, limitMs: BUDGET - inLine });
          }
        }),
        {
          ...runs(40),
          examples: [
            [[{ after: 0, takes: 0, upload: 5_000 }], null],
            [[], { after: 0, takes: 0, upload: 0, moxfield: 4_999 }],
            [[...together(4, 150), { after: 1, takes: 0, upload: 101 }], null],
          ],
        },
      );
    },
    TIME_TO_SHRINK,
  );
});
