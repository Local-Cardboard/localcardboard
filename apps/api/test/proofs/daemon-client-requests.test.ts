// Claims: each request to the search daemon carries the ID, time limit and generation its
// envelope means. A text read twice shares no term, so a mark from one try can't reach the
// next. Each statement of a timed read runs under a timeout set just before it. A failed
// request ends its causes. What was typed, the place and the driver's own words reach neither
// the player nor a log, and the daemon's path reaches the console alone.
// Bounds: every kind of request the client sends, with every optional part. The rest is tested
// on every search word, on each route that reads the database and on the failures listed below.
// Stands for: src/db/search/daemon-client.ts (send, ranker), daemon-connection.ts (call),
// daemon-search.ts (Query), src/lib/search/reader.ts (readSearch), every caller of
// readsBefore on the site, src/app/api/daemon-failure.ts and src/lib/request-log.ts.
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { answerCard } from "@/db/card-endpoint";
import { answerGo } from "@/db/go-endpoint";
import { causeWithCode, DeadlineExceeded, isTimedOut, type Db } from "@/db/query";
import { closeSearchDaemons, SearchDaemon, type Send } from "@/db/search/daemon-client";
import { testSearch } from "@/db/search/daemon-search";
import { search } from "@/db/search/engine";
import { answerSearch } from "@/db/search/search-endpoint";
import { cardsAnswerReads, suggest } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { loadShops } from "@/db/shops";
import { answerShops } from "@/db/shops-endpoint";
import { checkDeck } from "@/lib/deck/check";
import { getDatabaseUrl } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { logged } from "@/lib/request-log";
import { readSearch, type Part } from "@/lib/search/reader";
import { searchWords } from "@/lib/search/words";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  resetTags,
  type TestDatabase,
} from "../db";
import {
  importTags,
  loadPrintings,
  loadStock,
  printingId,
  searchLine,
  searchLines,
  testArea,
  testShops,
  testTags,
} from "../search-fixtures";
import { GENERATION, recordRequests, standInDatabase } from "./stand-in-search";

