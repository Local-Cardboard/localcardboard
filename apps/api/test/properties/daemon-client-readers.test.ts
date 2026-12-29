import { AsyncLocalStorage } from "node:async_hooks";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { searchWithDaemon } from "@/db/search/daemon-search";
import { answerSearch } from "@/db/search/search-endpoint";
import { suggestFromDaemon } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import {
  finish,
  OTHER,
  publicationDb,
  publicationOf,
  PUBLISHED,
  repliesOf,
  scriptReaders,
  type Move,
  type Publication,
  type Sent,
} from "./daemon-client-readers";
import { runs } from "./runs";

const PRIMARY = "@primary";
const STANDBY = "@standby";
const published = publicationDb(() => publicationOf(PUBLISHED));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});

afterEach(() => {
  closeSearchDaemons();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function configure(readers: number, fallback: "postgres" | "off", name = "") {
  vi.stubEnv("LCB_SEARCH_SOCKET", PRIMARY + name);
  vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", readers === 2 ? STANDBY + name : "");
  vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
}

// Starts a run with new clients. The slower daemon of a pair can still be working when a
// request ends, so drop what an earlier run left waiting.
function startRun(readers: number, fallback: "postgres" | "off") {
  closeSearchDaemons();
  vi.clearAllTimers();
  configure(readers, fallback);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("a request to one or two search daemons with Postgres behind them", () => {
  // Ask a reader for a heartbeat after 100 ms, and give it 50 ms to send one.
  const FIND_SILENT_MS = 150;
  const HEAD_START_MS = 50;
  const TRY_AGAIN_MS = 1_000;

  type Reader =
    | { kind: "answers"; afterMs: number; heartbeatMs: number; silentFrom: number }
    | { kind: "offline" };
  const reader: fc.Arbitrary<Reader> = fc.oneof(
    {
      arbitrary: fc.record({
        kind: fc.constant("answers" as const),
        afterMs: fc.oneof(
          fc.integer({ min: 0, max: 90 }),
          fc.constantFrom(99, 101, 149, 151),
          fc.integer({ min: 0, max: 2_000 }),
        ),
        heartbeatMs: fc.integer({ min: 0, max: 45 }),
        silentFrom: fc.oneof(
          fc.constant(0),
          fc.constant(Infinity),
          fc.integer({ min: 0, max: 2_500 }),
        ),
      }),
      weight: 6,
    },
    { arbitrary: fc.constant({ kind: "offline" as const }), weight: 1 },
  );
  const request = fc.record({
    at: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 4_000 })),
    // Even, as the fake clock drops the half millisecond a daemon's share could end on.
    limitMs: fc.oneof(
      fc.integer({ min: 25, max: 500 }).map((half) => 2 * half),
      fc.constantFrom(200, 298, 300, 302, 1_000, 5_000),
    ),
    // A search reads the daemon's tables first, a suggestion doesn't.
    search: fc.boolean(),
  });
  const plan = fc.record({
    readers: fc.array(reader, { minLength: 1, maxLength: 2 }),
    requests: fc.array(request, { minLength: 1, maxLength: 12 }),
  });

  it("loses at most 150 ms to each silent daemon, asks it once a second, and keeps one that still answers (#1005, #1132)", async () => {
    const replies = repliesOf(PUBLISHED);
    const asking = new AsyncLocalStorage<number>();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await fc.assert(
      fc.asyncProperty(plan, async ({ readers, requests }) => {
        startRun(readers.length, "postgres");
        const start = performance.now();
        const askedBy: (Sent & { by: number })[] = [];
        const move = (sent: Sent): Move => {
          const at = sent.at - start;
          askedBy.push({ ...sent, at, by: asking.getStore()! });
          const each = readers[sent.address === PRIMARY ? 0 : 1]!;
          if (each.kind === "offline") return { afterMs: 0, error: "offline" };
          if (at >= each.silentFrom) return "silent";
          const afterMs = sent.op === "stats" ? each.heartbeatMs : each.afterMs;
          return { afterMs, reply: replies[sent.op]! };
        };
        scriptReaders(move);
        const ends: { by: "daemon" | "Postgres"; tookMs: number }[] = [];
        const ask = async ({ at, limitMs, search }: (typeof requests)[number], k: number) => {
          await wait(at);
          const deadline = performance.now() + limitMs;
          const page = { text: "sol ring", page: 1, pageSize: 1 };
          const found = await (search
            ? searchWithDaemon(published, page, [], deadline)
            : suggestFromDaemon(published, "sol ring", deadline));
          ends[k] = {
            by: found ? "daemon" : "Postgres",
            tookMs: performance.now() - (deadline - limitMs),
          };
        };
        await finish(Promise.all(requests.map((each, k) => asking.run(k, () => ask(each, k)))));

        const isSilent = (each: Reader, at: number) =>
          each.kind === "answers" && at >= each.silentFrom;
        for (const [k, { at, limitMs, search }] of requests.entries()) {
          const { by, tookMs } = ends[k]!;
          // Silent, with no reply on its way to an earlier request.
          const quiet = (each: Reader) =>
            isSilent(each, at) &&
            each.kind === "answers" &&
            (each.silentFrom === 0 || at >= each.silentFrom + 2 * each.afterMs);
          if (readers.every((each) => each.kind === "offline" || quiet(each))) {
            const silent = readers.filter(quiet).length;
            expect(by).toBe("Postgres");
            expect(tookMs).toBeLessThanOrEqual(silent * FIND_SILENT_MS + 1);
          }
          const quick = readers.flatMap((each) =>
            each.kind === "answers" && each.afterMs <= 60 && each.silentFrom === Infinity
              ? [each.afterMs * (search ? 2 : 1)]
              : [],
          );
          if (quick.length > 0 && limitMs >= 1_000) {
            expect(by).toBe("daemon");
            expect(tookMs).toBeLessThanOrEqual(Math.max(...quick) + HEAD_START_MS + 1);
          }
          const [only, second] = readers;
          if (!second && only!.kind === "answers" && only!.silentFrom === Infinity && !search) {
            // Half the time is Postgres's. A slow reader that sends its heartbeat keeps the rest.
            const share = limitMs / 2;
            if (Math.abs(only!.afterMs - share) >= 1)
              expect({ by, tookMs }).toEqual({
                by: only!.afterMs < share ? "daemon" : "Postgres",
                tookMs: Math.min(only!.afterMs, share),
              });
          }
        }
        for (const [k, each] of readers.entries()) {
          const asked = askedBy.filter(
            ({ address, at }) => address === (k === 0 ? PRIMARY : STANDBY) && isSilent(each, at),
          );
          // It is found silent by the first request it never answers. A shorter request can run
          // out of time just as the heartbeat does.
          const heartbeat = asked.find(
            ({ op, by }) =>
              op === "stats" && requests[by]!.limitMs >= 400 && isSilent(each, requests[by]!.at),
          );
          if (!heartbeat) continue;
          const later = asked.filter(({ by }) => requests[by]!.at > heartbeat.at + 50);
          for (const [i, { at }] of later.entries())
            expect(at - (later[i - 1] ?? heartbeat).at).toBeGreaterThanOrEqual(TRY_AGAIN_MS - 1);
        }
      }),
      {
        ...runs(150),
        examples: [
          [
            {
              readers: [{ kind: "answers", afterMs: 5, heartbeatMs: 5, silentFrom: 0 }],
              requests: [{ at: 0, limitMs: 5_000, search: true }],
            },
          ],
        ],
      },
    );
  });
});

