// Laws of the search daemon's client and the lines in front of it that the code breaks today.
// Each test states the right behaviour, so once a fix makes it hold, change it.fails to it.
// Times are on the test's own clock (../proofs/virtual-loop.ts).
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readsBefore, type Db } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { answerSuggest } from "@/db/search/suggest-endpoint";
import { VirtualLoop } from "../proofs/virtual-loop";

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
