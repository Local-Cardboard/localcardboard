import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { search, searchWithTimeLimit, type SearchRequest } from "@/db/search/engine";
import { cardsAnswerReads, suggest } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { loadShops } from "@/db/shops";
import { runSnapshot } from "@/tools/searchd-snapshot";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import {
  idIn,
  importSnapshot,
  loadStock,
  suggestCardLines,
  suggestSetLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";

// The search daemon (decision 159): LCB_SEARCH_SOCKET sends searches and suggestions to
// `lcb-search serve`, and its answers are Postgres's, card for card and warning for warning.

// The newest lcb-search built in this checkout; CI builds the debug one (ci.yml). With
// none built, the tests that need a daemon skip.
const binary = ["release", "debug"]
  .map((profile) => `searchd/target/${profile}/lcb-search`)
  .filter((path) => existsSync(path))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

// A Postgres no connection can reach: a search that reads Postgres fails with it, so one
// that answers was answered by the daemon alone and opened no Postgres connection.
const unreachable = postgres("postgresql:///lcb_unreachable", {
  host: join(tmpdir(), "lcb-search-daemon-no-postgres"),
  max: 1,
  connect_timeout: 1,
});
const noPostgres = drizzle({ client: unreachable });

const sol = idIn(suggestCardLines, "Sol Ring");
const counterspell = idIn(suggestCardLines, "Counterspell");
const SOL_RING_STOCK = { scryfallId: sol, quantity: 2, shopPrice: "2.50" };

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, { sets: suggestSetLines, printings: suggestCardLines });
  await loadShops(database.db, testShops);
  await loadStock(database, [
    { shop: "test-downtown", ...SOL_RING_STOCK },
    { shop: "test-midtown", scryfallId: counterspell, finish: "foil", shopPrice: "3.00" },
    { shop: "test-oklahoma-city", scryfallId: idIn(suggestCardLines, "Lightning Bolt") },
    { shop: "test-unlisted", scryfallId: idIn(suggestCardLines, "Arcane Signet") },
  ]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  closeSearchDaemons();
  await unreachable.end();
  await database.close();
});

// Postgres's answer, with no daemon whatever the test set.
async function fromPostgres<T>(work: () => Promise<T>): Promise<T> {
  const socket = process.env.LCB_SEARCH_SOCKET;
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
  try {
    return await work();
  } finally {
    vi.stubEnv("LCB_SEARCH_SOCKET", socket);
  }
}

const suggestRequest = (text: string) =>
  new Request(`http://127.0.0.1/api/suggest?q=${encodeURIComponent(text)}`);

async function suggestAnswer(response: Response) {
  return { caching: response.headers.get("Cache-Control"), body: await response.json() };
}

describe("with no LCB_SEARCH_SOCKET", () => {
  it("searches and suggests on Postgres", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const found = await search(database.db, { text: "sol ring", area: tulsaArea });
    expect(found).toMatchObject({ ok: true, total: 1 });
    expect(found.ok && found.cards[0]).toMatchObject({ name: "Sol Ring", inStock: true });
    const suggested = await suggest(database.db, "sol rin");
    expect(suggested.mode === "name" && suggested.names[0]).toMatchObject({ name: "Sol Ring" });
    await expect(search(noPostgres, { text: "sol ring" })).rejects.toThrow();
  });
});

describe("with a socket no daemon listens on", () => {
  const nobody = `@lcb-search-test-nobody-${process.pid}`;
  const cantReach = new RegExp(`^can't reach the search daemon at ${nobody} \\(ECONNREFUSED\\)`);

  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", nobody);
  });

  it("answers from Postgres by default, warning once a minute", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const request = { text: "t:artifact mv=1", area: tulsaArea };
      const searched = await fromPostgres(() => search(database.db, request));
      expect(await search(database.db, request)).toEqual(searched);
      const suggested = await fromPostgres(() => suggest(database.db, "counterspel"));
      expect(await suggest(database.db, "counterspel")).toEqual(suggested);
      expect(await suggestAnswer(await answerSuggest(database.db, suggestRequest("sol")))).toEqual({
        caching: "public, max-age=3600",
        body: await fromPostgres(() => suggest(database.db, "sol")),
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toMatch(cantReach);
      expect(warn.mock.calls[0]?.[0]).toMatch(/; Postgres answers instead \(said once a minute\)$/);
    } finally {
      warn.mockRestore();
    }
  });

  it("fails with the daemon's error when LCB_SEARCH_FALLBACK is off", async () => {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    await expect(search(database.db, { text: "sol ring" })).rejects.toThrow(cantReach);
    await expect(suggest(database.db, "sol")).rejects.toThrow(cantReach);
    await expect(cardsAnswerReads(database.db, "sol")).rejects.toThrow(cantReach);
    await expect(answerSuggest(database.db, suggestRequest("sol"))).rejects.toThrow(cantReach);
  });

  it("leaves a search in a caller's transaction to Postgres", async () => {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    const found = await database.db.transaction((tx) => search(tx, { text: "sol ring" }));
    expect(found).toMatchObject({ ok: true, total: 1 });
  });
});

