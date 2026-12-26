import { sql } from "drizzle-orm";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Client, escapeIdentifier } from "pg";
import { from as copyFrom } from "pg-copy-streams";
import type { Db } from "./query";

export interface StagingTable {
  name: string;
  columns: Readonly<Record<string, string>>;
  nullable?: readonly string[];
  primaryKey?: string;
  onCommitDrop?: boolean;
  storage?: Readonly<Record<string, "PLAIN" | "EXTERNAL" | "EXTENDED" | "MAIN">>;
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
    for (const [column, mode] of Object.entries(table.storage ?? {})) {
      await db.execute(
        sql.raw(`ALTER TABLE ${table.name} ALTER COLUMN ${column} SET STORAGE ${mode}`),
      );
    }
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

export type CopyLines = (
  table: string,
  columns: readonly string[],
  lines: Iterable<string> | AsyncIterable<string>,
) => Promise<void>;

export function copyText(client: Client): CopyLines {
  return async (table, columns, lines) => {
    const target = escapeIdentifier(table);
    const columnList = columns.map(escapeIdentifier).join(", ");
    const writable = client.query(copyFrom(`COPY ${target} (${columnList}) FROM STDIN`));
    await pipeline(Readable.from(lines), writable);
  };
}

// Extracts a streaming COPY writer when `db` is backed by a node-postgres Client
// (including inside a Drizzle transaction on that client). Returns undefined for
// postgres.js and PGlite, which fall back to driver-agnostic batched SQL writes.
export function copyFor(db: Db): CopyLines | undefined {
  const handle = db as unknown as { $client?: unknown; session?: { client?: unknown } };
  const client = handle.session?.client ?? handle.$client;
  return client instanceof Client ? copyText(client) : undefined;
}

export function copyEscapeValue(value: string): string {
  return value.replace(/[\\\t\n\r]/g, copyEscape);
}

export function copyRows(client: Client): Stager {
  return async (table, rows) => {
    const target = escapeIdentifier(table.name);
    const columns = Object.keys(table.columns).map(escapeIdentifier).join(", ");
    const writable = client.query(copyFrom(`COPY ${target} (${columns}) FROM STDIN`));
    await pipeline(Readable.from(copyLines(rows)), writable);
  };
}

const COPY_CHUNK_BYTES = 64 * 1024;
const COPY_NEEDS_ESCAPE = /[\\\t\n\r]/;

// COPY's text format: tab between columns, newline between rows, backslash as its
// escape character. Those three are escaped in each value, so any text arrives as
// it was sent. Null goes as \\N, which no escaped text can equal. Batch into ~64 KiB
// chunks so high-row streams (e.g. 522k taggings) don't incur per-row Node stream push
// overhead.
async function* copyLines(rows: StagingRows): AsyncGenerator<string> {
  let chunk = "";
  for await (const row of rows) {
    let line = "";
    for (let i = 0; i < row.length; i++) {
      if (i > 0) line += "\t";
      const value = row[i];
      if (value === null) {
        line += "\\N";
        continue;
      }
      const text = String(value);
      line += COPY_NEEDS_ESCAPE.test(text) ? text.replace(/[\\\t\n\r]/g, copyEscape) : text;
    }
    chunk += `${line}\n`;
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
