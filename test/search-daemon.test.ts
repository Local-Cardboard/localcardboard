import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { publishImports } from "@/db/publish-search";
import type { Db } from "@/db/query";
import { snapshotPlan, stockPlan } from "@/db/search/closed-sql";
import {
  closeSearchDaemons,
  SearchDaemon,
  type Send,
  type Tables,
} from "@/db/search/daemon-client";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { daemonWords } from "@/db/search/daemon-search";
import { search, searchWithTimeLimit, WORD_GROUPS, type SearchRequest } from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { cardsAnswerReads, suggest } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { loadShops } from "@/db/shops";
import type { Answer } from "@/lib/request-log";
import { runSnapshot } from "@/tools/searchd-snapshot";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import {
  editedLine,
  idIn,
  importSnapshot,
  loadStock,
  suggestCardLines,
  suggestSetLines,
  testShops,
  tulsaArea,
} from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

const binary = ["release", "debug"]
  .map((profile) => `searchd/target/${profile}/lcb-search`)
  .filter((path) => existsSync(path))
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

const missingBinary =
  "No lcb-search binary in searchd/target/release or searchd/target/debug. Run `npm run searchd:build`.";
// Why the daemon tests cannot run here, or undefined when they can.
// The snapshot builder reads DATABASE_URL, so PGlite cannot serve them.
const cannotRun = !hasRealPostgres
  ? "They need local Postgres, and this run uses PGlite."
  : binary === undefined
    ? missingBinary
    : undefined;
const daemonRequired = process.env.LCB_SEARCH_DAEMON_TESTS === "required";
if (cannotRun !== undefined && !daemonRequired) {
  process.stderr.write(`test/search-daemon.test.ts skips its daemon tests. ${cannotRun}\n`);
}

const unreachable = postgres("postgresql:///lcb_unreachable", {
  host: join(tmpdir(), "lcb-search-daemon-no-postgres"),
  max: 1,
  connect_timeout: 1,
});
const noPostgres = drizzle({ client: unreachable });

const sol = idIn(suggestCardLines, "Sol Ring");
const counterspell = idIn(suggestCardLines, "Counterspell");
const SOL_RING_STOCK = { scryfallId: sol, quantity: 2, shopPrice: "2.50" };

const SOL_RING_HERE = { text: "sol ring", area: tulsaArea };
const COUNTERSPELLS_HERE = { text: "counterspell", area: tulsaArea };
const GENERATION = /^[0-9a-f]{64}$/;

let database: TestDatabase;

// The test cards and their stock, with `more` printings besides.
async function importCards(more: string[] = []) {
  await resetScryfall(database);
  await importSnapshot(database, {
    sets: suggestSetLines,
    printings: [...suggestCardLines, ...more],
  });
  await loadStock(database, [
    { shop: "test-downtown", ...SOL_RING_STOCK },
    { shop: "test-midtown", scryfallId: counterspell, finish: "foil", shopPrice: "3.00" },
    { shop: "test-oklahoma-city", scryfallId: idIn(suggestCardLines, "Lightning Bolt") },
    { shop: "test-unlisted", scryfallId: idIn(suggestCardLines, "Arcane Signet") },
  ]);
}

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await loadShops(database.db, testShops);
  await importCards();
});

async function verified(generation: string) {
  await database.db.execute(sql`DELETE FROM search_publication`);
  await database.db.execute(sql`INSERT INTO search_publication VALUES (1, 7, 7, 7, ${generation})`);
}

beforeEach(() => verified(TABLES_REPLY.generation));

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  closeSearchDaemons();
  await unreachable.end();
  await database.db.execute(sql`DELETE FROM search_publication`);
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

async function readAnswer({ response }: Answer) {
  return { caching: response.headers.get("Cache-Control"), body: await response.json() };
}

