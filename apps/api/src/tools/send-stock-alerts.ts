import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { replaceFile, STOCK_ALERT_DIRECTORY, stockAlertRecord } from "@/lib/stock-alert-file";

// Sends what check-stock.ts recorded to the alert receiver. A timer runs it every minute, apart
// from the check, so a bad receiver can neither fail nor delay a check. The receiver's address is a
// secret: nothing here may print it, or an error's message, which can quote it.

type StockAlert = z.infer<typeof stockAlertRecord> & { id: string; time: number };

interface Sender {
  directory: string;
  url: string | undefined;
  now: Date;
  send: typeof fetch;
}

const ANSWER_LIMIT_MS = 10_000;
const MAX_CONCURRENT_SENDS = 8;
const SMALL_HASH_LIMIT = 16_384;
const SAMPLE_BYTES = 4_096;
const RECENT_MTIME_MS = 100;

const progressRecord = z.object({
  // The ID of every record the receiver accepted.
  sent: z.array(z.string()).optional(),
  // The checkedAt of the last one. An older version kept only this, and still reads it if the
  // server goes back to that version.
  sentThrough: z.coerce.date().nullable(),
  triedAt: z.coerce.date().nullable(),
  failures: z.int(),
});
type Progress = z.infer<typeof progressRecord>;

interface StoredOpenedAlert {
  id: string;
  event: "alert";
  source: string;
  checkedAt: string;
  due: string;
  issue: string | null;
  time: number;
}

interface Cursor {
  v: 1;
  offset: number;
  endedWithNewline: boolean;
  historyIno: string;
  historyMtimeNs: string;
  historyCtimeNs: string;
  prefixHash: string;
  progressIno: string;
  progressSize: number;
  progressMtimeNs: string;
  progressCtimeNs: string;
  progressHash: string;
  opened: StoredOpenedAlert | null;
  maxTime: number | null;
}

function parseProgress(raw: unknown): Progress {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const sentValid =
      obj.sent === undefined ||
      (Array.isArray(obj.sent) && obj.sent.every((item) => typeof item === "string"));
    if (sentValid && Number.isSafeInteger(obj.failures)) {
      const sentThrough =
        obj.sentThrough === null
          ? null
          : typeof obj.sentThrough === "string" || typeof obj.sentThrough === "number"
            ? new Date(obj.sentThrough)
            : undefined;
      const triedAt =
        obj.triedAt === null
          ? null
          : typeof obj.triedAt === "string" || typeof obj.triedAt === "number"
            ? new Date(obj.triedAt)
            : undefined;
      if (
        sentThrough !== undefined &&
        (sentThrough === null || !Number.isNaN(sentThrough.getTime())) &&
        triedAt !== undefined &&
        (triedAt === null || !Number.isNaN(triedAt.getTime()))
      ) {
        return {
          sent: obj.sent as string[] | undefined,
          sentThrough,
          triedAt,
          failures: obj.failures as number,
        };
      }
    }
  }
  return progressRecord.parse(raw);
}

function safeStat(path: string): BigIntStats | null {
  try {
    return statSync(path, { bigint: true });
  } catch {
    return null;
  }
}

function isRecentMtime(mtimeNs: bigint): boolean {
  return Date.now() - Number(mtimeNs / 1_000_000n) < RECENT_MTIME_MS;
}

function sampleOffsets(length: number): number[] {
  const maxStart = length - SAMPLE_BYTES;
  return [
    0,
    Math.floor(maxStart / 4),
    Math.floor(maxStart / 2),
    Math.floor((maxStart * 3) / 4),
    maxStart,
  ];
}

function fingerprintBuffer(buf: Buffer, length: number): string {
  if (length === 0) return "empty";
  const hash = createHash("sha256");
  if (length <= SMALL_HASH_LIMIT) {
    hash.update(buf.subarray(0, length));
  } else {
    for (const start of sampleOffsets(length)) {
      hash.update(buf.subarray(start, start + SAMPLE_BYTES));
    }
    hash.update(String(length));
  }
  return hash.digest("hex");
}