describe("with a socket named by digits alone", () => {
  it("looks for a socket file of that name, never a TCP port", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "12345");
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    await expect(search(database.db, { text: "sol ring" })).rejects.toThrow(
      /^can't reach the search daemon at 12345 \(ENOENT\)/,
    );
  });
});

const SEARCHES: SearchRequest[] = [
  { text: "sol ring" },
  { text: "sol ring", area: tulsaArea },
  { text: "t:dragon" },
  { text: "t:creature mv>=6", page: 2, pageSize: 5 },
  { text: "o:draw c:u order:name" },
  { text: "c:rg -t:land order:cmc direction:desc" },
  { text: "id<=wu t:legendary" },
  { text: "s:dmr or b:ala or in:lea" },
  { text: "r:mythic pow>=5 tou<6" },
  { text: "t:goblin or (t:elf -c:g)" },
  { text: "name:/^ancient/ unique:prints" },
  { text: "o:/[0-9]+ damage/" },
  { text: "o:/(/ t:instant" },
  { text: "kw:flying t:angel" },
  { text: "kw:notakeyword" },
  { text: "date>=2020-01-01 t:artifact year<2024" },
  { text: "a:avon" },
  { text: "lightning (bolt" },
  { text: "very cryptic command" },
  { text: "very cryptic command unique:prints prefer:oldest" },
  { text: "is:foil", area: tulsaArea },
  { text: "shop:downtown", area: tulsaArea },
  { text: "shop:okc", area: tulsaArea },
  { text: "shop:nowhere" },
  { text: "shopprice<3 lang:en", area: tulsaArea },
  { text: "lightnig bolt" },
  { text: "atraxa grand unifer" },
  { text: "function:removal" },
  { text: "produces:g t:land" },
  { text: "m:{R}{R} or m:{U}{U}" },
  { text: "f:modern t:instant -is:foil" },
  { text: "t:token or border:silver" },
  { text: "st:commander game:paper" },
  { text: "usd<1" },
  // Pages of the three cards the test database's searches find, Z to A, and A to Z.
  { text: "mv<=9 order:name direction:desc", page: 1, pageSize: 2 },
  { text: "mv<=9 order:name direction:desc", page: 2, pageSize: 2 },
  { text: "mv<=9 order:name direction:asc", page: 2, pageSize: 2 },
];

const SUGGESTIONS = [
  "sol rin",
  "lightnig bolt",
  "aether",
  "ancient dragon",
  "akroma's",
  "sol ring or arcane signet",
  "goblin or elf",
  "t:goblin",
  "ab",
  "x",
  "",
  "very cryptic",
  "atraxa grand unifer",
];

