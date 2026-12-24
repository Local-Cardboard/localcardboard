// The files an import downloads: held to their published size and checksum, and read to
// their end or not at all.
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGunzip, gzipSync } from "node:zlib";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gzipLines } from "@/lib/gzip-lines";
import { createHttpClient } from "@/lib/http-client";
import { fetchMeta } from "@/lib/mtgjson/files";
import { checkPrices } from "@/lib/mtgjson/import";
import { fakeMtgjson, FIXTURE_DATE } from "../mtgjson-fixtures";
import { runs } from "./runs";

// Files in a worker share modules, and this one watches the streams they open.
vi.hoisted(() => vi.resetModules());
afterAll(() => vi.resetModules());

vi.mock(import("node:fs"), async (load) => {
  const fs = await load();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) };
});
vi.mock(import("node:zlib"), async (load) => {
  const zlib = await load();
  return { ...zlib, createGunzip: vi.fn(zlib.createGunzip) };
});
const files = vi.mocked(createReadStream);
const gunzips = vi.mocked(createGunzip);

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "lcb-imports-http-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const settled = <T>(work: Promise<T>) =>
  work.then(
    (value) => ({ value }),
    (error: Error) => ({ error }),
  );

// Lines as JSON Lines and CSV files hold them. Node's line reader also ends a line at a raw
// U+2028 or U+2029, which JSON allows inside a string, so lines here hold neither.
const text = fc.string({
  unit: fc.constantFrom("a", "é", "🂡", " ", "\t", "\\", "\u0085"),
  maxLength: 12,
});
const contents = fc.record({
  lines: fc.array(fc.tuple(text, fc.constantFrom("\n", "\n", "\r\n")), { maxLength: 30 }),
  // Enough copies that the file is longer than the streams' buffers.
  copies: fc.oneof(
    { arbitrary: fc.constant<number>(1), weight: 6 },
    { arbitrary: fc.constantFrom<number>(300, 3000), weight: 1 },
  ),
  lastLine: text,
});
const share = fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true });
type Harm =
  | { kind: "none" | "missing" | "folder" }
  | { kind: "cut"; at: number }
  | { kind: "short"; left: number }
  | { kind: "changed"; at: number; by: number };
const damage: fc.Arbitrary<Harm> = fc.oneof(
  { arbitrary: fc.constant<Harm>({ kind: "none" }), weight: 6 },
  { arbitrary: share.map((at) => ({ kind: "cut" as const, at })), weight: 2 },
  {
    arbitrary: fc.integer({ min: 1, max: 8 }).map((left) => ({ kind: "short" as const, left })),
    weight: 1,
  },
  {
    arbitrary: fc
      .tuple(share, fc.integer({ min: 1, max: 255 }))
      .map(([at, by]) => ({ kind: "changed" as const, at, by })),
    weight: 2,
  },
  { arbitrary: fc.constantFrom<Harm>({ kind: "missing" }, { kind: "folder" }), weight: 1 },
);
// Reads every line, or leaves after some: with a break, or by failing on one.
const reader = fc.oneof(
  fc.constant({ after: Infinity, throws: false }),
  fc.record({ after: fc.integer({ min: 1, max: 10 }), throws: fc.boolean() }),
);

