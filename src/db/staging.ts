import { sql } from "drizzle-orm";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Sql } from "postgres";
import type { Db } from "./query";

// Imports fill staging tables, then merge them into the real tables in SQL.
export interface StagingTable {
  name: string;
  // Column → Postgres type, in the order a row lists its values. None is null.
  columns: Readonly<Record<string, string>>;
  primaryKey?: string;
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
    await db.execute(sql.raw(`TRUNCATE ${table.name}`));
  }
}

export async function dropStaging(
  db: Db,
  tables: Readonly<Record<string, StagingTable>>,
): Promise<void> {
  for (const table of Object.values(tables)) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${table.name}`));
  }
}

type StagingRows = AsyncIterable<StagingRow> | Iterable<StagingRow>;

// A way to put rows into a staging table, which a source's reading is handed: the
// import connection's own for a run, `drainRows` for `--check`. It must read every row.
export type Stager = (table: StagingTable, rows: StagingRows) => Promise<void>;

// A run's physical connection owns its source lock and temporary staging tables.
export type ImportSession = Db & {
  stageRows: Stager;
  discard(): Promise<void>;
};

// A run keeps the session it started on. Its failure row can use a replacement.
export interface ImportDb {
  getSession(): ImportSession;
}

// `--check`'s stager: reads every row, so the reading runs to its end, and keeps none.
export const drainRows: Stager = async (_table, rows) => {
  for await (const row of rows) void row;
};

export function withStager<T extends Db>(
  db: T,
  stageRows: Stager,
  discard: () => Promise<void>,
): T & ImportSession {
  return Object.assign(db, { stageRows, discard });
}

// For the real jobs: streams rows into Postgres with COPY, with backpressure, so
// only a few are in memory at once. `client` is the import connection's own.
export function copyRows(client: Sql): Stager {
  return async (table, rows) => {
    const columns = Object.keys(table.columns);
    const writable =
      await client`COPY ${client(table.name)} (${client(columns)}) FROM STDIN`.writable();
    await pipeline(Readable.from(copyLines(rows)), writable);
  };
}

// COPY's text format: tab between columns, newline between rows, backslash as its
// escape character. Those three are escaped in each value, so any text arrives as
// it was sent.
async function* copyLines(rows: StagingRows): AsyncGenerator<string> {
  for await (const row of rows) {
    const values = row.map((value) => String(value).replace(/[\\\t\n\r]/g, copyEscape));
    yield `${values.join("\t")}\n`;
  }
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
