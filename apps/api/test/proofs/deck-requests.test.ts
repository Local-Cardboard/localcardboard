import type { SQL } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import { deckRequest, RESPONSES } from "@/lib/contract";
import { PRINTING_MODES } from "@/lib/deck/cover";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { OPTIONAL_SECTIONS, type DeckList } from "@/lib/deck/deck-list";
import {
  answerOnce,
  resetDeckSubmissions,
  type SharedAttempt,
  unrecorded,
} from "@/lib/deck/same-submission";
import {
  resetSubmissionSweep,
  type Claim,
  type SubmissionAttempt,
} from "@/lib/deck/submission-claims";
import * as moxfield from "@/lib/moxfield/deck";
import { refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { inContract } from "../contract-check";
import { full } from "./deck-cases";
import {
  everyOrder,
  finishTimers,
  lateTimers,
  law,
  settle,
  statementLimitMs,
  timerEvents,
  type Event,
  type World,
} from "./deck-explore";

// Runs the real request handling of POST /api/deck: src/db/request-line.ts,
// src/lib/deck/same-submission.ts and src/lib/deck/deck-endpoint.ts. The order tests take
// every order of arrivals, leavers, replies, claims and timers up to a depth (see
// deck-explore.ts).
const MINUTES = 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetDeckSubmissions();
  resetSubmissionSweep();
  forgetPlaces();
});

const PLACES = Symbol.for("localcardboard.deckRequests");
interface Places {
  line: { active: number; waiting: Set<unknown> };
  byClient: Map<string, number>;
}
const places = () => (globalThis as unknown as Record<symbol, Places | undefined>)[PLACES];
const forgetPlaces = () => {
  delete (globalThis as unknown as Record<symbol, Places | undefined>)[PLACES];
};

describe("the line for a check's place", () => {
  it(
    "holds at most its limit, forgets nobody and ends empty, in every order of events",
    async () => {
      // Two places and two in line, for up to five requests that wait 100 or 300 ms, with a
      // line that ends after 200 ms without a place opening.
      const LIMIT = 2;
      const MOST_WAITING = 2;
      const STALL_MS = 200;
      const start = (): World => {
        const line = new RequestLine(MOST_WAITING, STALL_MS);
        const inside = line as unknown as Places["line"];
        const requests: { state: "waiting" | "holding" | "done"; left: AbortController }[] = [];
        const holding = () => requests.filter(({ state }) => state === "holding");
        const waiting = () => requests.filter(({ state }) => state === "waiting");
        // When a place last opened or the line last filled from empty, while timers are on time.
        let moved = 0;
        let late = false;
        let keptTooLong = false;
        const arrive = (waitMs: number) => {
          if (inside.waiting.size === 0) moved = performance.now();
          const request: (typeof requests)[number] = {
            state: "waiting",
            left: new AbortController(),
          };
          requests.push(request);
          if (line.take(LIMIT)) {
            request.state = "holding";
            return;
          }
          void Promise.resolve(line.wait(request.left.signal, performance.now() + waitMs)).then(
            (admitted) => {
              request.state = admitted ? "holding" : "done";
              keptTooLong ||= !late && performance.now() > moved + STALL_MS;
            },
          );
        };
        const release = (request: (typeof requests)[number]) => {
          request.state = "done";
          moved = performance.now();
          line.release(LIMIT);
        };
        const check = () => {
          law(inside.active === holding().length, "counts the places held");
          law(inside.active <= LIMIT, "holds no more than its limit");
          law(inside.waiting.size === waiting().length, "keeps everyone who waits");
          law(inside.waiting.size <= MOST_WAITING, "lets no more than its most wait");
          law(inside.waiting.size === 0 || vi.getTimerCount() > 0, "ends every wait");
          law(
            inside.waiting.size === 0 || inside.active === LIMIT,
            "leaves no place open for a waiter",
          );
          law(!keptTooLong, "ends a line that doesn't move");
        };
        return {
          events: () => [
            ...(requests.length < 5
              ? [100, 300].map((ms) => ({ name: `arrive ${ms}`, run: () => arrive(ms) }))
              : []),
            ...holding().map((one) => ({
              name: `end ${requests.indexOf(one)}`,
              run: () => release(one),
            })),
            ...waiting().map((one) => ({
              name: `leave ${requests.indexOf(one)}`,
              run: () => one.left.abort(),
            })),
            ...timerEvents(),
            ...(vi.getTimerCount() > 0
              ? [
                  {
                    name: lateTimers(150).name,
                    run: () => {
                      late = true;
                      lateTimers(150).run();
                    },
                  },
                ]
              : []),
          ],
          check,
          async finish() {
            while (holding().length > 0) {
              release(holding()[0]!);
              await settle();
              check();
            }
            await finishTimers();
            law(inside.active === 0 && inside.waiting.size === 0, "ends empty");
            law(!keptTooLong, "ends a line that doesn't move");
          },
        };
      };
      expect(await everyOrder(full ? 10 : 5, start)).toBeGreaterThan(full ? 100_000 : 300);
    },
    10 * MINUTES,
  );
});

