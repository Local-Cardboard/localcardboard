import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { connectForImport } from "@/db/import-client";
import { rows, type Db } from "@/db/query";
import { errorMessage } from "@/lib/error-message";
import { shopSlug } from "@/lib/shop-file";
import {
  replaceFile,
  resolveStockHistory,
  STOCK_ALERT_DIRECTORY,
  stockAlertProgress,
} from "@/lib/stock-alert-file";
import { STOCK_FILE_SOURCE, stockImportSource } from "@/lib/stock-import";

type ImportService = "running" | "failed" | "unavailable";

interface StockCheck {
  slug: string;
  firstDay: string;
  now?: Date;
  directory: string;
  service: (unit: string, ...fallbacks: string[]) => ImportService | Promise<ImportService>;
}

// How often lcb-stock-check@.timer checks a shop. A check that takes longer is stopped.
const CHECK_INTERVAL_MS = 5 * 60_000;
const PUBLICATION_GRACE_MS = 5 * 60_000;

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
  // A delivery saved while this check runs can be a little later than now. One dated further ahead
  // was loaded on a wrong clock. It keeps every real delivery out until that date, so it counts as
  // none.
  const ahead = new Date(now.getTime() + CHECK_INTERVAL_MS);
  const [row] = await rows(
    db,
    sql`
    WITH deadline AS (
      SELECT ((${now.toISOString()}::timestamptz AT TIME ZONE 'America/Chicago')
        - interval '6 hours')::date AS day
    ), saved AS (
      SELECT id, finished_at, file_updated_at, search_revision, published_at
      FROM import_run
      WHERE source = ${source} AND status = 'succeeded' AND file_updated_at IS NOT NULL
      ORDER BY file_updated_at DESC, search_revision DESC NULLS LAST, id LIMIT 1
    )
    SELECT
      to_json((SELECT started_at FROM import_run
        WHERE source = ${source} ORDER BY started_at DESC LIMIT 1)) AS "attemptedAt",
      to_json(saved.finished_at) AS "savedAt",
      to_json(arrival.arrived_at) AS "receivedAt",
      to_json((SELECT published_at FROM import_run
        WHERE source = ${source} AND published_at IS NOT NULL
        ORDER BY published_at DESC LIMIT 1)) AS "publishedAt",
      saved.search_revision::text AS revision, to_json(day) AS due,
      day >= ${firstDay}::date AND (arrival.arrived_at IS NULL OR
        (arrival.arrived_at AT TIME ZONE 'America/Chicago')::date < day) AS missed,
      -- A failure logged before the save is older, even if a wrong clock dated it later. A file no
      -- newer than the saved one has nothing to deliver, so its failed rerun rejects nothing.
      -- Healthy reruns of it are logged unchanged and couldn't clear the alert.
      CASE WHEN saved.id IS NULL THEN
        EXISTS (SELECT 1 FROM import_run AS r
          WHERE r.source = ${source} AND r.status = 'failed' AND r.file_updated_at IS NOT NULL)
      ELSE
        EXISTS (SELECT 1 FROM import_run AS r
          WHERE r.source = ${source} AND r.status = 'failed' AND r.file_updated_at IS NOT NULL
            AND r.id > saved.id AND r.file_updated_at > saved.file_updated_at)
      END AS rejected,
      arrival.arrived_at IS NOT NULL AND (saved.published_at IS NULL OR
        arrival.arrived_at IS DISTINCT FROM saved.file_updated_at) AS unconfirmed,
      coalesce(arrival.arrived_at = saved.file_updated_at
        AND saved.search_revision IS NOT NULL AND saved.published_at IS NULL, false) AS pending
    FROM deadline
    LEFT JOIN saved ON true
    LEFT JOIN shop ON shop.slug = ${slug}
    LEFT JOIN stock_arrival AS arrival ON arrival.shop_id = shop.id
      AND arrival.source = ${STOCK_FILE_SOURCE}
      AND arrival.arrived_at < ${ahead.toISOString()}::timestamptz`,
  );
  return deliveryRecord.parse(row);
}

function pendingPublicationIssue(service: ImportService, savedAt: Date | null, now: Date) {
  if (service === "failed") return "failed-refresh";
  const recent = savedAt !== null && now.getTime() - savedAt.getTime() < PUBLICATION_GRACE_MS;
  return service === "running" && recent ? "publishing" : "unconfirmed";
}

async function readDeliveryWithService(db: Db, source: string, window: StockCheck, now: Date) {
  const read = () => delivery(db, source, window, now);
  let found = await read();
  let service: ImportService = "unavailable";
  for (let attempt = 0; found.pending && !found.missed && !found.rejected; attempt++) {
    if (attempt === 2) throw new Error("Stock changed during both service checks");
    service = await window.service(
      `lcb-import@${window.slug}.service`,
      `lcb-import-${window.slug}.service`,
    );
    if (service === "running") break;

    const revision = found.revision;
    found = await read();
    if (found.revision === revision) break;
  }
  return { found, service };
}

