import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

// The pipeline forwards file errors to gunzip, so the line iterator sees file and
// decompression errors. The callback lets the generator wait for stream teardown.
export async function* gzipLines(path: string): AsyncGenerator<string> {
  const input = createGunzip();
  const closed = new Promise<void>((resolve) => {
    pipeline(createReadStream(path), input, () => resolve());
  });

  try {
    using lines = createInterface({ input, crlfDelay: Infinity });
    yield* lines;
  } finally {
    input.destroy();
    await closed;
  }
}
