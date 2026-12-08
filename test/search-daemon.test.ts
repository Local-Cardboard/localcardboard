import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshotPlan } from "@/db/search/closed-sql";
import {
  closeSearchDaemons,
  SearchDaemon,
  type Send,
  type Tables,
} from "@/db/search/daemon-client";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { daemonWords } from "@/db/search/daemon-search";
import { search, searchWithTimeLimit, WORD_GROUPS, type SearchRequest } from "@/db/search/engine";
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

const binary = ["release", "debug"]
  .map((profile) => `searchd/target/${profile}/lcb-search`)
  .filter((path) => existsSync(path))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

const unreachable = postgres("postgresql:///lcb_unreachable", {
  host: join(tmpdir(), "lcb-search-daemon-no-postgres"),
  max: 1,
  connect_timeout: 1,
});
const noPostgres = drizzle({ client: unreachable });

const sol = idIn(suggestCardLines, "Sol Ring");
const counterspell = idIn(suggestCardLines, "Counterspell");
const SOL_RING_STOCK = { scryfallId: sol, quantity: 2, shopPrice: "2.50" };

const GENERATION = /^[0-9a-f]{64}$/;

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

describe("with a daemon that takes requests and never answers", () => {
  it("falls back to Postgres before the daemon sends its tables", async () => {
    await withSilentDaemon(undefined, async () => {
      const request = { text: "sol ring", area: tulsaArea };
      const found = await searchWithTimeLimit(database.db, request, 800);
      expect(found).toEqual(await fromPostgres(() => search(database.db, request)));
      expect(found.ok && found.cards[0]).toMatchObject({ name: "Sol Ring", inStock: true });
    });
  });

  it("falls back to Postgres after the daemon sends its tables", async () => {
    await withSilentDaemon(TABLES_REPLY, async () => {
      const request = { text: "sol ring", area: tulsaArea };
      const found = await searchWithTimeLimit(database.db, request, 800);
      expect(found).toEqual(await fromPostgres(() => search(database.db, request)));
      expect(found.ok && found.cards[0]).toMatchObject({ name: "Sol Ring", inStock: true });
    });
  });

  it("falls back to Postgres for a suggestion in its 200 ms", async () => {
    await withSilentDaemon(TABLES_REPLY, async () => {
      const answer = await suggestAnswer(await answerSuggest(database.db, suggestRequest("sol")));
      expect(answer).toEqual({
        caching: "public, max-age=3600",
        body: await fromPostgres(() => suggest(database.db, "sol")),
      });
      expect(answer.body.names[0]).toMatchObject({ name: "Sol Ring" });
    });
  });

  it("doesn't fall back when LCB_SEARCH_FALLBACK is off", async () => {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    const request = { text: "sol ring", area: tulsaArea };
    await withSilentDaemon(undefined, async () => {
      await expect(searchWithTimeLimit(database.db, request, 500)).rejects.toThrow(
        /^the search daemon didn't send its tables in \d+ ms$/,
      );
    });
    await withSilentDaemon(TABLES_REPLY, async () => {
      const didntAnswer = /^the search daemon didn't answer in \d+ ms$/;
      expect(await search(database.db, { text: "kw:flying" })).toMatchObject({
        ok: false,
        refusal: "all-ignored",
      });
      await Promise.all([
        expect(answerSuggest(database.db, suggestRequest("sol"))).rejects.toThrow(didntAnswer),
        expect(searchWithTimeLimit(database.db, request, 500)).rejects.toThrow(didntAnswer),
      ]);
    });
  }, 15_000);

  it.each([
    ["a number", { generation: 1, meta: { ...TABLES, generation: 1 } }],
    ["capitals", { generation: "AB".repeat(32), meta: { ...TABLES, generation: "AB".repeat(32) } }],
    ["missing meta", { generation: "ab".repeat(32) }],
    [
      "one the meta doesn't share",
      { ...TABLES_REPLY, meta: { ...TABLES, generation: "cd".repeat(32) } },
    ],
  ])("refuses tables whose generation is %s", async (_, reply) => {
    const request = { text: "sol ring", area: tulsaArea };
    await withSilentDaemon(reply, async () => {
      expect(await search(database.db, request)).toEqual(
        await fromPostgres(() => search(database.db, request)),
      );
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
      await expect(search(database.db, request)).rejects.toThrow(
        /^the search daemon sent tables with a bad generation$/,
      );
    });
  });
});

