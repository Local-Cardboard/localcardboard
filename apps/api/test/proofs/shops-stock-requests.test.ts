import { afterEach, describe, expect, it, vi } from "vitest";
import { OfferPlans } from "@/db/offer-plans";
import { RequestLine } from "@/db/request-line";
import { readJsonBody } from "@/lib/json-body";

// Claim: the guards in front of a request hold in every order of events. No more requests
// run than there are places, nobody waits beside a free place, a body never fills the
// server's memory, and a Postgres session never keeps more than 12 offer statements.
// Stands for RequestLine (src/db/request-line.ts), readJsonBody (src/lib/json-body.ts) and
// OfferPlans (src/db/offer-plans.ts).
// Bounds: each test names its own. LCB_PROOFS=full tries longer lines and bodies (a few
// seconds).

const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a line of requests", () => {
  // Every order of these events, at any length: the search below starts from each state it
  // has reached until no event leads to a new one. "late" is a tick on which the server is
  // too busy to run its timers, which then run on the next one.
  type Event =
    | "arrive"
    | "arrive too late"
    | "leave 0"
    | "leave 1"
    | "leave 2"
    | "finish"
    | "tick"
    | "late";
  const events: Event[] = [
    "arrive",
    "arrive too late",
    "leave 0",
    "leave 1",
    "leave 2",
    "finish",
    "tick",
    "late",
  ];
  interface Caller {
    until: number;
    timerAt: number;
    leave: AbortController;
    answers: boolean[];
  }

  // Runs one history on a new line, checks the laws after each event, and returns the state
  // it ends in: whatever can change what happens next.
  interface Line {
    PLACES: number;
    WAITING: number;
    // In ticks.
    WAIT: number;
    STALL: number;
  }
  async function play(
    { PLACES, WAITING, WAIT, STALL }: Line,
    history: Event[],
  ): Promise<string | undefined> {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let clock = 0;
    let timers = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const line = new RequestLine(WAITING, STALL);
    let running = 0;
    let waiting: Caller[] = [];
    let progressAt = 0;

    for (const event of history) {
      const before = running;
      const asked = [...waiting];
      if (event === "arrive" || event === "arrive too late") {
        const until = clock + (event === "arrive" ? WAIT : 0);
        if (line.take(PLACES)) running++;
        else {
          const caller = { until, timerAt: timers + WAIT, leave: new AbortController() };
          const answer = line.wait(caller.leave.signal, until);
          expect(answer === false).toBe(until === clock || waiting.length === WAITING);
          if (answer !== false) {
            const answers: boolean[] = [];
            void answer.then((admitted) => answers.push(admitted));
            waiting.push({ ...caller, answers });
            if (waiting.length === 1) progressAt = timers;
          }
        }
      } else if (event === "finish") {
        // The route frees its place once, in a finally.
        if (!running) return undefined;
        running--;
        line.release(PLACES);
        progressAt = timers;
      } else if (event === "tick") {
        clock++;
        vi.advanceTimersByTime(clock - timers);
        timers = clock;
      } else if (event === "late") {
        if (timers !== clock) return undefined;
        clock++;
      } else {
        const caller = waiting[Number(event.at(-1))];
        if (!caller) return undefined;
        caller.leave.abort();
      }
      await Promise.resolve();

      const admitted = asked.filter(({ answers }) => answers.includes(true));
      running += admitted.length;
      waiting = waiting.filter(({ answers }) => !answers.length);
      // Each gets one answer, and only a finished request lets one in, before its time is up.
      for (const { answers } of asked) expect(answers.length).toBeLessThanOrEqual(1);
      expect(admitted.length).toBeLessThanOrEqual(event === "finish" ? 1 : 0);
      for (const { until } of admitted) expect(until).toBeGreaterThan(clock);
      // The first of those who still had time went in.
      if (admitted.length) expect(admitted[0]).toBe(asked.find(({ until }) => until > clock));
      expect(running).toBeLessThanOrEqual(PLACES);
      expect(line.full(PLACES)).toBe(running === PLACES);
      expect(waiting.length === 0 || running === PLACES).toBe(true);
      expect(waiting.length).toBeLessThanOrEqual(WAITING);
      if (event === "tick") for (const { until } of waiting) expect(until).toBeGreaterThan(clock);
      expect(
        before === running ||
          event === "arrive" ||
          event === "arrive too late" ||
          event === "finish",
      ).toBe(true);
    }
    return JSON.stringify([
      running,
      waiting.map(({ until, timerAt }) => [until - clock, timerAt - timers]),
      waiting.length ? progressAt - timers : null,
      clock - timers,
    ]);
  }

  it.each([
    { PLACES: 2, WAITING: 2, WAIT: 3, STALL: 2, states: 39, steps: 223 },
    ...(full ? [{ PLACES: 4, WAITING: 3, WAIT: 4, STALL: 3, states: 346, steps: 2_346 }] : []),
  ])(
    "never lets too many in, and never keeps one waiting beside a free place, with $PLACES places",
    TIMEOUT,
    async ({ states, steps, ...line }) => {
      const reached = new Map<string, Event[]>([[(await play(line, []))!, []]]);
      let taken = 0;
      for (const history of reached.values()) {
        for (const event of events) {
          const state = await play(line, [...history, event]);
          if (state === undefined) continue;
          taken++;
          if (!reached.has(state)) reached.set(state, [...history, event]);
        }
      }
      expect([reached.size, taken]).toEqual([states, steps]);
    },
  );
});

