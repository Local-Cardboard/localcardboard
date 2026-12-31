import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { format, inspect } from "node:util";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectForImport } from "@/db/import-client";
import { loadShops } from "@/db/shops";
import { importStockFile } from "@/lib/stock-import";
import { API_ROOT, apiBin } from "@/tools/api-paths";
import { checkStock } from "@/tools/check-stock";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { hasRealPostgres, resetShops } from "./db";
import { withTestDatabase } from "./import-helpers";
import { onLinux } from "./linux-only";
import { testShops } from "./search-fixtures";
import { withoutCopies } from "./stock-alert-copies";
import { fetchFrom, listeningPort } from "./stock-alert-sender-child";

// The real check, import and sender over several simulated days, against the repo's own stand-in
// receiver. Only the clocks given to them move. All of it can only reach a receiver that this file
// starts and stops, on a port that the system gives that receiver and a path made up here.

const RECEIVER = join(API_ROOT, "../../deploy/check/alert-receiver.mjs");
const SENDER = fileURLToPath(new URL("./stock-alert-sender-child.ts", import.meta.url));
const rehearse = it.runIf(onLinux("stock-alert-rehearsal.test.ts", "the stock alert sender"));
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const downtown = "test-downtown";
const midtown = "test-midtown";

const database = withTestDatabase(async (opened) => {
  await resetShops(opened);
  await opened.rows(sql`TRUNCATE import_run`);
  await loadShops(opened.db, testShops);
});

interface Notice {
  alert_uid: string;
  title: string;
  state: string;
  message: string;
}
interface Attempt {
  answer: string;
  notice: Notice | null;
}
interface Row {
  id: string;
  event: string;
  checkedAt: string;
  due: string;
  issue: string | null;
  closes?: string;
}

let root: string;
let history: string;
let inbox: string;
let printed: string[];
let outputs: Record<string, Buffer[]>;
// Reasons why a request must not have been made. Without the address, as a failure prints them.
let strayed: string[];
let receiver: {
  child: ChildProcess;
  pid: number;
  said: Promise<[Buffer, Buffer]>;
  url: string;
  hidden: string[];
};

