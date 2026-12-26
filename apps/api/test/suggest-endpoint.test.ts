import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DeadlineExceeded, type Db } from "@/db/query";
import { cardsAnswerReads, suggest, suggestFromDaemon } from "@/db/search/suggest";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { inContract } from "./contract-check";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import { importSnapshot, suggestCardLines, suggestSetLines } from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await importSnapshot(database, { sets: suggestSetLines, printings: suggestCardLines });
});

afterAll(async () => {
  await database.close();
});

// Hold the clock still, or a busy machine can use up the endpoint's 200 ms before the first
// answer. The time limit test below turns the real clock back on.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function get(search: string, db: Db = database.db) {
  const request = new Request(`http://127.0.0.1/api/suggest${search}`);
  const { response, late } = await answerSuggest(db, request);
  return {
    late,
    status: response.status,
    type: response.headers.get("Content-Type"),
    caching: response.headers.get("Cache-Control"),
    body: inContract("GET /api/suggest", response.status, await response.json()) as SuggestResponse,
  };
}

const typed = (text: string) => `?q=${encodeURIComponent(text)}`;

const first = (body: SuggestResponse) => (body.mode === "name" ? body.names[0] : undefined);

const noNames = (text: string): SuggestResponse => ({
  mode: "name",
  query: text,
  names: [],
  confident: false,
});

const CACHED = "public, max-age=3600";

describe("GET /api/suggest", () => {
  it("answers a typed name with the names it could be, best first, the first confident", async () => {
    const { body, ...response } = await get(typed("lightnig bolt"));
    expect(response).toEqual({
      late: false,
      status: 200,
      type: "application/json",
      caching: CACHED,
    });
    expect(body).toMatchObject({ mode: "name", query: "lightnig bolt", confident: true });
    expect(first(body)).toMatchObject({
      name: "Lightning Bolt",
      face: "Lightning Bolt",
      tier: "fuzzy",
    });
  });

  it("lists at most 10 names, though more fit", async () => {
    const { body } = await get(typed("lightning"));
    expect(body).toMatchObject({ mode: "name", query: "lightning", confident: false });
    expect(body.mode === "name" && body.names.length).toBe(10);
  });

  it("answers search syntax with no names, and the text it answers (LOC-120)", async () => {
    expect(await get(typed("t:goblin"))).toEqual({
      late: false,
      status: 200,
      type: "application/json",
      caching: CACHED,
      body: { ok: true, mode: "syntax", query: "t:goblin" },
    });
  });

  it.each(["b", " b ", "b."])("answers %j, under 2 letters, with no names", async (text) => {
    expect(await get(typed(text))).toMatchObject({ status: 200, body: noNames(text) });
  });

  it.each(["", "?q="])("answers %j, no typed text, with no names", async (search) => {
    expect(await get(search)).toMatchObject({ status: 200, caching: CACHED, body: noNames("") });
  });

  it("refuses a text over 1,000 characters, as search does", async () => {
    const longest = "lightning bolt".padEnd(1_000);
    expect(first((await get(typed(longest))).body)?.name).toBe("Lightning Bolt");
    const tooLong = `${longest} `;
    expect(await get(typed(tooLong))).toMatchObject({ status: 200, body: noNames(tooLong) });
  });

  it.each([
    ["over 1,000 characters", "a".repeat(1_001)],
    ["holding a NUL character", "bolt\0"],
  ])("answers a text %s with no names without the database", async (_, text) => {
    const client = postgres("postgresql:///nowhere?host=/nonexistent", { max: 1 });
    const nowhere = drizzle({ client });
    try {
      await expect(get(typed("lightnig bolt"), nowhere)).rejects.toThrow();
      expect(await get(typed(text), nowhere)).toMatchObject({ status: 200, body: noNames(text) });
    } finally {
      await client.end();
    }
  });

  it("answers syntax and under-two-letter texts without Postgres or the search daemon", async () => {
    const transaction = vi.fn(() => Promise.reject(new Error("database should not be queried")));
    const nowhere = { transaction } as unknown as Db;
    vi.stubEnv("LCB_SEARCH_SOCKET", `@lcb-suggest-unused-${process.pid}`);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    for (const text of ["t:creature", 'o:"draw a card"', "f:commander", "c:r", "mv<=2", "or"]) {
      expect(await get(typed(text), nowhere)).toEqual({
        late: false,
        status: 200,
        type: "application/json",
        caching: CACHED,
        body: { ok: true, mode: "syntax", query: text },
      });
      expect(await suggest(nowhere, text)).toEqual({ mode: "syntax", query: text });
      expect(await suggestFromDaemon(nowhere, text, performance.now() + 200)).toEqual({
        mode: "syntax",
        query: text,
      });
      expect(await cardsAnswerReads(nowhere, text)).toEqual([]);
    }
    for (const text of ["", "  ", "a", " l ", "s.", "&"]) {
      expect(await get(typed(text), nowhere)).toEqual({
        late: false,
        status: 200,
        type: "application/json",
        caching: CACHED,
        body: { ok: true, ...noNames(text) },
      });
      expect(await suggest(nowhere, text)).toEqual(noNames(text));
      expect(await suggestFromDaemon(nowhere, text, performance.now() + 200)).toEqual(
        noNames(text),
      );
      expect(await cardsAnswerReads(nowhere, text)).toEqual([]);
    }
    expect(transaction).not.toHaveBeenCalled();
    // Ambiguous `or` texts can match card names like "Fact or Fiction" and still need a lookup.
    await expect(get(typed("fact or fiction"), nowhere)).rejects.toThrow();
    await expect(get(typed("bolt or shock"), nowhere)).rejects.toThrow();
    expect(transaction).toHaveBeenCalledTimes(2);
  });
});

