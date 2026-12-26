import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { answerCard } from "@/db/card-endpoint";
import { closeDbs, getDb } from "@/db/client";
import { readsBefore, type Db } from "@/db/query";
import { snapshotPlan, stockPlan } from "@/db/search/closed-sql";
import {
  closeSearchDaemons,
  SearchDaemon,
  throughDaemon,
  type Send,
  type Tables,
} from "@/db/search/daemon-client";
import { DaemonConnection, MESSAGES } from "@/db/search/daemon-connection";
import { daemonWords } from "@/db/search/daemon-search";
import {
  search,
  searchWithTimeLimit,
  TIME_LIMIT_MS,
  WORD_GROUPS,
  type SearchRequest,
} from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { cardsAnswerReads, suggest, suggestFromDaemon } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import type { Answer } from "@/lib/request-log";
import { runSnapshot } from "@/tools/searchd-snapshot";
import type { TestDatabase } from "./db";
import {
  closeDaemonDatabase,
  counterspell,
  daemonTestGate,
  importDaemonCards,
  openDaemonDatabase,
  SOL_RING_HERE,
  SOL_RING_STOCK,
  startSearchDaemon,
  TABLES,
  TABLES_REPLY,
  verified,
  waitingOnStockLine,
  withSilentDaemon,
  type RunningDaemon,
  type Session,
} from "./search-daemon-fixture";
import {
  daemonManaLines,
  editedLine,
  loadPrices,
  loadStock,
  manaSearches,
  suggestCardLines,
  testArea,
} from "./search-fixtures";
import { ids, line, syntheticId } from "./scryfall-fixtures";

const daemonAvailability = daemonTestGate("test/search-daemon.test.ts");

const unreachable = postgres("postgresql:///lcb_unreachable", {
  host: join(tmpdir(), "lcb-search-daemon-no-postgres"),
  max: 1,
  connect_timeout: 1,
});
const noPostgres = drizzle({ client: unreachable });

const COUNTERSPELLS_HERE = { text: "counterspell", area: testArea };
const GENERATION = /^[0-9a-f]{64}$/;

let database: TestDatabase;

beforeAll(async () => {
  database = await openDaemonDatabase();
});

