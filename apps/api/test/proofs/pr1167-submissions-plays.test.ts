import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDbs, getDb } from "@/db/client";
import type { Db } from "@/db/query";
import { RequestLine } from "@/db/request-line";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetSubmissionSweep, submissionAttempt } from "@/lib/deck/submission-claims";
import type { MoxfieldAnswer } from "@/lib/http-client/moxfield";
import { callMoxfield, resetMoxfieldGate } from "@/lib/moxfield/gate";
import { waitOnSetTimeout } from "./deck-explore";
import { type Event, everyOrder, type Play, turns } from "./every-order";
import { fakeClock, resetDeckLine, timeLeft, type Waits } from "./pr1167-submissions-clock";
import { holdMoxfield, restoreMoxfield } from "./pr1167-submissions-posts";

// The parts a deck submission runs through (#1167), each on its own in every order of its events.
// LCB_PROOFS=full plays more of them.

const full = process.env.LCB_PROOFS === "full";
// Vitest's 5 s is too short for this on a busy machine.
vi.setConfig({ testTimeout: 60_000 });
const dialect = new PgDialect();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const LINE = Symbol.for("localcardboard.deckRequests");
const SWEEP = Symbol.for("localcardboard.deckSubmissionSweep");
const globals = globalThis as unknown as Record<symbol, unknown>;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetDeckSubmissions();
  resetSubmissionSweep();
  resetMoxfieldGate();
  resetDeckLine();
});

/** Plays every order of a play's events, and fails on the first broken law with its steps. */
const holds = <P extends Play & { broken(over: boolean): string[] }>(start: () => P) =>
  everyOrder(start, (play, steps, over) => {
    const broken = play.broken(over);
    if (broken.length > 0) expect(broken, steps.join("\n")).toEqual([]);
  });

describe("the line for a deck place", () => {
  type State = "new" | "waiting" | "holding" | "over";

  // Players come, wait, leave, get a place and give it back, and time passes.
  class Line implements Play {
    private readonly line: RequestLine;
    private readonly state: State[];
    private readonly leaving: AbortController[];
    private refused = 0;

    constructor(
      players: number,
      private readonly places: number,
      private readonly longest: number,
      private ticks: number,
    ) {
      vi.clearAllTimers();
      this.line = new RequestLine(longest, 200);
      this.state = Array.from({ length: players }, () => "new");
      this.leaving = this.state.map(() => new AbortController());
    }

    private count = (state: State) => this.state.filter((each) => each === state).length;

    private come(player: number) {
      if (this.line.take(this.places)) {
        this.state[player] = "holding";
        return;
      }
      // Two waits and a bit, so a wait can end between two others and before the line stalls.
      const until = performance.now() + 250;
      const place = this.line.wait(this.leaving[player]!.signal, until);
      if (place === false) {
        this.refused = this.count("waiting") < this.longest ? this.refused + 1 : this.refused;
        this.state[player] = "over";
        return;
      }
      this.state[player] = "waiting";
      void place.then((admitted) => (this.state[player] = admitted ? "holding" : "over"));
    }

    events(): Event[] {
      const events: Event[] = [];
      const next = this.state.indexOf("new");
      if (next >= 0) events.push({ name: `${next} comes`, run: () => this.come(next) });
      this.state.forEach((state, player) => {
        if (state === "waiting")
          events.push({ name: `${player} leaves`, run: () => this.leaving[player]!.abort() });
        if (state === "holding")
          events.push({
            name: `${player} is done`,
            run: () => {
              this.state[player] = "over";
              this.line.release(this.places);
            },
          });
      });
      if (this.ticks > 0 && this.count("waiting") > 0)
        events.push({
          name: "100 ms pass",
          run: () => {
            this.ticks--;
            vi.advanceTimersByTime(100);
          },
        });
      return events;
    }

    settle = () => turns(1);

    broken(over: boolean): string[] {
      const { active, waiting } = this.line as unknown as { active: number; waiting: Set<unknown> };
      const broken: string[] = [];
      if (active !== this.count("holding")) broken.push("a place was lost or given twice");
      if (active > this.places) broken.push("too many places were given");
      if (waiting.size !== this.count("waiting")) broken.push("a player waits out of line");
      if (waiting.size > 0 && active < this.places)
        broken.push("a player waits beside a free place");
      if (this.refused > 0) broken.push("a player was refused while the line had room");
      if (over && active + waiting.size > 0) broken.push("the line isn't empty at the end");
      return broken;
    }
  }

  it("gives each place once, loses none, and leaves nobody waiting beside a free one", async () => {
    fakeClock();
    await holds(() => new Line(4, 1, 2, 2));
    await holds(() => new Line(4, 2, 2, 1));
  });

  it("passes over a player whose time ended, even before the timer says so", async () => {
    fakeClock();
    const line = new RequestLine(2, 200);
    line.take(1);
    const { signal } = new AbortController();
    const start = performance.now();
    const wait = (ms: number) => line.wait(signal, start + ms) as Promise<boolean>;
    const waits = [wait(100), wait(180)];
    // A busy process gets the place back at 150 ms, before its timers run.
    vi.spyOn(performance, "now").mockReturnValue(start + 150);
    line.release(1);
    expect(await Promise.all(waits)).toEqual([false, true]);
    expect(line.full(1)).toBe(true);
  });

  it.runIf(full)("does so for six players and more waits", { timeout: 600_000 }, async () => {
    fakeClock();
    await holds(() => new Line(6, 2, 3, 2));
    await holds(() => new Line(5, 1, 3, 4));
    await holds(() => new Line(7, 4, 3, 1));
  });
});

