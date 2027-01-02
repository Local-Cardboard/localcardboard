import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as card } from "@/app/api/cards/[cardKey]/route";
import { POST } from "@/app/api/deck/route";
import { GET } from "@/app/api/go/route";
import { GET as printing } from "@/app/api/printings/[printingId]/route";
import { GET as search } from "@/app/api/search/route";
import { GET as listShops } from "@/app/api/shops/route";
import { GET as suggest } from "@/app/api/suggest/route";
import { answerCard } from "@/db/card-endpoint";
import { closeDbs, getDb, type PoolName } from "@/db/client";
import { readsBefore, rows } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetSubmissionSweep } from "@/lib/deck/submission-claims";
import { getDatabaseUrl } from "@/lib/env";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import { createDevAssetsHandler } from "@/tools/dev-assets";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";
import { DECK_LINK, startMoxfieldStandIn } from "./moxfield-stand-in";
import { loadShopsWithStock, printingId } from "./search-fixtures";

const BROWSER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const BOLT = printingId("Lightning Bolt", "lea");
// The deck route lets in this many checks at once (SLOTS in src/lib/deck/deck-endpoint.ts).
const LINE = 4;
const SEARCH_LINE = 4;

let database: TestDatabase;
const loggedLines: string[] = [];

beforeAll(async () => {
  database = await openTestDatabase();
  await loadShopsWithStock(database);
});

beforeEach(async () => {
  await database.rows(sql`TRUNCATE shop_click, deck_submission`);
  loggedLines.length = 0;
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    loggedLines.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.useRealTimers();
  resetDeckSubmissions();
  resetSubmissionSweep();
  closeSearchDaemons();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  closeSearchDaemons();
  await closeDbs();
  await database.close();
});

let deckNumber = 0;
const deckRequest = (signal?: AbortSignal, headers?: Record<string, string>) =>
  new Request("http://127.0.0.1/api/deck", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    // A line asks for at most 999 copies.
    body: JSON.stringify({ list: `${(deckNumber++ % 999) + 1} Shock\n2 Lightning Bolt` }),
    signal,
  });
const deckPost = (...request: Parameters<typeof deckRequest>) => POST(deckRequest(...request));

async function waitingOnLock(): Promise<number> {
  const [found] = await database.rows<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`,
  );
  return found!.n;
}

async function expectForwardedAndCounted(page: "deck" | "search" | "card" = "deck"): Promise<void> {
  const url = `http://127.0.0.1/api/go?shop=test-downtown&from=${page}&printing=${BOLT}`;
  const started = performance.now();
  const forwarded = await GET(new Request(url, { headers: { "User-Agent": BROWSER } }));
  expect(forwarded.status).toBe(302);
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(forwarded.headers.get("Location")).toBe("https://test-downtown.example/");
  expect(
    await database.rows(sql`SELECT slug, page, scryfall_id FROM shop_click
      JOIN shop ON shop.id = shop_click.shop_id`),
  ).toEqual([{ slug: "test-downtown", page, scryfall_id: BOLT }]);
}

async function whileBlocked(
  table: "card_price" | "card_set" | "deck_submission" | "stock_arrival" | "stock_line" | "tag",
  requests: () => Promise<Response>[],
  check: () => Promise<void>,
  status = 200,
) {
  const locker = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
  let pending: Promise<Response>[] = [];
  let answers: Response[];
  try {
    await locker.begin(async (tx) => {
      await tx`LOCK TABLE ${tx(table)} IN ACCESS EXCLUSIVE MODE`;
      pending = requests();
      await vi.waitFor(async () => expect(await waitingOnLock()).toBeGreaterThan(0), {
        timeout: 4_000,
      });
      await check();
    });
  } finally {
    await locker.end();
    answers = await Promise.all(pending);
  }
  expect(answers.map(({ status }) => status)).toEqual(Array(pending.length).fill(status));
  return answers;
}

