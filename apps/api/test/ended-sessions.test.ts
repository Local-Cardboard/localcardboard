import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as card } from "@/app/api/cards/[cardKey]/route";
import { POST as deck } from "@/app/api/deck/route";
import { GET as go } from "@/app/api/go/route";
import { GET as printing } from "@/app/api/printings/[printingId]/route";
import { GET as search } from "@/app/api/search/route";
import { GET as setSymbol } from "@/app/api/set-symbols/[file]/route";
import { GET as shops } from "@/app/api/shops/route";
import { GET as suggest } from "@/app/api/suggest/route";
import { closeDbs, getDb, type PoolName } from "@/db/client";
import { readsBefore, rows } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { getDatabaseUrl } from "@/lib/env";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetSubmissionSweep } from "@/lib/deck/submission-claims";
import { daemonCheck } from "@/lib/health/daemon";
import { answerHealth } from "@/lib/health/health-endpoint";
import { createHealth } from "@/lib/health/index";
import { postgresCheck } from "@/lib/health/postgres";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";
import { DECK_LINK, moxfieldDeck, startMoxfieldStandIn } from "./moxfield-stand-in";
import { TABLES_REPLY, withSilentDaemon } from "./search-daemon-fixture";
import { loadShopsWithStock, printingId } from "./search-fixtures";

const BROWSER = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const BOLT = printingId("Lightning Bolt", "lea");
const BOLT_CARD = "4457ed35-7c10-48c8-9776-456485fdf070";
const POOLS = [
  ...["main", "cards", "deck", "search", "longSearch", "suggest", "health", "shops"],
  ...["moxfield", "publication", "claims"],
] as PoolName[];

let database: TestDatabase;

beforeAll(async () => {
  if (!hasRealPostgres) return;
  database = await openTestDatabase();
  await loadShopsWithStock(database, "2.50");
  await database.rows(
    sql`INSERT INTO set_symbol (name, svg) VALUES ('ended', '<svg xmlns="http://www.w3.org/2000/svg"/>')`,
  );
});

let errors: unknown[];

beforeEach(async () => {
  if (!hasRealPostgres) return;
  await closeDbs();
  await database.rows(sql`TRUNCATE shop_click, deck_submission, moxfield_pace`);
  await database.rows(sql`DELETE FROM search_publication`);
  // As on the live site, where every connection stays open and idle until Postgres ends it.
  vi.stubEnv("LCB_DB_IDLE_CONNECTIONS", "keep");
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...said) => void errors.push(said.join(" ")));
});

afterEach(async () => {
  resetDeckSubmissions();
  resetSubmissionSweep();
  resetMoxfieldGate();
  closeSearchDaemons();
  await closeDbs();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (!hasRealPostgres) return;
  await stopSessionKiller();
  await database.rows(sql`DELETE FROM search_publication`);
  await database.close();
});

// Opens every connection the pools may hold, and leaves each one idle.
async function fillPools(names = POOLS) {
  let opened = 0;
  for (const name of names) {
    const client = getDb(name).$client;
    const { max } = client.options;
    let arrived = 0;
    const { promise: all, resolve: release } = Promise.withResolvers<void>();
    const hold = async () => {
      if (++arrived === max) release();
      await all;
    };
    await Promise.all(Array.from({ length: max }, () => client.begin(hold)));
    expect(client.stats, name).toMatchObject({ connections: max, idle: max });
    opened += max;
  }
  return opened;
}