beforeEach(() => verified(database, TABLES_REPLY.generation));

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  closeSearchDaemons();
  await unreachable.end();
  await closeDaemonDatabase(database);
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
  const nobody = `/tmp/lcb-search-test-nobody-${process.pid}.sock`;
  const cantReach = new RegExp(`^can't reach the search daemon at ${nobody} \\(ECONNREFUSED\\)`);

  // A server deletes its socket file as it closes, so move the file first, as if it crashed.
  beforeAll(async () => {
    const server = createServer().listen(`${nobody}.open`);
    await once(server, "listening");
    renameSync(`${nobody}.open`, nobody);
    await new Promise((resolve) => server.close(resolve));
  });

  afterAll(() => rmSync(nobody, { force: true }));

  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", nobody);
  });

  // Resets the once-a-minute warning, so a later test can expect its own.
  afterEach(closeSearchDaemons);

  it("answers from Postgres by default, warning once a minute", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const request = { text: "t:artifact mv=1", area: testArea };
      const searched = await fromPostgres(() => search(database.db, request));
      expect(await search(database.db, request)).toEqual(searched);
      const suggested = await fromPostgres(() => suggest(database.db, "counterspel"));
      expect(await suggest(database.db, "counterspel")).toEqual(suggested);
      expect(await readAnswer(await answerSuggest(database.db, suggestRequest("sol")))).toEqual({
        caching: "public, max-age=3600",
        body: { ok: true, ...(await fromPostgres(() => suggest(database.db, "sol"))) },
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

describe("when neither reader answers", () => {
  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", `@no-spare-${process.pid}`);
  });

  it("answers from Postgres and says once a minute why the second reader failed", async () => {
    const healthy = await fromPostgres(() => suggest(database.db, "sol rin"));
    await withSilentDaemon(
      undefined,
      async () => {
        for (let call = 0; call < 2; call++) {
          const answer = await answerSuggest(database.db, suggestRequest("sol rin"));
          expect(await readAnswer(answer)).toEqual({
            caching: "public, max-age=3600",
            body: { ok: true, ...healthy },
          });
        }
        expect(vi.mocked(console.warn).mock.calls).toEqual([
          [expect.stringMatching(/^can't reach the search daemon at @no-spare-.+ Trying Postgres/)],
        ]);
      },
      { suggest: { ok: false, timedOut: true } },
    );
  });

  it("leaves most of the 200 ms for Postgres when both readers miss a suggestion", async () => {
    const limits: number[] = [];
    const reply = (_path: unknown, timeLimitMs: number) => {
      limits.push(timeLimitMs);
      return { syntax: false, names: [], confident: false, readKeys: [] };
    };
    await withSilentDaemon(
      undefined,
      async () => {
        const ask = () => answerSuggest(database.db, suggestRequest("sol"));
        await ask();
        expect(limits[0]).toBeLessThan(40);
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        await ask();
        expect(limits[1]).toBeGreaterThan(90);
      },
      { suggest: reply },
    );
  });

  it("ignores inherited answers on the silent daemon", async () => {
    const suggest = vi.fn(() => ({ syntax: false, names: [], confident: false, readKeys: [] }));
    const answers = Object.create({ suggest }) as Record<string, object>;
    await withSilentDaemon(
      undefined,
      async (received) => {
        await suggestFromDaemon(database.db, "sol", performance.now() + 280);
        expect(received).toEqual(["suggest"]);
        expect(suggest).not.toHaveBeenCalled();
      },
      answers,
    );
  });

  it("spends no time checking a silent reader on a short request", async () => {
    await withSilentDaemon(undefined, async (received) => {
      expect(await suggestFromDaemon(database.db, "sol", performance.now() + 280)).toBeUndefined();
      expect(received).toEqual(["suggest"]);
    });
  });

  it("goes to Postgres before the stalled pair can hold up the line", async () => {
    const expected = await fromPostgres(() => search(database.db, SOL_RING_HERE));
    await withSilentDaemon(TABLES_REPLY, async (received) => {
      const start = performance.now();
      expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
      expect(performance.now() - start).toBeLessThan(1_500);
      expect(received).toContain("search");
      const sent = received.length;
      const result = await suggest(database.db, "sol");
      expect(result).toHaveProperty("names.0.name", "Sol Ring");
      expect(received).toHaveLength(sent);
    });
  });

  it("tries the readers again and respects a change to daemon only", async () => {
    await withSilentDaemon(undefined, async (received, replies) => {
      const read = () => suggestFromDaemon(database.db, "sol", performance.now() + 1_200);
      expect(await read()).toBeUndefined();
      const sent = received.length;
      replies.set("suggest", { syntax: false, names: [], confident: false, readKeys: [] });
      replies.set("stats", { generation: TABLES_REPLY.generation });
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
      await expect(read()).resolves.toMatchObject({ names: [] });
      expect(received.length).toBeGreaterThan(sent);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
      const now = performance.now.bind(performance);
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + 2_000);
      try {
        await expect(read()).resolves.toMatchObject({ names: [] });
      } finally {
        clock.mockRestore();
      }
    });
  });

  it("lets just one request check a silent reader for recovery", async () => {
    await withSilentDaemon(undefined, async (received) => {
      const read = () => suggestFromDaemon(database.db, "sol", performance.now() + 1_200);
      expect(await read()).toBeUndefined();
      const before = received.length;
      const now = performance.now.bind(performance);
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + 2_000);
      try {
        expect(await Promise.all(Array.from({ length: 8 }, read))).toEqual(
          Array(8).fill(undefined),
        );
        expect(received.slice(before)).toHaveLength(1);
      } finally {
        clock.mockRestore();
      }
    });
  });

  it("does not let a stale standby hide that the primary is frozen", async () => {
    const old = "cd".repeat(32);
    const stale = { generation: old, meta: { ...TABLES, generation: old } };
    await withSilentDaemon(
      stale,
      async () => {
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", process.env.LCB_SEARCH_SOCKET);
        await withSilentDaemon(TABLES_REPLY, async () => {
          const start = performance.now();
          const found = await search(database.db, SOL_RING_HERE);
          expect(found).toMatchObject({ ok: true, cards: [{ name: "Sol Ring" }] });
          expect(performance.now() - start).toBeLessThan(1_500);
        });
      },
      { stats: { generation: old } },
    );
  });

  it("lets a long search finish while a reader can still answer", async () => {
    await withSilentDaemon(
      undefined,
      async () => {
        const result = await throughDaemon(database.db, performance.now() + 2_000, async () => {
          await delay(400);
          return { current: true };
        });
        expect(result).toEqual({ current: true });
      },
      { stats: { generation: TABLES_REPLY.generation } },
    );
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

  it("goes to Postgres soon when the only daemon is silent", async () => {
    const expected = await fromPostgres(() => search(database.db, SOL_RING_HERE));
    await withSilentDaemon(TABLES_REPLY, async (received) => {
      const start = performance.now();
      expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
      expect(performance.now() - start).toBeLessThan(1_500);
      expect(received).toContain("search");
    });
  });

  it("falls back to Postgres for a suggestion in its 200 ms", async () => {
    await withSilentDaemon(TABLES_REPLY, async () => {
      const answer = await readAnswer(await answerSuggest(database.db, suggestRequest("sol")));
      expect(answer).toEqual({
        caching: "public, max-age=3600",
        body: { ok: true, ...(await fromPostgres(() => suggest(database.db, "sol"))) },
      });
      expect(answer.body.names[0]).toMatchObject({ name: "Sol Ring" });
    });
  });

  it.each([
    ["no", undefined],
    ["too many", [true]],
    ["numbers as", [1]],
    ["no shops or", null],
  ])("uses Postgres when a snapshot has %s stock arrival flags", async (_, arrived) => {
    const expected = await fromPostgres(() => search(database.db, SOL_RING_HERE));
    const one = arrived?.length === 1 && arrived[0] === 1;
    const shop = { slug: ["a"], name: ["A"], lat: [0], lng: [0], listed: [0] };
    const shops = arrived === null ? undefined : { ...TABLES.shops, ...(one && shop), arrived };
    const legacy = { ...TABLES_REPLY, meta: { ...TABLES_REPLY.meta, shops } };
    await withSilentDaemon(
      legacy,
      async () => {
        expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(
          /without stock arrival flags/,
        );
      },
      { search: { areaShops: [], rows: [], images: [], total: 0, leftOut: 0 } },
    );
  });

  it("uses Postgres when a previous daemon returns a page without images", async () => {
    const expected = await fromPostgres(() => search(database.db, SOL_RING_HERE));
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/without printing images/);
      },
      { search: { areaShops: [], rows: [], total: 0, leftOut: 0 } },
    );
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

  describe("for a suggestion with LCB_SEARCH_FALLBACK off", () => {
    beforeEach(() => vi.stubEnv("LCB_SEARCH_FALLBACK", "off"));

    async function ask() {
      const start = performance.now();
      const answer = await answerOrRefuse(() =>
        answerSuggest(database.db, suggestRequest("sol rin")),
      );
      const elapsed = performance.now() - start;
      return { status: answer.response.status, ...(await readAnswer(answer)), elapsed };
    }

    async function expectRefusedSoon() {
      const { elapsed, ...answer } = await ask();
      expect(answer).toMatchObject({
        status: 503,
        caching: "no-store",
        body: { ok: false, refusal: "unavailable" },
      });
      expect(elapsed).toBeGreaterThan(190);
      expect(elapsed).toBeLessThan(700);
    }

    it("answers 503 soon after 200 ms, then the names once the daemon answers", async () => {
      await withSilentDaemon(undefined, async (_, replies) => {
        await expectRefusedSoon();
        const names = [{ name: "Sol Ring", face: "Sol Ring", cardKey: "sol", tier: "prefix" }];
        replies.set("suggest", { syntax: false, names, confident: true, readKeys: [] });
        expect(await ask()).toMatchObject({ status: 200, body: { ok: true, names } });
      });
    });

    it("answers 503 soon after 200 ms when neither daemon of a pair answers", async () => {
      await withSilentDaemon(undefined, async (standbyReceived) => {
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", process.env.LCB_SEARCH_SOCKET);
        await withSilentDaemon(undefined, async (received) => {
          await expectRefusedSoon();
          // Each is asked once, and then only whether it still runs.
          expect([received, standbyReceived]).toEqual(Array(2).fill(["suggest", "stats"]));
        });
      });
    });

    const outOfTime = (_path: unknown, timeLimitMs: number) =>
      delay(timeLimitMs, { ok: false, timedOut: true, error: "timed out" });
    it.each([
      ["a running daemon uses all of its time", { suggest: outOfTime }],
      // It leaves the request in line, but still says which generation it serves.
      ["every worker of a daemon is busy", { stats: { generation: TABLES_REPLY.generation } }],
    ])("answers with an empty list when %s", async (_, answers) => {
      await withSilentDaemon(
        undefined,
        async () => {
          expect(await ask()).toMatchObject({
            status: 200,
            caching: "no-store",
            body: { ok: true, mode: "name", names: [] },
          });
        },
        answers,
      );
    });
  });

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
    ["rows to rank", { rows: [{ name: "Sol Ring" }] }],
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

describe("with a daemon that offers two names alike but for their capitals", () => {
  // search-names.test.ts has Postgres's answer.
  it("suggests the first by its characters, as Postgres does", async () => {
    const names = ["Zurgo and Xa", "Zurgo And Xa"];
    const nothing = { total: 0, leftOut: 0, rows: [], images: [], areaShops: [], dym: names };
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        expect(await search(database.db, { text: "zurgo xa ad" })).toMatchObject({
          didYouMean: { name: "Zurgo And Xa" },
        });
      },
      { search: nothing },
    );
  });
});

describe("with a daemon that offers thousands of names for a long search", () => {
  // Splitting the typed text again for each name held up every other request for seconds.
  it("scores them all without splitting the typed text for each", async () => {
    const others = String.fromCodePoint(...Array.from({ length: 998 }, (_, k) => 0xac00 + k * 11));
    const names = Array.from({ length: 5_000 }, (_, k) => `Elder Number ${k} // Other ${k}er`);
    const nothing = { total: 0, leftOut: 0, rows: [], images: [], areaShops: [], dym: names };
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        // The first search on a daemon also reads its tables.
        await search(database.db, { text: "er" });
        const start = performance.now();
        const found = await search(database.db, { text: `er${others}` });
        expect(performance.now() - start).toBeLessThan(1_000);
        expect(found).toMatchObject({ ok: true, total: 0 });
        expect(found).not.toHaveProperty("didYouMean");
      },
      { search: nothing },
    );
  });
});