describe("a gzipped file's lines", () => {
  // A file that couldn't be opened once ended the import before it was logged (#787), and
  // a reader that stopped early left its streams open (#842).
  it("are read exactly, or the reader is told why not, and both streams are closed when it leaves", async () => {
    const seen = { early: 0, refused: 0, runs: 0 };
    await fc.assert(
      fc.asyncProperty(contents, damage, reader, async (content, harm, leaves) => {
        const { lines, copies, lastLine } = content;
        const each = lines.map(([line, end]) => line + end).join("");
        const expected = [
          ...Array.from({ length: copies }, () => lines.map(([line]) => line)).flat(),
          ...(lastLine === "" ? [] : [lastLine]),
        ];
        let bytes = gzipSync(each.repeat(copies) + lastLine, { level: copies > 1 ? 0 : 6 });
        if (harm.kind === "cut") bytes = bytes.subarray(0, Math.floor(harm.at * bytes.length));
        if (harm.kind === "short") bytes = bytes.subarray(0, -harm.left);
        if (harm.kind === "changed") bytes[Math.floor(harm.at * bytes.length)]! ^= harm.by;
        const path = join(dir, "lines.gz");
        await writeFile(path, bytes);
        const from =
          harm.kind === "missing" ? join(dir, "none") : harm.kind === "folder" ? dir : path;

        files.mockClear();
        gunzips.mockClear();
        const read: string[] = [];
        const reading = (async () => {
          for await (const line of gzipLines(from)) {
            read.push(line);
            if (read.length < leaves.after) continue;
            if (leaves.throws) throw new Error("the reader refused a line");
            return "left";
          }
          return "ended";
        })();
        const file = files.mock.results[0]!.value as ReturnType<typeof createReadStream>;
        const gunzip = gunzips.mock.results[0]!.value as ReturnType<typeof createGunzip>;
        // Were the file's error heard by no one, Node would end the process.
        const unheard = new Promise<never>((_, reject) => {
          file.once("error", (error) => {
            setTimeout(() => reject(new Error(`no reader heard ${error.message}`)), 500).unref();
          });
        });
        const outcome = await settled(Promise.race([reading, unheard]));

        if ("error" in outcome) expect(outcome.error.message).not.toMatch(/^no reader heard/);
        expect({ file: file.closed, gunzip: gunzip.closed }).toEqual({ file: true, gunzip: true });
        const all = read.length === expected.length;
        if ("value" in outcome) {
          // A changed byte can sit in the header's date or name, which holds no line.
          if (outcome.value === "ended") expect(read).toEqual(expected);
          if (harm.kind !== "none" && harm.kind !== "changed") {
            expect(outcome.value, "a damaged file read to its end").toBe("left");
          }
        } else if (outcome.error.message === "the reader refused a line") {
          expect(read).toHaveLength(leaves.after);
        } else {
          expect(harm.kind, outcome.error.message).not.toBe("none");
          expect(outcome.error).toHaveProperty(
            "code",
            harm.kind === "missing"
              ? "ENOENT"
              : harm.kind === "folder"
                ? "EISDIR"
                : expect.any(String),
          );
          seen.refused++;
        }
        if (harm.kind === "none") expect(read).toEqual(expected.slice(0, read.length));
        if (!all && !("error" in outcome)) seen.early++;
        seen.runs++;
      }),
      {
        ...runs(200),
        examples: [
          [
            { lines: [["a", "\n"]], copies: 1, lastLine: "" },
            { kind: "missing" },
            { after: Infinity, throws: false },
          ],
          [
            {
              lines: [
                ["a", "\n"],
                ["b", "\n"],
              ],
              copies: 300_000,
              lastLine: "",
            },
            { kind: "none" },
            { after: 1, throws: false },
          ],
        ],
      },
    );
    expect(seen.early).toBeGreaterThan(seen.runs / 100);
    expect(seen.refused).toBeGreaterThan(seen.runs / 100);
  });
});

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

describe("a download", () => {
  // Every byte of a body was once written before its size was checked (#930).
  it("never puts more on the disk than the file may hold, and takes one of exactly that", async () => {
    const sizes = fc
      .record({
        most: fc.oneof(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max: 300_000 })),
        past: fc.constantFrom(-1, 0, 0, 1, 1, 7, 70_000, 3_000_000),
        chunk: fc.constantFrom(1, 3, 1000, 65_536, 1_000_000),
      })
      .map(({ most, past, chunk }) => {
        const size = Math.max(0, most + past);
        // Bytes one at a time only for a body that has few.
        return { most, size, chunk: Math.max(chunk, Math.ceil(size / 200)) };
      });
    await fc.assert(
      fc.asyncProperty(sizes, fc.boolean(), fc.nat(1), async (sent, listed, maxRetries) => {
        const { most, size, chunk } = sent;
        const body = Buffer.alloc(size, "card");
        const path = join(dir, "download");
        await rm(path, { force: true });
        const client = createHttpClient({
          maxRetries,
          sleep: async () => {},
          fetch: async () => {
            let at = 0;
            return new Response(
              new ReadableStream({
                pull(stream) {
                  if (at >= size) return stream.close();
                  stream.enqueue(new Uint8Array(body.subarray(at, at + chunk)));
                  at += chunk;
                },
              }),
            );
          },
        });
        // Scryfall lists a file's size, and MTGJSON its checksum, with a cap of ours.
        const expected = listed ? { bytes: most } : { sha256: sha256(body), maxBytes: most };
        const outcome = await settled(
          client.download("https://mtgjson.com/api/v5/x.gz", path, expected),
        );

        const onDisk = (await stat(path)).size;
        expect(onDisk, `${onDisk} bytes on disk, ${most} allowed`).toBeLessThanOrEqual(most);
        if (listed ? size === most : size <= most) {
          expect(outcome).toEqual({ value: undefined });
          expect((await readFile(path)).equals(body)).toBe(true);
        } else {
          expect(outcome).toEqual({ error: expect.any(Error) });
        }
      }),
      runs(80),
    );
  });
});

const BASE = "https://mtgjson.com/api/v5/";
const PRICE_FILES = [
  "Meta.json",
  "csv/cardPrices.csv.gz",
  "csv/cardIdentifiers.csv.gz",
  "csv/tokenIdentifiers.csv.gz",
] as const;