describe("a search or suggestion while the daemon or Postgres is failing", () => {
  const TEXT = "bolt-typed-by-a-player";
  const SECRET = "s3cret-host";
  const ORIGIN = "http://127.0.0.1";
  const MINUTE = 60_000;

  const outage = (code: string, extra: object = {}) =>
    new Error(`Failed query for ${SECRET}`, {
      cause: Object.assign(new Error(`${SECRET} refused`), { code, ...extra }),
    });
  const everyOp = (reply: Record<string, unknown>) => () => ({ afterMs: 3, reply });
  const good = repliesOf(PUBLISHED);
  const answer = ({ op }: Sent): Move => ({ afterMs: 1, reply: good[op]! });

  // Each way to fail, and what the log must say about it.
  interface Cause {
    move?: (sent: Sent) => Move;
    read?: () => Publication | undefined;
    says: RegExp;
    // Postgres refused the connection, so each refusal is logged with its code.
    code?: string;
    // Only a pair of daemons shares its time with Postgres and so can run out of its part.
    paired?: true;
  }
  const lost = (code: string, extra?: object): Cause => ({
    read: () => {
      throw outage(code, extra);
    },
    says: /^couldn't read the search publication$/,
    code,
  });
  const causes: Record<string, Cause> = {
    "missing daemon": {
      move: () => ({ afterMs: 0, error: "can't reach the search daemon (ENOENT)" }),
      says: /^can't reach the search daemon \(ENOENT\)$/,
    },
    "dropped connection": {
      move: () => ({ afterMs: 20, error: "the search daemon closed the connection" }),
      says: /^the search daemon closed the connection$/,
    },
    "daemon from another release": {
      move: ({ op }) => ({ afterMs: 1, reply: { ...good[op], messages: 0 } }),
      says: /^the search daemon comes from another release$/,
    },
    "silent daemon": {
      move: () => "silent",
      says: /^the search daemon (?:stopped answering|didn't (?:answer|send its tables) in \d+ ms)$/,
    },
    "daemon out of time": {
      move: everyOp({ ok: false, timedOut: true, error: "timed out" }),
      says: /^the search daemon ran out of time$/,
      paired: true,
    },
    "refused request": {
      move: everyOp({ ok: false, error: "unknown op" }),
      says: /^the search daemon refused (?:meta|suggest): unknown op$/,
    },
    "unreadable reply": {
      move: (sent) =>
        sent.op === "meta" ? answer(sent) : { afterMs: 1, reply: { rows: [], areaShops: [] } },
      says: /^the search daemon sent a (?:suggest reply this code can't read|page without printing images)$/,
    },
    "other snapshot": {
      move: ({ op }) => ({
        afterMs: 1,
        reply: op === "meta" ? repliesOf(OTHER).meta! : { ok: false, error: "stale generation" },
      }),
      says: /^the search daemon is not serving the published generation$/,
    },
    "pending publication": {
      read: () => ({ ...publicationOf(PUBLISHED), revision: 8n }),
      says: /^search publication is pending or unverified$/,
    },
    "no publication": {
      read: () => undefined,
      says: /^search publication is pending or unverified$/,
    },
    "missing database": lost("3D000", { severity: "FATAL" }),
    "Postgres starting": lost("57P03", { severity: "FATAL" }),
    "Postgres full": lost("53300", { severity: "FATAL" }),
    "Postgres not answering": lost("CONNECT_TIMEOUT"),
    "Postgres refusing": lost("ECONNREFUSED", { syscall: "connect" }),
    "a query that fails": { ...lost("42P01", { severity: "ERROR" }), code: undefined },
  };

  const step = fc.record({
    cause: fc.constantFrom(...Object.keys(causes)),
    search: fc.boolean(),
    fallback: fc.constantFrom("off" as const, "off" as const, "postgres" as const),
    pause: fc.oneof(
      { arbitrary: fc.record({ ms: fc.integer({ min: 0, max: 20_000 }) }), weight: 2 },
      {
        arbitrary: fc.record({
          afterLine: fc.constantFrom(MINUTE - 1, MINUTE, MINUTE + 1),
        }),
        weight: 1,
      },
    ),
  });

  it("refuses with 503 when fallback is off, and says why: each lost Postgres connection, and a daemon's failure once a minute (#966, #978, #1162, #1167)", async () => {
    const lines: { at: number; text: string }[] = [];
    const write = (text: unknown) => void lines.push({ at: performance.now(), text: String(text) });
    vi.spyOn(console, "error").mockImplementation(write);
    vi.spyOn(console, "warn").mockImplementation(write);
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 20 }), async (steps) => {
        startRun(1, "off");
        let lastLine = -Infinity;
        for (const [k, { cause, search, fallback, pause }] of steps.entries()) {
          const { move = answer, read, says, code, paired } = causes[cause]!;
          const suggested = !search || paired;
          const gap = "ms" in pause ? pause.ms : lastLine + pause.afterLine - performance.now();
          if (Number.isFinite(gap) && gap > 0) await vi.advanceTimersByTimeAsync(gap);
          // Another daemon each time, as the client avoids one it just found silent.
          configure(paired ? 2 : 1, paired ? "postgres" : fallback, `-${k}`);
          scriptReaders(move);
          const db = publicationDb(read ?? (() => publicationOf(PUBLISHED)));
          lines.length = 0;
          let reason: string | undefined;
          if (paired || fallback === "postgres") {
            const deadline = performance.now() + (suggested ? 200 : 5_000);
            const page = { text: TEXT, page: 1, pageSize: 1 };
            const work: Promise<unknown> = suggested
              ? suggestFromDaemon(db, TEXT, deadline, 200 / 3)
              : searchWithDaemon(db, page, [], deadline);
            expect(await finish(work)).toBeUndefined();
            reason = lines[0]?.text.replace(". Trying Postgres instead (said once a minute)", "");
          } else {
            const url = `${ORIGIN}/api/${suggested ? "suggest" : "search"}?q=${TEXT}`;
            const { response, late } = await finish(
              answerOrRefuse(() =>
                (suggested ? answerSuggest : answerSearch)(db, new Request(url)),
              ),
            );
            expect({
              late,
              status: response.status,
              caching: response.headers.get("Cache-Control"),
              body: await response.json(),
            }).toEqual({
              late: false,
              status: 503,
              caching: "no-store",
              body: {
                ok: false,
                refusal: "unavailable",
                message: "The search daemon is unavailable right now. Try again later.",
              },
            });
            const [line] = lines;
            if (code) {
              expect(lines.map(({ text }) => text)).toEqual([
                `Search is unavailable: Postgres can't be reached (${code})`,
              ]);
              continue;
            }
            reason = line?.text
              .replace("Search is unavailable: ", "")
              .replace(" (said once a minute)", "");
          }
          const due = performance.now() - lastLine >= MINUTE;
          expect(lines).toHaveLength(due ? 1 : 0);
          if (!due) continue;
          lastLine = lines[0]!.at;
          expect(reason).toMatch(says);
          expect(lines[0]!.text).toMatch(/\(said once a minute\)$/);
          expect(lines[0]!.text).not.toContain(SECRET);
          expect(lines[0]!.text).not.toContain(TEXT);
        }
      }),
      {
        ...runs(60),
        examples: Object.keys(causes).map(
          (cause) =>
            [[{ cause, search: false, fallback: "off" as const, pause: { ms: 0 } }]] satisfies [
              object[],
            ],
        ),
      },
    );
  });
});