describe.runIf(hasRealPostgres)("independent database pools", () => {
  it("reads a dev printing by id and name while two different searches wait for stock", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const handle = createDevAssetsHandler({
      db: getDb(),
      searchDb: getDb("search"),
      nameDb: getDb("suggest"),
      createClient: () => {
        throw new Error("unexpected network call");
      },
    });
    const ask = (params: string) => handle(new Request(`http://127.0.0.1/printings?${params}`));
    await whileBlocked(
      "stock_line",
      () => [ask("q=bolt"), ask("q=shock")],
      async () => {
        await vi.waitFor(async () => expect(await waitingOnLock()).toBe(2));
        const printing = await ask(`id=${BOLT}`);
        expect(await printing.json()).toMatchObject({ printings: [{ scryfallId: BOLT }] });
        const byName = await ask("name=Lightning+Bolt");
        expect(await byName.json()).toMatchObject({ printings: [{ name: "Lightning Bolt" }] });
        expect(await waitingOnLock()).toBe(2);
      },
    );
  });

  it.each(["no daemon", "Postgres fallback"])(
    "refuses extra searches while suggestions and visits still work (%s)",
    async (mode) => {
      const bolt = () => search(new Request("http://127.0.0.1/api/search?q=bolt"));
      vi.stubEnv("LCB_SEARCH_SOCKET", "");
      if (mode === "Postgres fallback") {
        vi.stubEnv("LCB_SEARCH_SOCKET", `@lcb-pools-nobody-${process.pid}`);
        vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
        vi.spyOn(console, "warn").mockImplementation(() => {});
      }
      const answers = await whileBlocked(
        "stock_line",
        () => Array.from({ length: SEARCH_LINE }, bolt),
        async () => {
          await vi.waitFor(async () => expect(await waitingOnLock()).toBe(2));
          const start = performance.now();
          const busy = await bolt();
          expect(performance.now() - start).toBeLessThan(1_000);
          expect(busy.status).toBe(503);
          expect(busy.headers.get("Cache-Control")).toBe("no-store");
          expect(busy.headers.get("Retry-After")).toBe("1");
          expect(await busy.json()).toEqual({
            ok: false,
            refusal: "busy",
            message: "The site is busy right now. Try again in a second.",
            retryAfterSeconds: 1,
          });
          expect(JSON.parse(loggedLines.at(-1)!)).toMatchObject({
            route: "/api/search",
            status: 503,
            late: false,
          });
          const invalid = await search(new Request("http://127.0.0.1/api/search?q=bolt&miles=10"));
          expect(invalid.status).toBe(400);
          expect(await invalid.json()).toEqual({
            ok: false,
            refusal: "bad-request",
            message: "miles needs place",
          });
          const suggested = await suggest(new Request("http://127.0.0.1/api/suggest?q=light"));
          expect(suggested.status).toBe(200);
          expect(await suggested.json()).toMatchObject({
            mode: "name",
            names: expect.arrayContaining([expect.objectContaining({ name: "Lightning Bolt" })]),
          });
          await expectForwardedAndCounted("search");
          expect(await waitingOnLock()).toBe(2);
        },
      );
      for (const answer of [...answers, await bolt()]) {
        expect(answer.status).toBe(200);
        expect(await answer.json()).toMatchObject({
          ok: true,
          cards: [{ name: "Lightning Bolt" }],
        });
      }
    },
  );

  it("holds a search through a brief pause with both readers configured and frees abandoned places", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", `@primary-${process.pid}`);
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", `@other-${process.pid}`);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const url = "http://127.0.0.1/api/search?q=bolt";
    const bolt = (signal?: AbortSignal) => search(new Request(url, { signal }));
    const answers = await whileBlocked(
      "stock_line",
      () => Array.from({ length: SEARCH_LINE + 4 }, () => bolt()),
      async () => {
        await vi.waitFor(async () => expect(await waitingOnLock()).toBe(2));
        const cancel = new AbortController();
        const queued = Array.from({ length: 480 - 4 }, () => bolt(cancel.signal));
        const over = await bolt();
        expect(over.status).toBe(503);
        expect(over.headers.get("Retry-After")).toBe("1");
        cancel.abort();
        for (const result of await Promise.all(queued)) expect(result.status).toBe(499);
        const short = await answerSearch(getDb("search"), new Request(url), 50);
        expect(short.response.status).toBe(503);
        expect(short.late).toBe(false);
        expect((await search(new Request(url + "&page=0"))).status).toBe(400);
        await expectForwardedAndCounted("search");
        expect(await waitingOnLock()).toBe(2);
      },
    );
    for (const answer of [...answers, await bolt()]) {
      expect(answer.status).toBe(200);
      expect(await answer.json()).toMatchObject({ ok: true, cards: [{ name: "Lightning Bolt" }] });
    }
  });

  it.each([
    {
      kind: "more pages than Postgres places",
      pages: Array.from({ length: 24 }, (_, i) => `q=bolt&page=${i + 1}&pageSize=1`),
    },
    {
      kind: "different queries and page sizes",
      pages: ["q=bolt", "q=shock", "q=bolt&page=2", "q=bolt&pageSize=1"],
    },
    {
      kind: "different locations and distances",
      pages: [
        "q=bolt",
        "q=bolt&place=0,0&miles=10",
        "q=bolt&place=36.154,-95.9928&miles=10",
        "q=bolt&place=36.154,-95.9928&miles=1",
      ],
    },
  ])("does one round of reads for waiting groups with $kind", async ({ pages }) => {
    vi.stubEnv("LCB_SEARCH_SOCKET", `@first-${process.pid}`);
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", `@second-${process.pid}`);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = getDb("search");
    const reads = vi.spyOn(db.$client, "unsafe");
    const ask = (query: string, signal?: AbortSignal) =>
      search(new Request("http://127.0.0.1/api/search?" + query, { signal }));
    const expected = [];
    for (const q of pages) expected.push(await (await ask(q)).json());
    const perRound = reads.mock.calls.length;
    expect(perRound).toBeGreaterThan(0);
    reads.mockClear();
    const round = () => pages.map((q) => ask(q));
    let replies: Promise<Response>[] = [];
    const held = await whileBlocked(
      "stock_line",
      () => Array.from({ length: SEARCH_LINE }, () => ask("q=bolt")),
      async () => {
        await vi.waitFor(async () => expect(await waitingOnLock()).toBe(2));
        const controller = new AbortController();
        const cancelled = ask(pages[0]!, controller.signal);
        replies = [...round(), ...round(), ...round()];
        controller.abort();
        expect((await cancelled).status).toBe(499);
      },
    );
    const answers = await Promise.all(replies.map(async (reply) => (await reply).json()));
    expect(answers).toEqual([...expected, ...expected, ...expected]);
    const together = reads.mock.calls.length;
    reads.mockClear();
    for (const response of held)
      expect(await (await ask("q=bolt")).json()).toEqual(await response.json());
    expect(together).toBe(reads.mock.calls.length + perRound);
  });

  it("counts a shop click while card and printing requests fill their shared line", async () => {
    const cardKey = "4457ed35-7c10-48c8-9776-456485fdf070";
    const byKey = () =>
      card(new Request(`http://127.0.0.1/api/cards/${cardKey}`), {
        params: Promise.resolve({ cardKey }),
      });
    const byId = () =>
      printing(new Request(`http://127.0.0.1/api/printings/${BOLT}`), {
        params: Promise.resolve({ printingId: BOLT }),
      });
    const answers = await whileBlocked(
      "card_price",
      () => [byKey(), byId(), byKey(), byId()],
      async () => {
        for (const open of [byKey, byId]) {
          const busy = await open();
          expect(busy.status).toBe(503);
          expect(busy.headers.get("Retry-After")).toBe("1");
          expect(await busy.json()).toEqual({
            ok: false,
            refusal: "busy",
            message: "The site is busy right now. Try again in a second.",
            retryAfterSeconds: 1,
          });
        }
        await expectForwardedAndCounted("card");
        await vi.waitFor(async () => expect(await waitingOnLock()).toBe(4));
      },
    );
    for (const answer of answers) {
      expect(await answer.json()).toMatchObject({ ok: true, card: { cardKey } });
    }
  });

  it("lets a card burst through after a short pause and frees abandoned places", async () => {
    const open = (signal?: AbortSignal) =>
      printing(new Request(`http://127.0.0.1/api/printings/${BOLT}`, { signal }), {
        params: Promise.resolve({ printingId: BOLT }),
      });
    // Give the held requests a minute, so a busy machine can't time them out first.
    const hold = async () => {
      const request = new Request(`http://127.0.0.1/api/printings/${BOLT}`);
      return (await answerCard(getDb("cards"), request, { printingId: BOLT }, 60_000)).response;
    };
    let queued!: Promise<Response>[];
    let next!: Promise<Response>;
    await whileBlocked(
      "card_price",
      () => Array.from({ length: 4 }, hold),
      async () => {
        // The line refuses everyone waiting if no place opens for 200 ms. Pass 150 ms on a
        // stopped clock, or Postgres could take longer than that to release the lock.
        vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
        const cancel = new AbortController();
        queued = Array.from({ length: 44 }, () => open(cancel.signal));
        const full = await open();
        expect(full.status).toBe(503);
        expect(full.headers.get("Retry-After")).toBe("1");
        cancel.abort();
        next = open();
        await vi.advanceTimersByTimeAsync(150);
      },
    );
    expect(await (await next).json()).toMatchObject({ ok: true, printing: { scryfallId: BOLT } });
    for (const closed of await Promise.all(queued)) expect(closed.status).toBe(499);
  });

  it("releases the card connection after one second across two successive locks", async () => {
    const locks = postgres(getDatabaseUrl(), { max: 2, onnotice: () => {} });
    const open = () =>
      printing(new Request(`http://127.0.0.1/api/printings/${BOLT}`), {
        params: Promise.resolve({ printingId: BOLT }),
      });
    try {
      await locks.begin(async (prices) => {
        await prices`LOCK TABLE card_price IN ACCESS EXCLUSIVE MODE`;
        let pending!: Promise<Response>;
        let started = 0;
        await locks.begin(async (catalogue) => {
          await catalogue`LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE`;
          started = performance.now();
          pending = open();
          await vi.waitFor(async () => expect(await waitingOnLock()).toBe(1));
          await catalogue`SELECT pg_sleep(0.6)`;
        });
        const response = await pending;
        expect(performance.now() - started).toBeLessThan(1_400);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({
          ok: false,
          refusal: "timed-out",
          message: "The card took too long to load. Try again in a second.",
          retryAfterSeconds: 1,
        });
        expect(await waitingOnLock()).toBe(0);
      });
    } finally {
      await locks.end();
    }
    expect((await open()).status).toBe(200);
  });

  it("forwards and counts a click while three shop lists wait for stock arrivals", async () => {
    // Sending a batch to Postgres at once can tie up Node formatting all the replies.
    expect(getDb("shops").$client.options.max_pipeline).toBe(1);
    const shops = () => listShops(new Request("http://127.0.0.1/api/shops"));
    await whileBlocked(
      "stock_arrival",
      () => Array.from({ length: 3 }, shops),
      expectForwardedAndCounted,
    );
  });

  it("records a Moxfield pause while both deck reads are blocked", async () => {
    const standIn = await startMoxfieldStandIn();
    vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
    resetMoxfieldGate();
    await database.rows(sql`TRUNCATE moxfield_pace`);
    standIn.answer(429, {});
    const request = new Request("http://127.0.0.1/api/deck", {
      method: "POST",
      body: JSON.stringify({ link: DECK_LINK }),
    });
    let link: ReturnType<typeof answerDeck> | undefined;
    try {
      await whileBlocked(
        "card_set",
        () => [deckPost(), deckPost()],
        async () => {
          await vi.waitFor(async () => expect(await waitingOnLock()).toBe(2));
          link = answerDeck(getDb, request, { endpoint: standIn.endpoint });
          await vi.waitFor(async () => {
            expect(
              await database.rows(
                sql`SELECT blocked_until > clock_timestamp() AS paused FROM moxfield_pace`,
              ),
            ).toEqual([{ paused: true }]);
          });
        },
      );
      const answer = await link;
      expect(await answer?.response.json()).toMatchObject({ refusal: "paused" });
    } finally {
      await link;
      resetMoxfieldGate();
      await standIn.close();
      await database.rows(sql`TRUNCATE moxfield_pace`);
    }
  });

  it("leaves the shop link its connections: 302 within its 1 s limit and one counted click", async () => {
    await whileBlocked(
      "card_set",
      () => Array.from({ length: LINE }, () => deckPost()),
      async () => {
        const busy = await deckPost();
        expect(busy.status).toBe(503);
        expect(await busy.json()).toMatchObject({ refusal: "busy" });
        await expectForwardedAndCounted();
      },
    );
  });

  it("keeps searches, shop visits and other decks going while no deck submission can be recorded", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const identified = () => deckPost(undefined, { "Deck-Submission-ID": randomUUID() });
    const refused = await whileBlocked(
      "deck_submission",
      () => Array.from({ length: LINE - 1 }, identified),
      async () => {
        // Claims share one connection of their own, so one waits in Postgres.
        expect(await waitingOnLock()).toBe(1);
        const found = await search(new Request("http://127.0.0.1/api/search?q=bolt"));
        expect(await found.json()).toMatchObject({ ok: true, cards: [{ name: "Lightning Bolt" }] });
        expect((await deckPost()).status).toBe(200);
        await expectForwardedAndCounted();
        // Each claim gives up after its second, lock or no lock.
        await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(LINE - 1), { timeout: 3_000 });
      },
      503,
    );
    for (const reply of refused)
      expect(await reply.json()).toMatchObject({ refusal: "unavailable" });
    expect((await identified()).status).toBe(200);
  });

  it("waits for the disk before a deck submission's check, even where Postgres doesn't by default", async () => {
    const commits: string[] = [];
    const claims = getDb("claims");
    const begin = claims.transaction.bind(claims);
    vi.spyOn(claims, "transaction").mockImplementation((work, ...options) =>
      begin(
        async (tx) => {
          const result = await work(tx);
          const [shown] = await rows<{ value: string }>(
            tx,
            sql`SELECT current_setting('synchronous_commit') AS value`,
          );
          commits.push(shown!.value);
          return result;
        },
        ...options,
      ),
    );
    await claims.execute(sql`SET synchronous_commit = off`);
    expect((await deckPost(undefined, { "Deck-Submission-ID": randomUUID() })).status).toBe(200);
    expect(commits).toEqual(["on"]);
  });

  it("lets a deck burst through after a short pause and frees abandoned places", async () => {
    // The time limits are handled as in the card burst above.
    const hold = async () =>
      (await answerDeck(getDb, deckRequest(), { timeLimitMs: 60_000 })).response;
    let next!: Promise<Response>;
    await whileBlocked(
      "card_set",
      () => Array.from({ length: LINE }, hold),
      async () => {
        vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
        const cancel = new AbortController();
        const queued = Array.from({ length: 44 }, () => deckPost(cancel.signal));
        const full = await deckPost();
        expect(full.status).toBe(503);
        expect(full.headers.get("Retry-After")).toBe("1");
        cancel.abort();
        next = deckPost();
        for (const closed of await Promise.all(queued)) expect(closed.status).toBe(499);
        await expectForwardedAndCounted();
        await vi.advanceTimersByTimeAsync(150);
      },
    );
    const answer = await next;
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({
      ok: true,
      shops: [{ shop: { slug: "test-downtown" }, covered: 1 }, {}, {}],
    });
  });

  it("forwards and counts the shop link and answers searches while slow deck reads fill the deck pool's gate", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    // Hold the deck reads on a lock and let them go when the checks are done. A timed sleep
    // could outlast their limit on a busy machine.
    const read = async () => {
      await readsBefore(
        getDb("deck"),
        performance.now() + 60_000,
      )((tx) => tx.execute(sql`SELECT count(*) FROM tag`));
      return new Response();
    };
    await whileBlocked(
      "tag",
      () => Array.from({ length: LINE }, read),
      async () => {
        await vi.waitFor(async () => expect(await waitingOnLock()).toBe(2));
        const found = await search(new Request("http://127.0.0.1/api/search?q=bolt"));
        expect(found.status).toBe(200);
        expect(await found.json()).toMatchObject({ ok: true, cards: [{ name: "Lightning Bolt" }] });
        await expectForwardedAndCounted();
        expect(await waitingOnLock()).toBe(2);
      },
    );
  });
});

