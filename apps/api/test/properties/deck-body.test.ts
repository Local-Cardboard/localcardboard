import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readJsonBody } from "@/lib/json-body";
import { runs } from "./runs";

const LIMIT = 100;
// What the server still reads and drops after the limit, so the connection stays usable.
const DROPPED = 8 * 1024 * 1024;
const digits = new Uint8Array(2 * DROPPED).fill(0x31);

type Ending = "ends" | "fails";
interface Sent {
  chunks: number[];
  ending: Ending;
  // The player leaves just as the server stops reading.
  refusesCancel: boolean;
}

function bodyOf({ chunks, ending, refusesCancel }: Sent) {
  const left = [...chunks];
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const size = left.shift();
        if (size !== undefined) controller.enqueue(digits.subarray(0, size));
        else if (ending === "ends") controller.close();
        else controller.error(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
      },
      cancel() {
        if (refusesCancel) throw new Error("aborted");
      },
    },
    { highWaterMark: 0 },
  );
  return { body } as Request;
}

describe("a request's body", () => {
  it("never fails the request: it is read, too large, or stopped with the player's connection", async () => {
    const size = fc.oneof(
      { weight: 5, arbitrary: fc.integer({ min: 1, max: 60 }) },
      { weight: 1, arbitrary: fc.constantFrom(LIMIT - 1, LIMIT, LIMIT + 1) },
      { weight: 1, arbitrary: fc.integer({ min: DROPPED - 100, max: DROPPED + 200 }) },
    );
    const sent: fc.Arbitrary<Sent> = fc.record({
      chunks: fc.array(size, { maxLength: 6 }),
      ending: fc.constantFrom("ends", "fails", "fails"),
      refusesCancel: fc.boolean(),
    });
    const seen = new Map<string, number>();
    await fc.assert(
      fc.asyncProperty(sent, async (sent) => {
        const total = sent.chunks.reduce((sum, size) => sum + size, 0);
        const answer = await readJsonBody(bodyOf(sent), LIMIT);
        let expected: string;
        if (total > LIMIT) {
          // Read to its end only when the end comes within what the server still drops. The
          // chunk that passes that point is the last one read.
          expected = total - LIMIT <= DROPPED && sent.ending === "ends" ? "drained" : "unread";
          expect(answer).toEqual({ kind: "too-large", unread: expected === "unread" });
        } else if (sent.ending === "fails") {
          expected = "left";
          expect(answer).toEqual({ kind: "left" });
        } else {
          expected = total === 0 ? "empty" : "read";
          expect(answer).toEqual(
            total === 0
              ? { kind: "not-json" }
              : { kind: "json", value: Number("1".repeat(total)), bytes: Buffer.alloc(total, "1") },
          );
        }
        seen.set(expected, (seen.get(expected) ?? 0) + 1);
      }),
      {
        ...runs(300),
        examples: [
          [{ chunks: [50], ending: "fails", refusesCancel: false }],
          [{ chunks: [], ending: "fails", refusesCancel: false }],
          [{ chunks: [LIMIT + 1], ending: "fails", refusesCancel: true }],
          [{ chunks: [LIMIT + 1, DROPPED], ending: "ends", refusesCancel: true }],
        ],
      },
    );
    for (const outcome of ["read", "left", "drained", "unread"])
      expect(seen.get(outcome), outcome).toBeGreaterThan(2);
  });
});