describe("the search daemon", () => {
  it("answers every word a word group answers", () => {
    const words = daemonWords();
    const closedKeys = snapshotPlan().terms.map(({ key }) => key);
    const closedIs = (value: string) => closedKeys.includes(`is|:|${value}`);
    const unanswered = WORD_GROUPS.flatMap((group) => [
      ...Object.keys(group.conditions ?? {}).filter((word) =>
        words.closedWords.has(word)
          ? !closedKeys.some((key) => key.startsWith(`${word}|`))
          : !words.conditions.has(word),
      ),
      ...Object.keys(group.copyConditions ?? {}).filter((word) => !words.copyWords.has(word)),
      ...Object.keys(group.isWords ?? {})
        .filter((value) => !closedIs(value))
        .map((value) => `is:${value}`),
      ...Object.keys(group.copyIsWords ?? {})
        .filter((value) => !words.copyIsWords.has(value) || !closedIs(value))
        .map((value) => `is:${value}`),
      ...Object.keys(group.checks ?? {})
        .filter((word) => !words.checks.has(word))
        .map((word) => `${word}: check`),
      ...Object.keys(group.keptWarnings ?? {})
        .filter((word) => !words.keptWarnings.has(word))
        .map((word) => `${word}: warning`),
    ]);
    expect(unanswered).toEqual([]);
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
  { text: "mv<=9 order:name direction:desc", page: 1, pageSize: 2 },
  { text: "mv<=9 order:name direction:desc", page: 2, pageSize: 2 },
  { text: "mv<=9 order:name direction:asc", page: 2, pageSize: 2 },
  { text: "devotion:u" },
  { text: "devotion=uu" },
  { text: "devotion<r" },
  { text: "devotion:{u/b}" },
  { text: "-devotion:r" },
  { text: "edhrec<100" },
  { text: "edhrec>=1000" },
  { text: "-edhrec<1" },
  { text: "edhrec>pow" },
  { text: "mv=1.00000000000000001" },
  { text: "mv>1.00000000000000001" },
  { text: "mv<1.00000000000000001" },
  { text: "mv!=1.00000000000000001" },
  { text: "mv=0.99999999999999999" },
  { text: "mv=1.00000000000000000" },
  { text: "shopprice=2.50000000000000001", area: tulsaArea },
  { text: "shopprice<2.50000000000000001", area: tulsaArea },
  { text: "shopprice=2.50", area: tulsaArea },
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

    it("names every build anew, and a copy by its original's name", () => {
      const [first, second, copy] = ["snap-a.bin", "snap-b.bin", "snap-a-copy.bin"].map((name) =>
        join(folder, name),
      );
      expect(runSnapshot(["--binary", binary!, "--out", first!])).toBe(0);
      expect(runSnapshot(["--binary", binary!, "--out", second!])).toBe(0);
      copyFileSync(first!, copy!);
      const [a, b, copied] = [first!, second!, copy!].map(checkedGeneration);
      expect(a).toMatch(GENERATION);
      expect(b).toMatch(GENERATION);
      expect(b).not.toBe(a);
      expect(copied).toBe(a);
    });

    it("reads new tables when the daemon moves to a snapshot at another path", async () => {
      const other = join(folder, "other.lcb-snap.bin");
      const counterspells = { text: "counterspell", area: tulsaArea };
      const daemonTables = new SearchDaemon(socket);
      const seen: string[] = [];
      const tags = (tables: Tables, send: Send) => {
        seen.push(tables.meta.generation);
        return send({ op: "tags", keys: [] });
      };
      await loadStock(database, [
        { shop: "test-downtown", scryfallId: counterspell, shopPrice: "0.75" },
      ]);
      try {
        await daemonTables.withTables(performance.now() + 5_000, tags, false);
        expect(runSnapshot(["--binary", binary!, "--out", other, "--socket", socket])).toBe(0);
        await daemonTables.withTables(performance.now() + 5_000, tags, false);
        const served = await ask(socket, { op: "ping" });
        expect(served.generation).not.toBe(seen[0]);
        expect(seen).toEqual([seen[0], seen[0], served.generation]);
        const after = await search(noPostgres, counterspells);
        expect(after).toEqual(await fromPostgres(() => search(database.db, counterspells)));
        expect(after.ok && after.cards[0]?.shops.map((shop) => shop.slug)).toEqual([
          "test-downtown",
          "test-midtown",
        ]);
      } finally {
        daemonTables.close();
        await loadStock(database, [{ shop: "test-downtown", ...SOL_RING_STOCK }]);
        await ask(socket, { op: "reload", path: snapshot });
      }
    });

    it("refuses --stock-only on a missing or damaged file until a full build", async () => {
      const update = ["--binary", binary!, "--out", snapshot, "--socket", socket, "--stock-only"];
      const sols = { text: "sol ring", area: tulsaArea };
      const expected = await fromPostgres(() => search(database.db, sols));
      const { generation: before } = await ask(socket, { op: "ping" });
      let restored = false;
      try {
        const damaged = join(folder, "damaged.bin");
        writeFileSync(damaged, "not a snapshot");
        renameSync(damaged, snapshot);
        expect(runSnapshot(update)).not.toBe(0);
        rmSync(snapshot);
        expect(runSnapshot(update)).not.toBe(0);
        expect((await ask(socket, { op: "ping" })).generation).toBe(before);
        expect(await search(noPostgres, sols)).toEqual(expected);
        expect(runSnapshot(["--binary", binary!, "--out", snapshot, "--socket", socket])).toBe(0);
        restored = true;
        const { generation: rebuilt } = await ask(socket, { op: "ping" });
        expect(rebuilt).toMatch(GENERATION);
        expect(rebuilt).not.toBe(before);
        expect(await search(noPostgres, sols)).toEqual(expected);
      } finally {
        if (!restored) runSnapshot(["--binary", binary!, "--out", snapshot, "--socket", socket]);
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

const TABLES = {
  timeZone: "America/Chicago",
  sets: { code: [], squashed: [], type: [], released: [], blockCode: [], parent: [], current: [] },
  keywords: [],
  cardTypes: [],
  shops: { slug: [], name: [], lat: [], lng: [], listed: [] },
  closedKeys: [],
  printingSetCodes: [],
  extraSetCodes: [],
};

const TABLES_REPLY = {
  generation: "ab".repeat(32),
  meta: { ...TABLES, generation: "ab".repeat(32) },
};

let silentDaemons = 0;

async function withSilentDaemon(tables: object | undefined, work: () => Promise<void>) {
  const socket = `@lcb-search-test-silent-${process.pid}-${(silentDaemons += 1)}`;
  const connections = new Set<Socket>();
  const server = createServer((connection) => {
    connections.add(connection);
    let held = Buffer.alloc(0);
    connection.on("data", (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
        const end = 4 + held.readUInt32LE(0);
        const { id, op } = JSON.parse(held.toString("utf8", 4, end)) as { id: number; op: string };
        held = held.subarray(end);
        if (tables && op === "meta") {
          const reply = Buffer.from(JSON.stringify({ id, ok: true, ...tables }));
          const head = Buffer.alloc(4);
          head.writeUInt32LE(reply.length, 0);
          connection.write(Buffer.concat([head, reply]));
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(`\0${socket.slice(1)}`, resolve));
  vi.stubEnv("LCB_SEARCH_SOCKET", socket);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await work();
  } finally {
    warn.mockRestore();
    closeSearchDaemons();
    for (const connection of connections) connection.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

function checkedGeneration(path: string): unknown {
  const checked = spawnSync(binary!, ["check", "--snapshot", path], { encoding: "utf8" });
  expect(checked.status).toBe(0);
  return (JSON.parse(checked.stdout) as { generation: unknown }).generation;
}

async function ask(socket: string, request: Record<string, unknown>) {
  const connection = new DaemonConnection(socket, () => {});
  try {
    const reply = await connection.call(request, 30_000);
    expect(reply.ok).toBe(true);
    return reply;
  } finally {
    connection.close();
  }
}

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