afterEach(() => {
  closeSearchDaemons();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const EVERYTHING = "o:/draw/ function:burn shop:games prefer:oldest bolt ligtning";

describe("a request to the search daemon", () => {
  it("carries the ID, limit and generation its envelope means, whatever is asked", async () => {
    const asked = recordRequests();
    // What each part of the client hands to send, before the envelope goes on.
    const bodies: Record<string, unknown>[] = [];
    const { withTables } = SearchDaemon.prototype;
    vi.spyOn(SearchDaemon.prototype, "withTables").mockImplementation(function <T>(
      this: SearchDaemon,
      ...[deadline, work, ...rest]: Parameters<typeof withTables>
    ) {
      const watched = (tables: Parameters<typeof work>[0], send: Send) =>
        work(tables, (body) => {
          bodies.push(body);
          return send(body);
        });
      return withTables.call(this, deadline, watched, ...rest) as Promise<T>;
    });
    const db = standInDatabase();
    await search(db, { text: EVERYTHING, area: testArea, page: 2, includeUnstocked: true });
    await suggest(db, "bolt or shock's");
    await cardsAnswerReads(db, "bolt");
    const reader = new SearchDaemon("@recorded");
    await testSearch(reader, performance.now() + 1_000, GENERATION);
    await reader.generation(1_000);

    const ops = new Set(asked.map(({ op }) => op));
    expect([...ops].toSorted()).toEqual([
      "distances",
      "meta",
      "regex_check",
      "search",
      "stats",
      "suggest",
      "tags",
    ]);
    for (const body of bodies) {
      expect(["id", "timeLimitMs", "gen"].filter((name) => name in body)).toEqual([]);
    }
    expect(bodies.some((body) => "prefer" in body && "area" in body)).toBe(true);
    for (const request of asked) {
      expect(request).not.toHaveProperty("id");
      if (request.op === "stats") continue;
      expect(request.timeLimitMs).toBeGreaterThan(0);
      expect(request.gen).toBe(request.op === "meta" ? undefined : GENERATION);
      if (request.op !== "suggest") continue;
      expect(Object.keys(request).toSorted()).toEqual([
        ...["every", "gen", "joinedByOr", "markedWords", "op", "readWords", "timeLimitMs"],
        ...["typedFolded", "typedSpaced"],
      ]);
      expect(typeof request.every).toBe("boolean");
    }
  });
});

describe("a search the client sends", () => {
  const SIX_EXACT_NAMES = Array.from({ length: 6 }, (_, n) => `-!"name ${n}"`).join(" ");
  it.each([
    ["bolt", false],
    ["-t:elf c:g mv<=3 o:draw", false],
    ["-t:elf c:g mv<=3 o:draw o:card", true],
    [SIX_EXACT_NAMES, true],
    ["bolt o:/damage/", true],
  ])("says whether it is long: %s", async (text, long) => {
    // A pattern the daemon can't read is ignored, but still counts, as it does in the endpoint.
    const asked = recordRequests({}, { regex_check: { problems: ["bad"] } });
    await search(standInDatabase(), { text });
    expect(asked.filter(({ op }) => op === "search")).toMatchObject([{ long }]);
  });
});

describe("a text read twice", () => {
  const partsOf = (part: Part | null): Part[] =>
    part === null ? [] : [part, ...(part.type === "group" ? part.parts.flatMap(partsOf) : [])];

  it("gives terms of its own each time, so a mark on one reaches no other", async () => {
    const texts = [
      EVERYTHING,
      "a or (b -c) !d t:elf",
      "is:foil is:foil",
      "f:edh x",
      ...Object.keys(searchWords).map((word) => `${word}:none`),
    ];
    for (const text of texts) {
      const [one, two] = [readSearch(text), readSearch(text)];
      if (!one.ok || !two.ok) throw new Error(`can't read ${text}`);
      const mine = new Set<unknown>([...one.terms, ...partsOf(one.root)]);
      expect([...two.terms, ...partsOf(two.root)].filter((part) => mine.has(part))).toEqual([]);
    }
    // The daemon knows no such tag, which marks the term. A later search reads it afresh.
    recordRequests({}, { tags: { counts: [[0, 0]] } });
    const text = "function:burn";
    expect(await search(standInDatabase(), { text })).toMatchObject({ ok: false });
    recordRequests();
    expect(await search(standInDatabase(), { text })).toMatchObject({ ok: true, warnings: [] });
  });
});

describe.runIf(hasRealPostgres)("a route that reads the database", () => {
  let database: TestDatabase;
  let client: postgres.Sql;
  let db: Db;
  const statements: string[] = [];

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    await resetTags(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, searchLines);
    await importTags(database, testTags, searchLines);
    await loadStock(database, [{ shop: "test-downtown", scryfallId: printingId("Shock") }]);
    client = postgres(getDatabaseUrl(), { max: 1, onnotice: () => {} });
    const logger = { logQuery: (query: string) => void statements.push(query) };
    db = drizzle({ client, logger });
  });

  afterAll(async () => {
    await client.end();
    await resetShops(database);
    await resetScryfall(database);
    await resetTags(database);
    await database.close();
  });

  const get = (path: string) =>
    new Request(`http://127.0.0.1${path}`, { headers: { "User-Agent": "Firefox" } });
  const near = `place=${testArea.place.lat},${testArea.place.lng}&miles=10`;
  const shock = printingId("Shock");
  const { oracle_id: card } = JSON.parse(searchLine("Shock")) as { oracle_id: string };
  const offer = `printing=${shock}&shop=test-downtown&q=function:burn&price=1.00&${near}`;
  const deck = { entries: [{ section: "main" as const, quantity: 1, name: "Shock" }], leftOut: [] };

  const ROUTES: Record<string, () => Promise<unknown>> = {
    "a plain search": () => answerSearch(db, get("/api/search?q=shock")),
    "a search with checks": () =>
      answerSearch(
        db,
        get(`/api/search?q=${encodeURIComponent("function:burn o:/x/ or shop:x")}&${near}`),
      ),
    "a search that suggests a name": () => answerSearch(db, get("/api/search?q=lightnig+bolt")),
    suggestions: () => answerSuggest(db, get("/api/suggest?q=sho")),
    shops: () => answerShops(db, get(`/api/shops?${near}`), new Date()),
    "a shop link": () => answerGo(db, get("/api/go?shop=test-downtown&from=search")),
    "a set symbol": () => answerSetSymbol(db, get("/api/set-symbols/lea.svg"), "lea.svg"),
    "a printing": () => answerCard(db, get(`/api/printings/${shock}`), { printingId: shock }),
    "a card with a shop's price": () =>
      answerCard(db, get(`/api/cards/${card}?${offer}`), { cardKey: card }),
    "a deck check": () => checkDeck(db, deck as never),
  };

  it.each(Object.keys(ROUTES))("sets the time left before each statement of %s", async (name) => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    statements.length = 0;
    const answer = (await ROUTES[name]!()) as { ok?: boolean; response?: Response };
    expect(answer.ok ?? answer.response!.status).toBeOneOf([true, 200, 302, 404]);
    const control = /^(?:savepoint|release|rollback)/i;
    let timed = false;
    let depth = 0;
    let read = 0;
    for (const statement of statements) {
      if (/^\s*savepoint/i.test(statement)) depth++;
      if (/^\s*release/i.test(statement)) depth--;
      if (control.test(statement.trim())) continue;
      if (statement.includes("set_config('statement_timeout'")) {
        timed = true;
        continue;
      }
      if (/set_config|current_setting\('statement/.test(statement)) continue;
      if (/^\s*set transaction/i.test(statement)) continue;
      expect(timed, statement).toBe(true);
      if (depth > 0) expect(statement).not.toMatch(/\b(?:insert into|update|delete from)\b/i);
      timed = false;
      read++;
    }
    expect(read).toBeGreaterThan(0);
  });
});

describe("a request that fails", () => {
  const SECRET = "zebra-unicorn";
  const HIDDEN = [SECRET, "36.1234", "95.7654", "s3cret", "private-folder", "/tmp/"];
  const failure = (code: string, cause?: unknown) =>
    Object.assign(new Error(`${SECRET} at /tmp/private-folder/x.sock s3cret`, { cause }), {
      code,
      syscall: "connect",
    });
  const twice = Object.assign(new AggregateError([failure("ECONNREFUSED")], SECRET), {
    code: "ECONNREFUSED",
  });

  it("tells nobody what was typed or what the driver said", async () => {
    const socket = "/tmp/private-folder/none.sock";
    vi.stubEnv("LCB_SEARCH_SOCKET", socket);
    const said: string[] = [];
    for (const kind of ["error", "warn"] as const) {
      vi.spyOn(console, kind).mockImplementation((line) => void said.push(String(line)));
    }
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    const failing = (error: unknown) =>
      ({ transaction: () => Promise.reject(error) }) as unknown as Db;
    const databases: Record<string, Db> = {
      "no server": failing(failure("ECONNREFUSED")),
      "no server at two addresses": failing(twice),
      "no socket": failing(failure("ENOENT")),
      full: failing(new Error(`Failed query ${SECRET}`, { cause: failure("53300") })),
      late: failing(new DeadlineExceeded()),
      canceled: failing(failure("57014")),
      "no daemon": standInDatabase(),
    };
    const path = `/api/search?q=${SECRET}&place=36.1234,-95.7654&miles=7`;
    const answers: string[] = [];
    for (const fallback of ["postgres", "off"]) {
      vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
      for (const [name, db] of Object.entries(databases)) {
        if (name === "no daemon" && fallback === "postgres") continue;
        for (const answer of [answerSearch, answerSuggest]) {
          const route = logged("/api/search", (request) =>
            answerOrRefuse(() => answer(db, request)),
          );
          // Forgets when it last warned, so the console hears of each failure.
          closeSearchDaemons();
          const response = await route(new Request(`http://127.0.0.1${path}`));
          expect([200, 503], `${name}, fallback ${fallback}`).toContain(response.status);
          // A late suggestion repeats what was typed to the player who typed it.
          if (response.status === 503) answers.push(await response.text());
        }
      }
    }
    vi.mocked(process.stdout.write).mockRestore();
    expect(answers.length).toBeGreaterThan(10);
    expect(lines.length).toBeGreaterThan(answers.length);
    expect(said.length).toBeGreaterThan(answers.length);
    // The console may name the daemon's own path.
    const inConsole = said.map((line) => line.replaceAll(socket, ""));
    for (const shown of [...answers, ...lines, ...inConsole]) {
      expect(HIDDEN.filter((secret) => shown.includes(secret))).toEqual([]);
    }
  });

  it("is read to its last cause, however it is wrapped", () => {
    const codes = ["ECONNREFUSED", "53300", "57014"];
    let error: Error = new DeadlineExceeded();
    for (const code of codes) error = failure(code, error);
    expect(codes.map((code) => causeWithCode(error, code) !== undefined)).toEqual([
      true,
      true,
      true,
    ]);
    expect(causeWithCode(error, "57P01")).toBeUndefined();
    expect([isTimedOut(error), errorMessage(error).split(": ").length]).toEqual([true, 4]);
  });
});
