import { sql } from "drizzle-orm";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { escapeIdentifier, type Client } from "pg";
import { from as copyFrom } from "pg-copy-streams";
import type { Db } from "./query";

export interface StagingTable {
  name: string;
  columns: Readonly<Record<string, string>>;
  nullable?: readonly string[];
  primaryKey?: string;
  onCommitDrop?: boolean;
}

export type StagingRow = readonly (string | number | boolean | null)[];

export async function createStaging(
  db: Db,
  tables: Readonly<Record<string, StagingTable>>,
): Promise<void> {
  for (const table of Object.values(tables)) {
    const nullable = new Set(table.nullable);
    const definition = Object.entries(table.columns).map(
      ([name, type]) => `${name} ${type}${nullable.has(name) ? "" : " NOT NULL"}`,
    );
    if (table.primaryKey) definition.push(`PRIMARY KEY (${table.primaryKey})`);
    const lifecycle = table.onCommitDrop ? " ON COMMIT DROP" : "";
    await db.execute(
      sql.raw(
        `CREATE TEMPORARY TABLE IF NOT EXISTS ${table.name} (${definition.join(", ")})${lifecycle}`,
      ),
    );
    await db.execute(sql.raw(`TRUNCATE ${table.name}`));
  }
}

type StagingRows = AsyncIterable<StagingRow> | Iterable<StagingRow>;

export type Stager = (table: StagingTable, rows: StagingRows) => Promise<void>;

// The lock, staging tables and save transaction belong to one physical session.
// Leaving the callback releases that session, even if the file or connection failed.
export interface ImportDb {
  withSession<T>(work: (db: Db, stage: Stager) => Promise<T>): Promise<T>;
}

export const drainRows: Stager = async (_table, rows) => {
  for await (const row of rows) void row;
};

const COPY_CHUNK_BYTES = 64 * 1024;
const NEEDS_COPY_ESCAPE = /[\\\t\n\r]/;

export function copyRows(client: Client): Stager {
  return async (table, rows) => {
    const target = escapeIdentifier(table.name);
    const columns = Object.keys(table.columns).map(escapeIdentifier).join(", ");
    const writable = client.query(copyFrom(`COPY ${target} (${columns}) FROM STDIN`));
    const stream =
      Symbol.iterator in rows
        ? Readable.from(copyLinesSync(rows))
        : Readable.from(copyLinesAsync(rows));
    await pipeline(stream, writable);
  };
}

function formatCopyCell(value: string | number | boolean | null): string {
  if (value === null) return "\\N";
  if (typeof value !== "string") return String(value);
  return NEEDS_COPY_ESCAPE.test(value) ? value.replace(/[\\\t\n\r]/g, copyEscape) : value;
}

function appendCopyRow(chunk: string, row: StagingRow): string {
  for (let i = 0; i < row.length; i++) {
    if (i > 0) chunk += "\t";
    chunk += formatCopyCell(row[i]!);
  }
  return chunk + "\n";
}

// COPY's text format: tab between columns, newline between rows, backslash as its
// escape character, \N for null. Batched into ~64 KB chunks so pg-copy-streams writes
// far fewer messages instead of yielding one row at a time.
function* copyLinesSync(rows: Iterable<StagingRow>): Generator<string> {
  let chunk = "";
  for (const row of rows) {
    chunk = appendCopyRow(chunk, row);
    if (chunk.length >= COPY_CHUNK_BYTES) {
      yield chunk;
      chunk = "";
    }
  }
  if (chunk.length > 0) yield chunk;
}

async function* copyLinesAsync(rows: AsyncIterable<StagingRow>): AsyncGenerator<string> {
  let chunk = "";
  for await (const row of rows) {
    chunk = appendCopyRow(chunk, row);
    if (chunk.length >= COPY_CHUNK_BYTES) {
      yield chunk;
      chunk = "";
    }
  }
  if (chunk.length > 0) yield chunk;
}

function copyEscape(character: string): string {
  return { "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" }[character]!;
}

// For short lists, and for PGlite, which has no COPY from a stream: inserts in
// batches. Each value is sent as text and cast to its column's type, as COPY reads
// it. Sent any other way, postgres.js would JSON-encode a value bound for jsonb,
// turning already-encoded JSON into one long string.
export async function insertRows(db: Db, table: StagingTable, rows: StagingRows): Promise<void> {
  const casts = Object.values(table.columns).map((type) => sql.raw(`::text::${type}`));
  const names = sql.raw(Object.keys(table.columns).join(", "));
  const target = sql.identifier(table.name);
  let batch: StagingRow[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const values = batch.map((row) => {
      const cells = row.map((value, i) => {
        if (value === null) return sql`NULL${casts[i]}`;
        const text = String(value);
        return sql`${text}${casts[i]}`;
      });
      const cellList = sql.join(cells, sql`, `);
      return sql`(${cellList})`;
    });
    const valueList = sql.join(values, sql`, `);
    await db.execute(sql`INSERT INTO ${target} (${names}) VALUES ${valueList}`);
    batch = [];
  };
  for await (const row of rows) {
    batch.push(row);
    if (batch.length === 500) await flush();
  }
  await flush();
}

export async function* toRows<T>(
  items: AsyncIterable<T>,
  toRow: (item: T) => StagingRow,
): AsyncGenerator<StagingRow> {
  for await (const item of items) yield toRow(item);
}