const END_SESSIONS_WORKER = `
  const { parentPort, workerData } = require("node:worker_threads");
  const signal = new Int32Array(workerData.sab);
  let postgresMod;
  let currentUrl;
  let sql;
  async function getSql(url) {
    if (sql && currentUrl === url) return sql;
    if (sql) await sql.end();
    if (!postgresMod) postgresMod = (await import("postgres")).default;
    currentUrl = url;
    sql = postgresMod(url, { max: 1 });
    return sql;
  }
  parentPort.on("message", async (msg) => {
    if (msg.stop) {
      if (sql) await sql.end();
      parentPort.postMessage("stopped");
      return;
    }
    try {
      const client = await getSql(msg.url);
      const theirs = client\`datname = current_database() AND application_name LIKE 'localcardboard-%'
        AND state = ANY(\${msg.states})\`;
      const ended = await client\`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE \${theirs}\`;
      for (;;) {
        const [left] = await client\`SELECT count(*)::int AS n FROM pg_stat_activity WHERE \${theirs}\`;
        if (left.n === 0) break;
      }
      Atomics.store(signal, 1, ended.length);
      Atomics.store(signal, 0, 1);
    } catch {
      Atomics.store(signal, 0, -1);
    } finally {
      Atomics.notify(signal, 0);
    }
  });`;

const END_SESSIONS_TIMEOUT_MS = 10_000;
let sessionKiller: { worker: Worker; signal: Int32Array } | undefined;

function getSessionKiller() {
  if (!sessionKiller) {
    const sab = new SharedArrayBuffer(8);
    const signal = new Int32Array(sab);
    const worker = new Worker(END_SESSIONS_WORKER, { eval: true, workerData: { sab } });
    sessionKiller = { worker, signal };
  }
  return sessionKiller;
}

async function stopSessionKiller(): Promise<void> {
  if (!sessionKiller) return;
  const { worker } = sessionKiller;
  sessionKiller = undefined;
  worker.postMessage({ stop: true });
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      worker.off("message", finish);
      worker.off("exit", finish);
      worker.off("error", finish);
      resolve();
    };
    const timer = setTimeout(finish, 2_000);
    timer.unref();
    worker.once("message", finish);
    worker.once("exit", finish);
    worker.once("error", finish);
  });
  await worker.terminate();
}

// Ends every session of the pools from a worker thread while synchronously blocking this thread
// with Atomics.wait, so the main event loop cannot see a socket close before its next request.
function endSessions(states = ["idle", "active"]): number {
  const { worker, signal } = getSessionKiller();
  Atomics.store(signal, 0, 0);
  worker.postMessage({ url: process.env.DATABASE_URL, states });
  const waited = Atomics.wait(signal, 0, 0, END_SESSIONS_TIMEOUT_MS);
  if (waited === "timed-out") {
    sessionKiller = undefined;
    void worker.terminate();
    throw new Error(
      `endSessions worker timed out after ${END_SESSIONS_TIMEOUT_MS}ms (failed to start or hung)`,
    );
  }
  if (Atomics.load(signal, 0) !== 1) throw new Error("endSessions worker failed");
  return Atomics.load(signal, 1);
}

const at = (path: string, init?: RequestInit) => new Request(`http://127.0.0.1${path}`, init);
const pasted = (headers?: Record<string, string>) =>
  at("/api/deck", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ list: "2 Lightning Bolt" }),
  });
const bolts = { ok: true, cards: [{ name: "Lightning Bolt" }] };
const covered = {
  ok: true,
  shops: [{ shop: { slug: "test-downtown" } }, {}, {}],
};

interface Asked {
  what: string;
  ask: () => Promise<Response>;
  status?: number;
  body?: unknown;
  // What Postgres holds afterwards.
  stored?: () => Promise<void>;
}

const count = async (table: "shop_click" | "deck_submission") =>
  (await database.rows(sql`SELECT FROM ${sql.identifier(table)}`)).length;