describe.runIf(hasRealPostgres)("the cards pool's prepared plans", () => {
  const CARD_KEY = "4457ed35-7c10-48c8-9776-456485fdf070";

  beforeEach(closeDbs);
  afterEach(closeDbs);

  it("reuses generic prepared plans from the first card page read", async () => {
    const ask = (query = "") =>
      card(new Request(`http://127.0.0.1/api/cards/${CARD_KEY}?${query}`), {
        params: Promise.resolve({ cardKey: CARD_KEY }),
      });
    for (let i = 0; i < 3; i++) expect((await ask("pageSize=1")).status).toBe(200);
    const pg = getDb("cards").$client;
    const plans = await pg<{ reused: number; planned_again: number; statement: string }[]>`
      SELECT generic_plans::int AS reused, custom_plans::int AS planned_again, statement
      FROM pg_prepared_statements WHERE statement LIKE ${"%page_sets%"}`;
    expect(plans.map(({ reused, planned_again }) => ({ reused, planned_again }))).toEqual([
      { reused: 3, planned_again: 0 },
    ]);
    const generic = await pg.unsafe<{ "QUERY PLAN": string }[]>(
      `EXPLAIN (GENERIC_PLAN, COSTS off) ${plans[0]!.statement}`,
    );
    const text = generic.map((row) => row["QUERY PLAN"]).join("\n");
    expect(text).toContain("CTE page_sets");
    expect(text).toContain("Function Scan on jsonb_to_record");
  });
});

