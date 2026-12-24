import { createReadStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGunzip, gzipSync } from "node:zlib";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { gzipLines } from "@/lib/gzip-lines";
import { MtgjsonTally, readPrices } from "@/lib/mtgjson/csv";
import { PrintingTally, readPrintings } from "@/lib/scryfall/printings";
import { readTags, TagTally } from "@/lib/scryfall/tags";
import { FIXTURE_DATE, priceLines, priceRow } from "./mtgjson-fixtures";
import { syntheticId, syntheticLines } from "./scryfall-fixtures";
import { changedTagLine, tagIds } from "./tag-fixtures";

// Other files in this Vitest worker may have already loaded the uninstrumented readers.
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

afterEach(() => {
  for (const stream of files.mock.results) stream.value?.destroy();
  for (const stream of gunzips.mock.results) stream.value?.destroy();
  files.mockClear();
  gunzips.mockClear();
});

const readers = [
  {
    name: "printings",
    read: (path: string) => readPrintings(path, new PrintingTally()),
    lines: syntheticLines,
  },
  {
    name: "tags",
    read: (path: string) => readTags("function", path, new TagTally()),
    lines: (count: number) =>
      Array.from({ length: count }, (_, i) =>
        changedTagLine(tagIds.triggerOnceEachTurn, { id: syntheticId(i), slug: `test-tag-${i}` }),
      ),
  },
  {
    name: "prices",
    read: (path: string) => readPrices(path, FIXTURE_DATE, new MtgjsonTally()),
    lines: (count: number) => [
      priceLines[0]!,
      ...Array.from({ length: count }, (_, i) => priceRow({ uuid: syntheticId(i), price: "1" })),
    ],
  },
];

function streams() {
  expect(files).toHaveBeenCalledTimes(1);
  expect(gunzips).toHaveBeenCalledTimes(1);
  return { file: files.mock.results[0]!.value, gunzip: gunzips.mock.results[0]!.value };
}

async function expectClosed() {
  const { file, gunzip } = streams();
  await expect
    .poll(() => ({ fileClosed: file.closed, descriptor: file.fd, gunzipClosed: gunzip.closed }), {
      timeout: 500,
    })
    .toEqual({ fileClosed: true, descriptor: null, gunzipClosed: true });
}

async function countRows(rows: AsyncIterable<unknown>) {
  let count = 0;
  for await (const _row of rows) count += 1;
  return count;
}

describe("a gzipped file's lines", () => {
  it("end at a line feed and nowhere else", async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), "lcb-import-reader-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "separators.gz");
    // JSON allows U+2028, U+2029 and U+0085 raw inside a string.
    const lines = ['{"a":"One\u2028two\u2029three\u0085four"}', "", "a\rb", "last"];
    await writeFile(path, gzipSync(lines.join("\r\n")));

    const read: string[] = [];
    for await (const each of gzipLines(path)) read.push(each);
    expect(read).toEqual(lines);
  });
});

describe.each(readers)("$name import reader", ({ read, lines }) => {
  it("reads a bounded part of the file and closes both streams on break", async ({
    onTestFinished,
  }) => {
    const dir = await mkdtemp(join(tmpdir(), "lcb-import-reader-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));

    const path = join(dir, "large.gz");
    // Enough lines for many chunks, so most of the file is unread when the reader leaves.
    const rowsAndBlanks = lines(8192);
    rowsAndBlanks.splice(2, 0, "\n".repeat(2048));
    const gzip = gzipSync(rowsAndBlanks.join("\n"), { level: 0 });
    await writeFile(path, gzip);

    let rows = 0;
    for await (const _row of read(path)) {
      rows += 1;
      const { file, gunzip } = streams();
      expect(typeof file.fd).toBe("number");
      expect(gunzip.closed).toBe(false);
      expect(file.bytesRead).toBeLessThan(gzip.length / 2);
      break;
    }
    expect(rows).toBe(1);
    await expectClosed();
  });

  it("reads to the end and closes both streams", async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), "lcb-import-reader-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "complete.gz");
    await writeFile(path, gzipSync(lines(3).join("\r\n")));

    expect(await countRows(read(path))).toBe(3);
    await expectClosed();
  });

  it("propagates a missing file error and closes both streams", async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), "lcb-import-reader-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));

    await expect(countRows(read(join(dir, "missing.gz")))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expectClosed();
  });

  it("propagates a corrupt gzip error and closes both streams", async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), "lcb-import-reader-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, "corrupt.gz");
    await writeFile(path, "not a gzip file");

    await expect(countRows(read(path))).rejects.toMatchObject({ code: "Z_DATA_ERROR" });
    await expectClosed();
  });
});
