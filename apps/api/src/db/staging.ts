import { sql } from "drizzle-orm";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { escapeIdentifier, type Client } from "pg";
import { from as copyFrom } from "pg-copy-streams";
import type { Db } from "./query";

export interface StagingTable {
  name: string;
  columns: Readonly<Record<string, string>>;
  primaryKey?: string;
  storage?: Readonly<Record<string, "PLAIN" | "EXTERNAL" | "EXTENDED" | "MAIN">>;
}

export type StagingRow = readonly (string | number)[];

export async function createStaging(
  db: Db,
  tables: Readonly<Record<string, StagingTable>>,
): Promise<void> {
  for (const table of Object.values(tables)) {
    const definition = Object.entries(table.columns).map(
      ([name, type]) => `${name} ${type} NOT NULL`,
    );
    if (table.primaryKey) definition.push(`PRIMARY KEY (${table.primaryKey})`);
    await db.execute(
      sql.raw(`CREATE TEMPORARY TABLE IF NOT EXISTS ${table.name} (${definition.join(", ")})`),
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

export function copyRows(client: Client): Stager {
  return async (table, rows) => {
    const target = escapeIdentifier(table.name);
    const columns = Object.keys(table.columns).map(escapeIdentifier).join(", ");
    const writable = client.query(copyFrom(`COPY ${target} (${columns}) FROM STDIN`));
    await pipeline(Readable.from(copyLines(rows)), writable);
  };
}

const COPY_CHUNK_BYTES = 64 * 1024;
const COPY_SPECIAL = /[\\\t\n\r]/;
const COPY_SPECIAL_GLOBAL = /[\\\t\n\r]/g;

// COPY's text format: tab between columns, newline between rows, backslash as its
// escape character. Those three are escaped in each value, so any text arrives as
// it was sent. Rows are batched into chunks so large loads avoid a stream push per row.
async function* copyLines(rows: StagingRows): AsyncGenerator<string> {
  const lines: string[] = [];
  let chars = 0;
  for await (const row of rows) {
    let line = "";
    for (let i = 0; i < row.length; i++) {
      if (i > 0) line += "\t";
      const text = String(row[i]);
      line += COPY_SPECIAL.test(text) ? text.replace(COPY_SPECIAL_GLOBAL, copyEscape) : text;
    }
    lines.push(line);
    chars += line.length + 1;
    if (chars >= COPY_CHUNK_BYTES) {
      yield `${lines.join("\n")}\n`;
      lines.length = 0;
      chars = 0;
    }
  }
  if (lines.length > 0) yield `${lines.join("\n")}\n`;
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
