// Laws of the search daemon's client and the lines in front of it that the code breaks today.
// Each test states the right behaviour, so once a fix makes it hold, change it.fails to it.
// Times are on the test's own clock (../proofs/virtual-loop.ts).
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { readsBefore, type Db } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import * as engine from "@/db/search/engine";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { squashTag } from "@/db/search/daemon-ops";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import {
  answered,
  recordRequests,
  REFUSALS,
  standInDatabase,
  standInReader,
} from "../proofs/stand-in-search";
import { VirtualLoop, type Plan, type Request as Asked } from "../proofs/virtual-loop";
import { syntheticId } from "../scryfall-fixtures";
import { editedLine, loadPrintings, searchLine } from "../search-fixtures";

const LIMIT = engine.TIME_LIMIT_MS;

const loop = new VirtualLoop();

beforeAll(() => vi.spyOn(console, "warn").mockImplementation(() => {}));

afterAll(() => vi.restoreAllMocks());

afterEach(async () => {
  closeSearchDaemons();
  await loop.pass(loop.now + 20_000);
  loop.readers.clear();
  vi.unstubAllEnvs();
});

function onTheTestsClock() {
  beforeAll(() => loop.install());
  afterAll(() => loop.restore());
}

type Answers = (request: Asked) => Plan | undefined;

function serve(primary: Answers, standby?: Answers) {
  vi.stubEnv("LCB_SEARCH_SOCKET", "@primary");
  vi.stubEnv("LCB_SEARCH_STANDBY_SOCKET", standby ? "@standby" : "");
  vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
  const readers = [standInReader(primary), standInReader(standby ?? (() => undefined))] as const;
  loop.readers.set("\0primary", readers[0]);
  loop.readers.set("\0standby", readers[1]);
  return readers;
}

const well: Answers = ({ op }) => answered(op);
// A daemon with more searches than it can run counts the time each waits.
const overloaded: Answers = ({ op, timeLimitMs }) =>
  op === "meta" || op === "stats"
    ? answered(op)
    : { after: timeLimitMs!, body: REFUSALS["timed out"] };

// Answers "postgres" where a search would go there.
const search = (db: Db) =>
  engine.searchWithTimeLimit(db, { text: "bolt" }, LIMIT, () => "postgres" as const);

describe("a search the daemon couldn't finish", () => {
  onTheTestsClock();

  it.fails("goes to Postgres while the player still has time", async () => {
    serve(overloaded);
    const { value } = await loop.settle(search(standInDatabase()));
    expect(value).toBe("postgres");
  });
});

describe("a search the daemon can answer", () => {
  onTheTestsClock();

  it.fails("doesn't wait for searches that Postgres is reading", async () => {
    serve(well);
    const db = Object.assign(standInDatabase(), { $client: { options: { max: 2 } } });
    const reading = Array.from({ length: 2 }, () =>
      readsBefore(
        db,
        loop.now + LIMIT,
      )(() => new Promise<void>((done) => loop.arrive(loop.now + 3_000, done))),
    );
    const started = loop.now;
    const { at, value } = await loop.settle(search(db));
    await loop.settle(Promise.all(reading));
    expect(value).toMatchObject({ ok: true });
    expect(at - started).toBeLessThan(100);
  });
});

describe("a primary reader that goes quiet", () => {
  onTheTestsClock();

  it.fails("is asked again after a second", async () => {
    const [primary] = serve(({ op }) => (op === "meta" ? answered(op) : undefined), well);
    const db = standInDatabase();
    for (let k = 0; k < 30; k++) {
      const next = loop.now + 100;
      expect((await loop.settle(search(db))).value).toMatchObject({ ok: true });
      await loop.pass(next);
    }
    const asked = primary.received.map(({ at }) => at);
    const gaps = asked.slice(1).map((at, k) => at - asked[k]!);
    // A second from when it was found quiet, 150 ms after it was asked, and the next search.
    expect(Math.max(...gaps)).toBeLessThanOrEqual(1_000 + 150 + 100);
  });
});

