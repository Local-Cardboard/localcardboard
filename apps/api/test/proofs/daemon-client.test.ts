// Claims: whatever the search daemon and its standby do, a lookup ends by the player's
// deadline, or with the fallback off by the deadline and the daemon's grace. It is called too
// slow early only when the daemon itself gave up. A silent or hung daemon leaves Postgres at
// least half of the time. A recovered primary is asked again and leads.
// Bounds: every pair of the behaviours listed below, then a lookup once both readers are well.
// LCB_PROOFS=full tries reply times on both sides of each of the client's own waits.
// Stands for: src/db/search/daemon-client.ts, daemon-connection.ts and daemon-search.ts
// (Query.run), run on the clock of virtual-loop.ts.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as connection from "@/db/search/daemon-connection";
import { closeSearchDaemons, publishedGeneration } from "@/db/search/daemon-client";
import { searchWithTimeLimit } from "@/db/search/engine";
import { suggestFromDaemon } from "@/db/search/suggest";
import {
  answered,
  REFUSALS,
  standInDatabase,
  standInReader,
  type Publication,
} from "./stand-in-search";
import { VirtualLoop, type Plan, type Reader, type Request, type Settled } from "./virtual-loop";

const full = process.env.LCB_PROOFS === "full";

const loop = new VirtualLoop();
let shortestWait = Infinity;

beforeAll(() => {
  loop.install();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { within } = connection;
  vi.spyOn(connection, "within").mockImplementation((promise, waitMs, late) => {
    shortestWait = Math.min(shortestWait, waitMs);
    return within(promise, waitMs, late);
  });
});

afterAll(() => {
  vi.restoreAllMocks();
  loop.restore();
});

beforeEach(() => {
  shortestWait = Infinity;
});

afterEach(() => {
  closeSearchDaemons();
  vi.unstubAllEnvs();
});

// Ends one try, so nothing of it is left for the next.
async function atRest() {
  closeSearchDaemons();
  await loop.pass(loop.now + 10_000);
  loop.sockets.length = 0;
  vi.mocked(connection.within).mockClear();
  vi.mocked(console.warn).mockClear();
}

type Lookup = { does: "answer" | keyof typeof REFUSALS | "close" | "silent"; after: number };
interface Behaviour {
  up: boolean;
  meta: number | undefined;
  stats: number | undefined;
  lookup: Lookup;
}

function readerThat({ up, meta, stats, lookup }: Behaviour): Reader {
  const at = (after: number | undefined, op: string) =>
    after === undefined ? undefined : answered(op, after);
  const plan = ({ op, timeLimitMs }: Request): Plan | undefined => {
    if (op === "meta") return at(meta, op);
    if (op === "stats") return at(stats, op);
    if (lookup.does === "silent") return undefined;
    if (lookup.does === "answer") return answered(op, lookup.after);
    if (lookup.does === "close") return { after: lookup.after, body: "close" };
    const after = lookup.does === "timed out" ? timeLimitMs! : lookup.after;
    return { after, body: REFUSALS[lookup.does] };
  };
  return standInReader(plan, up);
}

const well: Behaviour = { up: true, meta: 0, stats: 1, lookup: { does: "answer", after: 0 } };
const down: Behaviour = { ...well, up: false };

function behaviours(lookups: Lookup[], stats: Behaviour["stats"][], metas: Behaviour["meta"][]) {
  const running = lookups.flatMap((lookup) =>
    stats.flatMap((answers) => metas.map((meta) => ({ up: true, meta, stats: answers, lookup }))),
  );
  return [down, ...running];
}

const at = (does: Lookup["does"], ...times: number[]) => times.map((after) => ({ does, after }));
const FEW = behaviours(
  [
    ...at("answer", 0, 160),
    ...at("stale", 0),
    ...at("close", 60),
    ...at("timed out", 0),
    ...at("silent", 0),
  ],
  [1, undefined],
  [0],
);
// The client waits 17, 33, 50, 67, 100 and 150 ms and half of what is left.
const MANY = behaviours(
  [
    ...at("answer", 0, 16, 34, 49, 51, 66, 99, 101, 149, 151, 2_499, 2_501),
    ...at("busy", 0, 49, 51, 101),
    ...at("stale", 0, 49, 101),
    ...at("close", 0, 60, 120),
    ...at("timed out", 0),
    ...at("silent", 0),
  ],
  [1, 49, 51, undefined],
  [0, 60, undefined],
);