const routes: Asked[] = [
  {
    what: "a card",
    ask: () =>
      card(at(`/api/cards/${BOLT_CARD}`), {
        params: Promise.resolve({ cardKey: BOLT_CARD }),
      }),
    body: { ok: true, card: { cardKey: BOLT_CARD } },
  },
  {
    what: "a card with a shop's price",
    ask: () => {
      const query = `printing=${BOLT}&q=bolt&shop=test-downtown&price=2.50`;
      const params = Promise.resolve({ cardKey: BOLT_CARD });
      return card(at(`/api/cards/${BOLT_CARD}?${query}`), { params });
    },
    body: { ok: true, offer: { status: "unchanged" } },
  },
  {
    what: "a printing",
    ask: () =>
      printing(at(`/api/printings/${BOLT}`), {
        params: Promise.resolve({ printingId: BOLT }),
      }),
    body: { ok: true, printing: { scryfallId: BOLT } },
  },
  {
    what: "a search",
    ask: () => search(at("/api/search?q=bolt")),
    body: bolts,
  },
  {
    what: "a search that reads one snapshot",
    ask: () => search(at("/api/search?q=bolt+shop:test-downtown")),
    body: bolts,
  },
  {
    what: "a long search",
    ask: () => search(at("/api/search?q=name:/^lightning+b/")),
    body: bolts,
  },
  {
    what: "a suggestion",
    ask: () => suggest(at("/api/suggest?q=lightn")),
    body: { ok: true, names: [{ name: "Lightning Bolt" }] },
  },
  {
    what: "the shop list",
    ask: () => shops(at("/api/shops")),
    body: { ok: true, shops: [{}, {}, {}] },
  },
  {
    what: "a set symbol",
    ask: () =>
      setSymbol(at("/api/set-symbols/ended.svg"), {
        params: Promise.resolve({ file: "ended.svg" }),
      }),
  },
  {
    what: "a shop link nobody clicked",
    ask: () => go(at("/api/go?shop=test-downtown&from=deck", { method: "HEAD" })),
    status: 302,
    stored: async () => expect(await count("shop_click")).toBe(0),
  },
  {
    what: "a shop click",
    ask: () =>
      go(
        at("/api/go?shop=test-downtown&from=deck", {
          headers: { "User-Agent": BROWSER },
        }),
      ),
    status: 302,
    stored: async () => expect(await count("shop_click")).toBe(1),
  },
  { what: "a deck check", ask: () => deck(pasted()), body: covered },
  {
    what: "a deck check with a submission ID",
    ask: () => deck(pasted({ "Deck-Submission-ID": randomUUID() })),
    body: covered,
    stored: async () => expect(await count("deck_submission")).toBe(1),
  },
  {
    what: "the health check",
    ask: async () => (await answerHealth(createHealth({ checks: [postgresCheck()] }))).response,
    body: { ok: true, checks: [{ name: "postgres", status: "ok" }] },
  },
];

async function expectAnswered({ ask, status = 200, body, stored }: Asked) {
  const answer = await ask();
  const said = answer.headers.get("Content-Type") === "application/json" ? await answer.json() : {};
  expect({ status: answer.status, body: said, errors }).toMatchObject({
    status,
    body: body ?? {},
    errors: [],
  });
  await stored?.();
}

describe.runIf(hasRealPostgres)("the next request after Postgres ends every idle session", () => {
  it.each(routes)("answers $what", async (asked) => {
    const opened = await fillPools();
    expect(endSessions()).toBe(opened);
    await expectAnswered(asked);
  });

  it("answers a Moxfield deck, and asks Moxfield once", async () => {
    const standIn = await startMoxfieldStandIn();
    vi.stubEnv("MOXFIELD_USER_AGENT", "LocalCardboardTest/1.0");
    const cards = [{ quantity: 2, name: "Lightning Bolt", scryfallId: BOLT }];
    standIn.answer(200, moxfieldDeck(cards));
    const linked = at("/api/deck", {
      method: "POST",
      headers: { "Deck-Submission-ID": randomUUID() },
      body: JSON.stringify({ link: DECK_LINK }),
    });
    try {
      await fillPools();
      endSessions();
      const { response } = await answerDeck(getDb, linked, { endpoint: standIn.endpoint });
      await expectAnswered({ what: "moxfield", ask: async () => response, body: covered });
      expect(standIn.asked).toHaveLength(1);
      expect(await count("deck_submission")).toBe(1);
    } finally {
      await standIn.close();
    }
  });

  it.each([
    {
      what: "a search",
      ask: () => search(at("/api/search?q=bolt")),
      body: { ok: true, total: 0 },
    },
    {
      what: "a suggestion",
      ask: () => suggest(at("/api/suggest?q=lightn")),
      body: { ok: true, names: [] },
    },
    {
      what: "the health check",
      ask: async () => (await answerHealth(createHealth({ checks: [daemonCheck()] }))).response,
      body: { ok: true, searches: "daemon" },
    },
  ])("answers $what from the daemon", async (asked) => {
    const { generation } = TABLES_REPLY;
    await database.rows(sql`INSERT INTO search_publication VALUES (1, 1, 1, 1, ${generation})`);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    const replies = {
      stats: { generation },
      search: { areaShops: [], rows: [], images: [], total: 0, leftOut: 0 },
      suggest: { syntax: false, names: [], confident: false, readKeys: [] },
    };
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        await fillPools();
        endSessions();
        await expectAnswered(asked);
      },
      replies,
    );
  });

  it("answers several requests at once", async () => {
    await fillPools();
    endSessions();
    const asked = Array.from({ length: 12 }, () => shops(at("/api/shops")));
    expect((await Promise.all(asked)).map(({ status }) => status)).toEqual(asked.map(() => 200));
    expect(errors).toEqual([]);
  });
});

