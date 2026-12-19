import { expect, it } from "vitest";
import { readJsonBody } from "@/lib/json-body";

const DROPPED = 8 * 1024 * 1024;

// A body of `total` bytes in 16 KiB chunks. `total` may be Infinity.
function body(total: number, text = "a") {
  const seen = { sent: 0, ended: false, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const size = Math.min(16_384, total - seen.sent);
      if (size <= 0) {
        seen.ended = true;
        controller.close();
        return;
      }
      seen.sent += size;
      controller.enqueue(new TextEncoder().encode(text.repeat(size)));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  const request = new Request("http://localhost/", {
    method: "POST",
    body: stream,
    duplex: "half",
  } as RequestInit);
  return { request, seen };
}

it("reads a body within the limit as JSON", async () => {
  expect(await readJsonBody(body(100, "1").request, 100)).toEqual({
    kind: "json",
    value: Number("1".repeat(100)),
    bytes: Buffer.from("1".repeat(100)),
  });
  expect(await readJsonBody(body(100).request, 100)).toEqual({ kind: "not-json" });
});

it("reads and drops the rest of an oversized body, so the connection still works", async () => {
  for (const total of [101, 150_000, 100 + DROPPED]) {
    const { request, seen } = body(total);
    expect(await readJsonBody(request, 100)).toEqual({ kind: "too-large", unread: false });
    expect(seen).toEqual({ sent: total, ended: true, cancelled: false });
  }
});

it("stops reading 8 MiB past the limit, however long the body runs", async () => {
  for (const total of [100 + DROPPED + 1, Infinity]) {
    const { request, seen } = body(total);
    expect(await readJsonBody(request, 100)).toEqual({ kind: "too-large", unread: true });
    expect(seen).toMatchObject({ ended: false, cancelled: true });
    expect(seen.sent).toBeLessThanOrEqual(100 + DROPPED + 2 * 16_384);
  }
});

it("calls a body too large when the player leaves after passing the limit", async () => {
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls === 1) controller.enqueue(new Uint8Array(101).fill(0x61));
      else controller.error(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
    },
  });
  const request = new Request("http://localhost/", {
    method: "POST",
    body: stream,
    duplex: "half",
  } as RequestInit);
  expect(await readJsonBody(request, 100)).toEqual({ kind: "too-large", unread: true });
});
