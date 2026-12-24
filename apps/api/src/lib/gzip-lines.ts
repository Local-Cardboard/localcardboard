import { createReadStream } from "node:fs";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

// Only a line feed ends a line, with or without a carriage return before it. Node's readline
// also ends one at U+2028 and U+2029, which JSON allows inside a string.
// The pipeline forwards file errors to gunzip, so the reader sees file and decompression
// errors. The callback lets the generator wait for stream teardown.
export async function* gzipLines(path: string): AsyncGenerator<string> {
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
      for (const line of lines) yield withoutReturn(line);
    }
    if (unfinished) yield withoutReturn(unfinished);
  } finally {
    input.destroy();
    await closed;
  }
}

function withoutReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}