// Ends the session that waits for the table's lock, once its statement is running.
async function endWaiting(table: "shop_click" | "deck_submission", ask: () => Promise<Response>) {
  return getDb("health").$client.begin(async (lock) => {
    await lock`LOCK TABLE ${lock(table)} IN ACCESS EXCLUSIVE MODE`;
    const answer = ask();
    await vi.waitFor(async () => {
      const ended = await lock`SELECT pg_terminate_backend(pid) FROM pg_locks
        WHERE relation = ${table}::regclass AND NOT granted`;
      expect(ended).toHaveLength(1);
    });
    return answer;
  });
}

describe.runIf(hasRealPostgres)("a write whose session ends while it runs", () => {
  it("still forwards the player, and never sends the click again", async () => {
    const { ask } = routes.find(({ what }) => what === "a shop click")!;
    const answer = await endWaiting("shop_click", ask);
    expect(answer.status).toBe(302);
    expect(await count("shop_click")).toBe(0);
  });

  it("never sends a deck submission's claim again", async () => {
    const id = randomUUID();
    const answer = await endWaiting("deck_submission", () =>
      deck(pasted({ "Deck-Submission-ID": id })),
    );
    expect(answer.status).toBe(503);
    expect(await count("deck_submission")).toBe(0);
  });
});

// Cancels the statement that waits for the table's lock, then lets go of the table. Postgres does
// the same to whatever a connection runs when a cancel meant for its last read arrives late.
async function cancelWaiting(table: string, ask: () => Promise<Response>) {
  const { answer } = await getDb("health").$client.begin(async (lock) => {
    await lock`LOCK TABLE ${lock(table)} IN ACCESS EXCLUSIVE MODE`;
    const answer = ask();
    await vi.waitFor(
      async () => {
        const cancelled = await lock`SELECT pg_cancel_backend(pid) FROM pg_locks
          WHERE relation = ${table}::regclass AND NOT granted`;
        expect(cancelled).toHaveLength(1);
      },
      { interval: 5 },
    );
    return { answer };
  });
  return answer;
}