const ROUTES = {
  search: {
    limit: 5_000,
    grace: 1_000,
    look: (deadline: number) =>
      searchWithTimeLimit(standInDatabase(), { text: "bolt" }, deadline - loop.now, () => {
        return "postgres" as const;
      }).then((result) => {
        if (result === "postgres") return result;
        return result.ok ? "daemon" : result.refusal;
      }),
  },
  suggestion: {
    limit: 200,
    grace: 50,
    look: (deadline: number) =>
      suggestFromDaemon(standInDatabase(), "bolt", deadline, 200 / 3).then((names) =>
        names ? "daemon" : "postgres",
      ),
  },
} as const;
type Route = keyof typeof ROUTES;

function serve(primary: Behaviour, standby: Behaviour | undefined, fallback: string) {
  const readers = [readerThat(primary), standby && readerThat(standby)] as const;
  loop.readers.set("\0primary", readers[0]);
  if (readers[1]) loop.readers.set("\0standby", readers[1]);
  vi.stubEnv("LCB_SEARCH_SOCKET", "@primary");
  vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby ? "@standby" : "");
  vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
  return readers;
}

const timedOut = ({ value, error }: Settled<string>) =>
  value === "timed-out" ||
  (error !== undefined && (error as Error).constructor.name === "DeadlineExceeded");

async function lookUpTwice(
  route: Route,
  fallback: string,
  primary: Behaviour,
  standby: Behaviour | undefined,
) {
  const { limit, grace, look } = ROUTES[route];
  const label = JSON.stringify({ route, fallback, primary, standby });
  serve(primary, standby, fallback);
  const deadline = loop.now + limit;
  const first = await loop.settle(look(deadline));

  if (first.pending) throw new Error(`never ends: ${label}`);
  const latest = fallback === "off" ? deadline + grace : deadline;
  if (first.at > latest) throw new Error(`ends ${first.at - deadline} ms late: ${label}`);
  const daemonGaveUp = [primary, standby].some((reader) => reader?.lookup.does === "timed out");
  if (timedOut(first) && first.at < deadline && !daemonGaveUp) {
    throw new Error(`too slow ${deadline - first.at} ms early: ${label}`);
  }
  if (first.value === "postgres" && fallback === "off") throw new Error(`fell back: ${label}`);

  // Whatever the first lookup left waiting has marked its reader by now.
  await loop.pass(first.at + limit + 1_000 + 1);
  const recovered = serve(well, standby && well, fallback);
  const second = await loop.settle(look(loop.now + limit));
  if (second.value !== "daemon") throw new Error(`no recovery, ${second.value}: ${label}`);
  if (recovered[0].received.length === 0) throw new Error(`primary forgotten: ${label}`);
  await atRest();
  return first;
}

describe("a lookup through the search daemon", () => {
  const cases = (["search", "suggestion"] as const).flatMap((route) =>
    (["postgres", "off"] as const).map((fallback) => [route, fallback] as const),
  );

  async function everyPair(route: Route, fallback: string, each: Behaviour[]) {
    let tried = 0;
    for (const primary of each) {
      for (const standby of [undefined, ...each]) {
        await lookUpTwice(route, fallback, primary, standby);
        tried++;
      }
    }
    expect(tried).toBe(each.length * (each.length + 1));
    expect(shortestWait).toBeGreaterThan(0);
    expect(shortestWait).toBeLessThan(5_000);
  }

  it.each(cases)("ends on time and recovers, for a %s with the fallback %s", (route, fallback) =>
    everyPair(route, fallback, FEW),
  );

  it.runIf(full).each(cases)(
    "ends on time and recovers for every pair of behaviours, for a %s with the fallback %s",
    (route, fallback) => everyPair(route, fallback, MANY),
    600_000,
  );
});