async function startReceiver() {
  const path = randomBytes(16).toString("hex");
  const child = spawn(process.execPath, [RECEIVER, inbox], {
    // The system picks the port, so it is this child's from the start.
    env: { ...process.env, LCB_ALERT_URL: `http://127.0.0.1:0/${path}/` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const said = Promise.all([buffer(child.stdout), buffer(child.stderr)]);
  const pid = child.pid!;
  receiver = { child, pid, said, url: "", hidden: [path] };
  let port;
  while ((port = listeningPort(pid)) === undefined) {
    if (!alive()) throw new Error("The stand-in receiver did not start");
    await delay(5);
  }
  receiver.url = `http://127.0.0.1:${port}/${path}/`;
  receiver.hidden.push(`127.0.0.1:${port}`);
}
async function stopReceiver() {
  if (!alive()) return;
  const gone = once(receiver.child, "exit");
  receiver.child.kill();
  await gone;
}

beforeEach(async () => {
  // An address this run inherited could be a real one.
  vi.stubEnv("LCB_ALERT_URL", undefined);
  root = mkdtempSync(join(tmpdir(), "stock-rehearsal-"));
  history = join(root, "history");
  inbox = join(root, "inbox");
  for (const folder of [history, inbox]) mkdirSync(folder);
  strayed = [];
  ({ printed, outputs } = watchOutput());
  await startReceiver();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await stopReceiver();
  const found = leaks();
  rmSync(root, { recursive: true, force: true });
  expect(found).toEqual([]);
  expect(strayed).toEqual([]);
});

const alive = () => receiver.child.exitCode === null && receiver.child.signalCode === null;
const answerWith = (mode: string) => writeFileSync(join(inbox, "mode"), mode);

// Everything this process prints: each argument of a console call whole, as an address could be in
// any of them or in a part of an error, and the bytes that reach each stream, however they are cut.
function watchOutput() {
  const printed: string[] = [];
  const outputs = { console: [] as Buffer[], stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const bytes = (part: ArrayBuffer | ArrayBufferView) =>
    Buffer.from(
      ArrayBuffer.isView(part)
        ? new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
        : new Uint8Array(part),
    );
  const whole = { depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity };
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const)
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      printed.push(format(...parts));
      const texts = [format(...parts), ...parts.map((part) => inspect(part, whole))];
      outputs.console.push(Buffer.from(texts.join("\n") + "\n"));
      for (const part of parts)
        if (part instanceof ArrayBuffer || ArrayBuffer.isView(part))
          outputs.console.push(bytes(part));
    });
  for (const name of ["stdout", "stderr"] as const)
    vi.spyOn(process[name], "write").mockImplementation(((
      part: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      printed.push(typeof part === "string" ? part : "bytes");
      const encoding = rest.find((one) => typeof one === "string") as BufferEncoding | undefined;
      outputs[name].push(typeof part === "string" ? Buffer.from(part, encoding) : bytes(part));
      const done = rest.find((one) => typeof one === "function");
      if (done) setImmediate(done as () => void);
      return true;
    }) as never);
  return { printed, outputs };
}

// Where the receiver's address turned up: in what this process, a sender or the receiver printed, or
// in any file of the rehearsal. Names no address itself.
function leaks() {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  const files = entries.map((entry) => {
    const content = entry.isFile() ? readFileSync(join(entry.parentPath, entry.name)) : "";
    return ["a file", Buffer.concat([Buffer.from(entry.name), Buffer.from(content)])] as const;
  });
  const places = Object.entries(outputs).map(
    ([name, parts]) => [name, Buffer.concat(parts)] as const,
  );
  return [...places, ...files]
    .filter(([, content]) => receiver.hidden.some((text) => content.includes(text)))
    .map(([place]) => place);
}

const guardedFetch: typeof fetch = (address, init) =>
  fetchFrom(receiver, (problem) => strayed.push(problem))(address, init);

// Every request the receiver got, in the order it got them.
const attempts = (): Attempt[] => {
  const log = join(inbox, "received.jsonl");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Attempt);
};
const heard = () => attempts().map(({ answer, notice }) => [answer, notice]);
const accepted = () =>
  attempts().flatMap(({ answer, notice }) =>
    notice && (answer === "ok" || /^2\d\d$/.test(answer)) ? [notice] : [],
  );
const slugOf = (uid: string) => uid.split(":")[1]!;

// The groups a receiver would have open per shop, worked out from what it accepted alone.
function openGroups() {
  const open = new Map<string, Set<string>>();
  for (const { alert_uid: uid, state } of accepted()) {
    const groups = open.get(slugOf(uid)) ?? new Set();
    open.set(slugOf(uid), groups);
    if (state === "alerting") {
      if (groups.has(uid)) throw new Error("An alert that was already open came again");
      groups.add(uid);
    } else if (state !== "ok") throw new Error("A notice had an unknown state");
    else if (!groups.delete(uid)) throw new Error("An ok came for an alert that wasn't open");
  }
  return Object.fromEntries([...open].map(([slug, groups]) => [slug, [...groups]]));
}

const rowsOf = (slug = downtown): Row[] => {
  const path = join(history, `${slug}.jsonl`);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  return withoutCopies(lines.map((line) => JSON.parse(line) as Row));
};
const progressOf = (slug = downtown) =>
  JSON.parse(readFileSync(join(history, `${slug}.sent.json`), "utf8")) as {
    sent: string[];
    failures: number;
  };

// 06:00 in Chicago is 12:00Z on these days, after the clocks went back.
const at = (day: number, time: string) => new Date(`2026-11-0${day}T${time}:00.000Z`);