describe("the places of deck checks", () => {
  // One player sends two, and another the third, which may be the first one's bytes. With
  // one check running, one player sends all three before any has a place.
  type Sent = readonly [client: string, text: string];
  const [one, other] = ["192.0.2.8", "192.0.2.9"];
  const lists = (third: Sent): Sent[] => [[one, "1 Shock"], [one, "2 Shock"], third];
  const links = (third: Sent): Sent[] => [[one, "link 1"], [one, "2 Shock"], third];
  // The depth, how many checks have started and what is sent next. Each is a test of its own,
  // as all the full ones together outlast a test's time limit.
  const starts: [depth: number, running: number, next: Sent[]][] = full
    ? [
        [8, 2, lists([other, "1 Shock"])],
        [8, 2, lists([other, "3 Shock"])],
        [8, 3, lists([other, "1 Shock"])],
        [8, 3, lists([other, "3 Shock"])],
        [8, 4, lists([other, "1 Shock"])],
        [8, 4, lists([other, "3 Shock"])],
        [7, 3, links([other, "link 1"])],
        [7, 3, links([other, "link 3"])],
        [7, 4, links([other, "link 1"])],
        [7, 4, links([other, "link 3"])],
        [8, 1, lists([one, "3 Shock"])],
        [7, 1, links([one, "link 3"])],
      ]
    : [
        [4, 3, links([other, "link 1"])],
        [4, 4, links([other, "link 1"])],
        [4, 1, lists([one, "3 Shock"])],
      ];
  it.each(starts)(
    "are at most 4, 2 for a client, held only for a check or an upload, and all given back, in every order of %i events after %i checks, then %j",
    async (depth, ...sent) => {
      vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
      vi.spyOn(moxfield, "getMoxfieldDeck");
      const encode = (text: string) =>
        new TextEncoder().encode(
          JSON.stringify(text.startsWith("link") ? { link: text } : { list: text }),
        );
      // `running` checks have started. Then the players in `next` each send a list or a link.
      const start =
        (running: number, next: readonly (readonly [string, string])[]) => (): World => {
          forgetPlaces();
          resetDeckSubmissions();
          // Each read of a link waits here for Moxfield. The gate stops one nobody waits for.
          const reads = new Set<(why?: "busy" | "aborted") => void>();
          vi.mocked(moxfield.getMoxfieldDeck).mockImplementation(
            (_db, _link, options) =>
              new Promise((resolve) => {
                const end = (why?: "busy" | "aborted") => {
                  if (!reads.delete(end)) return;
                  if (why) return resolve({ ok: false, why, message: why, sent: false });
                  const entries = [{ section: "main" as const, quantity: 1, name: "Shock" }];
                  const deck: DeckList = { source: { kind: "paste" }, entries, leftOut: [] };
                  resolve({ ok: true, deck, sent: true });
                };
                reads.add(end);
                options?.signal?.addEventListener("abort", () => end("aborted"));
              }),
          );
          // Each check stays in its first statement until it is ended or its time is up.
          const checks = new Set<() => void>();
          const execute = (statement: SQL) =>
            new Promise((_, reject) => {
              const end = () => {
                clearTimeout(limit);
                checks.delete(end);
                reject(new Error("the check ended"));
              };
              const limit = setTimeout(end, statementLimitMs(statement));
              checks.add(end);
            });
          const db = {
            transaction: (run: (tx: object) => Promise<unknown>) => run({ execute }),
          } as unknown as Db;
          const requests: {
            body: "open" | "sent" | "broken";
            upload: ReadableStreamDefaultController<Uint8Array>;
            left: AbortController;
            done: boolean;
            text: string;
          }[] = [];
          const arrive = (client: string, text: string) => {
            const left = new AbortController();
            let upload!: ReadableStreamDefaultController<Uint8Array>;
            const body = new ReadableStream<Uint8Array>({
              start: (controller) => void (upload = controller),
            });
            const one = { body: "open" as const, upload, left, done: false, text };
            requests.push(one);
            const request = new Request("http://127.0.0.1/api/deck", {
              method: "POST",
              headers: { "CF-Connecting-IP": client },
              body,
              signal: left.signal,
              duplex: "half",
            } as RequestInit);
            const ended = () => void (one.done = true);
            void answerDeck(() => db, request).then(ended, ended);
          };
          const send = (one: (typeof requests)[number]) => {
            one.body = "sent";
            one.upload.enqueue(encode(one.text));
            one.upload.close();
          };
          const open = () => requests.filter(({ body, done }) => body === "open" && !done);
          for (let n = 0; n < running; n++) {
            arrive(`192.0.2.${n + 1}`, `${n + 10} Shock`);
            send(requests[n]!);
          }
          const events = (): Event[] => {
            const arrived = requests.length - running;
            const [client, text] = next[arrived] ?? [];
            return [
              ...(client && text
                ? [{ name: `arrive ${arrived}`, run: () => arrive(client, text) }]
                : []),
              ...open().flatMap((one) => [
                { name: `send ${requests.indexOf(one) - running}`, run: () => send(one) },
                {
                  name: `break ${requests.indexOf(one) - running}`,
                  run: () => {
                    one.body = "broken";
                    one.upload.error(new Error("the player left"));
                    one.left.abort();
                  },
                },
              ]),
              ...requests
                .filter(({ body, done, left }) => body === "sent" && !done && !left.signal.aborted)
                .slice(-1)
                .map((one) => ({
                  name: `leave ${requests.indexOf(one) - running}`,
                  run: () => one.left.abort(),
                })),
              ...[...checks].slice(0, 1).map((end) => ({ name: "end the first check", run: end })),
              ...[...reads].flatMap((end, at) => [
                { name: `Moxfield sends deck ${at}`, run: () => end() },
                { name: `Moxfield is busy for ${at}`, run: () => end("busy") },
              ]),
              ...timerEvents(),
            ];
          };
          const check = () => {
            const { line, byClient } = places()!;
            const held = [...byClient.values()];
            law(line.active >= 0 && line.active <= 4, "holds at most 4 places");
            law(checks.size <= line.active, "runs a check only in a place");
            law(
              line.active <= checks.size + open().length,
              "holds a place only for a check or an upload",
            );
            law(line.waiting.size <= 44, "lets at most 44 wait");
            law(
              held.every((count) => count === 1 || count === 2),
              "lets a client hold or await 2",
            );
            const counted = held.reduce((sum, count) => sum + count, 0);
            law(
              counted === line.active + line.waiting.size,
              "counts each place and wait for its client",
            );
          };
          return {
            events,
            check,
            async finish() {
              for (let rounds = 0; requests.some(({ done }) => !done); rounds++) {
                law(rounds < 100, "answers every request");
                for (const one of open()) send(one);
                await settle();
                check();
                for (const end of reads) end();
                await settle();
                for (const end of checks) end();
                await settle();
                check();
                if (requests.some(({ done }) => !done) && checks.size === 0) {
                  for (const { run } of timerEvents()) run();
                  await settle();
                }
              }
              const { line, byClient } = places()!;
              law(
                line.active === 0 && line.waiting.size === 0 && byClient.size === 0,
                "gives all back",
              );
            },
          };
        };
      const orders = await everyOrder(depth, start(...sent));
      expect(orders).toBeGreaterThan(full ? 10_000 : 30);
    },
    15 * MINUTES,
  );
});