describe.runIf(hasRealPostgres)("the deck pool's prepared plans", () => {
  beforeEach(closeDbs);
  afterEach(closeDbs);

  it("plans a repeated deck check once", async () => {
    for (let check = 0; check < 3; check++) expect((await deckPost()).status).toBe(200);
    const plans = await getDb("deck").$client`
      SELECT generic_plans::int AS reused, custom_plans::int AS planned_again
      FROM pg_prepared_statements WHERE statement LIKE ${"%long_flavor%"}`;
    expect([...plans]).toEqual([{ reused: 3, planned_again: 0 }]);
  });

  // In a reused plan the list isn't a constant, so splitting it for each entry again made the
  // work grow with the square of the deck's size.
  it("splits a deck's quantities once, not for each entry", async () => {
    for (const mode of ["any", "exact"]) {
      await closeDbs();
      const body = JSON.stringify({ list: "2 Lightning Bolt", mode });
      const headers = { "Content-Type": "application/json" };
      const asked = new Request("http://127.0.0.1/api/deck", { method: "POST", headers, body });
      expect((await POST(asked)).status).toBe(200);
      const sql = getDb("deck").$client;
      const [prepared] = await sql<{ statement: string }[]>`
        SELECT statement FROM pg_prepared_statements WHERE statement LIKE ${"%long_flavor%"}`;
      const plan = await sql.unsafe<{ "QUERY PLAN": string }[]>(
        `EXPLAIN (GENERIC_PLAN, VERBOSE, COSTS off) ${prepared!.statement}`,
      );
      const lines = plan
        .map((row) => row["QUERY PLAN"])
        .filter((line) => line.includes("place + 1"));
      expect(lines, mode).not.toEqual([]);
      for (const line of lines) expect(line, mode).not.toContain("string_to_array");
    }
  });
});