const check = (now: Date, slug = downtown) => {
  const settings = {
    slug,
    firstDay: "2026-11-02",
    directory: history,
    now,
    service: () => "unavailable" as const,
  };
  // A session of its own, as each run of the command has.
  return hasRealPostgres
    ? connectForImport().withSession((db) => checkStock(db, settings))
    : checkStock(database.db, settings);
};
const send = (now: Date) =>
  sendStockAlerts({ directory: history, url: receiver.url, now, send: guardedFetch });

// Runs the sender each minute until it has had nothing to do for longer than any wait, and
// returns the time of the last run.
async function drain(from: Date) {
  let now = from.getTime();
  for (let idle = 0, runs = 0; idle < 7; runs++) {
    if (runs === 90) throw new Error("The sender never came to rest");
    const before = attempts().length;
    now += MINUTE;
    expect(await send(new Date(now))).toBe(true);
    idle = attempts().length === before ? idle + 1 : 0;
  }
  return new Date(now);
}

// A sender started from nothing but the files. Its output is kept with this process's own.
async function runFresh(now: Date) {
  const args = [SENDER, history, now.toISOString(), String(receiver.pid)];
  const child = spawn(apiBin("tsx"), args, {
    cwd: API_ROOT,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(receiver.url);
  const [stdout, stderr, [code]] = await Promise.all([
    buffer(child.stdout),
    buffer(child.stderr),
    once(child, "close"),
  ]);
  printed.push(stdout.toString(), stderr.toString());
  (outputs["a sender's stdout"] ??= []).push(stdout);
  (outputs["a sender's stderr"] ??= []).push(stderr);
  return code as number;
}
const sendFresh = async (now: Date) => expect(await runFresh(now)).toBe(0);

// Loads a stock file dated `date` as a server whose clock says so would.
async function importAt(date: Date, contents = "[]", slug = downtown) {
  const path = join(root, "stock.json");
  writeFileSync(path, contents);
  utimesSync(path, date, date);
  vi.useFakeTimers({ toFake: ["Date"], now: date });
  try {
    return (await importStockFile(database.db, slug, path)).status;
  } finally {
    vi.useRealTimers();
  }
}
// Only a new generation counts as a publication.
const publish = () => {
  const generation = randomBytes(32).toString("hex");
  return database.rows(sql`UPDATE search_publication
    SET published_revision = revision, generation = ${generation}`);
};

// What a shop's nth opening and its recovery should say, from its due day and times alone.
const DUE = ["2026-11-02", "2026-11-03", "2026-11-04"];
const alerting = (uid: string, due: string, since: Date, what = "Missed stock delivery") => ({
  alert_uid: uid,
  title: `${what}: ${slugOf(uid)}, due ${due}`,
  state: "alerting",
  message: `Open since ${since.toISOString()}.`,
});
const cleared = (
  uid: string,
  due: string,
  since: Date,
  until: Date,
  what = "Missed stock delivery",
) => ({
  alert_uid: uid,
  title: `Cleared: ${what}: ${slugOf(uid)}, due ${due}`,
  state: "ok",
  message: `Open from ${since.toISOString()} to ${until.toISOString()}.`,
});
const uidsOf = (slug = downtown) =>
  rowsOf(slug)
    .filter(({ event }) => event === "alert")
    .map(({ id }) => `stock:${slug}:${id}`);
const opened = [2, 3, 4].map((day) => at(day, "12:01"));

// Misses the delivery on all three days, sending each day's alert that day.
async function missThreeDays(slugs = [downtown]) {
  for (const now of opened) {
    for (const slug of slugs) expect((await check(now, slug)).issue).toBe("missed");
    await drain(now);
  }
}
const expectedAlerts = (slug = downtown) =>
  uidsOf(slug).map((uid, n) => alerting(uid, DUE[n]!, opened[n]!));
const expectedClears = (until: Date, slug = downtown) =>
  uidsOf(slug).map((uid, n) => cleared(uid, DUE[n]!, opened[n]!, until));
const of = (slug: string) => accepted().filter(({ alert_uid }) => slugOf(alert_uid) === slug);

rehearse(
  "AC1 opens once on each of three missed days",
  async () => {
    for (const [n, now] of opened.entries()) {
      const day = n + 2;
      for (const time of [now, at(day, "12:06"), at(day + 1, "11:59")]) {
        expect(await check(time)).toMatchObject({ issue: "missed", due: DUE[n] });
        await drain(time);
        expect(attempts()).toHaveLength(n + 1);
      }
    }
    const uids = attempts().map(({ notice }) => notice!.alert_uid);
    expect(new Set(uids).size).toBe(3);
    expect(uids).toEqual(uidsOf());
    expect(accepted()).toEqual(
      uids.map((uid, n) => alerting(uid, `2026-11-0${n + 2}`, opened[n]!)),
    );
    expect(openGroups()).toEqual({ [downtown]: uids });
  },
  90_000,
);

rehearse(
  "AC2 closes all three after publication",
  async () => {
    await missThreeDays();
    const uids = uidsOf();
    expect(uids).toHaveLength(3);
    expect(await importAt(at(4, "12:30"))).toBe("succeeded");
    expect((await check(at(4, "12:31"))).issue).toBe("unconfirmed");
    await drain(at(4, "12:31"));
    expect(attempts()).toHaveLength(3);
    expect(openGroups()).toEqual({ [downtown]: uids });

    await publish();
    const healthy = at(4, "12:46");
    expect((await check(healthy)).issue).toBeNull();
    expect((await check(at(4, "12:51"))).issue).toBeNull();
    const rested = await drain(at(4, "12:51"));
    const all = [...expectedAlerts(), ...expectedClears(healthy)];
    expect(all).toHaveLength(6);
    expect(accepted()).toEqual(all);
    expect(openGroups()).toEqual({ [downtown]: [] });

    expect((await check(at(4, "14:01"))).issue).toBeNull();
    expect(rowsOf()).toHaveLength(6);
    expect(rested < at(4, "14:01")).toBe(true);
    await drain(at(4, "14:01"));
    expect(attempts()).toHaveLength(6);
  },
  90_000,
);

rehearse(
  "AC3 preserves a single missed day",
  async () => {
    const since = at(2, "12:01");
    const healthy = at(2, "12:16");
    await check(since);
    await check(at(2, "12:06"));
    expect(await importAt(at(2, "12:10"))).toBe("succeeded");
    await publish();
    expect((await check(healthy)).issue).toBeNull();
    const [uid] = uidsOf();
    const alert = alerting(uid!, "2026-11-02", since);
    expect(await send(at(2, "12:17"))).toBe(true);
    expect(accepted()).toEqual([alert]);
    // Too soon after the alert.
    await send(new Date(at(2, "12:17").getTime() + 10_000));
    expect(accepted()).toHaveLength(1);
    await drain(at(2, "12:17"));
    expect(attempts().map(({ notice }) => notice)).toEqual([
      alert,
      cleared(uid!, "2026-11-02", since, healthy),
    ]);
    expect(openGroups()).toEqual({ [downtown]: [] });
  },
  90_000,
);

rehearse(
  "AC4 isolates two overdue shops",
  async () => {
    const both = [downtown, midtown];
    await missThreeDays(both);
    expect(new Set(accepted().map(({ alert_uid }) => alert_uid)).size).toBe(6);
    for (const slug of both) expect(of(slug)).toEqual(expectedAlerts(slug));
    const recover = async (slug: string, time: string) => {
      const healthy = at(4, time);
      expect(await importAt(new Date(healthy.getTime() - MINUTE), "[]", slug)).toBe("succeeded");
      await publish();
      const found = [];
      for (const each of both) found.push((await check(healthy, each)).issue);
      await drain(healthy);
      return { healthy, found };
    };
    const first = await recover(downtown, "13:01");
    expect(first.found).toEqual([null, "missed"]);
    const downtownAll = [...expectedAlerts(), ...expectedClears(first.healthy)];
    expect(of(downtown)).toEqual(downtownAll);
    expect(of(midtown)).toEqual(expectedAlerts(midtown));
    expect(openGroups()).toEqual({ [downtown]: [], [midtown]: uidsOf(midtown) });
    expect(uidsOf(midtown)).toHaveLength(3);

    const second = await recover(midtown, "14:01");
    expect(second.found).toEqual([null, null]);
    expect(of(downtown)).toEqual(downtownAll);
    expect(of(midtown)).toEqual([
      ...expectedAlerts(midtown),
      ...expectedClears(second.healthy, midtown),
    ]);
    expect(attempts()).toHaveLength(12);
    expect(openGroups()).toEqual({ [downtown]: [], [midtown]: [] });
  },
  90_000,
);

rehearse(
  "AC5 drains a full day of receiver failures in order",
  async () => {
    await check(opened[0]!);
    await drain(opened[0]!);
    expect(accepted()).toHaveLength(1);

    answerWith("500");
    const down = { from: at(3, "12:00").getTime(), until: at(4, "12:10").getTime() };
    expect(down.until - down.from).toBeGreaterThan(DAY);
    const healthy = at(4, "12:06");
    const tried: number[] = [];
    for (let now = down.from; now <= down.until; now += MINUTE) {
      if (now === opened[1]!.getTime()) await check(opened[1]!);
      if (now === opened[2]!.getTime()) await check(opened[2]!);
      if (now === healthy.getTime()) {
        expect(await importAt(at(4, "12:05"))).toBe("succeeded");
        await publish();
        expect((await check(healthy)).issue).toBeNull();
      }
      const before = attempts().length;
      expect(await send(new Date(now))).toBe(true);
      if (attempts().length > before) tried.push(now);
    }
    const uids = uidsOf();
    expect(uids).toHaveLength(3);
    // At least every five minutes for the whole day, and nothing but the first of the queue.
    const gaps = [down.from, ...tried, down.until].map((now, n, all) => now - (all[n - 1] ?? now));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(5 * MINUTE);
    const failed = attempts().slice(1);
    expect(failed).toHaveLength(tried.length);
    expect(new Set(failed.map(({ answer }) => answer))).toEqual(new Set(["500"]));
    expect(new Set(failed.map(({ notice }) => JSON.stringify(notice)))).toEqual(
      new Set([JSON.stringify(alerting(uids[1]!, DUE[1]!, opened[1]!))]),
    );
    expect(accepted()).toHaveLength(1);
    const { sent, failures } = progressOf();
    expect(failures).toBe(tried.length);
    const pending = rowsOf().filter(({ id }) => !sent.includes(id));
    expect(pending.map(({ event }) => event)).toEqual([
      "alert",
      "alert",
      ...Array(3).fill("recovery"),
    ]);

    answerWith("ok");
    const lastTry = tried.at(-1)!;
    await send(new Date(lastTry + 4 * MINUTE));
    expect(accepted()).toHaveLength(1);
    await drain(new Date(lastTry + 4 * MINUTE));
    expect(accepted()).toEqual([...expectedAlerts(), ...expectedClears(healthy)]);
    expect(openGroups()).toEqual({ [downtown]: [] });
  },
  90_000,
);

rehearse(
  "AC6 resumes from durable files at every boundary",
  async () => {
    const minutes = (from: Date, count: number) => new Date(from.getTime() + count * MINUTE);
    const states = () => accepted().map(({ state }) => state);
    await check(opened[0]!);
    await sendFresh(minutes(opened[0]!, 1));
    expect(states()).toEqual(["alerting"]);
    // After confirmed A.
    await sendFresh(minutes(opened[0]!, 2));
    await check(at(2, "12:06"));
    expect(attempts()).toHaveLength(1);

    // After refusing B, which goes out unchanged at each try.
    answerWith("500");
    await check(opened[1]!);
    const tries = [["ok", expectedAlerts()[0]]];
    for (const [failures, minute] of [
      [1, 1],
      [2, 2],
    ] as const) {
      await sendFresh(minutes(opened[1]!, minute));
      tries.push(["500", alerting(uidsOf()[1]!, DUE[1]!, opened[1]!)]);
      expect(heard()).toStrictEqual(tries);
      expect(progressOf()).toMatchObject({ sent: [rowsOf()[0]!.id], failures });
    }

    // Between days.
    answerWith("ok");
    await sendFresh(minutes(opened[1]!, 5));
    expect(states()).toEqual(["alerting", "alerting"]);
    await check(opened[2]!);
    await sendFresh(minutes(opened[2]!, 1));

    // After writing all recoveries.
    const healthy = at(4, "12:16");
    expect(await importAt(at(4, "12:10"))).toBe("succeeded");
    await publish();
    expect((await check(healthy)).issue).toBeNull();
    const whole = rowsOf();
    expect(whole).toHaveLength(6);
    await check(minutes(healthy, 1));
    expect(rowsOf()).toEqual(whole);

    // After confirmed ok A. Then the middle recovery is refused.
    await sendFresh(minutes(healthy, 2));
    expect(accepted()).toEqual([...expectedAlerts(), expectedClears(healthy)[0]]);
    await check(minutes(healthy, 3));
    expect(rowsOf()).toEqual(whole);
    answerWith("500");
    await sendFresh(minutes(healthy, 4));
    expect(attempts().at(-1)).toEqual({
      at: expect.any(String),
      answer: "500",
      notice: expectedClears(healthy)[1],
    });
    const four = whole.slice(0, 4).map(({ id }) => id);
    expect(progressOf()).toMatchObject({ sent: four, failures: 1 });

    answerWith("ok");
    await sendFresh(minutes(healthy, 6));
    expect(progressOf()).toMatchObject({
      sent: whole.slice(0, 5).map(({ id }) => id),
      failures: 0,
    });
    await sendFresh(minutes(healthy, 7));
    const all = [...expectedAlerts(), ...expectedClears(healthy)];
    expect(accepted()).toEqual(all);
    const total = attempts().length;
    const ok = (notice: Notice) => ["ok", notice];
    const refused = (notice: Notice) => ["500", notice];
    const [b, okB] = [all[1]!, all[4]!];
    // A, B, C and their recoveries, with every try of the two that were refused.
    expect(heard()).toStrictEqual([
      ...[ok(all[0]!), refused(b), refused(b), ok(b), ok(all[2]!)],
      ...[ok(all[3]!), refused(okB), ok(okB), ok(all[5]!)],
    ]);
    await sendFresh(minutes(healthy, 60));
    await check(minutes(healthy, 60));
    await drain(minutes(healthy, 60));
    expect(attempts()).toHaveLength(total);
    expect(accepted()).toEqual(all);
    expect(progressOf().sent).toEqual(whole.map(({ id }) => id));
    expect(openGroups()).toEqual({ [downtown]: [] });
  },
  90_000,
);

rehearse(
  "AC7 sends only the formatted webhook fields",
  async () => {
    // Every notice is refused once before it is taken.
    const twice = async (from: Date) => {
      answerWith("500");
      await send(new Date(from.getTime() + MINUTE));
      answerWith("ok");
      await send(new Date(from.getTime() + 2 * MINUTE));
    };
    await check(opened[0]!);
    await twice(opened[0]!);
    // From the second day a rejected file is the reported cause, and the day is still missed.
    expect(await importAt(at(3, "11:00"), "private-text")).toBe("failed");
    for (const now of opened.slice(1)) {
      expect((await check(now)).issue).toBe("failed-save");
      await twice(now);
    }
    const healthy = at(4, "12:31");
    expect(await importAt(at(4, "12:30"))).toBe("succeeded");
    await publish();
    expect((await check(healthy)).issue).toBeNull();
    for (const n of [0, 1, 2]) await twice(new Date(healthy.getTime() + n * 5 * MINUTE));

    const uids = uidsOf();
    expect(uids).toHaveLength(3);
    const kinds = [
      "Missed stock delivery",
      "Stock delivery problem (failed-save)",
      "Stock delivery problem (failed-save)",
    ];
    const bodies = [
      ...uids.map((uid, n) => alerting(uid, DUE[n]!, opened[n]!, kinds[n])),
      ...uids.map((uid, n) => cleared(uid, DUE[n]!, opened[n]!, healthy, kinds[n])),
    ];
    // Whole bodies, so a field more would fail.
    expect(heard()).toStrictEqual(
      bodies.flatMap((body) => [
        ["500", body],
        ["ok", body],
      ]),
    );
    expect(openGroups()).toEqual({ [downtown]: [] });
  },
  90_000,
);

rehearse(
  "AC8 keeps the receiver address out of output and files",
  async () => {
    for (const day of opened) await check(day);
    let now = opened[2]!;
    const turns = [
      ["ok", "delivered."],
      ["500", "not delivered, HTTP 500."],
      ["302", "not delivered, HTTP 302."],
      ["slow", "not delivered, no answer in 10 seconds."],
      ["ok", "delivered."],
    ] as const;
    // Each failure hits a sender in a process of its own and then one in this process.
    const sendHere = async (time: Date) => expect(await send(time)).toBe(true);
    const answers: string[] = [];
    let failures = 0;
    for (const [n, [mode, says]] of turns.entries()) {
      answerWith(mode);
      for (const run of n === 0 ? [sendFresh] : [sendFresh, sendHere]) {
        now = new Date(now.getTime() + 5 * MINUTE);
        await run(now);
        answers.push(mode);
        expect(attempts().map(({ answer }) => answer)).toEqual(answers);
        const tries = mode === "ok" ? "" : ` Failed tries: ${++failures}.`;
        expect(leaks()).toEqual([]);
        expect(
          printed
            .join("\n")
            .trimEnd()
            .endsWith(says + tries),
        ).toBe(true);
      }
    }
    expect(accepted()).toEqual(expectedAlerts());
    expect(accepted()).toHaveLength(3);

    await stopReceiver();
    const [stdout, stderr] = await receiver.said;
    outputs["the receiver's stdout"] = [stdout];
    outputs["the receiver's stderr"] = [stderr];
    // Also not a little later.
    await delay(60);
    expect(leaks()).toEqual([]);
  },
  90_000,
);

rehearse(
  "can't reach any listener but its own receiver, alive or not",
  async () => {
    const reached: string[] = [];
    const other = createServer((socket) => {
      reached.push("a connection");
      socket.on("error", () => {});
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    });
    other.listen(0, "127.0.0.1");
    await once(other, "listening");
    try {
      const { port } = other.address() as AddressInfo;
      const own = receiver.url;
      // As if another program had been given the port.
      const taken = `http://127.0.0.1:${port}/${receiver.hidden[0]}/`;
      await check(opened[0]!);
      let now = opened[0]!;
      for (const [url, stopped] of [
        [taken, false],
        [taken, true],
        [own, true],
      ] as const) {
        if (stopped) await stopReceiver();
        receiver.url = url;
        now = new Date(now.getTime() + 10 * MINUTE);
        // The sender's own process stops there, before it can save anything.
        expect(await runFresh(now)).toBe(3);
        expect(await send(now)).toBe(true);
        expect(strayed.splice(0)).toEqual(["the receiver does not hold that port"]);
      }
      expect(reached).toEqual([]);
      expect(attempts()).toEqual([]);
      expect(progressOf()).toMatchObject({ sent: [], failures: 3 });
    } finally {
      other.close();
    }
  },
  90_000,
);