describe("runSnapshot", () => {
  it("limits only online builds to one reader and cleans up the plan on early refusal", () => {
    vi.stubEnv("DATABASE_URL", "postgresql:///lcb_unused");
    const dir = mkdtempSync(join(tmpdir(), "lcb-snapshot-epipe-"));
    try {
      const probe = join(dir, "probe.sh");
      const seen = join(dir, "seen.txt");
      const copied = join(dir, "copied.json");
      writeFileSync(
        probe,
        `#!/bin/sh\nprintf '%s\\n' "$@" > "${seen}"\ncp "$3" "${copied}"\nexit 7\n`,
      );
      chmodSync(probe, 0o755);
      const out = join(dir, "unused.bin");
      const online = ["--socket", join(dir, "search.sock")];
      for (const [extra, flag, readers] of [
        [[], "--closed-sql", []],
        [online, "--closed-sql", ["--jobs", "1"]],
        [["--stock-only"], "--stock-sql", []],
        [["--stock-only", ...online], "--stock-sql", []],
      ] as const) {
        expect(runSnapshot(["--binary", probe, "--out", out, ...extra])).toBe(7);
        const [, seenFlag, planPath, ...args] = readFileSync(seen, "utf8").trim().split("\n");
        expect(seenFlag).toBe(flag);
        const jobs = args.indexOf("--jobs");
        expect(jobs === -1 ? [] : args.slice(jobs, jobs + 2)).toEqual(readers);
        expect(planPath).not.toBe("-");
        expect(existsSync(planPath!)).toBe(false);
        expect(JSON.parse(readFileSync(copied, "utf8"))).toMatchObject({ version: 1 });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("with no LCB_SEARCH_SOCKET", () => {
  it("searches and suggests on Postgres", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const found = await search(database.db, SOL_RING_HERE);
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
      expect(await readAnswer(await answerSuggest(database.db, suggestRequest("sol")))).toEqual({
        caching: "public, max-age=3600",
        body: await fromPostgres(() => suggest(database.db, "sol")),
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toMatch(cantReach);
      expect(warn.mock.calls[0]?.[0]).toMatch(/\. Trying Postgres instead \(said once a minute\)$/);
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
  it.each([
    ["before", undefined],
    ["after", TABLES_REPLY],
  ])("falls back to Postgres %s the daemon sends its tables", async (_, tables) => {
    await withSilentDaemon(tables, async () => {
      const found = await searchWithTimeLimit(database.db, SOL_RING_HERE, 800);
      expect(found).toEqual(await fromPostgres(() => search(database.db, SOL_RING_HERE)));
      expect(found.ok && found.cards[0]).toMatchObject({ name: "Sol Ring", inStock: true });
    });
  });

  it("falls back to Postgres for a suggestion in its 200 ms", async () => {
    await withSilentDaemon(TABLES_REPLY, async () => {
      const answer = await readAnswer(await answerSuggest(database.db, suggestRequest("sol")));
      expect(answer).toEqual({
        caching: "public, max-age=3600",
        body: await fromPostgres(() => suggest(database.db, "sol")),
      });
      expect(answer.body.names[0]).toMatchObject({ name: "Sol Ring" });
    });
  });

  it("doesn't fall back when LCB_SEARCH_FALLBACK is off", async () => {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    await withSilentDaemon(undefined, async () => {
      await expect(searchWithTimeLimit(database.db, SOL_RING_HERE, 500)).rejects.toThrow(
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
        expect(searchWithTimeLimit(database.db, SOL_RING_HERE, 500)).rejects.toThrow(didntAnswer),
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
    await withSilentDaemon(reply, async () => {
      expect(await search(database.db, SOL_RING_HERE)).toEqual(
        await fromPostgres(() => search(database.db, SOL_RING_HERE)),
      );
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
      await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(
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

describe("with a daemon that sends a suggest reply this code can't read", () => {
  const cantRead = /^the search daemon sent a suggest reply this code can't read$/;

  it.each([
    ["rows to rank, as an older daemon does", { rows: [{ name: "Sol Ring" }] }],
    ["no readKeys", { syntax: false, names: [], confident: false }],
    ["confident as a string", { syntax: false, names: [], confident: "no", readKeys: [] }],
  ])("falls back to Postgres for %s", async (_, reply) => {
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        const suggested = await fromPostgres(() => suggest(database.db, "sol"));
        expect(suggested.mode === "name" && suggested.names[0]).toMatchObject({ name: "Sol Ring" });
        expect(await suggest(database.db, "sol")).toEqual(suggested);
        expect(await cardsAnswerReads(database.db, "sol")).toEqual(
          await fromPostgres(() => cardsAnswerReads(database.db, "sol")),
        );
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        await expect(suggest(database.db, "sol")).rejects.toThrow(cantRead);
        await expect(cardsAnswerReads(database.db, "sol")).rejects.toThrow(cantRead);
      },
      { suggest: reply },
    );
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
  ...[
    ...["sol ring", "t:dragon", "o:draw c:u order:name", "c:rg -t:land order:cmc direction:desc"],
    ...["id<=wu t:legendary", "s:dmr or b:ala or in:lea", "r:mythic pow>=5 tou<6"],
    ...["t:goblin or (t:elf -c:g)", "name:/^ancient/ unique:prints", "o:/[0-9]+ damage/"],
    ...["o:/(/ t:instant", "kw:flying t:angel", "kw:notakeyword"],
    ...["date>=2020-01-01 t:artifact year<2024", "a:avon", "lightning (bolt"],
    ...["very cryptic command", "very cryptic command unique:prints prefer:oldest", "shop:nowhere"],
    ...["lightnig bolt", "atraxa grand unifer", "function:removal", "produces:g t:land"],
    ...["m:{R}{R} or m:{U}{U}", "f:modern t:instant -is:foil", "t:token or border:silver"],
    ...["st:commander game:paper", "usd<1", "devotion:u", "devotion=uu", "devotion<r"],
    ...["devotion:{u/b}", "-devotion:r", "edhrec<100", "edhrec>=1000", "-edhrec<1", "edhrec>pow"],
    ...["mv=1.00000000000000001", "mv>1.00000000000000001", "mv<1.00000000000000001"],
    ...["mv!=1.00000000000000001", "mv=0.99999999999999999", "mv=1.00000000000000000"],
    // A quoted phrase's capitals fold one letter at a time on both sides: İ is i (LCB-159).
    ...['"LIGHTNING BOLT"', '"İ"', 'name:"İ" t:instant'],
  ].map((text) => ({ text })),
  ...[
    ...["sol ring", "is:foil", "shop:downtown", "shop:okc", "shopprice<3 lang:en"],
    ...["shopprice=2.50000000000000001", "shopprice<2.50000000000000001", "shopprice=2.50"],
  ].map((text) => ({ text, area: tulsaArea })),
  { text: "t:creature mv>=6", page: 2, pageSize: 5 },
  { text: "mv<=9 order:name direction:desc", page: 1, pageSize: 2 },
  { text: "mv<=9 order:name direction:desc", page: 2, pageSize: 2 },
  { text: "mv<=9 order:name direction:asc", page: 2, pageSize: 2 },
];

// Each line reaches other candidate lists: whole names and starts, names without "The",
// acronyms, word lists in and out of order, two- and three-letter parts, typos, marked
// words, OR, and the other names a card is printed or known by.
const SUGGESTIONS = [
  ...["sol rin", "lightnig bolt", "aether", "ancient dragon", "akroma's"],
  ...["sol ring or arcane signet", "goblin or elf", "t:goblin", "ab", "x", "", "very cryptic"],
  ...["atraxa grand unifer", "sol ring", "Fact or Fiction", "sol r", "brainst", "one ring"],
  ...["ten rings", "jtms", "jace mind", "mind sculptor jace", "bolt lightning", "of the"],
  ...["qx", "ol", "orn", "ulptor", "brainstrom", "blance", "briansotrm", "thoguhtsezie"],
  ...["tarmogoyd", "counterpsell", "firy intervention", "counter counter spell spell"],
  ...["t>armogoyf", "o>/rnithopter/", "pow>erbalance", "truth or c", "fire // ice"],
  ...["circle of protection: red", "jin-gitaxias tyrant", "lim-dul", "henneth annun"],
  ...["battle bus", "darksteel monolith", "jace beleren", "not a real magic card"],
];

describe.skipIf(cannotRun !== undefined && !daemonRequired)(
  "with a daemon serving a snapshot of the test database",
  () => {
    const socket = `@lcb-search-test-${process.pid}`;
    let folder: string;
    let snapshot: string;
    let daemon: ChildProcess | undefined;

    beforeAll(async () => {
      if (cannotRun !== undefined || binary === undefined) {
        const reason = cannotRun ?? missingBinary;
        throw new Error(
          `LCB_SEARCH_DAEMON_TESTS=required, but the daemon tests cannot run. ${reason}`,
        );
      }
      folder = mkdtempSync(join(tmpdir(), "lcb-search-daemon-"));
      snapshot = join(folder, "search.lcb-snap.bin");
      expect(runSnapshot(["--binary", binary, "--out", snapshot])).toBe(0);
      const serve = ["serve", "--snapshot", snapshot, "--socket", socket];
      daemon = spawn(binary, [...serve, "--threads", "2", "--idle-exit", "60"], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      await answering(socket);
    });

    afterAll(async () => {
      closeSearchDaemons();
      if (daemon) await stop(daemon, socket);
      if (folder) rmSync(folder, { recursive: true, force: true });
    });

    beforeEach(async () => {
      await verified(checkedGeneration(snapshot));
      vi.stubEnv("LCB_SEARCH_SOCKET", socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    });

    async function expectCounterspellsInBothShops() {
      const after = await search(database.db, COUNTERSPELLS_HERE);
      expect(after).toEqual(await fromPostgres(() => search(database.db, COUNTERSPELLS_HERE)));
      const shops = after.ok && after.cards[0]?.shops.map((shop) => shop.slug);
      expect(shops).toEqual(["test-downtown", "test-midtown"]);
    }

    it.each(SEARCHES)("searches $text as Postgres does", async (request) => {
      const searched = await fromPostgres(() => search(database.db, request));
      expect(await search(database.db, request)).toEqual(searched);
    });

    it.each([
      "sol ring is:nonfoil lang:en -shop:okc shopprice<3 unique:art",
      "sol ring (is:foil or shop:downtown) unique:prints prefer:oldest",
      "sol ring prints>0 kw:nonexistent",
    ])("opens the matching copy from either search for %s", async (text) => {
      const request = { text, area: tulsaArea };
      const found = await search(database.db, request);
      expect(found).toEqual(await fromPostgres(() => search(database.db, request)));
      if (!found.ok) throw new Error(found.refusal);
      const card = found.cards[0]!;
      const { slug, lowestShopPrice } = card.shops[0]!;
      const params = new URLSearchParams({
        q: text,
        printing: card.printing.scryfallId,
        shop: slug,
        price: lowestShopPrice!,
        place: "36.154,-95.9928",
        miles: "10",
      });
      const { response } = await answerCard(
        database.db,
        new Request(`http://localhost/?${params}`),
        {
          cardKey: card.cardKey,
        },
      );
      expect(await response.json()).toMatchObject({
        ok: true,
        offer: {
          status: "unchanged",
          currentPrice: "2.50",
          shop: "test-downtown",
          warnings: found.warnings,
          matches: [
            { ...SOL_RING_STOCK, finish: "nonfoil", language: "en", condition: "near_mint" },
          ],
        },
      });
    });

    async function expectSuggestsAsPostgres(text: string) {
      const suggested = await fromPostgres(() => suggest(database.db, text));
      expect(await suggest(database.db, text)).toEqual(suggested);
      expect(await cardsAnswerReads(database.db, text)).toEqual(
        await fromPostgres(() => cardsAnswerReads(database.db, text)),
      );
      expect(await readAnswer(await answerSuggest(database.db, suggestRequest(text)))).toEqual({
        caching: "public, max-age=3600",
        body: suggested,
      });
    }

    it.each(SUGGESTIONS)("suggests for %j as Postgres does", expectSuggestsAsPostgres);

    // The did-you-mean bar, as on Postgres (test/search-names.test.ts). Not `thrax`, as
    // Thraximundar has it in its name here.
    it.each([
      ["bonecrusher gaint", "Bonecrusher Giant"],
      ["brainstrom", undefined],
    ])("did you mean for %j gives %j", async (text, name) => {
      const result = await search(database.db, { text });
      expect(result.ok && result.didYouMean?.name).toBe(name);
    });

    it("allows a larger burst on the daemon than on Postgres", async () => {
      const ask = () =>
        answerSearch(database.db, new Request("http://127.0.0.1/api/search?q=sol+ring"));
      const burst = () => Promise.all(Array.from({ length: 25 }, ask));
      const onDaemon = await burst();
      const onPostgres = await fromPostgres(burst);
      for (const [answers, places] of [
        [onDaemon, 24],
        [onPostgres, 4],
      ] as const) {
        const served = answers.filter(({ response }) => response.ok);
        expect(served).toHaveLength(places);
        for (const { response } of served) {
          expect(await response.json()).toMatchObject({ ok: true, cards: [{ name: "Sol Ring" }] });
        }
        for (const { response } of answers.filter(({ response }) => !response.ok)) {
          expect(response.status).toBe(503);
          expect(await response.json()).toMatchObject({ refusal: "busy" });
        }
      }
    });

    it("answers /api/search as Postgres does", async () => {
      const address =
        "http://127.0.0.1/api/search?q=counterspell+or+sol+ring&place=36.154,-95.9928&miles=10&page=2&pageSize=1";
      const answer = async (db: Db) => readAnswer(await answerSearch(db, new Request(address)));
      const postgresAnswer = await fromPostgres(() => answer(database.db));
      expect(await answer(database.db)).toEqual(postgresAnswer);
      expect(postgresAnswer).toMatchObject({ caching: "no-store", body: { ok: true, total: 2 } });
    });

    it.each(["sol ring", "sol ring order:cmc order:name"])(
      "refuses %j out of time as Postgres does, before and after reading the tables",
      async (text) => {
        const request = { text };
        const refused = await fromPostgres(() => searchWithTimeLimit(database.db, request, 0));
        expect(refused).toMatchObject({ ok: false, refusal: "timed-out" });
        closeSearchDaemons();
        expect(await searchWithTimeLimit(database.db, request, 0)).toEqual(refused);
        expect(await search(database.db, request)).toMatchObject({ ok: true });
        expect(await searchWithTimeLimit(database.db, request, 0)).toEqual(refused);
      },
    );

    it("cannot authorize the daemon when the publication row cannot be read", async () => {
      await expect(search(noPostgres, SOL_RING_HERE)).rejects.toThrow();
      await expect(suggest(noPostgres, "sol")).rejects.toThrow();
    });

    it.each(["pending", "unverified", "other generation", "missing"] as const)(
      "rejects %s search data even with warm tables and after reconnecting",
      async (state) => {
        const before = await search(database.db, SOL_RING_HERE);
        expect(before).toMatchObject({ ok: true, total: 1 });
        const offered = await suggest(database.db, "sol ring");
        if (state === "pending")
          await database.db.execute(sql`UPDATE search_publication SET revision = 8`);
        if (state === "unverified")
          await database.db.execute(sql`UPDATE search_publication SET generation = NULL`);
        if (state === "other generation") await verified("de".repeat(32));
        if (state === "missing") await database.db.execute(sql`DELETE FROM search_publication`);
        for (const restart of [false, true]) {
          if (restart) closeSearchDaemons();
          await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/publication|published/);
          await expect(suggest(database.db, "sol ring")).rejects.toThrow(/publication|published/);
          await expect(cardsAnswerReads(database.db, "sol ring")).rejects.toThrow(
            /publication|published/,
          );
        }
        vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
        expect(await suggest(database.db, "sol ring")).toEqual(offered);
        expect(await search(database.db, SOL_RING_HERE)).toEqual(before);
      },
    );

    describe("search publication", () => {
      const state = () =>
        database.rows(
          sql`SELECT revision, full_revision, published_revision FROM search_publication`,
        );
      const publish = (...args: string[]) =>
        promisify(execFile)(process.execPath, [
          "--import",
          "tsx",
          "src/db/publish-search.ts",
          "--out",
          snapshot,
          "--socket",
          socket,
          "--binary",
          binary!,
          ...args,
        ]);

      beforeEach(async () => {
        await database.db.execute(sql`UPDATE search_publication SET revision = 8`);
      });

      it("leaves publication disabled without a target and refuses incomplete settings", async () => {
        vi.stubEnv("LCB_SEARCH_SNAPSHOT", "");
        await expect(publishImports(binary)).rejects.toThrow(/set both/);
        vi.stubEnv("LCB_SEARCH_SOCKET", "");
        expect(await publishImports(binary)).toBeUndefined();
        vi.stubEnv("LCB_SEARCH_SNAPSHOT", snapshot);
        await expect(publishImports(binary)).rejects.toThrow(/set both/);
        expect(await state()).toEqual([
          { revision: "8", full_revision: "7", published_revision: "7" },
        ]);
      });

      it("rejects the old generation when a previous publisher advances only the revision", async () => {
        await database.db.execute(sql`UPDATE search_publication SET published_revision = 8`);
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/publication/);
        await expect(suggest(database.db, "sol ring")).rejects.toThrow(/publication/);
        expect(JSON.parse((await publish()).stdout)).toMatchObject({
          revision: "8",
          refresh: "full",
          pending: false,
        });
        expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
      });

      it("holds a full build until allowed, then publishes stock automatically", async () => {
        vi.stubEnv("LCB_SEARCH_SNAPSHOT", snapshot);
        vi.stubEnv("LCB_SEARCH_FULL_BUILD", "");
        await database.db.execute(sql`UPDATE search_publication SET full_revision = 8`);
        await expect(publishImports(binary)).rejects.toThrow(/full build held/);
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/pending/);
        vi.stubEnv("LCB_SEARCH_FULL_BUILD", "allow");
        expect(await publishImports(binary)).toMatchObject({ revision: "8", refresh: "full" });
        vi.stubEnv("LCB_SEARCH_FULL_BUILD", "");
        await database.db.execute(sql`UPDATE search_publication SET revision = 9`);
        expect(await publishImports(binary)).toMatchObject({ revision: "9", refresh: "stock" });
        expect(await publishImports(binary)).toEqual({ status: "idle" });
        expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
      });

      it("publishes stock once and verifies the generation on disk and on the socket", async () => {
        const before = await ask(socket, { op: "stats" });
        const { stdout } = await publish();
        const after = await ask(socket, { op: "stats" });
        expect(after.builtAtMs).toBe(before.builtAtMs);
        expect(after.generation).not.toBe(before.generation);
        expect(checkedGeneration(snapshot)).toBe(after.generation);
        expect((await ask(socket, { op: "reload" })).generation).toBe(after.generation);
        expect(JSON.parse(stdout)).toMatchObject({
          revision: "8",
          refresh: "stock",
          generation: after.generation,
        });
        expect(await state()).toEqual([
          { revision: "8", full_revision: "7", published_revision: "8" },
        ]);
        expect(JSON.parse((await publish()).stdout)).toMatchObject({ status: "idle" });
        expect((await ask(socket, { op: "ping" })).generation).toBe(after.generation);
      });

      it.each(["missing", "damaged", "different"] as const)(
        "builds in full when the base is %s",
        async (base) => {
          const before = await ask(socket, { op: "stats" });
          rmSync(snapshot);
          if (base === "damaged") writeFileSync(snapshot, "old format");
          if (base === "different")
            expect(runSnapshot(["--binary", binary!, "--out", snapshot])).toBe(0);
          const { stdout } = await publish();
          const after = await ask(socket, { op: "stats" });
          expect(JSON.parse(stdout)).toMatchObject({
            refresh: "full",
            generation: after.generation,
          });
          expect(after.builtAtMs).not.toBe(before.builtAtMs);
          expect(checkedGeneration(snapshot)).toBe(after.generation);
        },
      );

      it.each(["stock", "full"] as const)(
        "excludes another publisher and leaves a later %s change pending",
        async (later) => {
          const first = later === "stock" ? "full" : "stock";
          if (first === "full")
            await database.db.execute(sql`UPDATE search_publication SET published_revision = 6`);
          const other = postgres(process.env.DATABASE_URL!, { max: 1 });
          let running: ReturnType<typeof publish> | undefined;
          try {
            await other.begin(async (tx) => {
              await tx.unsafe("LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE");
              running = publish();
              await waitingOnStockLine(tx, running);
              expect(spawnSync("flock", ["-n", `${snapshot}.lock`, "true"]).status).toBe(1);
              await expect(publish()).rejects.toThrow(/another search publisher/);
              await database.db.execute(
                sql`UPDATE search_publication SET revision = 9, full_revision = ${later === "full" ? 9 : 7}`,
              );
            });
          } finally {
            await other.end();
          }
          const published = await running;
          expect(JSON.parse(published!.stdout)).toMatchObject({
            revision: "8",
            refresh: first,
            pending: true,
          });
          expect(await state()).toEqual([
            { revision: "9", full_revision: later === "full" ? "9" : "7", published_revision: "8" },
          ]);
          expect(JSON.parse((await publish()).stdout)).toMatchObject({
            revision: "9",
            refresh: later,
            pending: false,
          });
        },
        15_000,
      );

      it("leaves a committed revision pending if killed after reload and before acknowledgement", async () => {
        const before = checkedGeneration(snapshot);
        const fail = join(folder, "interrupt.sh");
        writeFileSync(
          fail,
          `#!/bin/sh
if [ "$1" = check ]; then exec "${binary}" "$@"; fi
"${binary}" "$@" || exit 1
kill -KILL "$PPID"
`,
          { mode: 0o755 },
        );
        vi.stubEnv("TMPDIR", folder);
        await expect(publish("--binary", fail)).rejects.toMatchObject({ signal: "SIGKILL" });
        expect((await ask(socket, { op: "ping" })).generation).not.toBe(before);
        expect(checkedGeneration(snapshot)).toBe(before);
        expect(await state()).toEqual([
          { revision: "8", full_revision: "7", published_revision: "7" },
        ]);
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/pending/);
        await expect(suggest(database.db, "sol")).rejects.toThrow(/pending/);
        expect(JSON.parse((await publish()).stdout)).toMatchObject({
          revision: "8",
          pending: false,
        });
        expect(checkedGeneration(snapshot)).toBe((await ask(socket, { op: "ping" })).generation);
        const leftovers = readdirSync(folder).filter(
          (name) => name.includes(".publish") || name.startsWith("lcb-snapshot-plan-"),
        );
        expect(leftovers).toEqual([]);
      }, 15_000);

      it("uses the filesystem parent for the build, lock and permanent reload", async () => {
        const aliases = join(folder, "aliases");
        const current = join(aliases, "current");
        const release = join(folder, "release");
        const other = join(aliases, "search.lcb-snap.bin.publish");
        const saved = join(other, "snapshot");
        mkdirSync(other, { recursive: true });
        mkdirSync(release);
        symlinkSync(release, current);
        writeFileSync(saved, "keep");
        await database.db.execute(sql`UPDATE search_publication SET full_revision = revision`);
        try {
          const result = await publish("--out", `${current}/../search.lcb-snap.bin`);
          const generation = checkedGeneration(snapshot);
          expect(JSON.parse(result.stdout)).toMatchObject({ generation, refresh: "full" });
          expect((await ask(socket, { op: "reload" })).generation).toBe(generation);
          expect(readFileSync(saved, "utf8")).toBe("keep");
          expect(readdirSync(other)).toEqual(["snapshot"]);
        } finally {
          rmSync(aliases, { recursive: true });
          rmSync(release, { recursive: true });
        }
      });

      it("refuses a symlink in place of the snapshot", async () => {
        const alias = join(folder, "alias");
        symlinkSync(snapshot, alias);
        const before = checkedGeneration(snapshot);
        await expect(publish("--out", alias)).rejects.toThrow(/not a snapshot file/);
        expect(checkedGeneration(snapshot)).toBe(before);
        expect((await ask(socket, { op: "ping" })).generation).toBe(before);
      });

      it("retries after interrupted setup and cleanup without touching unrelated files", async () => {
        const prefix = join(folder, ".search.lcb-snap.bin.publish-");
        const empty = mkdtempSync(prefix);
        const foreign = mkdtempSync(prefix);
        const interrupted = mkdtempSync(prefix);
        writeFileSync(join(foreign, "owner"), "different owner");
        writeFileSync(join(foreign, "snapshot"), "keep");
        linkSync(`${snapshot}.lock`, join(interrupted, "owner"));
        mkdirSync(join(interrupted, "build"));
        writeFileSync(join(interrupted, "build", "snapshot.lock"), "");
        try {
          expect(JSON.parse((await publish()).stdout)).toMatchObject({ revision: "8" });
          expect(existsSync(interrupted)).toBe(false);
          expect(readdirSync(empty)).toEqual([]);
          expect(readFileSync(join(foreign, "snapshot"), "utf8")).toBe("keep");
        } finally {
          for (const path of [empty, foreign, interrupted]) {
            rmSync(path, { recursive: true, force: true });
          }
        }
      });

      it("will not acknowledge an unconfigured socket even when the daemon is live", async () => {
        const before = checkedGeneration(snapshot);
        vi.stubEnv("LCB_SEARCH_SOCKET", undefined);
        await expect(publish()).rejects.toThrow(/LCB_SEARCH_SOCKET/);
        expect(checkedGeneration(snapshot)).toBe(before);
        expect((await ask(socket, { op: "ping" })).generation).toBe(before);
        expect(await state()).toEqual([
          { revision: "8", full_revision: "7", published_revision: "7" },
        ]);
      });

      it("keeps the file and pending revision on a failed build or wrong socket", async () => {
        const before = checkedGeneration(snapshot);
        await expect(publish("--binary", "/bin/false")).rejects.toThrow(/build or reload failed/);
        await expect(publish("--socket", "@wrong")).rejects.toThrow(/LCB_SEARCH_SOCKET/);
        expect(checkedGeneration(snapshot)).toBe(before);
        expect(await state()).toEqual([
          { revision: "8", full_revision: "7", published_revision: "7" },
        ]);
      });

      it.each(["refusal", "wrong reload generation", "wrong serving generation"])(
        "keeps the last file and pending revision after a %s",
        async (failure) => {
          const before = checkedGeneration(snapshot);
          let serving = before;
          await withSilentDaemon(
            undefined,
            async () => {
              await expect(publish("--socket", process.env.LCB_SEARCH_SOCKET!)).rejects.toThrow(
                failure === "refusal" ? /refused the reload/ : /did not confirm generation/,
              );
            },
            {
              ping: () => ({ generation: serving }),
              reload: (path: string) => {
                if (failure === "refusal") return { ok: false, error: "refused" };
                const generation = checkedGeneration(path);
                if (failure === "wrong serving generation") return { generation };
                serving = generation;
                return { generation: "f".repeat(64) };
              },
            },
          );
          expect(checkedGeneration(snapshot)).toBe(before);
          expect(await state()).toEqual([
            { revision: "8", full_revision: "7", published_revision: "7" },
          ]);
        },
      );
    });

    it("sees new stock once update-stock tells it", async () => {
      const update = ["--binary", binary!, "--out", snapshot, "--socket", socket, "--stock-only"];
      const before = await search(database.db, COUNTERSPELLS_HERE);
      await loadStock(database, [
        { shop: "test-downtown", scryfallId: counterspell, shopPrice: "0.75" },
      ]);
      try {
        expect(await search(database.db, COUNTERSPELLS_HERE)).toEqual(before);
        expect(runSnapshot(update)).toBe(0);
        await verified(checkedGeneration(snapshot));
        await expectCounterspellsInBothShops();
        const solRing = await search(database.db, SOL_RING_HERE);
        expect(solRing).toEqual(await fromPostgres(() => search(database.db, SOL_RING_HERE)));
        expect(solRing).toMatchObject({ ok: true, total: 0 });
      } finally {
        await loadStock(database, [{ shop: "test-downtown", ...SOL_RING_STOCK }]);
        runSnapshot(update);
      }
    });

    it("takes the stock read time before update-stock reads, and keeps the build time", async () => {
      const before = await ask(socket, { op: "stats" });
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      let updating: Promise<number | null> | undefined;
      let [started, noted] = [0, 0];
      try {
        await other.begin(async (tx) => {
          await tx.unsafe("LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE");
          started = await postgresClock(tx);
          updating = updateStock(binary!, snapshot, socket);
          await waitingOnStockLine(tx, updating);
          noted = await postgresClock(tx);
        });
      } finally {
        await other.end();
      }
      expect(await updating).toBe(0);
      const after = await ask(socket, { op: "stats" });
      expect(after.stockAtMs).toBeGreaterThanOrEqual(started);
      expect(after.stockAtMs).toBeLessThan(noted);
      expect(after.builtAtMs).toBe(before.builtAtMs);
    });

    it("writes one read time as both times after a full build", async () => {
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const started = await postgresClock(other);
        expect(runSnapshot(["--binary", binary!, "--out", snapshot, "--socket", socket])).toBe(0);
        const ended = await postgresClock(other);
        const stats = await ask(socket, { op: "stats" });
        expect(stats.builtAtMs).toBe(stats.stockAtMs);
        expect(stats.builtAtMs).toBeGreaterThanOrEqual(started);
        expect(stats.builtAtMs).toBeLessThanOrEqual(ended);
      } finally {
        await other.end();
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
        await daemonTables.withTables(
          performance.now() + 5_000,
          tags,
          false,
          checkedGeneration(snapshot),
        );
        expect(runSnapshot(["--binary", binary!, "--out", other, "--socket", socket])).toBe(0);
        await verified(checkedGeneration(other));
        await daemonTables.withTables(
          performance.now() + 5_000,
          tags,
          false,
          checkedGeneration(other),
        );
        const served = await ask(socket, { op: "ping" });
        expect(served.generation).not.toBe(seen[0]);
        expect(seen).toEqual([seen[0], served.generation]);
        await expectCounterspellsInBothShops();
      } finally {
        daemonTables.close();
        await loadStock(database, [{ shop: "test-downtown", ...SOL_RING_STOCK }]);
        await ask(socket, { op: "reload", path: snapshot });
      }
    });

    it("refuses --stock-only on a missing or damaged file until a full build", async () => {
      const update = ["--binary", binary!, "--out", snapshot, "--socket", socket, "--stock-only"];
      const expected = await fromPostgres(() => search(database.db, SOL_RING_HERE));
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
        expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
        expect(runSnapshot(["--binary", binary!, "--out", snapshot, "--socket", socket])).toBe(0);
        restored = true;
        const { generation: rebuilt } = await ask(socket, { op: "ping" });
        await verified(checkedGeneration(snapshot));
        expect(rebuilt).toMatch(GENERATION);
        expect(rebuilt).not.toBe(before);
        expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
      } finally {
        if (!restored) runSnapshot(["--binary", binary!, "--out", snapshot, "--socket", socket]);
      }
    });

    it("keeps a zero-timeout caller from failing a concurrent cold-table search", async () => {
      closeSearchDaemons();
      const [expired, healthy] = await Promise.all([
        searchWithTimeLimit(database.db, { text: "sol ring order:cmc order:name" }, 0),
        search(database.db, { text: "sol ring" }),
      ]);
      expect(expired).toMatchObject({ ok: false, refusal: "timed-out" });
      expect(healthy).toMatchObject({ ok: true, total: 1 });
    });

    it("suggests as Postgres does after it reloads a snapshot with more names", async () => {
      const bolt = suggestCardLines.find((line) => JSON.parse(line).name === "Lightning Bolt")!;
      const wyrms = Array.from({ length: 600 }, (_, n) =>
        editedLine(bolt, 9000 + n, {
          oracle_id: syntheticId(9000 + n),
          name: `Sol Wyrm ${n}`,
          edhrec_rank: 1 + n * 3,
        }),
      );
      const { generation: before } = await ask(socket, { op: "ping" });
      const rebuild = ["--binary", binary!, "--out", snapshot, "--socket", socket];
      await suggest(database.db, "sol ring");
      try {
        await importCards(wyrms);
        expect(runSnapshot(rebuild)).toBe(0);
        await verified(checkedGeneration(snapshot));
        expect((await ask(socket, { op: "ping" })).generation).not.toBe(before);
        for (const text of ["sol ring", "sol r", "sol wyrm 42", "wyrm", "sol wrym 5", "ol"]) {
          await expectSuggestsAsPostgres(text);
        }
        for (const text of ["lightnig bolt", "brainstrom", "jtms", "one ring", "of the"]) {
          await expectSuggestsAsPostgres(text);
        }
      } finally {
        try {
          await importCards();
        } finally {
          runSnapshot(rebuild);
        }
      }
    }, 30_000);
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

// A daemon that answers only meta, with `tables`, and the ops in `answers`.
async function withSilentDaemon(
  tables: object | undefined,
  work: () => Promise<void>,
  answers: Record<string, object> = {},
) {
  const socket = `@lcb-search-test-silent-${process.pid}-${(silentDaemons += 1)}`;
  const connections = new Set<Socket>();
  const server = createServer((connection) => {
    connections.add(connection);
    let held = Buffer.alloc(0);
    connection.on("data", (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
        const end = 4 + held.readUInt32LE(0);
        const { id, op, path } = JSON.parse(held.toString("utf8", 4, end)) as {
          id: number;
          op: string;
          path: string;
        };
        held = held.subarray(end);
        const answer = op === "meta" ? tables : answers[op];
        if (answer) {
          const body = typeof answer === "function" ? answer(path) : answer;
          const reply = Buffer.from(JSON.stringify({ id, ok: true, ...body }));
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

function checkedGeneration(path: string): string {
  const checked = spawnSync(binary!, ["check", "--snapshot", path], { encoding: "utf8" });
  expect(checked.status).toBe(0);
  return (JSON.parse(checked.stdout) as { generation: string }).generation;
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

// Postgres's clock now, in ms, as the daemon's read times are taken.
async function postgresClock(session: Session): Promise<number> {
  const [row] = await session.unsafe<{ ms: string }[]>(
    "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::int8 AS ms",
  );
  return Number(row!.ms);
}

// A second Postgres session, or a transaction on one.
type Session = Pick<postgres.Sql, "unsafe">;

// Starts update-stock without waiting for it, so the test can hold its read.
function updateStock(binary: string, snapshot: string, socket: string): Promise<number | null> {
  const folder = mkdtempSync(join(tmpdir(), "lcb-stock-plan-"));
  const plan = join(folder, "plan.json");
  writeFileSync(plan, JSON.stringify(stockPlan()));
  const args = ["update-stock", "--stock-sql", plan, "--snapshot", snapshot, "--socket", socket];
  const child = spawn(binary, args, { stdio: ["ignore", "ignore", "inherit"] });
  return new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => resolve(code));
  }).finally(() => rmSync(folder, { recursive: true, force: true }));
}

// Waits, from the session that holds the lock, until a read of stock_line waits on it.
async function waitingOnStockLine(session: Session, updating: Promise<unknown>) {
  let ended = false;
  void updating.then(
    () => (ended = true),
    () => (ended = true),
  );
  for (;;) {
    const [lock] = await session.unsafe<{ waiting: boolean }[]>(
      `SELECT EXISTS (
        SELECT FROM pg_locks
        WHERE locktype = 'relation' AND NOT granted AND relation = 'stock_line'::regclass
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      ) AS waiting`,
    );
    if (lock!.waiting) return;
    if (ended) throw new Error(`update-stock ended before its read waited: ${await updating}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