describe("the time a deck check has left", () => {
  afterEach(restoreMoxfield);

  // smt/pr1167-submissions.py proves what follows from this sum for every length.
  it("is five seconds less both waits and the claim, or none past four seconds in line", async () => {
    fakeClock();
    holdMoxfield();
    // The same cases each run: a linear congruential generator.
    let seed = 1167;
    const upTo = (most: number) =>
      Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * most);
    const sometimes = (most: number) => (upTo(3) === 0 ? 0 : 1 + upTo(most));
    const cases: Waits[] = Array.from({ length: full ? 2_000 : 60 }, () => {
      const first = sometimes(3_980);
      const upload = upTo(2) === 0 ? upTo(90) : 110 + upTo(3_000);
      const claim = upTo(2) === 0 ? undefined : upTo(990);
      const moxfield = upTo(2) === 0 ? undefined : upTo(4_900);
      // A list waits again only if its upload cost it the place.
      const again = moxfield !== undefined || first === 0 || upload > 100;
      return { first, upload, claim, moxfield, second: again ? sometimes(2_500) : 0 };
    });
    let refused = 0;
    for (const waits of cases) {
      const { first, upload, second = 0, claim = 0, moxfield } = waits;
      const inLine = first + upload + (moxfield === undefined ? 0 : claim) + second;
      const left = await timeLeft(waits);
      // Whole milliseconds, and the parts of one add up.
      if (second > 0 && inLine >= 3_998) {
        if (inLine > 4_002) expect(left, JSON.stringify(waits)).toBeUndefined();
        refused++;
        continue;
      }
      const right = 5_000 - first - second - claim;
      expect(Math.abs(left! - right), JSON.stringify(waits)).toBeLessThan(2);
    }
    expect(refused).toBeGreaterThan(5);
    expect(refused).toBeLessThan(cases.length / 2);
  });
});

