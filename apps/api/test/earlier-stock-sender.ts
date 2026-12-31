import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * One run of the stock alert sender as it was before it read `closes`, whose release a server can go
 * back to. It closes the last alert it read, names a record without an ID by those before it, and
 * keeps the ID of every record that was accepted. The receiver accepts each one.
 */
export function sendAsEarlier(
  directory: string,
  slug: string,
  accept: (state: "alerting" | "ok", id: string) => void,
) {
  const path = join(directory, slug + ".sent.json");
  const progress = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const sent: string[] = progress.sent ?? [];
  const times = new Set<number>();
  let opened: string | undefined;
  for (const line of readFileSync(join(directory, slug + ".jsonl"), "utf8").split("\n")) {
    if (!line) continue;
    const record = JSON.parse(line);
    let time = Date.parse(record.checkedAt);
    while (times.has(time)) time++;
    times.add(time);
    const id: string = record.id ?? new Date(time).toISOString();
    if (record.event === "alert") opened = id;
    if (!opened || sent.includes(id)) continue;
    accept(record.event === "alert" ? "alerting" : "ok", opened);
    const saved = { sent: [...sent, id], sentThrough: new Date(time), triedAt: null, failures: 0 };
    return writeFileSync(path, JSON.stringify(saved) + "\n");
  }
}
