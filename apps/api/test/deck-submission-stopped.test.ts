import { afterEach, describe, expect, it } from "vitest";
import { answerOnce, resetDeckSubmissions } from "@/lib/deck/same-submission";

describe("a deck check whose work stops", () => {
  afterEach(() => {
    resetDeckSubmissions();
  });

  it("answers a connected caller 502 aborted", async () => {
    const caller = new AbortController();
    const bytes = new TextEncoder().encode('{"list":"1 Shock"}');
    const { response, late } = await answerOnce(
      bytes,
      caller.signal,
      async (signal) => {
        expect(signal.aborted).toBe(false);
        return { aborted: true as const };
      },
      {},
    );
    expect(caller.signal.aborted).toBe(false);
    expect(late).toBe(false);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      ok: false,
      refusal: "aborted",
      message: "The check was stopped",
    });
  });
});