describe("a daemon that stops answering", () => {
  // Several slow answers in a row can leave less, as each call may take half of what is left.
  it.each([
    ["sends nothing", { meta: undefined, stats: undefined }],
    ["sends its tables alone", { stats: undefined }],
    ["gives signs of life but no tables", { meta: undefined }],
    ["gives signs of life but no answer", {}],
  ])("leaves Postgres at least half of the player's time when it %s", async (_, does) => {
    serve({ ...well, ...does, lookup: { does: "silent", after: 0 } }, undefined, "postgres");
    const deadline = loop.now + ROUTES.search.limit;
    const { value, at: ended } = await loop.settle(ROUTES.search.look(deadline));
    expect(value).toBe("postgres");
    expect(deadline - ended).toBeGreaterThanOrEqual(ROUTES.search.limit / 2);
    await atRest();
  });
});

describe("a primary that stops answering", () => {
  const SPACING = 100;
  const bad = (full ? MANY : FEW).filter(
    ({ up, lookup, stats }) => !up || lookup.does !== "answer" || (!stats && lookup.after > 100),
  );

  it("is asked again within a second of failing, or two of going quiet, and leads once well", async () => {
    for (const primary of bad) {
      const label = JSON.stringify(primary);
      const [failing] = serve(primary, well, "postgres");
      const searches = async (count: number) => {
        for (let k = 0; k < count; k++) {
          const next = loop.now + SPACING;
          const { value } = await loop.settle(ROUTES.search.look(loop.now + 5_000));
          expect(value, label).toBe("daemon");
          await loop.pass(next);
        }
      };
      const start = loop.now;
      await searches(40);
      const asked = failing.received.map(({ at }) => at).filter((at) => at <= start + 4_000);
      const gaps = [...asked, start + 4_000].map((at, k) => at - (asked[k - 1] ?? start));
      // The second runs from the failure, up to 150 ms after the client asked. A quiet reader
      // can wait two: the first retry finds it still marked quiet and puts off the next.
      const seconds = primary.up && primary.stats !== 1 ? 2_000 : 1_000;
      expect(Math.max(...gaps), label).toBeLessThanOrEqual(seconds + 150 + SPACING);

      // It restarts, so whatever it never answered ends with its connection.
      const [recovered, standby] = serve(well, well, "postgres");
      for (const socket of loop.sockets) {
        if (socket.path === "\0primary" && !socket.destroyed) socket.emit("close");
      }
      await searches(23);
      const seen = [recovered.received.length, standby!.received.length];
      await searches(3);
      expect(recovered.received.length, label).toBe(seen[0]! + 3);
      expect(standby!.received.length, label).toBe(seen[1]);
      await atRest();
    }
  });
});

describe("a deadline that passes while the client is working", () => {
  // The clock jumps past the deadline at each place the client reads it, one run each.
  const slow = { ...well, lookup: { does: "answer", after: 160 } } as const;
  const quiet = { ...well, stats: undefined, lookup: { does: "silent", after: 0 } } as const;
  const primaries: Behaviour[] = full ? FEW : [down, slow, quiet];
  it.each(["search", "suggestion"] as const)("ends a %s wherever it falls", async (route) => {
    const { limit, look } = ROUTES[route];
    let reached = 0;
    for (const fallback of ["postgres", "off"]) {
      for (const primary of primaries) {
        for (const standby of full ? [undefined, well, down] : [undefined, well]) {
          for (let nth = 0; ; nth++) {
            serve(primary, standby, fallback);
            const deadline = loop.now + limit;
            loop.jumpAtRead(nth, limit);
            const ended = await loop.settle(look(deadline).catch((error: Error) => error.message));
            const label = JSON.stringify({ route, fallback, primary, standby, nth });
            if (ended.pending) throw new Error(`never ends: ${label}`);
            // The jump can come after the wait began, which then ends on its own time.
            if (ended.at > deadline + limit + 1_000) throw new Error(`ends late: ${label}`);
            await atRest();
            if (!loop.jumped()) break;
            reached++;
          }
        }
      }
    }
    expect(reached).toBeGreaterThan(full ? 1_000 : 100);
    expect(shortestWait).toBeGreaterThan(0);
  });
});