// With more searches than it can run, the daemon counts each one's wait in its time.
describe("with a daemon that gives up on its half of the time", () => {
  const givesUp = { ok: false, timedOut: true };
  const answers = { search: givesUp, suggest: givesUp };
  const request = { text: "sol ring", includeUnstocked: true };

  it("gives Postgres the rest and says so once a minute", async () => {
    await withSilentDaemon(
      TABLES_REPLY,
      async (received) => {
        const found = await fromPostgres(() => search(database.db, request));
        const suggested = await fromPostgres(() => suggest(database.db, "sol"));
        expect(await search(database.db, request)).toEqual(found);
        expect(await suggest(database.db, "sol")).toEqual(suggested);
        expect(received).toEqual(["meta", "search", "suggest"]);
        expect(vi.mocked(console.warn).mock.calls).toEqual([
          ["the search daemon ran out of time. Trying Postgres instead (said once a minute)"],
        ]);
      },
      answers,
    );
  });

  // Four slow patterns would hold every place on Postgres and turn all other searches away.
  it.each(["regex_check", "search"])(
    "keeps a search with a pattern off Postgres when its %s runs out of time",
    async (op) => {
      await withSilentDaemon(
        TABLES_REPLY,
        async (received) => {
          const text = String.raw`sol o:/\b(\w{3,}) .*\1.*\1/`;
          const answer = await search(database.db, { ...request, text });
          expect(answer).toMatchObject({ ok: false, refusal: "timed-out" });
          expect(received.at(-1)).toBe(op);
        },
        { ...answers, regex_check: { problems: [null] }, [op]: givesUp },
      );
    },
  );

  it("gives Postgres a search whose only pattern is ignored", async () => {
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        const answer = await search(database.db, { ...request, text: "sol ring o:/(/" });
        expect(answer).toMatchObject({ ok: true, total: 1 });
      },
      { ...answers, regex_check: { problems: ["missing )"] } },
    );
  });

  it("still says the search is too slow with the fallback off", async () => {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        expect(await search(database.db, request)).toMatchObject({
          ok: false,
          refusal: "timed-out",
        });
      },
      answers,
    );
  });
});

// The daemon can't read 63 brackets inside each other, so each such search would take a place on
// Postgres however idle the daemon is.
describe("with a search nested too deep for the daemon", () => {
  const nested = (depth: number) => `${"(a ".repeat(depth)}a${")".repeat(depth)}`;
  const orPostgres = (text: string) =>
    searchWithTimeLimit(database.db, { text }, TIME_LIMIT_MS, () => "postgres");
  const answers = {
    regex_check: { problems: [null] },
    search: { total: 0, leftOut: 0, rows: [], images: [], areaShops: [] },
  };

  it.each([
    ["with a pattern", String.raw`o:/\b(\w{3,}) .*\1.*\1/ or ${nested(63)}`],
    ["without one", nested(63)],
  ])("keeps it off Postgres, %s", async (_, text) => {
    await withSilentDaemon(
      TABLES_REPLY,
      async (received) => {
        expect(await orPostgres(text)).toMatchObject({ ok: false, refusal: "timed-out" });
        expect(received).not.toContain("search");
      },
      answers,
    );
  });

  it("still asks the daemon for the deepest search it reads", async () => {
    await withSilentDaemon(
      TABLES_REPLY,
      async (received) => {
        expect(await orPostgres(nested(62))).toMatchObject({ ok: true });
        expect(received.at(-1)).toBe("search");
      },
      answers,
    );
  });
});

