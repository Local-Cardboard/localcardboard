import { afterEach, describe, expect, it, vi } from "vitest";
import { answerGo } from "@/db/go-endpoint";
import type { Db } from "@/db/query";

// Laws of shops and their stock that don't hold today, each with an input the code accepts
// and what then goes wrong. A test here goes red once its law holds: make it a plain `it`
// then, and move it beside the tests of the code it covers.

afterEach(() => void vi.useRealTimers());

describe("a shop link", () => {
  // Stands in for a connection that freezes once its transaction has begun: the lookup's,
  // which is the first, or the click's.
  const freezesIn = (frozen: number) => {
    let begun = 0;
    const found = [{ website: "https://example.com/" }];
    const transaction = (work: (tx: unknown) => Promise<unknown>) => {
      const answers = ++begun !== frozen;
      return work({
        execute: () => (answers ? Promise.resolve(found) : new Promise(() => {})),
      });
    };
    return { transaction } as unknown as Db;
  };

  it.fails.each([
    { reading: "looks the shop up", frozen: 1, status: 503 },
    { reading: "stores the click", frozen: 2, status: 302 },
  ])("is answered when Postgres freezes as it $reading", async ({ frozen, status }) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const request = new Request("http://localhost/api/go?shop=test-downtown&from=search", {
      headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0" },
    });
    let answered: number | undefined;
    void answerGo(freezesIn(frozen), request).then(({ response }) => (answered = response.status));
    // Ten times the second a link has.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(answered).toBe(status);
  });
});
