import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

// Holds one <slug>.jsonl of alerts and recoveries per shop. systemd creates it (deploy/live).
export const STOCK_ALERT_DIRECTORY = "/var/lib/lcb-stock";

const stockAlertRecord = z
  .object({
    // Random, because a time can come twice when the clock is set back. An older version wrote none.
    id: z.string().optional(),
    event: z.enum(["alert", "recovery"]),
    source: z.string(),
    checkedAt: z.coerce.date(),
    due: z.iso.date(),
    issue: z.string().nullable(),
    // The ID of the one alert that a recovery closes. An older version wrote none.
    closes: z.string().min(1).optional(),
  })
  .refine(({ event, closes }) => event === "recovery" || closes === undefined);

export type StockAlert = z.infer<typeof stockAlertRecord> & {
  id: string;
  time: number;
  older: boolean;
};

// Oldest first. Reads a line only when asked for it, so a broken one holds back no earlier record.
export function* readStockAlerts(history: string): Generator<StockAlert> {
  const times = new Set<number>();
  for (const line of history.split("\n")) {
    if (!line.trim()) continue;
    const record = stockAlertRecord.parse(JSON.parse(line));
    // An older version knew a record by its time. One that shares an earlier record's time counts as
    // a millisecond later.
    let time = record.checkedAt.getTime();
    while (times.has(time)) time++;
    times.add(time);
    const id = record.id ?? new Date(time).toISOString();
    yield { ...record, id, time, older: record.id === undefined };
  }
}

// Each record with the alert it opens or closes. A person can delete that alert, which leaves its
// recovery with none: closing another in its place would hide a delivery that is still missing.
export function* pairStockAlerts(history: string) {
  const open = new Map<string, StockAlert>();
  const key = (source: string, id: string) => JSON.stringify([source, id]);
  let latest: StockAlert | undefined;
  for (const record of readStockAlerts(history)) {
    let opened: StockAlert | undefined = record;
    if (record.event === "alert") {
      latest = record;
      open.set(key(record.source, record.id), record);
    } else {
      // An older version had one alert open at a time, so its recoveries close the latest.
      opened = record.closes === undefined ? latest : open.get(key(record.source, record.closes));
      if (opened) open.delete(key(opened.source, opened.id));
    }
    yield { record, opened };
  }
}

// Survives a power cut: the old file or the new one, and never the old one again once this returns.
export function replaceFile(path: string, text: string) {
  writeFileSync(path + ".next", text, { mode: 0o600, flush: true });
  renameSync(path + ".next", path);
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