describe.runIf(hasRealPostgres)("a request stopped by a cancel meant for another", () => {
  const unknownShop: Asked = {
    what: "a search that has already kept a warning",
    ask: () => search(at("/api/search?q=bolt+shop:nowhere")),
    body: { ok: true, warnings: [{ kind: "no-such-shop" }] },
  };
  const quotedShop: Asked = {
    what: "a card with a price found at one shop",
    ask: () => {
      const query = `printing=${BOLT}&q=bolt+shop:test-downtown&shop=test-downtown&price=2.50`;
      const params = Promise.resolve({ cardKey: BOLT_CARD });
      return card(at(`/api/cards/${BOLT_CARD}?${query}`), { params });
    },
    body: { ok: true, offer: { status: "unchanged" } },
  };
  it.each([
    ["a card", "card_printing"],
    [quotedShop.what, "shop"], // Stopped in a savepoint, while its search is read.
    ["a card with a shop's price", "stock_line"],
    ["a printing", "card_printing"],
    ["a search", "card_printing"],
    ["a search that reads one snapshot", "shop"],
    ["a search that reads one snapshot", "card_printing"],
    [unknownShop.what, "card_printing"],
    ["a long search", "card_printing"],
    ["a suggestion", "card_name_index"],
    ["the shop list", "shop"],
    ["a set symbol", "set_symbol"],
    ["a shop link nobody clicked", "shop"],
    ["a shop click", "shop"],
    ["a shop click", "shop_click"],
    ["a deck check", "card_printing"],
    ["a deck check with a submission ID", "deck_submission"],
  ])("answers %s, stopped at %s", async (what, table) => {
    const asked = [...routes, unknownShop, quotedShop].find((route) => route.what === what)!;
    await expectAnswered({ ...asked, ask: () => cancelWaiting(table, asked.ask) });
  });
});

