import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sendStockAlerts } from "@/tools/send-stock-alerts";

const secret = "0123secret";
const url = `https://receiver.example/integrations/${secret}/`;
const start = Date.parse("2026-11-01T12:01:30Z");

let directory: string;
let printed: string[];
let received: { alert_uid: string; state: string; title: string; message: string }[];
let answer: () => Response;
let requests: RequestInit[];

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "stock-alerts-"));
  printed = [];
  received = [];
  requests = [];
  answer = () => new Response("Ok.");
  const print = (line: string) => void printed.push(line);
  vi.spyOn(console, "log").mockImplementation(print);
  vi.spyOn(console, "error").mockImplementation(print);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

// Each run starts from the files alone, as after a restart.
const run = (seconds: number, address: string | undefined = url) =>
  sendStockAlerts({
    directory,
    url: address,
    now: new Date(start + seconds * 1000),
    send: async (_address, init) => {
      requests.push(init!);
      const response = answer();
      if (response.ok) received.push(JSON.parse(init!.body as string));
      return response;
    },
  });
const record = (slug: string, event: "alert" | "recovery", checkedAt: string) =>
  appendFileSync(
    join(directory, slug + ".jsonl"),
    JSON.stringify({
      event,
      source: "stock:" + slug,
      checkedAt,
      due: "2026-11-01",
      issue: event === "alert" ? "missed" : null,
    }) + "\n",
  );
const uid = "stock:test-downtown:2026-11-01T12:01:00.000Z";

it("sends an alert, then its recovery on a later run, each once", async () => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  record("test-downtown", "recovery", "2026-11-01T12:06:00Z");
  expect(await run(300)).toBe(true);
  expect(received).toHaveLength(1);
  // Started by hand straight after, it still leaves the receiver time to process the alert.
  await run(310);
  expect(received).toHaveLength(1);
  for (const seconds of [360, 420, 480]) await run(seconds);
  expect(received).toEqual([
    {
      alert_uid: uid,
      title: "Missed stock delivery: test-downtown, due 2026-11-01",
      state: "alerting",
      message: "Open since 2026-11-01T12:01:00.000Z.",
    },
    {
      alert_uid: uid,
      title: "Cleared: Missed stock delivery: test-downtown, due 2026-11-01",
      state: "ok",
      message: "Open from 2026-11-01T12:01:00.000Z to 2026-11-01T12:06:00.000Z.",
    },
  ]);
});

it.each<[string, () => Response]>([
  ["HTTP 500", () => new Response(null, { status: 500 })],
  ["HTTP 302", () => new Response(null, { status: 302, headers: { location: "/login" } })],
  [
    "no answer in 10 seconds",
    () => {
      throw new DOMException(`timeout at ${url}`, "TimeoutError");
    },
  ],
  [
    "ECONNREFUSED",
    () => {
      const cause = Object.assign(new Error(`connect ${url}`), { code: "ECONNREFUSED" });
      throw new TypeError("fetch failed", { cause });
    },
  ],
])("retries less and less often on %s, and keeps the order", async (reason, failing) => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  answer = failing;
  const tries: number[] = [];
  for (let minute = 0; minute <= 18; minute++) {
    if (minute === 3) record("test-downtown", "recovery", "2026-11-01T12:04:00Z");
    const before = requests.length;
    expect(await run(minute * 60)).toBe(true);
    if (requests.length > before) tries.push(minute);
  }
  expect(tries).toEqual([0, 1, 3, 7, 12, 17]);
  expect(requests.every(({ signal, redirect }) => signal && redirect === "manual")).toBe(true);
  expect(printed.at(-1)).toContain(`not delivered, ${reason}. Failed tries: 6.`);
  expect(printed.join()).not.toContain(secret);

  answer = () => new Response("Ok.");
  for (const minute of [22, 23, 24]) await run(minute * 60);
  expect(received.map(({ alert_uid, state }) => [alert_uid, state])).toEqual([
    [uid, "alerting"],
    [uid, "ok"],
  ]);
});

it("sends the records in the file's order when the clock was set back between them", async () => {
  record("test-downtown", "alert", "2026-11-01T18:01:00Z");
  record("test-downtown", "recovery", "2026-11-01T12:06:00Z");
  record("test-downtown", "alert", "2026-11-01T13:01:00Z");
  for (const minute of [0, 1, 2, 3, 4]) await run(minute * 60);
  const [first, second] = ["18:01", "13:01"].map(
    (time) => `stock:test-downtown:2026-11-01T${time}:00.000Z`,
  );
  expect(received.map(({ alert_uid, state }) => [alert_uid, state])).toEqual([
    [first, "alerting"],
    [first, "ok"],
    [second, "alerting"],
  ]);
});

it("sends every record of a file that was started over", async () => {
  record("test-downtown", "alert", "2026-11-02T12:01:00Z");
  await run(0);
  rmSync(join(directory, "test-downtown.jsonl"));
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  record("test-downtown", "recovery", "2026-11-01T12:06:00Z");
  received = [];
  for (const minute of [1, 2, 3]) await run(minute * 60);
  expect(received.map(({ alert_uid, state }) => [alert_uid, state])).toEqual([
    [uid, "alerting"],
    [uid, "ok"],
  ]);
});

it("keeps shops apart, even when one shop's file can't be read", async () => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  record("test-midtown", "alert", "2026-11-01T12:01:00Z");
  writeFileSync(join(directory, "test-broken.jsonl"), "{");
  expect(await run(0)).toBe(false);
  expect(received.map(({ alert_uid }) => alert_uid).toSorted()).toEqual([
    uid,
    "stock:test-midtown:2026-11-01T12:01:00.000Z",
  ]);
});

it("says once that alerts stay here without a receiver, and sends them once it has one", async () => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  expect(await run(0, "")).toBe(true);
  expect(await run(60, "")).toBe(true);
  expect(printed).toEqual(["LCB_ALERT_URL is not set. Stock alerts are staying on this server."]);
  expect(requests).toEqual([]);
  await run(120);
  expect(received).toHaveLength(1);
});

it.each([url.replace("https", "http"), secret])(
  "refuses an address that isn't https without printing it",
  async (address) => {
    record("test-downtown", "alert", "2026-11-01T12:01:00Z");
    expect(await run(0, address)).toBe(false);
    expect(requests).toEqual([]);
    expect(printed.join()).toMatch(/not an https address/);
    expect(printed.join()).not.toContain(secret);
    for (const name of readdirSync(directory))
      expect(readFileSync(join(directory, name), "utf8")).not.toContain(secret);
  },
);
