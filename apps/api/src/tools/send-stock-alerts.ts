import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

// Oldest first. Reads a line only when asked for it, so a broken one holds back no earlier record.
function* readRecords(history: string) {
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

function sentRecords(history: string, { sent, sentThrough }: Progress) {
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

// The first record the receiver hasn't accepted. Neither times nor places say which that is: the
// clock can be set back, and a person can delete the file or a part of it. A recovery left without
// an alert before it has nothing to close.
function nextNotice(history: string, sent: string[]) {
  const accepted = new Set(sent);
  let opened: StockAlert | undefined;
  for (const record of readRecords(history)) {
    if (record.event === "alert") opened = record;
    if (opened && !accepted.has(record.id)) return { opened, record };
  }
  return undefined;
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

// Sends at most one notice, so an alert reaches the receiver well before its recovery. Grafana
// answers before it processes a notice, and two sent together could be processed in either order.
async function sendNext(slug: string, url: string, { directory, now, send }: Sender) {
  const progressFile = join(directory, slug + ".sent.json");
  const progress: Progress = existsSync(progressFile)
    ? progressRecord.parse(JSON.parse(readFileSync(progressFile, "utf8")))
    : { sentThrough: null, triedAt: null, failures: 0 };
  const history = readFileSync(join(directory, slug + ".jsonl"), "utf8");
  const accepted = sentRecords(history, progress);
  const notice = nextNotice(history, accepted);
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
  const name = `Stock ${record.event} for ${slug}, recorded ${record.checkedAt.toISOString()}`;
  if (problem) console.error(`${name}: not delivered, ${problem}. Failed tries: ${failures}.`);
  else console.log(`${name}: delivered.`);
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