it.runIf(hasRealPostgres)(
  "reuses one plan across 2+ word names and leaves other reads alone",
  async () => {
    const client = postgres(process.env.DATABASE_URL!, { max: 1 });
    const db = drizzle({ client });
    try {
      const before = await client`SHOW plan_cache_mode`;
      for (const text of [
        "lightnig bolt",
        "lightning b",
        "Black Lotu",
        "Scalding tarn",
        "Birds of Paradise",
        "+2 mace",
        "fire or ice",
      ]) {
        expect((await get(typed(text), db)).late).toBe(false);
      }
      const plans = await client`
        SELECT generic_plans::int AS uses FROM pg_prepared_statements
        WHERE strpos(statement, ${"card_name_index"}) > 0`;
      expect([...plans]).toEqual([{ uses: 5 }]);
      expect([...(await client`SHOW plan_cache_mode`)]).toEqual([...before]);
    } finally {
      await client.end();
    }
  },
);

it("reads a spelling once for players waiting together and again for the next player", async () => {
  const reads = vi.spyOn(database.db, "transaction");
  try {
    const names = ["lightnig bolt", "sol ring", "lightnig bolt", "sol ring"];
    // Each player arrives a millisecond later, so a later one joins a lookup with an earlier limit.
    const answers = await Promise.all(
      names.map((name) => {
        vi.advanceTimersByTime(1);
        return get(typed(name));
      }),
    );
    expect(answers.map(({ body }) => body.query)).toEqual(names);
    expect(answers.map(({ body }) => first(body)?.name)).toEqual([
      "Lightning Bolt",
      "Sol Ring",
      "Lightning Bolt",
      "Sol Ring",
    ]);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(await get(typed("lightnig bolt"))).toEqual(answers[0]);
    expect(reads).toHaveBeenCalledTimes(3);
  } finally {
    reads.mockRestore();
  }
});

it("starts a fresh lookup once the previous player has read the names", async () => {
  const db = database.db;
  const transaction = db.transaction.bind(db);
  const ask = () => get(typed("lightnig bolt"));
  let next: ReturnType<typeof ask> | undefined;
  const reads = vi.spyOn(db, "transaction").mockImplementationOnce((read) =>
    transaction(async (tx) => {
      const answer = await read(tx);
      next = ask();
      return answer;
    }),
  );
  try {
    const firstAnswer = await ask();
    expect(await next).toEqual(firstAnswer);
    expect(reads).toHaveBeenCalledTimes(2);
  } finally {
    reads.mockRestore();
  }
});

it("clears a waiting spelling if Postgres cannot start the read", async () => {
  const reads = vi.spyOn(database.db, "transaction").mockRejectedValueOnce(new Error("offline"));
  const ask = () => get(typed("lightnig bolt"));
  try {
    const replies = await Promise.allSettled([ask(), ask()]);
    expect(replies.map((reply) => reply.status)).toEqual(["rejected", "rejected"]);
    expect(first((await ask()).body)?.name).toBe("Lightning Bolt");
    expect(reads).toHaveBeenCalledTimes(2);
  } finally {
    reads.mockRestore();
  }
});

it("gives the later player their remaining time if the first wait expires", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const reads = vi.spyOn(database.db, "transaction").mockImplementationOnce(async () => {
    clock.mockReturnValue(200);
    throw new DeadlineExceeded();
  });
  try {
    const earlier = get(typed("lightnig bolt"));
    clock.mockReturnValue(150);
    const later = get(typed("lightnig bolt"));
    const [oldest, newest] = await Promise.all([earlier, later]);
    expect(oldest).toMatchObject({ late: true, caching: "no-store" });
    expect(first(newest.body)?.name).toBe("Lightning Bolt");
    expect(reads).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
    reads.mockRestore();
  }
});

