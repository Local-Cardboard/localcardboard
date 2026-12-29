import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

// Holds one <slug>.jsonl of alerts and recoveries per shop. systemd creates it (deploy/live).
export const STOCK_ALERT_DIRECTORY = "/var/lib/lcb-stock";

export const stockAlertRecord = z.object({
  // Random, because a time can come twice when the clock is set back. An older version wrote none.
  id: z.string().optional(),
  event: z.enum(["alert", "recovery"]),
  source: z.string(),
  checkedAt: z.coerce.date(),
  due: z.iso.date(),
  issue: z.string().nullable(),
});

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