// What the sender saved, which can tell records of an older version apart. A check only looks: if it
// can't be read, the sender says so, and this server still records what it finds.
function readProgress(path: string) {
  if (!existsSync(path)) return undefined;
  try {
    return stockAlertProgress.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return "unreadable";
  }
}

export async function checkStock(db: Db, window: StockCheck) {
  const source = stockImportSource(window.slug);
  const file = join(window.directory, window.slug + ".jsonl");
  const recordStatus = async (tx: Db) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('stock_check:' || ${source}, 0))`,
    );
    const now = window.now ?? new Date();
    const { found, service } = await readDeliveryWithService(tx, source, window, now);
    const { rejected, missed, unconfirmed, pending, ...times } = found;
    const unpublished = pending
      ? pendingPublicationIssue(service, times.savedAt, now)
      : "unconfirmed";
    const issue = rejected ? "failed-save" : missed ? "missed" : unconfirmed ? unpublished : null;
    const status = { source, checkedAt: now, ...times, issue };

    const history = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
    const { closesNext, strays, lastCheckedAt, failure, basisFor, pairsFor, ...recorded } =
      resolveStockHistory(history, () =>
        readProgress(join(window.directory, window.slug + ".sent.json")),
      );
    const open = recorded.open.filter((alert) => alert.source === source);
    // The lock puts the checks in order, not the clock, which can be set back. A small step waits
    // for the next check, or it could undo the 6 am deadline for a moment. After a larger one, such
    // as a wrong clock put right, waiting for the last record's time would lose every alert until
    // then.
    const setBackMs = lastCheckedAt ? lastCheckedAt.getTime() - now.getTime() : 0;
    const waits = (setBackMs > 0 && setBackMs < CHECK_INTERVAL_MS) || issue === "publishing";
    // Each missed day gets an alert of its own, so acknowledging one day's can't silence the next.
    // That goes by the day and not by the issue, as a rejected file hides that the day is missed.
    // Any other problem gets one alert until it clears, which closes every alert at once.
    const withheld = recorded.withheld.some(
      (alert) => alert.source === source && alert.due === status.due,
    );
    const opens =
      !withheld && (open.length === 0 || (missed && !open.some(({ due }) => due === status.due)));
    const due = issue
      ? opens
        ? [{ id: randomUUID(), event: "alert", ...status, closes: undefined }]
        : []
      : open.map(({ id }) => ({ id: randomUUID(), event: "recovery", ...status, closes: id }));
    let kept = false;
    const saved = (waits ? [] : due).map((record) => {
      const closed = open.find(({ id }) => id === record.closes);
      const legacyBasis = basisFor(!kept, closed);
      kept ||= legacyBasis !== undefined;
      return { closed, record: { ...record, legacyBasis, legacyPairs: pairsFor(closed) } };
    });
    // An earlier version closes the last alert it read, so each one goes right before its recovery.
    let next = closesNext;
    const pair = (closed: (typeof strays)[number], record: object) => {
      const { id, checkedAt, due, issue } = closed;
      const again = { id, event: "alert", source, checkedAt, due, issue, copy: true };
      const pairs = next(closed) ? [record] : [again, record];
      next = () => false;
      return pairs;
    };
    const added = saved.flatMap(({ closed, record }) => (closed ? pair(closed, record) : [record]));
    if (!waits && !issue)
      for (const alert of strays.filter((one) => one.source === source)) {
        const record = { id: randomUUID(), event: "recovery", ...status, closes: alert.id };
        added.push(...pair(alert, { ...record, copy: true }));
      }
    if (added.length > 0) {
      const lines = added.map((record) => JSON.stringify(record) + "\n").join("");
      const separator = history.length && history.at(-1) !== 0x0a ? "\n" : "";
      replaceFile(file, Buffer.concat([history, Buffer.from(separator + lines)]));
    }
    // Someone has to look at the file, though this check's own record is safe in it by now.
    if (failure) throw failure;
    return status;
  };
  return db.transaction(recordStatus, { isolationLevel: "read committed" });
}

// A oneshot unit shows activating while it runs. A missing unit shows inactive.
export function systemdImportService(unit: string, ...fallbacks: string[]): ImportService {
  const shown = spawnSync(
    "/usr/bin/systemctl",
    ["show", "--property=ActiveState", "--value", unit, ...fallbacks],
    {
      encoding: "utf8",
      timeout: 2_000,
    },
  );
  if (shown.status !== 0) return "unavailable";
  for (const line of shown.stdout.split(/\r?\n/)) {
    const active = line.trim();
    if (active === "activating") return "running";
    if (active === "failed") return "failed";
  }
  return "unavailable";
}

if (import.meta.main) {
  try {
    const slug = z.string().regex(shopSlug).parse(process.argv[2]);
    const firstDay = z.iso.date().parse(process.argv[3]);
    const directory = STOCK_ALERT_DIRECTORY;
    const status = await connectForImport().withSession((db) =>
      checkStock(db, { slug, firstDay, directory, service: systemdImportService }),
    );
    console.log(JSON.stringify(status));
  } catch (error) {
    console.error(`Stock check failed: ${errorMessage(error)}`);
    console.error("Check the arguments, database and capture file.");
    process.exitCode = 1;
  }
}