describe("the two deck connections", () => {
  // Checks of different decks run through the real admission and the real gate in query.ts.
  class Reads implements Play {
    private readonly line = new RequestLine(44, 200);
    private readonly reads: { begun: boolean; begin: () => void; end: () => void }[] = [];
    private sent = 0;
    private replies = 0;
    private most = 0;
    private readonly deck: Db;

    constructor(
      private readonly decks: number,
      private ticks: number,
    ) {
      vi.clearAllTimers();
      resetDeckSubmissions();
      globals[LINE] = { line: this.line, byClient: new Map() };
      const transaction = (work: (tx: Db) => Promise<unknown>) =>
        new Promise((resolve, reject) => {
          const settle = () => {
            this.reads.splice(this.reads.indexOf(read), 1);
          };
          const execute = (statement: SQL) =>
            new Promise((_, fail) => {
              // Postgres stops a read at the limit its first statement sets.
              const limitMs = Number(dialect.sqlToQuery(statement).params[0]);
              const limit = setTimeout(() => read.end(), limitMs);
              read.end = () => {
                clearTimeout(limit);
                fail(new Error("ended"));
              };
            });
          const read = {
            begun: false,
            begin: () => {
              read.begun = true;
              const done = work({ execute } as unknown as Db).finally(settle);
              done.then(resolve, reject);
            },
            end: () => {},
          };
          this.reads.push(read);
        });
      this.deck = { $client: { options: { max: 2 } }, transaction } as unknown as Db;
    }

    events(): Event[] {
      const events: Event[] = [];
      if (this.sent < this.decks)
        events.push({
          name: "a deck comes",
          run: () => {
            const list = `${++this.sent} Shock`;
            const body = JSON.stringify({ list });
            const post = new Request("http://127.0.0.1/api/deck", { method: "POST", body });
            const count = () => this.replies++;
            answerDeck(() => this.deck, post).then(count, count);
          },
        });
      this.reads.forEach((read, number) => {
        if (!read.begun) events.push({ name: `read ${number} begins`, run: read.begin });
        else events.push({ name: `read ${number} ends`, run: () => read.end() });
      });
      // Postgres answers each BEGIN before the check's time is up.
      if (this.ticks > 0 && this.reads.length > 0 && this.reads.every(({ begun }) => begun))
        events.push({
          name: "time passes",
          run: () => {
            this.ticks--;
            vi.advanceTimersToNextTimer();
          },
        });
      return events;
    }

    settle = () => turns();

    broken(over: boolean): string[] {
      const { active } = this.line as unknown as { active: number };
      const broken: string[] = [];
      this.most = Math.max(this.most, this.reads.length);
      if (this.reads.length > 2) broken.push("more than two reads at once");
      if (active > 4) broken.push("more than four checks at the gate");
      if (active < this.reads.length) broken.push("a place came back before its read ended");
      if (over && (active > 0 || this.replies !== this.decks))
        broken.push("a place never came back");
      return broken;
    }
  }

  it("serve at most four checks, each holding its place until its read ends", async () => {
    fakeClock();
    await holds(() => new Reads(3, 0));
    await holds(() => new Reads(2, 2));
  });

  it.runIf(full)("do so for four and five decks", { timeout: 600_000 }, async () => {
    fakeClock();
    await holds(() => new Reads(3, 1));
    await holds(() => new Reads(4, 0));
    await holds(() => new Reads(5, 0));
    await holds(() => new Reads(4, 1));
    await holds(() => new Reads(4, 2));
  });
});

