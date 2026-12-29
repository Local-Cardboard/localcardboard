import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";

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

function upload(size: number, chunks: number[]) {
  const seen = { sent: 0, ended: false };
  let turn = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const left = size - seen.sent;
        if (left === 0) {
          seen.ended = true;
          controller.close();
          return;
        }
        const length = Math.min(chunks[turn++ % chunks.length]!, left);
        const from = Math.min(seen.sent, LETTERS.length - length);
        const chunk = Buffer.from(LETTERS.subarray(from, from + length));
        seen.sent += length;
        if (seen.sent === size) chunk[length - 1] = 0x22;
        controller.enqueue(chunk);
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

describe("a request body", () => {
  it("gives a deck check 413 when it is too large, with Connection: close exactly when some of it is unread (#1023)", async () => {
    vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "");
    const noPool = () => {
      throw new Error("a deck check with an unreadable body reads no database");
    };
    const sizes = [-1, 0, 1, 100_000, MOST_DROPPED - 1, MOST_DROPPED, MOST_DROPPED + 1];
    for (const past of sizes) {
      const size = DECK_LIMIT + past;
      const { request, seen } = upload(size, [65_536]);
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