// deploy/dev/sync.sh restarts the API on the new release before search.sh stops the old daemon.
describe("with a daemon from another release", () => {
  const sol = SOL_RING_STOCK.scryfallId;
  const row = [sol, 1, "Sol Ring", sol, "cmd", "261", "2011-06-17", 0];
  // An older release may have sent the set code before the name.
  const moved = [sol, 1, "cmd", sol, "Sol Ring", "261", "2011-06-17", 0];
  const anotherRelease = /comes from another release/;
  const replies = (rows: unknown[][], names: string[], more: object = {}) => ({
    search: { total: 1, leftOut: 0, rows, images: [null], areaShops: [], ...more },
    suggest: {
      syntax: false,
      names: names.map((name) => ({ name })),
      confident: true,
      readKeys: ["sol"],
      ...more,
    },
  });
  const request = { text: "sol ring", includeUnstocked: true };
  const names = async () => {
    const found = await search(database.db, request);
    const suggested = await suggest(database.db, "sol");
    return {
      found: found.ok && found.cards.map(({ name }) => name),
      suggested: suggested.mode === "name" && suggested.names[0]!.name,
    };
  };

  it("reads the same replies from its own release", async () => {
    await withSilentDaemon(
      TABLES_REPLY,
      async () => {
        vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
        expect(await names()).toEqual({ found: ["Sol Ring"], suggested: "Sol Ring" });
      },
      replies([row], ["Sol Ring"]),
    );
  });

  it.each([
    ["from before replies were numbered", undefined],
    ["older", MESSAGES - 1],
    ["newer", MESSAGES + 1],
  ])("answers from Postgres while the daemon is %s", async (_, messages) => {
    const right = { found: ["Sol Ring"], suggested: "Sol Ring" };
    // A refused table read stops both, so each reply is also tried after good tables.
    for (const oldTables of [{ ...TABLES_REPLY, messages }, TABLES_REPLY]) {
      let tables: object = oldTables;
      await withSilentDaemon(
        () => tables,
        async (_received, byOperation) => {
          vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
          expect(await names()).toEqual(right);
          vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
          await expect(search(database.db, request)).rejects.toThrow(anotherRelease);
          await expect(suggest(database.db, "sol")).rejects.toThrow(anotherRelease);

          // This release's own daemon closes the old one's connection as it takes the socket.
          closeSearchDaemons();
          tables = TABLES_REPLY;
          for (const [op, reply] of Object.entries(replies([row], ["Sol Ring"]))) {
            byOperation.set(op, reply);
          }
          expect(await names()).toEqual(right);
        },
        replies([moved], ["cmd"], { messages }),
      );
    }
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
    // So do a set's code and a border.
    ...["s:İKO", "b:İNV", "in:İKO", "date=İKO", "border:sİlver"],
    // pg_trgm takes ² for no part of a word.
    "sol² rin²",
    // 3VL copy-word combinations and indexed copy/set/rarity/flavor/flag predicates.
    ...["(shopprice<5 OR usd<5)", "(shopprice<5 OR usd<5) include:unstocked"],
    ...["-(is:foil shopprice<5)", "-(is:foil shopprice<5) include:unstocked"],
    ...["-(shopprice>100 t:creature) include:unstocked", "-shopprice>100 include:unstocked"],
    ...["lang:ja -is:etched", "lang:ja -is:etched include:unstocked"],
    ...["is:etched -lang:ja include:unstocked", "shop:downtown OR s:dmr"],
    ...["shop:downtown OR s:dmr include:unstocked", "shop:downtown OR is:foil include:unstocked"],
    ...["(lang:ja OR shopprice<5) -is:foil include:unstocked", "usd>5 include:unstocked"],
    ...["usdfoil>5 include:unstocked", "r>=rare", "r!=common", "in:dmr", "s:dmr,lea"],
    ...[
      "is:phyrexian include:unstocked",
      "is:gamechanger include:unstocked",
      "is:reserved include:unstocked",
    ],
  ].map((text) => ({ text })),
  ...[
    ...["sol ring", "is:foil", "shop:downtown", "shop:okc", "shopprice<3 lang:en"],
    ...["shopprice=2.50000000000000001", "shopprice<2.50000000000000001", "shopprice=2.50"],
  ].map((text) => ({ text, area: testArea })),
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

describe.skipIf(daemonAvailability.skip)(
  "with a daemon serving a snapshot of the test database",
  () => {
    let running: RunningDaemon;

    function rebuild() {
      return runSnapshot([
        "--binary",
        running.binary,
        "--out",
        running.snapshot,
        "--socket",
        running.socket,
      ]);
    }

    beforeAll(async () => {
      running = await startSearchDaemon(daemonAvailability.requireBinary(), "lcb-search-daemon-");
    });

    afterAll(async () => {
      await running?.stop();
    });

    beforeEach(async () => {
      await verified(database, running.checkedGeneration());
      vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    });

    // Falling back to Postgres warns once a minute. Resets that, so a later test can expect
    // its own warning. The other tests keep sharing one connection, as API requests do.
    afterEach(() => {
      if (process.env.LCB_SEARCH_FALLBACK !== "off") closeSearchDaemons();
    });

    // Vitest fails a test at its time limit but can't stop it. What's left of one that changes
    // the cards, the snapshot or its publication would change them under later tests, so the
    // next test waits for it to end.
    let changing: Promise<void> | undefined;

    function changingSharedData(): Disposable {
      let ended!: () => void;
      changing = new Promise((resolve) => (ended = resolve));
      return { [Symbol.dispose]: ended };
    }

    afterEach(() => {
      const pending = changing;
      changing = undefined;
      return pending;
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

    it("answers searches and suggestions while others fill their pools in Postgres", async () => {
      const holds: Promise<void>[] = [];
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let held = 0;
      const hold = async (tx: Db) => {
        await tx.execute(sql`SELECT 1`);
        held++;
        await released;
      };
      for (const db of [getDb("search"), getDb("suggest")]) {
        const read = readsBefore(db, performance.now() + 60_000);
        for (let k = 0; k < db.$client.options.max; k++) holds.push(read(hold));
      }
      try {
        await vi.waitFor(() => expect(held).toBe(holds.length));
        const request = new Request("http://127.0.0.1/api/search?q=counterspell");
        const found = await readAnswer(await answerSearch(getDb("search"), request));
        expect(found.body).toMatchObject({ ok: true, cards: [{ name: "Counterspell" }] });
        const typed = await answerSuggest(getDb("suggest"), suggestRequest("counterspel"));
        expect((await readAnswer(typed)).body).toMatchObject({ names: [{ name: "Counterspell" }] });
      } finally {
        release();
        await Promise.all(holds);
        await closeDbs();
      }
    });

    describe("the market price of a finish that's gone (LCB-360)", { shuffle: false }, () => {
      const listFinishes = (finishes: string) =>
        database.db.execute(sql`UPDATE card_printing
          SET data = jsonb_set(data, '{finishes}', ${finishes}::text::jsonb)
          WHERE scryfall_id = ${counterspell}`);

      beforeAll(async () => {
        await listFinishes('["nonfoil", "foil"]');
        await loadPrices(database, [{ scryfallId: counterspell, finish: "foil", price: "5.00" }]);
      });

      afterAll(async () => {
        await importDaemonCards(database);
        expect(rebuild()).toBe(0);
      });

      it.each([
        ["finds it while the finish is listed", '["nonfoil", "foil"]', 1],
        ["leaves it out once the finish is gone", '["nonfoil"]', 0],
        ["finds it once the finish is listed again", '["nonfoil", "foil"]', 1],
      ])("%s, as Postgres does", async (_, finishes, total) => {
        using _changing = changingSharedData();
        await listFinishes(finishes);
        expect(rebuild()).toBe(0);
        await verified(database, running.checkedGeneration());
        for (const text of ["usdfoil=5", "usd=5", "usd=5 include:unstocked", "cheapest:usd"]) {
          const request = { text: `counterspell unique:prints ${text}` };
          const result = await search(database.db, request);
          expect(result).toEqual(await fromPostgres(() => search(database.db, request)));
          expect(result).toMatchObject({ ok: true, total });
        }
      });
    });

    describe("produced mana, face costs and devotion", () => {
      let generation: string;

      beforeAll(async () => {
        await importDaemonCards(database, daemonManaLines);
        expect(rebuild()).toBe(0);
        generation = running.checkedGeneration();
        expect((await running.ask({ op: "ping" })).generation).toBe(generation);
      });

      afterAll(async () => {
        await importDaemonCards(database);
        expect(rebuild()).toBe(0);
      });

      it.each(Object.values(manaSearches).flat())(
        "finds the expected printings on both paths for $text",
        async ({ text, expected }) => {
          const beforePostgres = vi.fn(() => undefined);
          const postgresResult = await fromPostgres(() =>
            searchWithTimeLimit(database.db, { text }, TIME_LIMIT_MS, beforePostgres),
          );
          expect(beforePostgres).toHaveBeenCalledOnce();
          expect(postgresResult).toMatchObject(expected);

          const call = vi.spyOn(DaemonConnection.prototype, "call");
          try {
            const daemonResult = await searchWithTimeLimit(
              database.db,
              { text },
              TIME_LIMIT_MS,
              () => {
                throw new Error("Expected a daemon search, reached Postgres");
              },
            );
            expect(call).toHaveBeenCalledWith(
              expect.objectContaining({ op: "search", gen: generation }),
              expect.any(Number),
            );
            expect(daemonResult).toMatchObject(expected);
            expect(daemonResult).toEqual(postgresResult);
          } finally {
            call.mockRestore();
          }
        },
      );
    });

    it.each([
      "sol ring is:nonfoil lang:en -shop:okc shopprice<3 unique:art",
      "sol ring (is:foil or shop:downtown) unique:prints prefer:oldest",
      "sol ring prints>0 kw:nonexistent",
    ])("opens the matching copy from either search for %s", async (text) => {
      const request = { text, area: testArea };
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
        body: { ok: true, ...suggested },
      });
    }

    it.each(SUGGESTIONS)("suggests for %j as Postgres does", expectSuggestsAsPostgres);

    describe("with a standby", () => {
      beforeEach(() => {
        vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", running.socket);
        vi.stubEnv("LCB_SEARCH_SOCKET", `@offline-${process.pid}`);
      });

      it("keeps search, suggestions and the cards a suggestion reads on the published copy", async () => {
        await expectSuggestsAsPostgres("lightnig bolt");
        const expected = await fromPostgres(() => search(database.db, SOL_RING_HERE));
        expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
      });

      it("still answers if the first daemon stops replying", async () => {
        await withSilentDaemon(undefined, async () => {
          const found = await searchWithTimeLimit(database.db, SOL_RING_HERE, 800);
          expect(found).toMatchObject({ ok: true, cards: [{ name: "Sol Ring" }] });
          const answer = await readAnswer(await answerSuggest(database.db, suggestRequest("sol")));
          expect(answer.body.names[0]).toMatchObject({ name: "Sol Ring" });
        });
      });

      it("leaves a silent reader alone while the spare answers the next keystrokes", async () => {
        await withSilentDaemon(undefined, async (received) => {
          for (const text of ["sol", "sol r", "sol ri"]) {
            expect(await suggest(database.db, text)).toHaveProperty("names.0.name", "Sol Ring");
          }
          expect(received).toEqual(["suggest"]);
        });
      });

      it("sends one request to check for recovery while the others keep using the spare", async () => {
        await withSilentDaemon(undefined, async (received) => {
          const ask = () => suggest(database.db, "sol ring");
          await ask();
          const now = performance.now.bind(performance);
          const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + 2_000);
          try {
            const answers = await Promise.all(Array.from({ length: 8 }, ask));
            for (const answer of answers) expect(answer).toHaveProperty("names.0.name", "Sol Ring");
            expect(received).toEqual(["suggest", "suggest"]);
          } finally {
            clock.mockRestore();
          }
        });
      });

      it("still tries the first reader when the preferred spare fails", async () => {
        const answer = vi
          .fn()
          .mockReturnValueOnce({ ok: false, error: "offline" })
          .mockReturnValue({ syntax: false, names: [], confident: false, readKeys: [] });
        await withSilentDaemon(
          undefined,
          async () => {
            expect(await suggest(database.db, "sol")).toHaveProperty("names.0.name", "Sol Ring");
            vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", `@missing-${process.pid}`);
            expect(await suggest(database.db, "sol ring")).toMatchObject({ names: [] });
          },
          { suggest: answer },
        );
      });

      it("finishes a burst larger than the active line without making players resubmit", async () => {
        const requests = Array.from(
          { length: 60 },
          (_, i) =>
            new Request(
              `http://127.0.0.1/api/search?q=counterspell+or+sol+ring&pageSize=1&page=${1 + (i % 2)}`,
            ),
        );
        const answers = await Promise.all(
          requests.map((request) => answerSearch(database.db, request)),
        );
        for (const [i, { response }] of answers.entries()) {
          expect(response.status).toBe(200);
          expect(await response.json()).toMatchObject({
            ok: true,
            page: 1 + (i % 2),
            cards: [{ name: i % 2 ? "Sol Ring" : "Counterspell" }],
          });
        }
      });

      it("starts over on the standby if the first daemon has different tables", async () => {
        await withSilentDaemon(TABLES_REPLY, async () => {
          expect(await search(database.db, SOL_RING_HERE)).toMatchObject({ ok: true, total: 1 });
        });
      });

      it("keeps searches in the same request while a short stock change is published", async () => {
        using _changing = changingSharedData();
        const current = running.checkedGeneration();
        const approve = async () => {
          await delay(100);
          await database.db.execute(sql`
            UPDATE search_publication SET published_revision = revision, generation = ${current}`);
        };
        await verified(database, "de".repeat(32));
        await database.db.execute(sql`UPDATE search_publication SET revision = 8`);
        const searches = Array.from({ length: 36 }, () =>
          answerSearch(database.db, new Request("http://localhost/api/search?q=sol%20ring")),
        );
        const [answers] = await Promise.all([Promise.allSettled(searches), approve()]);
        for (const result of answers) {
          if (result.status === "rejected") throw result.reason;
          expect(result.value.response.status).toBe(200);
          expect(await result.value.response.json()).toMatchObject({ ok: true, total: 1 });
        }
      });

      it("returns suggestions from Postgres while a stock update is pending", async () => {
        vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
        await database.db.execute(sql`UPDATE search_publication SET revision = 8`);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
          const answer = await readAnswer(await answerSuggest(database.db, suggestRequest("sol")));
          expect(answer.caching).toBe("public, max-age=3600");
          expect(answer.body.names[0]).toMatchObject({ name: "Sol Ring" });
        } finally {
          warn.mockRestore();
        }
      });

      it("checks a pending full build once without polling for stock", async () => {
        await database.db.execute(
          sql`UPDATE search_publication SET revision = 8, full_revision = 8`,
        );
        const reads = vi.spyOn(database.db, "transaction");
        try {
          await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/pending/);
          expect(reads).toHaveBeenCalledOnce();
        } finally {
          reads.mockRestore();
        }
      });

      it("never uses a warm standby after the publication changes", async () => {
        using _changing = changingSharedData();
        const before = await search(database.db, SOL_RING_HERE);
        expect(before).toMatchObject({ ok: true, total: 1 });
        await database.db.execute(sql`UPDATE search_publication SET revision = 8`);
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/publication/);
        await expect(suggest(database.db, "sol")).rejects.toThrow(/publication/);
        await verified(database, "de".repeat(32));
        await expect(search(database.db, SOL_RING_HERE)).rejects.toThrow(/published/);
        await expect(suggest(database.db, "sol")).rejects.toThrow(/published/);
        vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
          expect(await search(database.db, SOL_RING_HERE)).toEqual(before);
        } finally {
          warn.mockRestore();
        }
      });
    });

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

    describe("while the system refuses the daemon more", { shuffle: false }, () => {
      const prlimit = (pid: number, ...args: string[]) => {
        const done = spawnSync("prlimit", [`--pid=${pid}`, ...args], { encoding: "utf8" });
        expect(done).toMatchObject({ status: 0, stderr: "" });
        return done.stdout.trim();
      };

      // Runs `work` with the daemon's own limit at `most`, until `work` lifts it or ends.
      async function limited(
        kind: "nofile" | "nproc",
        most: (pid: number) => number,
        work: (lift: () => void) => Promise<void>,
      ) {
        const { pid } = (await running.ask({ op: "stats" })) as unknown as { pid: number };
        const before = prlimit(pid, `--${kind}`, "--output=SOFT", "--noheadings", "--raw");
        const lift = () => void prlimit(pid, `--${kind}=${before}:`);
        prlimit(pid, `--${kind}=${most(pid)}:`);
        try {
          await work(lift);
        } finally {
          lift();
        }
      }
      const ping = (connection: DaemonConnection) => connection.call({ op: "ping" }, 10_000);

      it("keeps a connection it has no file for and answers it once it has one", async () => {
        closeSearchDaemons();
        const connections = Array.from(
          { length: 5 },
          () => new DaemonConnection(running.socket, () => {}),
        );
        try {
          await limited(
            "nofile",
            // Leaves three numbers free. The limit is on a file's number, not on how many are open,
            // and a daemon can inherit files with high numbers, as it does in CI.
            (pid) => {
              const open = new Set(readdirSync(`/proc/${pid}/fd`));
              let most = 0;
              for (let free = 0; free < 3; most++) if (!open.has(`${most}`)) free++;
              return most;
            },
            async (lift) => {
              const answered: number[] = [];
              const asked = connections.map((each, i) =>
                ping(each).then(() => void answered.push(i)),
              );
              await Promise.all(asked.slice(0, 3));
              await delay(250);
              expect(answered).toHaveLength(3);
              expect(await ping(connections[0]!)).toMatchObject({ ok: true });

              // Nobody else asks, connects or leaves, so only the daemon itself can remember the
              // two that wait. Left alone, it next looks around after 5 s.
              const lifted = performance.now();
              lift();
              await Promise.all(asked);
              expect(performance.now() - lifted).toBeLessThan(3_000);
            },
          );
          expect(await search(database.db, { text: "sol ring" })).toMatchObject({ ok: true });
        } finally {
          for (const each of connections) each.close();
        }
      });

      // Without a setting of its own, a service may open 1,024 files.
      it("answers or turns away every client, and still reloads, with 1,024 files", async () => {
        closeSearchDaemons();
        const connections: DaemonConnection[] = [];
        try {
          await limited(
            "nofile",
            () => 1_024,
            async () => {
              let turnedAway = 0;
              while (connections.length < 1_100) {
                const some = Array.from(
                  { length: 50 },
                  () => new DaemonConnection(running.socket, () => {}),
                );
                connections.push(...some);
                const replies = await Promise.allSettled(some.map(ping));
                for (const reply of replies) {
                  if (reply.status === "fulfilled") continue;
                  expect(String(reply.reason)).toMatch(/closed the connection|ECONNRESET|EPIPE/);
                  turnedAway++;
                }
              }
              expect(turnedAway).toBeGreaterThan(0);
              expect(turnedAway).toBeLessThan(200);
              const reload = { op: "reload", path: running.snapshot };
              expect(await connections[0]!.call(reload, 5_000)).toMatchObject({ ok: true });
            },
          );
        } finally {
          for (const each of connections) each.close();
        }
        expect(await search(database.db, { text: "sol ring" })).toMatchObject({ ok: true });
      });

      // Linux doesn't limit root's processes.
      it.skipIf(process.getuid?.() === 0)(
        "says a reload it has no thread for failed, and reloads once it has one",
        async () => {
          const connection = new DaemonConnection(running.socket, () => {});
          const reload = () => connection.call({ op: "reload", path: running.snapshot }, 5_000);
          try {
            await limited(
              "nproc",
              () => 1,
              async () => {
                expect(await reload()).toMatchObject({
                  ok: false,
                  error: expect.stringMatching(/^reload failed: /),
                });
                expect(await connection.call({ op: "ping" }, 5_000)).toMatchObject({ ok: true });
              },
            );
            expect(await reload()).toMatchObject({ ok: true });
          } finally {
            connection.close();
          }
        },
      );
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
        using _changing = changingSharedData();
        const before = await search(database.db, SOL_RING_HERE);
        expect(before).toMatchObject({ ok: true, total: 1 });
        const offered = await suggest(database.db, "sol ring");
        if (state === "pending")
          await database.db.execute(sql`UPDATE search_publication SET revision = 8`);
        if (state === "unverified")
          await database.db.execute(sql`UPDATE search_publication SET generation = NULL`);
        if (state === "other generation") await verified(database, "de".repeat(32));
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

    it("keeps both pictures with their snapshot until a full build replaces it", async () => {
      using _changing = changingSharedData();
      const read = () =>
        search(database.db, { text: "insectile aberration set:isd include:unstocked" });
      const before = await read();
      expect(before).toMatchObject({
        cards: [{ printing: { scryfallId: ids.transform, images: [] } }],
      });
      expect(await fromPostgres(read)).toEqual(before);
      const [original] = await database.rows<{ data: string }>(sql`
        SELECT data::text FROM card_printing WHERE scryfall_id = ${ids.transform}`);
      const replace = (data: string) =>
        database.db.execute(sql`
          UPDATE card_printing SET data = ${data}::text::jsonb WHERE scryfall_id = ${ids.transform}`);
      try {
        await replace(line(ids.transform));
        const changed = await fromPostgres(read);
        const images = [
          { face: 0, name: "Delver of Secrets" },
          { face: 1, name: "Insectile Aberration" },
        ];
        expect(changed).toMatchObject({ cards: [{ printing: { images } }] });
        expect(await read()).toEqual(before);
        expect(rebuild()).toBe(0);
        await verified(database, running.checkedGeneration());
        expect(await read()).toEqual(changed);
        await database.db.execute(sql`
          UPDATE card_printing SET data = data #- '{card_faces,0,image_uris}'
          WHERE scryfall_id = ${ids.transform}`);
        expect(await fromPostgres(read)).toMatchObject({
          cards: [{ printing: { images: [images[1]] } }],
        });
      } finally {
        await replace(original!.data);
        expect(rebuild()).toBe(0);
      }
    }, 30_000);

    it("sees new stock once update-stock tells it", async () => {
      using _changing = changingSharedData();
      const update = [
        "--binary",
        running.binary,
        "--out",
        running.snapshot,
        "--socket",
        running.socket,
        "--stock-only",
      ];
      const before = await search(database.db, COUNTERSPELLS_HERE);
      await loadStock(database, [
        { shop: "test-downtown", scryfallId: counterspell, shopPrice: "0.75" },
      ]);
      try {
        expect(await search(database.db, COUNTERSPELLS_HERE)).toEqual(before);
        expect(runSnapshot(update)).toBe(0);
        await verified(database, running.checkedGeneration());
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
      using _changing = changingSharedData();
      const before = await running.ask({ op: "stats" });
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      let updating: Promise<number | null> | undefined;
      let [started, noted] = [0, 0];
      try {
        await other.begin(async (tx) => {
          await tx.unsafe("LOCK TABLE stock_line IN ACCESS EXCLUSIVE MODE");
          started = await postgresClock(tx);
          updating = updateStock(running.binary, running.snapshot, running.socket);
          await waitingOnStockLine(tx, updating);
          noted = await postgresClock(tx);
        });
      } finally {
        await other.end();
      }
      expect(await updating).toBe(0);
      const after = await running.ask({ op: "stats" });
      expect(after.stockAtMs).toBeGreaterThanOrEqual(started);
      expect(after.stockAtMs).toBeLessThan(noted);
      expect(after.builtAtMs).toBe(before.builtAtMs);
    });

    it("writes one read time as both times after a full build", async () => {
      using _changing = changingSharedData();
      const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const started = await postgresClock(other);
        expect(
          runSnapshot([
            "--binary",
            running.binary,
            "--out",
            running.snapshot,
            "--socket",
            running.socket,
          ]),
        ).toBe(0);
        const ended = await postgresClock(other);
        const stats = await running.ask({ op: "stats" });
        expect(stats.builtAtMs).toBe(stats.stockAtMs);
        expect(stats.builtAtMs).toBeGreaterThanOrEqual(started);
        expect(stats.builtAtMs).toBeLessThanOrEqual(ended);
      } finally {
        await other.end();
      }
    });

    it("names every build anew, and a copy by its original's name", () => {
      const [first, second, copy] = ["snap-a.bin", "snap-b.bin", "snap-a-copy.bin"].map((name) =>
        join(running.folder, name),
      );
      expect(runSnapshot(["--binary", running.binary, "--out", first!])).toBe(0);
      expect(runSnapshot(["--binary", running.binary, "--out", second!])).toBe(0);
      copyFileSync(first!, copy!);
      const [a, b, copied] = [first!, second!, copy!].map((path) =>
        running.checkedGeneration(path),
      );
      expect(a).toMatch(GENERATION);
      expect(b).toMatch(GENERATION);
      expect(b).not.toBe(a);
      expect(copied).toBe(a);
    });

    it("reads new tables when the daemon moves to a snapshot at another path", async () => {
      using _changing = changingSharedData();
      const other = join(running.folder, "other.lcb-snap.bin");
      const daemonTables = new SearchDaemon(running.socket);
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
          running.checkedGeneration(),
        );
        expect(
          runSnapshot(["--binary", running.binary, "--out", other, "--socket", running.socket]),
        ).toBe(0);
        await verified(database, running.checkedGeneration(other));
        await daemonTables.withTables(
          performance.now() + 5_000,
          tags,
          false,
          running.checkedGeneration(other),
        );
        const served = await running.ask({ op: "ping" });
        expect(served.generation).not.toBe(seen[0]);
        expect(seen).toEqual([seen[0], served.generation]);
        await expectCounterspellsInBothShops();
      } finally {
        daemonTables.close();
        await loadStock(database, [{ shop: "test-downtown", ...SOL_RING_STOCK }]);
        await running.ask({ op: "reload", path: running.snapshot });
      }
    });

    it("refuses --stock-only on a missing or damaged file until a full build", async () => {
      using _changing = changingSharedData();
      const update = [
        "--binary",
        running.binary,
        "--out",
        running.snapshot,
        "--socket",
        running.socket,
        "--stock-only",
      ];
      const expected = await fromPostgres(() => search(database.db, SOL_RING_HERE));
      const { generation: before } = await running.ask({ op: "ping" });
      let restored = false;
      try {
        const damaged = join(running.folder, "damaged.bin");
        writeFileSync(damaged, "not a snapshot");
        renameSync(damaged, running.snapshot);
        expect(runSnapshot(update)).not.toBe(0);
        rmSync(running.snapshot);
        expect(runSnapshot(update)).not.toBe(0);
        expect((await running.ask({ op: "ping" })).generation).toBe(before);
        expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
        expect(
          runSnapshot([
            "--binary",
            running.binary,
            "--out",
            running.snapshot,
            "--socket",
            running.socket,
          ]),
        ).toBe(0);
        restored = true;
        const { generation: rebuilt } = await running.ask({ op: "ping" });
        await verified(database, running.checkedGeneration());
        expect(rebuilt).toMatch(GENERATION);
        expect(rebuilt).not.toBe(before);
        expect(await search(database.db, SOL_RING_HERE)).toEqual(expected);
      } finally {
        if (!restored) {
          runSnapshot([
            "--binary",
            running.binary,
            "--out",
            running.snapshot,
            "--socket",
            running.socket,
          ]);
        }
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
      using _changing = changingSharedData();
      const bolt = suggestCardLines.find((line) => JSON.parse(line).name === "Lightning Bolt")!;
      const wyrms = Array.from({ length: 600 }, (_, n) =>
        editedLine(bolt, 9000 + n, {
          oracle_id: syntheticId(9000 + n),
          name: `Sol Wyrm ${n}`,
          edhrec_rank: 1 + n * 3,
        }),
      );
      const { generation: before } = await running.ask({ op: "ping" });
      await suggest(database.db, "sol ring");
      try {
        await importDaemonCards(database, wyrms);
        expect(rebuild()).toBe(0);
        await verified(database, running.checkedGeneration());
        expect((await running.ask({ op: "ping" })).generation).not.toBe(before);
        for (const text of ["sol ring", "sol r", "sol wyrm 42", "wyrm", "sol wrym 5", "ol"]) {
          await expectSuggestsAsPostgres(text);
        }
        for (const text of ["lightnig bolt", "brainstrom", "jtms", "one ring", "of the"]) {
          await expectSuggestsAsPostgres(text);
        }
      } finally {
        try {
          await importDaemonCards(database);
        } finally {
          rebuild();
        }
      }
    }, 30_000);
  },
);

// Postgres's clock now, in ms, as the daemon's read times are taken.
async function postgresClock(session: Session): Promise<number> {
  const [row] = await session.unsafe<{ ms: string }[]>(
    "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::int8 AS ms",
  );
  return Number(row!.ms);
}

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