describe("the gate in front of Moxfield", () => {
  interface Caller {
    from?: number;
    left: boolean;
    result?: { sent: boolean } | "threw";
    to?: number;
    leave: AbortController;
  }

  // Callers ask for one deck, leave, and Postgres and Moxfield answer.
  class Gate implements Play {
    private readonly callers: Caller[];
    private readonly slots: { reply: (slot: unknown) => void; fail: (error: Error) => void }[] = [];
    private readonly reads: ((answer: MoxfieldAnswer) => void)[] = [];
    private readonly closing: { resolve: () => void; reject: (error: Error) => void }[] = [];
    // The turn each request was sent on.
    private readonly sentAt: number[] = [];
    private clock = 0;
    private lostClaim = false;

    constructor(
      callers: number,
      private ticks: number,
    ) {
      vi.clearAllTimers();
      resetMoxfieldGate();
      this.callers = Array.from({ length: callers }, () => ({
        left: false,
        leave: new AbortController(),
      }));
    }

    private ask(caller: Caller) {
      const transaction = () => new Promise((reply, fail) => this.slots.push({ reply, fail }));
      const where = () =>
        new Promise<void>((resolve, reject) => this.closing.push({ resolve, reject }));
      const update = () => ({ set: () => ({ where }) });
      const send = () => {
        this.sentAt.push(this.clock);
        return new Promise<MoxfieldAnswer>((answer) => this.reads.push(answer));
      };
      caller.from = this.clock;
      const over = (result: Caller["result"]) => {
        caller.result = result;
        caller.to = this.clock;
      };
      callMoxfield(
        { transaction, update } as unknown as Db,
        "deck",
        send,
        caller.leave.signal,
      ).then(over, () => over("threw"));
    }

    events(): Event[] {
      const events: Event[] = [];
      const add = (name: string, run: () => void) => events.push({ name, run });
      const next = this.callers.findIndex(({ from }) => from === undefined);
      if (next >= 0) add(`${next} asks`, () => this.ask(this.callers[next]!));
      this.callers.forEach((caller, number) => {
        if (caller.from === undefined || caller.result || caller.left) return;
        add(`${number} leaves`, () => {
          caller.left = true;
          caller.leave.abort();
        });
      });
      const [slot] = this.slots;
      if (slot) {
        const answer = (run: () => void) => () => {
          this.slots.shift();
          run();
        };
        add(
          "a slot is given",
          answer(() => slot.reply({ ok: true, lease: "lease" })),
        );
        add(
          "links are paused",
          answer(() => slot.reply({ ok: false, why: "paused", waitMs: 1_000 })),
        );
        add(
          "the slot's answer is lost",
          answer(() => {
            this.lostClaim = true;
            slot.fail(new Error("lost"));
          }),
        );
      }
      const [read] = this.reads;
      if (read) add("Moxfield answers", () => (this.reads.shift(), read({ kind: "not-found" })));
      const [closing] = this.closing;
      if (closing) {
        add("the slot's end is stored", () => (this.closing.shift(), closing.resolve()));
        add(
          "storing the slot's end fails",
          () => (this.closing.shift(), closing.reject(new Error("lost"))),
        );
      }
      if (this.ticks > 0 && vi.getTimerCount() > 0)
        add("time passes", () => {
          this.ticks--;
          vi.advanceTimersToNextTimer();
        });
      return events.map(({ name, run }) => ({
        name,
        run: () => {
          this.clock++;
          run();
        },
      }));
    }

    settle = () => turns(2);

    broken(over: boolean): string[] {
      const broken: string[] = [];
      for (const { from, to, result, left } of this.callers) {
        if (over && !result) broken.push("a caller got no answer");
        // Only losing the claim's answer may fail a call. Failing to store its end never does.
        if (result === "threw" && !this.lostClaim) broken.push("a caller lost its answer");
        if (!result || result === "threw") continue;
        const sent = this.sentAt.some((at) => at >= from! && at <= to!);
        if (sent && !result.sent) broken.push("a caller was told nothing was sent, but it was");
        const aborted = (result as { kind?: string }).kind === "aborted";
        if (aborted && !left) broken.push("a caller still waiting was told the read stopped");
      }
      return broken;
    }
  }

  let restoreWaits: () => void;
  beforeEach(() => void (restoreWaits = waitOnSetTimeout()));
  afterEach(() => restoreWaits());

  it("says nothing was sent only to a caller for whom nothing was", async () => {
    fakeClock();
    await holds(() => new Gate(2, 1));
  });

  it.runIf(full)("does so for three callers", { timeout: 600_000 }, async () => {
    fakeClock();
    await holds(() => new Gate(3, 1));
  });
});

