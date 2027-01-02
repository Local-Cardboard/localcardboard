import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { postWebhook, validateAlertUrl, type WebhookNotice } from "@/lib/alert-webhook";
import {
  replaceFile,
  resolveStockHistory,
  STOCK_ALERT_DIRECTORY,
  stockAlertProgress,
  StockHistoryError,
  unboundReceipts,
  type StockAlert,
  type StockAlertProgress,
  type StockHistory,
} from "@/lib/stock-alert-file";

// Sends what check-stock.ts recorded to the alert receiver. A timer runs it every minute, apart
// from the check, so a bad receiver can neither fail nor delay a check. The receiver's address is a
// secret: nothing here may print it, or an error's message, which can quote it.

interface Sender {
  directory: string;
  url: string | undefined;
  now: Date;
  send: typeof fetch;
}

const ANSWER_LIMIT_MS = 10_000;
const MAX_CONCURRENT_SENDS = 8;

// What leaves the server, in the fields Grafana documents for a formatted webhook. A recovery
// carries its alert's alert_uid, which is how Grafana finds the alert group to resolve.
function receiverBody(slug: string, opened: StockAlert, record: StockAlert): WebhookNotice {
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

function sentRecords({ sequence }: StockHistory, { sent, sentThrough }: StockAlertProgress) {
  if (sent || !sentThrough) return sent ?? [];
  // An older version sent the records in order, up to the one with this time. It can have sent ones
  // with an ID too, if the server went back to it for a while. If that last one is gone from the
  // file, its own records up to that time count as sent.
  const passed: string[] = [];
  let through = 0;
  let later = false;
  for (const known of sequence) {
    // Without it nobody can say how far that version got.
    if (known instanceof StockHistoryError) throw known;
    const { id, older, time } = known;
    passed.push(id);
    if (time === sentThrough.getTime()) return passed;
    later ||= older && time > sentThrough.getTime();
    if (older && !later) through = passed.length;
  }
  return passed.slice(0, through);
}

// The first record the receiver hasn't accepted. Neither times nor places say which that is: the
// clock can be set back, and a person can delete the file or a part of it. A recovery left without
// its alert has nothing to close. An earlier version can have sent a recovery and not its alert, if it
// had another name for that one. Then the alert is over, and nobody has to hear of it. It can also
// have sent an alert past a line that stops this one, so a recovery that surely closes it still goes out.
function nextNotice({ steps }: StockHistory, sent: string[]) {
  const accepted = new Set(sent);
  const over = new Set<string>();
  for (const step of steps)
    if (!(step instanceof StockHistoryError) && step.opened && accepted.has(step.record.id))
      if (step.record.event === "recovery") over.add(step.opened.id);
  let stop: StockHistoryError | undefined;
  for (const step of steps) {
    if (step instanceof StockHistoryError) {
      stop ??= step;
      continue;
    }
    const { record, opened, sure } = step;
    if (!opened || accepted.has(record.id) || (stop && !sure)) continue;
    if (stop && record.event === "alert") continue;
    if (record.event === "alert" ? !over.has(record.id) : accepted.has(opened.id))
      return { opened, record };
  }
  if (stop) throw stop;
  return undefined;
}

// Tries again after 1, 2 and 4 minutes, then every 5. Half a minute less leaves room for a timer
// that fires a little early.
function waitAfter(failures: number) {
  return Math.min(5, 2 ** Math.max(0, failures - 1)) * 60_000 - 30_000;
}

// Sends at most one notice, so an alert reaches the receiver well before its recovery. Grafana
// answers before it processes a notice, and two sent together could be processed in either order.
async function sendNext(slug: string, url: string, { directory, now, send }: Sender) {
  const progressFile = join(directory, slug + ".sent.json");
  const progress: StockAlertProgress = existsSync(progressFile)
    ? stockAlertProgress.parse(JSON.parse(readFileSync(progressFile, "utf8")))
    : { sentThrough: null, triedAt: null, failures: 0 };
  const bytes = readFileSync(join(directory, slug + ".jsonl"));
  const history = resolveStockHistory(bytes, () => progress);
  const accepted = sentRecords(history, progress);
  const notice = nextNotice(history, accepted);
  if (!notice) return;
  // A negative time means the clock was set back.
  const sinceTry = progress.triedAt ? now.getTime() - progress.triedAt.getTime() : Infinity;
  if (sinceTry >= 0 && sinceTry < waitAfter(progress.failures)) return;

  const { opened, record } = notice;
  const problem = await postWebhook(url, receiverBody(slug, opened, record), send, ANSWER_LIMIT_MS);
  const failures = problem ? progress.failures + 1 : 0;
  const sent = problem ? accepted : [...accepted, record.id];
  const sentThrough = problem ? progress.sentThrough : new Date(record.time);
  const legacyBasis = history.basis && { version: 1, rows: history.basis };
  const unboundCount = legacyBasis ? unboundReceipts(progress).length || undefined : undefined;
  const saved = { sent, sentThrough, triedAt: now, failures, legacyBasis, unboundCount };
  replaceFile(progressFile, JSON.stringify(saved) + "\n");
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

  const problem = validateAlertUrl(url);
  if (problem) {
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
      } catch (error) {
        const why = error instanceof StockHistoryError ? `: ${error.message}` : "";
        console.error(
          `Can't read or save stock alerts for ${slug}${why}. Check its files and the disk.`,
        );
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
