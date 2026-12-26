import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

// Holds one <slug>.jsonl of alerts and recoveries per shop. systemd creates it (deploy/live).
export const STOCK_ALERT_DIRECTORY = "/var/lib/lcb-stock";

export const stockAlertRecord = z.object({
  // Random, because a time can come twice when the clock is set back. An older version wrote none.
  id: z.string().optional(),
  event: z.enum(["alert", "recovery"]),
  source: z.string(),
  checkedAt: z.coerce.date(),
  due: z.iso.date(),
  issue: z.string().nullable(),
});

const TAIL_CHUNK_BYTES = 4096;

// Reads only the last non-empty line from EOF (starting with a 4 KiB chunk and expanding if
// needed), matching `readFileSync(path, "utf8").trimEnd().split("\n").at(-1)` in O(1) I/O.
export function readLastLine(path: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return undefined;
    let pos = size;
    let chunkSize = TAIL_CHUNK_BYTES;
    const chunks: Buffer[] = [];
    while (pos > 0) {
      const len = Math.min(chunkSize, pos);
      const start = pos - len;
      const buf = Buffer.allocUnsafe(len);
      let filled = 0;
      while (filled < len) {
        const bytesRead = readSync(fd, buf, filled, len - filled, start + filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      chunks.push(filled === len ? buf : buf.subarray(0, filled));
      pos = start;

      // 0x0A ('\n') never appears inside a multi-byte UTF-8 sequence, so slicing after a '\n'
      // byte (or at file offset 0) always lands on a valid UTF-8 character boundary.
      const combined = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks.toReversed());
      let end = combined.length;
      while (
        end > 0 &&
        (combined[end - 1] === 0x0a ||
          combined[end - 1] === 0x0d ||
          combined[end - 1] === 0x20 ||
          combined[end - 1] === 0x09)
      ) {
        end--;
      }
      if (end > 0) {
        const nl = combined.lastIndexOf(0x0a, end - 1);
        if (nl !== -1 || pos === 0) {
          const candidate = combined
            .subarray(nl + 1, end)
            .toString("utf8")
            .trimEnd();
          if (candidate.length > 0) return candidate;
          if (nl !== -1) {
            const earlier = combined.subarray(0, nl).toString("utf8").trimEnd();
            if (earlier.length > 0) {
              const prevNl = earlier.lastIndexOf("\n");
              if (prevNl !== -1 || pos === 0) return earlier.slice(prevNl + 1);
            }
          }
        }
      }
      chunkSize = Math.min(chunkSize * 2, 1024 * 1024);
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

// Survives a power cut: the old file or the new one, and never the old one again once this returns.
export function replaceFile(path: string, text: string) {
  writeFileSync(path + ".next", text, { mode: 0o600, flush: true });
  renameSync(path + ".next", path);
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
