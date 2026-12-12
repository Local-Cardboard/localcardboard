import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { connectForImport } from "@/db/client";
import { rows, type Db } from "@/db/query";
import { STOCK_FILE_SOURCE, stockImportSource } from "@/lib/stock-import";

// The shop's scheduled import as systemd reports it. A stopped, missing or unreadable unit
// is unavailable: it cannot explain a save that search has not confirmed.
type ImportService = "running" | "failed" | "unavailable";

interface StockCheck {
  slug: string;
  firstDay: string;
  now?: Date;
  directory: string;
  service: (unit: string) => ImportService | Promise<ImportService>;
}

// schedule-stock.sh checks every five minutes. A save still waiting after that is stuck.
const CHECK_INTERVAL_MS = 5 * 60_000;

const eventRecord = z.object({
  event: z.enum(["alert", "recovery"]),
  checkedAt: z.coerce.date(),
});

const deliveryRecord = z.object({
  attemptedAt: z.coerce.date().nullable(),
  savedAt: z.coerce.date().nullable(),
  receivedAt: z.coerce.date().nullable(),
  publishedAt: z.coerce.date().nullable(),
  revision: z.string().nullable(),
  due: z.iso.date(),
  missed: z.boolean(),
  rejected: z.boolean(),
  unconfirmed: z.boolean(),
  pending: z.boolean(),
});

async function delivery(db: Db, source: string, { slug, firstDay }: StockCheck, now: Date) {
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
      SELECT * FROM runs WHERE status = 'succeeded' AND file_updated_at IS NOT NULL
      ORDER BY file_updated_at DESC, search_revision DESC NULLS LAST, id LIMIT 1
    ), rejection AS (
      SELECT started_at, id FROM runs WHERE status = 'failed' AND file_updated_at IS NOT NULL
      ORDER BY started_at DESC, id DESC LIMIT 1
    ), history AS (
      SELECT max(started_at) AS attempted, max(published_at) AS published FROM runs
    )
    SELECT to_json(attempted) AS "attemptedAt", to_json(saved.finished_at) AS "savedAt",
      to_json(arrival.arrived_at) AS "receivedAt", to_json(published) AS "publishedAt",
      saved.search_revision::text AS revision, to_json(day) AS due,
      day >= ${firstDay}::date AND (arrival.arrived_at IS NULL OR
        (arrival.arrived_at AT TIME ZONE 'America/Chicago')::date < day) AS missed,
      CASE
        WHEN rejection.id IS NULL THEN false
        WHEN saved.id IS NULL THEN true
        WHEN saved.search_revision IS NULL THEN rejection.started_at > saved.finished_at
        ELSE (rejection.started_at, rejection.id) > (saved.started_at, saved.id)
      END AS rejected,
      arrival.arrived_at IS NOT NULL AND (saved.published_at IS NULL OR
        arrival.arrived_at IS DISTINCT FROM saved.file_updated_at) AS unconfirmed,
      coalesce(arrival.arrived_at = saved.file_updated_at
        AND saved.search_revision IS NOT NULL AND saved.published_at IS NULL, false) AS pending
    FROM deadline CROSS JOIN history
    LEFT JOIN saved ON true
    LEFT JOIN rejection ON true
    LEFT JOIN shop ON shop.slug = ${slug}
    LEFT JOIN stock_arrival AS arrival ON arrival.shop_id = shop.id
      AND arrival.source = ${STOCK_FILE_SOURCE}
      AND arrival.arrived_at <= ${now.toISOString()}::timestamptz`,
  );
  return deliveryRecord.parse(row);
}

// What the shop's import says about a revision that search has not confirmed.
function refresh(service: ImportService, savedAt: Date | null, now: Date) {
  if (service === "failed") return "failed-refresh";
  const recent = savedAt !== null && now.getTime() - savedAt.getTime() < CHECK_INTERVAL_MS;
  return service === "running" && recent ? "publishing" : "unconfirmed";
}

async function observeDelivery(db: Db, source: string, window: StockCheck, now: Date) {
  const read = () => delivery(db, source, window, now);
  let found = await read();
  let service: ImportService = "unavailable";
  for (let attempt = 0; found.pending && !found.missed && !found.rejected; attempt++) {
    if (attempt === 2) throw new Error("Stock changed during both service checks");
    service = await window.service(`lcb-import-${window.slug}.service`);
    if (service === "running") break;

    // A oneshot can finish or a new delivery can replace this one while systemd replies.
    const revision = found.revision;
    found = await read();
    if (found.revision === revision) break;
  }
  const { rejected, missed, unconfirmed, pending, ...times } = found;
  const unpublished = pending ? refresh(service, times.savedAt, now) : "unconfirmed";
  const issue = rejected ? "failed-save" : missed ? "missed" : unconfirmed ? unpublished : null;
  return { source, checkedAt: now, ...times, issue };
}

export async function checkStock(db: Db, window: StockCheck) {
  const source = stockImportSource(window.slug);
  const file = join(window.directory, window.slug + ".jsonl");
  const recordStatus = async (tx: Db) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('stock_check:' || ${source}, 0))`,
    );
    const now = window.now ?? new Date();
    const status = await observeDelivery(tx, source, window, now);
    const { issue } = status;
    const history = existsSync(file) ? readFileSync(file, "utf8") : "";
    const last = history.trimEnd().split("\n").at(-1);
    const previous = last ? eventRecord.parse(JSON.parse(last)) : null;
    if (previous && previous.checkedAt > now) return status;
    // A publication still in progress neither opens nor closes an incident.
    if (issue !== "publishing" && (previous?.event === "alert") !== Boolean(issue)) {
      const record = JSON.stringify({ event: issue ? "alert" : "recovery", ...status });
      writeFileSync(file + ".next", history + record + "\n", { mode: 0o600, flush: true });
      renameSync(file + ".next", file);
    }
    return status;
  };
  return db.transaction(recordStatus, { isolationLevel: "read committed" });
}

// A oneshot unit shows activating while it runs. A missing unit shows inactive.
export function systemdImportService(unit: string): ImportService {
  const shown = spawnSync(
    "/usr/bin/systemctl",
    ["show", "--property=ActiveState", "--value", unit],
    {
      encoding: "utf8",
      timeout: 2_000,
    },
  );
  const active = shown.status === 0 ? shown.stdout.trim() : "";
  return active === "activating" ? "running" : active === "failed" ? "failed" : "unavailable";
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
      checkStock(db, { slug, firstDay, directory, service: systemdImportService }),
    );
    console.log(JSON.stringify(status));
  } catch {
    console.error("Stock check failed. Check the box, arguments, database and capture file.");
    process.exitCode = 1;
  }
}