describe("the check of a quiet reader", () => {
  // A lookup quiet for 100 ms asks the reader for a sign of life, which has 50 ms to arrive.
  const signs = Array.from({ length: full ? 61 : 7 }, (_, k) => (full ? k : 10 * k));
  const stalledAt = Array.from({ length: full ? 71 : 8 }, (_, k) => 90 + (full ? k : 10 * k));
  const lengths = full ? Array.from({ length: 200 }, (_, k) => k + 1) : [1, 30, 70, 200];
  const stalls = [undefined, ...stalledAt.flatMap((at) => lengths.map((ms) => [at, ms]))];

  it("never gives up on a reader whose sign of life arrived in time, however busy Node was", async () => {
    const quiet = { does: "answer", after: 400 } as const;
    for (const stats of signs) {
      for (const stall of stalls) {
        serve({ ...well, stats, lookup: quiet }, undefined, "postgres");
        if (stall) loop.stall(loop.now + stall[0]!, stall[1]!);
        const { value } = await loop.settle(ROUTES.search.look(loop.now + 5_000));
        const label = `sign of life after ${stats} ms, Node held up ${JSON.stringify(stall)}`;
        if (stats <= 50) expect(value, label).toBe("daemon");
        else if (!stall) expect(value, label).toBe("postgres");
        await atRest();
      }
    }
  }, 600_000);
});

describe("the wait for a pending stock publication", () => {
  const WAIT = 1_250;
  const RECHECK = 40;
  const row = (revision: bigint, published: bigint, full = 0n, name = "a"): Publication => ({
    revision,
    publishedRevision: published,
    fullRevision: full,
    generation: name === "" ? null : name.repeat(64),
  });
  const STATES = {
    "pending a": row(2n, 1n),
    "pending b": row(3n, 2n, 0n, "b"),
    "published b": row(2n, 2n, 0n, "b"),
    "pending full": row(2n, 1n, 2n),
    unverified: row(2n, 1n, 0n, ""),
  };
  type State = keyof typeof STATES;
  const names = Object.keys(STATES) as State[];

  it("ends within its wait for each generation and keeps the fallback's time", async () => {
    const changes = full ? [0, 1, 39, 40, 41, 600, 1_249, 1_250, 1_251, 1_300, 2_400] : [1, 1_250];
    let longest = 0;
    for (const limit of [200, 2_499, 2_500, 2_540, 3_000, 5_000]) {
      for (const reading of [0, 7, 300, 1_300]) {
        for (const [first, second] of changes.flatMap((a) => changes.map((b) => [a, b] as const))) {
          for (const [then, last] of names.flatMap((a) => names.map((b) => [a, b] as const))) {
            const start = loop.now;
            const deadline = start + limit;
            const seen: { at: number; generation: string | null }[] = [];
            const db = standInDatabase(async () => {
              await new Promise<void>((resolve) => loop.arrive(loop.now + reading, resolve));
              const passed = loop.now - start;
              const state = passed < first ? "pending a" : passed < first + second ? then : last;
              seen.push({ at: loop.now, generation: STATES[state].generation });
              return STATES[state];
            });
            const ended = await loop.settle(publishedGeneration(db, deadline, true));
            const label = JSON.stringify({ limit, reading, first, second, then, last });
            if (ended.pending) throw new Error(`never ends: ${label}`);
            // Only a read that itself outlasts the deadline is refused as late.
            if (ended.error && ended.at < deadline) throw new Error(`refused early: ${label}`);
            const waited = seen.length > 1;
            const left = deadline - ended.at;
            if (waited && !ended.value && left < 2 * WAIT - RECHECK - reading) {
              throw new Error(`leaves ${left} ms: ${label}`);
            }
            const generations = new Set(seen.map(({ generation }) => generation)).size;
            longest = Math.max(longest, seen.length);
            const most = generations * (WAIT + RECHECK + reading) + reading;
            if (ended.at - start > most) throw new Error(`waits too long: ${label}`);
          }
        }
      }
    }
    expect(longest).toBeGreaterThan(WAIT / RECHECK);
    expect(longest).toBeLessThanOrEqual((5_000 - 2 * WAIT) / RECHECK + 2);
  });
});