const flipped = (bytes: Buffer, at: number, by: number) => {
  const changed = Buffer.from(bytes);
  changed[Math.floor(at * bytes.length)]! ^= by;
  return changed;
};
// What a server could answer in place of a file: some still parse as one.
const badBytes = fc.oneof(
  fc.tuple(share, fc.integer({ min: 1, max: 255 })).map(
    ([at, by]) =>
      (bytes: Buffer) =>
        flipped(bytes, at, by),
  ),
  share.map((at) => (bytes: Buffer) => bytes.subarray(0, Math.floor(at * bytes.length))),
  fc.constantFrom(
    (bytes: Buffer) => Buffer.concat([bytes, Buffer.from("\n")]),
    () => Buffer.from("<!doctype html><title>Down</title>"),
  ),
);
const badMeta = fc.oneof(
  badBytes,
  // Another build's date or version, still a valid Meta.json.
  fc.constantFrom(
    (bytes: Buffer) => Buffer.from(bytes.toString().replaceAll(FIXTURE_DATE, "2026-10-27")),
    (bytes: Buffer) => Buffer.from(bytes.toString().replaceAll("5.3.0", "5.2.9")),
  ),
);
const checksum = fc.oneof(
  {
    arbitrary: fc.constantFrom(
      { write: (sum: string) => `${sum}\n`, good: true },
      { write: (sum: string) => sum, good: true },
      { write: (sum: string) => `${sum.toUpperCase()}  \r\n`, good: true },
    ),
    weight: 8,
  },
  {
    arbitrary: fc.constantFrom(
      { write: (sum: string) => `${sum}  file`, good: false },
      { write: () => "", good: false },
      { write: (sum: string) => sum.slice(1), good: false },
      { write: (sum: string) => `${sum}0`, good: false },
      {
        write: (sum: string) => sum.replace(/^./, (digit) => (digit === "0" ? "1" : "0")),
        good: false,
      },
      { write: () => "<!doctype html><title>Down</title>", good: false },
    ),
    weight: 1,
  },
);
const answered = (bad: typeof badBytes) =>
  // How many tries in a row get the bad bytes, of the four the client makes.
  fc.record({ bad, badTries: fc.constantFrom(0, 0, 0, 1, 2, 3, 4, 5), checksum });

describe("MTGJSON's files", () => {
  // Meta.json's date was once trusted without its checksum, so a damaged one could skip a
  // night or date every price wrong (#553).
  it("are used only when their bytes match the published checksum, and a later good try gives the same prices", async () => {
    const report = async (fetch: typeof globalThis.fetch) => {
      const client = createHttpClient({ fetch, sleep: async () => {} });
      const { peakMemoryMb: _, ...rest } = await checkPrices(client);
      return rest;
    };
    const healthy = await report(fakeMtgjson().fetch);
    expect(healthy).toMatchObject({ date: FIXTURE_DATE, tcgplayerRows: 37 });
    const seen = { read: 0, refused: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(answered(badMeta), answered(badBytes), answered(badBytes), answered(badBytes)),
        async (answers) => {
          const server = fakeMtgjson();
          const tries = PRICE_FILES.map(() => 0);
          const outcome = await settled(
            report(async (input) => {
              const path = String(input).slice(BASE.length);
              const isSum = path.endsWith(".sha256");
              const file = PRICE_FILES.findIndex(
                (name) => path === name || path === `${name}.sha256`,
              );
              const answer = await server.fetch(input);
              const { bad, badTries, checksum } = answers[file]!;
              if (isSum) return new Response(checksum.write((await answer.text()).trim()));
              const bytes = Buffer.from(await answer.arrayBuffer());
              return new Response(new Uint8Array(tries[file]!++ < badTries ? bad(bytes) : bytes));
            }),
          );
          if (answers.every(({ badTries, checksum }) => badTries < 4 && checksum.good)) {
            expect(outcome).toEqual({ value: healthy });
            seen.read++;
          } else {
            expect(outcome).toEqual({ error: expect.any(Error) });
            seen.refused++;
          }
        },
      ),
      runs(80),
    );
    expect(seen.read).toBeGreaterThan(0);
    expect(seen.refused).toBeGreaterThan(0);
  });

  // A U+0000 in the version once kept a run out of the log (#950).
  it("have a version the run's log can hold, or are refused", async () => {
    const version = fc.string({
      unit: fc.oneof(
        { arbitrary: fc.constantFrom("5.3.0", "+", "2026", "é", "🂡", "\\u0000"), weight: 5 },
        { arbitrary: fc.constantFrom("\0", "\uD83D", "\uDE00"), weight: 1 },
      ),
      maxLength: 5,
    });
    await fc.assert(
      fc.asyncProperty(version, async (given) => {
        const { fetch } = fakeMtgjson({ version: given });
        const outcome = await settled(
          fetchMeta(createHttpClient({ fetch, sleep: async () => {} })),
        );
        // Half a pair doesn't survive UTF-8, so a real file spells it as an escape, as here.
        if (given === "" || [...given].some((char) => /^[\0\uD800-\uDFFF]$/.test(char))) {
          expect(outcome).toEqual({ error: expect.any(Error) });
        } else {
          expect(outcome).toEqual({ value: { date: FIXTURE_DATE, version: given } });
        }
      }),
      runs(100),
    );
  });
});