describe("a suggestion or search with only the daemon to answer it", () => {
  const LIMIT_MS = 200;
  const reply = fc.record({
    afterMs: fc.oneof(
      { arbitrary: fc.constantFrom(0, 100, 199, 200, 205, 249, 251, 1_199, 1_201), weight: 3 },
      { arbitrary: fc.integer({ min: 0, max: 300 }), weight: 2 },
      { arbitrary: fc.constant(Infinity), weight: 1 },
    ),
    kind: fc.constantFrom("names", "names", "timed out", "error", "stale"),
  });
  const plan = fc.record({
    search: fc.boolean(),
    primary: reply,
    standby: fc.option(reply, { nil: undefined }),
    publicationMs: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 199 })),
    // With every worker busy a lookup waits, but the daemon still says what it serves.
    running: fc.boolean(),
  });

  const silent = {
    search: false,
    primary: { afterMs: Infinity, kind: "names" as const },
    standby: undefined,
    publicationMs: 0,
  };

  it("answers within its limit and a short grace, and uses a reply that comes in that time (#1167)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const tables = repliesOf(PUBLISHED).meta!;
    const names = [{ name: "Sol Ring", face: "Sol Ring", cardKey: "sol", tier: "prefix" }];
    const replies: Record<string, Record<string, unknown>> = {
      names: {
        syntax: false,
        names,
        confident: true,
        readKeys: [],
        ...repliesOf(PUBLISHED).search,
      },
      "timed out": { ok: false, timedOut: true, error: "timed out" },
      error: { ok: false, error: "unknown op" },
      stale: { ok: false, error: "stale generation" },
    };
    await fc.assert(
      fc.asyncProperty(plan, async ({ search, primary, standby, publicationMs, running }) => {
        startRun(standby ? 2 : 1, "off");
        const sent = scriptReaders(({ address, op }) => {
          if (op === "meta") return { afterMs: 0, reply: tables };
          if (op === "stats") return running ? { afterMs: 0, reply: tables } : "silent";
          const { afterMs, kind } = address === PRIMARY ? primary : standby!;
          if (afterMs === Infinity) return "silent";
          return { afterMs: comesAfter(afterMs, kind), reply: replies[kind]! };
        });
        const db = publicationDb(async () => {
          if (publicationMs) await wait(publicationMs);
          return publicationOf(PUBLISHED);
        });
        // A daemon says it timed out only once it has used its whole limit.
        const comesAfter = (afterMs: number, kind: string) =>
          kind === "timed out" ? Math.max(afterMs, LIMIT_MS - publicationMs) : afterMs;
        const start = performance.now();
        const url = `http://127.0.0.1/api/${search ? "search" : "suggest"}?q=sol`;
        const { response, late } = await finish(
          answerOrRefuse(() =>
            search
              ? answerSearch(db, new Request(url), LIMIT_MS)
              : answerSuggest(db, new Request(url)),
          ),
        );
        const tookMs = performance.now() - start;
        const body = (await response.json()) as { ok: boolean; names?: object[] };
        const answered = search ? body.ok : (body.names ?? []).length > 0;
        const outcome = answered ? "names" : response.status === 200 ? "out of time" : "refused";

        const lastMs = LIMIT_MS + (search ? 1_000 : 50);
        expect(tookMs).toBeLessThanOrEqual(lastMs);
        for (const address of [PRIMARY, STANDBY])
          expect(
            sent.filter((each) => each.address === address && !["meta", "stats"].includes(each.op))
              .length,
          ).toBeLessThanOrEqual(primary.kind === "stale" || standby?.kind === "stale" ? 3 : 1);
        expect(late).toBe(outcome === "out of time");
        if (outcome === "out of time")
          expect(response.headers.get("Cache-Control")).toBe("no-store");

        const arrivesMs = publicationMs + comesAfter(primary.afterMs, primary.kind);
        // Skip a reply that arrives in the same millisecond as the wait ends.
        if (arrivesMs === lastMs) return;
        if (primary.kind === "names" && arrivesMs < LIMIT_MS) expect(outcome).toBe("names");
        if (standby || (search && primary.kind === "stale")) return;
        const wanted =
          arrivesMs > lastMs
            ? running
              ? "out of time"
              : "refused"
            : primary.kind === "names"
              ? "names"
              : primary.kind === "timed out" || arrivesMs >= LIMIT_MS
                ? "out of time"
                : "refused";
        expect({ outcome, tookMs }).toEqual({
          outcome: wanted,
          tookMs: Math.min(arrivesMs, lastMs),
        });
      }),
      {
        ...runs(200),
        examples: [[{ ...silent, running: true }], [{ ...silent, running: false }]],
      },
    );
  });
});