const SUBMISSIONS = Symbol.for("localcardboard.deckSubmissions");
interface Entry {
  kind: "answering" | "answered";
  connected: number;
  reply: { status: number; body: ArrayBuffer };
}
interface Submissions {
  entries: Map<string, Entry>;
  ids: Map<string, string>;
  kept: number;
  bytes: number;
}
const submissions = () =>
  (globalThis as unknown as Record<symbol, Submissions | undefined>)[SUBMISSIONS];

describe("copies of one submission", () => {
  const WINDOW_MS = 2_000;
  const MOST_BYTES = 4;
  type Reply = { status: number; text: string; repeat: boolean };
  interface Copy {
    deck: string;
    id: string | undefined;
    left: AbortController;
    reply?: Reply;
    failed?: boolean;
  }
  type Ending = "ok" | "large" | "busy" | "throw" | "stopped";
  interface Run {
    deck: string;
    signal: AbortSignal;
    end?: (how: Ending) => void;
  }
  // "one+" is the recovery of submission "one".
  const idOf = (name: string | undefined) => name?.replace("+", "");

  // The decks and submission IDs a copy can arrive with. A reply is the deck's letter, one
  // or three times, so two different decks don't fit in the four bytes kept.
  const start = (arrivals: readonly (readonly [string, string?])[], most: number) => (): World => {
    resetDeckSubmissions();
    const copies: Copy[] = [];
    const runs = new Set<Run>();
    const claims = new Set<{ name: string; settle(how: "stored" | "uncertain"): void }>();
    const stored = new Set<string>();
    const completed = new Map<string, number>();
    let repeatedLate = false;
    // The copies waiting for a check as it ended, and the status it owes them all.
    let owed: { copies: Copy[]; status: number | undefined } | undefined;

    // Stands in for submissionAttempt (submission-claims.ts): one claim for each attempt, and
    // Postgres remembers. A recovery closes its original too, and giving it back doesn't
    // open the original again.
    const attempt = (name: string): SubmissionAttempt => {
      let claim: Promise<Claim> | undefined;
      const id = idOf(name)!;
      const recovery = name !== id;
      return {
        id,
        recovery,
        claim: () =>
          (claim ??= new Promise((resolve) => {
            const waiting = {
              name,
              settle(how: "stored" | "uncertain") {
                claims.delete(waiting);
                if (how === "uncertain") return resolve("uncertain");
                resolve(stored.has(name) ? "used" : "claimed");
                stored.add(id).add(name);
              },
            };
            claims.add(waiting);
          })),
        async release() {
          if (!claim || (await claim) !== "claimed") return;
          claim = undefined;
          if (recovery || !stored.has(`${id}+`)) stored.delete(name);
        },
      };
    };

    // Stands in for checkSubmission, in its order: the claim, whether everyone left, the check.
    const work = (deck: string) => async (signal: AbortSignal, submission?: SharedAttempt) => {
      const run: Run = { deck, signal };
      law(![...runs].some((other) => other.deck === deck), "runs one check a deck");
      runs.add(run);
      const entry = [...submissions()!.entries.values()].at(-1)!;
      signal.addEventListener("abort", () => {
        law(entry.connected === 0, "stops a check only when everyone has left");
      });
      try {
        if (submission) {
          const claim = await submission.claim();
          if (claim !== "claimed" || submission.started) {
            const message = `refused ${submission.id}${submission.recovery ? "+" : ""}`;
            return { refused: () => refuse({ refusal: "already-submitted", message }) };
          }
        }
        if (signal.aborted) return { aborted: true as const };
        const how = await new Promise<string>((resolve) => (run.end = resolve));
        if (how === "stopped") return { aborted: true as const };
        if (submission) submission.started = true;
        if (how === "throw") throw new Error("the check failed");
        // Small enough to keep, were it not a busy answer.
        if (how === "busy") return { response: new Response(deck, { status: 503 }), late: false };
        completed.set(deck, performance.now());
        const answer: Answer = {
          response: new Response(deck.repeat(how === "large" ? 3 : 1)),
          late: false,
        };
        return answer;
      } finally {
        runs.delete(run);
      }
    };

    const arrive = ([deck, id]: readonly [string, string?]) => {
      const copy: Copy = { deck, id, left: new AbortController() };
      copies.push(copy);
      const submission = id === undefined ? undefined : attempt(id);
      const before = performance.now();
      void answerOnce(
        new TextEncoder().encode(deck),
        copy.left.signal,
        work(deck),
        { repeatWindowMs: WINDOW_MS, maxReplyBytes: MOST_BYTES },
        { submission },
      ).then(
        async ({ response, repeat = false }) => {
          copy.reply = { status: response.status, text: await response.text(), repeat };
          // Nothing else was going on, so this answer was one already held.
          if (repeat && response.status === 200 && performance.now() === before) {
            repeatedLate ||= before >= completed.get(deck)! + WINDOW_MS;
          }
        },
        () => (copy.failed = true),
      );
    };

    const waiting = () => copies.filter(({ reply, failed }) => !reply && !failed);
    const claiming = ({ id }: Copy) => [...claims].some(({ name }) => idOf(name) === idOf(id));
    const endRun = ({ deck, end }: Run, how: Ending) => {
      if (!end) return;
      const following = waiting().filter((copy) => copy.deck === deck && !claiming(copy));
      const status = how === "throw" ? undefined : how === "busy" ? 503 : 200;
      owed = how === "stopped" ? undefined : { copies: following, status };
      end(how);
    };
    const check = () => {
      if (owed) {
        const { copies: following, status } = owed;
        const same = following.every(({ reply, failed }) =>
          status === undefined ? failed : reply?.status === status,
        );
        law(same, "gives every copy that waits the check's own answer, a busy one too");
        owed = undefined;
      }
      const { entries, kept, bytes } = submissions() ?? { entries: new Map(), kept: 0, bytes: 0 };
      const answered = [...entries.values()].filter(({ kind }) => kind === "answered");
      const size = answered.reduce((sum, { reply }) => sum + reply.body.byteLength, 0);
      law(!repeatedLate, "repeats no answer after its window");
      law(kept === answered.length && bytes === size, "counts the answers it keeps");
      law(kept <= 64 && bytes <= MOST_BYTES, "keeps no more than its most");
      law(
        answered.every(({ reply }) => reply.status !== 503),
        "keeps no busy answer",
      );
      law(entries.size - answered.length === runs.size, "holds an entry while its check runs");
      for (const { deck, id, left, reply } of copies) {
        if (!reply) continue;
        if (reply.status === 200) law(reply.text[0] === deck, "answers a copy about its own deck");
        if (reply.status === 502) law(left.signal.aborted, "stops only a copy that left");
        const refused = /refused (\w+\+?)/.exec(reply.text);
        if (refused) law(refused[1] === id, "refuses only copies of the refused submission");
      }
    };
    return {
      events: () => [
        ...(copies.length < most
          ? arrivals.map((one) => ({ name: `arrive ${one.join("/")}`, run: () => arrive(one) }))
          : []),
        ...waiting()
          .filter(({ left }) => !left.signal.aborted)
          .map((copy) => ({
            name: `leave ${copies.indexOf(copy)}`,
            run: () => copy.left.abort(),
          })),
        ...[...runs].flatMap((run) =>
          run.end
            ? (
                [
                  "ok",
                  "large",
                  "busy",
                  "throw",
                  ...(run.signal.aborted ? ["stopped" as const] : []),
                ] as const
              ).map((how) => ({ name: `${run.deck} ${how}`, run: () => endRun(run, how) }))
            : [],
        ),
        ...[...claims].flatMap(({ name, settle: end }) =>
          (["stored", "uncertain"] as const).map((how) => ({
            name: `claim ${name} ${how}`,
            run: () => end(how),
          })),
        ),
        ...timerEvents(),
        ...(vi.getTimerCount() > 0 ? [lateTimers(WINDOW_MS)] : []),
      ],
      check,
      async finish() {
        for (let rounds = 0; waiting().length > 0; rounds++) {
          law(rounds < 50, "answers every copy");
          for (const claim of claims) claim.settle("stored");
          await settle();
          check();
          for (const run of runs) {
            endRun(run, "ok");
            await settle();
            check();
          }
        }
        await finishTimers();
        for (const run of runs) run.end?.("ok");
        await settle();
        await finishTimers();
        const { entries, ids, kept, bytes } = submissions()!;
        law(entries.size + ids.size + kept + bytes === 0, "keeps nothing after the window");
      },
    };
  };

  it(
    "share one check and its answer, stop it only when all have left and keep to the limits, in every order",
    async () => {
      const orders = await everyOrder(full ? 8 : 4, start([["a"], ["b"]], 4));
      expect(orders).toBeGreaterThan(full ? 100_000 : 100);
    },
    30 * MINUTES,
  );

  it(
    "do so with submission IDs, shared or their own, and with recoveries, while Postgres records them",
    async () => {
      const own = [["a"], ["a", "one"], ["a", "two"]] as const;
      const recovered = [["a"], ["a", "one"], ["a", "one+"]] as const;
      const orders =
        (await everyOrder(full ? 8 : 4, start(own, 3))) +
        (await everyOrder(full ? 8 : 4, start(recovered, 3)));
      expect(orders).toBeGreaterThan(full ? 100_000 : 100);
    },
    30 * MINUTES,
  );

  it("keep at most 64 answers of 16 MiB in all for 2 seconds, dropping the oldest first", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    try {
      let ran = 0;
      const ask = async (deck: string, bytes = 1) => {
        const before = ran;
        await answerOnce(
          new TextEncoder().encode(deck),
          new AbortController().signal,
          async () => {
            ran++;
            return { response: new Response(new Uint8Array(bytes)), late: false };
          },
          {},
        );
        return ran > before ? "checked" : "repeated";
      };
      for (let deck = 0; deck < 130; deck++) {
        await ask(`${deck}`);
        expect(submissions()!.kept).toBe(Math.min(deck + 1, 64));
      }
      expect(await ask(`${129 - 63}`)).toBe("repeated");
      expect(await ask(`${129 - 64}`)).toBe("checked");
      const most = 16 * 1024 * 1024;
      expect(await ask("too large", most + 1)).toBe("checked");
      expect(await ask("too large", most + 1)).toBe("checked");
      expect(await ask("largest", most)).toBe("checked");
      expect(submissions()).toMatchObject({ kept: 1, bytes: most });
      vi.advanceTimersByTime(1_999);
      expect(await ask("largest")).toBe("repeated");
      vi.advanceTimersByTime(1);
      expect(await ask("largest")).toBe("checked");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the client a deck check counts for", () => {
  it(
    "is one for every spelling of an address, and another for every other address",
    async () => {
      vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "cloudflare-tunnel");
      vi.spyOn(console, "error").mockImplementation(() => {});
      const seen = new Error("seen");
      // The client counted while the check holds its place, or the refusal.
      const clientOf = async (address: string): Promise<string | number> => {
        let client = "";
        const request = new Request("http://127.0.0.1/api/deck", {
          method: "POST",
          headers: { "CF-Connecting-IP": address },
          body: '{"list":"1 Shock"}',
        });
        try {
          const { response } = await answerDeck(() => {
            client = [...places()!.byClient.keys()].join();
            throw seen;
          }, request);
          return response.status;
        } catch (error) {
          if (error !== seen) throw error;
          return client;
        }
      };
      const keys = new Map<string, string>();
      let spellings = 0;
      const same = async (address: string, written: Iterable<string>) => {
        for (const one of written) {
          const key = await clientOf(one);
          if (typeof key !== "string" || key === "") throw new Error(`${one} was refused`);
          const holder = keys.get(key) ?? address;
          if (holder !== address) throw new Error(`${one} counts as ${holder}`);
          keys.set(key, address);
          spellings++;
        }
        if ([...keys.values()].filter((each) => each === address).length !== 1) {
          throw new Error(`${address} counts as two clients`);
        }
      };
      const hex = (n: number) => n.toString(16);
      for (let place = 0; place < 4; place++) {
        for (let octet = 0; octet < 256; octet += full ? 1 : 51) {
          const four = [1, 2, 3, 4].map((other, at) => (at === place ? octet : other));
          const [a, b, c, d] = four as [number, number, number, number];
          const dotted = four.join(".");
          const groups = `${hex(a * 256 + b)}:${hex(c * 256 + d)}`;
          await same(`4 ${dotted}`, [
            dotted,
            `::ffff:${dotted}`,
            `::FFFF:${dotted}`,
            `::ffff:${groups}`,
            `0:0:0:0:0:ffff:${groups}`,
          ]);
        }
      }
      // Every IPv6 address of these groups, with each run of zeros shortened in turn. Those that
      // share their first four groups are one client.
      const values = full ? [0, 1, 0xabcd] : [0, 0xabcd];
      for (let n = 0; n < values.length ** 8; n++) {
        const groups = Array.from(
          { length: 8 },
          (_, at) => values[Math.floor(n / values.length ** at) % values.length]!,
        );
        const plain = groups.map(hex);
        const shortened = groups.flatMap((_, from) =>
          groups.flatMap((__, at) => {
            const to = at + 1;
            if (to <= from || groups.slice(from, to).some(Boolean)) return [];
            const before = plain.slice(0, from).join(":");
            const after = plain.slice(to).join(":");
            return [`${before}::${after}`];
          }),
        );
        const padded = plain.map((group) => group.padStart(4, "0")).join(":");
        const some = full ? shortened : shortened.slice(0, 1);
        await same(plain.slice(0, 4).join(":"), [plain.join(":"), padded.toUpperCase(), ...some]);
      }
      expect(spellings).toBeGreaterThan(full ? 40_000 : 500);
      for (const refused of [
        ...[
          "",
          " ",
          "1.2.3",
          "1.2.3.4.5",
          "01.2.3.4",
          "1.2.3.256",
          "1.2.3.4 ",
          "0x1.2.3.4",
          "16909060",
        ],
        ...[
          "::1%eth0",
          "[::1]",
          "1::2::3",
          ":::",
          "12345::",
          "::1.2.3",
          "1.2.3.4, 5.6.7.8",
          "localhost",
        ],
        ...["::1/64", "::1:80]", "g::", "1.2.3.4:80", "::ffff:1.2.3.4]"],
      ]) {
        const answer = await clientOf(refused);
        // Headers drops the spaces around a value, so the address inside is a good one.
        expect([refused, answer]).toEqual([
          refused,
          refused === "1.2.3.4 " ? "[::ffff:102:304]" : 503,
        ]);
      }
    },
    5 * MINUTES,
  );
});

describe("a deck check's refusals", () => {
  const PROBLEMS: Record<moxfield.MoxfieldDeckProblem, string> = {
    link: "unreadable-link",
    unconfigured: "unconfigured",
    "not-found-or-private": "not-found-or-private",
    private: "private",
    mismatch: "mismatch",
    shape: "shape",
    "too-large": "upstream-too-large",
    paused: "paused",
    busy: "upstream-busy",
    aborted: "aborted",
    trouble: "trouble",
  };
  const ask = async (
    body: string,
    { headers, db, timeLimitMs }: { headers?: HeadersInit; db?: Db; timeLimitMs?: number } = {},
  ) => {
    resetDeckSubmissions();
    const request = new Request("http://127.0.0.1/api/deck", { method: "POST", headers, body });
    const { response } = await answerDeck(() => db as Db, request, { timeLimitMs });
    const reply = inContract("POST /api/deck", response.status, await response.json());
    const wait = (reply as { retryAfterSeconds?: number }).retryAfterSeconds;
    expect(response.headers.get("Retry-After")).toBe(wait === undefined ? null : String(wait));
    return reply as { refusal: string; retryAfterSeconds?: number };
  };

  it("each keep to the published contract, with a whole wait of at least a second", async () => {
    const link = JSON.stringify({ link: "moxfield.com/decks/testDeck00000000000001" });
    const read = vi.spyOn(moxfield, "getMoxfieldDeck");
    let replies = 0;
    for (const [why, refusal] of Object.entries(PROBLEMS)) {
      for (const waitMs of [undefined, 1, 999, 1_000, 1_001, 60_000, 900_000, 9e12]) {
        read.mockResolvedValue({
          ok: false,
          why: why as moxfield.MoxfieldDeckProblem,
          message: "why",
          waitMs,
          sent: false,
        });
        const reply = await ask(link);
        expect(reply.refusal).toBe(refusal);
        const wait =
          why === "paused" && waitMs !== undefined ? Math.ceil(waitMs / 1_000) : undefined;
        expect(reply.retryAfterSeconds).toBe(wait);
        replies++;
      }
    }
    expect(replies).toBe(11 * 8);

    const list = '{"list":"1 Shock"}';
    const id = { "Deck-Submission-ID": "3f0f6f0a-3b1f-4a57-9d3e-0a4b5c6d7e8f" };
    const answers = (rows: unknown) => ({ transaction: async () => rows }) as unknown as Db;
    const down = { transaction: () => Promise.reject(new Error("down")) } as unknown as Db;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const refusals = [
      ask("not json"),
      ask("{}"),
      ask('{"list":"1 Shock","link":"x"}'),
      ask('{"list":"1 Shock","mode":"other"}'),
      ask(list, { headers: { "Deck-Submission-ID": "not one" } }),
      ask(link, { headers: { ...id, "Deck-Submission-Attempt": "recovery" } }),
    ].map(async (one) => (await one).refusal);
    expect(new Set(await Promise.all(refusals))).toEqual(new Set(["bad-request"]));
    expect((await ask(JSON.stringify({ list: "x".repeat(200_000) }))).refusal).toBe("too-large");
    expect((await ask('{"list":"1000 Shock"}')).refusal).toBe("unreadable-list");
    expect((await ask(list, { timeLimitMs: 0 })).refusal).toBe("timed-out");
    expect((await ask(list, { headers: id, db: answers([]) })).refusal).toBe("already-submitted");
    expect((await ask(list, { headers: id, db: down })).refusal).toBe("unavailable");
    expect(inContract("POST /api/deck", 503, await unrecorded().response.json())).toBeTruthy();
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "another");
    expect((await ask(list)).refusal).toBe("unavailable");
  });

  it("use the boards, modes and statuses the contract lists, and no others", () => {
    const { mode, include } = deckRequest.shape;
    expect(mode.unwrap().options).toEqual([...PRINTING_MODES]);
    expect(include.unwrap().element.options).toEqual([...OPTIONAL_SECTIONS]);
    expect(Object.keys(RESPONSES["POST /api/deck"])).toEqual([
      "200",
      "400",
      "404",
      "409",
      "413",
      "502",
      "503",
    ]);
  });
});