function fingerprintFile(path: string, length: number): string {
  if (length === 0) return "empty";
  const fd = openSync(path, "r");
  try {
    const hash = createHash("sha256");
    if (length <= SMALL_HASH_LIMIT) {
      const buf = Buffer.allocUnsafe(length);
      let read = 0;
      while (read < length) {
        const n = readSync(fd, buf, read, length - read, read);
        if (n === 0) break;
        read += n;
      }
      hash.update(buf.subarray(0, read));
    } else {
      const buf = Buffer.allocUnsafe(SAMPLE_BYTES);
      for (const start of sampleOffsets(length)) {
        let read = 0;
        while (read < SAMPLE_BYTES) {
          const n = readSync(fd, buf, read, SAMPLE_BYTES - read, start + read);
          if (n === 0) break;
          read += n;
        }
        hash.update(buf.subarray(0, read));
      }
      hash.update(String(length));
    }
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

function readTail(path: string, start: number, end: number): Buffer {
  const length = end - start;
  const buf = Buffer.allocUnsafe(length);
  const fd = openSync(path, "r");
  try {
    let read = 0;
    while (read < length) {
      const n = readSync(fd, buf, read, length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    return read === length ? buf : buf.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

function loadCursor(path: string): Cursor | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Cursor> | null;
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.offset !== "number" ||
      !Number.isSafeInteger(parsed.offset) ||
      parsed.offset < 0 ||
      typeof parsed.endedWithNewline !== "boolean" ||
      typeof parsed.historyIno !== "string" ||
      typeof parsed.historyMtimeNs !== "string" ||
      typeof parsed.historyCtimeNs !== "string" ||
      typeof parsed.prefixHash !== "string" ||
      typeof parsed.progressIno !== "string" ||
      typeof parsed.progressSize !== "number" ||
      typeof parsed.progressMtimeNs !== "string" ||
      typeof parsed.progressCtimeNs !== "string" ||
      typeof parsed.progressHash !== "string" ||
      (parsed.maxTime !== null && typeof parsed.maxTime !== "number")
    ) {
      return null;
    }
    if (parsed.opened !== null) {
      const o = parsed.opened;
      if (
        !o ||
        o.event !== "alert" ||
        typeof o.id !== "string" ||
        typeof o.source !== "string" ||
        typeof o.checkedAt !== "string" ||
        typeof o.due !== "string" ||
        (o.issue !== null && typeof o.issue !== "string") ||
        typeof o.time !== "number"
      ) {
        return null;
      }
    }
    return parsed as Cursor;
  } catch {
    return null;
  }
}

function toStoredOpened(opened: StockAlert | undefined): StoredOpenedAlert | null {
  if (!opened || opened.event !== "alert") return null;
  return {
    id: opened.id,
    event: "alert",
    source: opened.source,
    checkedAt: opened.checkedAt.toISOString(),
    due: opened.due,
    issue: opened.issue,
    time: opened.time,
  };
}

function fromStoredOpened(stored: StoredOpenedAlert | null): StockAlert | undefined {
  if (!stored) return undefined;
  return {
    id: stored.id,
    event: "alert",
    source: stored.source,
    checkedAt: new Date(stored.checkedAt),
    due: stored.due,
    issue: stored.issue,
    time: stored.time,
  };
}

function saveCursorBestEffort(
  cursorFile: string,
  historyFile: string,
  progressFile: string,
  hStat: BigIntStats,
  pStat: BigIntStats,
  state: {
    offset: number;
    endedWithNewline: boolean;
    opened: StockAlert | undefined;
    maxTime: number | null;
    historyBuf?: Buffer;
  },
): void {
  try {
    const prefixHash = state.historyBuf
      ? fingerprintBuffer(state.historyBuf, state.offset)
      : fingerprintFile(historyFile, state.offset);
    const progressHash = fingerprintFile(progressFile, Number(pStat.size));
    const cursor: Cursor = {
      v: 1,
      offset: state.offset,
      endedWithNewline: state.endedWithNewline,
      historyIno: hStat.ino.toString(),
      historyMtimeNs: hStat.mtimeNs.toString(),
      historyCtimeNs: hStat.ctimeNs.toString(),
      prefixHash,
      progressIno: pStat.ino.toString(),
      progressSize: Number(pStat.size),
      progressMtimeNs: pStat.mtimeNs.toString(),
      progressCtimeNs: pStat.ctimeNs.toString(),
      progressHash,
      opened: toStoredOpened(state.opened),
      maxTime: state.maxTime,
    };
    writeFileSync(cursorFile, JSON.stringify(cursor), { mode: 0o600 });
  } catch {
    // Advisory cache only; progressFile holds the authoritative state.
  }
}

// What leaves the server, in the fields Grafana documents for a formatted webhook. A recovery
// carries its alert's alert_uid, which is how Grafana finds the alert group to resolve.
function receiverBody(slug: string, opened: StockAlert, record: StockAlert) {
  const since = opened.checkedAt.toISOString();
  const problem =
    opened.issue === "missed"
      ? "Missed stock delivery"
      : `Stock delivery problem (${opened.issue})`;
  const title = `${problem}: ${slug}, due ${opened.due}`;
  const alert_uid = `${opened.source}:${opened.id}`;
  return record.event === "alert"
    ? { alert_uid, title, state: "alerting", message: `Open since ${since}.` }
    : {
        alert_uid,
        title: `Cleared: ${title}`,
        state: "ok",
        message: `Open from ${since} to ${record.checkedAt.toISOString()}.`,
      };
}

interface PositionedLine {
  text: string;
  start: number;
  end: number;
  endedWithNewline: boolean;
}

function* bufferLines(buf: Buffer): Generator<PositionedLine> {
  let start = 0;
  const len = buf.length;
  while (start < len) {
    const nl = buf.indexOf(0x0a, start);
    const lineEnd = nl === -1 ? len : nl;
    const next = nl === -1 ? len : nl + 1;
    yield {
      text: buf.toString("utf8", start, lineEnd),
      start,
      end: next,
      endedWithNewline: nl !== -1,
    };
    start = next;
  }
}

// Oldest first. Reads a line only when asked for it, so a broken one holds back no earlier record.
function* readRecords(history: Buffer) {
  const times = new Set<number>();
  for (const { text, start, end, endedWithNewline } of bufferLines(history)) {
    if (!text.trim()) continue;
    const record = stockAlertRecord.parse(JSON.parse(text));
    // An older version knew a record by its time. One that shares an earlier record's time counts as
    // a millisecond later.
    let time = record.checkedAt.getTime();
    while (times.has(time)) time++;
    times.add(time);
    const id = record.id ?? new Date(time).toISOString();
    yield { ...record, id, time, older: record.id === undefined, start, end, endedWithNewline };
  }
}

function sentRecords(history: Buffer, { sent, sentThrough }: Progress) {
  if (sent || !sentThrough) return sent ?? [];
  // An older version sent the records in order, up to the one with this time. It can have sent ones
  // with an ID too, if the server went back to it for a while. If that last one is gone from the
  // file, its own records up to that time count as sent.
  const passed: string[] = [];
  let through = 0;
  let later = false;
  for (const { id, older, time } of readRecords(history)) {
    passed.push(id);
    if (time === sentThrough.getTime()) return passed;
    later ||= older && time > sentThrough.getTime();
    if (older && !later) through = passed.length;
  }
  return passed.slice(0, through);
}

interface ScanResult {
  notice?: { opened: StockAlert; record: StockAlert };
  safeOffset: number;
  safeEndedWithNewline: boolean;
  safeOpened: StockAlert | undefined;
  safeMaxTime: number | null;
  afterOffset: number;
  afterEndedWithNewline: boolean;
  afterOpened: StockAlert | undefined;
  afterMaxTime: number | null;
}

// The first record the receiver hasn't accepted. Neither times nor places say which that is: the
// clock can be set back, and a person can delete the file or a part of it. A recovery left without
// an alert before it has nothing to close.
function nextNotice(history: Buffer, sent: string[]): ScanResult {
  const accepted = new Set(sent);
  let opened: StockAlert | undefined;
  let maxTime: number | null = null;
  for (const entry of readRecords(history)) {
    const prevOpened = opened;
    const prevMaxTime = maxTime;
    if (entry.event === "alert") opened = entry;
    maxTime = maxTime === null ? entry.time : Math.max(maxTime, entry.time);
    if (opened && !accepted.has(entry.id)) {
      return {
        notice: { opened, record: entry },
        safeOffset: entry.start,
        safeEndedWithNewline: entry.start === 0 ? true : history[entry.start - 1] === 0x0a,
        safeOpened: prevOpened,
        safeMaxTime: prevMaxTime,
        afterOffset: entry.end,
        afterEndedWithNewline: entry.endedWithNewline,
        afterOpened: opened,
        afterMaxTime: maxTime,
      };
    }
  }
  const eofNewline = history.length === 0 ? true : history[history.length - 1] === 0x0a;
  return {
    safeOffset: history.length,
    safeEndedWithNewline: eofNewline,
    safeOpened: opened,
    safeMaxTime: maxTime,
    afterOffset: history.length,
    afterEndedWithNewline: eofNewline,
    afterOpened: opened,
    afterMaxTime: maxTime,
  };
}

// Tries again after 1, 2 and 4 minutes, then every 5. Half a minute less leaves room for a timer
// that fires a little early.
function waitAfter(failures: number) {
  return Math.min(5, 2 ** Math.max(0, failures - 1)) * 60_000 - 30_000;
}

// Returns why the receiver did not accept the notice, or undefined if it did.
async function post(url: string, body: object, send: typeof fetch) {
  try {
    const response = await send(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      // Following one would give the notice to another address, or drop it and still answer 200.
      redirect: "manual",
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    await response.body?.cancel();
    return response.ok ? undefined : `HTTP ${response.status}`;
  } catch (error) {
    if (!(error instanceof Error)) return "request failed";
    if (error.name === "TimeoutError") return `no answer in ${ANSWER_LIMIT_MS / 1000} seconds`;
    const code = error.cause instanceof Error && "code" in error.cause ? error.cause.code : null;
    return typeof code === "string" ? code : "request failed";
  }
}

function progressMatchesCursor(cursor: Cursor, progressFile: string, pStat: BigIntStats): boolean {
  const size = Number(pStat.size);
  if (
    cursor.progressIno !== pStat.ino.toString() ||
    cursor.progressSize !== size ||
    cursor.progressMtimeNs !== pStat.mtimeNs.toString() ||
    cursor.progressCtimeNs !== pStat.ctimeNs.toString()
  ) {
    return false;
  }
  if (size <= SMALL_HASH_LIMIT || isRecentMtime(pStat.mtimeNs)) {
    return fingerprintFile(progressFile, size) === cursor.progressHash;
  }
  return true;
}

async function deliverAndSave(
  slug: string,
  url: string,
  { now, send }: Sender,
  progressFile: string,
  cursorFile: string,
  historyFile: string,
  hStat: BigIntStats,
  progress: Progress,
  accepted: string[],
  scan: ScanResult,
  historyBuf?: Buffer,
): Promise<void> {
  const { notice } = scan;
  if (!notice) return;
  // A negative time means the clock was set back.
  const sinceTry = progress.triedAt ? now.getTime() - progress.triedAt.getTime() : Infinity;
  if (sinceTry >= 0 && sinceTry < waitAfter(progress.failures)) return;

  const { opened, record } = notice;
  const problem = await post(url, receiverBody(slug, opened, record), send);
  const failures = problem ? progress.failures + 1 : 0;
  const sent = problem ? accepted : [...accepted, record.id];
  const sentThrough = problem ? progress.sentThrough : new Date(record.time);
  replaceFile(progressFile, JSON.stringify({ sent, sentThrough, triedAt: now, failures }) + "\n");
  const newPStat = safeStat(progressFile);
  if (newPStat) {
    saveCursorBestEffort(cursorFile, historyFile, progressFile, hStat, newPStat, {
      offset: problem ? scan.safeOffset : scan.afterOffset,
      endedWithNewline: problem ? scan.safeEndedWithNewline : scan.afterEndedWithNewline,
      opened: problem ? scan.safeOpened : scan.afterOpened,
      maxTime: problem ? scan.safeMaxTime : scan.afterMaxTime,
      historyBuf,
    });
  }
  const name = `Stock ${record.event} for ${slug}, recorded ${record.checkedAt.toISOString()}`;
  if (problem) console.error(`${name}: not delivered, ${problem}. Failed tries: ${failures}.`);
  else console.log(`${name}: delivered.`);
}

// Sends at most one notice, so an alert reaches the receiver well before its recovery. Grafana
// answers before it processes a notice, and two sent together could be processed in either order.
async function sendNext(slug: string, url: string, sender: Sender) {
  const { directory } = sender;
  const historyFile = join(directory, slug + ".jsonl");
  const progressFile = join(directory, slug + ".sent.json");
  const cursorFile = join(directory, slug + ".cursor.json");

  const hStat = statSync(historyFile, { bigint: true });
  const historySize = Number(hStat.size);
  if (historySize === 0) return;

  const pStat = safeStat(progressFile);
  const cursor = pStat ? loadCursor(cursorFile) : null;
  if (
    cursor &&
    pStat &&
    historySize >= cursor.offset &&
    progressMatchesCursor(cursor, progressFile, pStat)
  ) {
    if (historySize === cursor.offset) {
      const sameStat =
        cursor.historyIno === hStat.ino.toString() &&
        cursor.historyMtimeNs === hStat.mtimeNs.toString() &&
        cursor.historyCtimeNs === hStat.ctimeNs.toString();
      if (sameStat && historySize > SMALL_HASH_LIMIT && !isRecentMtime(hStat.mtimeNs)) {
        return;
      }
      if (fingerprintFile(historyFile, cursor.offset) === cursor.prefixHash) {
        return;
      }
    } else if (
      cursor.endedWithNewline &&
      fingerprintFile(historyFile, cursor.offset) === cursor.prefixHash
    ) {
      // Prefix [0, cursor.offset) verified identical; scan only newly appended bytes.
      const tail = readTail(historyFile, cursor.offset, historySize);
      let opened = fromStoredOpened(cursor.opened);
      let maxTime = cursor.maxTime;
      let progress: Progress | undefined;
      let acceptedSet: Set<string> | undefined;
      let fallbackToFull = false;
      for (const { text, start, end, endedWithNewline } of bufferLines(tail)) {
        if (!text.trim()) continue;
        const parsed = stockAlertRecord.parse(JSON.parse(text));
        const time = parsed.checkedAt.getTime();
        if (parsed.id === undefined || (maxTime !== null && time <= maxTime)) {
          fallbackToFull = true;
          break;
        }
        const entry: StockAlert = { ...parsed, id: parsed.id, time };
        const prevOpened = opened;
        const prevMaxTime = maxTime;
        if (entry.event === "alert") opened = entry;
        maxTime = time;
        if (!progress) {
          progress = parseProgress(JSON.parse(readFileSync(progressFile, "utf8")));
          if (!progress.sent) {
            fallbackToFull = true;
            break;
          }
          acceptedSet = new Set(progress.sent);
        }
        if (opened && !acceptedSet!.has(entry.id)) {
          const absStart = cursor.offset + start;
          const absEnd = cursor.offset + end;
          const scan: ScanResult = {
            notice: { opened, record: entry },
            safeOffset: absStart,
            safeEndedWithNewline: start === 0 ? true : tail[start - 1] === 0x0a,
            safeOpened: prevOpened,
            safeMaxTime: prevMaxTime,
            afterOffset: absEnd,
            afterEndedWithNewline: endedWithNewline,
            afterOpened: opened,
            afterMaxTime: maxTime,
          };
          await deliverAndSave(
            slug,
            url,
            sender,
            progressFile,
            cursorFile,
            historyFile,
            hStat,
            progress,
            progress.sent!,
            scan,
          );
          return;
        }
      }
      if (!fallbackToFull) {
        saveCursorBestEffort(cursorFile, historyFile, progressFile, hStat, pStat, {
          offset: historySize,
          endedWithNewline: tail.length === 0 ? true : tail[tail.length - 1] === 0x0a,
          opened,
          maxTime,
        });
        return;
      }
    }
  }

  const progress: Progress = pStat
    ? parseProgress(JSON.parse(readFileSync(progressFile, "utf8")))
    : { sentThrough: null, triedAt: null, failures: 0 };
  const history = readFileSync(historyFile);
  const accepted = sentRecords(history, progress);
  const scan = nextNotice(history, accepted);
  if (!scan.notice) {
    if (pStat && progress.sent !== undefined) {
      saveCursorBestEffort(cursorFile, historyFile, progressFile, hStat, pStat, {
        offset: scan.safeOffset,
        endedWithNewline: scan.safeEndedWithNewline,
        opened: scan.safeOpened,
        maxTime: scan.safeMaxTime,
        historyBuf: history,
      });
    }
    return;
  }
  await deliverAndSave(
    slug,
    url,
    sender,
    progressFile,
    cursorFile,
    historyFile,
    hStat,
    progress,
    accepted,
    scan,
    history,
  );
}

// Returns false if someone must fix the address or a file. A receiver that fails is retried.
export async function sendStockAlerts(sender: Sender): Promise<boolean> {
  const { directory, url } = sender;
  const toldUnset = join(directory, "no-receiver");
  if (!url) {
    if (existsSync(toldUnset)) return true;
    console.log("LCB_ALERT_URL is not set. Stock alerts are staying on this server.");
    writeFileSync(toldUnset, "");
    return true;
  }
  rmSync(toldUnset, { force: true });

  const address = URL.parse(url);
  const secure =
    address?.protocol === "https:" ||
    (address?.protocol === "http:" && address.hostname === "127.0.0.1");
  // fetch refuses an address with a username or password before it connects.
  if (!secure || address.username || address.password) {
    const problem = secure ? "has a username or password" : "is not an https address";
    console.error(`LCB_ALERT_URL ${problem}. Stock alerts are waiting on this server.`);
    return false;
  }

  const slugs = readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => name.slice(0, -".jsonl".length));
  let next = 0;
  let allReadable = true;
  const workers = Array.from({ length: Math.min(MAX_CONCURRENT_SENDS, slugs.length) }, async () => {
    while (next < slugs.length) {
      const slug = slugs[next++]!;
      try {
        await sendNext(slug, url, sender);
      } catch {
        console.error(`Can't read or save stock alerts for ${slug}. Check its files and the disk.`);
        allReadable = false;
      }
    }
  });
  await Promise.all(workers);
  return allReadable;
}

if (import.meta.main) {
  try {
    const url = process.env.LCB_ALERT_URL;
    const directory = STOCK_ALERT_DIRECTORY;
    if (!(await sendStockAlerts({ directory, url, now: new Date(), send: fetch })))
      process.exitCode = 1;
  } catch {
    console.error(`Can't send stock alerts. Check ${STOCK_ALERT_DIRECTORY}.`);
    process.exitCode = 1;
  }
}