describe("the daemon's tables", () => {
  const page = { text: "sol ring", page: 1, pageSize: 1 };
  const generation: fc.Arbitrary<unknown> = fc.constantFrom(
    ...[PUBLISHED, OTHER, PUBLISHED.toUpperCase(), PUBLISHED.slice(1), `${PUBLISHED}a`],
    ...[`${PUBLISHED}\n`, "", "undefined", null, undefined, 1, [PUBLISHED]],
  );
  const pair = fc.oneof(
    { arbitrary: generation.map((each) => [each, each] as const), weight: 3 },
    { arbitrary: fc.tuple(generation, generation), weight: 2 },
  );

  it("are used exactly when the reply and its tables share one well-formed generation, the published one (LCB-302)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const shapes = fc.constantFrom("object", "object", "object", "missing", "null", "text");
    await fc.assert(
      fc.asyncProperty(pair, shapes, fc.boolean(), async ([named, inMeta], shape, off) => {
        startRun(1, off ? "off" : "postgres");
        const good = repliesOf(PUBLISHED);
        let meta: Record<string, unknown> = {
          generation: named,
          meta: {
            object: { ...(good.meta!.meta as object), generation: inMeta },
            missing: undefined,
            null: null,
            text: "tables",
          }[shape],
        };
        scriptReaders(({ op }) => ({ afterMs: 1, reply: op === "meta" ? meta : good[op]! }));
        // Publish what the tables call themselves where a row can hold it, so only the check
        // of the reply can refuse them.
        let row = typeof inMeta === "string" && inMeta ? inMeta : PUBLISHED;
        const db = publicationDb(() => publicationOf(row));
        const search = () =>
          finish(searchWithDaemon(db, page, [], performance.now() + 2_000)).then(
            (found) => (found ? "used" : "left to Postgres"),
            (error: Error) => error.message,
          );
        const usable =
          shape === "object" &&
          named === inMeta &&
          typeof named === "string" &&
          named.length === 64 &&
          [...named].every((digit) => "0123456789abcdef".includes(digit));
        const refused = off
          ? "the search daemon sent tables with a bad generation"
          : "left to Postgres";
        expect(await search()).toBe(usable ? "used" : refused);
        // Bad tables aren't kept.
        row = PUBLISHED;
        meta = good.meta!;
        expect(await search()).toBe("used");
      }),
      {
        ...runs(150),
        examples: [
          [[OTHER, PUBLISHED], "object", true],
          [[1, 1], "object", true],
          [[PUBLISHED.toUpperCase(), PUBLISHED.toUpperCase()], "object", true],
          [[PUBLISHED, PUBLISHED], "missing", true],
        ],
      },
    );
  });
});

