// Reads the search daemon's snapshot file (searchd/src/format.rs), so a test can compare what
// the builder stored with what Postgres holds, or damage it and put its checksums right.
import { readFileSync } from "node:fs";
import { crc32 } from "node:zlib";

const HEADER = 16;
const DATA_START = 64 * 1024;

export interface Section {
  offset: number;
  len: number;
  kind: string;
  count: number;
  crc32: number;
}

export interface Directory {
  version: number;
  generation: string;
  counts: Record<string, number>;
  card_end: number;
  sections: Record<string, Section>;
}

const NUMBERS = {
  u8: Uint8Array,
  u16: Uint16Array,
  u32: Uint32Array,
  i32: Int32Array,
  f64: Float64Array,
} as const;

export class SnapshotFile {
  readonly bytes: Buffer;
  private readonly buffer: ArrayBuffer;
  readonly directory: Directory;

  constructor(from: string | Buffer) {
    // A copy, so the bytes start on a boundary every typed array accepts.
    const read = typeof from === "string" ? readFileSync(from) : from;
    this.buffer = new ArrayBuffer(read.length);
    this.bytes = Buffer.from(this.buffer);
    read.copy(this.bytes);
    const end = HEADER + this.bytes.readUInt32LE(8);
    this.directory = JSON.parse(this.bytes.toString("utf8", HEADER, end)) as Directory;
  }

  get names(): string[] {
    return Object.keys(this.directory.sections);
  }

  section(name: string): Section {
    const section = this.directory.sections[name];
    if (!section) throw new Error(`no section ${name}`);
    return section;
  }

  raw(name: string): Buffer {
    const { offset, len } = this.section(name);
    return this.bytes.subarray(offset, offset + len);
  }

  numbers(name: string): Uint8Array | Uint16Array | Uint32Array | Int32Array | Float64Array {
    const { offset, kind, count } = this.section(name);
    const View = NUMBERS[kind as keyof typeof NUMBERS];
    return new View(this.buffer, offset, count);
  }

  wide(name: string): BigInt64Array | BigUint64Array {
    const { offset, kind, count } = this.section(name);
    const View = kind === "i64" ? BigInt64Array : BigUint64Array;
    return new View(this.buffer, offset, count);
  }

  uuids(name: string): string[] {
    const hex = this.raw(name).toString("hex");
    return Array.from({ length: hex.length / 32 }, (_, i) =>
      hex.slice(i * 32, i * 32 + 32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5"),
    );
  }

  /** The texts of a pool: text k is `bytes[off[k]..off[k + 1]]`. */
  texts(offsets: string, bytes: string): string[] {
    const off = this.numbers(offsets);
    const held = this.raw(bytes);
    return Array.from({ length: off.length - 1 }, (_, k) =>
      held.toString("utf8", off[k]!, off[k + 1]),
    );
  }

  /** Whether bitset `row`, of `words` 64-bit words each, holds `at`. */
  bit(name: string, words: number, row: number, at: number): boolean {
    const word = this.wide(name)[row * words + Math.floor(at / 64)]!;
    return ((BigInt.asUintN(64, word) >> BigInt(at % 64)) & 1n) === 1n;
  }

  json(name: string): unknown {
    return JSON.parse(this.raw(name).toString("utf8"));
  }

  /** A copy edited by `change`, which returns the sections whose checksums to put right. */
  damaged(change: (copy: SnapshotFile) => Iterable<string>): Buffer {
    const copy = new SnapshotFile(this.bytes);
    for (const name of change(copy)) copy.section(name).crc32 = crc32(copy.raw(name));
    const json = Buffer.from(JSON.stringify(copy.directory), "utf8");
    copy.bytes.fill(0, HEADER, DATA_START);
    json.copy(copy.bytes, HEADER);
    copy.bytes.writeUInt32LE(json.length, 8);
    copy.bytes.writeUInt32LE(crc32(json), 12);
    return copy.bytes;
  }
}