describe.runIf(hasRealPostgres)("a DATABASE_URL with an application_name", () => {
  // getDb keeps the pools it opens. Open them again on the URL under test.
  beforeEach(closeDbs);
  afterEach(closeDbs);

  it("still shows each pool's own name in pg_stat_activity, and keeps the URL's other settings", async () => {
    const url = getDatabaseUrl();
    const join = url.includes("?") ? "&" : "?";
    vi.stubEnv("DATABASE_URL", `${url}${join}application_name=site&lcb.kept=a%20b%26c`);
    const [test] = await database.rows<{ socket: boolean }>(
      sql`SELECT inet_server_addr() IS NULL AS socket`,
    );

    const names: PoolName[] = [
      "main",
      "cards",
      "deck",
      "search",
      "suggest",
      "health",
      "shops",
      "moxfield",
      "publication",
      "claims",
    ];
    const seen = [];
    for (const name of names) {
      const [found] = await getDb(name).$client`SELECT application_name AS name,
          current_setting('lcb.kept') AS kept, inet_server_addr() IS NULL AS socket
        FROM pg_stat_activity WHERE pid = pg_backend_pid()`;
      seen.push(found);
    }
    expect(seen).toEqual(
      names.map((name) => ({
        name: `localcardboard-${name}`,
        kept: "a b&c",
        socket: test!.socket,
      })),
    );
  });
});

