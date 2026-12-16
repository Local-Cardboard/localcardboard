// After the limit the server reads and drops this much more, so its reply arrives on a
// connection the client can use again.
const MOST_DROPPED_BYTES = 8 * 1024 * 1024;

type Body =
  | { kind: "json"; value: unknown; bytes: Uint8Array }
  // `unread`: the server stopped reading before the body's end. What is left would break
  // the client's next request on this connection.
  | { kind: "too-large"; unread: boolean }
  | { kind: "not-json" }
  | { kind: "left" };

// The body comes over the player's connection, so a read fails only when that
// connection breaks: the player left before sending all of it.
export async function readJsonBody(request: Request, maxBytes: number): Promise<Body> {
  const chunks: Uint8Array[] = [];
  if (request.body) {
    const reader = request.body.getReader();
    let bytes = 0;
    for (;;) {
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch {
        return { kind: "left" };
      }
      if (read.done) break;
      bytes += read.value.byteLength;
      if (bytes > maxBytes) {
        let dropped = bytes - maxBytes;
        try {
          while (dropped <= MOST_DROPPED_BYTES) {
            const rest = await reader.read();
            if (rest.done) return { kind: "too-large", unread: false };
            dropped += rest.value.byteLength;
          }
        } catch {
          // The player left. The body is too large either way.
          return { kind: "too-large", unread: true };
        }
        // The cancel fails if the player left just now.
        await reader.cancel().catch(() => {});
        return { kind: "too-large", unread: true };
      }
      chunks.push(read.value);
    }
  }
  try {
    const bytes = Buffer.concat(chunks);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { kind: "json", value: JSON.parse(text), bytes };
  } catch {
    return { kind: "not-json" };
  }
}
