// What Scryfall sees from this machine: one request a second at most, silence after a 429,
// and no more from a job that got a second one. Every process here runs on one simulated
// clock and one folder held in memory, so a run can try any interleaving of their steps.
import fc from "fast-check";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createHttpClient, type HttpClient } from "@/lib/http-client";
import { createScryfallPace, type ScryfallPace } from "@/lib/http-client/scryfall-pace";
import { runs } from "./runs";

// Files in a worker share modules, and this one's folder is only in memory.
vi.hoisted(() => vi.resetModules());
afterAll(() => vi.resetModules());

const DIR = "/in-memory/scryfall-pace";

const folder = vi.hoisted(() => {
  const files = new Set<string>();
  return {
    files,
    // Settles each file operation. A test replaces it to order them itself.
    settle: async <T>(effect: () => T, _clears = false): Promise<T> => effect(),
  };
});

vi.mock(import("node:fs/promises"), async (load) => {
  const fs = await load();
  const inMemory = (path: unknown) => String(path).startsWith("/in-memory/");
  const name = (path: unknown) => String(path).slice(String(path).lastIndexOf("/") + 1);
  const fake = {
    mkdir: async (path: string, options?: object) =>
      inMemory(path) ? folder.settle(() => undefined) : fs.mkdir(path, options),
    readdir: async (path: string) =>
      inMemory(path) ? folder.settle(() => [...folder.files]) : fs.readdir(path),
    rm: async (path: string, options?: object) =>
      inMemory(path)
        ? folder.settle(() => void folder.files.delete(name(path)), true)
        : fs.rm(path, options),
    writeFile: async (path: string, data: string, options?: { flag?: string }) =>
      inMemory(path)
        ? folder.settle(() => {
            if (options?.flag?.includes("x") && folder.files.has(name(path)))
              throw Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" });
            folder.files.add(name(path));
          })
        : fs.writeFile(path, data, options as never),
  };
  return { ...fs, ...fake } as unknown as typeof fs;
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;

// One clock for every process, as the machine's monotonic clock is. It moves only when
// nothing can run without it.
function simulated(start: number) {
  let time = start;
  let sleepers: { at: number; wake: () => void }[] = [];
  const steps: (() => void)[] = [];
  return {
    now: () => time,
    steps,
    asleep: () => sleepers.length,
    sleep: (ms: number) => new Promise<void>((wake) => void sleepers.push({ at: time + ms, wake })),
    pass: (ms: number) => void (time += ms),
    wakeNext() {
      const next = sleepers.reduce((first, each) => (each.at < first.at ? each : first));
      sleepers = sleepers.filter((each) => each !== next);
      time = Math.max(time, next.at);
      next.wake();
    },
    // Runs `work` to its end, asking `pick` for the next step whenever everything waits.
    async finish(work: Promise<unknown>[], pick: () => void) {
      let left = work.length;
      for (const each of work) void Promise.allSettled([each]).then(() => left--);
      for (let step = 0; ; step++) {
        await new Promise((done) => setImmediate(done));
        if (left === 0) return;
        if (step > 20_000) throw new Error(`${left} requests are still waiting`);
        if (steps.length + sleepers.length > 0) pick();
      }
    },
  };
}

// The shortest time between two requests.
function closestPair(times: readonly number[]): number {
  const sorted = [...times].sort((a, b) => a - b);
  return Math.min(Infinity, ...sorted.slice(1).map((time, i) => time - sorted[i]!));
}

// A turn is a second and a quarter long and opens with 50 ms to send in, so times near a
// multiple of 1,250 ms are where two processes can meet.
const TURN = 1250;
const nearTurnEdge = fc
  .tuple(fc.nat(6), fc.constantFrom(-250, -200, -1, 0, 1, 49, 50, 51))
  .map(([turn, offset]) => Math.max(0, turn * TURN + offset));

const waitForTurns = fc.record({
  start: fc.oneof(nearTurnEdge, fc.nat(3_000_000)),
  callers: fc.array(
    fc.record({
      process: fc.nat(2),
      at: fc.oneof(fc.constant(0), nearTurnEdge),
      // A number of milliseconds asks for a pause, as a 429 does. The rest send.
      does: fc.array(
        fc.oneof(
          { arbitrary: fc.constant("send" as const), weight: 5 },
          { arbitrary: fc.constantFrom(0, 1, 30_000, 60_000, 60_001, 1e9, Infinity), weight: 1 },
        ),
        { minLength: 1, maxLength: 3 },
      ),
    }),
    { minLength: 2, maxLength: 6 },
  ),
  // Which waiting step goes next, how long each file operation takes, and how far off
  // each timer is. When a list runs out, steps go in order, at once and on time.
  order: fc.array(fc.nat(7), { maxLength: 60 }),
  slowness: fc.array(fc.constantFrom(0, 0, 0, 1, 49, 50, 51, TURN), { maxLength: 40 }),
  timerErrors: fc.array(
    fc.constantFrom(0, -1, -25, -250, -300, -1000, -MINUTE, 1, 49, 50, 51, TURN, 5000),
    { maxLength: 40 },
  ),
  // Whether removing a file no one can use takes a step of its own, in which another process
  // can write a pause.
  slowToClear: fc.boolean(),
  // Files left by processes that stopped, or from before the machine restarted.
  leftTurns: fc.array(fc.integer({ min: -3, max: 6 }), { maxLength: 4 }),
  leftPauses: fc.array(fc.constantFrom(-1000, 0, 1, 5000, MINUTE, MINUTE + 1, 1e9), {
    maxLength: 2,
  }),
});

type Wait = typeof waitForTurns extends fc.Arbitrary<infer T> ? T : never;

async function takeTurns(wait: Wait) {
  const machine = simulated(wait.start);
  const [order, slowness, timerErrors] = [
    [...wait.order],
    [...wait.slowness],
    [...wait.timerErrors],
  ];
  const turn = Math.floor(wait.start / TURN);
  folder.files.clear();
  for (const each of wait.leftTurns) if (turn + each >= 0) folder.files.add(`turn-${turn + each}`);
  for (const each of wait.leftPauses)
    if (wait.start + each >= 0) folder.files.add(`pause-${wait.start + each}`);

  const settle = folder.settle;
  folder.settle = async (effect, clears) => {
    if (clears && !wait.slowToClear) return effect();
    return new Promise((resolve, reject) => {
      machine.steps.push(() => {
        try {
          resolve(effect());
        } catch (error) {
          reject(error as Error);
        }
      });
    });
  };
  const sleep = (ms: number) => machine.sleep(Math.max(1, ms + (timerErrors.shift() ?? 0)));
  const paces = [0, 1, 2].map(() => createScryfallPace({ dir: DIR, now: machine.now, sleep }));

  const sent: number[] = [];
  const pausedUntil: number[] = [];
  const early: number[] = [];
  const send = async () => {
    sent.push(machine.now());
    if (pausedUntil.some((end) => machine.now() < end)) early.push(machine.now());
  };
  try {
    await machine.finish(
      wait.callers.map(async ({ process, at, does }) => {
        await machine.sleep(at);
        for (const each of does) {
          if (each === "send") {
            await paces[process]!.send(send);
            continue;
          }
          const asked = machine.now();
          await paces[process]!.pause(each);
          const held = Math.min(each, MINUTE);
          // A pause over a minute ahead is from before a restart, and is removed. A new one that
          // ends in that very millisecond can go with it.
          const lost = wait.leftPauses.some((left) => {
            const writtenAt = wait.start + left - held;
            return left > MINUTE && writtenAt >= asked && writtenAt <= machine.now();
          });
          if (!lost) pausedUntil.push(asked + held);
        }
      }),
      () => {
        const { steps } = machine;
        const next = (order.shift() ?? 0) % (steps.length + Math.min(1, machine.asleep()));
        if (next === steps.length) return machine.wakeNext();
        machine.pass(slowness.shift() ?? 0);
        steps.splice(next, 1)[0]!();
      },
    );
  } finally {
    folder.settle = settle;
  }
  const asked = wait.callers.flatMap(({ does }) => does).filter((each) => each === "send").length;
  return { sent, early, asked };
}

const wait = (changes: Partial<Wait>): Wait => ({
  start: 0,
  callers: [0, 1].map((process) => ({ process, at: 0, does: ["send"] })),
  order: [],
  slowness: [],
  timerErrors: [],
  slowToClear: false,
  leftTurns: [],
  leftPauses: [],
  ...changes,
});

describe("the turns every process on this machine takes for Scryfall", () => {
  it("are a second apart, wait out every pause and all come, whatever the timers and the disk do", async () => {
    await fc.assert(
      fc.asyncProperty(waitForTurns, async (input) => {
        const { sent, early, asked } = await takeTurns(input);
        expect(closestPair(sent), `sent at ${sent.join(", ")}`).toBeGreaterThanOrEqual(SECOND);
        expect(early, "sent during a pause").toEqual([]);
        expect(sent).toHaveLength(asked);
      }),
      {
        ...runs(250),
        examples: [
          // Two searches at the same moment, and two processes (#39, #69, #699).
          [wait({})],
          // A timer that wakes a process early (#753).
          [
            wait({
              callers: [{ process: 0, at: 49, does: ["send", "send"] }],
              timerErrors: [-300],
            }),
          ],
          // A pause written while a process about to send removes an old turn.
          [
            wait({
              callers: [
                { process: 0, at: 0, does: ["send"] },
                { process: 1, at: TURN + 1, does: [30_000] },
              ],
              order: [0, 0, 0, 0, 1],
              slowToClear: true,
              leftTurns: [0],
            }),
          ],
          // A pause that ends in the same millisecond as one being removed.
          [
            wait({
              callers: ["send", MINUTE, "send", "send"].map((each) => ({
                process: 0,
                at: 0,
                does: each === "send" ? [each] : [each, "send"],
              })) as Wait["callers"],
              order: [0, 0, 0, 1, 4, 1],
              slowness: [0, 0, 1],
              slowToClear: true,
              leftPauses: [MINUTE + 1],
            }),
          ],
        ],
      },
    );
  });
});

type Answer =
  | { status: 200 | 404 | 500 | 503; asks?: string; seconds?: number; after: number }
  | { status: 429; asks?: string; seconds?: number; after: number }
  | { status: "network error"; after: number };

// A Retry-After and the seconds it asks for, none if it isn't a valid delay.
const retryAfter = fc.constantFrom<{ asks?: string; seconds?: number }>(
  {},
  {},
  { asks: "0", seconds: 0 },
  { asks: "1", seconds: 1 },
  { asks: "29", seconds: 29 },
  { asks: "30", seconds: 30 },
  { asks: "31", seconds: 31 },
  { asks: "59", seconds: 59 },
  { asks: "60", seconds: 60 },
  { asks: "61", seconds: 61 },
  { asks: "1000000000", seconds: 1e9 },
  { asks: "Sat, 28 Nov 2020 12:00:00 GMT", seconds: 0 },
  { asks: "soon" },
);

// How long an answer takes. An answer that comes after other processes' next turns leaves
// them no way to know of its 429 sooner.
const after = fc.constantFrom(0, 0, 1, 50, 1000, 4000);

const answer: fc.Arbitrary<Answer> = fc.oneof(
  {
    arbitrary: fc
      .tuple(fc.constantFrom(200 as const, 200 as const, 404 as const), after)
      .map(([status, after]) => ({ status, after })),
    weight: 3,
  },
  {
    arbitrary: fc
      .tuple(retryAfter, after)
      .map(([asked, after]) => ({ status: 429 as const, ...asked, after })),
    weight: 3,
  },
  {
    arbitrary: fc
      .tuple(fc.constantFrom(500 as const, 503 as const), retryAfter, after)
      .map(([status, asked, after]) => ({ status, ...asked, after })),
    weight: 1,
  },
  {
    arbitrary: after.map((after) => ({ status: "network error" as const, after })),
    weight: 1,
  },
);

const job = fc.record({
  startsAt: fc.oneof(fc.constant(0), nearTurnEdge),
  maxRetries: fc.nat(3),
  // All at once, or each after the one before.
  together: fc.boolean(),
  hosts: fc.array(
    fc.constantFrom("api.scryfall.com", "api.scryfall.com", "data.scryfall.io", "mtgjson.com"),
    { minLength: 1, maxLength: 5 },
  ),
  // Scryfall's answers to this job, in order. After them it answers 200.
  answers: fc.array(answer, { maxLength: 6 }),
});

type Job = typeof job extends fc.Arbitrary<infer T> ? T : never;

interface Arrival {
  job: number;
  url: string;
  at: number;
  answer: Answer;
  answeredAt: number;
}

const OK: Answer = { status: 200, after: 0 };
const ofScryfall = (url: string) => /^https:\/\/[a-z]+\.scryfall\.(com|io)\//.test(url);

async function runJobs(jobs: Job[]) {
  folder.files.clear();
  const machine = simulated(0);
  const arrivals: Arrival[] = [];
  const working = jobs.map(async (each, index) => {
    await machine.sleep(each.startsAt);
    const answers = [...each.answers];
    const client: HttpClient = createHttpClient({
      maxRetries: each.maxRetries,
      sleep: machine.sleep,
      scryfallPace: createScryfallPace({ dir: DIR, now: machine.now, sleep: machine.sleep }),
      fetch: async (input) => {
        const url = String(input);
        const answer = (ofScryfall(url) ? answers.shift() : undefined) ?? OK;
        const arrival = { job: index, url, at: machine.now(), answer, answeredAt: Infinity };
        arrivals.push(arrival);
        if (answer.after > 0) await machine.sleep(answer.after);
        arrival.answeredAt = machine.now();
        if (answer.status === "network error") throw new TypeError("fetch failed");
        const headers = new Headers();
        if ("asks" in answer && answer.asks) headers.set("Retry-After", answer.asks);
        return new Response("{}", { status: answer.status, headers });
      },
    });
    const ask = async (host: string, call: number) => {
      const asked = machine.now();
      const error = await client.getJson(`https://${host}/${index}/${call}`).then(
        () => undefined,
        (failed: Error) => failed.message,
      );
      return { asked, error };
    };
    if (each.together) return Promise.all(each.hosts.map(ask));
    const results: Awaited<ReturnType<typeof ask>>[] = [];
    for (const [call, host] of each.hosts.entries()) results.push(await ask(host, call));
    return results;
  });
  await machine.finish(working, () => machine.wakeNext());
  return { arrivals, outcomes: await Promise.all(working) };
}

// What a job must do, read from Scryfall's rules and not from the client: the error each
// call ends with, and how many requests Scryfall gets from it.
function expectedOf({ hosts, answers, maxRetries, together }: Job) {
  const given = [...answers];
  let limits = 0;
  let stopped = false;
  const calls = hosts.map((host) => {
    if (host === "mtgjson.com") {
      return stopped && !together ? { sends: 0, ends: /not sent/ } : { sends: 1, ends: undefined };
    }
    if (stopped) return { sends: 0, ends: /not sent, an HTTP 429 stopped the job \(.*HTTP 429/ };
    for (let sends = 1; ; sends++) {
      const answer = given.shift() ?? OK;
      if (answer.status === 200) return { sends, ends: undefined };
      if (answer.status === 404) return { sends, ends: /HTTP 404$/ };
      const tooLong = "seconds" in answer && answer.seconds! > 60;
      const last = sends > maxRetries || tooLong;
      if (answer.status === 429) {
        limits++;
        if (limits < 2 && !last) continue;
        stopped = true;
        return { sends, ends: /gave up after .*HTTP 429/ };
      }
      if (last) return { sends, ends: /gave up after/ };
    }
  });
  return calls;
}

describe("jobs asking Scryfall", () => {
  it("send a second apart, nothing through a 429's lockout, and nothing more after a job's second 429", async () => {
    const seen = { lockouts: 0, stops: 0, notSent: 0, runs: 0 };
    await fc.assert(
      fc.asyncProperty(fc.array(job, { minLength: 1, maxLength: 3 }), async (jobs) => {
        const { arrivals, outcomes } = await runJobs(jobs);
        const atScryfall = arrivals.filter(({ url }) => ofScryfall(url));
        const times = atScryfall.map(({ at }) => at);
        expect(closestPair(times), `sent at ${times.join(", ")}`).toBeGreaterThanOrEqual(SECOND);

        for (const { answer, answeredAt } of atScryfall) {
          if (answer.status !== 429) continue;
          const held = Math.min(Math.max((answer.seconds ?? 0) * SECOND, 30 * SECOND), MINUTE);
          const during = times.filter((at) => at > answeredAt && at < answeredAt + held);
          expect(during, `sent after a 429 at ${answeredAt}, held ${held} ms`).toEqual([]);
          seen.lockouts++;
        }

        for (const [index, each] of jobs.entries()) {
          const expected = expectedOf(each);
          for (const [call, { sends, ends }] of expected.entries()) {
            const { asked, error } = outcomes[index]![call]!;
            const url = `https://${each.hosts[call]}/${index}/${call}`;
            const got = arrivals.filter((arrival) => arrival.url === url);
            expect(got, `requests for ${url}, which ended with ${error}`).toHaveLength(sends);
            if (ends) expect(error).toMatch(ends);
            else expect(error).toBeUndefined();
            // Another host's request waits for no turn and no lockout.
            if (sends > 0 && !ofScryfall(url)) expect(got[0]!.at).toBe(asked);
            if (error?.includes("not sent")) seen.notSent++;
          }
          if (expected.some(({ sends }) => sends === 0)) seen.stops++;
        }
        seen.runs++;
      }),
      {
        ...runs(250),
        examples: [
          // One job's two requests, the first answered 429 twice (#24, #458, #699).
          [
            [
              {
                startsAt: 0,
                maxRetries: 3,
                together: true,
                hosts: ["api.scryfall.com", "data.scryfall.io"],
                answers: [
                  { status: 429, after: 0 },
                  { status: 429, after: 0 },
                ],
              },
            ],
          ],
        ],
      },
    );
    // The generator reaches a lockout and a stopped job often enough to mean something.
    expect(seen.lockouts).toBeGreaterThan(seen.runs / 4);
    expect(seen.notSent).toBeGreaterThan(seen.runs / 20);
  });
});

const HOSTS = [
  "api.scryfall.com",
  "data.scryfall.io",
  "API.SCRYFALL.COM.",
  "mtgjson.com",
  "notscryfall.com",
  "scryfall.com.example.net",
  "api2.moxfield.com",
] as const;
const hop = fc.record({
  host: fc.oneof(
    { arbitrary: fc.constantFrom(...HOSTS.slice(0, 3)), weight: 6 },
    { arbitrary: fc.constantFrom(...HOSTS.slice(3, 6)), weight: 3 },
    { arbitrary: fc.constant(HOSTS[6]), weight: 1 },
  ),
  // Few paths, so a chain often comes back to an address it has been at.
  path: fc.constantFrom("/a", "/b?x=1"),
  status: fc.oneof(
    { arbitrary: fc.constantFrom(301, 302, 303, 307, 308), weight: 12 },
    { arbitrary: fc.constant(304), weight: 1 },
  ),
  location: fc.oneof(
    { arbitrary: fc.constantFrom("absolute" as const, "relative" as const), weight: 12 },
    { arbitrary: fc.constant("missing" as const), weight: 1 },
  ),
});

describe("a redirect", () => {
  it("is a request in a turn of its own, five at most and never to Moxfield", async () => {
    const lengths = new Set<number>();
    await fc.assert(
      fc.asyncProperty(fc.array(hop, { maxLength: 8 }), hop, async (hops, end) => {
        const chain = [...hops, end];
        // Where each hop is: its own host, or the last one's when the address is relative.
        const urls: URL[] = [];
        for (const [i, each] of chain.entries()) {
          const before = chain[i - 1];
          urls.push(
            before?.location === "relative"
              ? new URL(each.path, urls[i - 1])
              : new URL(`https://${each.host}${each.path}`),
          );
        }
        const reached: { url: string; turn: number | undefined }[] = [];
        let turns = 0;
        let turn: number | undefined;
        const pace: ScryfallPace = {
          send: (request) => {
            turn = ++turns;
            const answered = request();
            turn = undefined;
            return answered;
          },
          pause: async () => {},
        };
        const client = createHttpClient({
          scryfallPace: pace,
          fetch: async (input, init) => {
            for (let url = String(input); ;) {
              reached.push({ url, turn });
              turn = undefined;
              const at = reached.length - 1;
              const each = chain[at]!;
              if (at === hops.length) return new Response("arrived");
              const next = chain[at + 1]!;
              const location =
                each.location === "relative" ? next.path : `https://${next.host}${next.path}`;
              const moved = each.location !== "missing" && each.status !== 304;
              // Fetch itself follows a redirect unless it's told not to.
              if (moved && init?.redirect !== "manual") {
                url = new URL(location, url).href;
                continue;
              }
              return new Response(null, {
                status: each.status,
                headers: each.location === "missing" ? {} : { location },
              });
            }
          },
        });

        const outcome = await client.getText(urls[0]!.href).then(
          (text) => text,
          (error: Error) => error.message,
        );

        const walked: string[] = [];
        let ends: RegExp | undefined;
        for (let at = 0; !ends; at++) {
          if (urls[at]!.hostname.endsWith("moxfield.com")) {
            ends = /^Not sent: Moxfield/;
            continue;
          }
          walked.push(urls[at]!.href);
          const each = hops[at];
          if (!each) ends = /^arrived$/;
          else if (each.status === 304 || each.location === "missing") ends = /: HTTP 30\d$/;
          else if (at === 5) ends = /: more than 5 redirects$/;
        }
        expect(reached.map(({ url }) => url)).toEqual(walked);
        expect(outcome).toMatch(ends!);

        const atScryfall = (url: string) =>
          /^(api|data)\.scryfall\.(com|io)\.?$/.test(new URL(url).hostname);
        const taken = reached.filter(({ url }) => atScryfall(url)).map(({ turn }) => turn);
        expect(taken, "one turn for each request to Scryfall").toEqual(
          Array.from({ length: turns }, (_, i) => i + 1),
        );
        expect(reached.filter(({ url, turn }) => !atScryfall(url) && turn)).toEqual([]);
        lengths.add(reached.length);
      }),
      runs(300),
    );
    expect(lengths, "chains from none sent to one too long").toEqual(
      new Set([0, 1, 2, 3, 4, 5, 6]),
    );
  });
});