describe.skipIf(!hasRealPostgres || binary === undefined)(
  "with a daemon serving a snapshot of the test database",
  () => {
    const socket = `@lcb-search-test-${process.pid}`;
    let folder: string;
    let snapshot: string;
    let daemon: ChildProcess | undefined;

    beforeAll(async () => {
      folder = mkdtempSync(join(tmpdir(), "lcb-search-daemon-"));
      snapshot = join(folder, "search.lcb-snap.bin");
      expect(runSnapshot(["--binary", binary!, "--out", snapshot])).toBe(0);
      daemon = spawn(
        binary!,
        // It stops itself a minute after its last connection, should this file not stop it.
        [
          "serve",
          "--snapshot",
          snapshot,
          "--socket",
          socket,
          "--threads",
          "2",
          "--idle-exit",
          "60",
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
      await answering(socket);
    });

    afterAll(async () => {
      closeSearchDaemons();
      if (daemon) await stop(daemon, socket);
      rmSync(folder, { recursive: true, force: true });
    });

    beforeEach(() => {
      vi.stubEnv("LCB_SEARCH_SOCKET", socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    });

    it.each(SEARCHES)("searches $text as Postgres does", async (request) => {
      const searched = await fromPostgres(() => search(database.db, request));
      expect(await search(noPostgres, request)).toEqual(searched);
    });

    it.each(SUGGESTIONS)("suggests for %j as Postgres does", async (text) => {
      const suggested = await fromPostgres(() => suggest(database.db, text));
      expect(await suggest(noPostgres, text)).toEqual(suggested);
      expect(await cardsAnswerReads(noPostgres, text)).toEqual(
        await fromPostgres(() => cardsAnswerReads(database.db, text)),
      );
      expect(await suggestAnswer(await answerSuggest(noPostgres, suggestRequest(text)))).toEqual({
        caching: "public, max-age=3600",
        body: suggested,
      });
    });

    it.each(["sol ring", "sol ring order:cmc order:name"])(
      "refuses %j out of time as Postgres does, before and after reading the tables",
      async (text) => {
        const request = { text };
        const refused = await fromPostgres(() => searchWithTimeLimit(database.db, request, 0));
        expect(refused).toMatchObject({ ok: false, refusal: "timed-out" });
        // a new connection, which has the daemon's tables still to read
        closeSearchDaemons();
        expect(await searchWithTimeLimit(noPostgres, request, 0)).toEqual(refused);
        expect(await search(noPostgres, request)).toMatchObject({ ok: true });
        expect(await searchWithTimeLimit(noPostgres, request, 0)).toEqual(refused);
      },
    );

    it("sees new stock once update-stock tells it", async () => {
      const update = ["--binary", binary!, "--out", snapshot, "--socket", socket, "--stock-only"];
      const counterspells = { text: "counterspell", area: tulsaArea };
      const sols = { text: "sol ring", area: tulsaArea };
      const before = await search(noPostgres, counterspells);
      // Sol Ring leaves the downtown shop, and a Counterspell comes in.
      await loadStock(database, [
        { shop: "test-downtown", scryfallId: counterspell, shopPrice: "0.75" },
      ]);
      try {
        expect(await search(noPostgres, counterspells)).toEqual(before);
        expect(runSnapshot(update)).toBe(0);
        const after = await search(noPostgres, counterspells);
        expect(after).toEqual(await fromPostgres(() => search(database.db, counterspells)));
        expect(after.ok && after.cards[0]?.shops.map((shop) => shop.slug)).toEqual([
          "test-downtown",
          "test-midtown",
        ]);
        const solRing = await search(noPostgres, sols);
        expect(solRing).toEqual(await fromPostgres(() => search(database.db, sols)));
        expect(solRing).toMatchObject({ ok: true, total: 0 });
      } finally {
        await loadStock(database, [{ shop: "test-downtown", ...SOL_RING_STOCK }]);
        runSnapshot(update);
      }
    });

    it("keeps a zero-timeout caller from failing a concurrent cold-table search", async () => {
      closeSearchDaemons();
      const [expired, healthy] = await Promise.all([
        searchWithTimeLimit(noPostgres, { text: "sol ring order:cmc order:name" }, 0),
        search(noPostgres, { text: "sol ring" }),
      ]);
      expect(expired).toMatchObject({ ok: false, refusal: "timed-out" });
      expect(healthy).toMatchObject({ ok: true, total: 1 });
    });
  },
);

// Waits up to 10 s for the daemon to answer a ping.
async function answering(socket: string): Promise<void> {
  const connection = new DaemonConnection(socket, () => {});
  try {
    for (const started = performance.now(); ;) {
      try {
        await connection.call({ op: "ping" }, 1_000);
        return;
      } catch (error) {
        if (performance.now() - started > 10_000) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  } finally {
    connection.close();
  }
}

// Asks the daemon to stop, and kills it if it hasn't in 5 s.
async function stop(daemon: ChildProcess, socket: string): Promise<void> {
  if (daemon.exitCode !== null || daemon.signalCode !== null) return;
  const exited = new Promise((resolve) => daemon.once("exit", resolve));
  const connection = new DaemonConnection(socket, () => {});
  await connection.call({ op: "shutdown" }, 5_000).catch(() => undefined);
  connection.close();
  const timer = setTimeout(() => daemon.kill("SIGKILL"), 5_000);
  await exited;
  clearTimeout(timer);
}
