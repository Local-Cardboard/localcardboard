import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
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
import { refreshCardNames } from "@/db/card-names";
import { closeDbs, getDb, type PoolName } from "@/db/client";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { loadShops } from "@/db/shops";
import { getDatabaseUrl } from "@/lib/env";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { resetSubmissionSweep } from "@/lib/deck/submission-claims";
import { daemonCheck } from "@/lib/health/daemon";
import { answerHealth } from "@/lib/health/health-endpoint";
import { createHealth } from "@/lib/health/index";
import { postgresCheck } from "@/lib/health/postgres";
import { resetMoxfieldGate } from "@/lib/moxfield/gate";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { DECK_LINK, moxfieldDeck, startMoxfieldStandIn } from "./moxfield-stand-in";
import { TABLES_REPLY, withSilentDaemon } from "./search-daemon-fixture";
import { loadPrintings, loadStock, printingId, searchLines, testShops } from "./search-fixtures";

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
  await resetShops(database);
  await resetScryfall(database);
  const listed = testShops.map((shop) => ({
    ...shop,
    website: `https://${shop.slug}.example/`,
  }));
  await loadShops(database.db, listed);
  await loadPrintings(database, searchLines);
  await refreshCardNames(database.db);
  await loadStock(database, [{ shop: "test-downtown", scryfallId: BOLT, shopPrice: "2.50" }]);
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
  await database.rows(sql`DELETE FROM search_publication`);
  await database.close();
});

// Opens every connection the pools may hold, and leaves each one idle.
async function fillPools() {
  let opened = 0;
  for (const name of POOLS) {
    const client = getDb(name).$client;
    const { max } = client.options;
    let arrived = 0;
    let release!: () => void;
    const all = new Promise<void>((resolve) => (release = resolve));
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

const END_SESSIONS = `
  import postgres from "postgres";
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const theirs = sql\`datname = current_database() AND application_name LIKE 'localcardboard-%'\`;
  const ended = await sql\`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE \${theirs}\`;
  for (;;) {
    const [left] = await sql\`SELECT count(*)::int AS n FROM pg_stat_activity WHERE \${theirs}\`;
    if (left.n === 0) break;
  }
  console.log(ended.length);
  await sql.end();`;

// Ends every session of the pools from another process. This one stands still meanwhile, so it
// can't see a socket close before it sends its next request.
function endSessions(): number {
  const run = ["--input-type=module", "--eval", END_SESSIONS];
  return Number(execFileSync(process.execPath, run, { encoding: "utf8" }));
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

// Stands between the pools and Postgres. drop() ends every connection without a word, as a
// killed server does, and stop() also refuses new ones.
async function relayPostgres() {
  const url = getDatabaseUrl();
  const { path, host, port } = getDb().$client.options;
  const sockets = new Set<Socket>();
  const relay = createServer((player) => {
    const server = path ? connect(path) : connect(port[0]!, host[0]!);
    for (const socket of [player, server]) sockets.add(socket.on("error", () => {}));
    player.pipe(server).on("close", () => player.destroy());
    server.pipe(player).on("close", () => server.destroy());
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  await closeDbs();
  const relayPort = (relay.address() as AddressInfo).port;
  const relayed = `${url.includes("?") ? "&" : "?"}host=127.0.0.1&port=${relayPort}`;
  vi.stubEnv("DATABASE_URL", url + relayed);
  const drop = () => sockets.forEach((socket) => socket.destroy());
  const stop = () => {
    relay.close();
    drop();
  };
  return { drop, stop };
}

describe.runIf(hasRealPostgres)("after every connection drops without a word", () => {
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
