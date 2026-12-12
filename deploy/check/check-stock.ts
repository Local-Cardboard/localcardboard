import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { connectForImport } from "@/db/client";
import { rows, type Db } from "@/db/query";
import { STOCK_FILE_SOURCE, stockImportSource } from "@/lib/stock-import";

interface StockCheck {
  slug: string;
  firstDay: string;
  now: Date;
  directory: string;
}

const deliveryRecord = z.object({
  attemptedAt: z.coerce.date().nullable(),
  savedAt: z.coerce.date().nullable(),
  receivedAt: z.coerce.date().nullable(),
  publishedAt: z.coerce.date().nullable(),
  revision: z.string().nullable(),
  due: z.iso.date(),
  missed: z.boolean(),
  rejected: z.boolean(),
  pending: z.boolean(),
});

// Use local calendar days. A late delivery clears today's miss, but cannot cover tomorrow.
async function delivery(db: Db, source: string, { slug, firstDay, now }: StockCheck) {
  const [row] = await rows(
    db,
    sql`
    WITH deadline AS (
      SELECT ((${now.toISOString()}::timestamptz AT TIME ZONE 'America/Chicago')
        - interval '6 hours')::date AS day
    ), runs AS (
      SELECT id, started_at, finished_at, status, file_updated_at, search_revision, published_at
      FROM import_run WHERE source = ${source}
    ), saved AS (
      SELECT * FROM runs WHERE status = 'succeeded' AND search_revision IS NOT NULL
      ORDER BY search_revision DESC LIMIT 1
    ), history AS (
      SELECT max(started_at) AS attempted, max(published_at) AS published,
        max(id) FILTER (WHERE status = 'failed' AND file_updated_at IS NOT NULL) AS rejected
      FROM runs
    )
    SELECT attempted AS "attemptedAt", saved.finished_at AS "savedAt",
      arrival.arrived_at AS "receivedAt", published AS "publishedAt",
      saved.search_revision::text AS revision, day::text AS due,
      day >= ${firstDay}::date AND (arrival.arrived_at IS NULL OR
        (arrival.arrived_at AT TIME ZONE 'America/Chicago')::date < day) AS missed,
      coalesce(rejected, 0) > coalesce(saved.id, 0) AS rejected,
      saved.id IS NOT NULL AND saved.published_at IS NULL AS pending
    FROM deadline CROSS JOIN history
    LEFT JOIN saved ON true
    LEFT JOIN shop ON shop.slug = ${slug}
    LEFT JOIN stock_arrival AS arrival ON arrival.shop_id = shop.id
      AND arrival.source = ${STOCK_FILE_SOURCE} AND arrival.arrived_at = saved.file_updated_at
      AND arrival.arrived_at <= ${now.toISOString()}::timestamptz`,
  );
  return deliveryRecord.parse(row);
}

// The capture is also the incident history. An interrupted write leaves the old file intact.
export async function checkStock(db: Db, window: StockCheck) {
  const source = stockImportSource(window.slug);
  const file = join(window.directory, window.slug + ".jsonl");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('stock_check:' || ${source}, 0))`,
    );
    const { rejected, missed, pending, ...times } = await delivery(tx, source, window);
    const issue = rejected ? "failed-save" : missed ? "missed" : pending ? "failed-refresh" : null;
    const status = { source, checkedAt: window.now, ...times, issue };
    const history = existsSync(file) ? readFileSync(file, "utf8") : "";
    const last = history.trimEnd().split("\n").at(-1);
    const open =
      last &&
      z.object({ event: z.enum(["alert", "recovery"]) }).parse(JSON.parse(last)).event === "alert";
    if (Boolean(open) !== Boolean(issue)) {
      const record = JSON.stringify({ event: issue ? "alert" : "recovery", ...status });
      writeFileSync(file + ".next", history + record + "\n", { mode: 0o600, flush: true });
      renameSync(file + ".next", file);
    }
    return status;
  });
}

if (import.meta.main) {
  try {
    if (!existsSync("/run/.containerenv")) throw new Error("outside the box");
    const slug = z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .parse(process.argv[2]);
    const firstDay = z.iso.date().parse(process.argv[3]);
    const directory = "/var/lib/lcb-stock";
    const status = await connectForImport().withSession((db) =>
      checkStock(db, { slug, firstDay, directory, now: new Date() }),
    );
    console.log(JSON.stringify(status));
  } catch {
    console.error("Stock check failed. Check the box, arguments, database and capture file.");
    process.exitCode = 1;
  }
}