// Stands between the pools and Postgres. drop() ends connections without a word, as a killed
// server does. silence() leaves them open and passes nothing on, not even their end, as a
// network that lost them does. refuse() refuses new ones, and stop() ends all of them too.
// Setting hangUps ends that many new ones as they open, and queryHangUps at their first query.
async function relayPostgres() {
  const url = getDatabaseUrl();
  const { path, host, port } = getDb().$client.options;
  const links: [Socket, Socket][] = [];
  const lastUsed = undefined as [Socket, Socket] | undefined;
  const seen = { opened: 0, hangUps: 0, queryHangUps: 0, lastUsed };
  const relay = createServer((player) => {
    seen.opened++;
    if (seen.hangUps > 0) return void (seen.hangUps--, player.destroy());
    const server = path ? connect(path) : connect(port[0]!, host[0]!);
    for (const socket of [player, server]) socket.on("error", () => {});
    const link: [Socket, Socket] = [player, server];
    links.push(link);
    const endAtQuery = seen.queryHangUps > 0 && seen.queryHangUps-- > 0;
    player.on("data", (sent: Buffer) => {
      seen.lastUsed = link;
      // Postgres's Query and Parse messages start with these letters.
      if (endAtQuery && /^[QP]/.test(sent.toString("latin1", 0, 1))) player.destroy();
    });
    player.pipe(server).on("close", () => player.destroy());
    server.pipe(player).on("close", () => server.destroy());
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  await closeDbs();
  const relayPort = (relay.address() as AddressInfo).port;
  const relayed = `${url.includes("?") ? "&" : "?"}host=127.0.0.1&port=${relayPort}`;
  vi.stubEnv("DATABASE_URL", url + relayed);
  const drop = (some = links) => some.flat().forEach((socket) => socket.destroy());
  const silence = (some = links) => some.flat().forEach((socket) => socket.unpipe().pause());
  const refuse = () => void relay.close();
  const stop = () => {
    refuse();
    drop();
  };
  return { links, seen, drop, silence, refuse, stop };
}

// As many reads as the shop list's pool holds connections. Two on one would run out of time.
function readsAtOnce() {
  const db = getDb("shops");
  const read = async () => {
    const [row] = await readsBefore(
      db,
      performance.now() + 1_000,
    )((tx) => rows<{ at: unknown }>(tx, sql`SELECT now() AS at FROM pg_sleep(0.4)`));
    return typeof row!.at; // Drizzle has the driver leave dates as text.
  };
  return Promise.all(
    Array.from({ length: db.$client.options.max }, () => read().catch(() => "failed")),
  );
}
const ALL_READ = ["string", "string", "string", "string"];

// Runs work on the fake clock, while the sockets run on real time. At the default step the
// clock is never ahead of them.
async function onFakeClock<T>(work: Promise<T>, stepMs = 1): Promise<T> {
  let done = false;
  const working = work.finally(() => (done = true));
  while (!done) {
    await vi.advanceTimersByTimeAsync(stepMs);
    await delay(1);
  }
  return working;
}

describe.runIf(hasRealPostgres)("after connections drop without a word", () => {
  it("answers several requests at once", async () => {
    const relay = await relayPostgres();
    try {
      await fillPools();
      relay.drop();
      const asked = Array.from({ length: 12 }, () => shops(at("/api/shops")));
      expect((await Promise.all(asked)).map(({ status }) => status)).toEqual(asked.map(() => 200));
    } finally {
      relay.stop();
    }
  });

  it("uses the whole pool again at once, though the others never answer", async () => {
    const relay = await relayPostgres();
    try {
      await fillPools(["shops"]);
      await getDb("shops").$client`SELECT 1`;
      const next = relay.seen.lastUsed!; // The driver picks the same idle connection again.
      relay.silence(relay.links.filter((link) => link !== next));
      relay.drop([next]);
      expect((await shops(at("/api/shops"))).status).toBe(200);
      expect(await readsAtOnce()).toEqual(ALL_READ);
    } finally {
      relay.stop();
    }
  });

  it.each(["refused", "closed", "closed at its first query"])(
    "keeps the others while a new one is %s",
    async (how) => {
      const relay = await relayPostgres();
      try {
        await fillPools(["shops"]);
        await getDb("shops").$client`SELECT 1`;
        const { opened } = relay.seen;
        if (how === "refused") relay.refuse();
        else relay.seen[how === "closed" ? "hangUps" : "queryHangUps"] = 1;
        relay.drop([relay.seen.lastUsed!]);
        for (let n = 0; n < 10; n++) expect((await shops(at("/api/shops"))).status).toBe(200);
        expect(getDb("shops").$client.stats.connections).toBe(3);
        await delay(100); // The driver's first wait before it tries again is at most 30 ms.
        expect(relay.seen.opened - opened).toBe(how === "refused" ? 0 : 1);
      } finally {
        relay.stop();
      }
    },
  );

  it("answers what waited for a connection when the others were replaced", async () => {
    const relay = await relayPostgres();
    const db = getDb("shops");
    const read = () => readsBefore(db, performance.now() + 1_000)((tx) => rows(tx, sql`SELECT 1`));
    try {
      const { promise: both, resolve: release } = Promise.withResolvers<void>();
      let held = 0;
      const hold = async () => (++held === 2 && release(), both);
      await Promise.all([db.$client.begin(hold), db.$client.begin(hold)]);
      await read();
      const silent = relay.seen.lastUsed!;
      const stuck = read().catch(() => "stuck");
      relay.silence([silent]);
      relay.drop(relay.links.filter((link) => link !== silent));
      relay.seen.hangUps = 1;
      const start = performance.now();
      expect(await Promise.all([read(), read()])).toHaveLength(2);
      expect(performance.now() - start).toBeLessThan(800);
      relay.drop([silent]);
      await stuck;
    } finally {
      relay.stop();
    }
  });

  it("uses the whole pool again once the driver gives up on a silent one", async () => {
    const relay = await relayPostgres();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      await fillPools(["shops"]);
      relay.silence();
      expect((await onFakeClock(shops(at("/api/shops")), 20)).status).toBe(503);
      await onFakeClock(delay(200), 100);
      expect(await onFakeClock(readsAtOnce())).toEqual(ALL_READ);
      // The silent ones are cut off in the end, or this would never settle.
      await onFakeClock(closeDbs(), 100);
    } finally {
      vi.useRealTimers();
      relay.stop();
    }
  });

  it("answers every transaction again once the driver gives up on a silent one", async () => {
    const relay = await relayPostgres();
    // These words together need one snapshot, so each search is a transaction.
    const find = async (word: string) => {
      const answer = await search(at(`/api/search?q=${word}+shop:test-downtown`));
      return ((await answer.json()) as { ok: boolean }).ok;
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      await fillPools(["search"]);
      relay.silence();
      expect(await onFakeClock(find("bolt"), 20)).toBe(false);
      await onFakeClock(delay(200), 200); // Real time, in which the fake clock passes 15 s.
      const found = await onFakeClock(Promise.all(["lightning", "ligh", "bol"].map(find)), 5);
      expect(found).toEqual([true, true, true]);
      await onFakeClock(closeDbs(), 100);
    } finally {
      vi.useRealTimers();
      relay.stop();
    }
  });

  it("keeps the driver's waits between tries while each new connection is closed", async () => {
    const relay = await relayPostgres();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      await fillPools(["shops"]);
      Object.assign(relay.seen, { opened: 0, hangUps: Infinity });
      relay.drop();
      let asked = 0;
      const outage = performance.now() + 12_000;
      while (performance.now() < outage) {
        const answer = await onFakeClock(shops(at("/api/shops")), 25);
        expect(answer.status).toBe(503);
        asked++;
        await vi.advanceTimersByTimeAsync(10);
      }
      // One each 0.25 s, however many ask.
      expect(asked).toBeGreaterThan(100);
      expect(relay.seen.opened).toBeLessThan(60);
    } finally {
      vi.useRealTimers();
      relay.stop();
    }
  });
});