describe("the body of a request", () => {
  const LIMIT = 4;
  const MB = 1024 * 1024;
  const MOST_DROPPED = 8 * MB;
  // JSON at any length from 1: a number written with ones.
  const ones = new Uint8Array(MOST_DROPPED + 1).fill(0x31);

  // Sends the chunks as Node does, one for each read, then ends or breaks off.
  function bodyOf(sizes: number[], end: "closes" | "breaks") {
    let next = 0;
    const seen = { sent: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const size = sizes[next++];
          if (size !== undefined) {
            seen.sent += size;
            controller.enqueue(ones.subarray(0, size));
          } else if (end === "closes") controller.close();
          else controller.error(new Error("the player left"));
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { seen, request: { body: stream } as unknown as Request };
  }

  it("is read up to its limit and 8 MiB more, one chunk over at most", TIMEOUT, async () => {
    const sizes = [0, 1, LIMIT, LIMIT + 1, 4 * MB, MOST_DROPPED, MOST_DROPPED + 1];
    const longest = full ? 5 : 3;
    let bodies = 0;
    let all: number[][] = [[]];
    for (let length = 0; length <= longest; length++) {
      for (const chunks of all) {
        for (const end of ["closes", "breaks"] as const) {
          const { seen, request } = bodyOf(chunks, end);
          const body = await readJsonBody(request, LIMIT);
          bodies++;
          const total = chunks.reduce((sum, size) => sum + size, 0);
          // Where it stops: the first chunk that takes it more than 8 MiB over.
          let sent = 0;
          for (const size of chunks) {
            sent += size;
            if (sent > LIMIT + MOST_DROPPED) break;
          }
          expect(seen.sent).toBe(sent);
          const stopped = sent > LIMIT + MOST_DROPPED;
          expect(seen.cancelled).toBe(stopped);
          if (total > LIMIT) {
            expect(body).toEqual({ kind: "too-large", unread: stopped || end === "breaks" });
          } else if (end === "breaks") expect(body).toEqual({ kind: "left" });
          else if (total === 0) expect(body).toEqual({ kind: "not-json" });
          else {
            expect(body).toMatchObject({ kind: "json", value: Number("1".repeat(total)) });
            expect(body.kind === "json" && body.bytes.length).toBe(total);
          }
        }
      }
      all = all.flatMap((chunks) => sizes.map((size) => [...chunks, size]));
    }
    expect(bodies).toBe(full ? 39_216 : 800);
  });

  it("is given up when it never ends", async () => {
    const { seen, request } = bodyOf(Array<number>(1_000).fill(MB), "closes");
    expect(await readJsonBody(request, 512 * 1024)).toEqual({ kind: "too-large", unread: true });
    expect(seen).toEqual({ sent: 9 * MB, cancelled: true });
  });
});

describe("the offer statements a session keeps", () => {
  it("are at most 12, whatever is searched for in whatever order", () => {
    // What a set does next depends on which statements it keeps and on the last new one, so
    // each step here is taken from every number kept (from 11 and 12 unless in full) and
    // every kind of last statement. The set belongs to a pool, and it stands for a session
    // because POOL_SIZES.cards in src/db/client.ts is 1.
    const names = Array.from({ length: 16 }, (_, i) => `offer ${i}`);
    for (const kept of full ? Array.from({ length: 15 }, (_, i) => i) : [11, 12]) {
      for (const last of names) {
        for (const next of names) {
          const plans = new OfferPlans();
          const prepared = new Set<string>();
          const ask = (name: string) => {
            if (plans.reuse(name)) prepared.add(name);
          };
          for (const name of names.slice(0, kept)) {
            ask(name);
            ask(name);
          }
          expect(prepared.size).toBe(Math.min(kept, 12));
          ask(last);
          ask(next);
          ask(next);
          expect(prepared.size).toBeLessThanOrEqual(12);
          for (const name of names.slice(0, Math.min(kept, 12)))
            expect(plans.reuse(name)).toBe(true);
        }
      }
    }
    const plans = new OfferPlans();
    const long = "x".repeat(24 * 1024 + 1);
    expect([plans.reuse(long), plans.reuse(long)]).toEqual([false, false]);
  });
});