describe("a player's place in the search line", () => {
  onTheTestsClock();

  // Holds every lookup until the test ends it.
  function heldLookups() {
    const running = new Map<string, { usePostgres: () => unknown; find: () => void }>();
    vi.spyOn(engine, "searchWithTimeLimit").mockImplementation(
      (_, { text }, _ms, usePostgres) =>
        new Promise((resolve) => {
          const find = () => {
            running.delete(text);
            resolve({ ok: false, refusal: "empty", message: "", warnings: [] });
          };
          running.set(text, { usePostgres: usePostgres!, find });
        }),
    );
    return running;
  }

  it.fails("comes as soon as there is room", async () => {
    serve(well, well);
    const running = heldLookups();
    const ask = async (text: string) => {
      const request = new Request(`http://127.0.0.1/api/search?q=${text}`);
      void answerSearch(standInDatabase(), request);
      await loop.pass(loop.now);
    };
    try {
      for (const text of ["one", "two", "three", "four"]) await ask(text);
      // With one lookup on Postgres, four may run. The next two players wait.
      running.get("one")!.usePostgres();
      await ask("five");
      await ask("six");
      expect([...running.keys()]).toEqual(["one", "two", "three", "four"]);
      // Without it, 24 may run.
      running.get("one")!.find();
      await loop.pass(loop.now);
      expect([...running.keys()]).toEqual(["two", "three", "four", "five", "six"]);
    } finally {
      while (running.size > 0) {
        for (const { find } of [...running.values()]) find();
        await loop.pass(loop.now);
      }
      vi.mocked(engine.searchWithTimeLimit).mockRestore();
    }
  });
});

describe("suggestions while Postgres is busy", () => {
  onTheTestsClock();

  // One connection, held for 199 ms, whose reads take 130 ms.
  function busyPostgres(): Db {
    const after = (ms: number) =>
      new Promise<void>((resolve) => loop.arrive(loop.now + ms, resolve));
    const transaction = (work: (tx: unknown) => Promise<unknown>) => {
      const began = loop.now;
      const read = async () => {
        await after(Math.min(130, until - began));
        if (began + 130 > until) throw Object.assign(new Error("too slow"), { code: "57014" });
        return [];
      };
      const until = arrivals.find((at) => at + 200 > began)! + 200;
      return work({
        execute: async () => [],
        select: () => ({ from: () => ({ prepare: () => ({ execute: read }) }) }),
      });
    };
    const arrivals = [0, 40, 150].map((at) => loop.now + at);
    const db = { $client: { options: { max: 1 } }, transaction } as unknown as Db;
    void readsBefore(db, loop.now + 10_000)(() => after(199));
    return db;
  }

  it.fails("come back empty only when that player's time is up", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    const db = busyPostgres();
    const started = loop.now;
    const answers: { at: number; late: boolean }[] = [];
    [0, 40, 150].forEach((at, k) =>
      loop.arrive(started + at, () => {
        void answerSuggest(db, new Request("http://127.0.0.1/api/suggest?q=bolt")).then(
          ({ late }) => (answers[k] = { at: loop.now - started, late }),
        );
      }),
    );
    await loop.pass(started + 1_000);
    expect(answers.slice(0, 2)).toEqual([
      { at: 200, late: true },
      { at: 240, late: true },
    ]);
    // It joins the second player's read, which ends at 240. Its own time runs to 350.
    const third = answers[2]!;
    expect(third.late && third.at < 150 + 200).toBe(false);
  });
});