describe.runIf(hasRealPostgres)("while a pool replaces its connections", () => {
  const slowRead = (onSend = () => {}) =>
    readsBefore(
      getDb("shops"),
      performance.now() + 2_000,
    )((tx) => {
      onSend();
      return rows<{ n: number }>(tx, sql`SELECT 1::int AS n FROM pg_sleep(0.3)`);
    });
  const endRunning = () =>
    vi.waitFor(async () => {
      const ended = await database.rows(sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = 'localcardboard-shops'
          AND state = 'active' LIMIT 1`);
      expect(ended).toHaveLength(1);
    });

  it("lets a running read finish, and closes only after it", async () => {
    await fillPools(["shops"]);
    let sent = 0;
    let finished = false;
    const running = slowRead(() => void sent++).finally(() => (finished = true));
    await vi.waitFor(() => expect(getDb("shops").$client.stats.idle).toBe(3));
    endSessions(["idle"]);
    expect((await shops(at("/api/shops"))).status).toBe(200);
    expect(finished).toBe(false);
    await closeDbs();
    expect(finished).toBe(true);
    expect(await running).toEqual([{ n: 1 }]);
    expect(sent).toBe(1);
  });

  it("lets a query on main run for as long as it may", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      await fillPools(["main"]);
      const { $client } = getDb("main");
      const running = $client`SELECT 1::int AS n FROM pg_sleep(1)`.then((found) => [...found]);
      await vi.waitFor(() => expect($client.stats.idle).toBe($client.options.max - 1));
      endSessions(["idle"]);
      expect((await go(at("/api/go?shop=test-downtown", { method: "HEAD" }))).status).toBe(302);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await running).toEqual([{ n: 1 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens nothing once it is closed", async () => {
    await fillPools(["shops"]);
    const running = slowRead().catch(() => "lost");
    const others = slowRead().catch(() => "lost");
    const closing = closeDbs();
    await endRunning();
    await Promise.all([running, others, closing]);
    await delay(50);
    const left = await database.rows(sql`SELECT FROM pg_stat_activity
      WHERE datname = current_database() AND application_name = 'localcardboard-shops'`);
    expect(left).toHaveLength(0);
  });
});

describe.runIf(hasRealPostgres)("while Postgres is down", () => {
  it.each(routes)("refuses $what at once", async ({ ask }) => {
    const relay = await relayPostgres();
    try {
      await fillPools();
      relay.stop();
      const start = performance.now();
      const answer = await ask();
      // Well within each route's time limit, which a request that kept trying would use up.
      expect(performance.now() - start).toBeLessThan(800);
      expect(answer.status).toBe(503);
      expect(await answer.text()).toContain('"unavailable"');
      expect(await count("shop_click")).toBe(0);
    } finally {
      relay.stop();
    }
  });
});
