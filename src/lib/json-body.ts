type Body =
  | { kind: "json"; value: unknown }
  | { kind: "too-large" }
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
        // The cancel fails if the player left just now. The body is too large
        // either way.
        await reader.cancel().catch(() => {});
        return { kind: "too-large" };
      }
      chunks.push(read.value);
    }
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    return { kind: "json", value: JSON.parse(text) };
  } catch {
    return { kind: "not-json" };
  }
}
