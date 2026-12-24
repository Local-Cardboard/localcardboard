import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { replaceFile, STOCK_ALERT_DIRECTORY, stockAlertRecord } from "@/lib/stock-alert-file";

// Sends what check-stock.ts recorded to the alert receiver. A timer runs it every minute, apart
// from the check, so a bad receiver can neither fail nor delay a check. The receiver's address is a
// secret: nothing here may print it, or an error's message, which can quote it.

type StockAlert = z.infer<typeof stockAlertRecord>;

interface Sender {
  directory: string;
  url: string | undefined;
  now: Date;
  send: typeof fetch;
}

const ANSWER_LIMIT_MS = 10_000;

const progressRecord = z.object({
  // The checkedAt of the last record the receiver accepted, or the next free millisecond if an
  // earlier record has that time.
  sentThrough: z.coerce.date().nullable(),
  triedAt: z.coerce.date().nullable(),
  failures: z.int(),
});

// What leaves the server, in the fields Grafana documents for a formatted webhook. A recovery
// carries its alert's alert_uid, which is how Grafana finds the alert group to resolve.
function receiverBody(slug: string, opened: StockAlert, record: StockAlert) {
  const since = opened.checkedAt.toISOString();
  const problem =
    opened.issue === "missed"
      ? "Missed stock delivery"
      : `Stock delivery problem (${opened.issue})`;
  const title = `${problem}: ${slug}, due ${opened.due}`;
  const alert_uid = `${opened.source}:${since}`;
  return record.event === "alert"
    ? { alert_uid, title, state: "alerting", message: `Open since ${since}.` }
    : {
        alert_uid,
        title: `Cleared: ${title}`,
        state: "ok",
        message: `Open from ${since} to ${record.checkedAt.toISOString()}.`,
      };
}

// The record after the last one sent, by its place in the file. Its time can be the earlier one,
// because the clock can be set back. If the last one sent is gone from the file, all are due.
function nextNotice(history: string, sentThrough: Date | null) {
  const times = new Set<number>();
  let opened: StockAlert | undefined;
  let next: { opened: StockAlert; record: StockAlert } | undefined;
  for (const line of history.trimEnd().split("\n")) {
    const record = stockAlertRecord.parse(JSON.parse(line));
    // A record is known by its time, here and in its alert_uid. One that shares an earlier
    // record's time counts as a millisecond later.
    let time = record.checkedAt.getTime();
    while (times.has(time)) time++;
    times.add(time);
    record.checkedAt = new Date(time);
    if (record.event === "alert") opened = record;
    if (!opened) throw new Error("A recovery comes before any alert");
    if (time === sentThrough?.getTime()) next = undefined;
    else next ??= { opened, record };
  }
  return next;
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
  const progress = existsSync(progressFile)
    ? progressRecord.parse(JSON.parse(readFileSync(progressFile, "utf8")))
    : { sentThrough: null, triedAt: null, failures: 0 };
  const notice = nextNotice(
    readFileSync(join(directory, slug + ".jsonl"), "utf8"),
    progress.sentThrough,
  );
  if (!notice) return;
  // A negative time means the clock was set back.
  const sinceTry = progress.triedAt ? now.getTime() - progress.triedAt.getTime() : Infinity;
  if (sinceTry >= 0 && sinceTry < waitAfter(progress.failures)) return;

  const { opened, record } = notice;
  const problem = await post(url, receiverBody(slug, opened, record), send);
  const failures = problem ? progress.failures + 1 : 0;
  const sentThrough = problem ? progress.sentThrough : record.checkedAt;
  replaceFile(progressFile, JSON.stringify({ sentThrough, triedAt: now, failures }) + "\n");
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
  if (
    address?.protocol !== "https:" &&
    !(address?.protocol === "http:" && address.hostname === "127.0.0.1")
  ) {
    console.error(
      "LCB_ALERT_URL is not an https address. Stock alerts are waiting on this server.",
    );
    return false;
  }

  const slugs = readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => name.slice(0, -".jsonl".length));
  const readable = await Promise.all(
    slugs.map(async (slug) => {
      try {
        await sendNext(slug, url, sender);
        return true;
      } catch {
        console.error(`Can't read or save stock alerts for ${slug}. Check its files and the disk.`);
        return false;
      }
    }),
  );
  return !readable.includes(false);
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