describe("a daemon's answer", () => {
  const GENERATIONS = [PUBLISHED, OTHER, "ef".repeat(32)];
  const which = fc.nat({ max: GENERATIONS.length - 1 });
  const step = fc.record({
    afterMs: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 40 })),
    event: fc.oneof(
      { arbitrary: fc.record({ ask: fc.constantFrom("search", "suggest") }), weight: 6 },
      { arbitrary: fc.record({ publish: which }), weight: 2 },
      { arbitrary: fc.record({ reload: which, reader: fc.nat({ max: 1 }) }), weight: 2 },
      { arbitrary: fc.constantFrom({ commit: true }, { restart: true }), weight: 1 },
    ),
  });
  const plan = fc.record({
    readers: fc.integer({ min: 1, max: 2 }),
    replyMs: fc.integer({ min: 0, max: 20 }),
    steps: fc.array(step, { minLength: 2, maxLength: 20 }),
  });

  it("is used only from the generation published when the player asked, with no import pending (#966)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await fc.assert(
      fc.asyncProperty(plan, async ({ readers, replyMs, steps }) => {
        startRun(readers, "postgres");
        const row = publicationOf(GENERATIONS[0]!);
        const serving = [GENERATIONS[0]!, GENERATIONS[0]!];
        let changes = 0;
        scriptReaders(({ address, op, body }) => {
          const generation = serving[address === PRIMARY ? 0 : 1]!;
          // As the daemon's check_generation: a request that names no snapshot gets any.
          if (body.gen !== undefined && body.gen !== generation)
            return { afterMs: replyMs, reply: { ok: false, error: "stale generation" } };
          const reply = {
            ...repliesOf(generation)[op],
            ...(op === "search" && { total: GENERATIONS.indexOf(generation) }),
            ...(op === "suggest" && { names: [{ name: generation }] }),
          };
          return { afterMs: replyMs, reply };
        });
        const asked: Promise<void>[] = [];
        const ask = async (op: string) => {
          let pending!: boolean, expected!: string, before!: number, ready!: boolean;
          const db = publicationDb(() => {
            pending = row.revision !== row.publishedRevision;
            expected = row.generation!;
            before = changes;
            ready = serving.slice(0, readers).every((each) => each === expected);
            return { ...row };
          });
          // Short enough that a pair doesn't wait for a stock import to be published.
          const deadline = performance.now() + 1_000;
          const page = { text: "sol ring", page: 1, pageSize: 1 };
          const found =
            op === "search"
              ? await searchWithDaemon(db, page, [], deadline)
              : await suggestFromDaemon(db, "sol ring", deadline);
          if (found && "total" in found) expect(GENERATIONS[found.total]).toBe(expected);
          else if (found) expect(found).toMatchObject({ names: [{ name: expected }] });
          if (pending) expect(found).toBeUndefined();
          else if (ready && before === changes) expect(found).toBeDefined();
        };
        for (const { afterMs, event } of steps) {
          if (afterMs) await vi.advanceTimersByTimeAsync(afterMs);
          if ("ask" in event) {
            const work = ask(event.ask);
            work.catch(() => {});
            asked.push(work);
            continue;
          }
          changes++;
          if ("commit" in event) row.revision++;
          else if ("publish" in event) {
            row.publishedRevision = row.revision;
            row.generation = GENERATIONS[event.publish]!;
          } else if ("reload" in event) serving[event.reader] = GENERATIONS[event.reload]!;
          else closeSearchDaemons();
        }
        await finish(Promise.all(asked));
      }),
      {
        ...runs(200),
        examples: [
          [
            {
              readers: 1,
              replyMs: 0,
              steps: [
                { afterMs: 0, event: { ask: "search" } },
                { afterMs: 5, event: { publish: 1 } },
                { afterMs: 5, event: { ask: "search" } },
                { afterMs: 5, event: { ask: "suggest" } },
              ],
            },
          ],
        ],
      },
    );
  });
});