// Stands between the site's pools and Postgres until closed.
async function relayPostgres() {
  const url = getDatabaseUrl();
  const { path, host, port } = getDb().$client.options;
  // While away, it closes each connection. Once a statement with the `freezeAt` text comes
  // through, it passes nothing on, either way, until it thaws. The one connection that sends a
  // statement with the `silenceAt` text is never answered again.
  const state = { away: false, freezeAt: "", frozen: false, silenceAt: "", silenced: false };
  const held: (() => void)[] = [];
  const sockets = new Set<Socket>();
  const silent = new Set<Socket>();
  const relay = createServer((player) => {
    if (state.away) return player.destroy();
    const server = path ? connect(path) : connect(port[0]!, host[0]!);
    const pass = (from: Socket, to: Socket) => {
      sockets.add(from);
      from.on("data", (data) => {
        if (from === player && state.freezeAt && data.includes(state.freezeAt)) {
          state.frozen = true;
        }
        if (from === player && state.silenceAt && data.includes(state.silenceAt)) {
          Object.assign(state, { silenceAt: "", silenced: true });
          silent.add(player).add(server);
        }
        if (silent.has(from)) return;
        if (state.frozen) held.push(() => to.write(data));
        else to.write(data);
      });
      from.on("error", () => {}).on("close", () => to.destroy());
    };
    pass(player, server);
    pass(server, player);
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  await closeDbs();
  const relayPort = (relay.address() as AddressInfo).port;
  const relayed = `${url.includes("?") ? "&" : "?"}host=127.0.0.1&port=${relayPort}`;
  vi.stubEnv("DATABASE_URL", url + relayed);
  const thaw = () => {
    Object.assign(state, { freezeAt: "", frozen: false });
    for (const send of held.splice(0)) send();
  };
  const close = async () => {
    thaw();
    // A pool waits for its last answer before it closes.
    for (const socket of silent) socket.destroy();
    await closeDbs();
    for (const socket of sockets) socket.destroy();
    relay.close();
  };
  return Object.assign(state, { thaw, close });
}

describe.runIf(hasRealPostgres)("after Postgres has been away", () => {
  it("lists shops again within a second of its return", async () => {
    const relay = await relayPostgres();
    relay.away = true;
    // By default the driver waits a random half to all of each step. Take the longest.
    vi.spyOn(Math, "random").mockReturnValue(0.999);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    // The driver and the route wait on the fake clock, and the sockets run on real time.
    const ask = async (realMs: number) => {
      let done = false;
      const asking = listShops(new Request("http://127.0.0.1/api/shops")).finally(() => {
        done = true;
      });
      while (!done) {
        await vi.advanceTimersByTimeAsync(10);
        await delay(realMs);
      }
      return (await asking).status;
    };
    try {
      const back = performance.now() + 4_500;
      while (performance.now() < back) {
        expect(await ask(0)).not.toBe(200);
        await vi.advanceTimersByTimeAsync(50);
      }
      relay.away = false;
      // The clock keeps to real time, so a slow machine still gets a full second.
      const returned = performance.now();
      while ((await ask(10)) !== 200) await vi.advanceTimersByTimeAsync(10);
      expect(performance.now() - returned).toBeLessThan(1_000);
    } finally {
      vi.useRealTimers();
      await relay.close();
    }
  });
});

// Postgres's own time limits can't end these.
describe.runIf(hasRealPostgres)("while Postgres stops answering", () => {
  const listed = () => listShops(new Request("http://127.0.0.1/api/shops"));
  const visited = () => {
    const url = "http://127.0.0.1/api/go?shop=test-downtown&from=shop";
    return GET(new Request(url, { headers: { "User-Agent": BROWSER } }));
  };

  // Each gets a second, and Postgres a quarter more to say it ran out. The sockets run on real
  // time. The click's statement also looks up the shop, so a freeze there answers 503.
  it.each([
    { asked: "the shop list", ask: listed, freezeAt: "AS shops", during: 503, after: 200 },
    { asked: "a shop click", ask: visited, freezeAt: 'INTO "shop_click"', during: 503, after: 302 },
  ])("answers $asked in time, and as usual once Postgres does", async (asked) => {
    const relay = await relayPostgres();
    try {
      expect((await asked.ask()).status).toBe(asked.after);
      await closeDbs(); // A new connection sends each statement's text again.
      relay.freezeAt = asked.freezeAt;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      // The second needs the same connection.
      const both = Promise.all([asked.ask(), asked.ask()]);
      while (!relay.frozen) await delay(1);
      await vi.advanceTimersByTimeAsync(1_300);
      const answers = await both;
      expect(answers.map(({ status }) => status)).toEqual([asked.during, asked.during]);
      vi.useRealTimers();
      relay.thaw();
      const back = performance.now();
      expect((await asked.ask()).status).toBe(asked.after);
      expect(performance.now() - back).toBeLessThan(500);
    } finally {
      vi.useRealTimers();
      await relay.close();
    }
  });

  it("opens a new connection when the old one never answers again", async () => {
    const relay = await relayPostgres();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      relay.freezeAt = "AS shops";
      const first = listed();
      // The sockets run on real time.
      while (!relay.frozen) await delay(1);
      const second = listed();
      await vi.advanceTimersByTimeAsync(1_300);
      expect((await first).status).toBe(503);
      expect((await second).status).toBe(503);
      // What the relay held is lost, as on a connection that died without a word.
      Object.assign(relay, { freezeAt: "", frozen: false });
      await vi.advanceTimersByTimeAsync(15_000);
      const answer = await listed();
      expect(answer.status).toBe(200);
      expect(await answer.json()).toMatchObject({ shops: expect.any(Array) });
    } finally {
      vi.useRealTimers();
      await relay.close();
    }
  });

  // Each reads the published generation first, and with no daemon Postgres answers.
  it("answers every search and suggestion but the one whose connection went silent", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", `@lcb-no-daemon-${process.pid}`);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
    closeSearchDaemons();
    const relay = await relayPostgres();
    const ask = async (what: "search" | "suggest") => {
      const request = new Request(`http://127.0.0.1/api/${what}?q=bolt`);
      const answer = await (what === "search"
        ? answerSearch(getDb("search"), request, 1_000)
        : answerSuggest(getDb("suggest"), request));
      return { late: answer.late, status: answer.response.status };
    };
    try {
      relay.silenceAt = "search_publication";
      const caught = ask("search");
      await vi.waitFor(() => expect(relay.silenced).toBe(true));
      for (let k = 0; k < 5; k++) {
        const answers = await Promise.all([ask("search"), ask("suggest")]);
        expect(answers).toEqual(Array(2).fill({ late: false, status: 200 }));
      }
      expect(await caught).toMatchObject({ late: true });
    } finally {
      await relay.close();
      closeSearchDaemons();
    }
  });
});
