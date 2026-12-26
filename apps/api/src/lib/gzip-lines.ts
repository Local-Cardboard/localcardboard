import { createReadStream } from "node:fs";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

// Only a line feed ends a line, with or without a carriage return before it. Node's readline
// also ends one at U+2028 and U+2029, which JSON allows inside a string.
// The pipeline forwards file errors to gunzip, so the reader sees file and decompression
// errors. The callback lets the generator wait for stream teardown.
// Yields chunks of decoded lines so high-volume readers avoid one Promise per line.
export async function* gzipLineBatches(path: string): AsyncGenerator<string[]> {
  const input = createGunzip();
  const closed = new Promise<void>((resolve) => {
    pipeline(createReadStream(path), input, () => resolve());
  });

  try {
    let unfinished = "";
    for await (const chunk of input.setEncoding("utf8") as AsyncIterable<string>) {
      const lines = chunk.split("\n");
      lines[0] = unfinished + lines[0];
      unfinished = lines.pop()!;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.endsWith("\r")) lines[i] = line.slice(0, -1);
      }
      if (lines.length > 0) yield lines;
    }
    if (unfinished) yield [withoutReturn(unfinished)];
  } finally {
    input.destroy();
    await closed;
  }
}

export async function* gzipLines(path: string): AsyncGenerator<string> {
  for await (const batch of gzipLineBatches(path)) {
    for (const line of batch) yield line;
  }
}

function withoutReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
