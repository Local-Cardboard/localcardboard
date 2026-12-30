import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

// Holds one <slug>.jsonl of alerts and recoveries per shop. systemd creates it (deploy/live).
export const STOCK_ALERT_DIRECTORY = "/var/lib/lcb-stock";

const stockAlertRecord = z
  .object({
    // Random, because a time can come twice when the clock is set back. An older version wrote none.
    id: z.string().min(1).optional(),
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

// Records of one time without an ID are numbered at most this far apart.
const RENUMBERED_MS = 1_000;

// Called for each line that is no record. The reader leaves such a line out if this returns.
type Damaged = (error: unknown) => void;
const stop: Damaged = (error) => {
  throw error;
};

// Oldest first. Reads a line only when asked for it, so a broken one holds back no earlier record.
export function* readStockAlerts(history: string, damaged = stop): Generator<StockAlert> {
  const times = new Set<number>();
  for (const line of history.split("\n")) {
    if (!line.trim()) continue;
    let record;
    try {
      record = stockAlertRecord.parse(JSON.parse(line));
    } catch (error) {
      damaged(error);
      continue;
    }
    // An older version knew a record by its time. One that shares an earlier record's time counts as
    // a millisecond later.
    let time = record.checkedAt.getTime();
    while (times.has(time)) time++;
    times.add(time);
    const id = record.id ?? new Date(time).toISOString();
    yield { ...record, id, time, older: record.id === undefined };
  }
}

// Each record with the alert it opens or closes, if any, and the alerts open after it. A person can
// delete an alert, which leaves its recovery with none: closing another in its place would hide a
// delivery that is still missing.
export function* pairStockAlerts(history: string, damaged = stop) {
  const open = new Map<string, StockAlert>();
  const latest = new Map<string, StockAlert>();
  const key = (source: string, id: string) => JSON.stringify([source, id]);
  for (const record of readStockAlerts(history, damaged)) {
    const { source, closes } = record;
    let opened: StockAlert | undefined = record;
    if (record.event === "alert") {
      latest.set(source, record);
      open.set(key(source, record.id), record);
    } else {
      // An older version had one alert open at a time, so its recoveries close the shop's latest.
      opened =
        closes === undefined
          ? latest.get(source)
          : (open.get(key(source, closes)) ?? renumbered(open, source, closes));
      if (opened) open.delete(key(source, opened.id));
    }
    yield { record, opened, open };
  }
}

// An alert without an ID goes by a number that falls when a person deletes records of its own time
// before it. This finds it by the higher number that a recovery names it by.
function renumbered(open: Map<string, StockAlert>, source: string, closes: string) {
  const named = Date.parse(closes);
  return [...open.values()].findLast(
    (alert) =>
      alert.older &&
      alert.source === source &&
      named > alert.time &&
      named - alert.time < RENUMBERED_MS,
  );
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