describe("a read of a database that stops answering", () => {
  onTheTestsClock();

  it.fails("ends by its deadline and gives its place back", async () => {
    let answers = false;
    const statement = () => (answers ? Promise.resolve([]) : new Promise<never>(() => {}));
    const db = {
      $client: { options: { max: 1 } },
      transaction: (work: (tx: unknown) => unknown) => work({ execute: statement }),
    } as unknown as Db;
    const started = loop.now;
    const read = () => readsBefore(db, loop.now + 200)(async () => "read");
    const first = await loop.settle(read().catch(() => "refused"));
    answers = true;
    const second = await loop.settle(read().catch(() => "refused"));
    expect({ first: first.value, second: second.value }).toEqual({
      first: "refused",
      second: "read",
    });
    expect(second.at - started).toBeLessThanOrEqual(400);
  });
});

const refused = async (error: Error) => {
  const { response } = await answerOrRefuse(() => Promise.reject(error));
  return response.status;
};

describe("a request that loses the database", () => {
  beforeAll(() => vi.spyOn(console, "error").mockImplementation(() => {}));

  // The codes for a lost connection, and Node's for one it can't open.
  it.fails.each([
    ...["57P02", "CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED"].map((code) => ({
      code,
    })),
    { code: "ECONNRESET", syscall: "read" },
    { code: "EPIPE", syscall: "write" },
    ...["ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].map((code) => ({ code, syscall: "connect" })),
    ...["ENOTFOUND", "EAI_AGAIN"].map((code) => ({ code, syscall: "getaddrinfo" })),
  ])("is refused as unavailable on $code", async (driver) => {
    const cause = Object.assign(new Error("lost"), driver);
    expect(await refused(new Error("Failed query", { cause }))).toBe(503);
  });
});

describe.runIf(hasRealPostgres)("on Postgres", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    database = await openTestDatabase();
    await resetScryfall(database);
    const cards = ["Zurgo and Xa", "Zurgo And Xa", "Bolt Bend"].map((name, k) =>
      editedLine(searchLine("Shock"), 900 + k, { name, oracle_id: syntheticId(910 + k) }),
    );
    await loadPrintings(database, cards);
  });

  afterAll(async () => {
    await resetScryfall(database);
    await database.close();
  });

  it.fails("a request is refused as unavailable when Postgres stops", async () => {
    const stop = sql`SELECT pg_terminate_backend(pg_backend_pid())`;
    const read = readsBefore(database.db, performance.now() + 5_000)((tx) => tx.execute(stop));
    const error = await read.then(
      () => new Error("still connected"),
      (reason: Error) => reason,
    );
    expect(JSON.stringify({ ...(error.cause ?? error) })).toContain("57P01");
    expect(await refused(error)).toBe(503);
  });

  it.fails("the daemon names a tag by the same letters and digits", async () => {
    const typed = "burn\u0663"; // function:burn٣ finds the burn tag on Postgres alone.
    const [read] = await database.rows<{ tag: string }>(
      sql`SELECT squashed_tag_name(${typed}) AS tag`,
    );
    expect(read!.tag).toBe("burn");
    expect(squashTag(typed)).toBe(read!.tag);
  });

  // The name each path suggests when the daemon offers `names`.
  async function suggested(text: string, names: string[]) {
    const onPostgres = await engine.search(database.db, { text, includeUnstocked: true });
    recordRequests({}, { search: { dym: names } });
    const onDaemon = await engine.search(standInDatabase(), { text });
    vi.mocked(DaemonConnection.prototype.call).mockRestore();
    return [onDaemon, onPostgres].map((read) => (read.ok ? read.didYouMean?.name : read.refusal));
  }

  it.fails("the daemon suggests a name for a word typed with a ² after it", async () => {
    const [daemon, onPostgres] = await suggested("bolt²", ["Bolt Bend"]);
    expect(onPostgres).toBe("Bolt Bend");
    expect(daemon).toBe(onPostgres);
  });

  // Only names that differ in nothing but capitals or marks can tie like this.
  it.fails("the daemon suggests the same of two names that differ in capitals alone", async () => {
    const [daemon, onPostgres] = await suggested("zurgo xa ad", ["Zurgo and Xa", "Zurgo And Xa"]);
    expect(onPostgres).toBe("Zurgo And Xa");
    expect(daemon).toBe(onPostgres);
  });
});