// The third player joins the first's read, then the second's. Each ends with time left for the
// third, whether Postgres cancels it at its limit or stalls past it and loses the connection.
// The third read is real, so it has most of the 200 ms.
it.each([
  ["runs out of time", () => new DeadlineExceeded()],
  [
    "is lost too late to read again",
    () => Object.assign(new Error("closed"), { code: "ECONNRESET" }),
  ],
])("gives each player their own 200 ms when a read they joined %s", async (_, error) => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const endsAt = (now: number) => () => {
    clock.mockReturnValue(now);
    return Promise.reject(error());
  };
  const reads = vi
    .spyOn(database.db, "transaction")
    .mockImplementationOnce(endsAt(200))
    .mockImplementationOnce(endsAt(220));
  const ask = (at: number) => {
    clock.mockReturnValue(at);
    return get(typed("lightnig bolt"));
  };
  try {
    const earlier = Promise.allSettled([ask(0), ask(20)]);
    const { late, body } = await ask(190);
    expect(performance.now()).toBeLessThan(390);
    expect(late).toBe(false);
    expect(first(body)?.name).toBe("Lightning Bolt");
    await earlier;
    expect(reads).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
    reads.mockRestore();
  }
});

it("replaces one lost read for everyone waiting for the same name", async () => {
  const lost = Object.assign(new Error("closed"), { code: "CONNECTION_CLOSED" });
  const reads = vi.spyOn(database.db, "transaction").mockRejectedValueOnce(lost);
  const ask = () => get(typed("lightnig bolt"));
  try {
    const answers = await Promise.all([ask(), ask(), ask()]);
    expect(reads).toHaveBeenCalledTimes(2);
    for (const answer of answers) expect(first(answer.body)?.name).toBe("Lightning Bolt");
    reads.mockRejectedValue(lost);
    await expect(ask()).rejects.toThrow("closed");
    expect(reads).toHaveBeenCalledTimes(4);
  } finally {
    reads.mockRestore();
  }
});

// PGlite doesn't enforce statement timeouts.
describe.runIf(hasRealPostgres)("GET /api/suggest's time limit", () => {
  async function whileHeld<T>(statement: string, work: () => Promise<T>): Promise<T> {
    const other = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      return await other.begin(async (tx) => {
        await tx.unsafe(statement);
        return work();
      });
    } finally {
      await other.end();
    }
  }

  // The suggester reads the card name index, so a lock on it holds every suggestion.
  it("answers late with no names, and asks that the answer not be kept, after 200 ms", async () => {
    vi.useRealTimers();
    const lock = "LOCK TABLE card_name_index IN ACCESS EXCLUSIVE MODE";
    const { answer, elapsed } = await whileHeld(lock, async () => {
      const start = performance.now();
      const answer = await get(typed("lightnig bolt"));
      return { answer, elapsed: performance.now() - start };
    });
    expect(answer).toEqual({
      late: true,
      status: 200,
      type: "application/json",
      caching: "no-store",
      body: { ok: true, ...noNames("lightnig bolt") },
    });
    expect(elapsed).toBeGreaterThanOrEqual(190);
    expect(elapsed).toBeLessThan(1_000);
  });

  it("answers while card_printing is held, as it never runs a search", async () => {
    const answer = await whileHeld("LOCK TABLE card_printing IN ACCESS EXCLUSIVE MODE", () =>
      get(typed("lightnig bolt")),
    );
    expect(first(answer.body)?.name).toBe("Lightning Bolt");
  });
});

describe("GET /api/suggest client aborts", () => {
  it("returns 499 without querying Postgres when already aborted", async () => {
    const reads = vi.spyOn(database.db, "transaction");
    try {
      const cancel = new AbortController();
      cancel.abort();
      const request = new Request("http://127.0.0.1/api/suggest?q=lightnig+bolt", {
        signal: cancel.signal,
      });
      const { response, late } = await answerSuggest(database.db, request);
      expect(response.status).toBe(499);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(late).toBe(false);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });

  it("keeps a shared lookup alive when one caller leaves while another stays connected", async () => {
    const firstCancel = new AbortController();
    const secondCancel = new AbortController();
    const ask = (signal: AbortSignal) =>
      answerSuggest(
        database.db,
        new Request("http://127.0.0.1/api/suggest?q=lightnig+bolt", { signal }),
      );
    const [left, stayed] = await Promise.all([
      (async () => {
        const pending = ask(firstCancel.signal);
        firstCancel.abort();
        return pending;
      })(),
      ask(secondCancel.signal),
    ]);
    expect(left.response.status).toBe(499);
    expect(stayed.response.status).toBe(200);
    expect(first((await stayed.response.json()) as SuggestResponse)?.name).toBe("Lightning Bolt");
  });
});
