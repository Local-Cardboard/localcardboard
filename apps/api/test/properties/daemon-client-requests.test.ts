import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { readJsonBody } from "@/lib/json-body";
import { runs } from "./runs";

afterEach(() => {
  resetDeckSubmissions();
  vi.unstubAllEnvs();
});

const MIB = 1024 * 1024;
// The server reads and drops this much past its limit, so its reply gets out.
const MOST_DROPPED = 8 * MIB;
const DECK_LIMIT = 200_000;

// A JSON string as long as any body here. A body sends its first bytes, and closes the
// string itself when it is short enough to be read.
const LETTERS = Buffer.alloc(DECK_LIMIT + 9 * MIB, "a");
LETTERS[0] = 0x22;

type End = "ends" | "breaks" | "goes on";

function upload(size: number, chunks: number[], end: End) {
  const seen = { sent: 0, largest: 0, ended: false, stopped: false };
  let turn = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const left = size - seen.sent;
        if (left === 0 && end === "ends") {
          seen.ended = true;
          controller.close();
          return;
        }
        if (left === 0 && end === "breaks") {
          controller.error(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
          return;
        }
        // A body that goes on sends its last chunk again and again.
        const wanted = chunks[turn++ % chunks.length]!;
        const length = end === "goes on" ? wanted : Math.min(wanted, left);
        const from = Math.min(seen.sent, LETTERS.length - length);
        const chunk = Buffer.from(LETTERS.subarray(from, from + length));
        seen.sent += length;
        seen.largest = Math.max(seen.largest, length);
        if (end === "ends" && seen.sent === size) chunk[length - 1] = 0x22;
        controller.enqueue(chunk);
      },
      cancel() {
        seen.stopped = true;
      },
    },
    { highWaterMark: 0 },
  );
  const request = new Request("http://127.0.0.1/api/deck", {
    method: "POST",
    body: stream,
    duplex: "half",
  } as RequestInit);
  return { request, seen };
}

const near = (size: number) => fc.integer({ min: -2, max: 2 }).map((n) => size + n);
const body = fc
  .record({
    limit: fc.oneof(fc.constant(DECK_LIMIT), fc.integer({ min: 10, max: 5_000 })),
    past: fc.oneof(
      near(0),
      near(MOST_DROPPED),
      fc.integer({ min: 0, max: MIB }),
      fc.integer({ min: -5_000, max: 0 }),
      fc.integer({ min: 0, max: 9 * MIB }),
    ),
    end: fc.oneof(
      { arbitrary: fc.constant<End>("ends"), weight: 5 },
      { arbitrary: fc.constantFrom<End>("breaks", "goes on"), weight: 1 },
    ),
    chunks: fc.array(fc.oneof(fc.constantFrom(1, 16_384, MIB), fc.integer({ min: 1, max: MIB })), {
      minLength: 1,
      maxLength: 5,
    }),
  })
  .map(({ limit, past, end, chunks }) => {
    const size = Math.max(2, limit + past);
    // At most about 100 chunks for each body, one that goes on included.
    const least = Math.ceil((end === "goes on" ? limit + MOST_DROPPED : size) / 100);
    return { limit, size, end, chunks: chunks.map((length) => Math.max(length, least)) };
  });

describe("a request body", () => {
  it("is read whole up to its limit and 8 MiB past it, and only a longer one closes the player's connection (#1023)", async () => {
    await fc.assert(
      fc.asyncProperty(body, async ({ limit, size, end, chunks }) => {
        const { request, seen } = upload(size, chunks, end);
        const read = await readJsonBody(request, limit);
        const tooLarge = end === "goes on" || size > limit;
        const readable = end !== "goes on" && size <= limit + MOST_DROPPED;
        if (!tooLarge && end === "breaks") {
          expect(read).toEqual({ kind: "left" });
        } else if (!tooLarge) {
          expect(read.kind).toBe("json");
          expect(read.kind === "json" && read.bytes.byteLength).toBe(size);
        } else {
          expect(read).toEqual({ kind: "too-large", unread: !(readable && end === "ends") });
        }
        // The player's next request can use the connection only when nothing is left on it.
        expect(seen.ended).toBe(readable && end === "ends");
        expect(seen.stopped).toBe(!readable);
        expect(seen.sent).toBeLessThanOrEqual(limit + MOST_DROPPED + seen.largest);
      }),
      {
        ...runs(60),
        examples: [
          [{ limit: DECK_LIMIT, size: 300_000, end: "ends", chunks: [16_384] }],
          ...[0, 1].map((past): [{ limit: number; size: number; end: End; chunks: number[] }] => [
            { limit: 100, size: 100 + MOST_DROPPED + past, end: "ends", chunks: [MIB] },
          ]),
        ],
      },
    );
  });

  it("gives a deck check 413 when it is too large, with Connection: close exactly when some of it is unread (#1023)", async () => {
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "");
    const noPool = () => {
      throw new Error("a deck check with an unreadable body reads no database");
    };
    const sizes = [-1, 0, 1, 100_000, MOST_DROPPED - 1, MOST_DROPPED, MOST_DROPPED + 1];
    for (const past of sizes) {
      const size = DECK_LIMIT + past;
      const { request, seen } = upload(size, [65_536], "ends");
      const { response } = await answerDeck(noPool, request);
      expect({ past, status: response.status }).toEqual({ past, status: past > 0 ? 413 : 400 });
      const closes = response.headers.get("Connection") === "close";
      expect({ past, closes }).toEqual({ past, closes: past > MOST_DROPPED });
      expect({ past, ended: seen.ended }).toEqual({ past, ended: !closes });
    }
  });
});

describe("a reply", () => {
  it("doesn't name the web framework (#927)", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