describe("the sweep of old submission IDs", () => {
  // One process claims IDs and sweeps, on a table that keeps only whether each ID expired.
  class Sweeps implements Play {
    private readonly table = new Map<string, "fresh" | "expired">();
    private readonly open: {
      name: string;
      run: () => unknown[];
      reply: (rows: unknown[]) => void;
      lose: (error: Error) => void;
    }[] = [];
    private readonly db: Db;
    private readonly replies: { name: string; reply: () => void; lose: () => void }[] = [];
    private made = 0;
    // How many replies can still be lost after their statement ran.
    private losses = 1;

    constructor(
      private readonly ids: number,
      private sweeps: number,
      private days: number,
      connections = 1,
    ) {
      vi.clearAllTimers();
      delete globals[SWEEP];
      const execute = (query: SQL) => {
        const { sql: text, params } = dialect.sqlToQuery(query);
        if (text.startsWith("SELECT set_config")) return Promise.resolve([]);
        return new Promise((reply, lose) => {
          const id = String(params[0]);
          const [name, run] = text.startsWith("INSERT")
            ? [`claim ${id.slice(-1)}`, () => this.claim(id)]
            : text.startsWith("WITH")
              ? ["the sweep's delete", () => this.sweep()]
              : ["the sweep's last look", () => [...this.table.keys()].slice(0, 1)];
          this.open.push({ name, run, reply, lose });
        });
      };
      const transaction = (work: (tx: Db) => Promise<unknown>) =>
        work({ execute } as unknown as Db);
      const options = { max: connections };
      this.db = { $client: { options }, transaction } as unknown as Db;
    }

    private claim(id: string) {
      if (this.table.get(id) === "fresh") return [];
      this.table.set(id, "fresh");
      return [1];
    }

    private sweep() {
      const expired = [...this.table].filter(([, state]) => state === "expired");
      for (const [id] of expired) this.table.delete(id);
      return [{ n: expired.length }];
    }

    events(): Event[] {
      const events: Event[] = [];
      const add = (name: string, run: () => void) => events.push({ name, run });
      if (this.made < this.ids)
        add("an ID comes", () => {
          const id = `11111111-1111-4111-8111-00000000000${++this.made}`;
          void submissionAttempt(() => this.db, id, { recovery: false }).claim();
        });
      // The statement takes effect, then its reply comes.
      this.open.forEach(({ name, run, reply, lose }, number) =>
        add(`${name} runs`, () => {
          this.open.splice(number, 1);
          const rows = run();
          const lost = Object.assign(new Error("lost"), { code: "CONNECTION_CLOSED" });
          this.replies.push({ name, reply: () => reply(rows), lose: () => lose(lost) });
        }),
      );
      this.replies.forEach(({ name, reply, lose }, number) => {
        add(`${name} is answered`, () => {
          this.replies.splice(number, 1);
          reply();
        });
        if (this.losses > 0)
          add(`${name}'s reply is lost`, () => {
            this.losses--;
            this.replies.splice(number, 1);
            lose();
          });
      });
      if (this.days > 0 && this.table.size > 0)
        add("a day passes", () => {
          this.days--;
          for (const id of this.table.keys()) this.table.set(id, "expired");
        });
      if (this.sweeps > 0 && vi.getTimerCount() > 0 && this.idle())
        add("ten minutes pass", () => {
          this.sweeps--;
          vi.advanceTimersByTime(10 * 60_000);
        });
      return events;
    }

    private idle = () => this.open.length + this.replies.length === 0;

    settle = () => turns(2);

    broken(over: boolean): string[] {
      // While a statement is open, its reply still plans or ends a sweep. With none open, the
      // only timer there can be is the next sweep's.
      if (this.idle() && this.table.size > 0 && vi.getTimerCount() === 0)
        return ["an ID is left with no sweep planned"];
      if (over && !this.idle()) return ["a statement never ended"];
      return [];
    }
  }

  it("is planned while an ID is in the table, whatever comes between", async () => {
    fakeClock();
    await holds(() => new Sweeps(2, 1, 1));
  });

  it.runIf(full)("is planned for three IDs and three sweeps", { timeout: 600_000 }, async () => {
    fakeClock();
    await holds(() => new Sweeps(3, 3, 2));
  });

  it("needs the one connection of the claims pool", async () => {
    fakeClock();
    // Two connections let a claim land between the sweep's last look and its reply.
    await expect(holds(() => new Sweeps(2, 1, 1, 2))).rejects.toMatchObject({
      actual: ["an ID is left with no sweep planned"],
    });
    vi.stubEnv("DATABASE_URL", "postgres://127.0.0.1/unused");
    expect(getDb("claims").$client.options.max).toBe(1);
    await closeDbs();
  });
});
