import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

// The lines of the .gz file at `path`, read from disk as the loop asks for them. A file
// that can't be opened or read fails the loop, as a broken gzip does, so the import run
// logs it; `.pipe()` would leave that error unheard and stop the process. The pipeline
// hands every error to the gunzip stream readline reads, leaving its callback nothing.
export function gzipLines(path: string): AsyncIterable<string> {
  const input = pipeline(createReadStream(path), createGunzip(), () => {});
  return createInterface({ input, crlfDelay: Infinity });
}
